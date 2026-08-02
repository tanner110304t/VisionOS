# Security

This document records the security decisions in this codebase and where they are
enforced. Changing any of them is a security decision, not a preference.

## Threat model, briefly

The application is local-first, has no server, no account, and no network calls.
The single egress path is a user-initiated export to a folder chosen in a native
dialog; the renderer never supplies or receives a file path. See
[docs/pilot-export.md](docs/pilot-export.md).
The realistic risks are therefore:

1. **Renderer compromise via a supply-chain dependency** escalating to arbitrary
   code execution on the user's machine through an over-broad preload API.
2. **Silent data collection** — the application observing more than it says.
3. **A future camera pipeline** leaking frames to disk, over IPC, or to a network.

Everything below exists to address those three.

## Electron configuration

Enforced in [`src/main/window.ts`](src/main/window.ts).

| Setting                       | Value   | Why                                                                      |
| ----------------------------- | ------- | ------------------------------------------------------------------------ |
| `contextIsolation`            | `true`  | Renderer JavaScript cannot reach preload internals or Electron           |
| `nodeIntegration`             | `false` | No `require`, `process`, or Node API in the renderer                     |
| `sandbox`                     | `true`  | Renderer runs in the OS sandbox; preload has no module resolution        |
| `webSecurity`                 | `true`  | Same-origin policy stays on                                              |
| `allowRunningInsecureContent` | `false` | No mixed content                                                         |
| `webviewTag`                  | `false` | Nothing uses `<webview>`; leaving it on is a way to load foreign content |
| `experimentalFeatures`        | `false` | No unstable web platform surface                                         |
| `spellcheck`                  | `false` | Avoids sending dictionary lookups anywhere                               |

Because `sandbox` is enabled, the preload is built as a **self-contained
CommonJS bundle** (`out/preload/preload.cjs`) with no external dependencies. This
is configured in [`electron.vite.config.ts`](electron.vite.config.ts).

## The preload API

[`src/preload/api.ts`](src/preload/api.ts) exposes exactly one object,
`window.visionWorkload`, containing one function per fixed IPC channel.

There is deliberately **no** generic `invoke(channel, payload)` escape hatch, and
**no** file-system, shell, `process`, `require`, or module access is forwarded.
The renderer cannot reach an IPC channel that is not on the list in
[`src/shared/contracts/ipc.ts`](src/shared/contracts/ipc.ts).

The preload imports only types from the shared layer, so nothing but `electron`
is present at runtime.

## IPC input validation

Enforced in [`src/main/ipc/registerIpcHandlers.ts`](src/main/ipc/registerIpcHandlers.ts)
and [`src/core/sessions/monitoringService.ts`](src/core/sessions/monitoringService.ts).

1. **Sender check.** Every handler verifies the message came from the application's
   own window and rejects anything else.
2. **Schema validation.** Every payload is parsed with a Zod schema before it
   touches state. Invalid input is refused with a readable message.
3. **No exceptions cross the boundary.** Handlers return a tagged
   `{ ok: true, value } | { ok: false, error }` result. An unexpected throw is
   logged and converted, so the main process cannot be crashed from the renderer.
4. **Capability gating in the schema.** `cameraFeaturesEnabled: true` is rejected
   at the boundary, because the capability does not exist. The contract will not
   let the UI advertise something the code cannot do.

## Permission policy

Enforced in [`src/main/main.ts`](src/main/main.ts) at the Electron session level:

- `setPermissionRequestHandler` — **denies every request**, and logs it.
- `setPermissionCheckHandler` — **denies every check**, and logs it.
- `setDevicePermissionHandler` — **denies all** USB/HID/serial device access.

No feature in this version needs a permission, so a request means something is
wrong. This is verified at runtime: launching the app logs denials for `media`,
`geolocation`, and `web-app-installation` probes made by Chromium at startup.

