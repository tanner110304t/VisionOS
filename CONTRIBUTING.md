# Contributing

## Before anything else

Read [docs/product-boundaries.md](docs/product-boundaries.md). This product must
not imply clinical capability it does not have, and that constraint outranks
every other consideration in a review. A change that is technically excellent and
crosses that line does not get merged.

## Setup

```bash
npm install
npm run dev
```

Requires Node 20.19+ and npm 10+.

## The one command that matters

```bash
npm run verify     # typecheck → lint → test → build
```

CI runs exactly this. Run it before you push.

## Branch strategy

Trunk-based, with short-lived branches. The project is small and single-developer
today; a heavyweight model would cost more than it returns.

- **`main`** is always releasable. Never commit broken code to it.
- Branch per unit of work: `feat/…`, `fix/…`, `chore/…`, `docs/…`, `refactor/…`,
  `test/…` — for example `feat/window-focus-tracking`.
- Rebase on `main` before merging; keep history linear.
- Merge only when `npm run verify` passes.
- Tag releases `v0.1.0`, and cut a `release/0.1.x` branch only if a released
  version ever needs a patch while `main` has moved on.

Once a second contributor joins, protect `main` and require the CI check.

## Commit messages

Conventional Commits:

```
feat: add window focus tracking to the activity monitor
fix: stop crediting a break twice within one idle stretch
chore: configure linting testing and CI
docs: add architecture privacy and contribution guidance
test: cover intervention cooldown by intensity
refactor: extract the near-work rule from the session engine
```

Keep the subject imperative and under ~72 characters. Explain _why_ in the body
when the reason is not obvious from the diff.

**Never commit code that does not build, lint, and test cleanly.**

## Coding standards

These are enforced by ESLint and TypeScript where possible, and by review where not.

- **No `any`.** `@typescript-eslint/no-explicit-any` is an error. Use `unknown`
  and narrow it.
- **Strict TypeScript**, including `exactOptionalPropertyTypes` and
  `noUncheckedIndexedAccess`. If the compiler is fighting you, it usually found
  a real modelling problem.
- **Business rules never live in React components.** If a component decides
  something, move that decision into `src/core` and test it there.
- **Small modules, clear names.** One rule per file in `core/scoring`.
- **Validate everything crossing a boundary** — IPC payloads and anything read
  from disk — with a Zod schema.
- **Handle expected errors with `Result`**, not exceptions. Reserve `throw` for
  genuine programming errors.
- **Never swallow an exception.** An empty `catch` is a lint error. If a failure
  is genuinely safe to ignore, say why in a comment inside the block.
- **Comment intent, not mechanics.** Explain why a rule exists or why a
  conservative fallback was chosen — not what the next line does.
- **No placeholder functions that pretend to work.** Unimplemented capability
  returns `null` or rejects, and says it is unimplemented. See
  `core/sensors/mockSensors.ts` for the pattern.
- **No speculative abstractions.** Add the interface when the second
  implementation exists, not before. The sensor interfaces are the deliberate
  exception: they exist to keep a future vision library replaceable, and that is
  documented.

## Architecture rules

- `src/core` must not import Electron, React, or DOM types. This is what keeps
  the domain testable, and the Node/web project split enforces it.
- The renderer's import boundary is `@shared`. If you need something from
  `@core`, it must be pure data and must be added explicitly to
  `tsconfig.web.json` so the surface stays reviewable.
- New IPC channels go in `src/shared/contracts/ipc.ts`, get a handler with a
  sender check and schema validation, and get one narrow preload function. Never
  add a generic passthrough.
- New sensors go behind an interface in `core/sensors`, with the implementation
  in `infrastructure`.

## Adding a stored record type

All records live in one versioned document, so adding a type means touching
**all** of these, or data will survive "delete everything":

1. A Zod schema in `shared/validation/domain.schemas.ts`.
2. The document schema in `shared/validation/persistence.schemas.ts`, a bumped
   `CURRENT_SCHEMA_VERSION`, and a migration step in
   `infrastructure/persistence/migrations.ts`.
