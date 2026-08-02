// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraState } from '@shared/contracts/ipc';

/**
 * Lifecycle behaviour of the camera pipeline, with the camera and the landmark
 * model replaced by fakes.
 *
 * What this can prove: that resources are acquired once, released on every
 * exit path, and never duplicated by overlapping start/stop calls; that an
 * unexpectedly ended track is recovered from a bounded number of times; that a
 * late-resolving acquisition cannot install itself into a stopped pipeline.
 *
 * What it cannot prove: that Windows actually raises these events, that a real
 * webcam releases its indicator, or that lock and sleep behave as expected on
 * real hardware. Those are physical tests and are listed as such.
 */

class FakeTrack {
  stopped = false;
  readonly listeners = new Map<string, Set<() => void>>();

  stop(): void {
    this.stopped = true;
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** Simulates the device disappearing, a permission revocation, or a seizure. */
  end(): void {
    for (const listener of this.listeners.get('ended') ?? []) {
      listener();
    }
  }

  get listenerCount(): number {
    return this.listeners.get('ended')?.size ?? 0;
  }
}

class FakeStream {
  constructor(readonly track = new FakeTrack()) {}
  getTracks(): FakeTrack[] {
    return [this.track];
  }
}

const landmarkerInstances: { closed: boolean }[] = [];
let streams: FakeStream[] = [];
let getUserMediaCalls = 0;
let getUserMediaBehaviour: 'resolve' | 'deny' | 'pending' = 'resolve';
let pendingResolve: ((stream: FakeStream) => void) | null = null;

/**
 * What the fake model reports for both eyes. Null means no face, which is the
 * default and what every lifecycle test below expects; a number drives the
 * sampling tests that need real readings to flow through the detector.
 */
const face = vi.hoisted(() => ({ score: null as number | null }));

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: (): Promise<object> => Promise.resolve({}) },
  FaceLandmarker: {
    createFromOptions: (): Promise<object> => {
      const instance = {
        closed: false,
        close(): void {
          instance.closed = true;
        },
        detectForVideo: (): { faceBlendshapes: unknown[] } =>
          face.score === null
            ? { faceBlendshapes: [] }
            : {
                faceBlendshapes: [
                  {
                    categories: [
                      { categoryName: 'eyeBlinkLeft', score: face.score },
                      { categoryName: 'eyeBlinkRight', score: face.score },
                    ],
                  },
                ],
              },
      };
      landmarkerInstances.push(instance);
      return Promise.resolve(instance);
    },
  },
}));

const { BlinkPipeline } = await import('@renderer/features/camera/blinkPipeline');
type PipelineDiagnostics = Parameters<
  NonNullable<ConstructorParameters<typeof BlinkPipeline>[0]['onDiagnostics']>
>[0];

/** The pipeline's target sampling interval, mirrored so tests can step by one. */
const SAMPLE_PERIOD_MS = 1000 / 15;

interface Harness {
  pipeline: InstanceType<typeof BlinkPipeline>;
  states: CameraState[];
  observations: { blinkDelta: number; validObservationMs: number; elapsedMs: number }[];
}

/** The stream at `index`, failing the test rather than returning undefined. */
function streamAt(index: number): FakeStream {
  const stream = streams[index];
  if (stream === undefined) {
    throw new Error(`Expected a camera stream at index ${String(index)}`);
  }
  return stream;
}

