import type { ThresholdConfig } from '@shared/contracts/ipc';
import type {
  MonitoringSession,
  PersistedSession,
  SessionClosureReason,
} from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import { toIsoTimestamp } from '@core/domain/clock';

/**
 * Everything the session engine needs to make a decision. `session` is the part
 * that is persisted and shown; the remaining counters are derived runtime state
 * that the near-work rules read.
 */
export interface SessionRuntimeState {
  session: MonitoringSession;
  /** Active seconds since the last meaningful break. Reset by a qualifying break. */
  continuousNearWorkSeconds: number;
  longestContinuousNearWorkSeconds: number;
  /** Length of the idle stretch currently in progress, in seconds. */
  currentIdleRunSeconds: number;
  /** Guards against crediting the same idle stretch as several breaks. */
  breakCreditedForCurrentIdleRun: boolean;
  /** Completed blinks observed this session. Zero without a camera. */
  blinkCount: number;
  /** Milliseconds during which a usable face signal actually existed. */
  validObservationMs: number;
}

export interface BlinkObservation {
  blinkDelta: number;
  validObservationMs: number;
}

/**
 * Records that the camera pipeline actually processed frames in this session.
 *
 * The single place `cameraEnabled` and `mode` are allowed to change, so the two
 * can never disagree. Monotonic and idempotent: calling it repeatedly, or after
 * the user turns the camera off, changes nothing further. Historical use is a
 * fact about what happened, not a mirror of the current preference.
 *
 * Only an active session can be marked. A paused, ended, or interrupted session
 * is not observing, so nothing can prove capture for it.
 */
export function markCameraUsed(state: SessionRuntimeState): SessionRuntimeState {
  if (state.session.status !== 'active') {
    return state;
  }
  if (state.session.cameraEnabled && state.session.mode === 'activity-and-camera') {
    return state;
  }
  return {
    ...state,
    session: { ...state.session, cameraEnabled: true, mode: 'activity-and-camera' },
  };
}

/**
 * Folds an aggregate blink observation into the session.
 *
 * Only counts and durations arrive here; per-sample openness values never leave
 * the renderer's detector. Observations are ignored unless the session is
 * actively running, so a paused session cannot accumulate blink time.
 */
export function applyBlinkObservation(
  state: SessionRuntimeState,
  observation: BlinkObservation,
): SessionRuntimeState {
  if (state.session.status !== 'active') {
    return state;
  }
  return {
    ...state,
    blinkCount: state.blinkCount + Math.max(0, observation.blinkDelta),
    validObservationMs: state.validObservationMs + Math.max(0, observation.validObservationMs),
  };
}

export interface StartSessionParams {
  id: string;
  startedAt: Date;
}

export function startSession(params: StartSessionParams): SessionRuntimeState {
  return {
    session: {
      id: params.id,
      startedAt: toIsoTimestamp(params.startedAt),
      endedAt: null,
      status: 'active',
      activeDurationSeconds: 0,
      idleDurationSeconds: 0,
      meaningfulBreakCount: 0,
      // A session starts having proven nothing about the camera. These become
      // true only once frames are actually processed — see `markCameraUsed`.
      cameraEnabled: false,
      mode: 'activity-only',
      closureReason: null,
    },
    continuousNearWorkSeconds: 0,
    longestContinuousNearWorkSeconds: 0,
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
    blinkCount: 0,
    validObservationMs: 0,
  };
}

export function pauseSession(state: SessionRuntimeState): Result<SessionRuntimeState> {
  if (state.session.status !== 'active') {
    return err(`Cannot pause a session that is ${state.session.status}.`);
  }
  return ok({
    ...state,
    session: { ...state.session, status: 'paused' },
    // A pause is a deliberate step away from the screen, so the idle run
    // restarts and can earn a break credit once it is long enough.
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
  });
}

export function resumeSession(state: SessionRuntimeState): Result<SessionRuntimeState> {
  if (state.session.status !== 'paused') {
    return err(`Cannot resume a session that is ${state.session.status}.`);
  }
  return ok({
    ...state,
    session: { ...state.session, status: 'active' },
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
  });
}

export function endSession(
  state: SessionRuntimeState,
  endedAt: Date,
  reason: SessionClosureReason,
): Result<SessionRuntimeState> {
  if (state.session.status === 'ended' || state.session.status === 'interrupted') {
    return err('Session has already ended.');
  }
  return ok({
    ...state,
    session: {
      ...state.session,
      status: 'ended',
      endedAt: toIsoTimestamp(endedAt),
      closureReason: reason,
    },
  });
}

