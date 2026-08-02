/**
 * Rolling blink metrics with an honest denominator.
 *
 * The rule that matters here: **time without a usable signal is excluded from
 * the denominator**, never counted as time spent not blinking. Someone who
 * stepped away has not stopped blinking; we simply did not observe them. Any
 * other choice fabricates a low blink rate out of absence.
 */

export interface BlinkMetricsConfig {
  /** How far back the rolling calculation looks. */
  windowMs: number;
  /** Valid observation required inside the window before a rate is shown. */
  minimumValidObservationMs: number;
  /** Beyond this without a fresh sample, the metrics are stale. */
  stalenessMs: number;
}

export const defaultBlinkMetricsConfig: BlinkMetricsConfig = {
  windowMs: 60_000,
  minimumValidObservationMs: 20_000,
  stalenessMs: 5_000,
};

/**
 * How much the pipeline trusts what it is seeing. Reported alongside every
 * value so a number is never presented without its reliability.
 */
export type SignalState =
  'camera-off' | 'starting' | 'no-face' | 'poor-signal' | 'tracking' | 'stale';

export interface BlinkObservation {
  /** When this observation window ended. */
  timestampMs: number;
  /** Milliseconds of usable face signal this observation represents. */
  validMs: number;
  /** Blinks completed within it. */
  blinks: number;
}

export interface BlinkMetricsState {
  observations: BlinkObservation[];
  totalBlinks: number;
  totalValidMs: number;
  lastBlinkAtMs: number | null;
  lastSampleAtMs: number | null;
}

export function createBlinkMetricsState(): BlinkMetricsState {
  return {
    observations: [],
    totalBlinks: 0,
    totalValidMs: 0,
    lastBlinkAtMs: null,
    lastSampleAtMs: null,
  };
}

/** Adds an observation and drops anything that has aged out of the window. */
export function recordObservation(
  state: BlinkMetricsState,
  observation: BlinkObservation,
  config: BlinkMetricsConfig = defaultBlinkMetricsConfig,
): BlinkMetricsState {
  const cutoff = observation.timestampMs - config.windowMs;
  const observations = [...state.observations, observation].filter(
    (item) => item.timestampMs > cutoff,
  );

  return {
    observations,
    totalBlinks: state.totalBlinks + observation.blinks,
    totalValidMs: state.totalValidMs + observation.validMs,
    lastBlinkAtMs: observation.blinks > 0 ? observation.timestampMs : state.lastBlinkAtMs,
    lastSampleAtMs: observation.timestampMs,
  };
}

export interface BlinkMetricsSummary {
  /** Total completed blinks this session. Always exact. */
  sessionBlinkCount: number;
  /** Whole blinks per minute, or null when there is not enough valid observation. */
  blinksPerMinute: number | null;
  /** Why a rate is unavailable, for the UI to explain rather than show a blank. */
  rateUnavailableReason: 'insufficient-observation' | 'stale' | 'no-signal' | null;
  /** Valid observation inside the current window. */
  validObservationMsInWindow: number;
  /** Milliseconds since the last confidently detected blink, when known. */
  msSinceLastBlink: number | null;
  /** The window the rate describes, so the number has a stated meaning. */
  windowMs: number;
  stale: boolean;
  /**
   * True when the window holds ample usable signal and not one blink.
   *
   * Nobody sits at a screen for twenty seconds of clearly observed face without
   * blinking. A count of zero over that much valid observation is therefore not
   * a fact about the user; it is evidence that the detector has stopped working
   * — a wedged phase, a baseline that no longer describes the eye, a threshold
   * the signal no longer reaches.
   *
   * It is reported separately from every `rateUnavailableReason` because those
   * all describe a *missing* signal, and this is the opposite: the signal is
   * there and is being graded good. That is precisely why it needs saying. Every
   * other failure announces itself somewhere in the interface, while this one
   * shows a camera that says "face detected", a rate of zero, and a count that
   * quietly never moves.
   */
  noBlinksDespiteSignal: boolean;
}

/**
 * Summarises the window. A rate is produced only when enough valid observation
 * exists inside it; otherwise the caller is told why, and shows that instead of
 * a number.
 */
export function summariseBlinkMetrics(
  state: BlinkMetricsState,
  nowMs: number,
  signal: SignalState,
  config: BlinkMetricsConfig = defaultBlinkMetricsConfig,
): BlinkMetricsSummary {
  const cutoff = nowMs - config.windowMs;
  const inWindow = state.observations.filter((item) => item.timestampMs > cutoff);
  const validMs = inWindow.reduce((total, item) => total + item.validMs, 0);
  const blinks = inWindow.reduce((total, item) => total + item.blinks, 0);

  const stale = state.lastSampleAtMs === null || nowMs - state.lastSampleAtMs > config.stalenessMs;

  const base = {
    sessionBlinkCount: state.totalBlinks,
    validObservationMsInWindow: validMs,
    msSinceLastBlink:
      state.lastBlinkAtMs === null || stale ? null : Math.max(0, nowMs - state.lastBlinkAtMs),
    windowMs: config.windowMs,
    stale,
    // Measured on the same window as the rate, so it appears once there is
    // enough observation to draw the conclusion and clears on the first blink.
    noBlinksDespiteSignal: validMs >= config.minimumValidObservationMs && blinks === 0,
  };

  if (signal === 'camera-off' || signal === 'no-face' || signal === 'poor-signal') {
    return { ...base, blinksPerMinute: null, rateUnavailableReason: 'no-signal' };
  }
  if (stale) {
    return { ...base, blinksPerMinute: null, rateUnavailableReason: 'stale' };
  }
  if (validMs < config.minimumValidObservationMs) {
    return { ...base, blinksPerMinute: null, rateUnavailableReason: 'insufficient-observation' };
  }

  // Rounded to a whole number: the underlying signal does not support decimals,
  // and a figure like "14.7 blinks/min" would imply precision we do not have.
  const perMinute = Math.round(blinks / (validMs / 60_000));
  return { ...base, blinksPerMinute: perMinute, rateUnavailableReason: null };
}
