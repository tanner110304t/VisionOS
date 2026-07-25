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

## Storage

**Decision: typed local JSON behind `LocalRepository`.**

SQLite via `better-sqlite3` is a native module. On Windows it needs `node-gyp`,
MSVC build tools, and a rebuild against Electron's ABI — real packaging friction
for a dataset of a few hundred records a year. JSON has none of that.

Mitigations for the usual JSON weaknesses:

- Writes are atomic (temp file + `rename`), so an interrupted write cannot leave
  a half-written file.
- Every read is Zod-validated; corrupt or hand-edited files surface as errors.
- The repository interface is narrow, so swapping in SQLite later touches one file.

Revisit if per-record data grows (for example, storing blink time series).

## Future camera pipeline

Nothing exists yet. The intended shape, when it does:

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

## Testing strategy

- **Unit** — pure functions: state machine, rules, policy, retention, validation.
- **Integration** — `MonitoringService` against `InMemoryRepository` with a fixed
  clock and scripted activity, driving the whole vertical slice; and
  `JsonLocalRepository` against a real temporary directory.
- **Contract** — the snapshot the service produces is validated against the same
  Zod schema the IPC boundary uses, so the UI contract cannot drift silently.

Component tests that assert static text are deliberately absent. End-to-end
coverage is deferred; see [CONTRIBUTING.md](../CONTRIBUTING.md).
