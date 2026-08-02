import type { PersistedState } from '@shared/types/domain';
import { csvDocument } from '@core/pilot/csv';

/**
 * The local pilot export.
 *
 * ## What this is for
 *
 * One question: does an adaptively timed recovery prompt get completed and felt
 * as helpful more often than the product interrupting at a fixed interval
 * would? Nothing in this export exists for any other purpose, and a field that
 * does not bear on it is not here — which is the only real defence against an
 * export quietly becoming a way to collect whatever might be interesting later.
 *
 * ## What leaves the machine, and what does not
 *
 * Nothing leaves automatically. The user chooses a folder and the files are
 * written there; there is no network path in this module or anywhere near it.
 *
 * Two categories are excluded outright rather than by omission:
 *
 * - **Free text.** `optionalNotes` is the one place a user can type anything at
 *   all, which makes it the one place a name, an employer, or a medical detail
 *   can end up. The export records only *that* a note exists, never its
 *   contents. Someone who wants to share a note can copy it themselves.
 * - **Anything identifying.** No account, device name, user name, hostname,
 *   file path, hardware identifier, or camera-derived measurement appears in
 *   any file. The participant code is random and locally generated.
 *
 * ## Timestamps
 *
 * Every timestamped row carries three columns: the UTC instant, the local
 * calendar date, and the local offset in minutes. One of those alone is always
 * ambiguous — a UTC instant hides which working day it belongs to, and a local
 * date hides which instant it was — so all three go in and the reader can pick.
 */

/** Bumped whenever a column is added, removed, or changes meaning. */
export const EXPORT_SCHEMA_VERSION = 1;

export interface ExportFile {
  /** File name only. The caller decides the directory. */
  name: string;
  contents: string;
}

export interface BuildExportOptions {
  state: PersistedState;
  participantCode: string;
  appVersion: string;
  exportedAt: Date;
}

/**
 * Makes a participant code out of an identifier from the injected id factory.
 *
 * Grouped and uppercased so it can be read aloud or typed without ambiguity,
 * and prefixed so a stray code in a spreadsheet is recognisable as belonging to
 * this product. It is derived only from the random identifier — nothing about
 * the machine, the user, or the installation goes into it.
 */
export function participantCodeFrom(randomId: string): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  // Ambiguous glyphs (0/O, 1/I/L) are absent from the alphabet above, so a code
  // read off a screen and typed into a spreadsheet cannot become a different
  // code by transcription.
  const source = randomId.replaceAll(/[^0-9a-f]/gi, '').toUpperCase();
  let code = '';
  for (let index = 0; index < 8; index += 1) {
    const character = source[index] ?? '0';
    code += alphabet[Number.parseInt(character, 16) % alphabet.length] ?? 'X';
  }
  return `VR-${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

function utc(timestamp: string): string {
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function localDate(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${String(parsed.getFullYear())}-${month}-${day}`;
}

function localOffsetMinutes(timestamp: string): number | null {
  const parsed = new Date(timestamp);
  // Negated so the sign reads the way people expect: UTC+2 is +120, not -120.
  return Number.isNaN(parsed.getTime()) ? null : -parsed.getTimezoneOffset();
}

const SESSION_HEADER = [
  'participant_code',
  'session_id',
  'started_at_utc',
  'started_local_date',
  'local_utc_offset_minutes',
  'ended_at_utc',
  'status',
  'closure_reason',
  'mode',
  'camera_used',
  'active_seconds',
  'idle_seconds',
  'break_count',
  'longest_continuous_near_work_seconds',
  'blink_count',
  'valid_observation_seconds',
];

const INTERVENTION_HEADER = [
  'participant_code',
  'intervention_id',
  'session_id',
  'delivered_at_utc',
  'delivered_local_date',
  'local_utc_offset_minutes',
  'origin',
  'type',
  'trigger',
  'suggested_duration_seconds',
  'response',
  'responded_at_utc',
  'seconds_to_respond',
  'notification_status',
  'perceived_relief',
  'was_disruptive',
  'post_intervention_rating',
];

const CHECK_IN_HEADER = [
  'participant_code',
  'check_in_id',
  'session_id',
  'recorded_at_utc',
  'recorded_local_date',
  'local_utc_offset_minutes',
  'kind',
  'overall_discomfort',
  'dryness',
  'temporary_blur',
  'focusing_difficulty',
  'headache',
  'has_note',
];

/**
 * Builds every file in the export. Pure — it returns contents and never
 * touches the file system, so the whole shape of an export can be asserted in
 * a test without writing anything anywhere.
 */
