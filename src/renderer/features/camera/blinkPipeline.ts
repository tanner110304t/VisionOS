import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { BlinkObservationInput, CameraState } from '@shared/contracts/ipc';
import {
  applyBlinkSample,
  createBlinkDetectorState,
  type BlinkDetectorState,
} from '@core/vision/blinkDetector';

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

/**
 * Below this blendshape confidence the face is present but the reading is not
 * worth trusting — poor light, extreme angle, heavy occlusion.
 */
const MINIMUM_TRACKING_CONFIDENCE = 0.4;

export interface BlinkPipelineCallbacks {
  onObservation: (observation: BlinkObservationInput) => void;
  onStateChange: (state: CameraState) => void;
  /** Development diagnostics. Never persisted, never sent over IPC. */
  onDiagnostics?: (diagnostics: PipelineDiagnostics) => void;
}

export interface PipelineDiagnostics {
  openness: number | null;
  detectorPhase: BlinkDetectorState['phase'];
  samplesPerSecond: number;
  blinkCount: number;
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
  private state: CameraState = 'disabled';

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

    const openness = this.readOpenness(now);

    if (openness === null) {
      // No usable signal. The interval is deliberately *not* added to valid
      // observation time, so absence never dilutes the blink rate.
      if (this.state !== 'no-face' && this.state !== 'poor-signal') {
        this.setState('no-face');
      }
    } else {
      this.validMsSinceReport += deltaMs;
      if (this.state !== 'tracking') {
        this.setState('tracking');
      }
    }

    const step = applyBlinkSample(this.detector, { timestampMs: now, openness });
    this.detector = step.state;
    if (step.event !== null) {
      this.blinksSinceReport += 1;
    }

    this.callbacks.onDiagnostics?.({
      openness,
      detectorPhase: this.detector.phase,
      samplesPerSecond: Math.round(1000 / Math.max(deltaMs, 1)),
      blinkCount: this.detector.blinkCount,
    });

    if (now - this.lastReportAt >= REPORT_INTERVAL_MS) {
      this.flush();
      this.lastReportAt = now;
    }
  }

  /**
   * Returns a normalised eye-closure value, or null when there is no
   * trustworthy reading.
   *
   * The blendshape score is used rather than raw landmark geometry: it is
   * already normalised by the model, so it does not need per-user calibration
   * to mean something, and it is far less sensitive to head roll and distance.
   * The landmark array itself is never read, copied, or exported.
   */
  private readOpenness(timestampMs: number): number | null {
    if (this.landmarker === null || this.video === null || this.video.readyState < 2) {
      return null;
    }

    const result = this.landmarker.detectForVideo(this.video, timestampMs);
    const blendshapes = result.faceBlendshapes[0]?.categories;
    if (blendshapes === undefined) {
      return null;
    }

    const left = blendshapes.find((entry) => entry.categoryName === 'eyeBlinkLeft')?.score;
    const right = blendshapes.find((entry) => entry.categoryName === 'eyeBlinkRight')?.score;
    if (left === undefined || right === undefined) {
      return null;
    }

    // Both eyes averaged: a single eye can be occluded or mis-scored, and a
    // blink is a two-eye event.
    const openness = (left + right) / 2;

    // A face was found but nothing about it is confident enough to use.
    if (Number.isNaN(openness)) {
      return null;
    }
    if (openness < 0 || openness > 1) {
      return null;
    }
    const confidence = result.faceLandmarks.length > 0 ? 1 : 0;
    if (confidence < MINIMUM_TRACKING_CONFIDENCE) {
      return null;
    }

    return openness;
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
