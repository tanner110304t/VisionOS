import { useEffect, useRef, useState } from 'react';
import type { AppSnapshot } from '@shared/contracts/ipc';
import { BlinkPipeline, type PipelineDiagnostics } from '@renderer/features/camera/blinkPipeline';

/**
 * Runs the camera pipeline for exactly as long as it should be running.
 *
 * The pipeline is held in a ref rather than state so a re-render cannot create
 * a second one, and it is stopped on unmount so navigating away or reloading
 * releases the camera rather than leaving the indicator lit.
 *
 * This hook decides *whether* to capture; the pipeline decides *how*. Every
 * condition below is also enforced independently in the main process by the
 * media permission policy — the renderer is not trusted to be the only thing
 * standing between the user and an open camera.
 */
export function useBlinkPipeline(snapshot: AppSnapshot | null): PipelineDiagnostics | null {
  const pipelineRef = useRef<BlinkPipeline | null>(null);
  const [diagnostics, setDiagnostics] = useState<PipelineDiagnostics | null>(null);

  // Diagnostics are collected only in development. In production the callback
  // is never attached, so the values are not merely hidden — they are not
  // produced, and no per-sample data is held in renderer state at all.
  const collectDiagnostics = snapshot?.isDevelopment ?? false;

  // Monitoring runs only while a session is active and the user has switched
  // camera features on. Anything else — paused, ended, camera off, assets
  // missing — means the camera must not be open.
  const wanted =
    snapshot !== null &&
    snapshot.cameraFeaturesAvailable &&
    snapshot.settings.cameraFeaturesEnabled &&
    snapshot.session?.status === 'active';

  // A locked or sleeping machine has nobody in front of it. Tracked separately
  // from `wanted` so the two produce different stop reasons: suspension is
  // temporary and reverses itself, everything else is not.
  const lifecycleAllows = snapshot?.captureAllowedByLifecycle ?? true;
  const shouldRun = wanted && lifecycleAllows;
  const suspended = wanted && !lifecycleAllows;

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
      ...(collectDiagnostics ? { onDiagnostics: setDiagnostics } : {}),
    });

    const pipeline = pipelineRef.current;
    if (shouldRun && !pipeline.isRunning()) {
      void pipeline.start();
    } else if (!shouldRun && pipeline.isRunning()) {
      void pipeline.stop(suspended ? 'suspended' : 'disabled');
    }
    if (!shouldRun) {
      setDiagnostics(null);
    }
  }, [shouldRun, suspended, collectDiagnostics]);

  // Releasing the camera on unmount is not optional: a hot reload or a window
  // teardown would otherwise leave the device held open.
  useEffect(() => {
    return () => {
      void pipelineRef.current?.stop();
      pipelineRef.current = null;
    };
  }, []);

  return diagnostics;
}
