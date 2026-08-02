# Development roadmap

This is the engineering phase plan. For what was consciously deferred in the
UI-overhaul and pilot cycle — ranked by business value, with the evidence each
item waits on — see [deferred-roadmap.md](deferred-roadmap.md).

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

## Phase 1.5 — Foundation data integrity ✅ _complete_

Hardening the shell before building anything on top of it. The audit found that
retention did not actually govern the file, sessions could not be recovered, and
mutations from the tick, IPC, and the tray could race each other.

**Delivered:** one FIFO serialization boundary for every mutating operation, with
tick coalescing; persist-before-commit on every operation, with an injected write
failure tested at each one; a single versioned JSON document written atomically,
with sequential migrations from the original four-file layout and a recoverable
backup; retention enforced at load, on preference change, and before every write,
covering sessions, interventions, and check-ins alike; allowlist-based deletion
that cannot touch files the application does not own; bounded session
checkpointing and deterministic reconciliation to an `interrupted` record;
restart-persistent session summaries; typed success/failure in the renderer with
visible, retryable errors; and truthful close-to-tray copy.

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
- Multi-display awareness through `DisplaySettingsAdapter`.

Session recovery moved into Phase 1.5 and is done.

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

### Design note: the intervention outcome model

Deferred deliberately. The current `Intervention` record mixes the suggestion,
the response, and a single optional rating, which is enough to show history but
not enough to learn anything from. Rather than add half of a better model now and
leave dangling fields, the redesign is recorded here and done in one piece:

- **Immutable exposure context** captured when the suggestion fires — the load
  states, continuous near-work time, time of day, and thresholds in force — so a
  later analysis knows what the user was actually reacting to.
- **Policy identity and version** on every record, so results from different
  rules are never pooled by accident.
- **A pre-rating** taken at delivery, since a post-rating alone cannot show change.
- **A delayed post-rating**, requested some minutes after the response rather
  than immediately, because the immediate answer mostly measures compliance.
- **Timing**: delivered, responded, and completed as separate instants.
- **Check-ins linked to interventions**, so a self-report can be attributed to a
  window rather than floating free.

None of this may be presented as evidence of physiological effect; it is response
data about a suggestion, and [product-boundaries.md](product-boundaries.md)
still applies.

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
- **Accessibility** — largely delivered in the UI overhaul: token-driven focus
  rings, reduced-motion support, colour-independent status, and a documented
  contrast scale. See [design-system.md](design-system.md). What remains is a
  screen-reader pass with a real user.
- **Localisation** — all user-facing strings are currently inline English.

## Explicitly out of scope, permanently

User accounts, cloud sync, employer or administrator dashboards, productivity
scoring, advertising or profiling, medical-record integration, and any composite
health score. See [product-boundaries.md](product-boundaries.md).
