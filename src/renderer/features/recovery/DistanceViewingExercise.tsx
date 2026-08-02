import { useEffect, useRef, useState } from 'react';
import type { Intervention, PerceivedRelief } from '@shared/types/domain';
import { ChoiceGroup } from '@renderer/components/ChoiceGroup';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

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
 * The ring exists so the remaining time can be read at a glance from across a
 * desk — while looking at something else, which is the entire point — rather
 * than requiring the user to watch a number on the screen they were asked to
 * look away from.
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
 * Answering is optional, and a skipped answer stays null rather than
 * defaulting. The questions are omitted entirely when the user has turned
 * outcome prompts off.
 */

type Phase = 'ready' | 'active' | 'finished';

export function DistanceViewingExercise({
  intervention,
}: {
  intervention: Intervention;
}): React.JSX.Element {
  const snapshot = useSnapshot();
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

  const finish = (): void => {
    void actions.respondToIntervention({
      interventionId: intervention.id,
      response: 'completed',
      postInterventionRating: null,
      // Null when unanswered. Defaulting either of these would be putting words
      // in the user's mouth and would quietly bias every later comparison.
      perceivedRelief: relief,
      wasDisruptive,
    });
  };

  if (phase === 'ready') {
    return (
      <section className="card card--focus" aria-live="polite">
        <div className="card__head">
          <div className="card__title-group">
            <h2>Look at something far away</h2>
            <p className="card__note">about {intervention.suggestedDurationSeconds} seconds</p>
          </div>
        </div>
        <p>
          Find something at least a few metres away — across the room, or out of a window — and rest
          your eyes on it. Looking at a distant object changes what your eyes are doing; looking at
          a picture of one on this screen does not.
        </p>
        <p className="card__note">Why now: {intervention.reason}</p>

        <div className="button-row">
          <button
            type="button"
            className="button button--primary button--hero"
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
    const elapsed = intervention.suggestedDurationSeconds - secondsLeft;
    const progress =
      intervention.suggestedDurationSeconds === 0
        ? 1
        : elapsed / intervention.suggestedDurationSeconds;

    return (
      <section className="card card--focus" aria-live="assertive">
        <div className="card__head">
          <div className="card__title-group">
            <h2>Looking away</h2>
            <p className="card__note">Keep your eyes on something distant.</p>
          </div>
        </div>

        <div style={{ display: 'grid', placeItems: 'center', padding: 'var(--space-4) 0' }}>
          {/*
            Decorative: the seconds remaining are also in the sentence below,
            which is what a screen reader announces. A ring nobody can see
            should not be announced twice.
          */}
          <div className="ring" style={{ '--progress': progress } as React.CSSProperties}>
            <span className="ring__value" aria-hidden="true">
              {secondsLeft}
            </span>
          </div>
        </div>

        <p ref={activeRef} tabIndex={-1}>
          {secondsLeft} second{secondsLeft === 1 ? '' : 's'} to go.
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

  if (!snapshot.settings.outcomePromptsEnabled) {
    return (
      <section className="card card--focus" aria-live="polite">
        <div className="card__head">
          <div className="card__title-group">
            <h2>Break finished</h2>
          </div>
        </div>
        <div ref={finishedRef} tabIndex={-1}>
          <p>That is the whole break. Back to it.</p>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            disabled={pending}
            aria-busy={pending}
            onClick={finish}
          >
            Done
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card card--focus" aria-live="polite">
      <div className="card__head">
        <div className="card__title-group">
          <h2>Break finished</h2>
          <p className="card__note">Two quick questions, both optional.</p>
        </div>
      </div>
      <div ref={finishedRef} tabIndex={-1} />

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
          onClick={finish}
        >
          Done
        </button>
      </div>
    </section>
  );
}
