/**
 * Time is injected rather than read from `Date` inside domain code so that rule
 * transitions and duration maths are deterministic under test.
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export function toIsoTimestamp(date: Date): string {
  return date.toISOString();
}

/** Creates a clock that advances only when the test moves it. */
export function createFixedClock(start: Date): Clock & { advanceSeconds(seconds: number): void } {
  let current = new Date(start.getTime());
  return {
    now: () => new Date(current.getTime()),
    advanceSeconds(seconds: number) {
      current = new Date(current.getTime() + seconds * 1000);
    },
  };
}
