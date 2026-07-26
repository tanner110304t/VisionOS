import { LoadCard } from '@renderer/components/LoadCard';
import { CameraStatusPanel } from '@renderer/features/camera/CameraStatusPanel';
import { DetectorDiagnostics } from '@renderer/features/camera/DetectorDiagnostics';
import type { PipelineDiagnostics } from '@renderer/features/camera/blinkPipeline';
import { Panel } from '@renderer/components/Panel';
import { describeThresholdMinutes, formatClockTime } from '@renderer/app/format';
import { InterventionHistory } from '@renderer/features/interventions/InterventionHistory';
import { InterventionPrompt } from '@renderer/features/interventions/InterventionPrompt';
import { SessionControls } from '@renderer/features/sessions/SessionControls';
import { SessionSummaryPanel } from '@renderer/features/sessions/SessionSummaryPanel';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

export function DashboardScreen({
  diagnostics = null,
}: {
  diagnostics?: PipelineDiagnostics | null;
}): React.JSX.Element {
  const snapshot = useSnapshot();
  const { navigate } = useAppContext();
  const mostRecentCheckIn = snapshot.recentCheckIns[0];

  return (
    <div className="content-column">
      <SessionControls
        session={snapshot.session}
        elapsedSeconds={snapshot.currentSessionElapsedSeconds}
        monitoringEnabled={snapshot.settings.monitoringEnabled}
      />

      {snapshot.pendingIntervention === null ? null : (
        <InterventionPrompt intervention={snapshot.pendingIntervention} />
      )}

      <CameraStatusPanel snapshot={snapshot} />

      <DetectorDiagnostics diagnostics={diagnostics} isDevelopment={snapshot.isDevelopment} />

      <div className="grid-three">
        <LoadCard title="Blink Load" status={snapshot.loads.blink} />
        <LoadCard title="Near-Work Load" status={snapshot.loads.nearWork} />
        <LoadCard title="Ergonomic Load" status={snapshot.loads.ergonomic} />
      </div>

      <Panel
        title="How you are feeling"
        action={
          <button
            type="button"
            className="button"
            onClick={() => {
              navigate('check-in');
            }}
          >
            Record a check-in
          </button>
        }
      >
        {mostRecentCheckIn === undefined ? (
          <p className="panel-note">
            No check-ins recorded yet. A check-in is entirely self-reported and is never used to
            assess your eye health.
          </p>
        ) : (
          <p className="panel-note">
            Last recorded {formatClockTime(mostRecentCheckIn.recordedAt)} — overall discomfort{' '}
            {mostRecentCheckIn.overallDiscomfort}/10, dryness {mostRecentCheckIn.dryness}/10.
          </p>
        )}
      </Panel>

      <InterventionHistory interventions={snapshot.recentInterventions} />

      {snapshot.lastSessionSummary === null ? null : (
        <SessionSummaryPanel summary={snapshot.lastSessionSummary} />
      )}

      <Panel title="What the rules are right now">
        <p className="panel-note">
          Near-Work Load becomes <strong>moderate</strong> after{' '}
          {describeThresholdMinutes(snapshot.thresholds.nearWorkModerateAfterSeconds)} of
          uninterrupted work and <strong>elevated</strong> after{' '}
          {describeThresholdMinutes(snapshot.thresholds.nearWorkElevatedAfterSeconds)}. A gap of{' '}
          {describeThresholdMinutes(snapshot.thresholds.meaningfulBreakSeconds)} or more counts as a
          break and resets it. These are simple comfort heuristics, not clinical measurements.
        </p>
      </Panel>
    </div>
  );
}
