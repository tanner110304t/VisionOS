import { useState } from 'react';
import type { Intervention } from '@shared/types/domain';
import { interventionCatalog } from '@core/interventions/catalog';
import { useAppContext } from '@renderer/hooks/useAppContext';

/**
 * A single, dismissable suggestion. It never blocks the screen, never steals
 * focus, and offers "Done" and "Not now" with equal weight.
 */
export function InterventionPrompt({
  intervention,
}: {
  intervention: Intervention;
}): React.JSX.Element {
  const { actions, pending } = useAppContext();
  const [rating, setRating] = useState<number | null>(null);
  const definition = interventionCatalog[intervention.type];

  return (
    <section className="panel notice--suggestion" aria-live="polite">
      <div className="panel-heading">
        <h2>{definition.title}</h2>
        <span className="panel-note">about {intervention.suggestedDurationSeconds} seconds</span>
      </div>

      <p>{definition.instruction}</p>
      <p className="panel-note">Why now: {intervention.reason}</p>

      <div className="field">
        <div className="field__label-row">
          <label htmlFor="post-rating">
            Optional — how do your eyes feel right now? (0 = fine, 10 = very uncomfortable)
          </label>
          <span className="field__value">{rating ?? '—'}</span>
        </div>
        <input
          id="post-rating"
          type="range"
          min={0}
          max={10}
          step={1}
          value={rating ?? 0}
          onChange={(event) => {
            setRating(Number(event.target.value));
          }}
        />
      </div>

      <div className="button-row">
        <button
          type="button"
          className="button button--primary"
          disabled={pending}
          aria-busy={pending}
          onClick={() => {
            void actions.respondToIntervention({
              interventionId: intervention.id,
              response: 'completed',
              postInterventionRating: rating,
            });
          }}
        >
          I did this
        </button>
        <button
          type="button"
          className="button"
          disabled={pending}
          aria-busy={pending}
          onClick={() => {
            void actions.respondToIntervention({
              interventionId: intervention.id,
              response: 'snoozed',
              postInterventionRating: rating,
            });
          }}
        >
          Remind me later
        </button>
        <button
          type="button"
          className="button"
          disabled={pending}
          aria-busy={pending}
          onClick={() => {
            void actions.respondToIntervention({
              interventionId: intervention.id,
              response: 'dismissed',
              postInterventionRating: rating,
            });
          }}
        >
          Not now
        </button>
      </div>
    </section>
  );
}
