# Branch audit: blink monitoring

Requirement-to-evidence for `feature/blink-monitoring-notifications-ui`, written
against the code rather than the previous report. "Verified" here means an
automated test or an observed run — not that the code exists.

## Status

| Requirement                                                                  | Status                                       | Evidence                                                                                                     |
| ---------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Local blink detection from landmarks                                         | Implemented, **not validated on real faces** | 31 unit tests on synthetic sequences; no human ground truth yet                                              |
| Blink state machine, duration bounds, debounce, sustained closure, face loss | Implemented and verified                     | `tests/unit/blinkDetector.test.ts`                                                                           |
| Rolling rate with valid-observation denominator                              | Implemented and verified                     | `tests/unit/blinkMetrics.test.ts`                                                                            |
| Rate withheld until enough observation                                       | Implemented and verified                     | Same, plus `blinkMonitoring.test.ts`                                                                         |
| Signal quality                                                               | **Reimplemented this pass**                  | Was a binary check presented as confidence; now a categorical policy with `tests/unit/signalQuality.test.ts` |
| `poor-signal` reachable                                                      | **Fixed this pass**                          | Reachable via `eyes-disagree` and `unstable-recent-signal`, both tested                                      |
| Frames/landmarks never persisted or transmitted                              | Implemented and verified                     | IPC schema has four numeric fields; `blinkMonitoring.test.ts` asserts stored shape                           |
| Camera permission gated in main                                              | Implemented, **not runtime-verified**        | Code path reviewed; observed denial when setting is off                                                      |
| Truthful onboarding and consent                                              | **Fixed this pass**                          | Was false; now `tests/renderer/cameraConsent.test.tsx`                                                       |
| No `getUserMedia` before opt-in                                              | **Newly proven this pass**                   | Three tests stub `mediaDevices` and assert zero calls                                                        |
| Development-only diagnostics                                                 | **Added this pass**                          | `DetectorDiagnostics.tsx`; absence in production is tested                                                   |
| Model asset digest verification                                              | **Added this pass**                          | Committed SHA-256, fail-closed, atomic publish; tamper case exercised manually                               |
| Native notification delivery status                                          | Implemented, **visible delivery unverified** | Delivery/unsupported/failed recorded and tested; no human has confirmed a Windows toast appeared             |
| Notification click-to-focus                                                  | Implemented, **unverified**                  | Handler wired; never exercised by a person                                                                   |
| Sleep / wake / lock / camera removal                                         | **Not implemented**                          | Deferred; see below                                                                                          |
| Sampling-rate comparison (15/20/30 Hz)                                       | **Not done**                                 | Needs real hardware measurement                                                                              |
| CPU / memory / responsiveness evidence                                       | **Not measured**                             | Needs a real session                                                                                         |
| Design-token layer, full brand pass                                          | **Not done**                                 | Deferred                                                                                                     |
| Camera device selection                                                      | **Not done**                                 | Deferred                                                                                                     |

## Contradictions found and fixed

1. **Onboarding claimed camera features were "not part of this version"** while
   the branch shipped them. This invalidated consent and was the most serious
   problem on the branch.
2. **Settings said "No camera code exists in this version, so this cannot be
   turned on"** with a permanently disabled toggle.
3. **`MINIMUM_TRACKING_CONFIDENCE = 0.4` compared against a value that was only
   ever 1 or 0.** The threshold could never fire, so `poor-signal` was
   unreachable and the UI implied a quality gate that did not exist.
4. **The setup script printed a digest but never checked it**, so a cached wrong
   or tampered model was accepted silently.

## Second-pass corrections

Made after a review of the first remediation pass, all in the "accurate
description" category rather than new behaviour:

| Finding                                                                         | Correction                                                                                                                                                                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The two consent buttons had unequal visual weight (`button--primary` on enable) | Both now use identical styling, and a test asserts the class strings match. Consent that was nudged is not freely given                                                                                |
| Copy said the app stores "seconds your face was actually visible"               | It stores seconds of **usable eye signal**, which is strictly less: a visible face whose reading is rejected does not count. Corrected in onboarding, the dashboard, the schema comment, and both docs |
| Diagnostics were described as "current sample only"                             | They also carry a rejection tally, running blink count, recent good-ratio, and last blink duration. Described exactly now, including that all are bounded and discarded on stop                        |
| Product name treated as settled                                                 | Recorded as a working title, with Apple's `visionOS` flagged, in product-boundaries.md                                                                                                                 |

