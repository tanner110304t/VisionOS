import { contextBridge } from 'electron';
import { visionWorkloadApi } from './api';

/**
 * Exposes exactly one namespaced object to the renderer. Context isolation is
 * on, so this is the only channel between the two worlds.
 */
try {
  contextBridge.exposeInMainWorld('visionWorkload', visionWorkloadApi);
} catch (error) {
  // If the bridge cannot be established the renderer will show its own
  // "core unavailable" state; failing silently here would make that undiagnosable.
  console.error('[preload] Could not expose the application API', error);
}
