import { useEffect, useRef } from 'react';
import type { AppSnapshot } from '@shared/contracts/ipc';
import { BlinkPipeline } from '@renderer/features/camera/blinkPipeline';

/**
 * Runs the camera pipeline for exactly as long as it should be running.
 *
 * The pipeline is held in a ref rather than state so a re-render cannot create
 * a second one, and it is stopped on unmount so navigating away or reloading
 * releases the camera rather than leaving the indicator lit.
 */
export function useBlinkPipeline(snapshot: AppSnapshot | null): void {
  const pipelineRef = useRef<BlinkPipeline | null>(null);

  // Monitoring runs only while a session is active and the user has switched
  // camera features on. Anything else — paused, ended, camera off, assets
  // missing — means the camera must not be open.
  const shouldRun =
    snapshot !== null &&
    snapshot.cameraFeaturesAvailable &&
    snapshot.settings.cameraFeaturesEnabled &&
    snapshot.session?.status === 'active';

  useEffect(() => {
    const api = window.visionWorkload;
    if (api === undefined) {
      return;
    }

    pipelineRef.current ??= new BlinkPipeline({
      onObservation: (observation) => {
        void api.reportBlinkObservation(observation);
      },
      onStateChange: (state) => {
        void api.reportCameraState(state);
      },
    });

    const pipeline = pipelineRef.current;
    if (shouldRun && !pipeline.isRunning()) {
      void pipeline.start();
    } else if (!shouldRun && pipeline.isRunning()) {
      void pipeline.stop();
    }
  }, [shouldRun]);

  // Releasing the camera on unmount is not optional: a hot reload or a window
  // teardown would otherwise leave the device held open.
  useEffect(() => {
    return () => {
      void pipelineRef.current?.stop();
      pipelineRef.current = null;
    };
  }, []);
}
