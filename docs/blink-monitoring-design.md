# Design note: local blink monitoring

Written before implementation, as the record of what was decided and why. It
covers the camera pipeline, the detector, the metrics, and the notification
lifecycle. Product boundaries in [product-boundaries.md](product-boundaries.md)
still apply: this observes blink _events_, and nothing about eye health.

## 1. Where capture happens, and why

**In the renderer.** `getUserMedia` and `<video>` are browser APIs and exist only
there. Moving capture to the main process would mean shipping frames across a
process boundary, which is exactly what the privacy model forbids.

The consequence is deliberate: **frames and landmarks never leave the renderer.**
They live in a `<video>` element and a WASM heap, are overwritten by the next
sample, and are never serialised, drawn to a persisted canvas, or sent over IPC.
What crosses IPC is a small numeric observation — a blink count, a validity flag,
a confidence band.

## 2. Landmark library

**`@mediapipe/tasks-vision@0.10.35`**, Apache-2.0, pinned exactly.

| Candidate                                     | Verdict                                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@mediapipe/tasks-vision`                     | **Chosen.** Actively maintained by Google, runs fully offline in WASM, ships its own runtime, and exposes blendshape scores that give a direct eye-closure signal. |
| `@tensorflow-models/face-landmarks-detection` | Rejected. Pulls a TFJS backend stack for no additional capability, and its MediaPipe runtime wraps the same library anyway.                                        |
| `face-api.js`                                 | Rejected. Last meaningful release 2020, depends on an old TFJS, no current Electron story.                                                                         |

Cloud vision services were never candidates: a network call would break the
local-first guarantee outright.

### Why blendshapes rather than raw geometry

The task can output `faceBlendshapes`, including `eyeBlinkLeft` and
`eyeBlinkRight` in 0–1. Deriving an eye-aspect ratio from raw landmark
coordinates is the common alternative, but it is sensitive to head roll, camera
angle, and face size, and needs per-user normalisation to mean anything. The
blendshape score is already normalised by the model. We use it as the openness
signal and keep the raw landmark array untouched and unexported.

## 3. Where inference runs

**On the renderer thread, throttled**, not in a worker — for now.

The detector samples at a target **15 Hz**, not at camera frame rate. A blink
lasts roughly 100–400 ms, so 15 Hz gives several samples per blink, which is
enough for a closed→open transition while leaving most frames unprocessed.

A worker was considered and rejected _for this branch_ because it requires
transferring frames via `OffscreenCanvas`, which adds a second copy of the frame
and a second lifecycle to tear down correctly. That trade is only worth making if
profiling shows UI stalls. The sampling loop is isolated behind
`MediaPipeBlinkSensor`, so moving it later does not touch the domain.

**This is recorded as a measured risk, not a proven non-issue.** See the
performance section of the PR for what was actually observed.

## 4. Asset loading, CSP, and the `file://` problem

Both asset kinds are local:

- The WASM runtime ships inside the npm package and is copied into the renderer's
  `public/vision/wasm/` by `npm run setup:vision`.
- The `face_landmarker.task` model (3.58 MB) is not on npm. The same script
  downloads it once from a pinned URL and caches it in `public/vision/models/`.
  Both are git-ignored build inputs, not committed binaries.

**The problem.** In production the renderer is loaded with `loadFile`, so its
origin is `file://`. Chromium blocks `fetch()` on `file://`, and MediaPipe fetches
its own WASM and the model. Development works (Vite serves over `http://`), so
this would have been a defect that only appears in a built app.

**The fix.** Production serves the renderer over a custom `app://` protocol
registered in the main process, reading only from the build output directory.
This keeps a real origin, so `fetch` works and `connect-src 'self'` is meaningful.
It is a standard Electron pattern and does not relax `webSecurity`,
`contextIsolation`, or the sandbox.

**CSP changes**, both minimal and justified:

| Directive     | Before   | After                       | Why                                                                                                                                                               |
| ------------- | -------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `script-src`  | `'self'` | `'self' 'wasm-unsafe-eval'` | WASM compilation requires it. This is the narrow grant that exists specifically so WASM does not need `unsafe-eval`; it does **not** permit `eval` of JavaScript. |
| `connect-src` | `'none'` | `'self'`                    | Loading the local WASM and model over the app's own origin. Still no remote origin is reachable.                                                                  |
| `worker-src`  | (absent) | `'self' blob:`              | MediaPipe's runtime creates a worker from a blob.                                                                                                                 |
| `media-src`   | (absent) | `'self' blob:`              | The `<video>` element bound to the camera stream.                                                                                                                 |

`unsafe-eval` remains forbidden. No remote origin is permitted by any directive.

## 5. Camera permission

The main process currently denies **every** permission request. That stays the
default. The single exception is `media`, and only when **all** of these hold:

1. the user has enabled camera monitoring in settings, and
2. the request comes from the application's own window.

Everything else — geolocation, MIDI, notifications-from-renderer, device access —
is still denied outright, and denials are still logged. Turning camera monitoring
off returns the handler to denying `media` as well.

## 6. Blink detection

A pure state machine over a stream of `(timestampMs, opennessScore, faceVisible)`
samples. It lives in `src/core/vision/blinkDetector.ts`, imports nothing, and is
unit-tested against synthetic sequences — no face imagery is committed anywhere.

**States:** `open → closing → closed → reopening → open`, with a blink emitted
only on a completed `closed → open` transition.

Rules, all centralised as named thresholds:

