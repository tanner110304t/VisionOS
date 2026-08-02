import { Card } from '@renderer/components/Card';
import { EmptyState } from '@renderer/components/EmptyState';
import { DistanceViewingExercise } from '@renderer/features/recovery/DistanceViewingExercise';
import { InterventionPrompt } from '@renderer/features/interventions/InterventionPrompt';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

/**
 * The recovery destination.
 *
 * When something is waiting, this screen is that one thing, with the rest of
 * the interface deliberately quiet around it — a guided break that has to
 * compete with four cards of statistics is not guided.
 *
 * When nothing is waiting, it is the manual route: the user saying their eyes
 * feel bad now, whatever the timing rules think. That path exists because every
 * automatic decision this product makes can be wrong, and someone who is
 * uncomfortable should not have to wait for the product to agree.
 */
export function RescueScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, pending } = useAppContext();
  const suggestion = snapshot.pendingIntervention;
  const sessionActive = snapshot.session?.status === 'active';

  if (suggestion !== null) {
    return (
      <div className="content-column">
        <header className="screen-head">
          <div className="screen-head__text">
            <h1>Recovery</h1>
            <p>
              {suggestion.origin === 'user-requested'
                ? 'You asked for this one.'
                : 'Suggested by the timing rules. You can leave it at any point.'}
            </p>
          </div>
        </header>

        {/*
          A distance-viewing reset gets the guided exercise; everything else
          keeps the plain prompt. The exercise is worth the extra surface only
          where there is something to guide — a timed break against a real
          distant target — and dressing a one-line suggestion in the same
          ceremony would be interface for its own sake.
        */}
        {suggestion.type === 'distance-viewing-reset' ? (
          <DistanceViewingExercise intervention={suggestion} />
        ) : (
          <InterventionPrompt intervention={suggestion} />
        )}
      </div>
    );
  }

  return (
    <div className="content-column">
      <header className="screen-head">
        <div className="screen-head__text">
          <h1>Recovery</h1>
          <p>Available whenever you want it, whatever the timing rules think.</p>
        </div>
      </header>

      <Card emphasis="focus">
        <div className="stack">
          <h2>My eyes feel dry, tired, or blurry</h2>
          <p>
            This starts a short distance-viewing break straight away. It ignores quiet hours, the
            hourly limit, and any cooldown — those exist to stop this product interrupting you, and
            asking for help is not an interruption.
          </p>
          <p className="card__note">
            Visual Recovery cannot tell why your eyes feel this way and does not try to. It offers
            the one thing it can guide reliably. If discomfort keeps coming back, or is sudden,
            severe, or affects one eye, please see an eye-care professional — nothing here should
            delay that.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="button button--primary button--hero"
              disabled={!sessionActive || pending}
              aria-busy={pending}
              onClick={() => {
                void actions.requestRescue();
              }}
            >
              Start a recovery break
            </button>
          </div>
          {sessionActive ? null : (
            <p className="notice notice--warning">
              A recovery break attaches to a running session, and none is running. Start one on
              Today first — nothing is observed until you do.
            </p>
          )}
        </div>
      </Card>

      <Card title="What a recovery break is">
        <p>
          Looking at something genuinely far away — across a room, or out of a window — for about
          twenty seconds. It is ordinary comfort guidance, drawn from published screen-break
          conventions.
        </p>
        <p className="card__note">
          It is not a treatment, and nothing here measures whether it worked. If you are asked
          afterwards how your eyes feel, that answer is yours: it is stored as you gave it and never
          turned into a score.
        </p>
      </Card>

      {snapshot.recentInterventions.length === 0 ? (
        <Card title="Recent breaks">
          <EmptyState kind="nothing-yet" title="No breaks recorded yet">
            They appear here once you have taken or dismissed one.
          </EmptyState>
        </Card>
      ) : null}
    </div>
  );
}
