# Development roadmap

Seven phases. Each one has an exit condition, because the temptation in this
product space is to add sensing before the plumbing is trustworthy.

---

## Phase 1 — Desktop shell ✅ _complete_

The runnable skeleton with one honest vertical slice.

**Delivered:** Electron + React + TypeScript with secure defaults; the domain
layer isolated from Electron; session state machine; near-work rule; distance
-viewing suggestion; symptom check-ins; local JSON storage with validation;
delete-all-data; tray; onboarding; 97 tests; CI.

**Deliberately deferred:** packaging, end-to-end tests, all computer vision.

---

## Phase 2 — Reliable OS activity tracking ⬅ _next_

The current signal is raw idle time. It cannot tell reading from absence, and it
does not know about sleep, lock, or display changes. Everything downstream
inherits that error, so this comes before any new sensing.

**Work**

- Suspend/resume and lock/unlock handling via `powerMonitor`, so a closed laptop
  is never counted as work.
- Window focus and application **category** — never titles, URLs, or file names.
- Input cadence rather than a binary idle flag, to distinguish reading from away.
- Session recovery after a crash or forced restart.
- Multi-display awareness through `DisplaySettingsAdapter`.

**Exit condition:** across a full working day, recorded active time is within a
few minutes of a manually kept log, and sleep/lock periods never appear as work.

---

## Phase 3 — Intervention experiments

Only once the timing is trustworthy is it worth asking what to do with it.

**Work**

- Additional implemented intervention types (movement break, legibility).
- Smarter timing: avoid interrupting focused stretches; prefer natural pauses.
- Snooze, and per-type opt-out.
- Response analytics **stored locally only**: completion rate by type, by time of
  day, by preceding work length.
- An in-app way to compare policies against real response data.

**Exit condition:** a measurable difference in completion rate between at least
two policies, from the user's own local data.

---

## Phase 4 — Optional camera presence and blink prototype

The first camera work. Highest privacy risk in the product; the binding rules are
in [`src/infrastructure/camera/README.md`](../src/infrastructure/camera/README.md)
and [privacy-model.md](privacy-model.md).

**Work**

- Separate, explicit opt-in flow with a clear "camera is on" indicator.
- Face presence and screen-facing detection behind `PresenceSensor`.
- Blink detection and rolling blink rate behind `BlinkSensor`.
- A bundled model — no runtime download, no remote inference.
- Frames processed in memory and discarded; never written, never sent over IPC.
- Blink Load activates, replacing only `blinkRules.ts`.
- Battery and CPU budget: sensing must be pausable and must not dominate a core.

**Exit condition:** blink rate is stable enough to be worth showing, the camera
can be revoked instantly, and an independent read of the capture code confirms no
frame reaches disk or IPC.

---

## Phase 5 — Viewing-distance and head-pose research

**Research first, product second.** Distance from a single webcam is an estimate
whose error depends on face size, lens, and mounting. It must be presented as
coarse bands, never a number in centimetres.

**Work**

- `ViewingDistanceSensor` producing bands only, with explicit confidence.
- `HeadPoseSensor` for sustained head tilt.
- Ergonomic Load replaces its mock with real input.
- Per-user calibration, since geometry varies by person and setup.
- Honest degradation: low confidence must show `unavailable`, not a guess.

**Exit condition:** band classification agrees with tape-measured ground truth
often enough to be useful across several people and setups, or the feature is cut.

---

## Phase 6 — Product validation study

Nothing before this justifies any claim that the product helps.

**Work**

- Define the outcome measure — most likely self-reported comfort over weeks,
  not any physiological proxy.
- Recruit properly, with informed consent and an ethics review.
- Compare against a credible control (fixed-timer reminders), not against nothing.
- Pre-register the analysis. Publish the result even if it is null.
- Have a clinician review every user-facing string against
  [product-boundaries.md](product-boundaries.md).

**Exit condition:** an honest, written answer to "does this help, and how much?"
The permitted-language list is revised only if evidence supports it.

---

## Phase 7 — Personalisation from measured response

Only meaningful once there is a validated outcome to personalise toward.

**Work**

- Per-user threshold adaptation from that user's own completion and comfort data.
- Working-schedule awareness so suggestions land at plausible moments.
- All personalisation computed locally; no model leaves the machine.
- The rule stays inspectable: the user can always see why a suggestion fired.

**Exit condition:** personalised timing beats fixed thresholds on the Phase 6
outcome measure, per user, without becoming a black box.

---

## Cross-cutting, not a phase

Needed before any real release, slotted alongside the phases above:

- **Packaging and signing** — `electron-builder`, code signing, notarisation on
  macOS, auto-update. Deferred in Phase 1 because it needs signing identities.
- **End-to-end tests** — Playwright's `_electron` runner driving launch,
  onboarding, the vertical slice, and quit.
- **Accessibility** — keyboard navigation, screen-reader labels, contrast, and
  respecting reduced-motion. A tool for visual comfort must be usable by people
  with low vision.
- **Localisation** — all user-facing strings are currently inline English.

## Explicitly out of scope, permanently

User accounts, cloud sync, employer or administrator dashboards, productivity
scoring, advertising or profiling, medical-record integration, and any composite
health score. See [product-boundaries.md](product-boundaries.md).
