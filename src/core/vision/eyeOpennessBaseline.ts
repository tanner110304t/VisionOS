/**
 * A per-eye estimate of what "open" currently looks like.
 *
 * ## Why this exists
 *
 * The pipeline reads MediaPipe's `eyeBlinkLeft` / `eyeBlinkRight` blendshape
 * scores and compared them against fixed absolute thresholds. That works while
 * the eyes are aimed at the webcam and fails as soon as they are not, because
 * the score is not a pure measure of eyelid closure — it rises when the upper
 * lid follows the eye downward, which is what happens whenever someone looks at
 * a laptop screen positioned below the camera. The resting score therefore
 * drifts upward with ordinary screen gaze.
 *
 * A drifting resting value is fatal to a fixed-threshold detector, and not
 * merely inaccurate: once the resting score sits above the reopening threshold,
 * the detector can enter its closed state and never leave it. See
 * `blinkDetector.ts` for the state machine and the regression tests that pin
 * this down.
 *
 * ## What it does instead
 *
 * Each eye keeps a short rolling history of its own scores and takes a low
 * quantile of that history as its current open baseline. Eyes are open for the
 * overwhelming majority of samples, so a low quantile is a robust estimate of
 * the open state that blinks cannot drag upward — even a ten-second closure
 * leaves most of the window open. Readings are then expressed as a fraction of
 * the distance from that baseline toward fully closed.
 *
 * The baseline adapts over seconds while a blink lasts a fraction of one, so
 * gaze position is absorbed and the blink survives. This is not a calibration
 * step: the user is never asked to hold a pose, and there is nothing to store.
 *
 * Pure and dependency-free, so every property below is testable without a
 * camera, a model, or a DOM.
 */

export interface EyeBaselineConfig {
  /** How many recent samples the baseline is drawn from. */
  historySamples: number;
  /** Samples required before any normalised value is produced at all. */
  warmUpSamples: number;
  /**
   * Which quantile of recent scores counts as "open". Low enough that blinks
   * and sustained closures cannot pull it up, high enough to sit above sensor
   * noise rather than tracking the single lowest reading ever seen.
   */
  baselineQuantile: number;
  /**
   * Smallest denominator used when scaling. Prevents a baseline close to 1 —
   * which would mean the eye is being scored as permanently shut — from
   * amplifying noise into apparent blinks.
   */
  minimumHeadroom: number;
  /** Normalised level at or above which a reading counts as a closure. */
  freezeAboveNormalised: number;
  /**
   * How long a reading may stay at that level before it stops being folded into
   * the baseline at all.
   *
   * A quantile survives a blink easily, but it is not immune to everything. Two
   * cases would poison it given enough time: eyes held shut for longer than the
   * window, and a single eye occluded or mis-scored high for a sustained period.
   * In both, the elevated value would eventually become the majority of recent
   * history and be mistaken for "open" — after which real closures read as
   * ordinary and stop being counted.
   *
   * Set just above `maximumClosureMs`, so an actual blink always contributes and
   * only something already too long to be a blink is excluded.
   */
  freezeAfterElevatedMs: number;
  /**
   * How long an elevated reading may withhold learning before the baseline
   * concludes the level *is* the new resting state and re-learns from scratch.
   *
   * Without this bound the freeze sustains itself, and permanently. The freeze
   * condition is evaluated by normalising against the very baseline the freeze
   * is preventing from moving, so the only readings that could clear it are
   * exactly the readings it discards. Someone whose baseline is learned facing
   * the camera and who then looks down at a screen sits above the freeze level
   * for as long as they keep working, and that eye is scored as closed for the
   * rest of the run — no blink can ever complete, because the eye is never seen
   * to reopen.
   *
   * Past a few seconds the two possible causes are a genuinely sustained
   * closure, during which there is no blink to miss anyway, and a changed
   * posture, where continuing to withhold learning is the failure itself.
   * Re-learning is the right answer to both, so a too-long elevation is treated
   * as the discontinuity it is — the same conclusion `maximumSignalGapMs`
   * reaches about a long blind interval, for the same reason.
   *
   * Four times `maximumClosureMs`, so every blink and every closure of
   * blink-like length is still fully protected by the freeze above.
   */
  maximumElevatedMs: number;
  /** Resolution of the quantile estimate. */
  buckets: number;
}

export const defaultEyeBaselineConfig: EyeBaselineConfig = {
  // At the pipeline's 15 Hz this is roughly twenty seconds of history: long
  // enough to be stable, short enough to follow a change of posture.
  historySamples: 300,
  // Roughly two seconds. Long enough to contain a resting value, short enough
  // that the wait at session start is not a dead period the user notices.
  warmUpSamples: 30,
  baselineQuantile: 0.2,
  minimumHeadroom: 0.25,
  freezeAboveNormalised: 0.5,
  freezeAfterElevatedMs: 600,
  maximumElevatedMs: 2_000,
  buckets: 64,
};

/**
 * A fixed-size histogram over `[0, 1]` plus a ring of the bucket each sample
 * landed in. Insertion and eviction are constant time and the quantile costs one
 * pass over the buckets, so this runs per frame without allocating.
 */
