import type { LoadStatus } from '@shared/types/domain';
import { LoadChip } from '@renderer/components/StatusChip';

interface LoadCardProps {
  title: string;
  status: LoadStatus;
}

/**
 * One load category.
 *
 * The explanation and the contributing signals are always rendered with the
 * state, so a value is never presented without saying what produced it. That
 * is a rule from `docs/product-boundaries.md`, not a layout preference: a
 * status the user cannot trace back to an input is one they have no way to
 * disagree with.
 */
export function LoadCard({ title, status }: LoadCardProps): React.JSX.Element {
  return (
    <section className="card">
      <div className="card__head">
        <h3>{title}</h3>
        <LoadChip state={status.state} />
      </div>

      {status.isSimulated ? (
        <p>
          <span className="badge badge--simulated">Simulated data</span>
        </p>
      ) : null}

      <p className="card__note">{status.explanation}</p>

      {status.contributingSignals.length > 0 ? (
        <>
          <h4 style={{ marginTop: 'var(--space-3)' }}>Based on</h4>
          <ul className="record-list">
            {status.contributingSignals.map((signal) => (
              <li key={signal}>
                <span className="card__note">{signal}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
