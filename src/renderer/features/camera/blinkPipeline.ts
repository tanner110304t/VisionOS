import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { BlinkObservationInput, CameraState } from '@shared/contracts/ipc';
import {
  applyBlinkSample,
  createBlinkDetectorState,
  defaultBlinkThresholds,
  type BlinkDetectorState,
} from '@core/vision/blinkDetector';
import {
  classifyBlink,
  summariseBlinkQuality,
  type BlinkCompleteness,
  type BlinkQualitySummary,
} from '@core/vision/blinkClassification';
import type { CalibrationSnapshot } from '@core/vision/calibrationState';
import { EyeSignalProcessor, type ProcessedSample } from '@core/vision/eyeSignalProcessor';
import type { QualityReason, RawEyeScores, SignalQuality } from '@core/vision/signalQuality';

/**
 * Absolute paths, so they resolve identically under the Vite dev server and
 * under the `app://` scheme used in production. Both are local application
 * assets; nothing here reaches the network.
 */
const WASM_PATH = '/vision/wasm';
const MODEL_PATH = '/vision/models/face_landmarker.task';

/** Target sampling rate. A blink lasts ~100-400 ms, so this gives several samples. */
const SAMPLE_INTERVAL_MS = 1000 / 15;

/**
 * How late a scheduled sample may be and still be treated as on time.
 *
 * The loop credits the gap since the previous sample as observed time, which is
 * right when the gap is one sampling period and badly wrong when it is not.
 * The question is where to draw the line, and it is answered by the scheduler
 * rather than by taste: a browser timer is delivered on the event loop after
 * the current task finishes, so a 66.7 ms interval competing with an inference
 * frame and a render lands a few milliseconds to a few tens of milliseconds
 * late. Half a period of slack covers that comfortably. It does not come close
 * to covering a throttled interval, which is measured in whole seconds.
 *
 * Anything beyond the tolerance did not happen on schedule, and the pipeline
 * has no evidence about what the eyes did in the meantime.
 */
const SCHEDULER_JITTER_TOLERANCE = 1.5;
const ON_TIME_SAMPLE_LIMIT_MS = SAMPLE_INTERVAL_MS * SCHEDULER_JITTER_TOLERANCE;

/** How often aggregate observations are reported to the main process. */
const REPORT_INTERVAL_MS = 1000;

/**
 * How many times an unexpectedly lost camera is reopened before the pipeline
 * gives up and says so. The budget is restored once tracking is genuinely
 * working again, so a device that recovers does not spend it permanently and a
 * device that keeps failing cannot retry forever.
 */
const MAXIMUM_RECOVERY_ATTEMPTS = 3;

/**
 * How many completeness verdicts are kept.
 *
 * A few hundred blinks is a long working stretch and a fixed, small amount of
 * memory. Only the verdict is stored — no timings, no depths, nothing
 * per-sample — so the history cannot grow into a record of what the eyes did.
 */
const QUALITY_HISTORY_LIMIT = 400;

/** Largest gap between the two eyes' normalised values, or 0 when unknown. */
function eyeDisagreement(processed: ProcessedSample | null): number {
  const left = processed?.left.normalised ?? null;
  const right = processed?.right.normalised ?? null;
  if (left === null || right === null) {
    return 0;
  }
  return Math.abs(left - right);
}

/** Multiplied by the attempt number, so waits lengthen: 2 s, 4 s, 6 s. */
const RECOVERY_BACKOFF_MS = 2000;

/**
 * Why the pipeline stopped, limited to the states a deliberate stop can
 * produce. `suspended` means the machine locked or slept and monitoring will
 * resume by itself; `disabled` means it will not until something changes.
 */
export type StopReason = Extract<CameraState, 'disabled' | 'suspended'>;

function releaseStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export interface BlinkPipelineCallbacks {
  onObservation: (observation: BlinkObservationInput) => void;
  onStateChange: (state: CameraState) => void;
  /** Development diagnostics. Never persisted, never sent over IPC. */
  onDiagnostics?: (diagnostics: PipelineDiagnostics) => void;
}