function makePipeline(): Harness {
  const states: CameraState[] = [];
  const observations: Harness['observations'] = [];
  const pipeline = new BlinkPipeline({
    onObservation: (observation) => observations.push(observation),
    onStateChange: (state) => states.push(state),
  });
  return { pipeline, states, observations };
}

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  landmarkerInstances.length = 0;
  getUserMediaCalls = 0;
  getUserMediaBehaviour = 'resolve';
  pendingResolve = null;
  face.score = null;

  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: (): Promise<FakeStream> => {
        getUserMediaCalls += 1;
        if (getUserMediaBehaviour === 'deny') {
          const error = new Error('denied');
          error.name = 'NotAllowedError';
          return Promise.reject(error);
        }
        const stream = new FakeStream();
        streams.push(stream);
        if (getUserMediaBehaviour === 'pending') {
          return new Promise<FakeStream>((resolve) => {
            pendingResolve = resolve;
          });
        }
        return Promise.resolve(stream);
      },
    },
  });

  // jsdom has no media playback; a resolved play() is enough for the pipeline.
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: (): Promise<void> => Promise.resolve(),
  });
  // jsdom reports readyState 0 and a frozen currentTime. The pipeline reads both
  // to tell a live camera from a stalled one, so a live one is simulated here:
  // ready, with a clock that advances like a real stream.
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4,
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    get: () => performance.now() / 1000,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('acquiring and releasing the camera', () => {
  it('opens the camera exactly once for one start', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    expect(getUserMediaCalls).toBe(1);
    expect(pipeline.isRunning()).toBe(true);
    await pipeline.stop();
  });

  it('ignores a second start while already running', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    await pipeline.start();
    expect(getUserMediaCalls).toBe(1);
    await pipeline.stop();
  });

  it('stops every track and closes the model on stop', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    await pipeline.stop();

    expect(streams[0]?.track.stopped).toBe(true);
    expect(landmarkerInstances[0]?.closed).toBe(true);
    expect(pipeline.isRunning()).toBe(false);
  });

  it('removes its track listener so a stopped pipeline cannot be revived', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    const track = streams[0]?.track;
    expect(track?.listenerCount).toBe(1);

    await pipeline.stop();
    expect(track?.listenerCount).toBe(0);
  });

  it('is safe to stop twice', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    await pipeline.stop();
    await expect(pipeline.stop()).resolves.toBeUndefined();
  });

  it('is safe to stop before ever starting', async () => {
    const { pipeline } = makePipeline();
    await expect(pipeline.stop()).resolves.toBeUndefined();
    expect(getUserMediaCalls).toBe(0);
  });

  it('reports a refused permission rather than pretending to run', async () => {
    getUserMediaBehaviour = 'deny';
    const { pipeline, states } = makePipeline();
    await pipeline.start();

    expect(states).toContain('permission-denied');
    expect(pipeline.isRunning()).toBe(false);
  });
});

describe('a stalled sampling loop cannot invent observation time', () => {
  /**
   * The loop credits the gap since the previous sample as time it was watching.
   * That is true at one sampling period and false at a minute — which is
   * exactly what a throttled background renderer produces. Crediting it would
   * turn a stalled loop into a full minute of "usable eye signal" derived from
   * a single frame.
   *
   * This is the accounting half of the background-monitoring defect. The other
   * half — stopping the throttling — is a `BrowserWindow` setting and can only
   * be confirmed on Windows.
   */
  it('credits at most a few sampling periods from one sample', async () => {
    /**
     * Throttling is not the same as time passing: the callback fires *once*
     * after a long silence, rather than catching up on everything it missed.
     * Advancing fake timers replays every tick, which is the opposite, so the
     * clock is driven independently here to produce a single delayed sample.
     */
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);

    const { pipeline, observations } = makePipeline();
    await pipeline.start();

    // A minute passes with the loop asleep, then it fires exactly once.
    clock = 60_000;
    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS);
    await pipeline.stop();

    const totalElapsed = observations.reduce((sum, item) => sum + item.elapsedMs, 0);
    // Zero, not "a bit". The whole interval is uncertain — the loop was not
    // scheduled and nothing was watching — so no part of it is credited. A
    // partial credit would still be a guess about eyes we did not see.
    expect(totalElapsed).toBe(0);
  });

  it('credits nothing when the decoder produced no new frame', async () => {
    // The timer firing is not evidence a camera frame arrived. A video element
    // that keeps handing back the same picture would otherwise be read as a
    // steady, healthy signal.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // A video whose currentTime never advances: the loop runs, the camera does not.
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get: () => 0,
    });

    const { pipeline, observations } = makePipeline();
    await pipeline.start();

    for (let tick = 0; tick < 40; tick += 1) {
      clock += SAMPLE_PERIOD_MS;
      await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS);
    }
    await pipeline.stop();

    const totalValid = observations.reduce((sum, item) => sum + item.validObservationMs, 0);
    const totalElapsed = observations.reduce((sum, item) => sum + item.elapsedMs, 0);

    expect(totalValid).toBe(0);
    // Forty ticks over more than two seconds credit at most the single frame
    // that was genuinely new — the first one after the camera opened. Every
    // repeat of it is worth nothing, which is the point.
    expect(totalElapsed).toBeLessThanOrEqual(Math.ceil(SAMPLE_PERIOD_MS));
  });

  it('never reports more usable signal than elapsed time', async () => {
    const { pipeline, observations } = makePipeline();
    await pipeline.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await pipeline.stop();

    for (const observation of observations) {
      expect(observation.validObservationMs).toBeLessThanOrEqual(observation.elapsedMs);
    }
  });
});

