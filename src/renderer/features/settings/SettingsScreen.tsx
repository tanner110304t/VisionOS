import { useState } from 'react';
import type { InterventionMode } from '@shared/types/domain';
import {
  collectedData,
  neverStoredData,
  processedButNotStoredData,
} from '@core/privacy/dataInventory';
import { Panel } from '@renderer/components/Panel';
import { ToggleRow } from '@renderer/components/ToggleRow';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

export function SettingsScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, pending } = useAppContext();
  const { settings } = snapshot;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);

  // A successful call means the notification was handed to the operating
  // system, not that the user saw it — so the confirmation says exactly that.
  const sendTest = async (): Promise<void> => {
    const outcome = await actions.sendTestNotification();
    setTestResult(outcome.ok ? { ok: true } : { ok: false, error: outcome.error });
  };

  // The confirmation stays open until deletion is confirmed to have succeeded.
  // Closing it on failure would imply data was removed when it was not.
  const confirmDelete = async (): Promise<void> => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const outcome = await actions.deleteAllData();
      if (outcome.ok) {
        setConfirmingDelete(false);
      } else {
        setDeleteError(outcome.error);
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="content-column">
      <Panel title="Monitoring">
        <ToggleRow
          title="Enable monitoring"
          description="The master switch. Turning this off ends any running session immediately."
          checked={settings.monitoringEnabled}
          disabled={pending}
          onChange={(checked) => {
            void actions.updateSettings({ monitoringEnabled: checked });
          }}
        />
        <ToggleRow
          title="Blink monitoring (camera)"
          description={
            snapshot.cameraFeaturesAvailable
              ? 'Optional. Uses your webcam on this computer while a session is running, to ' +
                'count blinks. Video and face measurements are never saved or sent anywhere.'
              : 'The blink-detection files are not installed. Run “npm run setup:vision” to ' +
                'add them; break reminders work without it.'
          }
          checked={settings.cameraFeaturesEnabled}
          disabled={pending || !snapshot.cameraFeaturesAvailable}
          onChange={(checked) => {
            void actions.updateSettings({ cameraFeaturesEnabled: checked });
          }}
        />
        <ToggleRow
          title="Launch at startup"
          description="Opens the application when you sign in. It still does not observe anything until you start a session."
          checked={settings.launchAtStartup}
          disabled={pending}
          onChange={(checked) => {
            void actions.updateSettings({ launchAtStartup: checked });
          }}
        />
        <ToggleRow
          title="System notifications"
          description="Only used in assist mode. Suggestions always appear in the window regardless."
          checked={settings.notificationsEnabled}
          disabled={pending}
          onChange={(checked) => {
            void actions.updateSettings({ notificationsEnabled: checked });
          }}
        />
        <div className="button-row">
          <button
            type="button"
            className="button"
            disabled={pending}
            aria-busy={pending}
            onClick={() => {
              void sendTest();
            }}
          >
            Send a test notification
          </button>
        </div>
        {testResult === null ? null : (
          <p
            className={testResult.ok ? 'panel-note' : 'notice notice--error'}
            role={testResult.ok ? undefined : 'alert'}
          >
            {testResult.ok
              ? 'Sent. If nothing appeared, check notification permissions for this app in ' +
                'your operating-system settings.'
              : testResult.error}
          </p>
        )}

        <p className="panel-note">
          Closing this window hides Visual Recovery to the system tray; it keeps running and a
          session in progress continues. Pause or End stops the observation. Quit, from the tray
          menu, exits the application.
        </p>
      </Panel>

      <Panel title="How suggestions reach you">
        <div className="field">
          <label htmlFor="intervention-mode">Suggestion mode</label>
          <select
            id="intervention-mode"
            value={settings.interventionMode}
            disabled={pending}
            onChange={(event) => {
              void actions.updateSettings({
                interventionMode: event.target.value as InterventionMode,
              });
            }}
          >
            <option value="passive">Passive — suggestions wait in the window</option>
            <option value="assist">Assist — also send a quiet system notification</option>
          </select>
          <div className="field__hint">
            Nothing interrupts your work or takes over the screen in either mode.
          </div>
        </div>

        <div className="field">
          <label htmlFor="intervention-intensity">How often</label>
          <select
            id="intervention-intensity"
            value={settings.interventionIntensity}
            disabled={pending}
            onChange={(event) => {
              void actions.updateSettings({
                interventionIntensity: event.target.value as typeof settings.interventionIntensity,
              });
            }}
          >
            <option value="minimal">Minimal — half as often</option>
            <option value="standard">Standard</option>
            <option value="frequent">Frequent — twice as often</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="working-distance">Preferred working distance</label>
          <select
            id="working-distance"
            value={settings.preferredWorkingDistance}
            disabled={pending}
            onChange={(event) => {
              void actions.updateSettings({
                preferredWorkingDistance: event.target
                  .value as typeof settings.preferredWorkingDistance,
              });
            }}
          >
            <option value="closer">Closer than arm’s length</option>
            <option value="typical">About arm’s length</option>
            <option value="farther">Farther than arm’s length</option>
          </select>
          <div className="field__hint">
            Recorded as a preference. Nothing measures your actual distance in this version.
          </div>
        </div>
      </Panel>

      <Panel title="Your data">
        <div className="field">
          <label htmlFor="retention">Keep my records</label>
          <select
            id="retention"
            value={settings.dataRetentionPreference}
            disabled={pending}
            onChange={(event) => {
              void actions.updateSettings({
                dataRetentionPreference: event.target
                  .value as typeof settings.dataRetentionPreference,
              });
            }}
          >
            <option value="session-only">Only while the app is open</option>
            <option value="thirty-days">For 30 days</option>
            <option value="keep-until-deleted">Until I delete them</option>
          </select>
          <div className="field__hint">
            {settings.dataRetentionPreference === 'session-only'
              ? 'No session, suggestion, or check-in records are written to disk. Your app ' +
                'settings are still stored locally so your preferences are remembered. Any ' +
                'stored history was removed as soon as you chose this, and the current session ' +
                'stays in this window only until you quit.'
              : settings.dataRetentionPreference === 'thirty-days'
                ? 'Records older than 30 days are removed from disk straight away, and again ' +
                  'every time anything is saved.'
                : 'Records are kept on this computer until you delete them.'}
          </div>
        </div>

        <p className="panel-note">Stored at: {snapshot.platform} · local application data folder</p>

        <h3>What is stored</h3>
        <ul className="record-list">
          {collectedData.map((item) => (
            <li key={item.label}>
              <span>
                <strong>{item.label}</strong> — {item.detail}
              </span>
            </li>
          ))}
        </ul>

        <h3 style={{ marginTop: '1rem' }}>What is looked at but never kept</h3>
        <ul className="record-list">
          {processedButNotStoredData.map((item) => (
            <li key={item.label}>
              <span>
                <strong>{item.label}</strong> — {item.detail}
              </span>
            </li>
          ))}
        </ul>

        <h3 style={{ marginTop: '1rem' }}>What is never stored</h3>
        <ul className="record-list">
          {neverStoredData.map((item) => (
            <li key={item.label}>
              <span>
                <strong>{item.label}</strong> — {item.detail}
              </span>
            </li>
          ))}
        </ul>

        <div className="button-row" style={{ marginTop: '1rem' }}>
          {confirmingDelete ? (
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
                  setConfirmingDelete(false);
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
              disabled={pending}
              onClick={() => {
                setConfirmingDelete(true);
              }}
            >
              Delete all local data
            </button>
          )}
        </div>
        {deleteError === null ? null : (
          <p className="notice notice--error" role="alert">
            Nothing was deleted. {deleteError}
          </p>
        )}
        {confirmingDelete ? (
          <p className="panel-note">
            This ends any running session and removes every session, suggestion, and check-in stored
            on this computer. Your settings return to their defaults, including whether you have
            seen the introduction. It cannot be undone.
          </p>
        ) : null}
      </Panel>

      <Panel title="About">
        <dl className="definition-list">
          <dt>Version</dt>
          <dd>{snapshot.appVersion}</dd>
          <dt>Platform</dt>
          <dd>{snapshot.platform}</dd>
          <dt>Blink monitoring</dt>
          <dd>
            {snapshot.cameraFeaturesAvailable
              ? settings.cameraFeaturesEnabled
                ? 'On — camera used locally during sessions'
                : 'Available, currently off'
              : 'Detection files not installed'}
          </dd>
          <dt>Mode</dt>
          <dd>{snapshot.isDevelopment ? 'Development' : 'Production'}</dd>
        </dl>
        <p className="panel-note" style={{ marginTop: '0.75rem' }}>
          Visual Recovery is a general wellness tool and does not diagnose or treat eye conditions.
          Persistent, sudden, one-sided, or severe symptoms should be evaluated by an eye-care
          professional.
        </p>
      </Panel>
    </div>
  );
}
