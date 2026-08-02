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
What crosses IPC is a small numeric observation — a blink count delta, usable and
elapsed durations, and the camera's state. See §8.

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
angle, and face size. The blendshape score is invariant to all three, which is
why it is used. The raw landmark array is untouched and unexported.

**Correction, 2026-07-27.** This section previously said the blendshape score
"is already normalised by the model", and drew the conclusion that fixed
absolute thresholds were therefore safe. That was wrong, and it caused a real
field failure: blinks were counted only while the user looked directly at the
webcam.

The score is invariant to head _pose_; it is not invariant to _gaze_. The upper
lid follows the eye downward, so looking at a laptop screen below the camera
raises the resting score — the model is reporting a genuine partial lid closure,
not making an error. The two eyes are also affected unequally when the head is
angled, because the further eye is foreshortened. A fixed threshold interpreted
that raised resting level as an eye already closed. See §6.1.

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

The main process denies **every** permission request by default. The single
exception is `media`, and only when **all** of these hold:

1. the verified model assets are present;
2. the user has enabled camera monitoring in settings;
3. a session is **actively running** — a stored preference is not consent to
   observe right now, and a paused session is not an active one;
4. the request comes from the application's own `WebContents`;
5. the requesting frame is on the application's own origin;
6. the requested media is **video only** — naming `audio`, or mixing it with
   video, is refused outright rather than partially granted;
7. the lifecycle permits capture — not quitting, not locked, not asleep.

The decision is a pure function in `src/main/security/mediaPermissionPolicy.ts`
so that each of those branches is testable without a browser window, and it
starts denied rather than granted.

Everything else — geolocation, MIDI, notifications-from-renderer, device access —
is still denied outright. Denials are logged with a reason category only: no URL,
no origin, no frame content. Turning camera monitoring off, pausing, ending the
session, or locking the screen each returns the handler to denying `media`.

## 6. Blink detection

A pure state machine over a stream of `(timestampMs, opennessScore, faceVisible)`
samples. It lives in `src/core/vision/blinkDetector.ts`, imports nothing, and is
unit-tested against synthetic sequences — no face imagery is committed anywhere.

**States:** `open → closed → open`, with a blink emitted only on a completed
`closed → open` transition, plus two states that emit nothing: `signal-lost`
when there is no usable reading, and `sustained` for a closure that has already
run past the maximum and can therefore never become a blink.

The thresholds below are applied to a **baseline-relative** openness value, not
to the raw blendshape score. §6.1 explains why, and what happens without it.

Rules, all centralised as named thresholds:

| Rule                   | Value           | Reason                                                                                                                  |
| ---------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Closed threshold       | openness ≥ 0.5  | Baseline-relative value above which the eye counts as closed.                                                           |
| Open threshold         | openness ≤ 0.35 | Separate, lower threshold. The gap is hysteresis: a signal hovering at one value cannot oscillate into repeated events. |
| Minimum closure        | 60 ms           | Shorter than a real blink; treated as noise.                                                                            |
| Minimum closed samples | 2               | A duration bound alone filters nothing the sampler cannot resolve — see §6.2.                                           |
| Maximum closure        | 500 ms          | Longer is a sustained closure, not a blink.                                                                             |
| Refractory period      | 120 ms          | No second blink may be emitted within this window.                                                                      |

Consequences that fall out of these rules, each covered by a test:

- A sustained closure (resting eyes, squinting) exceeds the maximum and emits
  **nothing**, however long it lasts. It does not repeat-fire.
- Losing the face mid-blink discards the in-progress blink rather than completing
  it on reacquisition, so a person walking away cannot manufacture an event.
- Threshold chatter cannot produce duplicates, because of the hysteresis gap and
  the refractory period.

### 6.1 Gaze dependence, and the adaptive baseline

**Reported failure.** Blinks were detected only while the user faced the camera
with their pupils directed at it. Looking anywhere else on the laptop screen
stopped the count. Reported by the user on an ASUS Zenbook, 2026-07-27.

