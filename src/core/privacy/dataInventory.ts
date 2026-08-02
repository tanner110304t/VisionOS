/**
 * What this application stores, what it only processes, and what it must never
 * store. The Settings screen renders all three, so the privacy explanation
 * shown to the user cannot drift from the code.
 *
 * The three lists are kept separate on purpose. Collapsing "processed" into
 * "never stored" is how the previous version came to claim that no camera was
 * ever opened: true when written, false once monitoring shipped. Processing and
 * persistence are different facts and are stated as different facts.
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
    detail:
      'Which suggestion was shown, when, whether you asked for it or it was offered, and ' +
      'whether you completed or dismissed it.',
  },
  {
    label: 'How a recovery went',
    detail:
      'If you answer them: whether your eyes felt better, the same, or worse afterwards, and ' +
      'whether it arrived at a bad moment. Skipped questions are stored as unanswered, never ' +
      'as an answer.',
  },
  {
    label: 'Symptom check-ins',
    detail:
      'The 0–10 ratings you choose to enter, whether it was a starting point, an end-of-day ' +
      'reading, or one you recorded at the time, plus any note you type yourself.',
  },
  {
    label: 'A participant code',
    detail:
      'Created on this computer the first time you export your records, from random data. It ' +
      'contains no name, account, device name, or anything about your machine, and exists only ' +
      'so two exports can be recognised as coming from the same installation. Deleting your ' +
      'data removes it.',
  },
  {
    label: 'Blink totals',
    detail:
      'If you turn on blink monitoring: how many blinks were counted in a session, and how ' +
      'many seconds the detector had a usable eye signal. Numbers only.',
  },
  {
    label: 'Your settings',
    detail:
      'Your preferences, including whether blink monitoring is on, stored on this computer only.',
  },
];

/**
 * Things the application works with but never keeps. This list exists because
 * "we do not store it" and "we never look at it" are different promises, and
 * only the first one is true of camera frames.
 */
export const processedButNotStoredData: CollectedDataItem[] = [
  {
    label: 'Camera frames',
    detail:
      'While blink monitoring is on and a session is running, frames from your camera are ' +
      'examined on this computer as they arrive and then discarded. They are never written ' +
      'to disk and never leave this device.',
  },
  {
    label: 'Eye measurements',
    detail:
      'The values used to tell an open eye from a closed one exist for a fraction of a second ' +
      'while the blink is counted, and are then replaced by the next reading.',
  },
];

/**
 * Never written to disk and never transmitted.
 *
 * Renamed from `neverCollectedData`: the list contains camera frames, which
 * *are* collected in the ordinary sense of the word — examined as they arrive —
 * and merely never retained. An identifier that says "never collected" invites
 * exactly the false claim this module already made once.
 */
export const neverStoredData: CollectedDataItem[] = [
  {
    label: 'Camera images',
    detail:
      'No photo, video, or still from your camera is ever saved or sent anywhere. Frames are ' +
      'examined and discarded (see above).',
  },
  {
    label: 'Face measurements',
    detail:
      'No facial geometry, landmark data, or anything from which your face could be ' +
      'reconstructed is saved or sent.',
  },
  { label: 'Keystrokes or typed text', detail: 'Only the time since your last input is read.' },
  { label: 'Screenshots', detail: 'The screen contents are never captured.' },
  {
    label: 'Websites or document names',
    detail: 'No URLs, window titles, or file names are read.',
  },
  { label: 'Your identity', detail: 'There is no account, login, or device identifier.' },
  { label: 'Network telemetry', detail: 'Nothing is sent anywhere; there are no analytics.' },
];

/**
 * What a pilot export leaves out, and why.
 *
 * Separate from the lists above because it answers a different question. Those
 * describe what the application holds; this describes what it is willing to put
 * in a file that might be handed to somebody else — which is a stricter test,
 * and the two must not be allowed to drift into looking like the same promise.
 */
export const excludedFromExportData: CollectedDataItem[] = [
  {
    label: 'The note you type on a check-in',
    detail:
      'Only whether a note exists is exported, never what it says. It is the one field that ' +
      'could contain a name, an employer, or a medical detail, so it stays on this computer.',
  },
  {
    label: 'Anything identifying',
    detail:
      'No account, user name, computer name, file path, or hardware identifier appears in any ' +
      'exported file. The participant code is random and generated here.',
  },
  {
    label: 'Anything from the camera',
    detail:
      'No image, video, or facial measurement — the application never stores those at all, so ' +
      'there is nothing to exclude. Only blink totals per session.',
  },
];
