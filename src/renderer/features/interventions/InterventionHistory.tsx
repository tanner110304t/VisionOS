import type { Intervention } from '@shared/types/domain';
import { interventionCatalog } from '@core/interventions/catalog';
import { formatClockTime } from '@renderer/app/format';
import { Panel } from '@renderer/components/Panel';

function describeResponse(intervention: Intervention): string {
  switch (intervention.response) {
    case 'completed':
      return 'done';
    case 'dismissed':
      return 'dismissed';
    case 'snoozed':
      return 'snoozed';
    case 'expired':
      return 'no answer';
    case 'pending':
      return 'waiting';
  }
}

export function InterventionHistory({
  interventions,
}: {
  interventions: Intervention[];
}): React.JSX.Element {
  const mostRecent = interventions[0];

  return (
    <Panel title="Recent suggestions">
      {mostRecent === undefined ? (
        <p className="panel-note">
          No suggestions yet. They appear here after a long uninterrupted stretch of work.
        </p>
      ) : (
        <ul className="record-list">
          {interventions.slice(0, 5).map((intervention) => (
            <li key={intervention.id}>
              <span>{interventionCatalog[intervention.type].title}</span>
              <span className="record-list__meta">
                {formatClockTime(intervention.deliveredAt)} · {describeResponse(intervention)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
