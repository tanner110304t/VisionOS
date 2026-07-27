import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { BlinkObservationInput, CameraState } from '@shared/contracts/ipc';
import {
  applyBlinkSample,
  createBlinkDetectorState,
  defaultBlinkThresholds,
  type BlinkDetectorState,
} from '@core/vision/blinkDetector';
import {
  assessSample,
  SignalStabilityTracker,
  type QualityReason,
  type RawEyeScores,
  type SignalQuality,
} from '@core/vision/signalQuality';

/**
 * Absolute paths, so they resolve identically under the Vite dev server and
 * under the `app://` scheme used in production. Both are local application
 * assets; nothing here reaches the network.
 */
const WASM_PATH = '/vision/wasm';
const MODEL_PATH = '/vision/models/face_landmarker.task';

/** Target sampling rate. A blink lasts ~100-400 ms, so this gives several samples. */
const SAMPLE_INTERVAL_MS = 1000 / 15;

/** How often aggregate observations are reported to the main process. */
const REPORT_INTERVAL_MS = 1000;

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
  openness: number | null;
  quality: SignalQuality;
  qualityReason: QualityReason;
  recentGoodRatio: number;
  detectorPhase: BlinkDetectorState['phase'];
  samplesPerSecond: number;
  inferenceMs: number;
  lastBlinkDurationMs: number | null;
  rejections: Record<string, number>;
  blinkCount: number;
  thresholds: { closedAtOrAbove: number; openAtOrBelow: number };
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
  private running = false;

  private detector: BlinkDetectorState = createBlinkDetectorState();
  private stability = new SignalStabilityTracker();
  private state: CameraState = 'disabled';

  /** Diagnostics only. Bounded: a single value and a small counter map. */
  private lastInferenceMs = 0;
  private lastBlinkDurationMs: number | null = null;
  private rejections: Record<string, number> = {};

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
    this.setState('starting');
    this.detector = createBlinkDetectorState();
    this.stability.reset();
    this.lastBlinkDurationMs = null;
    this.rejections = {};
    this.resetAggregates();

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, frameRate: 30 },
        audio: false,
      });
    } catch (error) {
      this.running = false;
      this.setState(classifyCameraError(error));
      return;
    }

    try {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
      });
    } catch {
      // The model or WASM could not be loaded. Release the camera immediately
      // rather than holding it open for a pipeline that cannot run.
      await this.stop();
      this.setState('model-unavailable');
      return;
    }

    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = this.stream;
    this.video = video;

    try {
      await video.play();
    } catch {
      await this.stop();
      this.setState('initialisation-failed');
      return;
    }

    this.lastSampleAt = performance.now();
    this.lastReportAt = performance.now();
    this.timer = window.setInterval(() => {
      this.sample();
    }, SAMPLE_INTERVAL_MS);
  }

  /** Releases the camera, the model, and the timer, in that order. */
  async stop(): Promise<void> {
    this.running = false;

    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.stream !== null) {
      // Stopping every track is what actually turns the camera indicator off.
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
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

    this.flush();
    this.setState('disabled');
    return Promise.resolve();
  }

  private sample(): void {
    const now = performance.now();
    const deltaMs = now - this.lastSampleAt;
    this.lastSampleAt = now;
    this.samplesSinceReport += 1;
    this.elapsedMsSinceReport += deltaMs;

    const scores = this.readEyeScores(now);
    const assessment = this.stability.observe(assessSample(scores));
    const openness = assessment.openness;

    // Only a *good* sample counts as valid observation. A face that is present
    // but unreadable is excluded from the denominator just like an absent one,
    // because a rate built from unreliable readings is not a better number
    // than no number at all.
    if (assessment.quality === 'good') {
      this.validMsSinceReport += deltaMs;
      this.setState('tracking');
    } else if (assessment.quality === 'limited') {
      this.setState('poor-signal');
    } else {
      this.setState('no-face');
    }

    const step = applyBlinkSample(this.detector, { timestampMs: now, openness });
    this.detector = step.state;
    if (step.event !== null) {
      this.blinksSinceReport += 1;
      this.lastBlinkDurationMs = step.event.durationMs;
    }
    if (step.rejected !== null) {
      this.rejections[step.rejected] = (this.rejections[step.rejected] ?? 0) + 1;
    }

    this.callbacks.onDiagnostics?.({
      leftEyeScore: scores.left,
      rightEyeScore: scores.right,
      openness,
      quality: assessment.quality,
      qualityReason: assessment.reason,
      recentGoodRatio: this.stability.recentGoodRatio(),
      detectorPhase: this.detector.phase,
      samplesPerSecond: Math.round(1000 / Math.max(deltaMs, 1)),
      inferenceMs: Math.round(this.lastInferenceMs * 10) / 10,
      lastBlinkDurationMs: this.lastBlinkDurationMs,
      rejections: { ...this.rejections },
      blinkCount: this.detector.blinkCount,
      thresholds: {
        closedAtOrAbove: defaultBlinkThresholds.closedAtOrAbove,
        openAtOrBelow: defaultBlinkThresholds.openAtOrBelow,
      },
    });

    if (now - this.lastReportAt >= REPORT_INTERVAL_MS) {
      this.flush();
      this.lastReportAt = now;
    }
  }

  /**
   * Reads the two eye-blink blendshape scores and lets the quality policy
   * decide whether they may be used.
   *
   * Blendshapes are used rather than raw landmark geometry: they are already
   * normalised by the model, so they do not need per-user calibration to mean
   * something, and they are far less sensitive to head roll and distance. The
   * landmark array itself is never read, copied, or exported.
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
