# Deferred roadmap

What was consciously _not_ built in the UI overhaul and pilot-instrumentation
cycle, why, and what would have to be true before it should be.

This is a companion to [development-roadmap.md](development-roadmap.md), which
is an engineering phase plan. This document is about sequencing decisions, not
sequencing work: everything here is ranked by expected value against what it
costs to be wrong about it.

Three categories, and the difference between them matters:

- **Out of cycle by design** — sensible work, deliberately not in this cycle.
  It needs no new evidence, only a decision to spend the time.
- **Needs pilot evidence first** — doing it now would be building on an
  unvalidated assumption, and the pilot exists precisely to test that assumption.
- **Should not be pursued absent a strategy change** — the reason not to do it
  is not sequencing. It is that the product would become a different product.

---

## Out of cycle by design

### 1. Signed Windows installer, distribution, and updates

**Value: high. Blocking on: nothing but time and a signing identity.**

There is no packaging step. The application runs from a development checkout,
which means every user is a person who can run `npm ci`. That ceiling is far
below the number of people needed for any pilot worth analysing.

It also has a second effect that is easy to miss: an unpackaged Windows build
has no Start Menu shortcut, so Windows has no way to resolve the application's
identity and silently discards its notifications. `npm run setup:notifications`
writes that shortcut as a workaround. An installer removes the workaround and
the class of bug it papers over.

**Do it when:** the first person outside the repository is asked to use it.

**Includes:** `electron-builder`, code signing, auto-update, crash reporting,
and a beta feedback channel. Crash reporting is a **network** feature and needs
its own consent decision — see the privacy note under "consented analytics".

### 2. End-to-end tests

**Value: medium-high. Blocking on: the shell settling, which it now has.**

Playwright's `_electron` runner against the built output, covering launch →
onboarding → session → suggestion → recovery → export → quit. The unit and
integration suites cover the rules thoroughly; what is untested is that the
built artefact starts and that the screens are reachable in sequence.

This cycle relied on a manual smoke run for that, which does not scale and is
not repeatable by anyone else.

**Do it when:** before the installer ships, so the artefact under test is the
artefact users get.

### 3. Public naming, domain, and trademark screening

**Value: medium. Blocking on: a decision, then legal review.**

The repository is `VisionOS`; the package is `vision-workload-desktop`; the
Windows application identity is `com.visionworkload.desktop`; the user-facing
name is **Visual Recovery**. This cycle reconciled the _documentation_ to
reflect that the product already calls itself Visual Recovery, and renamed
nothing.

Two constraints on any rename:

- **Apple ships an operating system called `visionOS`.** Nothing may imply
  association, and no marketing should be built on the repository name.
- **The Windows AppUserModelID must not be changed casually.** It is the
  identity Windows files toasts under, it has to match the Start Menu shortcut,
  and changing it breaks notifications until every shortcut is rewritten. A
  rename is therefore a migration, not a find-and-replace.

**Do it when:** before any public listing or paid acquisition. Not before,
because a name chosen now would be chosen without knowing what the product is
for.

### 4. Localisation

**Value: low now, high later. Blocking on: a market decision.**

Every user-facing string is inline English. Extracting them is mechanical but
touches every screen, and doing it before the copy settles would mean
re-translating.

---

## Needs pilot evidence first

### 5. A formal fixed-versus-adaptive comparison

**Value: very high — it is the central question. Blocking on: enough
participants to say anything.**

The product's whole claim is that _adaptively timed_ prompts beat a fixed
timer. Nothing has tested it. The local export shipped in this cycle exists to
make that test possible: it records intervention origin, trigger, response,
perceived relief, and whether the timing was bad, per participant, with a
manifest carrying the settings that were in force.

What is **not** built, deliberately: a fixed-interval mode to compare against,
and any randomisation or crossover assignment. Building an arm of a trial before
knowing whether anyone will complete a single recovery is building the
instrument before the question.

**Do it when:** a handful of participants have produced exports with a helpful
recovery yield that can actually be computed — meaning at least ten automatic
suggestions each, most of them rated.

**Prerequisite:** an ethics review if this is ever to be published, and informed
consent regardless.

### 6. Outcome-driven personalisation

**Value: high if 5 succeeds, zero if it does not. Blocking on: labelled data.**