/* ----------------------------------------------------------- persistence */

/**
 * Freezes the running counters into the shape written to disk.
 *
 * `checkpointedAt` is the promise that matters on recovery: nothing after this
 * moment was observed, so nothing after it may ever be counted.
 */
export function toPersistedSession(
  state: SessionRuntimeState,
  checkpointedAt: Date,
): PersistedSession {
  return {
    ...state.session,
    continuousNearWorkSeconds: state.continuousNearWorkSeconds,
    longestContinuousNearWorkSeconds: state.longestContinuousNearWorkSeconds,
    currentIdleRunSeconds: state.currentIdleRunSeconds,
    breakCreditedForCurrentIdleRun: state.breakCreditedForCurrentIdleRun,
    checkpointedAt: toIsoTimestamp(checkpointedAt),
    blinkCount: state.blinkCount,
    validObservationSeconds: Math.floor(state.validObservationMs / 1000),
  };
}

/**
 * Closes a session that was still running when the application stopped without
 * an orderly shutdown.
 *
 * The record is closed at its last checkpoint, never at the current time: the
 * gap between the checkpoint and the restart was not observed, so counting it
 * would be inventing working time. Monitoring is deliberately never resumed —
 * observation restarts only when the user asks for it.
 *
 * Idempotent: a session that is already closed is returned unchanged, so
 * repeated startups converge on the same record.
 */
export function reconcileInterruptedSession(session: PersistedSession): PersistedSession {
  if (session.status !== 'active' && session.status !== 'paused') {
    return session;
  }
  return {
    ...session,
    status: 'interrupted',
    endedAt: session.checkpointedAt,
    closureReason: 'interrupted-no-clean-shutdown',
  };
}

/** True for a session that is still running or paused. */
export function isOpenSession(session: Pick<MonitoringSession, 'status'>): boolean {
  return session.status === 'active' || session.status === 'paused';
}

export interface TickInput {
  /** Wall-clock seconds elapsed since the previous tick. */
  deltaSeconds: number;
  /**
   * Seconds since the last keyboard or pointer input, as reported by the
   * operating system. This is a duration only — no input content is read.
   */
  systemIdleSeconds: number;
}

/**
 * Advances a running session by one tick. Paused and ended sessions accumulate
 * nothing, which is what makes "pause" a real guarantee rather than a UI label.
 */
export function applyTick(
  state: SessionRuntimeState,
  input: TickInput,
  thresholds: ThresholdConfig,
): SessionRuntimeState {
  if (state.session.status !== 'active' || input.deltaSeconds <= 0) {
    return state;
  }

  const isIdle = input.systemIdleSeconds >= thresholds.idleThresholdSeconds;

  if (!isIdle) {
    const continuousNearWorkSeconds = state.continuousNearWorkSeconds + input.deltaSeconds;
    return {
      ...state,
      session: {
        ...state.session,
        activeDurationSeconds: state.session.activeDurationSeconds + input.deltaSeconds,
      },
      continuousNearWorkSeconds,
      longestContinuousNearWorkSeconds: Math.max(
        state.longestContinuousNearWorkSeconds,
        continuousNearWorkSeconds,
      ),
      currentIdleRunSeconds: 0,
      breakCreditedForCurrentIdleRun: false,
    };
  }

  const idleRunSeconds = input.systemIdleSeconds;
  const qualifiesAsBreak =
    !state.breakCreditedForCurrentIdleRun && idleRunSeconds >= thresholds.meaningfulBreakSeconds;

  return {
    ...state,
    session: {
      ...state.session,
      idleDurationSeconds: state.session.idleDurationSeconds + input.deltaSeconds,
      meaningfulBreakCount: state.session.meaningfulBreakCount + (qualifiesAsBreak ? 1 : 0),
    },
    continuousNearWorkSeconds: qualifiesAsBreak ? 0 : state.continuousNearWorkSeconds,
    longestContinuousNearWorkSeconds: state.longestContinuousNearWorkSeconds,
    currentIdleRunSeconds: idleRunSeconds,
    breakCreditedForCurrentIdleRun: state.breakCreditedForCurrentIdleRun || qualifiesAsBreak,
  };
}

/** Total observed seconds, used for the session duration shown on the dashboard. */
export function totalTrackedSeconds(state: SessionRuntimeState): number {
  return state.session.activeDurationSeconds + state.session.idleDurationSeconds;
}
