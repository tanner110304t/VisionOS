# Visual Recovery

A local-first desktop application that helps people who spend long stretches at a
screen notice uninterrupted near-work and take short, ordinary breaks.

> **This is a general wellness tool. It is not a medical device.**
> It does not diagnose, screen for, or monitor any eye condition, does not measure
> eye health, does not detect damage, and does not prevent or predict vision loss.
> It is not a substitute for an eye examination. If your eyes hurt, your vision
> changes, or discomfort persists, speak to a qualified eye care professional.

## Current scope

This repository is an application **shell** with one complete vertical slice. It
is deliberately not the finished product.

**What works today**

- A monitoring session you start, pause, resume, and end — from the window or the tray.
- Real activity tracking using operating-system idle time (a duration only; see [Privacy](#privacy-principles)).
- Near-Work Load computed from a transparent, configurable rule.
- A distance-viewing suggestion that fires past a threshold and records your response.
- Symptom check-ins on a 0–10 self-report scale.
- A single versioned local JSON document, written atomically, with schema
  validation, migrations, and a Delete All Local Data control.
- Retention that genuinely governs the file, enforced at load, on preference
  change, and before every write — not only at shutdown.
- Sessions that are checkpointed while running and reconciled to an explicit
  `interrupted` record after an unclean stop, without ever resuming by themselves.
- One serialization boundary, so ticks, IPC commands, and tray actions cannot
  race each other or lose updates.
- Onboarding that states the product boundary before anything is observed.
- A tray menu showing current status, with Quit that genuinely stops monitoring.

- **Optional local blink monitoring.** With your explicit opt-in, the webcam is
  used on this device to count blinks and report a confidence-aware rate. Frames
  and face landmarks never leave the renderer and are never written anywhere.
- Native desktop notifications that arrive while the window is hidden, with
  click-to-open, and an outcome recorded per suggestion.

**What is deliberately absent**

- Ergonomic Load, which reports `unavailable` and explains why.
- Any measurement of physical viewing distance, gaze, pupils, or eye health.
- Incomplete-blink classification, which ordinary webcams cannot support reliably.
- Packaging into an installer (see [Building](#build)).
- End-to-end tests (approach documented in [CONTRIBUTING.md](CONTRIBUTING.md)).

There is **no composite score**. The three load categories are modelled and shown
separately, on purpose. See [docs/product-boundaries.md](docs/product-boundaries.md).

## Architecture overview

Three Electron processes with a strict separation between them:

| Process      | Responsibility                                                                  |
| ------------ | ------------------------------------------------------------------------------- |
| **main**     | Owns all state, runs the session engine and rules, reads sensors, persists data |
| **preload**  | Exposes one narrow, fixed API over a context bridge. Nothing else crosses       |
| **renderer** | React UI. Holds no domain state; renders snapshots pushed from main             |

The main process owns monitoring so that a session survives closing the window
and — critically — stops when the application quits. Business rules live in
`src/core` and import nothing from Electron or React, which is why the entire
session flow is unit-testable.

Sensors and storage sit behind interfaces (`ActivityMonitor`, `BlinkSensor`,
`LocalRepository`, `InterventionPolicy`, …), so a future camera pipeline can be
added — or removed — without touching the domain, IPC, or UI. Full detail in
[docs/architecture.md](docs/architecture.md).

## Prerequisites

- **Node.js 20.19+** (developed and verified on 22.22.2)
- **npm 10+**
- **Git**
- Windows 10/11 or macOS. Windows is the primary target; nothing in the codebase
  is Windows-specific.

## Installation

```bash
git clone <repository-url>
cd vision-workload-desktop
npm install
npm run setup:vision   # copies the MediaPipe runtime, downloads the 3.6 MB model
```

`npm run setup:vision` is required for blink monitoring. Without it the
application still runs — it reports that the detection files are missing and
works as a time-based break reminder.

`npm install` downloads the Electron binary (~100 MB) on first run.

> **If the project lives inside OneDrive, Dropbox, or a similar sync folder**,
> exclude it from syncing. Sync clients lock files inside `node_modules` and
> intermittently break installs and builds. Moving the repository to a plain
> local path such as `C:\dev\` avoids the problem entirely.

## Development commands

| Command              | What it does                                                     |
| -------------------- | ---------------------------------------------------------------- |
| `npm run dev`        | Starts the app with renderer hot reload and **short thresholds** |
| `npm start`          | Previews the production build                                    |
| `npm run typecheck`  | Type-checks the Node and web projects                            |
| `npm run lint`       | ESLint, including type-aware rules                               |
| `npm run format`     | Formats with Prettier                                            |
| `npm test`           | Runs the unit and integration suites                             |
| `npm run test:watch` | Runs tests in watch mode                                         |
| `npm run build`      | Type-checks, then builds all three processes into `out/`         |
| `npm run verify`     | Everything CI runs, in one command                               |
| `npm run icon`       | Regenerates the application icons                                |

### Exercising the vertical slice quickly

`npm run dev` uses compressed thresholds so the whole flow takes about a minute:
Near-Work Load reaches **moderate at 20 seconds** and **elevated at 45 seconds**,
a **10-second** gap counts as a break. Production defaults are 20 minutes,
40 minutes, and 2 minutes. Both live in
[`src/shared/config/thresholds.ts`](src/shared/config/thresholds.ts), not in the
rule engine.

Walk the slice: complete onboarding → **Start session** → keep typing for ~45 s →
a distance-viewing suggestion appears → **I did this** or **Not now** → record a
check-in → **End session** → the summary stays on the dashboard.

Override any threshold without editing code:

```bash
VW_NEAR_WORK_ELEVATED_SECONDS=10 npm run dev   # invalid values are ignored and logged
VW_MOCK_SENSORS=1 npm run dev                  # simulated Ergonomic Load, clearly labelled
```

## Test commands

```bash
npm test              # 305 tests across 21 files
npm run test:watch
```

Tests target business rules, not rendered text: session transitions, duration
accounting, near-work rule boundaries, intervention triggering and cooldowns,
response handling, settings and check-in validation, retention, delete-all-data,
and the IPC snapshot contract.

They also cover the things that are easy to get quietly wrong: queue ordering and
tick coalescing, ticks interleaving with user commands, an injected write failure
at _every_ mutating operation, on-disk retention, migration from the original
storage layout, and session reconciliation after an unclean stop. Interleavings
are driven by deferred promises, never by sleeping.

A small number run against a DOM (`tests/renderer/`) for behaviour that only
exists once rendered: that an unreadable store routes to recovery ahead of
onboarding, and that mutating controls really are disabled and cannot be
double-fired while an action is in flight.

## Build

```bash
npm run build     # → out/main, out/preload, out/renderer
npm start         # runs the built output
```

Producing a signed installer is **not** configured yet. That is a deliberate
deferral: `electron-builder` downloads large platform toolchains and needs
signing identities that do not exist for this project. See
[docs/development-roadmap.md](docs/development-roadmap.md).

## Project structure

```
├── docs/                     Architecture, privacy, boundaries, design system,
│                             pilot export, roadmaps
├── resources/                Generated application icons
├── scripts/                  Build-time utilities (icons, vision assets,
│                             Windows notification registration)
├── src/
│   ├── main/                 Electron main process — owns all state
│   │   ├── main.ts           Lifecycle, permission policy, tick timer
│   │   ├── window.ts         Window creation and navigation lockdown
│   │   ├── tray.ts           Tray status and controls
│   │   └── ipc/              One validated handler per channel
│   ├── preload/              Context-bridge API. No Node access
│   ├── renderer/             React UI
│   │   ├── app/              Shell, routing, state container, formatting,
│   │   │                     Today presentation logic
│   │   ├── components/       Design-system primitives (no feature knowledge)
│   │   ├── features/         today, rescue, insights, check-in, settings,
│   │   │                     onboarding, camera, interventions, recovery
│   │   ├── hooks/  styles/  types/
│   ├── core/                 Domain logic. No Electron, no React
│   │   ├── domain/           Models, clock, identifiers, repository contract
│   │   ├── sessions/         Session state machine and MonitoringService
│   │   ├── scoring/          The three load rules, kept apart from the UI
│   │   ├── interventions/    Catalog, adaptive policy, outcome model
│   │   ├── recovery/         Recovery state assessment
│   │   ├── vision/           Blink detection, calibration, classification
│   │   ├── insights/         Aggregation behind the Insights screen
│   │   ├── pilot/            Local pilot export (pure; writes nothing)
│   │   ├── sensors/          Sensor interfaces and explicit stand-ins
│   │   └── privacy/          Data inventory and retention rules
│   ├── infrastructure/       Adapters to the outside world
│   │   ├── activity/         OS idle-time monitor (always on)
│   │   ├── camera/           Reserved. README only — no implementation
│   │   ├── persistence/      JSON repository + in-memory repository
│   │   ├── platform/         Notifications, display info
│   │   └── logging/          Console logger
│   └── shared/               Contracts crossing process boundaries
│       ├── contracts/  types/  validation/  config/
└── tests/                    unit/, integration/, support/
```

## Privacy principles

1. **Local-first.** Everything stays on this computer. There is no account, no
   server, no analytics, and no network call of any kind. The one way records
   can leave is that you press **Export my data** and pick a folder; nothing is
   uploaded, and the app cannot read the result back.
2. **Nothing runs until you start it.** No session begins on launch.
3. **Minimal input.** With blink monitoring off, the app reads exactly one thing
   from the system while a session runs: seconds since your last keyboard or
   mouse input. With blink monitoring on, it additionally examines camera frames
   on this device, discarding each one. It never reads keystrokes, window
   titles, URLs, file names, or screen contents.
4. **The camera is optional and off by default.** It is opened only when you have
   turned blink monitoring on _and_ a session is running. Frames are examined on
   this device and discarded — never written, never sent. Permission is refused
   at the Electron session level whenever that setting is off.
5. **You can delete everything.** Settings has a control that removes all local
   data, including your participant code and what the running process had
   learned about your interruptions. Exporting first is offered, never required. Retention genuinely governs the file: under `session-only` no session,
   suggestion, or check-in record is written to disk (your app settings still
   are), and 30-day pruning happens at load, when you change the setting, and
   before every write — never only at shutdown.
6. **Closing the window hides the app to the tray**, so a running session
   continues. Pause or End stops observation; Quit exits.

Full detail: [docs/privacy-model.md](docs/privacy-model.md) and [SECURITY.md](SECURITY.md).

## Current limitations

- **The rules are heuristics, not science.** Near-Work Load is a timer against a
  configurable threshold. It is transparent by design and has not been validated
  against any outcome. Every status states the inputs that produced it.
- **Blink Load and Ergonomic Load are unavailable**, because the sensing they need
  does not exist. They report that plainly rather than showing a number.
- **Idle time is a proxy for attention.** Reading a long document without touching
  the keyboard is counted as a break. This is a known weakness of the signal.
- **Suspend, resume, and lock are not handled yet.** A closed laptop can still be
  counted as working time until the next release.
- **Up to one checkpoint interval of counters can be lost** to an unclean stop —
  30 seconds in production. The session itself is recovered and closed as
  `interrupted`; monitoring is never resumed automatically.
- **A whole-document write** means the store is rewritten on every save. That is
  fine at this data volume and would need revisiting if per-record data grows.
- No installer, no auto-update, no end-to-end tests.

## Next development milestone

**Make activity tracking trustworthy** — replace raw idle time with a signal that
distinguishes reading from being away (window focus, input cadence), and add
suspend/resume and lock-screen handling so durations stay honest across the day.
See [docs/development-roadmap.md](docs/development-roadmap.md).

## License

Unpublished and unlicensed. All rights reserved.
