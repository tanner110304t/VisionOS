import { useState } from 'react';
import { Panel } from '@renderer/components/Panel';
import { useAppContext } from '@renderer/hooks/useAppContext';

const STEPS = 3;

/**
 * Plain-language onboarding. It states the product boundary before anything is
 * observed, and it never asks for camera permission — no camera code exists.
 */
export function OnboardingScreen(): React.JSX.Element {
  const { actions } = useAppContext();
  const [step, setStep] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Onboarding is shown before the shell, so it cannot rely on the shared error
  // banner. A failure here has to be visible and retryable on this screen.
  const finish = async (): Promise<void> => {
    setSaving(true);
    setSaveError(null);
    try {
      const outcome = await actions.completeOnboarding();
      if (!outcome.ok) {
        setSaveError(outcome.error);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="content-column">
      <Panel>
        <h1>Welcome to Vision Workload</h1>
        <p className="panel-note">
          Step {step + 1} of {STEPS}
        </p>
      </Panel>

      {step === 0 ? <WhatItDoes /> : null}
      {step === 1 ? <WhatItIsNot /> : null}
      {step === 2 ? <YouAreInControl /> : null}

      {saveError === null ? null : (
        <div className="notice notice--error" role="alert">
          Your choice could not be saved, so the app has not finished setting up. {saveError}
        </div>
      )}

      <div className="button-row">
        {step > 0 ? (
          <button
            type="button"
            className="button"
            onClick={() => {
              setStep((current) => current - 1);
            }}
          >
            Back
          </button>
        ) : null}

        {step < STEPS - 1 ? (
          <button
            type="button"
            className="button button--primary"
            onClick={() => {
              setStep((current) => current + 1);
            }}
          >
            Continue
          </button>
        ) : (
          <button
            type="button"
            className="button button--primary"
            disabled={saving}
            aria-busy={saving}
            onClick={() => {
              void finish();
            }}
          >
            {saving
              ? 'Saving…'
              : saveError === null
                ? 'I understand — go to the dashboard'
                : 'Try again'}
          </button>
        )}
      </div>
    </div>
  );
}

function WhatItDoes(): React.JSX.Element {
  return (
    <Panel title="What this application does">
      <p>
        It helps you notice long stretches of uninterrupted screen work and suggests short, ordinary
        breaks — such as looking at something further away for a few seconds.
      </p>
      <p>
        While a session is running it reads one thing from your computer: how many seconds have
        passed since you last used the keyboard or mouse. That timing is all it uses to tell working
        time apart from break time.
      </p>
      <p>Everything it records stays on this computer. Nothing is sent anywhere.</p>
    </Panel>
  );
}

function WhatItIsNot(): React.JSX.Element {
  return (
    <Panel title="What this application does not do">
      <p>
        <strong>
          This is a general wellness tool. It is not a medical device and it does not provide
          medical advice.
        </strong>
      </p>
      <p>It does not:</p>
      <ul>
        <li>diagnose, screen for, or monitor any eye condition;</li>
        <li>measure the health of your eyes;</li>
        <li>detect damage or predict vision loss;</li>
        <li>replace an eye examination.</li>
      </ul>
      <p>
        If your eyes hurt, your vision changes, or discomfort persists, speak to a qualified eye
        care professional. Nothing shown here should delay that.
      </p>
    </Panel>
  );
}

function YouAreInControl(): React.JSX.Element {
  return (
    <Panel title="You stay in control">
      <ul>
        <li>Nothing is observed until you press Start.</li>
        <li>You can pause, resume, or end a session at any time, from the app or the tray icon.</li>
        <li>
          Closing the window <strong>hides Vision Workload to the system tray</strong> rather than
          shutting it down, so a running session keeps going. Pause or End stops the observation;
          Quit, from the tray menu, exits the application entirely.
        </li>
        <li>
          Camera features are optional and <strong>not part of this version</strong>. No camera is
          opened, and you will never be asked for camera permission without choosing it first.
        </li>
        <li>Settings has a control that deletes everything stored on this computer.</li>
      </ul>
    </Panel>
  );
}
