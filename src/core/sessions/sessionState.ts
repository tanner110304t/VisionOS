import type { ThresholdConfig } from '@shared/contracts/ipc';
import type { MonitoringSession } from '@shared/types/domain';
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
      // Camera sensing is not implemented; a session can only ever be
      // activity-only until an optional camera pipeline exists.
      cameraEnabled: false,
      mode: 'activity-only',
    },
    continuousNearWorkSeconds: 0,
    longestContinuousNearWorkSeconds: 0,
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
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

export function endSession(state: SessionRuntimeState, endedAt: Date): Result<SessionRuntimeState> {
  if (state.session.status === 'ended') {
    return err('Session has already ended.');
  }
  return ok({
    ...state,
    session: {
      ...state.session,
      status: 'ended',
      endedAt: toIsoTimestamp(endedAt),
    },
  });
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