export class EyeBaseline {
  private readonly counts: Uint32Array;
  private readonly ring: Int32Array;
  private next = 0;
  private filled = 0;
  private elevatedSinceMs: number | null = null;
  private frozen = false;

  constructor(private readonly config: EyeBaselineConfig = defaultEyeBaselineConfig) {
    this.counts = new Uint32Array(config.buckets);
    this.ring = new Int32Array(config.historySamples);
  }

  /**
   * Folds one raw score into the history, evicting the oldest when full.
   *
   * A reading that has been at closure level for longer than any blink is
   * skipped rather than stored — see `freezeAfterElevatedMs`. Skipping keeps
   * the history describing the open eye; storing would let a long closure
   * redefine "open" as "shut".
   *
   * Skipping is bounded, though. Once the elevation has outlasted any closure
   * worth protecting against, the history is discarded and this sample begins a
   * new one — see `maximumElevatedMs`. An unbounded refusal to learn cannot
   * correct itself, because it is judged against the estimate it is freezing.
   */
  observe(raw: number, timestampMs: number): void {
    const normalised = this.normalise(raw);
    if (normalised === null || normalised < this.config.freezeAboveNormalised) {
      this.elevatedSinceMs = null;
      this.frozen = false;
    } else {
      this.elevatedSinceMs ??= timestampMs;
      const elevatedMs = timestampMs - this.elevatedSinceMs;
      if (elevatedMs > this.config.maximumElevatedMs) {
        // Too long to be a closure. Whatever pose the history described is
        // gone, so it goes too, and this sample is the first of the new one.
        // `reset` also clears the freeze, so the fall-through below stores it.
        this.reset();
      } else {
        this.frozen = elevatedMs > this.config.freezeAfterElevatedMs;
      }
    }

    if (this.frozen) {
      return;
    }

    const bucket = this.bucketFor(raw);

    if (this.filled === this.ring.length) {
      const evicted = this.ring[this.next] ?? 0;
      const previous = this.counts[evicted] ?? 0;
      this.counts[evicted] = previous > 0 ? previous - 1 : 0;
    } else {
      this.filled += 1;
    }

    this.ring[this.next] = bucket;
    this.counts[bucket] = (this.counts[bucket] ?? 0) + 1;
    this.next = (this.next + 1) % this.ring.length;
  }

  get sampleCount(): number {
    return this.filled;
  }

  /** False until there is enough history for the baseline to mean anything. */
  get ready(): boolean {
    return this.filled >= this.config.warmUpSamples;
  }

  /**
   * How far through warm-up this eye is, in `[0, 1]`. Surfaced so the interface
   * can show progress rather than an unexplained pause, which is what the first
   * two seconds of every run used to look like.
   */
  get warmUpProgress(): number {
    if (this.config.warmUpSamples <= 0) {
      return 1;
    }
    return Math.min(1, this.filled / this.config.warmUpSamples);
  }

  /**
   * True while readings are being withheld from the history because the eye has
   * been at closure level for too long. Surfaced so a stalled baseline is
   * visible in diagnostics rather than being an invisible internal state.
   */
  get isFrozen(): boolean {
    return this.frozen;
  }

  /** The current open baseline, or null while still warming up. */
  baseline(): number | null {
    if (!this.ready) {
      return null;
    }

    const target = Math.max(1, Math.ceil(this.filled * this.config.baselineQuantile));
    let cumulative = 0;
    for (let index = 0; index < this.counts.length; index += 1) {
      cumulative += this.counts[index] ?? 0;
      if (cumulative >= target) {
        // The lower edge of the bucket, so the estimate errs slightly open. A
        // baseline that is fractionally too low costs a little sensitivity; one
        // that is too high starts eating real closures.
        return index / this.config.buckets;
      }
    }
    return null;
  }

  /**
   * Expresses a raw score as closure evidence in `[0, 1]`, where 0 is this
   * eye's own current resting state and 1 is fully closed. Null while warming
   * up — deliberately not 0, because "no estimate yet" and "the eye is open"
   * are different facts and conflating them is how a detector invents data.
   */
  normalise(raw: number): number | null {
    const base = this.baseline();
    if (base === null) {
      return null;
    }

    const headroom = Math.max(1 - base, this.config.minimumHeadroom);
    const scaled = (raw - base) / headroom;
    if (scaled < 0) return 0;
    if (scaled > 1) return 1;
    return scaled;
  }

  /**
   * Discards all history. Used when the signal has been absent long enough that
   * the pose behind it can no longer be assumed to hold.
   */
  reset(): void {
    this.counts.fill(0);
    this.ring.fill(0);
    this.next = 0;
    this.filled = 0;
    this.elevatedSinceMs = null;
    this.frozen = false;
  }

  private bucketFor(raw: number): number {
    const index = Math.floor(raw * this.config.buckets);
    if (index < 0) return 0;
    if (index >= this.config.buckets) return this.config.buckets - 1;
    return index;
  }
}