/**
 * Development-only view of what the detector is doing.
 *
 * Precisely: the latest sample's values, plus a few cumulative figures for the
 * current pipeline run — a rejection tally, the running blink count, the recent
 * good-sample ratio, and the last accepted blink duration. It is not
 * current-sample-only. Every field is a scalar or a small fixed-key counter
 * map, so nothing grows without bound, and all of it is discarded when the
 * pipeline stops. None of it is persisted or sent over IPC.
 */
export interface PipelineDiagnostics {
  leftEyeScore: number | null;
  rightEyeScore: number | null;
  /** Each eye's current open baseline. The key number for diagnosing gaze effects. */
  leftBaseline: number | null;
  rightBaseline: number | null;
  /** Each eye's closure evidence relative to its own baseline. */
  leftNormalised: number | null;
  rightNormalised: number | null;
  /**
   * True while an eye's readings are being withheld from its own baseline
   * because it has been at closure level for longer than any blink. Expected
   * during a long deliberate closure; persistent otherwise means that eye is
   * being scored high for a reason worth finding.
   */
  leftBaselineFrozen: boolean;
  rightBaselineFrozen: boolean;
  openness: number | null;
  /**
   * Highest combined openness seen since the pipeline started. Answers the one
   * question a zero count cannot: whether closures are reaching the threshold at
   * all, or are being detected and then rejected.
   */
  peakOpenness: number | null;
  quality: SignalQuality;
  qualityReason: QualityReason;
  recentGoodRatio: number;
  detectorPhase: BlinkDetectorState['phase'];
  samplesPerSecond: number;
  inferenceMs: number;
  lastBlinkDurationMs: number | null;
  rejections: Record<string, number>;
  blinkCount: number;
  /** Times the baselines were discarded after a long signal gap. */
  baselineResets: number;
  /**
   * Samples where the timer fired later than the scheduler should ever allow.
   * Non-zero while the window is in the background means timers are still being
   * throttled and monitoring is not really running.
   */
  stalledSamples: number;
  /**
   * Samples where the timer fired on time but the decoder had produced no new
   * frame. This is the number that distinguishes "the loop is running" from
   * "the camera is being read" — a timer can tick perfectly while the video
   * pipeline is stalled, and only this tells them apart.
   */
  staleFrames: number;
  /** Unexpected camera stops recovered from, and the ceiling on attempts. */
  recoveryAttempts: number;
  maximumRecoveryAttempts: number;
  thresholds: { closedAtOrAbove: number; openAtOrBelow: number };
  /** What the estimator knows about this user's open eye, and how far along. */
  calibration: CalibrationSnapshot;
  /**
   * Completeness verdicts for this run.
   *
   * **Experimental.** The classifier reads how far the lid travelled against
   * this user's own open baseline; it cannot see lid-margin apposition, which
   * is what "complete" means clinically. Treat the trend as indicative and the
   * per-blink verdict as not shippable to users. See `blinkClassification.ts`.
   */
  blinkQuality: BlinkQualitySummary;
}

/**
 * Owns the camera, the landmark model, and the sampling loop.
 *
 * Everything image-shaped stays inside this object: the `MediaStream`, the
 * `<video>` element, and the landmark results are local variables that are
 * overwritten on every sample. What leaves is a count and a duration.
 *
 * The class is deliberately not a React component. Camera and model lifetimes
 * are longer and more fragile than a render cycle, and tying them to one would
 * risk duplicate pipelines on re-render or hot reload.
 */
export class BlinkPipeline {
  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: number | null = null;
  private recoveryTimer: number | null = null;
  private running = false;

  /**
   * Incremented on every start and every stop.
   *
   * `start` awaits the camera and then the model, and either await can outlive
   * the reason the pipeline was started — the session ends, the screen locks,
   * the user switches monitoring off. Each async step re-checks that the
   * generation it began in is still current, so a late resolution releases what
   * it acquired instead of installing a timer nobody asked for. Without this,
   * a fast disable-then-enable leaves two pipelines and two camera handles.
   */
  private generation = 0;

  private detector: BlinkDetectorState = createBlinkDetectorState();
  private signal = new EyeSignalProcessor();
  private state: CameraState = 'disabled';

