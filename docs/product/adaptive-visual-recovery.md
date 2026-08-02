# Adaptive visual recovery

The repositioning of this product from a blink counter into a recovery
assistant, and an exact account of what is built, what is experimental, and what
is not there yet.

> **Visual Recovery** is a working label for user-facing copy. The repository,
> the package name, the IPC channels, the persisted schema, and the Windows
> application identity are all unchanged — renaming those is a distribution
> decision with migration consequences, not a copy change. `visionOS` remains an
> Apple operating system and neither name is cleared for commercial use. See
> [product-boundaries.md](../product-boundaries.md).

## 1. The loop

    observe → detect change → recommend recovery → verify response

Each arrow is a module, and each one is allowed to refuse:

| Step      | Module                                         | Refuses when                                      |
| --------- | ---------------------------------------------- | ------------------------------------------------- |
| observe   | `blinkPipeline` → `eyeSignalProcessor`         | no usable signal, or the frame is stale           |
| detect    | `calibrationState`, `blinkClassification`      | the baseline has not settled, or depth is unclear |
| recommend | `recoveryState` → `adaptiveInterventionPolicy` | nothing warrants it, or the user asked for quiet  |
| verify    | `interventionOutcome`                          | nothing was actually done                         |

The refusals are the design. Every one of them is a place where an earlier
version of this product would have produced a number instead.

**There is no personalise step.** Outcomes are recorded on three separate axes
and nothing reads them back: no selector adapts, no threshold moves, and the
product does not learn what works for an individual. The evidence predicates in
`interventionOutcome.ts` exist so that the standard of evidence is fixed before
anything consumes it, not because something does. Any copy describing this
product as learning or personalising would be false today.

## 2. Blink completeness, and why it replaced blink rate

Blinks per minute was the headline metric and it is the wrong target. A blink
that does not bring the lid margins together spreads little tear film however
often it is repeated, and the ocular-surface literature associates incomplete
blinking with symptoms more closely than frequency alone. Optimising a user
toward a blink count can therefore improve the number while changing nothing
that matters.

**What is measured.** `blinkDetector` now carries `peakOpenness` — the deepest
normalised closure reached during a blink, against that eye's own open baseline.
`blinkClassification` grades it.

**What it cannot see.** Lid-margin apposition, which is what "complete" means
clinically. A webcam blendshape score at typical resolution does not resolve it,
and no post-processing here creates it. The classifier is therefore built to be
uncertain by default:

| Verdict               | When                                                    |
| --------------------- | ------------------------------------------------------- |
| `complete`            | peak ≥ 0.85 of the measurable range, signal trustworthy |
| `probable-incomplete` | peak ≤ 0.65, signal trustworthy                         |
| `uncertain`           | between the bands, or any quality gate failed           |

The gap between 0.65 and 0.85 is deliberate dead space, reported as unknown
rather than rounded to whichever band is nearer. Five separate conditions block
classification outright — no baseline, a baseline being rebuilt, a single-frame
closure, the eyes disagreeing, an unsteady signal — and each is recorded as a
reason code rather than discarded.

The aggregate withholds a completeness share until 20 closures have been
classified, and returns **null** rather than zero. "None of your blinks were
complete" and "we have not classified enough yet" are opposite messages, and a
product that shows the first when it means the second is telling the user
something alarming and false.

**Status: experimental.** Safe to show as a trend in development diagnostics.
Not shippable as a per-blink verdict to a user, and not to be described in any
copy as a measurement of blink quality.

## 3. Calibration

`calibrationState` gives the estimator a visible status:

`not-started` → `learning` → `sufficient`, with `low-confidence` when a baseline
exists but the view keeps changing, and `recalibrating` when one is being
rebuilt after a discontinuity.

This existed as internal state before and was invisible, which meant the first
two seconds of every run showed a blink count of zero — indistinguishable from a
user who is not blinking, and indistinguishable again from a detector that has
broken. Three situations, one display.

`calibrationBlocksCameraSignals` gates every camera-derived input as a group.
`low-confidence` deliberately does **not** block: an imperfect view is not the
same as no view, and treating them alike would discard usable observation.

