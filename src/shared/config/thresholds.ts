import type { ThresholdConfig } from '@shared/contracts/ipc';
import { thresholdConfigSchema } from '@shared/validation/ipc.schemas';
import { parseWith } from '@shared/validation/parse';

/**
 * Production defaults follow widely published screen-break ergonomics guidance
 * (a short distance-viewing pause roughly every twenty minutes). They are
 * comfort heuristics, not clinical thresholds, and live in configuration so they
 * can be revised without touching the rule engine.
 */
export const productionThresholds: ThresholdConfig = {
  nearWorkModerateAfterSeconds: 20 * 60,
  nearWorkElevatedAfterSeconds: 40 * 60,
  meaningfulBreakSeconds: 2 * 60,
  idleThresholdSeconds: 60,
  interventionCooldownSeconds: 10 * 60,
  distanceViewingResetSeconds: 20,
  // Writing every second would be wasteful and pointless; writing only at the
  // end of a session would lose a whole day's counters to one crash. Thirty
  // seconds bounds what an unclean stop can cost.
  sessionCheckpointSeconds: 30,
};

/** Compressed so the full vertical slice can be exercised in under two minutes. */
export const developmentThresholds: ThresholdConfig = {
  nearWorkModerateAfterSeconds: 20,
  nearWorkElevatedAfterSeconds: 45,
  meaningfulBreakSeconds: 10,
  idleThresholdSeconds: 15,
  interventionCooldownSeconds: 30,
  distanceViewingResetSeconds: 20,
  sessionCheckpointSeconds: 5,
};

const environmentOverrideKeys: Record<keyof ThresholdConfig, string> = {
  nearWorkModerateAfterSeconds: 'VW_NEAR_WORK_MODERATE_SECONDS',
  nearWorkElevatedAfterSeconds: 'VW_NEAR_WORK_ELEVATED_SECONDS',
  meaningfulBreakSeconds: 'VW_MEANINGFUL_BREAK_SECONDS',
  idleThresholdSeconds: 'VW_IDLE_THRESHOLD_SECONDS',
  interventionCooldownSeconds: 'VW_INTERVENTION_COOLDOWN_SECONDS',
  distanceViewingResetSeconds: 'VW_DISTANCE_RESET_SECONDS',
  sessionCheckpointSeconds: 'VW_SESSION_CHECKPOINT_SECONDS',
};

export interface ResolveThresholdsOptions {
  isDevelopment: boolean;
  environment?: Record<string, string | undefined>;
}

/**
 * Picks the base profile for the current mode and applies any numeric
 * environment overrides. An override that is not a positive integer is ignored
 * rather than crashing the app, but the caller is told which keys were rejected.
 */
export function resolveThresholds(options: ResolveThresholdsOptions): {
  thresholds: ThresholdConfig;
  ignoredOverrides: string[];
} {
  const base = options.isDevelopment ? developmentThresholds : productionThresholds;
  const environment = options.environment ?? {};
  const candidate: Record<string, number> = { ...base };
  const ignoredOverrides: string[] = [];

  for (const [field, variableName] of Object.entries(environmentOverrideKeys)) {
    const raw = environment[variableName];
    if (raw === undefined || raw.trim() === '') {
      continue;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      ignoredOverrides.push(variableName);
      continue;
    }
    candidate[field] = parsed;
  }

  const validated = parseWith(thresholdConfigSchema, candidate);
  if (!validated.ok) {
    return { thresholds: base, ignoredOverrides: Object.values(environmentOverrideKeys) };
  }

  // A moderate threshold at or above the elevated threshold would make the
  // elevated state unreachable, so fall back rather than ship a dead rule.
  if (
    validated.value.nearWorkModerateAfterSeconds >= validated.value.nearWorkElevatedAfterSeconds
  ) {
    return {
      thresholds: base,
      ignoredOverrides: [
        ...ignoredOverrides,
        environmentOverrideKeys.nearWorkModerateAfterSeconds,
        environmentOverrideKeys.nearWorkElevatedAfterSeconds,
      ],
    };
  }

  return { thresholds: validated.value, ignoredOverrides };
}
