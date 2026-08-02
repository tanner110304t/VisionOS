# Product boundaries

The single most important constraint on this product is that it must not imply
clinical capability it does not have. This document draws the line.

## The boundary statement

> Visual Recovery is a general wellness tool. It is not a medical device. It does
> not diagnose, screen for, monitor, or treat any condition. It does not measure
> eye health, does not detect damage, and does not prevent or predict vision loss.
> It is not a substitute for an eye examination.

This appears in onboarding, in Settings, and in the README. It is not fine print.

## What the application measures

Directly observed, factual:

| Measured                   | How                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Time since last user input | `powerMonitor.getSystemIdleTime()` — an integer of seconds                                           |
| Session start and end      | The user pressed Start / End                                                                         |
| Active vs. idle seconds    | Accumulated per tick against the idle threshold                                                      |
| Break count                | Idle stretches at or beyond the break threshold                                                      |
| Suggestions and responses  | What was shown, when, and what the user answered                                                     |
| Self-reported symptoms     | The 0–10 values the user chose                                                                       |
| Blink events               | Completed eye closures seen by the local landmark model, when the camera is on and a face is visible |
| Valid observation time     | Seconds during which the detector had a usable eye signal — always ≤ time a face was in frame        |

That is the complete list.

**What a blink count is and is not.** It is a count of eye closures the model
observed, under whatever lighting and camera angle happened to exist. It is not
a measure of tear film, dryness, blink completeness, or eye health, and its
accuracy varies with conditions. The rate is withheld entirely until enough
valid observation exists, and time without a clear view is excluded rather than
counted as not blinking.

## What the application infers

Derived by a transparent rule from the measurements above:

| Inferred             | From                                       | Honestly described as            |
| -------------------- | ------------------------------------------ | -------------------------------- |
| "Working" vs "away"  | Idle time below/above a threshold          | A **proxy**, and a coarse one    |
| A "meaningful break" | An idle stretch past the break threshold   | A heuristic, not a verified rest |
| **Near-Work Load**   | Continuous working time vs. two thresholds | A timer, stated as such          |

Every status carries an `explanation` and a `contributingSignals` list naming the
inputs that produced it. A value is never shown without the reason for it.

**Near-Work Load is a timer.** It is not validated against any outcome. Its
thresholds derive from widely published screen-break ergonomics conventions
(a short distance-viewing pause roughly every twenty minutes), which are comfort
guidance, not clinical thresholds. They live in configuration precisely so they
can be revised when better evidence exists.

## What the application cannot measure

Stated plainly in the UI as **Not available**, with the reason:

| Cannot measure                 | Why                                               |
| ------------------------------ | ------------------------------------------------- |
| Whether the user is present    | Needs a presence sensor                           |
| Viewing distance               | Needs a distance sensor                           |
| Head position or posture       | Needs head-pose sensing                           |
| Whether the user is reading    | Idle time cannot distinguish reading from absence |
| Tear film, dryness, eye strain | Not observable by any planned sensor              |
| **Any clinical state**         | Out of scope, permanently                         |

Blink Load and Ergonomic Load report `unavailable` rather than a placeholder
number. When mock sensors are enabled for development, output is flagged
`isSimulated` and the UI labels it **Simulated data**.

## Why there is no composite score

A single "Visual Load Score" would:

- imply a measured, validated quantity that does not exist;
- hide which input drove it, making it unfalsifiable to the user;
- read as a health metric, which is exactly the claim the product must not make.

The three categories are therefore modelled and displayed separately, and the
codebase has no function that combines them. Adding one would be a product
decision requiring the boundary in this document to change first.

## The product name

The application calls itself **Visual Recovery** — in the window title, the app
shell, and every user-facing string. That is the name, and it is the one this
document's boundary statement uses.

The identifiers underneath it have not been changed and are not going to be
casually: the repository is `VisionOS`, the package is `vision-workload-desktop`,
and the Windows application identity is `com.visionworkload.desktop`. The last of
those is load-bearing — it is the AppUserModelID Windows files toasts under, it
must match the Start Menu shortcut, and changing it breaks notifications until
every shortcut is rewritten. Renaming it is a migration, not a find-and-replace.

An earlier version of this section said the application "calls itself Vision
Workload". That stopped being true and was not noticed, which is the ordinary
way a document becomes something nobody trusts.

One constraint applies regardless: **Apple ships an operating system called
`visionOS`.** Nothing in this product may imply association with, compatibility
with, or endorsement by Apple, and no marketing should be built on the
repository name before trademark clearance.

The defensible one-line description:

> A privacy-first visual wellness companion that helps people build more
> comfortable screen habits through local observation and timely breaks.

## Permitted language

Comfort and habit framing, in plain words:

- "You have been working for 45 minutes without a break."
- "Look at something far away for a few moments."
- "Near-Work Load is elevated."
- "This is not available in this version."
- "Simulated development value."
- "How do your eyes feel right now?" (self-report)
- "General wellness", "comfort", "screen-break habits", "visual ergonomics".

## Prohibited language

Never, in UI, docs, marketing, or commit messages:

- **Diagnostic** — "dry eye", "digital eye strain" as a _diagnosis_, "symptoms of",
  "risk of", "screening", "abnormal", "condition detected".
- **Measurement claims** — "measures eye health", "tracks your vision",
  "eye fatigue level", "ocular damage", "clinically significant".
- **Efficacy claims** — "prevents", "treats", "cures", "protects your eyes",
  "reduces your risk of", "doctor recommended", "clinically proven".
- **Severity framing** — "mild/moderate/severe" as clinical grades; "warning",
  "danger", "critical", "unhealthy".
- **Authority framing** — "your eye health report", "diagnosis", "prescription",
  medical iconography, anything resembling a clinical result.

The load states are `low`, `moderate`, and `elevated` for this reason: they
describe an _activity pattern_, not a _condition_.

## Self-reported data is not a measurement

Symptom check-ins are the user's own words about their own experience. They are
stored locally, shown back only as what was entered, never combined into a score,
never compared to a clinical reference, and never used to assert anything about
the user's eyes. The check-in screen says so.

## Review test for new features

Before adding anything that produces a user-facing value, it must pass all four:

1. **Can we name the inputs?** If not, it cannot ship — every status must explain itself.
2. **Would a clinician read this as a medical claim?** If plausibly yes, rewrite it.
3. **Does it degrade honestly?** With the sensor missing, does it say _unavailable_
   rather than guess?
4. **Is it in the data inventory?** If it stores something new, the inventory,
   retention, and delete-all paths must all be updated.