`EyeSignalProcessor.recalibrate()` is the manual escape hatch, so a baseline
learned in bad conditions can never be permanent.

## 4. Recovery state

`recoveryState` replaces both a fixed timer and the idea of a composite score.

| State                  | Meaning                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `normal`               | nothing worth acting on                                       |
| `load-building`        | drifting, not enough to interrupt for                         |
| `recovery-recommended` | enough has accumulated to offer an action                     |
| `persistent-pattern`   | recommended repeatedly without resolving; feeds guidance only |
| `signal-unavailable`   | no session **and** no usable camera signal                    |

`signal-unavailable` is not the state for "camera off". Time-based reasoning
continues perfectly well without a camera, and reporting otherwise would make
Privacy Mode look broken.

Six factors contribute, each naming its own input and the figure behind it:
continuous near work, declining complete-blink share, a long gap without a
blink, a blink rate below the user's own baseline, a recent symptom report, and
repeated unresolved recommendations. Camera-derived factors are suppressed as a
group while calibration is unsettled.

An internal weighted total does the banding and is **not** exported. One strong
factor reaches the recommend threshold; several weak ones do not. Blink rate can
never reach it alone — it is supporting evidence, deliberately weighted below
completeness. The persistence factor carries zero weight: it escalates a state
other factors have justified, and cannot manufacture one from history.

Every state carries a sentence naming at most two causes. A list of five reasons
is not an explanation, it is a defence.

## 5. Intervention outcomes

Three axes that are never merged:

| Axis                 | Values                                                     | Evidence              |
| -------------------- | ---------------------------------------------------------- | --------------------- |
| Lifecycle            | offered/viewed/accepted/dismissed/completed/expired/failed | what the user did     |
| Behavioural recovery | observed / not-observed / unknown                          | what the detector saw |
| Reported relief      | better / same / worse / unknown                            | what the user said    |

A single status running from `offered` to `reported-better` would answer "did
this help?" with a value drawn from "did the user click the button?". A
dismissal is not a failure — nothing was tried. A completion is not relief. Each
axis defaults to unknown, and unknown survives.

Behavioural recovery is only recordable against a completed intervention;
attributing an improvement to a dismissed prompt is the easiest way for this
product to fool itself. Reported relief is accepted after a dismissal, because
someone who dismissed a prompt and then felt worse has told us something real.

`isPositiveEvidence` counts only a user saying they feel better or measured
recovery after a completion. Compliance counts for nothing — a personalisation
loop that cannot tell compliance from benefit will learn to prefer whichever
intervention is easiest to click.

## 6. When the product may interrupt

`adaptiveInterventionPolicy` is a list of reasons **not** to speak, checked in
order: monitoring off, a prompt already on screen, the state does not warrant
it, quiet hours, focus mode, the hourly ceiling, the cooldown. The suggestion is
what survives them, and every suppression is recorded with a reason.

The user's explicit preferences outrank the signals throughout. Consecutive
dismissals stretch the cooldown by 1.5× each, capped at four — beyond that the
answer is not a longer wait, it is that the user does not want this
intervention. New in schema v5: `quietHoursEnabled` with a window that may cross
midnight, and `maximumInterventionsPerHour` (default 2), which is applied before
any signal is considered.

An empty quiet-hours window means no window, never a whole day. Silencing the
product for twenty-four hours because two numbers matched is a far worse failure
than not silencing it at all.

## 7. Symptom guidance — implemented, not wired

**Nothing calls this yet.** The product offers no escalation advice today. The
module is described here because it is finished and tested, not because it runs.

`symptomGuidance` is entirely deterministic and its user-facing sentences are
constants. No model, no scoring, no generation. It is the one place this product
touches a decision with real consequences, and fixed strings can be reviewed by
a clinician once and then trusted.

Two independent branches. The routine branch needs a genuine recurrence — three
elevated check-ins inside seven days, three check-ins with persistent blur, or
three recoveries reported worse. The prompt branch escalates on any single
reported red flag with no weighing at all. The prompt branch always wins, and
its reasons are not merged: someone being told to seek prompt attention does not
also need to hear that their blink habits have been drifting.