describe('a stop that overtakes a slow start', () => {
  it('releases a camera that arrives after the pipeline was stopped', async () => {
    getUserMediaBehaviour = 'pending';
    const { pipeline } = makePipeline();
    const starting = pipeline.start();

    // The session ends, the screen locks, or monitoring is switched off while
    // the operating system is still deciding about the camera.
    await pipeline.stop();

    const stream = streamAt(0);
    pendingResolve?.(stream);
    await starting;

    // The late arrival is released rather than left open with nothing watching.
    expect(stream.track.stopped).toBe(true);
    expect(pipeline.isRunning()).toBe(false);
  });

  it('does not start sampling after a stop', async () => {
    getUserMediaBehaviour = 'pending';
    const { pipeline } = makePipeline();
    const starting = pipeline.start();
    await pipeline.stop();
    pendingResolve?.(streamAt(0));
    await starting;

    // If a timer had been installed, advancing the clock would drive it.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pipeline.isRunning()).toBe(false);
  });
});

describe('suspension by the operating system', () => {
  it('releases the camera and says why', async () => {
    const { pipeline, states } = makePipeline();
    await pipeline.start();
    await pipeline.stop('suspended');

    expect(states.at(-1)).toBe('suspended');
    expect(streams[0]?.track.stopped).toBe(true);
  });

  it('opens a fresh camera on resume rather than reusing the released one', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    await pipeline.stop('suspended');
    await pipeline.start();

    expect(getUserMediaCalls).toBe(2);
    expect(streams).toHaveLength(2);
    expect(streams[0]?.track.stopped).toBe(true);
    expect(streams[1]?.track.stopped).toBe(false);
    await pipeline.stop();
  });
});