| Rule              | Value           | Reason                                                                                                                  |
| ----------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Closed threshold  | openness ≥ 0.5  | Blendshape score above which the eye counts as closed.                                                                  |
| Open threshold    | openness ≤ 0.35 | Separate, lower threshold. The gap is hysteresis: a signal hovering at one value cannot oscillate into repeated events. |
| Minimum closure   | 60 ms           | Shorter than a real blink; treated as noise.                                                                            |
| Maximum closure   | 500 ms          | Longer is a sustained closure, not a blink.                                                                             |
| Refractory period | 120 ms          | No second blink may be emitted within this window.                                                                      |

Consequences that fall out of these rules, each covered by a test:

- A sustained closure (resting eyes, squinting) exceeds the maximum and emits
  **nothing**, however long it lasts. It does not repeat-fire.
- Losing the face mid-blink discards the in-progress blink rather than completing
  it on reacquisition, so a person walking away cannot manufacture an event.
- Threshold chatter cannot produce duplicates, because of the hysteresis gap and
  the refractory period.

### Calibration

No guided calibration in this branch. The blendshape score is already normalised
by the model, so the fixed thresholds above are defensible defaults, and a
calibration flow that produced a _worse_ threshold than the default would be
theatre. The detector exposes its thresholds so a future adaptive baseline can
replace them without touching callers. This is stated as a limitation rather than
implied to be solved.

## 7. Metrics, and when we refuse to show them

The rolling window is **60 seconds**, and the denominator is **valid observation
time only** — samples where a face was present and the signal was usable. Time
spent away from the camera is excluded rather than counted as zero blinking,
because counting absence as "not blinking" is precisely the fabrication the
product principles forbid.

A blink rate is withheld until **20 seconds** of valid observation exist inside
the window. Until then the UI says _Building baseline_, not a number.

| Shown                 | Definition                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| Session blink count   | Completed blinks since the session started. An integer, never estimated.                             |
| Rolling rate          | Blinks in the window ÷ valid observation minutes in that window. Rounded to whole blinks per minute. |
| Time since last blink | Wall-clock since the last completed blink. Shown only while the signal is valid.                     |
| Signal state          | `no-camera`, `starting`, `no-face`, `poor-signal`, `tracking`, or `stale`.                           |
| Observation window    | Stated in the UI, so the number has a stated meaning.                                                |

Metrics go **stale** when inference stops or the face is lost; the UI marks them
stale rather than continuing to display the last value as if it were current.

## 8. What crosses IPC, and what persists

**Crosses IPC (renderer → main), validated by Zod:** blink count delta, valid
observation milliseconds, signal state, and a confidence band. Nothing else.

**Persisted** (schema v3, migration from v2):

| Field                             | Why it is safe                                          |
| --------------------------------- | ------------------------------------------------------- |
| `cameraMonitoringEnabled`         | A preference.                                           |
| Session `blinkCount`              | An aggregate integer.                                   |
| Session `validObservationSeconds` | An aggregate duration.                                  |
| Intervention `trigger` reason     | Short enum + human sentence, already shown to the user. |
| Intervention `outcome`            | Existing lifecycle, extended with `snoozed`.            |

**Never persisted, and never sent over IPC:** frames, face crops, landmark
arrays, blendshape vectors, per-sample openness values, or anything from which
facial geometry could be reconstructed. Per-sample data exists only inside the
renderer's detector instance and is overwritten continuously.

`session-only` retention keeps its meaning: none of the new session records reach
disk under that setting. 30-day retention applies to them like any other record.

## 9. Notification and intervention lifecycle

Notifications are **native**, created in the main process, so they arrive when the
window is hidden to the tray.

```
triggered → notified | notification-unsupported | notification-failed
          → opened → completed | dismissed | snoozed | expired
```

Rules:

- One notification per intervention. Delivery is attempted once.
- **Delivery is not completion.** A delivered notification says nothing about
  whether the user did anything; the outcome is recorded separately.
- Clicking the notification restores and focuses the window and routes to that
  intervention.
- A failed or unsupported notification never stops monitoring. The intervention
  still exists in the window; only the desktop nudge is missing, and that fact is
  recorded on the record rather than hidden.
- The existing persist-before-commit rule is unchanged: the intervention is
  written before it is shown, and a failed write produces no visible success.

## 10. Failure and degradation

Camera failure is expected, not exceptional. Distinct, separately reported states:
permission denied, no camera present, camera in use by another application,
initialisation or model-load failure, no face, and poor signal.

In every one of them the application **keeps working as a time-based tool**: the
near-work rules and the microbreak and distance-break interventions depend only on
session duration and continue unaffected. Only the blink-derived rule stands down,
and Blink Load reports `unavailable` with the reason — the behaviour that already
exists today.

## 11. Threat model

| Concern                                   | Mitigation                                                                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Frames reaching disk                      | No code path writes image data. The repository has no image sink, and the persisted schema has no binary field.                                 |
| Frames reaching the main process          | The IPC contract carries numbers only, validated by schema on arrival.                                                                          |
| Frames reaching the network               | `connect-src 'self'`, no HTTP client in main, no telemetry.                                                                                     |
| Camera on without the user knowing        | Camera starts only after explicit opt-in, the UI shows an unmistakable on-state, and tracks are stopped when monitoring stops or the app quits. |
| A compromised renderer opening the camera | The main-process permission handler grants `media` only while the user's own setting is on; otherwise it is denied at the Electron layer.       |
| Model swapped for a malicious asset       | Model URL is pinned and the setup script prints the SHA-256 of what it wrote.                                                                   |
| Biometric template reconstruction         | Nothing per-sample is stored or transmitted; only counts and durations.                                                                         |