**Mechanism.** Two effects compound, and the second is what makes the failure
total rather than merely inaccurate.

1. **The resting score rises with downward gaze.** The lid follows the eye, so
   ordinary screen use lifts the resting `eyeBlink` score. The two eyes are
   lifted unequally when the head is angled toward one side of the display.
2. **The detector could not recover from it.** Reopening required openness to
   fall to `openAtOrBelow` (0.35). A resting value above that is never a
   reopening, so the first closure never completed — and the detector could not
   leave `closed` either, because leaving required the same reading. The count
   did not degrade with gaze angle. It stopped, and stayed stopped for the rest
   of the session.

A third effect made this worse before it was corrected: cross-eye agreement was
judged on **raw** scores, so a constant per-eye offset from an angled head was
scored as the two eyes disagreeing, and ordinary off-centre gaze was classified
as an unusable reading.

**Correction.** Two changes, addressing the two halves separately.

- `EyeBaseline` (`src/core/vision/eyeOpennessBaseline.ts`) keeps a rolling
  ~20-second history per eye and takes its 20th percentile as that eye's current
  open baseline. Readings are expressed as a fraction of the distance from that
  baseline to fully closed. The baseline adapts over seconds; a blink lasts a
  fraction of one; so gaze position is absorbed and the blink survives. Cross-eye
  agreement is then judged on these relative values, where a constant offset has
  already been removed.
- The detector gained the `sustained` phase, which an over-long closure moves to
  and which is left as soon as the eye is no longer scored closed — no hysteresis
  needed, because nothing can be emitted from it. This alone counts nothing extra;
  what it does is make the failure recoverable and visible instead of permanent.

**Why not simply lower the thresholds.** A global threshold change trades one
gaze position for another: low enough to catch a blink at the bottom of the
screen is low enough for resting lids at the top to read as closed. The problem
is a moving baseline, and no fixed number is correct against a moving baseline.

**Why this is not a calibration flow.** The user is never asked to hold a pose,
nothing is stored, and there is no state to get wrong across sessions. A guided
calibration would also capture exactly one posture, which is the situation that
caused this failure.

**Costs, stated plainly.**

- About two seconds of warm-up before the baseline exists, plus roughly half a
  second more for the stability window to fill. During it the signal is reported
  as `baseline-warming-up`, counts nothing, and adds nothing to usable
  observation time. It is not presented as an error.
- After more than five seconds without a usable reading the baselines are
  discarded and warm-up repeats, because the posture behind them can no longer
  be assumed.
- A reading that stays at closure level for longer than two seconds is treated
  the same way: too long to be a closure, so the history is discarded and
  relearned. See 6.1.1 for why an unbounded refusal to learn was worse.
- After a change of resting level, counting is degraded until the estimator
  catches up. The bound depends on how large the change is: one big enough to
  read as a closure re-learns in about four seconds, while one landing just
  below that level waits out the quantile instead and takes about sixteen. A
  physical test that blinks immediately after moving will see a low count for
  reasons that are not a fault.
- Sensitivity now depends on the _amplitude_ of a blink above its baseline. If a
  real off-axis blink compresses so far that it no longer reaches halfway to
  fully closed, it will still be missed. Whether that happens is a live question;
  the diagnostics panel reports per-eye baselines, normalised values, and peak
  openness so the retest can answer it directly rather than by inference.

**Not verified:** every claim in this section about real gaze angles is reasoned
from the mechanism and tested against synthetic fixtures. No measurement of the
model's output on a real face at a real gaze angle exists in this repository.

### 6.1.1 The freeze that could not thaw

**Reported, physically.** Detection worked, the count reached twenty-six, and it
then stopped for the rest of the run. Ending the session and starting another did
not restore it. Nor did quitting the application, restarting the dev server, and
starting a third. Every numeric detector reading sat at zero.