export function buildPilotExport(options: BuildExportOptions): ExportFile[] {
  const { state, participantCode, appVersion, exportedAt } = options;

  const sessions = state.sessions.map((session) => [
    participantCode,
    session.id,
    utc(session.startedAt),
    localDate(session.startedAt),
    localOffsetMinutes(session.startedAt),
    session.endedAt === null ? null : utc(session.endedAt),
    session.status,
    session.closureReason,
    session.mode,
    session.cameraEnabled,
    session.activeDurationSeconds,
    session.idleDurationSeconds,
    session.meaningfulBreakCount,
    session.longestContinuousNearWorkSeconds,
    session.blinkCount,
    session.validObservationSeconds,
  ]);

  const interventions = state.interventions.map((item) => {
    const deliveredMs = new Date(item.deliveredAt).getTime();
    const respondedMs = item.respondedAt === null ? null : new Date(item.respondedAt).getTime();
    const secondsToRespond =
      respondedMs === null || Number.isNaN(respondedMs) || Number.isNaN(deliveredMs)
        ? null
        : Math.round((respondedMs - deliveredMs) / 1000);

    return [
      participantCode,
      item.id,
      item.sessionId,
      utc(item.deliveredAt),
      localDate(item.deliveredAt),
      localOffsetMinutes(item.deliveredAt),
      item.origin,
      item.type,
      item.trigger,
      item.suggestedDurationSeconds,
      item.response,
      item.respondedAt === null ? null : utc(item.respondedAt),
      secondsToRespond,
      item.notificationStatus,
      item.perceivedRelief,
      item.wasDisruptive,
      item.postInterventionRating,
    ];
  });

  const checkIns = state.checkIns.map((item) => [
    participantCode,
    item.id,
    item.sessionId,
    utc(item.recordedAt),
    localDate(item.recordedAt),
    localOffsetMinutes(item.recordedAt),
    item.kind,
    item.overallDiscomfort,
    item.dryness,
    item.temporaryBlur,
    item.focusingDifficulty,
    item.headache,
    // The note itself is never exported. Only whether one exists, so an
    // analysis can tell a silent day from one the user wrote about.
    item.optionalNotes !== null && item.optionalNotes.trim() !== '',
  ]);

  const manifest = {
    exportSchemaVersion: EXPORT_SCHEMA_VERSION,
    participantCode,
    exportedAtUtc: exportedAt.toISOString(),
    localUtcOffsetMinutes: -exportedAt.getTimezoneOffset(),
    appVersion,
    rowCounts: {
      sessions: sessions.length,
      interventions: interventions.length,
      checkIns: checkIns.length,
    },
    // Restated in machine-readable form so a downstream script does not have to
    // parse English out of the README to know what it is holding.
    contains: {
      freeText: false,
      cameraImagery: false,
      identityFields: false,
      networkTelemetry: false,
    },
    settingsContext: {
      interventionMode: state.settings.interventionMode,
      interventionIntensity: state.settings.interventionIntensity,
      maximumInterventionsPerHour: state.settings.maximumInterventionsPerHour,
      quietHoursEnabled: state.settings.quietHoursEnabled,
      cameraFeaturesEnabled: state.settings.cameraFeaturesEnabled,
      dataRetentionPreference: state.settings.dataRetentionPreference,
      dailyScreenExposureBand: state.settings.dailyScreenExposureBand,
      outcomePromptsEnabled: state.settings.outcomePromptsEnabled,
    },
  };

  return [
    { name: 'manifest.json', contents: `${JSON.stringify(manifest, null, 2)}\n` },
    { name: 'sessions.csv', contents: csvDocument(SESSION_HEADER, sessions) },
    { name: 'interventions.csv', contents: csvDocument(INTERVENTION_HEADER, interventions) },
    { name: 'check-ins.csv', contents: csvDocument(CHECK_IN_HEADER, checkIns) },
    { name: 'README.md', contents: dataDictionary(participantCode) },
  ];
}

/**
 * The data dictionary ships inside the export.
 *
 * A CSV whose column meanings live in a repository the recipient cannot see is
 * a CSV that will be misread. This travels with the file.
 */