Free-text notes are never read. Inferring a clinical pattern from prose is
exactly the interpretation this module exists to avoid.

## 8. Privacy

Unchanged in substance, and worth restating because the camera's role has grown:

- Frames and landmarks never leave the renderer. What crosses IPC is a blink
  count delta, usable and elapsed durations, and a camera state.
- Completeness verdicts are held in renderer memory only, bounded at 400
  entries, verdicts only — no timings, no depths, nothing per-sample.
- **Privacy Mode** (camera off) keeps sessions, breaks, near-work timing,
  symptom check-ins, and time-based recovery. It is a usable product, not a
  degraded one: `recoveryState` recommends from the clock alone.
- **Precision Mode** (camera on) adds blink behaviour and the experimental
  completeness trend.

These are currently _derived_ from `settings.cameraFeaturesEnabled` rather than
being a separate stored mode, so there is one switch and no possibility of two
settings disagreeing. Naming them in the interface is deferred work — see §10.

## 9. Persistence

Schema **v5**. The change is settings-only: quiet hours and the hourly ceiling.
`preV5SettingsSchema` freezes the old shape so every document written before
today still parses and can be migrated — without that, adding a required field
presents to the user as total data loss.

Existing users get quiet hours **off** and the hourly ceiling applied. Before v5
there was no ceiling at all, so the migration makes the product quieter and
never noisier, which is the safe direction for a change nobody asked for.

## 10. What is not built

Stated plainly, because the surrounding design implies more than exists.

| Feature                               | Status                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| Adaptive delivery                     | **Built and live.** `main.ts` constructs `AdaptiveInterventionPolicy`          |
| Rescue flow                           | **Built.** Dashboard button → `requestRescue` → `origin: 'user-requested'`     |
| Guided distance viewing               | **Built.** ready → active → finished, cancellable throughout                   |
| Outcome axes                          | **Built.** Completion, perceived relief, and disruption recorded separately    |
| Readability correction                | **Not built.** No control exists and none is implied                           |
| Personalised selection                | **Not built.** Nothing reads outcomes back; the product does not learn         |
| Privacy/Precision mode UI             | **Not built.** Derived from `cameraFeaturesEnabled`; no separate named control |
| Experiment condition assignment       | **Not built.**                                                                 |
| Symptom guidance and red-flag capture | **Not wired.** `symptomGuidance.ts` is complete and tested; nothing calls it   |
| Dashboard restructure                 | **Partial.** Completeness and calibration remain development-only diagnostics  |

The symptom-guidance row is the one to watch. The module is finished, reviewed,
and covered by tests, and no code path reaches it — so the product currently
offers **no** escalation advice, and nothing in the interface claims it does.
Wiring it needs a fixed-choice question surface for the red flags, which is
deliberately out of this change's scope: a half-built escalation path is worse
than none, because a user who is asked about flashes and floaters reasonably
concludes something is watching for them.

## 11. Limitations

- **Completeness accuracy is unknown.** No human ground truth exists in this
  repository. The classifier is calibrated against synthetic depths.
- **Webcam variability is unmeasured** across lighting, glasses, skin tones,
  mounting height, and sensor quality.
- **Nothing here is evidence that the product helps.** Response data is data
  about a suggestion, not about a symptom.
- **After a posture change, detection is degraded for 4–16 seconds** while the
  baseline adapts. Bounded and self-correcting, but real.
- **Recovery-state thresholds are conventions**, not clinical cut-offs, and live
  in configuration so they can be revised.

## 12. Where AI would go, if it ever does

The replaceable seam is `adaptiveInterventionPolicy` — it takes an assessment
and returns a suggestion or a suppression reason. A learned selector could
replace it without touching detection, outcomes, or persistence.

It should not, until there is enough per-user outcome data for a contextual
bandit to beat the table, and the table is reviewable in a way a bandit is not.
Nothing generative may touch symptom guidance or escalation: those stay
deterministic and clinician-reviewable, permanently.