## Third-pass corrections (pre-push cycle)

An independent audit found three defects that earlier passes missed, plus a
further set of stale documentation. All are fixed; none had been reported by the
implementer, which is the point worth noting.

| Defect                                                                                                                                                                                                            | Correction                                                                                                                                            | Evidence        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| **Session metadata lied.** `cameraEnabled: false` / `mode: 'activity-only'` were set at session start and never updated, so every camera session claimed it had not used the camera — while carrying blink totals | Monotonic `markCameraUsed`, applied in the same synchronous step as the aggregate it explains; schema v4 repairs existing records                     | Automated test  |
| **Media permission did not require an active session**, nor check the sender, origin, or media kind — so a preference alone would have permitted capture, and `media` could have carried audio                    | Extracted pure policy requiring assets, preference, active session, trusted sender, trusted origin, video-only, and permitted lifecycle. Fails closed | Automated test  |
| **`app://` containment used `startsWith`**, which a sibling directory such as `renderer-evil` satisfies                                                                                                           | Segment-wise containment via `path.relative`, raw-path inspection before URL normalisation, method and host restriction, and NUL/encoding rejection   | Automated test  |
| `neverCollectedData` named a list containing camera frames, which _are_ collected and merely not retained                                                                                                         | Renamed `neverStoredData`, with the reason recorded in the module                                                                                     | Code inspection |
| `SECURITY.md` and `privacy-model.md` still showed `connect-src 'none'` and claimed Zod was the only runtime dependency                                                                                            | Corrected to `connect-src 'self'` with its rationale, and both dependencies named                                                                     | Code inspection |
| `README.md` said the app reads "exactly one thing"; `architecture.md` said the camera pipeline does not exist                                                                                                     | Both corrected                                                                                                                                        | Code inspection |

## Fourth pass — reported field failure, 2026-07-27

The first defect below was reported by the user from live use, not found by
audit. It is the most serious found on this branch, because every automated test
passed while the feature did not work for its actual use case.

| Defect                                                                                                                                                                                                                                   | Correction                                                                                                                                                                                   | Evidence                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Blinks were counted only while the user looked at the webcam.** Looking anywhere else on the laptop screen stopped the count entirely — not degraded it. Fixed thresholds were applied to a signal whose resting level moves with gaze | Per-eye rolling open baseline; thresholds applied to the distance above it. Cross-eye agreement moved onto baseline-relative values, where a constant per-eye offset is already removed      | User-reported; automated test   |
| **The detector could not recover.** With a resting value above the reopening threshold it entered `closed` and had no route out, so the failure was permanent for the rest of the session                                                | Explicit `sustained` phase, left as soon as the eye is no longer scored closed. Makes the condition recoverable and visible; does not by itself count anything                               | Code inspection; automated test |
| **`blink-monitoring-design.md` asserted the false premise** that the blendshape score "is already normalised by the model", and concluded fixed thresholds were therefore safe                                                           | Corrected in place with the mechanism, and the superseded claim left visible rather than quietly deleted                                                                                     | Code inspection                 |
| **Lifecycle interruptions were unhandled** — the gap recorded below on the previous pass                                                                                                                                                 | Lock/suspend release the camera without ending the session; track-end recovery is bounded at three attempts; generation tokens prevent a late acquisition installing into a stopped pipeline | Automated test                  |
| **Symbolic links inside the asset root were not considered** by `app://` containment, which reasons about text and cannot see the filesystem                                                                                             | The resolved file is confirmed inside the root after links are followed                                                                                                                      | Code inspection                 |
| Design doc listed a "confidence band" crossing IPC, and schema v3                                                                                                                                                                        | Corrected: no confidence value exists, and the schema is v4                                                                                                                                  | Code inspection                 |