**Cause, confirmed in source and reproduced in tests.** The baseline above
protects itself from long closures by withholding an elevated reading from its
own history — otherwise eyes held shut for longer than the window would teach it
that shut is what open looks like. Whether a reading counts as elevated is
decided by normalising it against the baseline, which is the same baseline the
withholding is holding still. So the state sustained itself: the only readings
that could end it were exactly the readings it discarded.

That is not a rare edge. A user whose baseline is learned facing the camera and
who then looks at a screen below it sits above the threshold for as long as they
keep working, and that eye is scored as permanently closed. No closure ever
completes, so no blink is ever counted. Where the two eyes latched unequally, the
asymmetry check also graded every sample `limited`, which stopped usable
observation time accruing as well — the persisted sessions show exactly that
shape: four to nine seconds of usable signal per session and a blink count of
zero.

Nothing recovered it because nothing was stored to recover. Restarting rebuilds
every object, and each fresh baseline re-latched within seconds of its warm-up,
because the posture that causes it is the posture the user works in.

**Correction.** The withholding is bounded by `maximumElevatedMs` (2 s, four
times the longest closure the detector will accept as a blink). Past it, the
elevation is no longer read as a closure: the history is discarded and relearned
from the current level — the same conclusion `maximumSignalGapMs` reaches about a
long blind interval, and for the same reason. Blinks and closures of blink-like
length are still fully protected, because they end long before the bound.

**Cost, stated plainly.** A genuinely sustained closure now re-baselines partway
through, so the eye reads as open while it is shut. That produces no false blink
— the value is flat, so no closed-then-open cycle occurs — and the open state is
reclaimed about four seconds after the eye reopens, which is the time it takes
open readings to become a fifth of the history. Both properties are pinned by
tests. Trading four seconds after an unusual deliberate action against permanent
failure during ordinary work is not a close call.

**Verified by:** automated test (`tests/unit/detectorRecovery.test.ts`,
`tests/renderer/blinkPipelineLifecycle.test.ts`). **Not verified:** that a real
webcam and a real face reproduce the same thresholds. That is a physical test.

### 6.2 False blinks from head and gaze movement

**Reported failure, 2026-07-27.** After the §6.1 correction, blinks were counted
across the whole screen, but movement sometimes produced a count that no blink
caused: _"Sometimes would record blinks if i moved my head away from the screen
or looked at something in the room etc."_ and _"only when you rapidly look left
or right away from the screen it registers that sometimes as a blink perhaps
50%"_.

Two mechanisms were found by inspection, both of which produce a blink-shaped
signal without a blink.

**A closure that was never observed closing.** On losing the face the detector
entered `signal-lost` and discarded any closure — correct. On reacquiring, if
the eye already read closed, it opened a _fresh_ closure stamped with the
current time. An eye that opened shortly after therefore produced a complete,
plausible blink measured from a moment nothing was watching. A fast head turn
degrades the signal briefly and returns on a lowered lid, which is exactly this
shape. The closing edge is the evidence, and during the dropout there was none.
Reacquiring closed now enters `sustained`: closed, unable to emit, re-armed as
soon as the eye opens. The cost is precisely one unverifiable blink per dropout.

**A closure seen in a single frame.** The pipeline samples at 15 Hz, so one
sample spans about 67 ms and cleared the 60 ms minimum on its own. One
mis-scored frame was a blink. A real closure is 100–150 ms and always spans
several frames, so requiring at least two consecutive frames at closure level
removes the whole class of single-frame artefacts without touching a real one.
Samples in the hysteresis band keep a closure alive but do not count toward the
floor — they are not readings that the eye was shut.

**Not corrected, and deliberately so.** Large gaze shifts are accompanied by
genuine blinks in normal physiology. If a real two-frame closure occurs during a
head turn, it is counted, because it happened. Whether the remaining reports are
artefacts or real gaze-evoked blinks is a measurement question, and the retest
asks for movement trials with the eyes **deliberately held open** to separate
them. No threshold was lowered or raised to make either mechanism go away.