**The camera is gated here, not merely in the UI.** The decision is a pure
function in [`src/main/security/mediaPermissionPolicy.ts`](src/main/security/mediaPermissionPolicy.ts),
so every branch is unit-tested without a browser window. It starts denied and
grants only when **all** of the following hold:

- the request is for `media`, from the application's own `WebContents`, on the
  application's own origin;
- the requested media is **video only** — a request naming `audio`, or mixing
  audio with video, is refused outright rather than partially granted;
- the verified model assets are present;
- the user has explicitly turned camera monitoring on;
- a session is **actively running** — a stored preference is not consent to
  observe right now, and a paused session is not an active one;
- the lifecycle permits capture — not quitting, not locked, not asleep.

With any of those false, renderer code calling `getUserMedia` is refused by the
main process. Every other permission is still denied outright. Denial logs carry
a reason category and nothing else — no URL, no origin, no frame content.

**Lock and sleep release the camera.** `powerMonitor` lock/suspend events clear
the lifecycle flag, which both refuses new permission requests and tells the
renderer — through the snapshot — to stop the stream it already holds. The
session itself keeps running; only observation stops.

### Content Security Policy changes for local inference

Two directives were widened, both minimally:

- `script-src` gains **`'wasm-unsafe-eval'`**, which is the narrow grant that
  exists precisely so WebAssembly does not require `unsafe-eval`. It does not
  permit `eval` of JavaScript. `unsafe-eval` remains forbidden.
- `connect-src` moves from `'none'` to **`'self'`**, so the landmark runtime can
  fetch its own bundled WASM and model. No remote origin is permitted.

In production the renderer is served over a custom `app://` scheme registered as
standard and secure, reading only from the build output directory. This exists
because Chromium blocks `fetch()` on `file://`, and the alternative would have
been relaxing `webSecurity` — which was not done.

Path handling lives in
[`src/main/security/appProtocolPath.ts`](src/main/security/appProtocolPath.ts)
and is pure, so every hostile input is testable without a running handler:

- Only `GET` and `HEAD`, only the expected host.
- **Traversal is refused on the raw URL string, before parsing.** Node's WHATWG
  `URL` silently collapses `..` — including `%2e%2e`, which it treats as a dot —
  so by the time `pathname` is read, an escape attempt has already been rewritten
  into an innocent-looking path. That is contained, but it means the attempt
  would be quietly served as a _different file_. Reading the raw string refuses
  it instead.
- Decoded exactly once, so double-encoding (`%252e%252e`) cannot reveal a climb
  on a later pass.
- Backslashes are treated as separators (they are, on Windows); drive letters,
  UNC-style paths, and NUL bytes are refused.
- Containment is checked segment-wise via `path.relative`, not by string prefix —
  a sibling directory such as `renderer-evil` shares the prefix and would
  otherwise have passed.
- The resolved file is confirmed inside the asset root **after** symbolic links
  are followed, so a link planted inside the root cannot read outside it.

Refusals return a bare 404. The reason is logged; nothing about the path is
echoed back.

## Content Security Policy

Injected per build mode in [`electron.vite.config.ts`](electron.vite.config.ts)
and applied via a `<meta>` tag so it holds under `file://` as well as HTTP.

Production:

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:;
font-src 'self'; connect-src 'self';
object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

`connect-src 'self'` allows the renderer to fetch its **own** bundled assets —
the face-landmark model and the WASM runtime, served over the `app://` origin.
No remote origin is permitted by any directive, so this is not network access in
the ordinary sense: there is nowhere off-device for a request to go.
`style-src` allows inline styles because React writes `style` attributes; this is
the one relaxation, and it does not permit script execution.

Development relaxes exactly two things — inline module scripts and a localhost
websocket — because the Vite dev server needs them. `unsafe-eval` is never allowed.

## Navigation and window lockdown

In [`src/main/window.ts`](src/main/window.ts):

- `will-navigate` blocks and logs any navigation outside the application UI.
- `setWindowOpenHandler` denies every attempt to open a window or external page.
- `will-attach-webview` blocks webview attachment.

