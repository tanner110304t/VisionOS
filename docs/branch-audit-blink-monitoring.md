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

## Known remaining gaps

- **Real-world accuracy is unknown.** This is the headline gap. See
  [blink-validation-protocol.md](blink-validation-protocol.md).
- **Lifecycle interruptions are unhandled.** Suspend, resume, lock, unlock, and
  camera removal are not handled, so a closed lid may still be counted as work.
  This predates the branch and is recorded in the roadmap.
- **Inference runs on the renderer thread** and has not been profiled.
- **Windows application identity** for notifications has not been established,
  so toast behaviour in a packaged build is unknown.

## What must not be claimed yet

Until the protocol has been run and recorded: no accuracy figure, no
"real-time blink monitoring" product claim, and no statement that notifications
are production-ready.
