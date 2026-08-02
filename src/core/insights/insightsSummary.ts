import type { Intervention, PersistedSession, SymptomCheckIn } from '@shared/types/domain';

/**
 * What the product can honestly say about a stretch of use.
 *
 * Every figure here is counted from records the application actually wrote.
 * Nothing is modelled, projected, or smoothed, and nothing is combined across
 * categories into a single number — see `docs/product-boundaries.md` for why
 * this codebase has no composite score and is not going to grow one.
 *
 * It is computed in the main process rather than in the renderer because the
 * snapshot only carries the twenty most recent records of each kind. A trend
 * drawn from the tail of a truncated list is a trend about the truncation.
 */

/** How many days a summary looks back over. */
export const INSIGHTS_WINDOW_DAYS = 14;

/**
 * The fewest automatic recoveries that may be offered before the helpful
 * recovery yield is reported at all.
 *
 * Below ten, a single answer moves the figure by ten percentage points or
 * more. Publishing that as a rate would present sampling noise as a finding
 * about whether the product works, which is exactly the question the number
 * exists to answer and exactly the question it would then be useless for.
 */
export const MINIMUM_PROMPTS_FOR_YIELD = 10;

export interface DailyInsight {
  /**
   * Local calendar date as `YYYY-MM-DD`.
   *
   * A date, not a label. Formatting it here would use the main process's
   * locale rather than the window's, and would put an `Intl` call on a path
   * that runs on every snapshot — which is once a second while a session is
   * active. The renderer formats it, once per render, in the user's locale.
   */
  date: string;
  workingMinutes: number;
  longestStretchMinutes: number;
  automaticDelivered: number;
  recoveriesCompleted: number;
  checkInCount: number;
}

export interface OutcomeTally {
  delivered: number;
  completed: number;
  dismissed: number;
  /** Completed *and* rated `better`. */
  helpful: number;
  /** Completed and rated at all — the denominator that says who answered. */
  rated: number;
  /** Said the timing was bad, among those asked. */
  badlyTimed: number;
  timingRated: number;
}

/**
 * Why the yield is being withheld.
 *
 * `insufficient-prompts` — too few automatic recoveries to compute a rate from.
 * `no-answers`           — enough were offered, but none of the completed ones
 *                          was rated, so a numerator of zero would read as
 *                          "nothing helped" when the truth is "nobody said".
 */
export type YieldUnavailableReason = 'insufficient-prompts' | 'no-answers';

