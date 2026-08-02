import { describe, expect, it } from 'vitest';
import { decideLaunch, mayBootstrap } from '@main/instanceGuard';

/**
 * The rule a second launch has to obey.
 *
 * The defect was not that a second instance failed to quit — it quit. It was
 * that quitting is asynchronous, so everything after the check ran anyway: the
 * tray, the window, the IPC handlers, the camera. From the user's side that
 * looks like a restart that took effect, while the original process still owns
 * the tray and the original code still runs, which is how "I restarted and
 * nothing changed" happens.
 */

describe('deciding what a launch may do', () => {
  it('starts normally when it owns the single-instance lock', () => {
    expect(decideLaunch(true)).toBe('start');
  });

  it('defers when another instance owns the lock', () => {
    expect(decideLaunch(false)).toBe('defer-to-existing-instance');
  });

  it('permits bootstrap only for the instance that owns the lock', () => {
    expect(mayBootstrap(decideLaunch(true))).toBe(true);
  });

  it('refuses bootstrap for a deferring instance, which is the whole point', () => {
    // Quitting is not enough on its own: `app.quit()` returns, and whatever
    // follows it still runs. This is the assertion that stops a second process
    // building a window and opening a camera on its way out.
    expect(mayBootstrap(decideLaunch(false))).toBe(false);
  });
});
