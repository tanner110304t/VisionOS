# Blink detection: validation protocol

The detector's _rules_ are covered by unit tests against synthetic sequences.
Those tests say nothing about whether it counts real blinks on a real face. This
document is the procedure for finding that out.

**Nothing in this repository currently constitutes evidence of real-world blink
accuracy.** Until this protocol has been run and its results recorded below, the
product must not claim one.

## Ground rules

- One person on one machine is **a limited engineering check, not product
  accuracy**. Record it as such. A defensible accuracy claim needs several people
  across several cameras and lighting conditions.
- Enter the ground truth _before_ looking at the detected count, or the count
  will anchor the counting.
- Never commit face imagery, video, or screen recordings of the camera view.
  Record numbers and conditions only.

## Preparation

1. `npm run setup:vision` — confirm it prints `model verified`.
2. `npm run dev`.
3. Complete onboarding, choosing **Enable camera monitoring**.
4. Press **Start session**.
5. Confirm the dashboard shows _Camera on, face detected_.
6. The **Detector diagnostics** panel is visible in development. Keep it in view:
   it shows openness, signal quality, sample rate, and rejected closures, which
   is what distinguishes a threshold problem from a sampling problem.

## Conditions to test

Run the sequence below under each condition you can manage. Skip any you cannot
produce and record it as untested rather than assumed.

| #   | Condition                                                   |
| --- | ----------------------------------------------------------- |
| 1   | Normal indoor light, centred, ~arm's length, no glasses     |
| 2   | Normal indoor light, centred, with glasses (if worn)        |
| 3   | Dimmer light (blinds drawn or a lamp off)                   |
| 4   | Head turned ~20–30° off-axis                                |
| 5   | Laptop camera below eye level, if that is your normal setup |

## The sequence, per condition

**A. Deliberate blinks.** Note the session blink count. Blink normally and
deliberately **20 times**, pausing about a second between them. Note the new
count. Record detected − starting as the detected figure against a ground truth
of 20.

**B. Sustained closure.** Note the count. Close both eyes for **10 seconds**.
Open them. Record the count again. **The expected increase is 0 or 1**, not a
stream — the detector rejects closures longer than 500 ms.

**C. Face loss.** Note the count and the "clear view of your face" figure. Cover
the camera or look away for **15 seconds**. Confirm the status changes to
_no face_, the blink rate stops updating, and the valid-observation figure stops
climbing. Uncover. Confirm the count did not increase while covered.

**D. False positives during ordinary work.** Note the count, then work normally
for **5 minutes** without deliberately blinking for the test. Note the count. You
cannot know your true blink count here — what you are looking for is an
implausible number (e.g. 300 in 5 minutes) that indicates double-counting.

**E. Signal quality.** During C, and during any moment the panel reports
_limited_, note the reason shown (`eyes-disagree`, `unstable-recent-signal`,
etc.). This confirms the quality gate is doing something rather than being
decorative.

## Record results here

Fill this in. Leave rows blank rather than estimating.

| Condition | A: truth | A: detected | B: increase over 10 s closure | C: count rose while covered? | D: 5-min count | Valid signal % | Samples/s | Notes |
| --------- | -------- | ----------- | ----------------------------- | ---------------------------- | -------------- | -------------- | --------- | ----- |
| 1         |          |             |                               |                              |                |                |           |       |
| 2         |          |             |                               |                              |                |                |           |       |
| 3         |          |             |                               |                              |                |                |           |       |
| 4         |          |             |                               |                              |                |                |           |       |
| 5         |          |             |                               |                              |                |                |           |       |

Also record, once:

- Machine, camera model, OS build.
- Achieved samples per second and inference milliseconds from the panel.
- CPU and memory for the Electron processes during an active session
  (Task Manager → Details, or `Get-Process electron`).
- Whether the interface felt responsive while a session ran.

## Interpreting it

- **A** gives sensitivity for deliberate blinks. Under-counting by a few is
  workable; missing a third of them is not.
- **B** failing (a rapid climb) means the maximum-closure rule is not working and
  is a blocking defect.
- **C** failing (count rising while covered) means the detector is inventing
  events from absent signal and is a blocking defect.
- **D** wildly high suggests threshold chatter despite hysteresis.
- Consistently low valid-signal percentage under normal conditions means the
  quality gate is too strict, not that the user is doing something wrong.

## What to do with poor results

Adjust `defaultBlinkThresholds` in
[`src/core/vision/blinkDetector.ts`](../src/core/vision/blinkDetector.ts) or
`defaultSignalQualityThresholds` in
[`src/core/vision/signalQuality.ts`](../src/core/vision/signalQuality.ts) — both
exist in one place for exactly this reason — and re-run. Record what changed and
why. **Do not tune the thresholds to make one person's numbers look good and then
describe the result as validated.**

## Sampling rate

The pipeline samples at 15 Hz (`SAMPLE_INTERVAL_MS` in `blinkPipeline.ts`). At
~67 ms between samples and a 60 ms minimum accepted closure, a very short blink
could fall between samples. If test A under-counts consistently, re-run it at
20 Hz and compare, and record both results before changing the default.
