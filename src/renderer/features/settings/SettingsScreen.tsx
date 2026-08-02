import { useState } from 'react';
import type {
  InterventionMode,
  ScreenExposureBand,
  UserSettings,
  UserSettingsUpdate,
  WorkingDistance,
} from '@shared/types/domain';
import type { AppSnapshot, PilotExportOutcome } from '@shared/contracts/ipc';
import {
  collectedData,
  neverStoredData,
  processedButNotStoredData,
} from '@core/privacy/dataInventory';
import { Card } from '@renderer/components/Card';
import { ToggleRow } from '@renderer/components/ToggleRow';
import { useAppContext } from '@renderer/hooks/useAppContext';
import { useSnapshot } from '@renderer/hooks/useSnapshot';

/**
 * Settings, grouped by what the user is trying to decide rather than by which
 * module owns the flag.
 *
 * The order is deliberate and runs from most to least consequential: what is
 * observed, when it speaks, how it looks, what it keeps, what may leave the
 * machine, and finally what it is. Someone looking for the delete control
 * should not have to walk past display preferences to reach it.
 *
 * Each group is a top-level component rather than a function declared inside
 * this one. A component defined in a render body is a new component type on
 * every render, so React unmounts and remounts it — and this screen re-renders
 * every time the main process pushes a snapshot, which is once a second during
 * a session. An open delete confirmation would vanish under the user's cursor.
 */
export function SettingsScreen(): React.JSX.Element {
  const snapshot = useSnapshot();
  const { actions, pending } = useAppContext();
  const { settings } = snapshot;

  const update = (change: UserSettingsUpdate): void => {
    void actions.updateSettings(change);
  };

  return (
    <div className="content-column">
      <header className="screen-head">
        <div className="screen-head__text">
          <h1>Settings</h1>
          <p>Everything here takes effect immediately and is stored on this computer.</p>
        </div>
      </header>

      <MonitoringAndCamera snapshot={snapshot} pending={pending} update={update} />
      <InterventionsAndNotifications settings={settings} pending={pending} update={update} />
      <DisplayAndAccessibility />
      <PrivacyAndData snapshot={snapshot} pending={pending} update={update} />
      <PilotParticipation settings={settings} pending={pending} update={update} />
      <AboutAndLimitations snapshot={snapshot} />
    </div>
  );
}

interface GroupProps {
  settings: UserSettings;
  pending: boolean;
  update: (change: UserSettingsUpdate) => void;
}

function MonitoringAndCamera({
  snapshot,
  pending,
  update,
}: {
  snapshot: AppSnapshot;
  pending: boolean;
  update: (change: UserSettingsUpdate) => void;
}): React.JSX.Element {
  const { settings } = snapshot;
  return (
    <Card title="Monitoring and camera">
      <ToggleRow
        title="Enable monitoring"
        description="The master switch. Turning this off ends any running session immediately."
        checked={settings.monitoringEnabled}
        disabled={pending}
        onChange={(checked) => {
          update({ monitoringEnabled: checked });
        }}
      />
      <ToggleRow
        title="Blink monitoring (camera)"
        description={
          snapshot.cameraFeaturesAvailable
            ? 'Optional. While a session is running, frames from your webcam are examined on ' +
              'this computer and discarded. Only a blink total and the seconds of usable eye ' +
              'signal are saved. No image, video, or facial measurement is ever stored or sent.'
            : 'The blink-detection files are not installed. Run “npm run setup:vision” to ' +
              'add them; break reminders work without it.'
        }
        checked={settings.cameraFeaturesEnabled}
        disabled={pending || !snapshot.cameraFeaturesAvailable}
        onChange={(checked) => {
          update({ cameraFeaturesEnabled: checked });
        }}
      />
      <ToggleRow
        title="Launch at startup"
        description="Opens the application when you sign in. It still observes nothing until you start a session."
        checked={settings.launchAtStartup}
        disabled={pending}
        onChange={(checked) => {
          update({ launchAtStartup: checked });
        }}
      />

      <p className="card__note" style={{ marginTop: 'var(--space-3)' }}>
        With the camera off, Visual Recovery works entirely from how long it has been since you last
        used the keyboard or mouse. Break suggestions, the recovery flow, and every setting below
        behave exactly the same; only blink figures are unavailable.
      </p>
      <p className="card__note">
        Closing the window hides Visual Recovery to the system tray; it keeps running and a session
        in progress continues. Pause or End stops the observation. Quit, from the tray menu, exits
        the application.
      </p>
    </Card>
  );
}

