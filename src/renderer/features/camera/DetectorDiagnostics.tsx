import type { PipelineDiagnostics } from '@renderer/features/camera/blinkPipeline';
import { Panel } from '@renderer/components/Panel';

/**
 * A development-only view of what the detector is doing right now.
 *
 * Without this, a wrong blink count is guesswork: bad thresholds, a slow
 * sample rate, an unreadable signal, and a lifecycle bug all look identical
 * from the outside. It shows the values that distinguish them.
 *
 * Constraints, all of them deliberate:
 *
 * - It renders only when the main process reports a development build, so it
 *   cannot appear in a production build even if something tried to route to it.
 * - It shows the latest sample's values **and** a few cumulative figures for
 *   the current run: a rejection tally, the running blink count, the recent
 *   good-sample ratio, and the last accepted blink duration. Every one is a
 *   scalar or a fixed-key counter, so none can grow without bound, and all are
 *   discarded when the pipeline stops.
 * - No per-sample history is retained, and nothing here is persisted or sent
 *   over IPC. These numbers live in renderer memory only.
 * - There is no video preview and no image of any kind.
 */
export function DetectorDiagnostics({
  diagnostics,
  isDevelopment,
}: {
  diagnostics: PipelineDiagnostics | null;
  isDevelopment: boolean;
}): React.JSX.Element | null {
  if (!isDevelopment) {
    return null;
  }

  return (
    <Panel title="Detector diagnostics (development only)">
      <p className="panel-note">
        Live detector internals, shown only in development builds. Nothing here is saved, sent to
        the main process, or included in a production build.
      </p>

      {diagnostics === null ? (
        <p className="panel-note">
          No samples yet. Enable blink monitoring and start a session to see readings.
        </p>
      ) : (
        <dl className="definition-list">
          <dt>Left / right eye score</dt>
          <dd>
            {formatScore(diagnostics.leftEyeScore)} / {formatScore(diagnostics.rightEyeScore)}
          </dd>

          <dt>Combined openness</dt>
          <dd>{formatScore(diagnostics.openness)}</dd>

          <dt>Signal quality</dt>
          <dd>
            {diagnostics.quality}
            {diagnostics.qualityReason === null ? '' : ` (${diagnostics.qualityReason})`}
          </dd>

          <dt>Recent good-sample ratio</dt>
          <dd>{Math.round(diagnostics.recentGoodRatio * 100)}%</dd>

          <dt>Detector phase</dt>
          <dd>{diagnostics.detectorPhase}</dd>

          <dt>Thresholds (closed / open)</dt>
          <dd>
            {diagnostics.thresholds.closedAtOrAbove} / {diagnostics.thresholds.openAtOrBelow}
          </dd>

          <dt>Last accepted blink</dt>
          <dd>
            {diagnostics.lastBlinkDurationMs === null
              ? '—'
              : `${String(diagnostics.lastBlinkDurationMs)} ms`}
          </dd>

          <dt>Rejected closures</dt>
          <dd>{formatRejections(diagnostics.rejections)}</dd>

          <dt>Sample rate</dt>
          <dd>{diagnostics.samplesPerSecond} / s</dd>

          <dt>Inference time</dt>
          <dd>{diagnostics.inferenceMs} ms</dd>

          <dt>Blinks detected</dt>
          <dd>{diagnostics.blinkCount}</dd>
        </dl>
      )}
    </Panel>
  );
}

function formatScore(value: number | null): string {
  return value === null ? '—' : value.toFixed(3);
}

function formatRejections(rejections: Record<string, number>): string {
  const entries = Object.entries(rejections);
  if (entries.length === 0) {
    return 'none';
  }
  return entries.map(([reason, count]) => `${reason}: ${String(count)}`).join(', ');
}
