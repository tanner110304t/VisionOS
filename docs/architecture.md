# Architecture

## Guiding constraint

The product must be able to gain optional camera-based sensing later **without a
rewrite**, and must be provably honest about what it observes. Both push toward
the same shape: domain rules that know nothing about Electron, sensors behind
interfaces, and a single owner of state.

## Process boundaries

```mermaid
flowchart TD
    subgraph MAIN["Main process — owns all state"]
        LIFECYCLE["Lifecycle, permission policy, tick timer<br/>main.ts"]
        SERVICE["MonitoringService<br/>session engine + rules"]
        TRAY["Tray<br/>status and controls"]
        IPC["IPC handlers<br/>sender check + schema validation"]
        ADAPTERS["Adapters<br/>idle time, notifications, JSON storage"]
    end

    subgraph PRELOAD["Preload — sandboxed, CommonJS"]
        BRIDGE["contextBridge<br/>one function per fixed channel"]
    end

    subgraph RENDERER["Renderer — React, no Node"]
        UI["Screens and components"]
        STORE["Reducer holding the latest snapshot"]
    end

    OS["Operating system<br/>idle time, notifications, displays"]
    DISK["Local JSON files"]

    LIFECYCLE --> SERVICE
    SERVICE --> ADAPTERS
    ADAPTERS --> OS
    ADAPTERS --> DISK
    SERVICE -- "AppSnapshot" --> TRAY
    SERVICE -- "AppSnapshot" --> IPC
    IPC <-. "invoke / push" .-> BRIDGE
    BRIDGE <-. "window.visionWorkload" .-> STORE
    STORE --> UI
    UI -- "user intent" --> BRIDGE
```

### Main

Owns **all** state. It runs the session engine, applies the rules, reads sensors,
persists records, and drives the tray.

State lives here rather than in the renderer for three reasons:

- A session must survive closing the window (which hides to the tray).
- A session must **stop on quit**, which only the main process can guarantee.
- The tray must show the same status the window shows, without duplicating logic.

### Preload

A deliberately tiny translation layer. It exposes one object with one function
per fixed channel and forwards nothing else. It imports only types from the
shared layer, so the sandboxed bundle contains nothing but `electron` at runtime.

### Renderer

A pure view. It holds no derived domain state: the main process pushes a whole
`AppSnapshot` on every change and the reducer replaces it wholesale. That is why
no state-management library is needed — there is nothing to synchronise.

The renderer's normal import boundary is `@shared`. It reaches into `@core` for
exactly two pure-data modules (the intervention catalog and the privacy
inventory), listed one by one in `tsconfig.web.json` so that surface stays
visible and reviewable.

## Core domain separation

`src/core` imports **nothing** from Electron, React, or the DOM. This is enforced
by the Node/web TypeScript project split and is what makes the entire session
flow — start, tick, escalate, suggest, respond, end — testable in milliseconds
with no Electron process.

| Folder               | Responsibility                                                     |
| -------------------- | ------------------------------------------------------------------ |
| `core/domain`        | Models, clock, identifiers, settings defaults, repository contract |
| `core/sessions`      | Pure session state machine + `MonitoringService` orchestration     |
| `core/scoring`       | The three load rules, one file each                                |
| `core/interventions` | Catalog of suggestion types and the policy that chooses one        |
| `core/sensors`       | Sensor interfaces and explicit not-implemented stand-ins           |
| `core/privacy`       | Data inventory and retention rules                                 |

The session state machine (`sessionState.ts`) is a set of pure functions over an
immutable `SessionRuntimeState`. `MonitoringService` composes them with the
injected clock, sensors, policy, and repository. Time is injected rather than
read from `Date`, so rule transitions are deterministic under test.

## Adapter architecture

Everything that touches the outside world is an interface in `core`, implemented
in `infrastructure`:

| Interface                | Implementation today                        | Status           |
| ------------------------ | ------------------------------------------- | ---------------- |
| `ActivityMonitor`        | `SystemIdleActivityMonitor` (OS idle time)  | **Real**         |
| `NotificationAdapter`    | `ElectronNotificationAdapter`               | **Real**         |
| `DisplaySettingsAdapter` | `ElectronDisplaySettingsAdapter`            | **Real**, unused |
| `LocalRepository`        | `JsonLocalRepository`, `InMemoryRepository` | **Real**         |
| `InterventionPolicy`     | `NearWorkInterventionPolicy`                | **Real**         |
| `PresenceSensor`         | `UnavailablePresenceSensor`                 | Not implemented  |
| `BlinkSensor`            | `UnavailableBlinkSensor`                    | Not implemented  |
| `ViewingDistanceSensor`  | `UnavailableViewingDistanceSensor`          | Not implemented  |
| `HeadPoseSensor`         | `UnavailableHeadPoseSensor`                 | Not implemented  |