  /** Diagnostics only. Bounded: a single value and a small counter map. */
  private lastInferenceMs = 0;
  private lastBlinkDurationMs: number | null = null;
  private rejections: Record<string, number> = {};
  private peakOpenness: number | null = null;
  private baselineResets = 0;
  private recoveryAttempts = 0;
  /** Samples where the timer fired later than the scheduler should ever allow. */
  private stalledSamples = 0;
  /** Samples where the timer fired but the decoder had produced no new frame. */
  private staleFrames = 0;
  /** Completeness verdicts for this run. Bounded; verdicts only. */
  private qualities: { completeness: BlinkCompleteness }[] = [];
  /** Largest eye disagreement seen during the closure in progress. */
  private closureDisagreement = 0;
  /**  of the last frame actually examined. */
  private lastFrameTime = -1;

  /** Bound once so the same reference can always be removed again. */
  private readonly onTrackEnded = (): void => {
    this.handleUnexpectedLoss();
  };

  /** Aggregates accumulated since the last report. */
  private blinksSinceReport = 0;
  private validMsSinceReport = 0;
  private elapsedMsSinceReport = 0;
  private samplesSinceReport = 0;
  private lastSampleAt = 0;
  private lastReportAt = 0;

  constructor(private readonly callbacks: BlinkPipelineCallbacks) {}

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Opens the camera and loads the model. Distinguishes every failure mode the
   * user might need to act on, rather than collapsing them into "unavailable".
   */
  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    this.generation += 1;
    const generation = this.generation;

