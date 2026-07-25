/**
 * The complete list of what this application stores, and the explicit list of
 * what it must never store. The Settings screen renders both, so the privacy
 * explanation shown to the user cannot drift from the code.
 */

export interface CollectedDataItem {
  label: string;
  detail: string;
}

export const collectedData: CollectedDataItem[] = [
  {
    label: 'Session timings',
    detail: 'Start and end times, and how many seconds were active, idle, or on a break.',
  },
  {
    label: 'Break counts',
    detail: 'How many idle stretches were long enough to count as a break.',
  },
  {
    label: 'Suggestions and your responses',
    detail: 'Which suggestion was shown, when, and whether you completed or dismissed it.',
  },
  {
    label: 'Symptom check-ins',
    detail: 'The 0–10 ratings you choose to enter, plus any note you type yourself.',
  },
  {
    label: 'Your settings',
    detail: 'Your preferences, stored on this computer only.',
  },
];

export const neverCollectedData: CollectedDataItem[] = [
  { label: 'Camera images', detail: 'No camera is opened, and no frame is ever written to disk.' },
  { label: 'Keystrokes or typed text', detail: 'Only the time since your last input is read.' },
  { label: 'Screenshots', detail: 'The screen contents are never captured.' },
  {
    label: 'Websites or document names',
    detail: 'No URLs, window titles, or file names are read.',
  },
  { label: 'Your identity', detail: 'There is no account, login, or device identifier.' },
  { label: 'Network telemetry', detail: 'Nothing is sent anywhere; there are no analytics.' },
];
