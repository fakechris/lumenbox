/**
 * How long things took, kept so that days can be added together and still answer "what is typical" and "how slow is the
 * slowest tenth" (docs/136).
 *
 * A percentile cannot be worked out from sums, nor from the percentiles of the parts. So a set of times is kept as counts:
 * how many fell in each of a fixed set of steps, every step an eighth of a doubling. Counts add up exactly, whichever way
 * the record is cut, and an answer read off them is the middle of its step: at most 4.5% from the time that was measured.
 * The page says so. Nothing is assumed about how the times are spread.
 */

/** Step number to how many times fell in it. Step `i` runs from 2^(i/8) ms up to the next. */
export type Timings = Record<string, number>;

const STEPS = 8;
/** With fewer than ten times there is no slowest tenth to speak of. */
export const ENOUGH_FOR_SLOW = 10;

export function addTime(into: Timings, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  const step = Math.floor(Math.log2(Math.max(1, ms)) * STEPS);
  into[step] = (into[step] ?? 0) + 1;
}

export function addTimings(into: Timings, from: Timings): void {
  for (const [step, n] of Object.entries(from)) into[step] = (into[step] ?? 0) + n;
}

export interface Spread {
  /** How many times the figures speak for. */
  n: number;
  /** Half took this long or less. Absent when nothing was timed. */
  typical?: number;
  /** One in ten took this long or longer. Absent below ten times. */
  slow?: number;
}

export function spreadOf(times: Timings): Spread {
  const steps = Object.entries(times).map(([step, n]) => [Number(step), n] as const).sort(([a], [b]) => a - b);
  const n = steps.reduce((all, [, count]) => all + count, 0);
  if (n === 0) return { n };
  const at = (rank: number) => {
    let seen = 0;
    for (const [step, count] of steps) {
      seen += count;
      if (seen >= rank) return Math.round(2 ** ((step + 0.5) / STEPS));
    }
    return 0;
  };
  return { n, typical: at(Math.ceil(n / 2)), ...(n >= ENOUGH_FOR_SLOW ? { slow: at(Math.floor(n * 0.9) + 1) } : {}) };
}