## Fifth pass — second round of reported field failures, 2026-07-27

All five defects below were found by the user in live use. The first is the most
serious defect on the branch: the feature worked only while its own window was in
front, which is the opposite of when it is needed.

| Defect                                                                                                                                                                                                                 | Correction                                                                                                                                             | Evidence                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| **Monitoring stopped whenever the window was not in front.** Chromium throttles background timers to ~1/minute and the sampling loop is a `setInterval`, so minimising or working in a browser observed almost nothing | `backgroundThrottling: false` plus `--disable-backgrounding-occluded-windows` for the covered-window case, which is tracked separately from visibility | User-reported; code inspection  |
| **A stalled loop fabricated observation time.** One sample credited the whole gap since the previous one, so a throttled loop turned a single frame into a minute of "usable eye signal"                               | A sample credits at most four sampling periods; longer gaps are counted as stalls and shown in diagnostics                                             | Code inspection; automated test |
| **Windows toasts never appeared.** No AppUserModelID was ever set, so Windows had no application to file a toast against and discarded it silently                                                                     | Identity set at startup — the installer's in a packaged build, the running executable in development                                                   | User-reported; code inspection  |
| **"Sent" was reported before Windows had answered.** `notify` returned `delivered` when `show()` did not throw, describing the call rather than the outcome                                                            | `notify` is asynchronous and waits for `show` or `failed`; a refusal names the settings that usually cause it                                          | Code inspection; automated test |
| **Reacquiring a closed eye completed a blink nobody saw.** After signal loss, a closed reading opened a fresh closure stamped with the current time — the shape a fast head turn produces                              | Reacquiring closed enters `sustained`: unable to emit, re-armed on reopening. Costs exactly one unverifiable blink per dropout                         | User-reported; automated test   |
| **A single frame was enough to be a blink.** At 15 Hz one sample spans ~67 ms and cleared the 60 ms minimum unaided                                                                                                    | A closure must span at least two consecutive frames at closure level; hysteresis-band samples do not count toward it                                   | Code inspection; automated test |

## Sixth pass — verifying the fifth pass, 2026-07-28

The fifth pass was re-inspected against source rather than against its own
report. Two of its corrections were wrong or incomplete, and both are recorded
here because a remediation that reports success without delivering it is the
same class of failure as the one it was fixing.

| Defect                                                                                                                                                                                                                                                  | Correction                                                                                                                                                                        | Evidence                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **The notification timeout reported `delivered`.** Silence from the shell was still being treated as success — the exact defect the fifth pass claimed to have fixed                                                                                    | Silence is its own outcome: `timed-out`, or `setup-required` where the cause is known                                                                                             | Code inspection; automated test |
| **The development AppUserModelID could never match a shortcut.** It was set to `process.execPath`, but Windows resolves the identity through a Start Menu shortcut carrying the same value, and this repository has **no packaging step** to create one | One constant identity everywhere, plus `npm run setup:notifications` to create the shortcut explicitly. Silence on an unpackaged Windows build now names that command             | Code inspection                 |
| **A ticking timer was taken as a working camera.** Nothing checked that the decoder had produced a new frame, so a stalled video pipeline would score repeats of one frame as healthy observation                                                       | `currentTime` must advance before inference runs; a repeat credits no time and is reported to the detector as absent signal                                                       | Code inspection; automated test |
| **The "four sampling periods" credit was arbitrary.** It was chosen to be loose, not derived                                                                                                                                                            | Replaced with a 1.5-period scheduler-jitter tolerance, justified from event-loop timing, and a late sample now credits **zero** rather than a partial allowance                   | Code inspection; automated test |
| Assist click routing had no deterministic exercise                                                                                                                                                                                                      | The test notification carries the most recent suggestion's real id when one exists, so it drives the production restore-focus-and-route path without creating or altering records | Code inspection                 |

## Seventh pass — verifying the sixth pass, 2026-07-28

Three defects, all introduced by the sixth pass's own notification work. The
first is the worst kind: a remediation that reported success while doing nothing.