## 7. Metrics, and when we refuse to show them

The rolling window is **60 seconds**, and the denominator is **valid observation
time only** — samples where a face was present and the signal was usable. Time
spent away from the camera is excluded rather than counted as zero blinking,
because counting absence as "not blinking" is precisely the fabrication the
product principles forbid.

A blink rate is withheld until **20 seconds** of valid observation exist inside
the window. Until then the UI says _Building baseline_, not a number.

| Shown                 | Definition                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session blink count   | Completed blinks since the session started. An integer, never estimated.                                                                                   |
| Rolling rate          | Blinks in the window ÷ valid observation minutes in that window. Rounded to whole blinks per minute.                                                       |
| Time since last blink | Wall-clock since the last completed blink. Shown only while the signal is valid.                                                                           |
| Signal state          | `starting`, `no-face`, `poor-signal`, `tracking`, `stale`, or camera-off (which covers `disabled`, every startup failure, `camera-lost`, and `suspended`). |
| Observation window    | Stated in the UI, so the number has a stated meaning.                                                                                                      |

Metrics go **stale** when inference stops or the face is lost; the UI marks them
stale rather than continuing to display the last value as if it were current.

**A detector that has stopped counting says so.** Every reason a rate is withheld
above describes a _missing_ signal, and the interface reports each of them. The
one failure none of them covers is the opposite: a signal that is present, graded
good, and producing no blinks. That is what 6.1.1 looked like from the outside —
a camera reporting "face detected", a rate of zero, and a count that quietly
never moved — and nothing in the interface contradicted it, so the only way to
find out was to watch the count for long enough to disbelieve it.

`noBlinksDespiteSignal` is set when the window holds the full 20 seconds of valid
observation and not one blink. Nobody sits at a screen that long without
blinking, so a zero across that much observation is evidence about the detector
rather than about the user, and the panel says so in those terms. It is measured
on the same sliding window as the rate, so it appears when counting stops, clears
on the first blink counted, and returns if counting stops again.

## 8. What crosses IPC, and what persists

**Crosses IPC (renderer → main), validated by Zod:** blink count delta, valid
observation milliseconds, elapsed milliseconds, and the camera state. Nothing
else. There is no confidence value — an earlier draft of this document listed
one, but the only thing available to compute it from was a binary "was a face
found", which is not a confidence and was removed rather than dressed up.

**Persisted** (schema v4, sequential migrations from v1):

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
- **Windows must know who is sending, and setting the identity is only half of
  it.** A toast is filed against an AppUserModelID, and Windows resolves that
  identity through a **Start Menu shortcut carrying the same value**. With no
  shortcut, `show()` returns without error and the toast is discarded — the
  failure mode is silence, not an exception. This was the cause of the reported
  failure on 2026-07-27: _"The test notifications did not work. Assist didn't
  work either."_ Nothing was wrong with the intervention logic; no toast had an
  application to belong to.

  This repository has **no packaging step** — no electron-builder, no Forge, no
  `package` script — so nothing ever creates that shortcut. `npm run
setup:notifications` creates it explicitly, once, and is a separate command
  because writing to someone's Start Menu is not a thing a build step should do
  behind their back. A single constant identity is used in development and
  production, because a value derived from the running executable could never
  match a shortcut and would only have exchanged one silence for another.