export interface InsightsSummary {
  windowDays: number;
  /** Oldest first, one entry per day in the window, including empty days. */
  days: DailyInsight[];
  /** Recoveries the product decided to offer. */
  automatic: OutcomeTally;
  /** Recoveries the user asked for. Never pooled with the above. */
  rescue: OutcomeTally;
  /**
   * Completed automatic recoveries rated helpful ÷ automatic recoveries
   * offered. Null whenever it cannot be stated honestly.
   */
  helpfulRecoveryYield: number | null;
  yieldUnavailableReason: YieldUnavailableReason | null;
  totalWorkingMinutes: number;
  longestStretchMinutes: number;
  checkInCount: number;
  /** Mean self-reported discomfort, or null if nobody has recorded one. */
  averageOverallDiscomfort: number | null;
  /** True when at least one record of any kind falls inside the window. */
  hasAnyRecords: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The local calendar day a timestamp falls on.
 *
 * Local rather than UTC on purpose: a user who works until one in the morning
 * thinks of that as the same day, and bucketing it into tomorrow would put half
 * an evening's work on a day the user did not work.
 */
function localDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(year)}-${month}-${day}`;
}

/** Midnight local time at the start of the day `date` falls on. */
function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function parseOrNull(timestamp: string): Date | null {
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function emptyTally(): OutcomeTally {
  return {
    delivered: 0,
    completed: 0,
    dismissed: 0,
    helpful: 0,
    rated: 0,
    badlyTimed: 0,
    timingRated: 0,
  };
}

function tally(interventions: Intervention[]): OutcomeTally {
  const result = emptyTally();
  for (const item of interventions) {
    result.delivered += 1;
    if (item.response === 'completed') {
      result.completed += 1;
      if (item.perceivedRelief !== null) {
        result.rated += 1;
        if (item.perceivedRelief === 'better') {
          result.helpful += 1;
        }
      }
    }
    if (item.response === 'dismissed') {
      result.dismissed += 1;
    }
    if (item.wasDisruptive !== null) {
      result.timingRated += 1;
      if (item.wasDisruptive) {
        result.badlyTimed += 1;
      }
    }
  }
  return result;
}

export interface InsightsInput {
  sessions: PersistedSession[];
  interventions: Intervention[];
  checkIns: SymptomCheckIn[];
  now: Date;
  windowDays?: number;
}

/**
 * Builds the summary. Pure: the same records and the same `now` always produce
 * the same result, which is what makes it testable without a running app.
 *
 * Records with an unparseable timestamp are skipped rather than bucketed
 * somewhere arbitrary. A record that cannot be dated cannot contribute to a
 * figure about a day.
 */
export function summariseInsights(input: InsightsInput): InsightsSummary {
  const windowDays = input.windowDays ?? INSIGHTS_WINDOW_DAYS;
  const today = startOfLocalDay(input.now);
  const firstDay = new Date(today.getTime() - (windowDays - 1) * MS_PER_DAY);
  const cutoffMs = firstDay.getTime();

  const days = new Map<string, DailyInsight>();
  for (let offset = 0; offset < windowDays; offset += 1) {
    const date = new Date(firstDay.getTime() + offset * MS_PER_DAY);
    const key = localDayKey(date);
    days.set(key, {
      date: key,
      workingMinutes: 0,
      longestStretchMinutes: 0,
      automaticDelivered: 0,
      recoveriesCompleted: 0,
      checkInCount: 0,
    });
  }

  const inWindow = (timestamp: string): DailyInsight | null => {
    const parsed = parseOrNull(timestamp);
    if (parsed === null || parsed.getTime() < cutoffMs) {
      return null;
    }
    return days.get(localDayKey(parsed)) ?? null;
  };

  let hasAnyRecords = false;
  let totalWorkingMinutes = 0;
  let longestStretchMinutes = 0;

  for (const session of input.sessions) {
    // Aged by when it started, so a session's working time lands on the day the
    // user was working rather than the day they happened to press End.
    const day = inWindow(session.startedAt);
    if (day === null) {
      continue;
    }
    hasAnyRecords = true;
    const minutes = Math.round(session.activeDurationSeconds / 60);
    const stretch = Math.round(session.longestContinuousNearWorkSeconds / 60);
    day.workingMinutes += minutes;
    day.longestStretchMinutes = Math.max(day.longestStretchMinutes, stretch);
    totalWorkingMinutes += minutes;
    longestStretchMinutes = Math.max(longestStretchMinutes, stretch);
  }

  const windowInterventions: Intervention[] = [];
  for (const intervention of input.interventions) {
    const day = inWindow(intervention.deliveredAt);
    if (day === null) {
      continue;
    }
    hasAnyRecords = true;
    windowInterventions.push(intervention);
    if (intervention.origin === 'automatic') {
      day.automaticDelivered += 1;
    }
    if (intervention.response === 'completed') {
      day.recoveriesCompleted += 1;
    }
  }

  let discomfortTotal = 0;
  let checkInCount = 0;
  for (const checkIn of input.checkIns) {
    const day = inWindow(checkIn.recordedAt);
    if (day === null) {
      continue;
    }
    hasAnyRecords = true;
    day.checkInCount += 1;
    checkInCount += 1;
    discomfortTotal += checkIn.overallDiscomfort;
  }

  const automatic = tally(windowInterventions.filter((item) => item.origin === 'automatic'));
  const rescue = tally(windowInterventions.filter((item) => item.origin === 'user-requested'));

  const { helpfulRecoveryYield, yieldUnavailableReason } = computeYield(automatic);

  return {
    windowDays,
    days: [...days.values()],
    automatic,
    rescue,
    helpfulRecoveryYield,
    yieldUnavailableReason,
    totalWorkingMinutes,
    longestStretchMinutes,
    checkInCount,
    averageOverallDiscomfort:
      checkInCount === 0 ? null : Math.round((discomfortTotal / checkInCount) * 10) / 10,
    hasAnyRecords,
  };
}

function computeYield(automatic: OutcomeTally): {
  helpfulRecoveryYield: number | null;
  yieldUnavailableReason: YieldUnavailableReason | null;
} {
  if (automatic.delivered < MINIMUM_PROMPTS_FOR_YIELD) {
    return { helpfulRecoveryYield: null, yieldUnavailableReason: 'insufficient-prompts' };
  }
  if (automatic.rated === 0) {
    return { helpfulRecoveryYield: null, yieldUnavailableReason: 'no-answers' };
  }
  return {
    helpfulRecoveryYield: automatic.helpful / automatic.delivered,
    yieldUnavailableReason: null,
  };
}
