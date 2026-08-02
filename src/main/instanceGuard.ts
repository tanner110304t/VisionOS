/**
 * What a launch should do about an instance that is already running.
 *
 * ## The defect this exists for
 *
 * The check used to be written as:
 *
 * ```ts
 * if (!app.requestSingleInstanceLock()) {
 *   app.quit();
 * }
 * ```
 *
 * `app.quit()` is asynchronous. It asks for a quit and returns, so module
 * evaluation continues and `app.whenReady()` still resolves — meaning a second
 * instance goes on to register IPC handlers, build a window, start a tray icon,
 * and open the camera inside a process that is on its way out.
 *
 * The user-visible consequence is worse than the resource waste. This
 * application hides to the tray when its window is closed, so "restarting" it by
 * closing the window and running `npm run dev` again produces a second instance
 * that appears to start and then vanishes, while the *original* process — with
 * the original code, and whatever identity Windows resolved for it at its own
 * launch — keeps owning the tray. Every symptom of the old process is then
 * blamed on the new code, and no amount of restarting fixes anything, because
 * nothing is actually being restarted.
 *
 * Pure and dependency-free so the rule can be asserted without Electron.
 */

export type LaunchDecision =
  /** This process owns the lock and should start normally. */
  | 'start'
  /** Another instance owns it. Hand over and exit without booting anything. */
  | 'defer-to-existing-instance';

export function decideLaunch(hasSingleInstanceLock: boolean): LaunchDecision {
  return hasSingleInstanceLock ? 'start' : 'defer-to-existing-instance';
}

/**
 * Whether a launch may run the bootstrap sequence.
 *
 * Named separately from `decideLaunch` because this is the question the defect
 * got wrong: not "should we quit?" — that part was right — but "may we still do
 * everything else on the way out?", whose answer is no.
 */
export function mayBootstrap(decision: LaunchDecision): boolean {
  return decision === 'start';
}
