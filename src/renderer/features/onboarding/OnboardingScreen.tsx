import { useState } from 'react';
import { Panel } from '@renderer/components/Panel';
import { useAppContext } from '@renderer/hooks/useAppContext';

const STEPS = 4;

/**
 * Plain-language onboarding. It states the product boundary before anything is
 * observed, and it never asks for camera permission until the user chooses it.
 */
export function OnboardingScreen(): React.JSX.Element {
  const { actions, snapshot } = useAppContext();
  const cameraAvailable = snapshot?.cameraFeaturesAvailable ?? false;
  const [step, setStep] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /**
   * Finishes onboarding, recording the camera choice the user made on the
   * consent step.
   *
   * Enabling the preference does not open the camera here. It only means the
   * main process will permit a request later, once a session is running — so
   * no permission prompt can appear merely because a screen rendered.
   */
  const finish = async (enableCamera: boolean): Promise<void> => {
    setSaving(true);
    setSaveError(null);
    try {
      if (enableCamera) {
        const enabled = await actions.updateSettings({ cameraFeaturesEnabled: true });
        if (!enabled.ok) {
          setSaveError(enabled.error);
          return;
        }
      }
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
        <h1>Welcome to Visual Recovery</h1>
        <p className="panel-note">
          Step {step + 1} of {STEPS}
        </p>
      </Panel>

      {step === 0 ? <WhatItDoes /> : null}
      {step === 1 ? <WhatItIsNot /> : null}
      {step === 2 ? <YouAreInControl /> : null}
      {step === 3 ? <CameraChoice cameraAvailable={cameraAvailable} /> : null}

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
          <>
            {/* Both choices use identical styling on purpose. Giving the
                camera option primary weight — accent colour, heavier type —
                would be a nudge toward consent, and consent that was nudged is
                not freely given. Declining is a complete, supported way to use
                the product, so it looks exactly as available as accepting. */}
            <button
              type="button"
              className="button"
              disabled={saving || !cameraAvailable}
              aria-busy={saving}
              onClick={() => {
                void finish(true);
              }}
            >
              {saving ? 'Saving…' : 'Enable camera monitoring'}
            </button>
            <button
              type="button"
              className="button"
              disabled={saving}
              aria-busy={saving}
              onClick={() => {
                void finish(false);
              }}
            >
              {saving ? 'Saving…' : 'Continue without camera'}
            </button>
          </>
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

/**
 * The consent step. It has to be specific enough that agreeing to it is
 * genuinely informed: what is looked at, what is kept, what is never kept, and
 * what happens if the answer is no.
 */
function CameraChoice({ cameraAvailable }: { cameraAvailable: boolean }): React.JSX.Element {
  return (
    <Panel title="Optional: blink monitoring with your camera">
      <p>
        Visual Recovery can use your webcam to notice when you blink, so it can suggest a blink
        reset if your blinking drops off during long stretches of focus. This is entirely optional.
      </p>

      <h3>If you turn it on</h3>
      <ul>
        <li>
          Everything happens <strong>on this computer</strong>. The analysis runs locally from files
          installed with the app — nothing is uploaded, and no internet connection is used.
        </li>
        <li>
          The camera opens <strong>only while a session is running</strong>, and stops as soon as
          you pause, end the session, turn this off, or quit.
        </li>
        <li>
          What is saved: your blink total for the session, and how many seconds the detector had a
          usable eye signal. That is all.
        </li>
        <li>
          <strong>Never saved and never sent anywhere:</strong> video, still images, pictures of
          your face, face measurements, or anything that could rebuild what you look like.
        </li>
      </ul>

      <h3>If you leave it off</h3>
      <p>
        Everything else works exactly the same. Visual Recovery still tracks how long you have been
        working and still suggests distance breaks and microbreaks. You can change your mind later
        in Settings.
      </p>

      <p className="panel-note">
        This looks at when your eyes close, nothing more. It does not assess your eye health,
        diagnose eye strain, detect damage, or replace an eye examination.
      </p>

      {cameraAvailable ? null : (
        <p className="notice notice--info">
          The blink-detection files are not installed on this computer, so this option is not
          available yet. You can continue without it and enable it later from Settings once they are
          installed.
        </p>
      )}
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
          Closing the window <strong>hides Visual Recovery to the system tray</strong> rather than
          shutting it down, so a running session keeps going. Pause or End stops the observation;
          Quit, from the tray menu, exits the application entirely.
        </li>
        <li>
          Blink monitoring is <strong>optional and off until you turn it on</strong>. Your camera is
          never opened until you choose it, and you can turn it off again at any time.
        </li>
        <li>Settings has a control that deletes everything stored on this computer.</li>
      </ul>
    </Panel>
  );
}