3. The retention rules in `core/privacy/retention.ts`, covering the new type.
4. The staged-state plumbing in `MonitoringService` (`stage`, `commit`).
5. The inventory in `core/privacy/dataInventory.ts`, which Settings renders.
6. Tests covering migration from the previous version, retention, and deletion.
7. A decision about the **pilot export** in `core/pilot/pilotExport.ts`: either a
   column, a bumped `EXPORT_SCHEMA_VERSION`, and an entry in the data dictionary
   — or a deliberate exclusion. Adding a stored field and saying nothing is how
   an export drifts from "what the pilot question needs" to "whatever we happen
   to have".

Deleting a record type is the same list in reverse, plus the in-memory state in
`MonitoringService`. "Delete all local data" must clear what the running process
learned as well as what is on disk; a field left in memory keeps steering the
product after the user was told it was gone.

Never add a per-record repository method. The repository is document-oriented on
purpose: per-record upserts reintroduce the read-modify-write race that the
serialization boundary exists to remove, and make a multi-record change
non-atomic.

## Concurrency and commit rules

- **Every mutating operation goes through the queue.** Public methods on
  `MonitoringService` call `this.queue.run(...)`; the `*Internal` method they
  delegate to must never enqueue again, or a command that reuses another
  command's behaviour will deadlock against itself.
- **Persist before you commit.** Validate, stage the next document, `await` the
  write, then commit to memory in one synchronous block. Never mutate a field and
  then try to save it.
- **Never emit a success snapshot for a write that failed.** Return a typed error
  and leave the previous state intact.
- Anything that could change while a write is in flight belongs in the staged
  document, not in a field you set beforehand.

## Testing

- Test **rules and flows**, not that a component renders a string. A test that
  only asserts static text will be asked for changes.
- A handful of tests do run against a DOM, under `tests/renderer/`. They exist
  because "this control is disabled and cannot be fired twice" and "this screen
  takes precedence over that one" are behaviours that only exist in the rendered
  output. They opt into jsdom per file with `// @vitest-environment jsdom`, so
  the domain suites stay in Node. Drive them through a fake of the preload
  bridge, and hold calls open with `holdMutations()` rather than sleeping.
- Unit tests for pure functions; integration tests for `MonitoringService`
  against `InMemoryRepository` with a fixed clock.
- Inject time via `Clock` and identifiers via `IdFactory`. Never call `Date.now()`
  or `randomUUID()` inside domain code.
- Cover the failure path too: refused transitions, invalid payloads, corrupt files.

**End-to-end tests are not set up yet.** The intended approach is Playwright's
`_electron` runner (`@playwright/test` + `electron.launch({ args: ['.'] })`)
against the built output, covering launch → onboarding → the vertical slice →
quit. It is deferred because the shell is still moving; see the roadmap.

## Security review

Any change to these needs an explicit look at [SECURITY.md](SECURITY.md):

- `webPreferences` in `src/main/window.ts`
- the preload surface in `src/preload/`
- the permission handlers in `src/main/main.ts`
- the Content Security Policy in `electron.vite.config.ts`
- anything under `src/infrastructure/camera/`
- `src/main/pilotExportController.ts` and `src/core/pilot/` — the only path by
  which records can leave the machine

Adding a network call, a log file, or a new stored field is a privacy change and
must update [docs/privacy-model.md](docs/privacy-model.md).

## Dependencies

State the problem a dependency solves before adding it. This project has exactly
one runtime dependency (`zod`) and no UI framework. That is intentional: every
package is code that ships to a user's machine and must be trusted.

Prefer writing thirty lines over adding a package for thirty lines.

## Troubleshooting

**`npm install` succeeded but `electron.exe` is missing.** The postinstall binary
download was skipped. Run `node node_modules/electron/install.js`.

**Electron starts but no window appears.** Check for `ELECTRON_RUN_AS_NODE` in
your environment — it makes the binary behave as plain Node. Unset it. (Terminals
embedded in Electron-based editors sometimes set it.)

**Installs or builds fail intermittently on Windows.** If the repository is inside
OneDrive or another sync folder, exclude it from syncing or move the project to a
plain local path such as `C:\dev\`.