| Defect                                                                                                                                                                                                                                                                                        | Correction                                                                                                                                           | Evidence                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **`setup:notifications` never set the AppUserModelID.** It created the shortcut, declared the COM interop needed to attach the identity, then never called it — and printed that it had. The shortcut's whole purpose is that identity, so the command fixed nothing while claiming otherwise | The property store is now written through `IPersistFile` + `IPropertyStore`, committed, saved, and **read back**; a mismatch throws                  | Code inspection; automated test |
| **A delivered notification was collectable.** After `notify` resolved, the only reference was notification → listener and never the reverse, so the object could be collected before the user clicked — and a collected notification delivers no click                                        | The adapter retains each live notification until it is clicked or dismissed                                                                          | Code inspection; automated test |
| **Silence was diagnosed rather than reported.** Any unpackaged Windows build answered `setup-required`, asserting a cause. Focus assist and a per-app notification setting produce identical silence                                                                                          | Always `timed-out`; the candidates move into `reason`, ordered by likelihood and offered rather than asserted. The `setup-required` state is removed | Code inspection; automated test |

A note on why the second survived a passing suite: every existing test held its
notifications alive through its own array, so a collectable object and a retained
one were indistinguishable. The new tests assert the retention directly.

## Eighth pass — a physical retest failure, 2026-07-28

The first defect on this branch found by using the application rather than by
reading it. Detection worked, the count reached twenty-six, and it stopped for
good; new sessions and a full restart did not restore it.

| Defect                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Correction                                                                                                                                                                   | Evidence                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **The baseline freeze could not thaw.** An elevated reading is withheld from the history so a long closure cannot redefine "open" as "shut" — but whether a reading is elevated is judged by normalising against the very baseline being held still, so the only readings that could end the freeze were the ones it discarded. A user whose baseline was learned facing the camera and who then looked at a screen below it was scored as permanently closed | The withholding is bounded by `maximumElevatedMs` (2 s). Past it the elevation is no longer read as a closure: the history is discarded and relearned from the current level | User-reported observation; persisted session records; automated test |
| **A wedged detector was indistinguishable from a still face.** The camera reported "face detected", the rate read zero, and the count silently never moved. Every existing "no rate" reason describes a _missing_ signal, so none of them covered a signal that is present and producing nothing                                                                                                                                                              | `noBlinksDespiteSignal` is set when the window holds the full 20 s of valid observation and no blinks, and the panel says plainly that detection has probably stopped        | Code inspection; automated test                                      |

Five existing tests asserted the unbounded freeze directly — that a sixty-second
closure left `isFrozen` true and the baseline unmoved. They encoded the defect,
so they were reframed around the guarantee that actually matters: no false blink
across a sustained closure, and a stated, tested bound on how long recovery takes.
The freeze itself is still tested, over the window it is meant to cover.

**A limitation this pass measured but did not remove.** After a change of resting
level, counting is degraded until the estimator catches up. A change large enough
to read as a closure re-learns in about four seconds; one landing just below that
level gets no help from re-learning and waits out the 20-second quantile window
instead, taking about sixteen. Bounded and self-correcting, unlike the defect
above — but a tester who blinks six seconds after moving will see a low count for
reasons that are not a fault, so the retest must allow settling time.

## Known remaining gaps

- **Real-world accuracy is unknown.** This is the headline gap, and the fourth
  pass makes it sharper rather than softer: a whole class of failure was invisible
  to a passing test suite. See
  [blink-validation-protocol.md](blink-validation-protocol.md).
- **The off-axis correction is unverified in the field.** It is reasoned from the
  mechanism and tested against synthetic fixtures. Whether real blink amplitude
  at real gaze angles clears the threshold is a live question.
- **Inference runs on the renderer thread** and has been profiled only through one
  user report on one machine.
- **Windows application identity** for notifications has not been established,
  so toast behaviour in a packaged build is unknown.
- **Physical lock, sleep, and device-removal behaviour** is implemented and
  unit-tested but has not been observed on real hardware.

## What must not be claimed yet

Until the protocol has been run and recorded: no accuracy figure, no
"real-time blink monitoring" product claim, and no statement that notifications
are production-ready.