describe('a camera that stops without being asked', () => {
  it('reports the loss instead of reporting a steady absence of faces', async () => {
    const { pipeline, states } = makePipeline();
    await pipeline.start();
    streams[0]?.track.end();

    expect(states).toContain('camera-lost');
    await pipeline.stop();
  });

  it('releases the model when the track ends', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    streams[0]?.track.end();

    expect(landmarkerInstances[0]?.closed).toBe(true);
    await pipeline.stop();
  });

  it('retries a bounded number of times and then gives up', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();

    // Every reopened camera immediately dies again.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      streams.at(-1)?.track.end();
      await vi.advanceTimersByTimeAsync(10_000);
    }

    // One initial open plus the recovery budget, and not one more however many
    // times the device fails afterwards.
    expect(getUserMediaCalls).toBe(4);
    expect(pipeline.isRunning()).toBe(false);
  });

  it('does not attempt recovery once deliberately stopped', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    await pipeline.stop();

    const before = getUserMediaCalls;
    streams[0]?.track.end();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(getUserMediaCalls).toBe(before);
  });

  it('gives a new session a full recovery budget again', async () => {
    // The budget belongs to a run, not to the object. A session that survived
    // three device hiccups must not leave the next session with no retries.
    const { pipeline } = makePipeline();
    await pipeline.start();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      streams.at(-1)?.track.end();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(pipeline.isRunning()).toBe(false);

    // The session ends and a new one begins.
    await pipeline.stop();
    const afterStop = getUserMediaCalls;
    await pipeline.start();

    streams.at(-1)?.track.end();
    await vi.advanceTimersByTimeAsync(10_000);

    // One deliberate open plus at least one recovery attempt.
    expect(getUserMediaCalls).toBeGreaterThan(afterStop + 1);
    await pipeline.stop();
  });

  it('spends one attempt when several tracks end at once', async () => {
    // Losing a device ends every track it carries. Each `ended` event must not
    // spend its own attempt or arm its own timer, or one unplug would burn the
    // whole budget and leave overlapping recovery loops behind.
    const { pipeline } = makePipeline();
    await pipeline.start();

    const track = streams[0]?.track;
    track?.end();
    track?.end();
    track?.end();

    await vi.advanceTimersByTimeAsync(10_000);

    // The initial open plus exactly one retry.
    expect(getUserMediaCalls).toBe(2);
    await pipeline.stop();
  });

  it('leaves no timer behind when stopped mid-recovery', async () => {
    const { pipeline } = makePipeline();
    await pipeline.start();
    streams[0]?.track.end();

    // Stop while the backoff is still pending.
    await pipeline.stop();
    const before = getUserMediaCalls;
    await vi.advanceTimersByTimeAsync(30_000);

    expect(getUserMediaCalls).toBe(before);
  });
});

describe('sampling survives being stopped and started again', () => {
  /**
   * The regression for the reported field failure: the count reached
   * twenty-six, stopped for good, and did not come back when the session was
   * ended and another started.
   *
   * The cause was in the baseline estimator rather than the lifecycle — see
   * `tests/unit/detectorRecovery.test.ts` — but the symptom the user could see
   * was a pipeline that produced nothing across session boundaries. This drives
   * the real pipeline through three full sessions and insists each one observes
   * and counts, so a future defect anywhere between the timer and the detector
   * that leaves the sampler at zero is caught here rather than on a webcam.
   */

  /** Advances the fake clock one sampling period, holding `score` for it. */
  async function sampleAt(score: number): Promise<void> {
    face.score = score;
    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS);
  }

  /** Settles the baseline, then blinks `count` times at the given resting level. */
  async function workFor(resting: number, count: number): Promise<void> {
    for (let index = 0; index < 60; index += 1) await sampleAt(resting);
    for (let blink = 0; blink < count; blink += 1) {
      for (let index = 0; index < 4; index += 1) await sampleAt(0.97);
      for (let index = 0; index < 8; index += 1) await sampleAt(resting);
    }
  }

  function totals(observations: Harness['observations']): {
    blinks: number;
    validMs: number;
  } {
    return {
      blinks: observations.reduce((sum, item) => sum + item.blinkDelta, 0),
      validMs: observations.reduce((sum, item) => sum + item.validObservationMs, 0),
    };
  }

  it('counts blinks in every one of three consecutive sessions', async () => {
    const { pipeline, observations } = makePipeline();

    for (let session = 1; session <= 3; session += 1) {
      observations.length = 0;
      await pipeline.start();
      await workFor(0.05, 10);
      await pipeline.stop();

      const { blinks, validMs } = totals(observations);
      expect(blinks, `session ${String(session)} counted no blinks`).toBeGreaterThanOrEqual(8);
      expect(validMs, `session ${String(session)} observed nothing`).toBeGreaterThan(0);
    }
  });

  it('counts in a later session held at a resting level the first never saw', async () => {
    // The physical sequence exactly: a first session facing the camera, then a
    // second worked entirely from a lowered gaze. The second used to report
    // nothing at all.
    const { pipeline, observations } = makePipeline();

    await pipeline.start();
    await workFor(0.05, 10);
    await pipeline.stop();

    observations.length = 0;
    await pipeline.start();
    await workFor(0.6, 10);
    await pipeline.stop();

    expect(totals(observations).blinks).toBeGreaterThanOrEqual(8);
  });

  it('keeps counting after the gaze changes inside a single session', async () => {
    const { pipeline, observations } = makePipeline();
    await pipeline.start();

    await workFor(0.05, 5);
    observations.length = 0;
    await workFor(0.6, 10);
    await pipeline.stop();

    expect(totals(observations).blinks).toBeGreaterThanOrEqual(8);
  });
});

