import type { VisionWorkloadApi } from '@shared/contracts/ipc';

declare global {
  interface Window {
    /**
     * Injected by the preload bridge. Optional because the renderer must be able
     * to render an honest error state if the bridge failed to initialise.
     */
    visionWorkload?: VisionWorkloadApi;
  }
}

export {};
