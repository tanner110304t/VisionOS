import { useAppContext } from '@renderer/hooks/useAppContext';

/**
 * The user asking for a recovery break, rather than waiting to be offered one.
 *
 * ## Why this is a first-class control
 *
 * Everything else in this product decides *for* the user when to say something,
 * and every one of those decisions can be wrong. This is the path that does not
 * depend on the timing rules being right: someone whose eyes feel bad now can
 * act on that now, whatever the detector thinks.
 *
 * It deliberately bypasses quiet hours, the hourly ceiling, and the cooldown.
 * Those exist to stop the product interrupting people; a request is not an
 * interruption, and applying them here would mean refusing to help someone who
 * asked for help. The service records it as `user-requested` so it can never be
 * pooled with automatic suggestions when judging whether the timing works.
 *
 * ## What it does not do
 *
 * It does not ask what is wrong, offer a list of symptoms to pick from, or
 * change what it suggests based on any of that. The product cannot tell those
 * possibilities apart and would only be theatre if it pretended to. It offers
 * the one action it can guide honestly.
 */
export function RescueButton({ disabled }: { disabled: boolean }): React.JSX.Element {
  const { actions, pending } = useAppContext();

  return (
    <div className="rescue">
      <button
        type="button"
        className="button button--primary rescue__button"
        disabled={disabled || pending}
        aria-busy={pending}
        onClick={() => {
          void actions.requestRescue();
        }}
      >
        My eyes feel dry, tired, or blurry
      </button>
      <p className="panel-note rescue__note">
        Starts a short recovery break now. Visual Recovery cannot tell why your eyes feel this way
        and does not try to — it offers a distance-viewing break, which is the one thing it can
        guide reliably.
      </p>
    </div>
  );
}
