# Manual verification checklist

What the automated suites cannot prove, and therefore has to be checked by a
person in front of the running application.

There are no end-to-end tests yet (see [deferred-roadmap.md](deferred-roadmap.md)
item 2), so this list is the only coverage for "the built artefact starts and the
screens are reachable in sequence".

Run against a **built** artefact, not the dev server, wherever the item concerns
packaging, notifications, or the app protocol.

```bash
npm ci
npm run setup:vision
npm run setup:notifications   # Windows only, once
npm run build
npm start
```

> **Before testing schema changes on a machine that holds real records:** the
> first launch migrates the stored document in place, and an older build will
> refuse a newer document. To leave real data untouched, launch with an isolated
> profile:
>
> ```bash
> ./node_modules/electron/dist/electron.exe . --user-data-dir=<a scratch folder>
> ```

---

## 1. Startup and shell

- [ ] The window opens at 1040 × 760 and is not blank.
- [ ] The sidebar shows five destinations and the monitoring status block.
- [ ] The development banner appears in a dev build and **not** in a packaged one.
- [ ] Resizing to the enforced minimum (880 × 620) clips nothing and produces no
      horizontal page scrollbar.
- [ ] Ctrl + and Ctrl − reflow the layout rather than clipping it.
- [ ] A second launch focuses the existing window instead of starting a second
      instance. Confirm with `Get-Process electron` that no extra process appears.

## 2. Keyboard and assistive technology

- [ ] Tab reaches every control on every screen, in a sensible order.
- [ ] The focus ring is visible on **every** focusable element, including inside
      the guided break and on the sidebar.
- [ ] Nothing traps focus. During an active countdown, Tab still reaches the
      sidebar.
- [ ] With Windows "Show animations" off, the countdown ring and the live chip
      are still, and nothing becomes unreadable or unusable.
- [ ] With a screen reader running: each screen announces one `h1`; status chips
      announce their word, not just a colour; the countdown is announced.

## 3. Onboarding

- [ ] All four steps are reachable, Back works, and the boundary statement
      appears before anything is asked.
- [ ] The camera choice gives equal visual weight to accepting and declining.
- [ ] Declining completes setup and leaves the camera off.
- [ ] With the vision assets absent, the camera option is disabled and explains
      why.

## 4. Today

- [ ] With monitoring off, the primary action is **Open settings**.
- [ ] With no session, it is **Start a session**.
- [ ] Running, it is **Pause**; paused, it is **Resume**.
- [ ] With a suggestion waiting, it becomes **Take the break** and outranks all
      of the above.
- [ ] Figures the app does not have read as a reason, never as `0` — check the
      blink rate before a baseline exists.

## 5. Rescue

- [ ] **My eyes feel dry, tired, or blurry** starts a break in one press and
      lands on the Rescue screen with the guided exercise showing.
- [ ] It is disabled, with the reason stated, when no session is running.
- [ ] It works while quiet hours are active and after the hourly ceiling has
      been reached — a request is not an interruption.
- [ ] A rescue does **not** consume the hourly budget: trigger one, then confirm
      an automatic suggestion can still arrive.
- [ ] The guided break can be stopped part-way, and that is recorded as a
      dismissal without asking how it felt.
- [ ] After a completed break, both questions appear, either can be skipped, and
      skipping stores nothing rather than a default.
- [ ] With **Ask how a recovery went** turned off, no questions appear.

## 6. Insights

- [ ] With no records, every card says so in words and no chart is drawn.
- [ ] Below ten automatic suggestions, the yield says how many more are needed.
- [ ] With ten or more but none rated, it says the answers are what is missing —
      **not** 0%.
- [ ] Breaks you asked for are counted in their own card, never pooled with
      automatic ones.

## 7. Settings

- [ ] Every control disables while a write is in flight and re-enables after,
      including after a refusal.
- [ ] Quiet-hours time fields accept a partial edit without resetting.
- [ ] The delete confirmation survives a snapshot push — start a session, open
      the confirmation, and check it is still open a few seconds later.
- [ ] Deleting returns the app to onboarding, and Insights and Today are empty
      afterwards.

## 8. Camera

- [ ] The camera opens only with the setting on **and** a session active.
- [ ] Pause, End, quitting, and turning the setting off each release it — the
      hardware indicator light goes out.
- [ ] Locking the screen releases it; unlocking resumes without a new prompt.
- [ ] Unplugging a USB camera mid-session reports "stopped unexpectedly", not a
      silent zero.
- [ ] Denying permission at the OS level is reported distinctly from "no camera".

## 9. Notifications (Windows)

Re-run in full whenever notification code or main-process initialisation order
changes.

- [ ] Quit fully from the tray first. `Get-Process electron` returns nothing.
- [ ] **Send a test notification** produces a visible banner.
- [ ] It persists in the Notification Center (Win + N).
- [ ] Clicking it restores and focuses the window.
- [ ] Works with the window visible, minimised, and hidden to the tray.
- [ ] Event Viewer →
      `Microsoft-Windows-PushNotification-Platform/Operational`, event 3153,
      names **`com.visionworkload.desktop`** — not `electron.app.Electron`.

The last item is the one that matters. Windows accepts a toast filed under an
unresolvable identity, logs it as delivered, and displays nothing; `show` fires
and `failed` does not. The event log is the only place the truth appears.

## 10. Pilot export

- [ ] **Export my data** opens a folder picker.
- [ ] Cancelling reports "Cancelled. Nothing was written." and writes nothing.
- [ ] Choosing a folder writes five files into a timestamped subfolder.
- [ ] Open `check-ins.csv` in Excel — with a check-in whose note begins `=1+1`.
      No formula executes; the cell shows the text.
- [ ] No exported file contains any note text. Search for a phrase you typed.
- [ ] The participant code is identical across two exports, and different after
      deleting all data.
- [ ] Exporting to a read-only folder reports the failure and says nothing was
      sent anywhere.
- [ ] `manifest.json` parses and its `contains` block is all `false`.

## 11. Storage recovery

- [ ] Corrupt `state.json` in the user-data folder, then launch. The recovery
      screen appears and no other screen is reachable.
- [ ] The original file is left unmodified until deletion is confirmed.
- [ ] Deleting clears the block and routes into onboarding.