describe('completeness classification through the real pipeline', () => {
  /**
   * The classifier is pure and tested on its own in
   * `tests/unit/blinkClassification.test.ts`. What this adds is that the
   * pipeline actually feeds it — the depth reaches it, the calibration state
   * reaches it, and the verdicts accumulate. A classifier nothing calls is the
   * failure mode worth guarding against here.
   */
  function makeDiagnosticPipeline(): {
    pipeline: InstanceType<typeof BlinkPipeline>;
    latest: () => PipelineDiagnostics | null;
  } {
    let latest: PipelineDiagnostics | null = null;
    const pipeline = new BlinkPipeline({
      onObservation: () => undefined,
      onStateChange: () => undefined,
      onDiagnostics: (diagnostics) => {
        latest = diagnostics;
      },
    });
    return { pipeline, latest: () => latest };
  }

  async function sampleAt(score: number): Promise<void> {
    face.score = score;
    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS);
  }

  /** Settles the baseline, then blinks to a stated depth `count` times. */
  async function blinkTo(depth: number, count: number): Promise<void> {
    for (let index = 0; index < 60; index += 1) await sampleAt(0.05);
    for (let blink = 0; blink < count; blink += 1) {
      for (let index = 0; index < 4; index += 1) await sampleAt(depth);
      for (let index = 0; index < 8; index += 1) await sampleAt(0.05);
    }
  }

  it('classifies deep closures as complete', async () => {
    const { pipeline, latest } = makeDiagnosticPipeline();
    await pipeline.start();
    await blinkTo(0.99, 10);
    await pipeline.stop();

    const quality = latest()?.blinkQuality;
    expect(quality?.completeCount ?? 0).toBeGreaterThanOrEqual(8);
    expect(quality?.probableIncompleteCount).toBe(0);
  });

  it('classifies shallow closures as probably incomplete', async () => {
    // Deep enough to be counted as a blink, not deep enough to look complete.
    const { pipeline, latest } = makeDiagnosticPipeline();
    await pipeline.start();
    await blinkTo(0.58, 10);
    await pipeline.stop();

    const quality = latest()?.blinkQuality;
    expect(quality?.probableIncompleteCount ?? 0).toBeGreaterThanOrEqual(8);
    expect(quality?.completeCount).toBe(0);
  });

  it('withholds the share until enough closures have been classified', async () => {
    const { pipeline, latest } = makeDiagnosticPipeline();
    await pipeline.start();
    await blinkTo(0.99, 5);
    await pipeline.stop();

    expect(latest()?.blinkQuality.completeShare).toBeNull();
    expect(latest()?.blinkQuality.shareUnavailableReason).toBe('insufficient-classified-blinks');
  });

  it('reports calibration progress rather than an unexplained pause', async () => {
    const { pipeline, latest } = makeDiagnosticPipeline();
    await pipeline.start();

    face.score = 0.05;
    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS * 5);
    expect(latest()?.calibration.status).toBe('learning');

    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS * 60);
    expect(latest()?.calibration.status).toBe('sufficient');
    await pipeline.stop();
  });

  it('starts each run with no verdicts carried over from the last', async () => {
    const { pipeline, latest } = makeDiagnosticPipeline();
    await pipeline.start();
    await blinkTo(0.99, 10);
    await pipeline.stop();

    await pipeline.start();
    face.score = 0.05;
    await vi.advanceTimersByTimeAsync(SAMPLE_PERIOD_MS * 5);

    expect(latest()?.blinkQuality.completeCount).toBe(0);
    await pipeline.stop();
  });
});