The unavailable sensors return `null` and reject on `start()` rather than
returning fabricated readings. No calling code can quietly behave as if camera
sensing worked.

## Session durability and recovery

A running session is **checkpointed** to disk every
`sessionCheckpointSeconds` (30 in production, 5 in development), and immediately
on any meaningful transition — pause, resume, end, or a delivered suggestion.
Writing every second would be wasteful; writing only at the end would lose a
whole day's counters to one crash.

The persisted session carries the running counters plus `checkpointedAt`, which
is the promise that matters on recovery: **nothing after that moment was
observed, so nothing after it may ever be counted.**

At startup, any session still marked `active` or `paused` is reconciled:

- status becomes `interrupted`, a terminal, record-keeping state — not an
  observation about the user;
- `endedAt` is set to `checkpointedAt`, never to the current time;
- `closureReason` becomes `interrupted-no-clean-shutdown`.

Reconciliation is idempotent, and **monitoring is never resumed automatically**.
A recovered session is history; observation restarts only when the user asks.

The last-session summary is _derived_ from stored sessions rather than held in
memory, so it survives a restart without a second copy of the same facts that
could disagree with the session record.

## Data flow

A single loop, once per second while a session is active:

1. `main.ts` fires the tick timer.
2. `MonitoringService.tick()` measures real elapsed time from the clock (not the
   timer interval, so a delayed or coalesced timer does not distort durations).
3. It reads `ActivityMonitor.getSystemIdleSeconds()`.
4. `applyTick` accumulates active or idle seconds and credits a break if the idle
   stretch qualifies — once per stretch, not once per tick.
5. `evaluateLoads` recomputes the three categories independently.
6. `InterventionPolicy.decide` may return a suggestion; if so it is persisted and,
   in assist mode only, a system notification is sent.
7. A full `AppSnapshot` is built and pushed to the tray and the renderer.

User intent flows the other way: renderer → preload → IPC handler (sender check,
schema validation) → `MonitoringService` → repository → new snapshot pushed back.

The tick timer only runs while a session is genuinely active, so an idle
application does not wake the CPU every second.

## Concurrency: one writer

Every state-changing operation runs through a single FIFO queue
([`core/concurrency/serialQueue.ts`](../src/core/concurrency/serialQueue.ts)),
whichever entry point it came from — the one-second tick, an IPC command, or a
tray menu item.

Without it, a tick landing between a command's validation and its write produces
a lost update or a snapshot reflecting a half-finished change. The queue makes
that structurally impossible rather than unlikely.

- **Public methods enqueue; `*Internal` methods do not.** A command that needs
  another command's behaviour calls the internal form, so nothing can deadlock
  waiting on itself.
- **Ticks are coalesced, commands are not.** At most one tick may wait behind the
  running task. A slow write cannot build a backlog of ticks that later replay
  against stale timing. A user command is never dropped.
- **A failing task does not poison the queue.** The chain absorbs the outcome
  while the original promise is returned to the caller intact.
- **Snapshots are coherent.** `buildSnapshot` is synchronous and every commit is
  a single synchronous block, so no reader can observe a half-applied change.

## Commit discipline

Each mutating operation follows the same order:

1. Refuse the write if the store is in a blocked state.
2. Validate the input.
3. Stage the next document without publishing it.
4. `await` the write.
5. Commit to memory synchronously, then emit the snapshot.

A failed write therefore leaves memory, disk, and the UI on the previous
consistent state, and returns a typed error. The one deliberate exception is a
failed _checkpoint_ during a tick: the in-memory counters still advance, because
they are working state, but the checkpoint does not move and the failure is
surfaced as `storageWarning` in the snapshot rather than only logged. A crash
after that recovers to the last successful checkpoint, which is what a checkpoint
is for.

## Storage

**Decision: one versioned JSON document behind `LocalRepository`.**

SQLite via `better-sqlite3` is a native module. On Windows it needs `node-gyp`,
MSVC build tools, and a rebuild against Electron's ABI — real packaging friction
for a dataset of a few hundred records a year. JSON has none of that.

The repository is **document-oriented, not per-record**. Settings, sessions,
interventions, and check-ins live in a single `state.json`, read once and written
once. That is what makes a save genuinely atomic: `rename` over an existing file
is atomic on both Windows and POSIX, so one write either lands completely or not
at all. Separate files per record type would require pretending that several
independent writes are a transaction, which they are not — and per-record upserts
would reintroduce the read-modify-write race the queue exists to remove.

Other properties:

- Every read is Zod-validated; corrupt or hand-edited files surface as errors and
  the original file is left untouched.
