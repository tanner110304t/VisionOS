import type { MonitoringSession } from '@shared/types/domain';
import { formatDuration } from '@renderer/app/format';
import { useAppContext } from '@renderer/hooks/useAppContext';

interface SessionControlsProps {
  session: MonitoringSession | null;
  elapsedSeconds: number;
  monitoringEnabled: boolean;
}

function statusText(session: MonitoringSession | null, monitoringEnabled: boolean): string {
  if (!monitoringEnabled) {
    return 'Monitoring is turned off in Settings';
  }
  if (session === null) {
    return 'Not monitoring — nothing is being observed';
  }
  switch (session.status) {
    case 'active':
      return 'Monitoring — session running';
    case 'paused':
      return 'Paused — nothing is being observed';
    case 'ended':
      return 'Session ended';
    case 'interrupted':
      return 'Previous session ended without a clean shutdown';
  }
}

export function SessionControls({
  session,
  elapsedSeconds,
  monitoringEnabled,
}: SessionControlsProps): React.JSX.Element {
  const { actions, pending } = useAppContext();
  const isActive = session?.status === 'active';
  const isPaused = session?.status === 'paused';
  const hasSession = isActive || isPaused;

  return (
    <section className="panel">
      <div className="row-between">
        <div>
          <div className="panel-note">{statusText(session, monitoringEnabled)}</div>
          <div className="session-duration">{formatDuration(elapsedSeconds)}</div>
          {session === null ? null : (
            <div className="panel-note">
              {formatDuration(session.activeDurationSeconds)} working ·{' '}
              {formatDuration(session.idleDurationSeconds)} away · {session.meaningfulBreakCount}{' '}
              break
              {session.meaningfulBreakCount === 1 ? '' : 's'}
            </div>
          )}
        </div>

        <div className="button-row">
          {!hasSession ? (
            <button
              type="button"
              className="button button--primary"
              disabled={!monitoringEnabled || pending}
              aria-busy={pending}
              onClick={() => {
                void actions.startSession();
              }}
            >
              Start session
            </button>
          ) : null}

          {isActive ? (
            <button
              type="button"
              className="button"
              disabled={pending}
              aria-busy={pending}
              onClick={() => {
                void actions.pauseSession();
              }}
            >
              Pause
            </button>
          ) : null}

          {isPaused ? (
            <button
              type="button"
              className="button button--primary"
              disabled={pending}
              aria-busy={pending}
              onClick={() => {
                void actions.resumeSession();
              }}
            >
              Resume
            </button>
          ) : null}

          {hasSession ? (
            <button
              type="button"
              className="button"
              disabled={pending}
              aria-busy={pending}
              onClick={() => {
                void actions.endSession();
              }}
            >
              End session
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
