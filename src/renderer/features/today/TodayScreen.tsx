import { describeToday, minutesSinceLastRecovery } from '@renderer/app/todayState';
import { describeThresholdMinutes, formatDuration } from '@renderer/app/format';
import { Card } from '@renderer/components/Card';
import { LoadCard } from '@renderer/components/LoadCard';
import { Metric } from '@renderer/components/Metric';
import { StatusChip } from '@renderer/components/StatusChip';
import { CameraStatusPanel } from '@renderer/features/camera/CameraStatusPanel';
import { DetectorDiagnostics } from '@renderer/features/camera/DetectorDiagnostics';
import type { PipelineDiagnostics } from '@renderer/features/camera/blinkPipeline';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

/**
 * Where things stand right now.
 *
 * The screen answers four questions in order, and nothing else competes for the
 * top of it: what is happening, why, what to do about it, and what has been
 * observed so far. Every figure below the fold carries the reason it is being
 * shown, and any figure the application does not have says so in words rather
 * than showing a zero.
 *
 * There is no combined score here and there will not be one. See
 * `docs/product-boundaries.md`.
 */
export function TodayScreen({
  diagnostics = null,
}: {
  diagnostics?: PipelineDiagnostics | null;
}): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, navigate, pending } = useAppContext();
  const today = describeToday(snapshot);
  const sinceRecovery = minutesSinceLastRecovery(snapshot, new Date());
  const session = snapshot.session;
  const day = snapshot.insights.days.at(-1);

  const runPrimary = (): void => {
    switch (today.primaryAction.kind) {
      case 'start':
        void actions.startSession();
        return;
      case 'resume':
        void actions.resumeSession();
        return;
      case 'pause':
        void actions.pauseSession();
        return;
      case 'open-rescue':
        navigate('rescue');
        return;
      case 'open-settings':
        navigate('settings');
        return;
    }
  };

  return (
    <div className="content-column">
      <header className="screen-head">
        <div className="screen-head__text">
          <h1>Today</h1>
          <p>
            {new Date().toLocaleDateString(undefined, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
            })}
          </p>
        </div>
        {session?.status === 'active' ? (
          <StatusChip tone="low" live>
            Session running
          </StatusChip>
        ) : null}
      </header>

      {/* The one card the screen is about, and the one primary action. */}
      <Card emphasis="focus">
        <div className="row-between">
          <div className="stack stack--tight">
            <h2>{today.headline}</h2>
            <p className="card__note">{today.detail}</p>
          </div>
          <button
            type="button"
            className="button button--primary button--hero"
            disabled={pending}
            aria-busy={pending}
            onClick={runPrimary}
          >
            {today.primaryAction.label}
          </button>
        </div>

        {session === null ? null : (
          <>
            <hr className="divider" />
            <div className="metric-grid">
              <Metric
                label="This session"
                value={formatDuration(snapshot.currentSessionElapsedSeconds)}
                size="hero"
                context={`${formatDuration(session.activeDurationSeconds)} working · ${formatDuration(
                  session.idleDurationSeconds,
                )} away`}
              />
              <Metric
                label="Breaks counted"
                value={String(session.meaningfulBreakCount)}
                context={`A gap of ${describeThresholdMinutes(
                  snapshot.thresholds.meaningfulBreakSeconds,
                )} or more counts as one.`}
              />
              <Metric
                label="Since last recovery"
                value={sinceRecovery === null ? null : `${String(sinceRecovery)} min`}
                absentReason="None completed yet"
                context="Counts only breaks you finished, not ones you dismissed."
              />
            </div>
          </>
        )}

        {today.primaryAction.kind !== 'open-rescue' ? (
          <>
            <hr className="divider" />
            <div className="button-row">
              {session === null ? null : (
                <button
                  type="button"
                  className="button"
                  disabled={pending}
                  onClick={() => {
                    void actions.endSession();
                  }}
                >
                  End session
                </button>
              )}
              {/*
                One press, not two. Somebody whose eyes hurt should not have to
                navigate to a destination and press a second button to be helped
                — so this starts the break itself and then opens the screen that
                guides it. It bypasses quiet hours, the hourly ceiling, and the
                cooldown: those exist to stop the product interrupting people,
                and a request is not an interruption.
              */}
              <button
                type="button"
                className="button"
                disabled={session?.status !== 'active' || pending}
                aria-busy={pending}
                onClick={() => {
                  void actions.requestRescue().then((outcome) => {
                    if (outcome.ok) {
                      navigate('rescue');
                    }
                  });
                }}
              >
                My eyes feel dry, tired, or blurry
              </button>
            </div>
            {/*
              Disabled rather than hidden when no session is running. A control
              that appears and vanishes leaves the user unsure whether it exists;
              a disabled one with the reason beside it does not.
            */}
            <p className="card__note" style={{ marginTop: 'var(--space-2)' }}>
              {session?.status === 'active'
                ? 'Visual Recovery cannot tell why your eyes feel this way and does not try to — ' +
                  'it offers a distance-viewing break, the one thing it can guide reliably.'
                : 'A recovery break attaches to a running session. Start one first.'}
            </p>
          </>
        ) : null}
      </Card>

      <Card title="What has been observed" subtitle="Every figure here says where it came from.">
        <div className="metric-grid">
          <Metric
            label="Continuous work"
            value={
              session === null
                ? null
                : formatDuration(
                    Math.min(snapshot.currentSessionElapsedSeconds, session.activeDurationSeconds),
                  )
            }
            absentReason="No session running"
            context="Time since your last break, from keyboard and mouse idle time only."
          />
          <Metric
            label="Blink rate"
            value={
              snapshot.blinkMetrics.blinksPerMinute === null
                ? null
                : `${String(snapshot.blinkMetrics.blinksPerMinute)}/min`
            }
            absentReason={describeRateAbsence(snapshot.blinkMetrics.rateUnavailableReason)}
            context={`Measured over ${String(snapshot.blinkMetrics.windowSeconds)} seconds of usable eye signal.`}
          />
          <Metric
            label="Blinks this session"
            value={
              snapshot.settings.cameraFeaturesEnabled
                ? String(snapshot.blinkMetrics.sessionBlinkCount)
                : null
            }
            absentReason="Camera off"
            context="Eye closures the local model saw. Not a measure of eye health."
          />
          <Metric
            label="Recoveries today"
            value={day === undefined ? '0' : String(day.recoveriesCompleted)}
            context={
              day === undefined
                ? 'Completed breaks, automatic or requested.'
                : `${String(day.automaticDelivered)} suggested automatically.`
            }
          />
        </div>
      </Card>

      <CameraStatusPanel snapshot={snapshot} />

      <DetectorDiagnostics diagnostics={diagnostics} isDevelopment={snapshot.isDevelopment} />

      <div className="grid-three">
        <LoadCard title="Blink" status={snapshot.loads.blink} />
        <LoadCard title="Near work" status={snapshot.loads.nearWork} />
        <LoadCard title="Ergonomic" status={snapshot.loads.ergonomic} />
      </div>

      <Card title="The rules being applied right now">
        <p className="card__note">
          Near-work load becomes <strong>moderate</strong> after{' '}
          {describeThresholdMinutes(snapshot.thresholds.nearWorkModerateAfterSeconds)} of
          uninterrupted work and <strong>elevated</strong> after{' '}
          {describeThresholdMinutes(snapshot.thresholds.nearWorkElevatedAfterSeconds)}. A gap of{' '}
          {describeThresholdMinutes(snapshot.thresholds.meaningfulBreakSeconds)} or more counts as a
          break and resets it. At most {snapshot.settings.maximumInterventionsPerHour} suggestion
          {snapshot.settings.maximumInterventionsPerHour === 1 ? '' : 's'} an hour will be made.
        </p>
        <p className="card__note">
          These are comfort heuristics drawn from published screen-break conventions. They are not
          clinical thresholds and they are not validated against any outcome.
        </p>
      </Card>
    </div>
  );
}

function describeRateAbsence(
  reason: 'insufficient-observation' | 'stale' | 'no-signal' | null,
): string {
  switch (reason) {
    case 'insufficient-observation':
      return 'Building baseline';
    case 'stale':
      return 'No recent readings';
    case 'no-signal':
      return 'No clear view';
    case null:
      return 'Not available';
  }
}
