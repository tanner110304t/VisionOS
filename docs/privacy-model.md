# Privacy model

A wellness tool that watches how someone works is only acceptable if it observes
as little as possible and says exactly what that is. This document is the
commitment; [SECURITY.md](../SECURITY.md) is where it is enforced in code.

## Local-first processing

Everything happens on the user's computer.

- No account, no login, no device identifier.
- No server, no sync, no backup.
- No analytics, telemetry, crash reporting, or update check.
- No network calls at all. The renderer's CSP sets `connect-src 'self'`, which
  permits only the application's own bundled assets — the face-landmark model
  and WASM runtime, served from the `app://` origin. No remote origin is
  reachable, and the main process contains no HTTP client.
- Two runtime dependencies: `zod` for validation, and `@mediapipe/tasks-vision`
  (Apache-2.0), which runs the face-landmark model in WebAssembly on this
  device. Its model and runtime ship with the application and are never
  downloaded while it is running.

There is no mechanism by which data could leave the machine. This is a property
of the code, not a policy promise.

## Consent and control

- **Nothing is observed until the user presses Start.** No session begins on
  launch, and launching at startup does not start a session either.
- **Onboarding states the boundary first** — what the app does, what it does not
  do, and that it is not a medical device — before it asks anything.
- **Camera monitoring is a separate, explicit choice** on its own onboarding
  step, presented with equal weight against continuing without it. Choosing it
  records a preference; it does not open the camera. No operating-system
  permission is requested by any screen merely rendering, and none is requested
  at all if the user declines.
- **Pause genuinely stops accumulation.** It is not a label; the state machine
  accumulates nothing while paused, and this is covered by tests.
- **The master switch ends a running session**, rather than merely hiding it.
- **Quit stops monitoring.** The tick timer is cleared and shutdown is awaited
  before the process exits.
- **Every suggestion is dismissible**, and dismissing is recorded as a legitimate
  answer, not a failure.

## What is collected

Enumerated in code at [`src/core/privacy/dataInventory.ts`](../src/core/privacy/dataInventory.ts)
and rendered directly in Settings, so the stated promise and the implementation
cannot drift apart.

| Data                      | Detail                                                   |
| ------------------------- | -------------------------------------------------------- |
| Session timings           | Start/end times; seconds active, idle, and on break      |
| Break counts              | How many idle stretches were long enough to count        |
| Suggestions and responses | Which suggestion, when, and completed/dismissed/expired  |
| Symptom check-ins         | The 0–10 values the user chose, plus any note they typed |
| Settings                  | The user's own preferences                               |

## What is never collected

| Never collected                     | Note                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------- |
| Camera images                       | Frames are examined transiently and discarded; none is ever written or sent |
| Face measurements                   | No landmark data or facial geometry is written or sent                      |
| Keystrokes or typed text            | Only _time since_ last input is read — there is no keyboard hook            |
| Screenshots                         | Screen contents are never captured                                          |
| Websites, window titles, file names | None are read                                                               |
| Identity                            | No account, login, or device identifier                                     |
| Network telemetry                   | Nothing is sent anywhere                                                    |

**The always-on system input.** While a session runs, the application calls
`powerMonitor.getSystemIdleTime()` — an integer number of seconds since the last
keyboard or pointer input. That single number is the entire basis for telling
working time from break time. It carries no content, and it is the only input
used when blink monitoring is off.

**The optional camera input.** When — and only when — the user has turned blink
monitoring on _and_ a session is active, the renderer opens the camera and
examines frames on this device. Nothing about that is implied by installing the
application or by starting a session alone. Processing and persistence are
distinct: frames _are_ processed, and are _never_ stored or transmitted.

## Camera opt-in

Blink monitoring is **implemented and optional**. It is off until the user turns
it on, and these rules are enforced, not merely intended:

- The camera opens only when the user has enabled camera monitoring **and** a
  session is actively running. Pausing, ending, quitting, or turning the setting
  off stops the tracks and releases the device.
- Camera permission is **denied at the Electron session level** unless that
  setting is on, so a compromised renderer calling `getUserMedia` is refused by
  the main process rather than by renderer code.
- Everything image-shaped stays inside the renderer. The IPC contract that
  carries camera output has exactly four numeric fields — a blink delta, valid
  observation milliseconds, elapsed milliseconds, and a state enum. It has no
  field capable of holding an image, a landmark array, or a per-sample value,
  and the payload is schema-validated on arrival.
- The model runs entirely on this device from bundled files. Nothing is uploaded,
  and no model is downloaded at run time.

**Persisted from camera monitoring:** a per-session blink total and a per-session
count of seconds during which the detector had a **usable eye signal**. That is
all.

Note the precision: this is not "seconds your face was visible". A face can be
in frame while the reading is rejected — the two eye scores disagreeing, or the
signal not steady enough — and those seconds are not counted. The stored number
is time the detector could actually use, which is always less than or equal to
time a face was present.

**Never persisted and never sent anywhere:** frames, face crops, landmark
arrays, blendshape vectors, per-sample openness values, or anything from which
facial geometry could be reconstructed.

The binding rules for this and any future camera work
([`src/infrastructure/camera/README.md`](../src/infrastructure/camera/README.md)):