- An unreadable store **blocks writes** rather than overwriting it with defaults.
  The UI explains this and offers Delete All Local Data as the way out.
- Deletion is driven by an explicit allowlist of owned file names, never a
  recursive wipe, so unrelated files sharing the folder are never removed.

Revisit if per-record data grows (for example, storing blink time series), since
the whole document is rewritten on each save.

## Versioning and migration

The document carries a `schemaVersion`, and
[`infrastructure/persistence/migrations.ts`](../src/infrastructure/persistence/migrations.ts)
applies sequential steps to bring any supported version up to current.

- **Version 1** is the original four-file layout, which had no version marker. It
  is assembled into a version 1 document on load and fed through the same chain.
- Originals are copied to `*.migration.bak` **before** anything is rewritten, so a
  wrong migration is always recoverable by hand.
- A document from a **newer** build is refused outright. Silently downgrading it
  would write back a version that discards fields this build cannot see.
- Migration is idempotent: a current document is passed through untouched.

Version 1 sessions had no running counters, so migrated sessions record
`longestContinuousNearWorkSeconds: 0`. That is the honest answer — it was never
measured — rather than a plausible number derived from the active duration.

## Session camera metadata

Four related but distinct facts, deliberately never inferred from one another:

| Fact                | Where it lives                                  | Meaning                              |
| ------------------- | ----------------------------------------------- | ------------------------------------ |
| Preference          | `settings.cameraFeaturesEnabled`                | What the user has asked for, now     |
| Live pipeline state | `snapshot.cameraState`                          | What the camera is doing this second |
| Historical use      | `session.cameraEnabled` / `session.mode`        | Whether _this session_ ever captured |
| Observation totals  | `session.blinkCount`, `validObservationSeconds` | What was actually measured           |

`session.cameraEnabled` is **historical and monotonic**. It becomes true the
first time the pipeline proves it captured — a reported `tracking`, `no-face`,
or `poor-signal` state, or an observation carrying real signal — and never
returns to false, because turning the camera off later does not change what
already happened. A failed start (`permission-denied`, `no-camera`,
`model-unavailable`, `initialisation-failed`) and the transient `starting` state
prove nothing, so none of them mark use.

The invariant that matters: **positive blink totals can never coexist with
`cameraEnabled: false`**. Marking happens in the same synchronous step that
accumulates the aggregate, so the two cannot disagree even if the camera-state
and observation messages arrive out of order.

Schema v4 exists to repair v3 records written before this rule existed. A v3
session with positive observations is corrected; one with no observations is
left alone, because zero observations prove nothing either way and guessing
would swap one false record for another.

## Camera pipeline

**Implemented** for blink detection, and off until the user opts in. The shape
below is what runs today; the distance-band and head-pose signals shown as
outputs remain future work.

```mermaid
flowchart LR
    CAM["Camera<br/>renderer, getUserMedia"] --> PROC["In-memory processing<br/>infrastructure/camera"]
    PROC --> SIG["Derived signals only<br/>blink rate, distance band, confidence"]
    SIG --> SENSORS["BlinkSensor / PresenceSensor<br/>interfaces in core"]
    SENSORS --> RULES["Scoring rules"]
    PROC -. "frames never leave" .-x DISK["Disk"]
    PROC -. "frames never cross" .-x MAIN["Main process"]
```

Capture belongs in the renderer, because that is where browser media APIs live.
Frames stay in that process, are processed in memory, and are discarded. Only
small numeric summaries reach `core` through the sensor interfaces — the same
interfaces the rules already consume, so the scoring layer does not change shape.

**The signal is corrected before it is judged.** MediaPipe's eye-blink
blendshape is invariant to head pose but not to gaze: looking at a screen below
the camera raises the resting score, because the lid follows the eye. Each eye
therefore has its own rolling open baseline (`core/vision/eyeOpennessBaseline`),
and the detector's thresholds apply to the distance above that baseline rather
than to the raw score. `core/vision/eyeSignalProcessor` owns that conversion end
to end — validity, baselines, cross-eye agreement, stability — because those
steps share state and must happen in that order. Interpreting the raw score as
an absolute measure of closure is what caused blinks to go uncounted whenever
the user looked anywhere but the webcam; see
[`docs/blink-monitoring-design.md`](blink-monitoring-design.md) §6.1.

**Capture stops when the machine does — and only then.** Screen lock and system
suspend release the camera without ending the session, enforced on both sides of
the boundary: the main process refuses the media permission, and the snapshot's
`captureAllowedByLifecycle` tells the renderer to let go of the stream it already
has.