- **Delivery is reported after the operating system answers, not before.**
  `notify` used to return "delivered" the moment `show()` did not throw, which
  described the call rather than the outcome — so the application said "Sent"
  while Windows had thrown the toast away. It now waits for `show` or `failed`
  and distinguishes three outcomes that used to be one:

  | Outcome       | Meaning                                                                            |
  | ------------- | ---------------------------------------------------------------------------------- |
  | `delivered`   | The shell said it showed it.                                                       |
  | `failed`      | The shell said it refused it, with its reason.                                     |
  | `timed-out`   | The shell said nothing. Not the same as either, and no longer reported as success. |
  | `unsupported` | The platform has no notifications at all.                                          |

  Every value is something observed. There is deliberately **no** state meaning
  "we think we know why it was silent". An earlier draft had one — it answered
  `setup-required` for any unpackaged Windows build — and that stated a cause
  rather than recording an outcome. Focus assist produces byte-identical
  silence, and so does a notification the user has switched off for this app, so
  naming one of them as _the_ reason would have sent someone to fix the wrong
  thing with complete confidence. Candidate explanations belong in `reason`,
  where they can be offered without being asserted.

  `timed-out` collapses to `failed` for storage, so `notificationStatus` is
  unchanged and no migration is involved.

- **A delivered notification is kept alive until it is answered.** Once `notify`
  resolves, the only reference left is notification → listener and never the
  reverse, so the object is collectable — and a collected notification cannot
  deliver its click. The adapter holds each one until it is clicked or
  dismissed. This is invisible to a test that keeps its own references, which is
  exactly why it survived a passing suite.

- **The test notification exercises the click route, not only delivery.** When
  any suggestion exists in history the test toast carries that suggestion's real
  id, so clicking it drives the production restore-focus-and-route path. It
  creates and alters nothing: the notification points at a record that already
  exists.
- The existing persist-before-commit rule is unchanged: the intervention is
  written before it is shown, and a failed write produces no visible success.

## 10. Failure and degradation

Camera failure is expected, not exceptional. Distinct, separately reported states:
permission denied, no camera present, camera in use by another application,
initialisation or model-load failure, no face, poor signal, camera lost, and
suspended.

### 10.1 Running while the window is not in front

**Reported failure, 2026-07-27.** _"The biggest issue is that it does not record
blinks unless you are currently on the vision page like if i minimize it and
work on a browser it doesn't track anything even though the session is still
running."_

The pipeline is owned at the root of the renderer, not by a route, so navigating
inside the app was never the problem. The cause was Chromium: a page it
considers background — hidden, minimised, or fully covered — has its timers
throttled to roughly one firing per minute, and the sampling loop is a
`setInterval`. A session appeared to run and observed almost nothing.

This inverted the product. Someone reading in a browser is exactly the person
whose blink rate is worth observing; a tool that only counts while its own window
is in front measures attention to the tool rather than the work.

Two settings correct it, and they address different mechanisms:

- `backgroundThrottling: false` on the renderer, for hidden and minimised windows.
- `--disable-backgrounding-occluded-windows`, for a window that is still open but
  fully covered by another. Occlusion is tracked separately from visibility, so
  the first setting alone does not cover it.

Neither weakens the lock and sleep behaviour in §10.2: those release the camera
through a different path that does not depend on the window being visible.

Two further defects were found while diagnosing this, and the first is arguably
worse than the symptom.

**Fabricated observation time.** The loop credits the gap since the previous
sample as observed time, which is true at one sampling period and false at a
minute. A throttled loop was crediting a **full minute of "usable eye signal"
from a single frame** — fabricating the very denominator the metrics layer
exists to keep honest, on every machine, not only when throttled.

The rule now: a sample is on time if it arrives within **1.5 sampling periods**.
That tolerance comes from the scheduler, not from taste — a browser timer is
delivered on the event loop after the current task ends, so a 66.7 ms interval
competing with an inference frame lands a few to a few tens of milliseconds
late, and half a period covers that comfortably while coming nowhere near a
throttled interval measured in whole seconds. A late sample credits **nothing at
all**, not a partial allowance: the entire interval is uncertain, and any part
of it we credit is a guess about eyes nobody was watching.

**A ticking timer is not a working camera.** The two are independent. A timer
can fire perfectly while the decoder is stalled, and every tick would re-read
the same frame and score it as a healthy observation. The loop now checks that
the video's `currentTime` has advanced before running inference at all; a repeat
of the previous frame credits no time, runs no inference, and is reported to the
detector as absent signal so a closure cannot be bridged across frames that were
never seen. `Stale frames` in the diagnostics panel is what separates "the loop
is running" from "the camera is being read" — the distinction this whole failure
turned on.

