import { useState } from 'react';
import type { Intervention, PerceivedRelief } from '@shared/types/domain';
import { interventionCatalog } from '@core/interventions/catalog';
import { ChoiceGroup } from '@renderer/components/ChoiceGroup';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

/**
 * A single suggestion that is not the guided distance break.
 *
 * ## The outcome questions
 *
 * Until now this screen collected only a 0–10 comfort rating, while the two
 * questions the product actually needs — did it help, and did it arrive at a
 * bad moment — were asked solely at the end of the guided distance exercise.
 * Every other kind of suggestion therefore produced a completion with no
 * outcome attached, which is a completion that tells nobody anything.
 *
 * They are asked after the user says they did it, not before, so the prompt
 * stays a suggestion rather than a form. Both answers are optional and stay
 * null when skipped: defaulting either one would be putting words in the
 * user's mouth, and every later comparison would inherit that answer.
 *
 * The whole follow-up is skipped when outcome prompts are turned off. A
 * question at the end of an interruption is itself an interruption, and
 * refusing it is a reasonable thing to want.
 */
export function InterventionPrompt({
  intervention,
}: {
  intervention: Intervention;
}): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, pending } = useAppContext();
  const [rating, setRating] = useState<number | null>(null);
  const [relief, setRelief] = useState<PerceivedRelief | null>(null);
  const [wasDisruptive, setWasDisruptive] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const definition = interventionCatalog[intervention.type];

  const complete = (): void => {
    void actions.respondToIntervention({
      interventionId: intervention.id,
      response: 'completed',
      postInterventionRating: rating,
      perceivedRelief: relief,
      wasDisruptive,
    });
  };

  if (asking) {
    return (
      <section className="card card--focus" aria-live="polite">
        <div className="card__head">
          <div className="card__title-group">
            <h2>Done</h2>
            <p className="card__note">Two quick questions, both optional.</p>
          </div>
        </div>

        <ChoiceGroup<PerceivedRelief>
          legend="How do your eyes feel now?"
          choices={[
            { value: 'better', label: 'Better' },
            { value: 'same', label: 'About the same' },
            { value: 'worse', label: 'Worse' },
          ]}
          value={relief}
          onChange={setRelief}
          hint="Your own account. It is stored as you gave it and never turned into a score."
        />

        <ChoiceGroup<boolean>
          legend="Did this arrive at a bad moment?"
          choices={[
            { value: true, label: 'Yes, bad timing' },
            { value: false, label: 'No, timing was fine' },
          ]}
          value={wasDisruptive}
          onChange={setWasDisruptive}
          hint="A separate question. A break can help and still have interrupted something."
        />

        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            disabled={pending}
            aria-busy={pending}
            onClick={complete}
          >
            Save
          </button>
          <button
            type="button"
            className="button button--ghost"
            disabled={pending}
            onClick={complete}
          >
            Skip these
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card card--focus" aria-live="polite">
      <div className="card__head">
        <div className="card__title-group">
          <h2>{definition.title}</h2>
          <p className="card__note">about {intervention.suggestedDurationSeconds} seconds</p>
        </div>
      </div>

      <p>{definition.instruction}</p>
      <p className="card__note">Why now: {intervention.reason}</p>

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

      {/* "I did this" and "Not now" carry equal weight. Nothing here blocks the
          screen, steals focus, or makes declining harder than accepting. */}
      <div className="button-row">
        <button
          type="button"
          className="button button--primary"
          disabled={pending}
          aria-busy={pending}
          onClick={() => {
            if (snapshot.settings.outcomePromptsEnabled) {
              setAsking(true);
              return;
            }
            complete();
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
            // A dismissal is never asked how it felt: nothing happened to feel
            // anything about, and asking would manufacture an outcome for a
            // break that was not taken.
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