    this.setState('starting');
    this.detector = createBlinkDetectorState();
    this.signal.reset();
    this.lastBlinkDurationMs = null;
    this.rejections = {};
    this.peakOpenness = null;
    this.baselineResets = 0;
    this.stalledSamples = 0;
    this.staleFrames = 0;
    this.lastFrameTime = -1;
    this.qualities = [];
    this.closureDisagreement = 0;
    this.resetAggregates();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, frameRate: 30 },
        audio: false,
      });
    } catch (error) {
      if (generation !== this.generation) {
        return;
      }
      this.running = false;
      this.setState(classifyCameraError(error));
      return;
    }

    // The camera arrived after someone asked the pipeline to stop. Release it
    // here; nothing else is going to.
    if (generation !== this.generation) {
      releaseStream(stream);
      return;
    }
    this.stream = stream;

    // The operating system, another application, or a revoked permission can
    // end a track at any moment. Without this the sampling loop would keep
    // running against a dead stream and report a steady "no face".
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', this.onTrackEnded);
    }

    let landmarker: FaceLandmarker;
    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
      });
    } catch {
      // The model or WASM could not be loaded. Release the camera immediately
      // rather than holding it open for a pipeline that cannot run.
      if (generation !== this.generation) {
        return;
      }
      await this.stop();
      this.setState('model-unavailable');
      return;
    }

    if (generation !== this.generation) {
      landmarker.close();
      return;
    }
    this.landmarker = landmarker;

    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    this.video = video;

    try {
      await video.play();
    } catch {
      if (generation !== this.generation) {
        return;
      }
      await this.stop();
      this.setState('initialisation-failed');
      return;
    }

    if (generation !== this.generation) {
      return;
    }

    this.lastSampleAt = performance.now();
    this.lastReportAt = performance.now();
    this.timer = window.setInterval(() => {
      this.sample();
    }, SAMPLE_INTERVAL_MS);
  }

  /**
   * Releases the camera, the model, and the timer, in that order.
   *
   * Safe to call at any time, including twice, including while `start` is still
   * awaiting. Bumping the generation is what makes that true: any in-flight
   * acquisition sees a stale generation when it resolves and cleans up after
   * itself instead of installing state into a stopped pipeline.
   */
  async stop(reason: StopReason = 'disabled'): Promise<void> {
    this.running = false;
    this.generation += 1;
    this.teardown();
    // A deliberate stop is a clean slate. Carrying the recovery budget across
    // would mean a session that survived three device hiccups left the *next*
    // session with no retries at all.
    this.recoveryAttempts = 0;
    this.flush();
    this.setState(reason);
    return Promise.resolve();
  }

  /**
   * Drops every resource this pipeline holds. Idempotent, and deliberately
   * separate from `stop` so recovery can reclaim resources without reporting a
   * final state or bumping the generation a second time.
   */
  private teardown(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.recoveryTimer !== null) {
      window.clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    if (this.stream !== null) {
      for (const track of this.stream.getTracks()) {
        track.removeEventListener('ended', this.onTrackEnded);
      }
      // Stopping every track is what actually turns the camera indicator off.
      releaseStream(this.stream);
      this.stream = null;
    }
    if (this.video !== null) {
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.landmarker !== null) {
      this.landmarker.close();
      this.landmarker = null;
    }
  }

  /**
   * Handles a camera that stopped without being asked to — an unplugged webcam,
   * a revoked permission, another application seizing the device.
   *
   * Recovery is bounded and visible. Retrying forever would hammer a device
   * that is genuinely gone; not retrying at all would mean a webcam knocked
   * loose for a second ends monitoring for the rest of the session. After the
   * last attempt the pipeline settles in `camera-lost` and stays there until
   * something changes the session or the setting.
   */
  private handleUnexpectedLoss(): void {
    if (!this.running) {
      return;
    }
    // A stream can carry more than one track, and losing the device ends them
    // all. Without this, each `ended` event would spend an attempt and arm its
    // own timer, so a single unplug could exhaust the whole budget at once and
    // leave overlapping recovery loops behind.
    if (this.recoveryTimer !== null) {
      return;
    }

    this.teardown();
    this.flush();
    this.setState('camera-lost');

    if (this.recoveryAttempts >= MAXIMUM_RECOVERY_ATTEMPTS) {
      this.running = false;
      return;
    }

    this.recoveryAttempts += 1;
    const attempt = this.recoveryAttempts;
    const generation = this.generation;

    this.recoveryTimer = window.setTimeout(() => {
      this.recoveryTimer = null;
      // Anything that stopped or restarted the pipeline in the meantime wins.
      if (!this.running || generation !== this.generation) {
        return;
      }
      this.running = false;
      void this.start();
    }, RECOVERY_BACKOFF_MS * attempt);
  }

  private sample(): void {
    const now = performance.now();
    const rawDeltaMs = now - this.lastSampleAt;
    this.lastSampleAt = now;
    this.samplesSinceReport += 1;

    // A timer firing is not evidence that a camera frame arrived. The two are
    // independent, and conflating them is how a stalled pipeline reports
    // healthy observation: the interval keeps ticking while the decoder is
    // producing nothing, and every tick re-reads the same stale frame.
    const stalled = rawDeltaMs > ON_TIME_SAMPLE_LIMIT_MS;
    const frameIsNew = this.consumeFreshFrame();

    if (stalled || !frameIsNew) {
      if (stalled) {
        this.stalledSamples += 1;
      }
      if (!frameIsNew) {
        this.staleFrames += 1;
      }
      // No time is credited — not the gap, and not the nominal period either.
      // The uncertain interval is excluded entirely rather than partly, because
      // any part of it we credit is a guess about eyes we were not watching.
      //
      // The detector is told the signal is absent, which is precisely what it
      // was. That discards any closure in progress, so a gap cannot be bridged
      // into a blink, and reacquisition is handled by the same rule that
      // governs a lost face.
      this.advanceDetector(now, null, null);
      this.reportDiagnostics(null, rawDeltaMs);
      this.flushIfDue(now);
      return;
    }

    const deltaMs = rawDeltaMs;
    this.elapsedMsSinceReport += deltaMs;

    const scores = this.readEyeScores(now);
    const processed = this.signal.observe(scores, now);
    const assessment = processed.assessment;
    const openness = assessment.openness;

    if (processed.baselineReset) {
      this.baselineResets += 1;
    }
    if (openness !== null && (this.peakOpenness === null || openness > this.peakOpenness)) {
      this.peakOpenness = openness;
    }

    // Only a *good* sample counts as valid observation. A face that is present
    // but unreadable is excluded from the denominator just like an absent one,
    // because a rate built from unreliable readings is not a better number
    // than no number at all.
    if (assessment.quality === 'good') {
      this.validMsSinceReport += deltaMs;
      this.setState('tracking');
      // Tracking again means the camera really did come back, so the recovery
      // budget is restored. A device that flaps without ever producing a usable
      // reading never reaches here and so still runs out of attempts.
      this.recoveryAttempts = 0;
    } else if (assessment.quality === 'limited') {
      this.setState('poor-signal');
    } else {
      this.setState('no-face');
    }

    this.advanceDetector(now, openness, processed);
    this.reportDiagnostics(processed, rawDeltaMs);
    this.flushIfDue(now);
  }

  /**
   * True when the decoder has produced a frame since the last check.
   *
   * `currentTime` on a live `MediaStream` advances with the stream, so an
   * unchanged value means the element handed back the same picture it did last
   * time. Running inference on it would produce a reading that looks perfectly
   * healthy and describes a moment already counted.
   */
  private consumeFreshFrame(): boolean {
    if (this.video === null || this.video.readyState < 2) {
      return false;
    }
    const frameTime = this.video.currentTime;
    if (frameTime === this.lastFrameTime) {
      return false;
    }
    this.lastFrameTime = frameTime;
    return true;
  }

  /**
   * `processed` is null on a sample where no new frame was examined, which is
   * also the case where the detector is told the signal is absent.
   */
  private advanceDetector(
    timestampMs: number,
    openness: number | null,
    processed: ProcessedSample | null,
  ): void {
    // The two eyes' disagreement is a property of the whole closure, not of the
    // frame it happened to end on, so it is accumulated while the closure runs.
    // A closure that included one badly-scored eye cannot be trusted for depth
    // even if the final frame looked fine.
    const disagreement = eyeDisagreement(processed);
    if (this.detector.phase === 'closed') {
      this.closureDisagreement = Math.max(this.closureDisagreement, disagreement);
    }

    const step = applyBlinkSample(this.detector, { timestampMs, openness });
    const wasOpen = this.detector.phase !== 'closed';
    this.detector = step.state;

    if (wasOpen && step.state.phase === 'closed') {
      this.closureDisagreement = disagreement;
    }

    if (step.event !== null) {
      this.blinksSinceReport += 1;
      this.lastBlinkDurationMs = step.event.durationMs;
      this.recordQuality(step.event.peakOpenness, step.event.closedSampleCount, processed);
      this.closureDisagreement = 0;
    }
    if (step.rejected !== null) {
      this.rejections[step.rejected] = (this.rejections[step.rejected] ?? 0) + 1;
      this.closureDisagreement = 0;
    }
  }

  /**
   * Grades a completed closure and files the verdict.
   *
   * The history is bounded: only the completeness verdicts are kept, and only
   * the most recent few hundred. Nothing per-sample survives, and nothing here
   * leaves the renderer — the aggregate is what the interface reads.
   */
  private recordQuality(
    peakOpenness: number,
    closedSampleCount: number,
    processed: ProcessedSample | null,
  ): void {
    const calibration = this.signal.calibration();
    const quality = classifyBlink({
      peakNormalisedClosure: peakOpenness,
      closedSampleCount,
      peakEyeDisagreement: this.closureDisagreement,
      baselineSettled:
        calibration.status === 'sufficient' || calibration.status === 'low-confidence',
      baselineRelearning: calibration.status === 'recalibrating',
      recentGoodRatio: processed?.recentGoodRatio ?? 0,
    });

    this.qualities.push({ completeness: quality.completeness });
    if (this.qualities.length > QUALITY_HISTORY_LIMIT) {
      this.qualities.shift();
    }
  }

  /** `processed` is null for a sample where no new frame was examined. */
  private reportDiagnostics(processed: ProcessedSample | null, rawDeltaMs: number): void {
    if (this.callbacks.onDiagnostics === undefined) {
      return;
    }
    const assessment = processed?.assessment ?? null;
    this.callbacks.onDiagnostics({
      leftEyeScore: processed?.left.raw ?? null,
      rightEyeScore: processed?.right.raw ?? null,
      leftBaseline: processed?.left.baseline ?? null,
      rightBaseline: processed?.right.baseline ?? null,
      leftNormalised: processed?.left.normalised ?? null,
      rightNormalised: processed?.right.normalised ?? null,
      leftBaselineFrozen: processed?.left.baselineFrozen ?? false,
      rightBaselineFrozen: processed?.right.baselineFrozen ?? false,
      openness: assessment?.openness ?? null,
      peakOpenness: this.peakOpenness,
      quality: assessment?.quality ?? 'unusable',
      qualityReason: assessment?.reason ?? null,
      recentGoodRatio: processed?.recentGoodRatio ?? 0,
      detectorPhase: this.detector.phase,
      // Measured from the real gap, not the credited one, so a throttled loop
      // shows the rate it is actually achieving rather than the rate it wants.
      samplesPerSecond: Math.round(1000 / Math.max(rawDeltaMs, 1)),
      inferenceMs: Math.round(this.lastInferenceMs * 10) / 10,
      lastBlinkDurationMs: this.lastBlinkDurationMs,
      rejections: { ...this.rejections },
      blinkCount: this.detector.blinkCount,
      baselineResets: this.baselineResets,
      stalledSamples: this.stalledSamples,
      staleFrames: this.staleFrames,
      recoveryAttempts: this.recoveryAttempts,
      maximumRecoveryAttempts: MAXIMUM_RECOVERY_ATTEMPTS,
      thresholds: {
        closedAtOrAbove: defaultBlinkThresholds.closedAtOrAbove,
        openAtOrBelow: defaultBlinkThresholds.openAtOrBelow,
      },
      calibration: this.signal.calibration(),
      blinkQuality: summariseBlinkQuality(this.qualities),
    });
  }

  private flushIfDue(now: number): void {
    if (now - this.lastReportAt >= REPORT_INTERVAL_MS) {
      this.flush();
      this.lastReportAt = now;
    }
  }

  /**
   * Reads the two eye-blink blendshape scores and lets the quality policy
   * decide whether they may be used.
   *
   * Blendshapes are used rather than raw landmark geometry because they are
   * invariant to head roll, scale, and distance in a way that a raw eyelid
   * aspect ratio is not. What they are *not* invariant to is gaze: the score
   * rises as the upper lid follows the eye downward, so its resting level moves
   * with where the user is looking. That is corrected downstream by
   * `EyeSignalProcessor`, not here — this method's only job is to report what
   * the model said. The landmark array itself is never read, copied, or
   * exported.
   */
  private readEyeScores(timestampMs: number): RawEyeScores {
    if (this.landmarker === null || this.video === null || this.video.readyState < 2) {
      return { faceFound: false, left: null, right: null };
    }

    const startedAt = performance.now();
    const result = this.landmarker.detectForVideo(this.video, timestampMs);
    this.lastInferenceMs = performance.now() - startedAt;

    const blendshapes = result.faceBlendshapes[0]?.categories;
    if (blendshapes === undefined) {
      return { faceFound: false, left: null, right: null };
    }

    return {
      faceFound: true,
      left: blendshapes.find((entry) => entry.categoryName === 'eyeBlinkLeft')?.score ?? null,
      right: blendshapes.find((entry) => entry.categoryName === 'eyeBlinkRight')?.score ?? null,
    };
  }

  /** Sends the accumulated aggregate and starts a new accumulation period. */
  private flush(): void {
    if (this.samplesSinceReport === 0) {
      return;
    }
    this.callbacks.onObservation({
      blinkDelta: this.blinksSinceReport,
      validObservationMs: Math.round(this.validMsSinceReport),
      elapsedMs: Math.round(this.elapsedMsSinceReport),
      cameraState: this.state,
      // Two summary states, so the main process can stand camera-derived
      // reasoning down while the baseline is unsettled. Still counts and
      // categories only — nothing per-sample and nothing image-shaped.
      calibration: this.signal.calibration().status,
      completeBlinkShare: summariseBlinkQuality(this.qualities).completeShare,
    });
    this.resetAggregates();
  }

  private resetAggregates(): void {
    this.blinksSinceReport = 0;
    this.validMsSinceReport = 0;
    this.elapsedMsSinceReport = 0;
    this.samplesSinceReport = 0;
  }

  private setState(state: CameraState): void {
    if (this.state === state) {
      return;
    }
    this.state = state;
    this.callbacks.onStateChange(state);
  }
}

/**
 * Turns a `getUserMedia` rejection into a state the user can act on. The
 * distinctions matter: "you denied permission" and "another app is using the
 * camera" need completely different responses.
 */
export function classifyCameraError(error: unknown): CameraState {
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission-denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-camera';
    case 'NotReadableError':
    case 'AbortError':
      return 'camera-busy';
    default:
      return 'initialisation-failed';
  }
}
