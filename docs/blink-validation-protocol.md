# Blink detection: live validation protocol

The detector's _rules_ are covered by unit tests against synthetic sequences.
Those tests say nothing about whether it counts real blinks on a real face, or
whether a Windows notification actually appears. This document is the procedure
for finding both out.

**Nothing in this repository currently constitutes evidence of real-world blink
accuracy or notification delivery.** Until this protocol has been run and its
results recorded below, neither may be claimed.

## Ground rules

- One person on one machine is **a limited engineering check, not product
  accuracy**. Record it as such. A defensible accuracy claim needs several
  people across several cameras and lighting conditions.
- Enter the ground truth _before_ reading the detected count, so the displayed
  number cannot anchor your counting.
- Run **three trials** of the blink test, not one. A single trial cannot
  distinguish a systematic problem from a bad run.
- Never commit face imagery, video, or screen recordings of the camera view.
  Numbers and conditions only.
- If something cannot be observed, write **not observed**. Do not estimate and
  do not leave a blank that could later be read as a pass.

## Session metadata — record once

| Field                                            | Value |
| ------------------------------------------------ | ----- |
| Date                                             |       |
| Windows version (`winver`)                       |       |
| Laptop / webcam model                            |       |
| Glasses or contacts worn?                        |       |
| Lighting (bright / typical office / dim)         |       |
| Camera position (above screen, below, external)  |       |
| Approx. viewing distance                         |       |
| App commit SHA (`git rev-parse --short HEAD`)    |       |
| `npm run setup:vision` printed `model verified`? |       |

## Preparation

1. `npm ci`
2. `npm run setup:vision` — must print **`model verified`**. If it prints
   anything else, stop and report it.
3. `npm run dev`
4. Complete onboarding, choosing **Enable camera monitoring**, and allow the
   operating-system prompt.
5. Press **Start session**.
6. Confirm the dashboard shows _Camera on, face detected_.
7. Keep the **Detector diagnostics** panel in view. It distinguishes a threshold
   problem from a sampling problem from a signal problem, which is otherwise
   guesswork.

Record from the panel once it has settled (~30 s):

| Field                    | Value |
| ------------------------ | ----- |
| Samples per second       |       |
| Inference time (ms)      |       |
| Signal quality state     |       |
| Recent good-sample ratio |       |

And from Task Manager (Details tab, all `electron.exe` rows) after settling:

| Field                                 | Value |
| ------------------------------------- | ----- |
| Total CPU % across Electron processes |       |
| Total memory (MB)                     |       |
| Any visible UI stutter?               |       |
| Fan / heat noticeably up?             |       |

## Test 1 — Deliberate blink count (three trials)

For each trial: note the **Blinks this session** figure, blink normally and
deliberately **20 times** about one second apart, then note it again.

| Trial | Start count | End count | Detected (end − start) | Absolute error vs 20 | % error |
| ----- | ----------- | --------- | ---------------------- | -------------------- | ------- |
| 1     |             |           |                        |                      |         |
| 2     |             |           |                        |                      |         |
| 3     |             |           |                        |                      |         |

**Engineering acceptance target for this MVP gate:** each trial records
**18–22** events, with no repeated double-counting pattern. This is an
engineering gate, **not** a validated accuracy claim.

A trial outside that range calls for diagnosis using the panel — sample rate,
inference time, quality state — not an immediate threshold tweak.

## Test 2 — Sustained eye closure

Note the count, close both eyes for **10 seconds**, open, note it again.

| Start count | End count | Increase |
| ----------- | --------- | -------- |
|             |           |          |

**Expected: 0 or 1.** Repeated increments are a **merge blocker** — it would
mean the maximum-closure rule is not working.

## Test 3 — Face loss (two variants)

### Why the order below matters

The pipeline reports aggregates roughly **once per second**
(`REPORT_INTERVAL_MS` in `blinkPipeline.ts`). A reading taken the instant you
cover the camera can therefore still receive one pending aggregate that was
earned _before_ the loss. Recording the "before" figures immediately would
misread that legitimate flush as observation manufactured during face loss, and
fail the test for the wrong reason.

The baseline is therefore taken **after** the state has changed and a full
report interval has passed. Two seconds is used, which is twice the cadence.

### Sequence — follow exactly, for each variant

1. Begin the face-loss condition (cover the lens, or move fully out of frame).
2. Wait until the UI shows **Camera on, no face detected** or **Camera on,
   signal unclear**.
3. Wait **2 more seconds** for any pre-loss aggregate to flush.
4. **Now** record the blink count and the **Usable eye signal** figure.
5. Hold the condition for a further **15 seconds**.
6. Record both figures again.