function InterventionsAndNotifications({
  settings,
  pending,
  update,
}: GroupProps): React.JSX.Element {
  const { actions } = useAppContext();
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);

  // A successful call means the notification was handed to the operating
  // system, not that the user saw it — so the confirmation says exactly that.
  const sendTest = async (): Promise<void> => {
    const outcome = await actions.sendTestNotification();
    setTestResult(outcome.ok ? { ok: true } : { ok: false, error: outcome.error });
  };

  return (
    <Card title="Interruptions and notifications">
      <div className="field">
        <label htmlFor="intervention-mode">How suggestions reach you</label>
        <select
          id="intervention-mode"
          value={settings.interventionMode}
          disabled={pending}
          onChange={(event) => {
            update({ interventionMode: event.target.value as InterventionMode });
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
            update({
              interventionIntensity: event.target.value as UserSettings['interventionIntensity'],
            });
          }}
        >
          <option value="minimal">Minimal — half as often</option>
          <option value="standard">Standard</option>
          <option value="frequent">Frequent — twice as often</option>
        </select>
      </div>

      <div className="field">
        <label htmlFor="hourly-limit">Never more than</label>
        <select
          id="hourly-limit"
          value={String(settings.maximumInterventionsPerHour)}
          disabled={pending}
          onChange={(event) => {
            update({ maximumInterventionsPerHour: Number(event.target.value) });
          }}
        >
          {[1, 2, 3, 4, 6].map((count) => (
            <option key={count} value={String(count)}>
              {count} suggestion{count === 1 ? '' : 's'} an hour
            </option>
          ))}
        </select>
        <div className="field__hint">
          A hard ceiling applied before any signal is considered. Asking for a break yourself never
          counts against it.
        </div>
      </div>

      <ToggleRow
        title="Quiet hours"
        description="A window during which nothing is suggested at all. Your session keeps running and history keeps accumulating — the product simply does not speak."
        checked={settings.quietHoursEnabled}
        disabled={pending}
        onChange={(checked) => {
          update({ quietHoursEnabled: checked });
        }}
      />

      {settings.quietHoursEnabled ? (
        <div className="grid-two" style={{ marginTop: 'var(--space-3)' }}>
          <MinuteField
            id="quiet-start"
            label="From"
            minute={settings.quietHoursStartMinute}
            onChange={(minute) => {
              update({ quietHoursStartMinute: minute });
            }}
          />
          <MinuteField
            id="quiet-end"
            label="Until"
            minute={settings.quietHoursEndMinute}
            onChange={(minute) => {
              update({ quietHoursEndMinute: minute });
            }}
          />
        </div>
      ) : null}

      <ToggleRow
        title="System notifications"
        description="Only used in assist mode. Suggestions always appear in the window regardless."
        checked={settings.notificationsEnabled}
        disabled={pending}
        onChange={(checked) => {
          update({ notificationsEnabled: checked });
        }}
      />

      <ToggleRow
        title="Ask how a recovery went"
        description="Two optional questions after a break you complete: did it help, and did it arrive at a bad moment. This is the only route the product has to knowing whether it is worth anything — but it is a question at the end of an interruption, and turning it off is reasonable."
        checked={settings.outcomePromptsEnabled}
        disabled={pending}
        onChange={(checked) => {
          update({ outcomePromptsEnabled: checked });
        }}
      />

      <div className="button-row" style={{ marginTop: 'var(--space-3)' }}>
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
          className={testResult.ok ? 'card__note' : 'notice notice--error'}
          role={testResult.ok ? undefined : 'alert'}
          style={{ marginTop: 'var(--space-2)' }}
        >
          {testResult.ok
            ? 'Handed to Windows. If nothing appeared, check notification permissions for this ' +
              'app in Settings › System › Notifications, and that Do not disturb is off.'
            : testResult.error}
        </p>
      )}
    </Card>
  );
}

/**
 * Deliberately a statement rather than a set of switches.
 *
 * Every one of these follows an operating-system preference the user has
 * already expressed. Adding an in-app duplicate would give them two places to
 * set the same thing and one more chance for the two to disagree.
 */
function DisplayAndAccessibility(): React.JSX.Element {
  return (
    <Card
      title="Display and accessibility"
      subtitle="Visual Recovery follows your system preferences rather than adding its own."
    >
      <dl className="definition-list">
        <dt>Motion</dt>
        <dd>
          Animations follow the Windows &ldquo;Show animations&rdquo; setting. With it off, the
          countdown and every transition are still, and nothing is lost — no state in this
          application is communicated by movement alone.
        </dd>
        <dt>Colour</dt>
        <dd>
          No status is carried by colour alone. Each one also has a word and a distinct marker
          shape.
        </dd>
        <dt>Keyboard</dt>
        <dd>
          Every control is reachable by Tab and shows a visible focus ring. Nothing traps focus,
          including during a guided break.
        </dd>
        <dt>Text size</dt>
        <dd>Follows the window zoom (Ctrl and + or −). Layouts reflow rather than clipping.</dd>
      </dl>
    </Card>
  );
}

