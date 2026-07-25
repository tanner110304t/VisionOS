import type { LoadStatus } from '@shared/types/domain';
import { StatePill } from '@renderer/components/StatePill';

interface LoadCardProps {
  title: string;
  status: LoadStatus;
}

/**
 * Shows one load category. The explanation and the contributing signals are
 * always rendered together with the state, so a value is never presented
 * without saying what produced it.
 */
export function LoadCard({ title, status }: LoadCardProps): React.JSX.Element {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h3>{title}</h3>
        <StatePill state={status.state} />
      </div>

      {status.isSimulated ? (
        <p>
          <span className="badge-simulated">Simulated data</span>
        </p>
      ) : null}

      <p>{status.explanation}</p>

      {status.contributingSignals.length > 0 ? (
        <>
          <p className="panel-note">Based on:</p>
          <ul className="load-card__signals">
            {status.contributingSignals.map((signal) => (
              <li key={signal}>{signal}</li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
