import type { SessionSummary } from '@shared/types/domain';
import { formatDateTime, formatDuration } from '@renderer/app/format';
import { Panel } from '@renderer/components/Panel';

/**
 * The summary of the last completed session. It stays available after
 * navigating away because it lives in the main process, not in this component.
 */
export function SessionSummaryPanel({ summary }: { summary: SessionSummary }): React.JSX.Element {
  const { session } = summary;
  return (
    <Panel title="Last session">
      <dl className="definition-list">
        <dt>Started</dt>
        <dd>{formatDateTime(session.startedAt)}</dd>

        <dt>Ended</dt>
        <dd>{session.endedAt === null ? 'unknown' : formatDateTime(session.endedAt)}</dd>

        <dt>Working time</dt>
        <dd>{formatDuration(session.activeDurationSeconds)}</dd>

        <dt>Time away</dt>
        <dd>{formatDuration(session.idleDurationSeconds)}</dd>

        <dt>Breaks</dt>
        <dd>{summary.session.meaningfulBreakCount}</dd>

        <dt>Longest stretch without a break</dt>
        <dd>{formatDuration(summary.longestContinuousNearWorkSeconds)}</dd>

        <dt>Suggestions</dt>
        <dd>
          {summary.interventionsDelivered} shown · {summary.interventionsCompleted} done ·{' '}
          {summary.interventionsDismissed} dismissed
        </dd>

        <dt>Check-ins</dt>
        <dd>{summary.checkInCount}</dd>
      </dl>
    </Panel>
  );
}