1. **Separate opt-in.** Enabling monitoring must never imply enabling the camera.
   The user must turn it on deliberately and grant OS permission separately.
2. **No frame retention.** No frame, crop, thumbnail, or encoded clip may be
   written to disk — not even temporarily, not even for debugging.
3. **Frames never cross a process boundary.** Only small derived numbers (a blink
   count, a distance band, a confidence value) may leave the capture layer.
4. **No network.** No runtime model download, no remote inference. Models bundled.
5. **Visible while active**, and the device fully released on stop.
6. **Replaceable.** The vision library stays behind the sensor interfaces.

## Data minimisation

- Only what a rule actually consumes is stored. There is no "collect now, decide
  later" data.
- Durations and counts are stored, not event streams.
- Notes are the only free text, are entered deliberately by the user, and are
  capped at 500 characters.
- **Logs go to the console only.** No log file is written, because a log file is
  another place data could accumulate outside the delete-all control. Log
  messages describe events and counts, never user content.

## Pause and deletion controls

| Control                   | Effect                                                           |
| ------------------------- | ---------------------------------------------------------------- |
| Pause                     | Accumulation stops immediately; nothing is observed              |
| End session               | Session closed and summarised; observation stops                 |
| Monitoring off            | Ends any running session and blocks starting a new one           |
| Close window              | **Hides to the tray. A running session continues.**              |
| Quit (tray menu)          | Orderly shutdown; monitoring cannot continue                     |
| **Delete all local data** | Removes every file, resets settings, and clears onboarding state |
| Retention: session-only   | No session, suggestion or check-in records reach the disk        |
| Retention: 30 days        | Records older than 30 days are removed from disk                 |

**Closing the window is not quitting.** It hides the application to the system
tray so a session is not ended by accident, which means observation continues
while the window is hidden. The user is told this in onboarding, in Settings, and
once by a system notification the first time it happens. Pause or End stops the
observation; Quit exits.

Delete All Local Data ends any running session first, so nothing is being written
while deletion happens. It removes every file the application owns — including
orphaned temporary files and migration backups — and then recreates a single
default settings document so the app remains usable. It also clears the record
that onboarding was completed, so the user is returned to a genuinely fresh
state, not a partial one. Files the application does not own are never touched.

### Retention is enforced, not hoped for

Retention used to depend on an orderly shutdown, which meant a crash silently
converted "only while the app is open" into "kept indefinitely". It no longer
does. The preference is applied in three places, and all three cover sessions,
interventions, and check-ins alike:

1. **When the store is loaded**, before monitoring becomes available.
2. **The moment the preference changes**, not at the next shutdown.
3. **Immediately before every write**, as a final guard.

Cutoff semantics for 30-day retention are exact: a record is removed when its
timestamp is _strictly older_ than 30 days before now, and a record sitting
exactly on the boundary is kept. A session is aged by when it finished, so a long
session that started 31 days ago but ended yesterday is not discarded
mid-history.

Under `session-only`, no session, suggestion, or check-in record ever reaches the
disk. The session stays in memory so the dashboard works, and the stored file
holds **app settings only** — the retention preference itself has to survive, or
it could not be honoured again. A crash therefore leaves no history to clean up,
and startup cleans up anyway in case records survived from an earlier build or a
manual edit.

### When stored data cannot be read

A corrupt or hand-edited file is never overwritten with defaults, because that
would destroy whatever the user still had. Instead the application blocks all
writes and takes over the window with a recovery screen — shown **before**
onboarding, since completing onboarding would fail too.

That screen states that the file was left exactly as it is, shows the underlying
error so the problem is diagnosable, and suggests copying the file somewhere safe
before continuing. The only action it offers is a confirmed Delete All Local
Data, which stays available precisely because it is the recovery path. If the
deletion itself fails, the screen stays open, says nothing was deleted, and can
be retried. No other control is reachable while writes are blocked.

## Prohibited data collection

These are out of scope for the product, not merely unimplemented:

- User accounts, cloud sync, or any server component.
- Employer, manager, team, or administrator visibility of anyone's data.
- Productivity scoring, activity ranking, or presence reporting.
- Advertising, profiling, or data sale.
- Integration with medical records or clinical systems.
- Any composite "score" presented as a health measurement.

## Future risks to watch

1. **Camera scope creep.** The most likely failure is a debugging convenience —
   "just save one frame to check the model" — becoming permanent. Rule 2 above
   exists to make that a review-blocking violation rather than a judgement call.
2. **Activity signal enrichment.** Window focus is genuinely useful for telling
   reading from absence, and genuinely dangerous: window _titles_ leak documents
   and URLs. Only application category may ever be read, never the title.
3. **Retention drift.** Adding a new record type without adding it to the
   retention and delete-all paths would leave data that survives "delete
   everything". Any new stored type must be added to both, and to the migration
   chain. The single-document store makes this harder to get wrong, since there
   is one place records live rather than four.
4. **Log files.** A future crash reporter or file logger would reintroduce an
   uncontrolled copy of user data. If one is ever added, it must be covered by
   Delete All Local Data.
5. **Aggregate exports.** A "share my report" feature would create the first path
   off the machine. It would need its own consent design and explicit review.
6. **Inference beyond the evidence.** The privacy risk is not only what is stored
   but what is claimed. See [product-boundaries.md](product-boundaries.md).
