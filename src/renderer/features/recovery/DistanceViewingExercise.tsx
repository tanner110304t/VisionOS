import { useEffect, useRef, useState } from 'react';
import type { Intervention, PerceivedRelief } from '@shared/types/domain';
import { useAppContext } from '@renderer/hooks/useAppContext';

/**
 * The guided distance-viewing break.
 *
 * ## What it asks for, and what it does not claim
 *
 * It asks the user to look at something genuinely far away — across the room,
 * out of a window, at least a few metres. It does **not** dim the screen into a
 * "distant" scene, animate depth, or otherwise imply the display itself has
 * moved. A flat panel is a fixed distance from the eye whatever is drawn on it,
 * and a product that suggested otherwise would be selling an effect it cannot
 * produce.
 *
 * The countdown is a timer for a real-world action, not a measurement. Nothing
 * here verifies that the user looked away, and the copy never suggests it does.
 *
 * ## The three states, and why completion is separate from benefit
 *
 * `ready` → `active` → `finished`, with cancellation available throughout. When
 * the timer completes the user is asked two independent questions: did it help,
 * and did it arrive at a bad moment. Neither is inferred from having completed
 * the exercise — a user can do the whole thing, feel no different, and have
 * been interrupted mid-thought, and that combination is the most useful thing
 * this product could learn.
 *
 * Answering is optional. A skipped answer stays null rather than defaulting.
 */

type Phase = 'ready' | 'active' | 'finished';

export function DistanceViewingExercise({
  intervention,
}: {
  intervention: Intervention;
}): React.JSX.Element {
  const { actions, pending } = useAppContext();
  const [phase, setPhase] = useState<Phase>('ready');
  const [secondsLeft, setSecondsLeft] = useState(intervention.suggestedDurationSeconds);
  const [relief, setRelief] = useState<PerceivedRelief | null>(null);
  const [wasDisruptive, setWasDisruptive] = useState<boolean | null>(null);

  /**
   * Focus moves to the live region when the exercise starts and to the
   * follow-up when it ends, so a screen-reader user is told what happened
   * rather than being left where they were. Nothing traps focus: every phase
   * leaves the rest of the window reachable, and the exercise can be left at
   * any point.
   */
  const activeRef = useRef<HTMLParagraphElement>(null);
  const finishedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (phase === 'active') {
      activeRef.current?.focus();
    }
    if (phase === 'finished') {
      finishedRef.current?.focus();
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'active') {
      return;
    }
    if (secondsLeft <= 0) {
      setPhase('finished');
      return;
    }
    const timer = window.setTimeout(() => {
      setSecondsLeft((remaining) => remaining - 1);
    }, 1000);
    // Cleared on unmount and on every phase change, so leaving the exercise
    // cannot leave a timer running against a component that is gone.
    return () => {
      window.clearTimeout(timer);
    };
  }, [phase, secondsLeft]);

  if (phase === 'ready') {
    return (
      <section className="panel notice--suggestion" aria-live="polite">
        <div className="panel-heading">
          <h2>Look at something far away</h2>
          <span className="panel-note">about {intervention.suggestedDurationSeconds} seconds</span>
        </div>
        <p>
          Find something at least a few metres away — across the room, or out of a window — and rest
          your eyes on it. Looking at a distant object changes what your eyes are doing; looking at
          a picture of one on this screen does not.
        </p>
        <p className="panel-note">Why now: {intervention.reason}</p>

        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            disabled={pending}
            onClick={() => {
              setPhase('active');
            }}
          >
            Start
          </button>
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() => {
              void actions.respondToIntervention({
                interventionId: intervention.id,
                response: 'snoozed',
                postInterventionRating: null,
              });
            }}
          >
            Remind me later
          </button>
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() => {
              void actions.respondToIntervention({
                interventionId: intervention.id,
                response: 'dismissed',
                postInterventionRating: null,
              });
            }}
          >
            Not now
          </button>
        </div>
      </section>
    );
  }

  if (phase === 'active') {
    return (
      <section className="panel notice--suggestion" aria-live="assertive">
        <div className="panel-heading">
          <h2>Looking away</h2>
          <span className="panel-note">{secondsLeft}s</span>
        </div>
        <p ref={activeRef} tabIndex={-1}>
          Keep your eyes on something far away. {secondsLeft} seconds to go.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button"
            onClick={() => {
              // Stopping early is a real answer, not a failure. It is recorded
              // as a dismissal because the break did not happen — and the user
              // is not asked whether a break they did not take helped.
              void actions.respondToIntervention({
                interventionId: intervention.id,
                response: 'dismissed',
                postInterventionRating: null,
              });
            }}
          >
            Stop
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel notice--suggestion" aria-live="polite">
      <div className="panel-heading">
        <h2>Break finished</h2>
      </div>
      <div ref={finishedRef} tabIndex={-1}>
        <p>Two quick questions, both optional.</p>
      </div>

      <fieldset className="field">
        <legend className="field__label-row">How do your eyes feel now?</legend>
        <div className="button-row">
          {(['better', 'same', 'worse'] as const).map((option) => (
            <button
              key={option}
              type="button"
              className={`button${relief === option ? ' button--primary' : ''}`}
              aria-pressed={relief === option}
              onClick={() => {
                setRelief(option);
              }}
            >
              {option === 'better' ? 'Better' : option === 'same' ? 'About the same' : 'Worse'}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="field">
        <legend className="field__label-row">Did this arrive at a bad moment?</legend>
        <div className="button-row">
          <button
            type="button"
            className={`button${wasDisruptive === true ? ' button--primary' : ''}`}
            aria-pressed={wasDisruptive === true}
            onClick={() => {
              setWasDisruptive(true);
            }}
          >
            Yes, bad timing
          </button>
          <button
            type="button"
            className={`button${wasDisruptive === false ? ' button--primary' : ''}`}
            aria-pressed={wasDisruptive === false}
            onClick={() => {
              setWasDisruptive(false);
            }}
          >
            No, timing was fine
          </button>
        </div>
      </fieldset>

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
              postInterventionRating: null,
              // Null when unanswered. Defaulting either of these would be
              // putting words in the user's mouth and would quietly bias every
              // later comparison.
              perceivedRelief: relief,
              wasDisruptive,
            });
          }}
        >
          Done
        </button>
      </div>
    </section>
  );
}
