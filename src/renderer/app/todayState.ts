import type { AppSnapshot } from '@shared/contracts/ipc';

/**
 * Which situation the Today screen is in, and therefore what its one primary
 * action should be.
 *
 * A pure function rather than a chain of conditionals inside the component, for
 * two reasons. The states are mutually exclusive and the ordering between them
 * matters — a pending suggestion outranks "you have been working a while", and
 * a blocked setting outranks both — so the precedence is worth stating once,
 * somewhere it can be read and asserted. And a screen with more than one thing
 * competing to be the primary action is a screen with none.
 *
 * This decides *presentation*, not policy. Every fact it reads was already
 * decided in the main process; nothing here changes what the product does.
 */
export type TodaySituation =
  /** Monitoring is switched off in Settings, so nothing can run. */
  | 'monitoring-disabled'
  /** Monitoring is on, but no session is running. */
  | 'idle'
  /** A session is running and nothing needs answering. */
  | 'monitoring'
  /** A suggestion is waiting for an answer. Outranks everything below. */
  | 'recovery-suggested'
  /** A session exists but is paused. */
  | 'paused';

export interface TodayPresentation {
  situation: TodaySituation;
  /** The single sentence describing where things stand, in plain words. */
  headline: string;
  /** Why, when there is a why worth stating. */
  detail: string;
  primaryAction: {
    label: string;
    /** `navigate` sends the user somewhere; the rest are session commands. */
    kind: 'start' | 'resume' | 'pause' | 'open-rescue' | 'open-settings';
  };
}

export function describeToday(snapshot: AppSnapshot): TodayPresentation {
  if (snapshot.pendingIntervention !== null) {
    return {
      situation: 'recovery-suggested',
      headline: 'A short recovery break is suggested',
      detail: snapshot.pendingIntervention.reason,
      primaryAction: { label: 'Take the break', kind: 'open-rescue' },
    };
  }

  if (!snapshot.settings.monitoringEnabled) {
    return {
      situation: 'monitoring-disabled',
      headline: 'Monitoring is turned off',
      detail: 'Nothing is being observed and no suggestions will be made.',
      primaryAction: { label: 'Open settings', kind: 'open-settings' },
    };
  }

  const status = snapshot.session?.status ?? null;

  if (status === 'paused') {
    return {
      situation: 'paused',
      headline: 'Paused',
      detail: 'Nothing is being observed. Your session is kept and resumes where it left off.',
      primaryAction: { label: 'Resume', kind: 'resume' },
    };
  }

  if (status === 'active') {
    return {
      situation: 'monitoring',
      headline: describeWorkingHeadline(snapshot),
      detail: snapshot.loads.nearWork.explanation,
      primaryAction: { label: 'Pause', kind: 'pause' },
    };
  }

  return {
    situation: 'idle',
    headline: 'Not monitoring',
    detail: 'Nothing is being observed until you start a session.',
    primaryAction: { label: 'Start a session', kind: 'start' },
  };
}

/**
 * The headline while a session runs.
 *
 * Continuous near-work time is the one figure that is always available when a
 * session is active — it comes from system idle time, not the camera — so it
 * leads. Anything camera-derived would leave the headline empty on a machine
 * with no webcam, or worse, quietly change meaning when the camera dropped out.
 */
function describeWorkingHeadline(snapshot: AppSnapshot): string {
  const minutes = Math.floor(snapshot.currentSessionElapsedSeconds / 60);
  if (minutes < 1) {
    return 'Monitoring — just started';
  }
  return `Monitoring — ${String(minutes)} minute${minutes === 1 ? '' : 's'} into this session`;
}

/**
 * How long since a recovery was completed, in whole minutes, or null when none
 * has been completed in the records the renderer can see.
 *
 * Deliberately reads only completed ones. A suggestion that was dismissed did
 * not produce a break, and counting it would make the figure say the opposite
 * of what it claims.
 */
export function minutesSinceLastRecovery(snapshot: AppSnapshot, now: Date): number | null {
  const completed = snapshot.recentInterventions.filter(
    (item) => item.response === 'completed' && item.respondedAt !== null,
  );
  let mostRecent: number | null = null;
  for (const item of completed) {
    const at = Date.parse(item.respondedAt ?? '');
    if (Number.isNaN(at)) {
      continue;
    }
    mostRecent = mostRecent === null ? at : Math.max(mostRecent, at);
  }
  if (mostRecent === null) {
    return null;
  }
  return Math.max(0, Math.floor((now.getTime() - mostRecent) / 60_000));
}
