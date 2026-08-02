import { MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE } from '@core/vision/blinkClassification';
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
          <dt>Left / right raw score</dt>
          <dd>
            {formatScore(diagnostics.leftEyeScore)} / {formatScore(diagnostics.rightEyeScore)}
          </dd>

          <dt>Left / right open baseline</dt>
          <dd>
            {formatScore(diagnostics.leftBaseline)} / {formatScore(diagnostics.rightBaseline)}
          </dd>

          <dt>Left / right normalised</dt>
          <dd>
            {formatScore(diagnostics.leftNormalised)} / {formatScore(diagnostics.rightNormalised)}
          </dd>

          <dt>Baseline learning</dt>
          <dd>{describeFreeze(diagnostics.leftBaselineFrozen, diagnostics.rightBaselineFrozen)}</dd>

          <dt>Combined openness</dt>
          <dd>{formatScore(diagnostics.openness)}</dd>

          <dt>Peak openness this run</dt>
          <dd>{formatScore(diagnostics.peakOpenness)}</dd>

          <dt>Signal quality</dt>
          <dd>
            {diagnostics.quality}
            {diagnostics.qualityReason === null ? '' : ` (${diagnostics.qualityReason})`}
          </dd>

          <dt>Recent good-sample ratio</dt>
          <dd>{Math.round(diagnostics.recentGoodRatio * 100)}%</dd>

          <dt>Calibration</dt>
          <dd>
            {diagnostics.calibration.status}
            {diagnostics.calibration.progress === null
              ? ''
              : ` (${String(Math.round(diagnostics.calibration.progress * 100))}%)`}
          </dd>

          <dt>Blink completeness (experimental)</dt>
          <dd>{describeCompleteness(diagnostics.blinkQuality)}</dd>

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

          <dt>Baseline resets</dt>
          <dd>{diagnostics.baselineResets}</dd>

          <dt>Stalled samples</dt>
          <dd>
            {diagnostics.stalledSamples}
            {diagnostics.stalledSamples > 0 ? ' — the timer was late' : ''}
          </dd>

          <dt>Stale frames</dt>
          <dd>
            {diagnostics.staleFrames}
            {diagnostics.staleFrames > 0 ? ' — the camera produced nothing new' : ''}
          </dd>

          <dt>Camera recoveries</dt>
          <dd>
            {diagnostics.recoveryAttempts} / {diagnostics.maximumRecoveryAttempts}
          </dd>
        </dl>
      )}
    </Panel>
  );
}

function formatScore(value: number | null): string {
  return value === null ? '—' : value.toFixed(3);
}

/**
 * The completeness tally, with the share shown only once enough closures have
 * been classified for it to mean anything. Uncertain closures are reported
 * alongside rather than hidden: a run where most blinks could not be graded is
 * the thing a person debugging this most needs to see.
 */
function describeCompleteness(summary: PipelineDiagnostics['blinkQuality']): string {
  const counts =
    `${String(summary.completeCount)} complete, ` +
    `${String(summary.probableIncompleteCount)} probably incomplete, ` +
    `${String(summary.uncertainCount)} uncertain`;

  if (summary.completeShare === null) {
    return `${counts} — share withheld until ${String(MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE)} are classified`;
  }
  return `${String(Math.round(summary.completeShare * 100))}% complete (${counts})`;
}

/**
 * Whether either eye's baseline has stopped learning. Expected while the eyes
 * are deliberately held shut; sustained at any other time it means that eye is
 * being scored at closure level for a reason worth finding.
 */
function describeFreeze(left: boolean, right: boolean): string {
  if (left && right) return 'paused (both eyes at closure level)';
  if (left) return 'paused (left eye)';
  if (right) return 'paused (right eye)';
  return 'active';
}

function formatRejections(rejections: Record<string, number>): string {
  const entries = Object.entries(rejections);
  if (entries.length === 0) {
    return 'none';
  }
  return entries.map(([reason, count]) => `${reason}: ${String(count)}`).join(', ');
}