`interventionOutcome.ts` records the three outcome axes, and nothing reads them
back. That is on purpose. A rule that adapts to a signal nobody has shown to be
meaningful is a rule that adapts to noise, and it would be harder to remove
later than to add now.

**Do it when:** the pilot shows that relief and disruption answers vary
systematically with anything the product controls. If they do not vary, this is
not deferred — it is dead.

### 7. Context-aware interruption timing

**Value: medium-high. Blocking on: evidence that timing is the problem.**

Suppressing suggestions during meetings, presentations, full-screen video, or
sustained typing. Technically feasible on Windows, and it would need new
observation — which application has focus, whether a camera or microphone is in
use elsewhere — each of which widens the privacy surface.

The `wasDisruptive` axis shipped in this cycle is the measurement that says
whether this is worth the widening. If almost nobody reports bad timing, the
answer is no.

**Do it when:** bad-timing reports are common enough to be the leading
complaint.

### 8. Willingness to pay, pricing, subscriptions, licensing

**Value: unknown, and that is the point. Blocking on: any evidence of value.**

No payment, pricing, or licensing code exists anywhere in the repository, and
none was added. Asking someone to pay for a product whose central claim is
untested would produce a number that measures politeness.

**Do it when:** participants continue using it past the pilot without being
asked to.

### 9. Consented analytics

**Value: medium. Blocking on: local export proving insufficient.**

The application makes no network requests at all, and the Content Security
Policy is `default-src 'none'`. A remote analytics path would be the first
network capability in the product and would invalidate the privacy statement
that currently holds unconditionally.

Local export was chosen instead precisely so this decision could be postponed.

**Do it when:** manually collecting exports from participants has demonstrably
become the bottleneck — not before, and never without explicit, revocable,
granular consent and a rewritten privacy model.

---

## Should not be pursued absent a strategy change

### 10. Employer, benefits, insurer, OEM, or eye-care partnerships

A workplace buyer wants aggregate visibility into employees. This product's
value proposition is that it observes a person's camera and tells nobody. Those
are not reconcilable by adding a setting; the surveillance version is a
different product with a different threat model and a different privacy
document.

**Revisit only if:** individual value is proven first, and then only with a
design where the employer receives nothing about an individual.

### 11. Clinical claims, regulated indications, and medical-device positioning

Permanently a separate track, not a later phase.
[product-boundaries.md](product-boundaries.md) draws the line and it is not
moved by adding features. Anything in this direction is a regulatory programme
with clinical evidence, a quality system, and a different company posture.

### 12. Patent strategy

Nothing in the product is currently novel enough to justify the cost. The
adaptive policy is a set of published ergonomics conventions plus dismissal
backoff. Revisit only if a specific mechanism emerges that is both new and
load-bearing.

### 13. macOS support

The camera pipeline is portable; the notification identity handling, tray
behaviour, permission policy, and idle detection are not. Doubling the platform
surface before one platform has a validated user is how a small team stops
shipping.

---

## Ranking, in one table

| #     | Item                                   | Value     | Cost of being wrong                    | Trigger                               |
| ----- | -------------------------------------- | --------- | -------------------------------------- | ------------------------------------- |
| 1     | Installer and signing                  | High      | Low                                    | First outside user                    |
| 5     | Fixed-vs-adaptive comparison           | Very high | Low                                    | Ten rated suggestions per participant |
| 2     | End-to-end tests                       | Med-high  | Low                                    | Before the installer ships            |
| 6     | Outcome personalisation                | High      | **High** — adapts to noise             | Outcomes shown to vary                |
| 7     | Context-aware timing                   | Med-high  | Medium — widens privacy surface        | Bad timing is the top complaint       |
| 3     | Naming and trademark                   | Medium    | Medium — AUMID migration               | Before any public listing             |
| 9     | Consented analytics                    | Medium    | **High** — ends the no-network promise | Manual export becomes the bottleneck  |
| 8     | Pricing and payments                   | Unknown   | Medium                                 | Unprompted continued use              |
| 4     | Localisation                           | Low now   | Low                                    | A market decision                     |
| 10–13 | Partnerships, clinical, patents, macOS | —         | —                                      | Strategy change                       |