Nothing else stops it. The pipeline is owned at the root of the renderer rather
than by a route, so navigating inside the application cannot unmount it, and
Chromium's background timer throttling is disabled for this window so a hidden,
minimised, or covered window keeps sampling. That last point is the whole
purpose: a user reading in a browser is the person whose blink rate is worth
observing, and a tool that only counts while its own window is in front measures
attention to the tool rather than the work. See
[`docs/blink-monitoring-design.md`](blink-monitoring-design.md) §10.1.

**Why the camera is optional.** The product must be useful without one: the
primary signal — how long someone has worked without a break — needs only OS idle
time. A camera adds blink and ergonomic categories, but the core value does not
depend on it. Making it optional also keeps the privacy story simple for the
majority of users and confines the highest-risk code to one replaceable folder.
Binding rules are in [`src/infrastructure/camera/README.md`](../src/infrastructure/camera/README.md).

## Future OS activity pipeline

Today `ActivityMonitor` wraps `powerMonitor.getSystemIdleTime()` — a duration,
nothing more. It is a coarse proxy: reading a long document without touching an
input device is counted as a break.

Planned refinements, all behind the same interface:

- Window focus and application-switch events (**category only** — never window
  titles, URLs, or file names).
- Input cadence rather than a binary idle flag, to tell reading from absence.
- `powerMonitor` suspend/resume and lock/unlock, so a closed laptop is not counted.
- Multi-display geometry via `DisplaySettingsAdapter` for legibility suggestions.

Each of these must pass the data-inventory test in
[`docs/privacy-model.md`](privacy-model.md) before it is implemented.

## Insights aggregation, and why it is cached

`core/insights/insightsSummary.ts` reduces the whole stored history to the
figures the Insights screen shows. It runs in the **main process**, not the
renderer, because the snapshot carries only the twenty most recent records of
each kind — a trend drawn from the tail of a truncated list is a trend about the
truncation, and it would change shape as records aged out.

Two properties are enforced there rather than in the view, because a view can be
rewritten without noticing them:

- **The two intervention origins are never pooled.** A recovery the user asked
  for says nothing about whether the timing rules work.
- **The helpful recovery yield is withheld, not zeroed,** when there are too few
  suggestions or when none of the completed ones was rated. A zero numerator over
  unrated rows reads as "nothing helped" when it means "nobody answered".

`MonitoringService` memoises the result against the identity of the three record
arrays plus the local day key. `buildSnapshot` runs once a second while a session
is active, and the scan is O(records) over a history that grows without bound
under `keep-until-deleted` retention — recomputing it every tick made the
application slowly worse the longer it was left running, which is a poor property
for a product whose proposition is being left running. `commit` is the only thing
that replaces those arrays, so reference equality is an exact invalidation test
rather than an approximation. The day key is carried because buckets are local
calendar days and they move at midnight without any record changing.

For the same reason the summary contains **no formatted labels**. An `Intl` call
per day per snapshot was the dominant cost, and a date formatted in the main
process would use the wrong locale anyway. The renderer formats `date`.

## Pilot export

`core/pilot/` builds the file contents; `main/pilotExportController.ts` opens the
native folder picker and writes them. The split is the point: the core module is
pure and cannot write anywhere, and the renderer never supplies or receives a
path — the only reachable location is one a person chose in a dialog.

This is also the one IPC channel that does not resolve to an `AppSnapshot`. Where
the files went, and whether the user cancelled, is not application state and does
not belong in one, so `Handler` returns `IpcResult<unknown>` and the export
channel returns `PilotExportOutcome`.

See [pilot-export.md](pilot-export.md).

## Renderer structure

The renderer holds no derived state: the main process owns the truth and pushes a
whole snapshot on every change, which is why a reducer and a context suffice and
no state-management library is needed.

- `app/` — shell, routing, and two pure modules: `format.ts` (presentation
  helpers) and `todayState.ts` (which situation Today is in, and therefore its
  one primary action). Both are unit-tested. Business rules stay in `core`; these
  decide presentation only, from facts the main process already settled.
- `components/` — the design-system primitives. No feature knowledge.
- `features/<area>/` — one directory per destination.
- `styles/` — tokens, base, components, layout. See
  [design-system.md](design-system.md).

## Testing strategy

- **Unit** — pure functions: state machine, rules, policy, retention, validation.
- **Integration** — `MonitoringService` against `InMemoryRepository` with a fixed
  clock and scripted activity, driving the whole vertical slice; and
  `JsonLocalRepository` against a real temporary directory.
- **Contract** — the snapshot the service produces is validated against the same
  Zod schema the IPC boundary uses, so the UI contract cannot drift silently.

Component tests that assert static text are deliberately absent. End-to-end
coverage is deferred; see [CONTRIBUTING.md](../CONTRIBUTING.md).