No remote content is ever loaded. The renderer is built and shipped locally.

## Network

There are **no network calls**. No analytics, no telemetry, no crash reporting,
no update check, no font or asset CDN. `connect-src 'self'` enforces this in the
renderer, and the main process contains no HTTP client.

There are two runtime dependencies: `zod`, a pure-JavaScript validation library,
and `@mediapipe/tasks-vision` (Apache-2.0), which runs the face-landmark model
entirely in WebAssembly on this device. Its runtime and model are copied into
the build; neither is fetched at run time, and it makes no network calls.

## Data handling

- Storage is a **single versioned JSON document** under the OS application-data
  directory, written atomically (temp file + rename) so an interrupted write
  leaves the previous document intact. One document means one write, so records
  of different kinds can never end up disagreeing with each other.
- Every read is schema-validated; a hand-edited or corrupt file is reported as an
  error rather than loaded into the domain.
- **An unreadable store blocks writes** instead of being overwritten with
  defaults. Overwriting would destroy whatever the user still had. The renderer
  routes to a dedicated recovery screen ahead of onboarding, exposes no other
  mutating control while the block is in force, and offers only a confirmed
  Delete All Local Data as the way out.
- **A document from a newer build is refused**, never downgraded, so an older
  install cannot silently discard fields it does not understand.
- Migrations copy the originals to `*.migration.bak` before rewriting anything.
- **Deletion uses an allowlist, not a recursive wipe.** Only files this
  application owns — the store, the legacy files, and temporary or backup files
  derived from their names — are removed. File names are rejected if they are not
  a bare basename or would resolve outside the resolved data directory, so
  nothing outside that folder can be reached.
- Deletion reports failure honestly: a real I/O error is never presented as a
  successful delete.
- **Logs go to the console only.** Nothing is written to a log file, because a log
  file is another place user data could accumulate outside the delete-all control.
- Log messages describe events and counts, never user content.
- Delete All Local Data removes every file and resets settings, including the
  record that onboarding was completed.

What is never collected is enumerated in code, in
[`src/core/privacy/dataInventory.ts`](src/core/privacy/dataInventory.ts), and
rendered directly in Settings so the promise cannot drift from the behaviour.

## Monitoring lifecycle guarantees

- No session starts on launch. Nothing is observed until the user presses Start.
- Pause genuinely stops accumulation — it is not a UI label.
- Turning off the master monitoring switch **ends a running session**.
- Closing the window **hides to the tray and keeps a session running**. This is
  stated in onboarding, in Settings, and once by a system notification the first
  time it happens, so the behaviour is never a surprise.
- `before-quit` clears the tick timer and awaits an orderly shutdown, so
  **monitoring never continues after Quit**.
- A session interrupted by an unclean stop is closed at its last checkpoint on
  the next launch and is **never resumed automatically**.

## Concurrency

Every state-changing operation runs through one FIFO queue, whatever triggered
it. This is a correctness boundary, not a performance one: without it, the
one-second tick can land between a command's validation and its write and produce
a lost update or a snapshot showing a half-applied change.

Redundant interval ticks are coalesced so a slow or failing write cannot build an
unbounded backlog; user commands are never coalesced or dropped. A failing
operation does not block the ones behind it.

## Requirements for any future camera work

These are binding. See [`src/infrastructure/camera/README.md`](src/infrastructure/camera/README.md).

1. Separate, explicit opt-in. Enabling monitoring must never imply the camera.
2. No frame retention — no frame, crop, thumbnail, or clip written to disk.
3. No frame may cross the IPC boundary. Only small derived numbers may leave.
4. No network, and no runtime model download. Models must be bundled.
5. Visible while active, and fully released on stop.
6. The vision library stays behind the sensor interfaces; no other module imports it.

## Reporting a vulnerability

This project is not yet published. Report issues to the repository owner directly.
Do not open a public issue for a security problem.
