import type { AppSnapshot, CameraState } from '@shared/contracts/ipc';
import { Card } from '@renderer/components/Card';
import { StatusChip } from '@renderer/components/StatusChip';
import { useAppContext } from '@renderer/hooks/useAppContext';

interface CameraPresentation {
  label: string;
  detail: string;
  /** Paired with the label so status is never carried by colour alone. */
  symbol: string;
  tone: 'neutral' | 'active' | 'warning';
}

/**
 * Every camera state gets its own words. Collapsing them into "unavailable"
 * would leave the user unable to tell a denied permission from a busy device,
 * which are fixed in completely different ways.
 */
export function describeCameraState(state: CameraState): CameraPresentation {
  switch (state) {
    case 'tracking':
      return {
        label: 'Camera on, face detected',
        detail: 'Blink activity is being observed on this device.',
        symbol: '●',
        tone: 'active',
      };
    case 'starting':
      return {
        label: 'Starting camera',
        detail: 'Loading the on-device model.',
        symbol: '◐',
        tone: 'neutral',
      };
    case 'no-face':
      return {
        label: 'Camera on, no face detected',
        detail: 'Blink figures are paused until your face is in view again.',
        symbol: '○',
        tone: 'warning',
      };
    case 'poor-signal':
      return {
        label: 'Camera on, signal unclear',
        detail: 'The view is not clear enough to count blinks reliably.',
        symbol: '◔',
        tone: 'warning',
      };
    case 'permission-denied':
      return {
        label: 'Camera permission denied',
        detail:
          'Your system blocked camera access. Allow it for Visual Recovery in your ' +
          'operating-system privacy settings, then start a session again.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'no-camera':
      return {
        label: 'No camera found',
        detail: 'Visual Recovery keeps working as a time-based break reminder.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'camera-busy':
      return {
        label: 'Camera in use by another application',
        detail: 'Close the other application using the camera, then start a session again.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'model-unavailable':
      return {
        label: 'Blink detection files are missing',
        detail: 'Run “npm run setup:vision” to install them. Break reminders still work.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'initialisation-failed':
      return {
        label: 'Camera could not start',
        detail: 'Break reminders still work. Try starting a session again.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'camera-lost':
      return {
        label: 'Camera stopped unexpectedly',
        detail:
          'The camera was disconnected, taken by another application, or had its permission ' +
          'withdrawn. Visual Recovery is trying to reopen it a few times, then will stop trying.',
        symbol: '✕',
        tone: 'warning',
      };
    case 'suspended':
      return {
        // Not "off": the user did not turn anything off, and monitoring comes
        // back by itself. Saying "off" would suggest an action is needed.
        label: 'Camera paused while locked',
        detail:
          'The camera was released because the screen locked or the computer slept. Your ' +
          'session is still running and monitoring resumes when you return.',
        symbol: '◌',
        tone: 'neutral',
      };
    case 'disabled':
      return {
        label: 'Camera off',
        detail: 'Nothing is being observed through the camera.',
        symbol: '○',
        tone: 'neutral',
      };
  }
}

/**
 * Maps the camera's three presentation tones onto the chip vocabulary.
 *
 * 'warning' becomes 'moderate' rather than anything red: a camera that cannot
 * see a face is a condition to explain, not an alarm, and the product does not
 * use alarm colouring for its own limitations.
 */
function chipToneFor(tone: CameraPresentation['tone']): 'low' | 'moderate' | 'unavailable' {
  switch (tone) {
    case 'active':
      return 'low';
    case 'warning':
      return 'moderate';
    case 'neutral':
      return 'unavailable';
  }
}

/**
 * Blink figures, and an honest account of whether they mean anything right now.
 * A number is never shown without the state that produced it.
 */
export function CameraStatusPanel({ snapshot }: { snapshot: AppSnapshot }): React.JSX.Element {
  const { actions, pending } = useAppContext();
  const camera = describeCameraState(snapshot.cameraState);
  const metrics = snapshot.blinkMetrics;
  const cameraOn = snapshot.settings.cameraFeaturesEnabled;

  return (
    <Card
      title="Blink monitoring"
      action={
        <StatusChip tone={chipToneFor(camera.tone)} live={camera.tone === 'active'}>
          {camera.label}
        </StatusChip>
      }
    >
      <p className="card__note">{camera.detail}</p>

      {!snapshot.cameraFeaturesAvailable ? (
        <p className="notice">
          Blink detection files are not installed, so Visual Recovery is running as a time-based
          break reminder. Everything else works as normal.
        </p>
      ) : null}

      {/*
        Said plainly rather than left to be inferred from a count that is not
        moving. Every other failure here reports itself in the status chip; this
        one shows "face detected" and a steady zero, which reads as a working
        detector until you have watched it for a minute.
      */}
      {metrics.noBlinksDespiteSignal ? (
        <p className="notice notice--warning">
          Your eyes have been clearly visible for a while, but no blinks have been counted. That
          almost certainly means blink detection has stopped working rather than that you have
          stopped blinking. End the session and start a new one; if the count stays at zero, turn
          camera monitoring off and report it. Break reminders are unaffected.
        </p>
      ) : null}

      <dl className="definition-list" style={{ marginTop: 'var(--space-3)' }}>
        <dt>Blinks this session</dt>
        <dd>{metrics.sessionBlinkCount}</dd>

        <dt>Blink rate</dt>
        <dd>{describeRate(metrics)}</dd>

        <dt>Since last blink</dt>
        <dd>
          {metrics.secondsSinceLastBlink === null
            ? 'Not available'
            : `${String(metrics.secondsSinceLastBlink)}s`}
        </dd>

        <dt>Usable eye signal</dt>
        <dd>{formatObservation(metrics.validObservationSeconds)}</dd>
      </dl>

      <p className="card__note" style={{ marginTop: 'var(--space-3)' }}>
        The rate is measured over the last {metrics.windowSeconds} seconds, counting only the time
        the detector had a usable eye signal. Time when it could not read your eyes — you were away,
        or the view was unclear — is left out rather than counted as not blinking.
      </p>

      <div className="button-row" style={{ marginTop: 'var(--space-3)' }}>
        <button
          type="button"
          className="button"
          disabled={pending || !snapshot.cameraFeaturesAvailable}
          onClick={() => {
            void actions.updateSettings({ cameraFeaturesEnabled: !cameraOn });
          }}
        >
          {cameraOn ? 'Turn camera monitoring off' : 'Turn camera monitoring on'}
        </button>
      </div>
    </Card>
  );
}

function describeRate(metrics: AppSnapshot['blinkMetrics']): string {
  if (metrics.blinksPerMinute !== null) {
    return `${String(metrics.blinksPerMinute)} per minute`;
  }
  switch (metrics.rateUnavailableReason) {
    case 'insufficient-observation':
      return 'Building baseline…';
    case 'stale':
      return 'Not available — no recent readings';
    case 'no-signal':
      return 'Not available — no clear view';
    case null:
      return 'Not available';
  }
}

function formatObservation(seconds: number): string {
  if (seconds < 60) {
    return `${String(seconds)}s`;
  }
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
}
