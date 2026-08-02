# Pilot export

The one path by which a user's records can leave this machine, and the rules it
follows.

A copy of the user-facing data dictionary is written into every export as
`README.md`, so a recipient never has to find this file. This document is the
developer-facing version: what the code guarantees, and where to change it.

---

## What it is for

One question: **does an adaptively timed recovery prompt get completed, and felt
as helpful, more often than a fixed-interval reminder would?**

Every column exists because it bears on that question. A field that does not is
not in the export, and that rule is the only real defence against an export
quietly becoming a way to collect whatever might be interesting later.

---

## How it runs

1. The renderer calls `exportPilotData()` on the preload bridge. It supplies
   **no path** and receives none until the write has happened.
2. `MonitoringService.preparePilotExport()` runs on the serial queue. It mints
   and persists a participant code if this installation has none, then builds
   the file _contents_ in memory. It never touches the file system.
3. `createPilotExportController` (main process) opens a native directory picker,
   creates a timestamped subfolder, and writes the files.
4. The result is `{ status: 'written', directory, fileNames, participantCode }`
   or `{ status: 'cancelled' }`.

**The renderer never chooses a path.** A renderer-supplied path is an
arbitrary-write primitive with a friendly name on it, and no amount of
validation makes that a good trade for a button that already has a perfectly
good native dialog.

**Cancellation is an outcome, not an error.** Closing the picker writes nothing
and reports nothing as broken.

### Refusals

| Condition                                | Behaviour                                                                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Stored data could not be read            | Refused. An export from a document that failed to parse would silently omit whatever failed. No participant code is minted. |
| The participant code cannot be persisted | Refused, with the write error. A code held only in memory would change on restart and split one participant into two.       |
| No application window                    | Refused — there is nothing to parent the dialog to.                                                                         |
| Write fails (permissions, full disk)     | Reported with the reason, and with the reassurance that nothing was sent anywhere.                                          |

---

## The files

Written into `visual-recovery-<code>-<timestamp>/`. The timestamp keeps its
time, not just its date, so two exports on one day cannot overwrite each other.
Colons are stripped because Windows paths forbid them.

| File                | Contents                                                         |
| ------------------- | ---------------------------------------------------------------- |
| `sessions.csv`      | One row per monitoring session                                   |
| `interventions.csv` | One row per suggestion, automatic or requested                   |
| `check-ins.csv`     | One row per self-reported check-in                               |
| `manifest.json`     | Schema version, code, export time, row counts, settings in force |
| `README.md`         | The data dictionary, in plain language                           |

### Timestamps

Every timestamped row carries three columns: the UTC instant, the local calendar
date, and the local UTC offset in minutes. One alone is always ambiguous — a UTC
instant hides which working day it belongs to, and a local date hides which
instant it was — so all three go in and the reader picks.

The offset is negated relative to `getTimezoneOffset()`, so `+120` means UTC+2,
which is the direction people expect.

### Missing values

**An empty cell means "not recorded or not asked". It never means zero.**

Every optional answer in this product stays unanswered rather than defaulting,
and the export preserves that. `perceived_relief` empty is not `same`;
`was_disruptive` empty is not `false`. There is a regression test asserting a
completed-but-unrated intervention writes three trailing empty fields.

---

## What is deliberately excluded

| Excluded                                                      | Why                                                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `optionalNotes` — the free-text field                         | It is the one place a user can type anything, which makes it the one place a name, an employer, or a medical detail can end up. Only `has_note` is exported. |
| Camera imagery, facial geometry                               | Never stored by the application at all, so there is nothing to exclude.                                                                                      |
| Account, device name, host name, file paths, hardware serials | Never collected at all.                                                                                                                                      |
| Per-sample or high-frequency data                             | Only session-level aggregates exist.                                                                                                                         |

`manifest.json` restates these as machine-readable booleans under `contains`, so
a downstream script does not have to parse English to know what it is holding.

---

## CSV safety

`src/core/pilot/csv.ts` handles the two things a hand-rolled CSV writer usually
gets wrong.

**Quoting.** A value containing a comma, a quote, or a newline is quoted and its
quotes doubled. Without it, a row silently gains or loses columns when read back.

**Formula injection.** A spreadsheet treats a cell beginning `=`, `+`, `-`, `@`,
tab, or carriage return as a formula, and some will execute it — up to a shell
command — the moment the file is opened. Every such cell is prefixed with an
apostrophe.

The data comes from a local file the user controls, so this is not the classic
untrusted-upload case. It is guarded anyway, because the export exists precisely
so the file can be sent to somebody else and opened on a machine that trusts it.

Rows are CRLF-terminated with a trailing newline, per RFC 4180 and per what
Excel on Windows handles without complaint.

---

## The participant code

Format `VR-XXXX-XXXX`, drawn from an alphabet with no `0/O` or `1/I/L`, so a
code read off a screen cannot become a different code by transcription.

- Derived only from the injected id factory's random identifier. Nothing about
  the machine, the user, or the installation goes into it.
- Minted on **first export**, not at install. An installation that never exports
  never acquires an identifier of any kind.
- Persisted before the files are built, so a concurrent export cannot hand out
  two different codes.
- **Omitted from `userSettingsUpdateSchema`**, so a renderer cannot set it. A
  renderer that could choose the code could choose an identifying one, or one
  shared with another installation.
- Cleared by "delete all local data", so records exported after a deletion
  cannot be tied to records exported before it.

---

## Versioning

`EXPORT_SCHEMA_VERSION` in `src/core/pilot/pilotExport.ts`, written into
`manifest.json`. **Bump it whenever a column is added, removed, or changes
meaning.** A downstream script that reads the version can refuse data it does
not understand; one that cannot tell will misread it silently.

This is separate from `CURRENT_SCHEMA_VERSION`, which versions the on-disk
document. They move independently and should not be conflated.

---

## Suggested primary measure

**Helpful recovery yield** = automatic suggestions completed _and_ rated
`better`, divided by automatic suggestions delivered.

Two rules go with it, both enforced in `insightsSummary.ts` and both worth
repeating to anyone analysing an export:

- **Never pool the origins.** A recovery the user asked for says nothing about
  whether the timing rules work. Pooling them lets a product that interrupts
  badly look well-timed because people keep asking for help.
- **Report the rated count alongside.** A yield computed over rows that were
  mostly never rated is a statement about response rate, not about relief. The
  in-app screen withholds the figure entirely in that case rather than showing
  a misleading zero.
