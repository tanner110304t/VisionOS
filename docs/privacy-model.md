# Privacy model

A wellness tool that watches how someone works is only acceptable if it observes
as little as possible and says exactly what that is. This document is the
commitment; [SECURITY.md](../SECURITY.md) is where it is enforced in code.

## Local-first processing

Everything happens on the user's computer.

- No account, no login, no device identifier.
- No server, no sync, no backup.
- No analytics, telemetry, crash reporting, or update check.
- No network calls at all. The renderer's CSP sets `connect-src 'none'`, and the
  main process contains no HTTP client.
- The single runtime dependency is `zod`, a pure-JavaScript validation library.

There is no mechanism by which data could leave the machine. This is a property
of the code, not a policy promise.

## Consent and control

- **Nothing is observed until the user presses Start.** No session begins on
  launch, and launching at startup does not start a session either.
- **Onboarding states the boundary first** — what the app does, what it does not
  do, that it is not a medical device, and that the camera is optional and absent.
  It asks for no permission of any kind.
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

| Never collected                     | Note                                                             |
| ----------------------------------- | ---------------------------------------------------------------- |
| Camera images                       | No camera is opened; no frame is ever written                    |
| Keystrokes or typed text            | Only _time since_ last input is read — there is no keyboard hook |
| Screenshots                         | Screen contents are never captured                               |
| Websites, window titles, file names | None are read                                                    |
| Identity                            | No account, login, or device identifier                          |
| Network telemetry                   | Nothing is sent anywhere                                         |

**The one system input.** While a session runs, the application calls
`powerMonitor.getSystemIdleTime()` — an integer number of seconds since the last
keyboard or pointer input. That single number is the entire basis for telling
working time from break time. It carries no content.

## Camera opt-in

Camera features are **not implemented**. In this version:

- No camera code exists anywhere in the repository.
- Camera permission requests are **denied at the Electron session level**, so
  even a compromised renderer calling `getUserMedia` would be refused.
- The settings toggle is disabled in the UI _and_ the IPC schema rejects
  `cameraFeaturesEnabled: true`, so the contract cannot advertise a capability
  the code does not have.

When camera features are eventually built, these rules are binding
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
| Quit (window or tray)     | Orderly shutdown; monitoring cannot continue                     |
| **Delete all local data** | Removes every file, resets settings, and clears onboarding state |
| Retention: session-only   | Records are discarded when the app closes normally               |
| Retention: 30 days        | Records older than 30 days are dropped when loaded               |

Delete All Local Data ends any running session first, so nothing is being written
while deletion happens. It also clears the record that onboarding was completed —
the user is returned to a genuinely fresh state, not a partial one.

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
   everything". Any new stored type must be added to both.
4. **Log files.** A future crash reporter or file logger would reintroduce an
   uncontrolled copy of user data. If one is ever added, it must be covered by
   Delete All Local Data.
5. **Aggregate exports.** A "share my report" feature would create the first path
   off the machine. It would need its own consent design and explicit review.
6. **Inference beyond the evidence.** The privacy risk is not only what is stored
   but what is claimed. See [product-boundaries.md](product-boundaries.md).