**Not verified:** that Windows honours either setting. Both are physical tests.

### 10.2 Lifecycle interruptions

Capture must survive the machine being locked, slept, and interrupted, and must
never leave a camera open with nobody watching.

| Event                                             | Behaviour                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Screen lock / system suspend                      | Camera released, state `suspended`, **session keeps running**. Nobody is at the screen, but the work period is not over. |
| Unlock / resume                                   | A fresh camera is opened only if every other condition still holds. Monitoring switched off while locked stays off.      |
| Track `ended`, device removed, permission revoked | Reported as `camera-lost`; up to three reopen attempts at 2/4/6-second backoff, then it stops trying and says so.        |
| Camera disabled mid-session                       | Released immediately.                                                                                                    |
| Session end, window teardown, quit                | Released. The unmount path stops the pipeline even on a hot reload.                                                      |

Two mechanisms enforce this independently, and neither is trusted alone: the main
process refuses the media permission whenever the lifecycle disallows capture,
and the snapshot carries `captureAllowedByLifecycle` so the renderer releases
what it already holds. A renderer that ignored the snapshot would still be
refused a new stream.

Three properties hold across all of it, each covered by tests:

- **No duplicate resources.** Every `start` takes a generation token, and each
  await re-checks it. A camera that arrives after a stop is released by the code
  that requested it rather than left open.
- **No invented blinks on resumption.** The detector's temporal state is reset on
  start, and a long signal gap discards the baselines, so nothing carries across
  a discontinuity.
- **No unavailable time in the denominator.** `suspended` and `camera-lost` both
  collapse to camera-off for metrics.

**Not verified:** that Windows raises these events when expected, and that the
hardware indicator goes out. Both are physical observations.

In every one of them the application **keeps working as a time-based tool**: the
near-work rules and the microbreak and distance-break interventions depend only on
session duration and continue unaffected. Only the blink-derived rule stands down,
and Blink Load reports `unavailable` with the reason — the behaviour that already
exists today.

## 11. Threat model

| Concern                                      | Mitigation                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frames reaching disk                         | No code path writes image data. The repository has no image sink, and the persisted schema has no binary field.                                                                                                                                                                                                  |
| Frames reaching the main process             | The IPC contract carries numbers only, validated by schema on arrival.                                                                                                                                                                                                                                           |
| Frames reaching the network                  | `connect-src 'self'`, no HTTP client in main, no telemetry.                                                                                                                                                                                                                                                      |
| Camera on without the user knowing           | Camera starts only after explicit opt-in, the UI shows an unmistakable on-state, and tracks are stopped when monitoring stops or the app quits.                                                                                                                                                                  |
| A compromised renderer opening the camera    | The main-process permission policy grants `media` only when _all_ of: verified assets, explicit opt-in, an actively running session, the exact trusted `WebContents`, the app's own origin, video-only media, and a permitted lifecycle state. Audio, mixed audio/video, and every other permission fail closed. |
| Camera left open while the machine is locked | `powerMonitor` lock and suspend events refuse the permission and tell the renderer to release the stream. See §10.2.                                                                                                                                                                                             |
| Model swapped for a malicious asset          | Model URL is pinned and the setup script verifies the SHA-256 before publishing it, quarantining a mismatch.                                                                                                                                                                                                     |
| A crafted `app://` path reading other files  | Traversal is refused on the raw URL before parser normalisation can hide it, decoded exactly once, checked segment-wise, and the resolved file is confirmed inside the asset root after symbolic links are followed.                                                                                             |
| Biometric template reconstruction            | Nothing per-sample is stored or transmitted; only counts and durations. Per-eye baselines exist in renderer memory only, are development-only in the UI, and are discarded when the pipeline stops.                                                                                                              |
