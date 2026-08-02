/**
 * The renderer's security and lifecycle settings, separated from the code that
 * builds the window so they can be asserted without an Electron runtime.
 *
 * Each flag here is a decision rather than a preference. Two kinds live
 * together: the ones that keep the renderer unprivileged, and the one that
 * keeps it running. Both are load-bearing, and a silent change to either would
 * be invisible in review — a removed flag looks exactly like a flag that was
 * never there.
 */
export interface RendererPreferences {
  contextIsolation: boolean;
  nodeIntegration: boolean;
  sandbox: boolean;
  webSecurity: boolean;
  allowRunningInsecureContent: boolean;
  experimentalFeatures: boolean;
  webviewTag: boolean;
  spellcheck: boolean;
  backgroundThrottling: boolean;
}

export const rendererPreferences: RendererPreferences = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  // No <webview> is used anywhere; leaving it enabled would be an unnecessary
  // way to load foreign content.
  webviewTag: false,
  spellcheck: false,
  /**
   * Chromium throttles timers in a page it considers background — hidden,
   * minimised, or fully covered by another window — down to roughly one firing
   * per minute. That default is right for a web page and wrong for this
   * application: the blink sampling loop is a `setInterval` in the renderer, so
   * a user who minimised the window or worked in a browser was sampled about
   * once a minute, which is indistinguishable from not being monitored at all.
   *
   * This is the reason the product exists. Someone reading in another
   * application is exactly the person whose blink rate is worth observing, and a
   * session that only counts while its own window is in front measures their
   * attention to the tool rather than their work.
   *
   * Disabling throttling keeps the loop running while the window is hidden. It
   * does **not** keep the camera on when it should be off: lock, sleep, session
   * end, and an explicit disable all still release it, enforced independently in
   * the main process.
   */
  backgroundThrottling: false,
};