| Variant            | State label seen (step 2) | Count at step 4 | Count at step 6 | Usable-signal at step 4 | Usable-signal at step 6 |
| ------------------ | ------------------------- | --------------- | --------------- | ----------------------- | ----------------------- |
| Camera covered     |                           |                 |                 |                         |                         |
| Fully out of frame |                           |                 |                 |                         |                         |

**Expected:** both figures identical between step 4 and step 6.

Any increase across that measured interval is a **merge blocker** — it would
mean the detector is manufacturing observation from absent data. An increase
between steps 1 and 4 is **not** a failure: that is the pending flush, and it is
precisely why the baseline is taken at step 4.

## Test 4 — Ordinary work (informal)

Work normally for **5 minutes** without deliberately controlling your blinking.

| Field                              | Value |
| ---------------------------------- | ----- |
| Count before                       |       |
| Count after                        |       |
| App-counted blinks                 |       |
| Your own rough count, if attempted |       |
| Quality-state changes seen         |       |
| Obvious double-counting?           |       |

This is a **labelled observational estimate**, not a false-positive rate. What
you are looking for is an implausible figure — several hundred in five minutes —
that would indicate double-counting.

## Test 5 — Test notification

Settings → **Send a test notification**.

| Field                                                    | Value |
| -------------------------------------------------------- | ----- |
| Did a visible Windows toast appear?                      |       |
| Application identity shown on the toast                  |       |
| Title text                                               |       |
| Body text                                                |       |
| Icon shown                                               |       |
| Behaviour with Windows notifications disabled (if tried) |       |

## Test 6 — Assist-mode notification while hidden

Settings → suggestion mode **Assist**. Start a session, close the window to the
tray, and wait for the shortened development threshold.

| Field                                                           | Value |
| --------------------------------------------------------------- | ----- |
| Did a visible toast appear while hidden?                        |       |
| Did clicking it restore and focus the app?                      |       |
| Did it open the correct, active intervention?                   |       |
| Did the app show delivery status separately from your response? |       |

Failure to display, restore, or route to the right intervention is a **merge
blocker**.

## Test 7 — Permission and opt-out

| Check                                                                                          | Result |
| ---------------------------------------------------------------------------------------------- | ------ |
| Fresh onboarding choosing **Continue without camera** → any OS camera prompt? (expected: none) |        |
| Camera opens only after an explicit action during an active session?                           |        |
| Turning monitoring off stops the camera indicator / tracks?                                    |        |
| App still fully usable with the camera off?                                                    |        |

## Interpreting the results

- **Test 1** gives sensitivity for deliberate blinks. Under-counting by one or
  two is workable; missing a third of them is not.
- **Test 2** failing is a blocker: the maximum-closure rule is broken.
- **Test 3** failing is a blocker: absence is being turned into observation.
- **Test 4** wildly high suggests threshold chatter despite hysteresis.
- A consistently low usable-signal ratio under normal conditions means the
  quality gate is too strict — a product defect, not user error.

## If results are poor

Thresholds live in exactly two places, deliberately:

- [`src/core/vision/blinkDetector.ts`](../src/core/vision/blinkDetector.ts) —
  `defaultBlinkThresholds`
- [`src/core/vision/signalQuality.ts`](../src/core/vision/signalQuality.ts) —
  `defaultSignalQualityThresholds`

Change them only with a stated reason connecting the observed evidence to the
change, and re-run the affected trials. **Do not tune until one person's numbers
look good and then describe the result as validated.**

### Sampling rate

The pipeline samples at 15 Hz (`SAMPLE_INTERVAL_MS` in `blinkPipeline.ts`). At
~67 ms between samples against a 60 ms minimum accepted closure, a very short
blink can fall between samples. If Test 1 under-counts consistently, repeat all
three trials at 15, 20, and 30 Hz on the same machine and record:

| Rate  | Trial 1 | Trial 2 | Trial 3 | Achieved samples/s | Inference ms | CPU % | UI responsive? |
| ----- | ------- | ------- | ------- | ------------------ | ------------ | ----- | -------------- |
| 15 Hz |         |         |         |                    |              |       |                |
| 20 Hz |         |         |         |                    |              |       |                |
| 30 Hz |         |         |         |                    |              |       |                |

Choose the **lowest** rate that behaves acceptably. Do not pick 30 Hz merely
because it is the highest.

## Results

_Empty until a real run has been performed. Do not fill this in from
expectations._

**Status: not yet run.**