function dataDictionary(participantCode: string): string {
  return `# Visual Recovery — pilot export

Export schema version ${String(EXPORT_SCHEMA_VERSION)} · participant \`${participantCode}\`

This folder was written locally by Visual Recovery at the request of the person
using it. Nothing was transmitted anywhere to produce it.

## What this data is, and is not

These are records of an application's own behaviour and of what its user chose
to tell it. **Nothing here is a clinical measurement.** There is no diagnosis,
no screening result, and no assessment of anyone's eyes. The self-reported
0–10 values are one person's answers about their own comfort on a scale with
no external reference; they are not comparable across people and are not
validated against anything.

Blink counts are counts of eye closures a local landmark model observed under
whatever lighting and camera angle existed at the time. They are not a measure
of tear film, dryness, or eye health.

## What is deliberately absent

| Not exported | Why |
| --- | --- |
| The free-text note on a check-in | It is the one field that can contain anything, including a name or a medical detail. Only whether a note exists is recorded, as \`has_note\`. |
| Any camera image or facial measurement | Never stored by the application at all. |
| Name, account, device name, host name, file paths, hardware identifiers | Never collected by the application at all. |
| Per-sample or high-frequency data | Only session-level aggregates are kept. |

## Files

### \`sessions.csv\`

One row per monitoring session.

| Column | Meaning |
| --- | --- |
| \`participant_code\` | Random, locally generated, stable for this installation. |
| \`session_id\` | Local identifier. Meaningless outside this export. |
| \`started_at_utc\`, \`ended_at_utc\` | ISO 8601 instants. \`ended_at_utc\` is empty while a session is still open. |
| \`started_local_date\` | The calendar day the user was working, in their own time zone. |
| \`local_utc_offset_minutes\` | Minutes east of UTC at that moment. \`+120\` means UTC+2. |
| \`status\` | \`active\`, \`paused\`, \`ended\`, or \`interrupted\`. \`interrupted\` means the application stopped without an orderly shutdown; it says nothing about the user. |
| \`closure_reason\` | Why it stopped. Empty while running. |
| \`mode\` | \`activity-only\` or \`activity-and-camera\` — whether the camera ever produced a usable frame during this session. |
| \`camera_used\` | The same fact as a boolean. |
| \`active_seconds\`, \`idle_seconds\` | Accumulated against an idle threshold. "Active" is a coarse proxy for working, derived from time since last input; it cannot distinguish reading from absence. |
| \`break_count\` | Idle stretches long enough to count as a break. A heuristic, not a verified rest. |
| \`longest_continuous_near_work_seconds\` | Longest stretch without such a break. |
| \`blink_count\`, \`valid_observation_seconds\` | Zero when the camera was never used. \`valid_observation_seconds\` counts time the detector had a usable eye signal, which is always less than the time a face was in frame. |

### \`interventions.csv\`

One row per recovery suggestion, automatic or user-requested.

| Column | Meaning |
| --- | --- |
| \`origin\` | \`automatic\` (the product decided to interrupt) or \`user-requested\` (the user pressed Rescue). **Do not pool these.** A rescue says nothing about whether the timing rules work. |
| \`type\` | Which recovery was suggested. |
| \`trigger\` | The machine-readable reason it fired. |
| \`response\` | \`pending\`, \`completed\`, \`dismissed\`, \`snoozed\`, or \`expired\`. |
| \`seconds_to_respond\` | Empty when there was no response. |
| \`notification_status\` | Whether a desktop notification was delivered. Separate from \`response\`: a delivered toast says nothing about whether the user acted. |
| \`perceived_relief\` | \`better\`, \`same\`, \`worse\`, or empty. **Empty means the user was not asked or did not answer — never assume "same".** |
| \`was_disruptive\` | Whether the user said it arrived at a bad moment. Empty means unanswered. A suggestion can be completed, helpful, and badly timed at once. |
| \`post_intervention_rating\` | Optional 0–10 comfort rating. Empty means unanswered. |

### \`check-ins.csv\`

One row per self-reported check-in. All five scales run 0 (none) to 10 (a great
deal), except \`overall_discomfort\` where 0 is completely comfortable.

\`kind\` is \`baseline\` (recorded during setup), \`end-of-day\`, or \`ad-hoc\`.

### \`manifest.json\`

Export schema version, participant code, export time, row counts, and the
application settings that were in force — the timing configuration a reader
needs in order to interpret the intervention rows at all.

## Missing values

An empty cell means **not recorded or not asked**. It never means zero. Every
optional answer in this product stays unanswered rather than defaulting, and
that distinction is preserved here.

## Suggested primary measure

Helpful recovery yield = automatic suggestions completed *and* rated
\`better\`, divided by automatic suggestions delivered.

Report the number rated alongside it. A yield computed over rows that were
mostly never rated is a statement about response rate, not about relief.
`;
}