function PrivacyAndData({
  snapshot,
  pending,
  update,
}: {
  snapshot: AppSnapshot;
  pending: boolean;
  update: (change: UserSettingsUpdate) => void;
}): React.JSX.Element {
  const { actions } = useAppContext();
  const { settings } = snapshot;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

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
    <Card title="Privacy and local data">
      <div className="field">
        <label htmlFor="retention">Keep my records</label>
        <select
          id="retention"
          value={settings.dataRetentionPreference}
          disabled={pending}
          onChange={(event) => {
            update({
              dataRetentionPreference: event.target
                .value as UserSettings['dataRetentionPreference'],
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

      <p className="card__note">Stored at: {snapshot.platform} · local application data folder</p>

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

      <h3 style={{ marginTop: 'var(--space-4)' }}>What is looked at but never kept</h3>
      <ul className="record-list">
        {processedButNotStoredData.map((item) => (
          <li key={item.label}>
            <span>
              <strong>{item.label}</strong> — {item.detail}
            </span>
          </li>
        ))}
      </ul>

      <h3 style={{ marginTop: 'var(--space-4)' }}>What is never stored</h3>
      <ul className="record-list">
        {neverStoredData.map((item) => (
          <li key={item.label}>
            <span>
              <strong>{item.label}</strong> — {item.detail}
            </span>
          </li>
        ))}
      </ul>

      <hr className="divider" />

      {/*
        Export is mentioned next to deletion and never made a condition of it.
        Requiring someone to export before they may delete would be holding
        their own data hostage to a request they did not make.
      */}
      <p className="card__note">
        You can export your records first — see Pilot participation below. Deleting does not require
        it and does not ask again.
      </p>

      <div className="button-row" style={{ marginTop: 'var(--space-3)' }}>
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
        <p className="notice notice--error" role="alert" style={{ marginTop: 'var(--space-2)' }}>
          Nothing was deleted. {deleteError}
        </p>
      )}
      {confirmingDelete ? (
        <p className="card__note" style={{ marginTop: 'var(--space-2)' }}>
          This ends any running session and removes every session, suggestion, and check-in stored
          on this computer, along with your participant code. Your settings return to their
          defaults, including whether you have seen the introduction. It cannot be undone.
        </p>
      ) : null}
    </Card>
  );
}

function PilotParticipation({ settings, pending, update }: GroupProps): React.JSX.Element {
  const { actions } = useAppContext();
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<PilotExportOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runExport = async (): Promise<void> => {
    setExporting(true);
    setError(null);
    setResult(null);
    try {
      const outcome = await actions.exportPilotData();
      if (outcome.ok) {
        setResult(outcome.outcome);
      } else {
        setError(outcome.error);
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card
      title="Pilot participation and export"
      subtitle="Everything here is optional, and nothing leaves this computer until you choose a folder."
    >
      <div className="field">
        <label htmlFor="exposure-band">Roughly how long do you spend on screens each day?</label>
        <select
          id="exposure-band"
          value={settings.dailyScreenExposureBand ?? ''}
          disabled={pending}
          onChange={(event) => {
            const value = event.target.value;
            update({
              dailyScreenExposureBand: value === '' ? null : (value as ScreenExposureBand),
            });
          }}
        >
          <option value="">Prefer not to say</option>
          <option value="under-4-hours">Under 4 hours</option>
          <option value="four-to-six-hours">4 to 6 hours</option>
          <option value="six-to-nine-hours">6 to 9 hours</option>
          <option value="over-nine-hours">Over 9 hours</option>
        </select>
        <div className="field__hint">
          Context for reading your own records back. Nothing in the product uses it to decide
          anything, and it is never shown to you as an assessment.
        </div>
      </div>

      {/*
        Grouped here rather than under monitoring because nothing in the product
        reads it. It is context a person supplies about their own setup, exactly
        like the exposure band above, and putting it beside the controls that do
        change behaviour would imply it changes something.
      */}
      <div className="field">
        <label htmlFor="working-distance">Preferred working distance</label>
        <select
          id="working-distance"
          value={settings.preferredWorkingDistance}
          disabled={pending}
          onChange={(event) => {
            update({
              preferredWorkingDistance: event.target.value as WorkingDistance,
            });
          }}
        >
          <option value="closer">Closer than arm’s length</option>
          <option value="typical">About arm’s length</option>
          <option value="farther">Farther than arm’s length</option>
        </select>
        <div className="field__hint">
          Recorded as a preference. Nothing measures your actual distance in this version, and no
          suggestion changes because of it.
        </div>
      </div>

      <p className="card__note">
        A check-in marked <strong>a starting point</strong> makes later ones easier to compare
        against. There is no reminder to record one, and you are never asked again.
      </p>

      <hr className="divider" />

      <h3>Export your records</h3>
      <p>
        Writes four files and a plain-language data dictionary into a folder you pick: your
        sessions, the suggestions you were shown and how you answered, your check-ins, and a
        manifest. Nothing is uploaded, and no export happens unless you press this.
      </p>
      <ul className="record-list">
        <li>
          <span className="card__note">
            <strong>Not included:</strong> the free-text note on a check-in — only whether a note
            exists. It is the one field that could contain a name or a medical detail, so it stays
            on this computer.
          </span>
        </li>
        <li>
          <span className="card__note">
            <strong>Not included:</strong> any image, video, or facial measurement — the application
            never stores those at all — and no account, device name, or file path.
          </span>
        </li>
        <li>
          <span className="card__note">
            Your files are labelled with a random code generated on this computer, so two exports
            can be recognised as yours without saying who you are.
            {settings.pilotParticipantCode === null
              ? ' It is created the first time you export.'
              : ` Yours is ${settings.pilotParticipantCode}.`}
          </span>
        </li>
      </ul>

      <div className="button-row" style={{ marginTop: 'var(--space-3)' }}>
        <button
          type="button"
          className="button button--primary"
          disabled={exporting || pending}
          aria-busy={exporting}
          onClick={() => {
            void runExport();
          }}
        >
          {exporting ? 'Exporting…' : 'Export my data'}
        </button>
      </div>

      {error === null ? null : (
        <p className="notice notice--error" role="alert" style={{ marginTop: 'var(--space-2)' }}>
          {error}
        </p>
      )}

      {result === null ? null : result.status === 'cancelled' ? (
        <p className="card__note" style={{ marginTop: 'var(--space-2)' }}>
          Cancelled. Nothing was written.
        </p>
      ) : (
        <div className="notice notice--accent" style={{ marginTop: 'var(--space-2)' }}>
          <p style={{ marginBottom: 'var(--space-2)' }}>
            Wrote {result.fileNames.length} files as {result.participantCode}.
          </p>
          <p className="scroll-x" style={{ margin: 0, fontFamily: 'var(--font-mono)' }}>
            {result.directory}
          </p>
        </div>
      )}
    </Card>
  );
}

function AboutAndLimitations({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element {
  return (
    <Card title="About and limitations">
      <dl className="definition-list">
        <dt>Version</dt>
        <dd>{snapshot.appVersion}</dd>
        <dt>Platform</dt>
        <dd>{snapshot.platform}</dd>
        <dt>Blink monitoring</dt>
        <dd>
          {snapshot.cameraFeaturesAvailable
            ? snapshot.settings.cameraFeaturesEnabled
              ? 'On — camera used locally during sessions'
              : 'Available, currently off'
            : 'Detection files not installed'}
        </dd>
        <dt>Mode</dt>
        <dd>{snapshot.isDevelopment ? 'Development' : 'Production'}</dd>
      </dl>

      <hr className="divider" />

      <h3>What this cannot do</h3>
      <ul className="record-list">
        <li>
          <span className="card__note">
            It cannot measure your viewing distance, posture, or whether you are at the screen.
            Working time is inferred from keyboard and mouse idle time, which cannot tell reading
            apart from being away.
          </span>
        </li>
        <li>
          <span className="card__note">
            A blink count is a count of eye closures a local model saw under whatever lighting
            existed. It is not a measure of tear film, dryness, or eye health, and its accuracy
            varies with conditions.
          </span>
        </li>
        <li>
          <span className="card__note">
            The break timings are comfort conventions, not clinical thresholds, and are not
            validated against any outcome.
          </span>
        </li>
      </ul>

      <p className="card__note" style={{ marginTop: 'var(--space-3)' }}>
        Visual Recovery is a general wellness tool and does not diagnose or treat eye conditions.
        Persistent, sudden, one-sided, or severe symptoms should be evaluated by an eye-care
        professional.
      </p>
    </Card>
  );
}

/**
 * A time of day, stored as minutes past local midnight.
 *
 * A native `time` input rather than two selects: it is keyboard-operable, it
 * follows the user's 12- or 24-hour system format without this code having to
 * know which, and it is the control people already know.
 */
function MinuteField({
  id,
  label,
  minute,
  onChange,
}: {
  id: string;
  label: string;
  minute: number;
  onChange: (minute: number) => void;
}): React.JSX.Element {
  const value = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="time"
        value={value}
        onChange={(event) => {
          const [hours, minutes] = event.target.value.split(':');
          const parsed = Number(hours) * 60 + Number(minutes);
          // An empty or half-typed value parses as NaN. Ignoring it leaves the
          // stored window alone rather than resetting it to midnight mid-edit.
          if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 1439) {
            onChange(parsed);
          }
        }}
      />
    </div>
  );
}
