import { describe, expect, it } from 'vitest';
import { rendererPreferences } from '@main/windowPreferences';

/**
 * These assert configuration rather than behaviour, which is unusual and
 * deliberate. Each flag below is load-bearing and invisible: removing one
 * changes what the application does without changing a single line of logic,
 * and a review diff showing a deleted property looks much like a property that
 * was never there.
 *
 * What they cannot prove: that Electron honours any of it. That is a property of
 * Chromium on a real machine and is a physical test.
 */

describe('the renderer stays unprivileged', () => {
  it('isolates context and keeps Node out of the renderer', () => {
    expect(rendererPreferences.contextIsolation).toBe(true);
    expect(rendererPreferences.nodeIntegration).toBe(false);
    expect(rendererPreferences.sandbox).toBe(true);
  });

  it('keeps web security and rejects insecure content', () => {
    expect(rendererPreferences.webSecurity).toBe(true);
    expect(rendererPreferences.allowRunningInsecureContent).toBe(false);
    expect(rendererPreferences.experimentalFeatures).toBe(false);
  });

  it('leaves no route for loading foreign content', () => {
    expect(rendererPreferences.webviewTag).toBe(false);
  });
});

describe('monitoring keeps running when the window is not in front', () => {
  /**
   * The regression this exists for: with Chromium's default throttling, the
   * sampling loop dropped to roughly one firing a minute whenever the window was
   * minimised, hidden to the tray, or covered by another application. A session
   * appeared to be running and observed almost nothing — which is the state a
   * user is in whenever they are actually working.
   */
  it('does not let Chromium throttle the sampling loop in the background', () => {
    expect(rendererPreferences.backgroundThrottling).toBe(false);
  });
});
