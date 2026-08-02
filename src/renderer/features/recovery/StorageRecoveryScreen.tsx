import { useState } from 'react';
import { Panel } from '@renderer/components/Panel';
import { useAppContext } from '@renderer/hooks/useAppContext';

/**
 * Shown instead of the rest of the application when stored data cannot be read.
 *
 * Writes are blocked in this state, so every other screen would offer controls
 * that cannot work. Deleting the unreadable data is the one action that can
 * succeed, and it is the only one exposed here.
 *
 * On success the main process returns a fresh snapshot with the block cleared,
 * which routes the user into normal onboarding.
 */
export function StorageRecoveryScreen({ detail }: { detail: string }): React.JSX.Element {
  const { actions } = useAppContext();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async (): Promise<void> => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const outcome = await actions.deleteAllData();
      if (outcome.ok) {
        // The snapshot that comes back has no storage error, so this screen is
        // replaced. Nothing else to do here.
        setConfirming(false);
      } else {
        setDeleteError(outcome.error);
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="app-shell">
      <main className="app-main">
        <div className="content-column">
          <Panel title="Your saved data could not be read">
            <p role="alert">
              Visual Recovery could not read the file it stores your history in, so it has stopped
              saving anything new.
            </p>
            <p>
              <strong>Your file has not been changed.</strong> It was left exactly as it is rather
              than being overwritten, in case you or someone else can recover something from it.
            </p>
            <p className="panel-note">Details: {detail}</p>
          </Panel>

          <Panel title="Starting fresh">
            <p>
              The only way to continue in the application is to delete the stored data and begin
              again. This removes every session, suggestion, and check-in on this computer, and
              returns your settings to their defaults.
            </p>
            <p>
              If you would rather try to rescue the file first, close the application and copy it
              somewhere safe before doing this.
            </p>

            <div className="button-row">
              {confirming ? (
                <>
                  <button
                    type="button"
                    className="button button--danger"
                    disabled={deleting}
                    aria-busy={deleting}
                    onClick={() => {
                      void confirmDelete();
                    }}
                  >
                    {deleting ? 'Deleting…' : 'Yes, delete everything permanently'}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={deleting}
                    onClick={() => {
                      setConfirming(false);
                      setDeleteError(null);
                    }}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button button--danger"
                  onClick={() => {
                    setConfirming(true);
                  }}
                >
                  Delete all local data
                </button>
              )}
            </div>

            {deleteError === null ? null : (
              <p className="notice notice--error" role="alert">
                Nothing was deleted, so your data is still exactly as it was. {deleteError}
              </p>
            )}
          </Panel>
        </div>
      </main>
    </div>
  );
}
