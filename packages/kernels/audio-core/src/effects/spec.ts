// How an effect reads its spec. A song's code is written by people and agents, so a field may be missing or not a
// number: each read gives a default and keeps the value inside the range the effect can run.
import type { Curve } from "../performance";

export function num(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  const v = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, v));
}

export const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

export function choice<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

export const curve = (value: unknown): Curve | undefined => (Array.isArray(value) && value.length > 0 ? (value as Curve) : undefined);

/** The one-pole coefficient that covers 63% of a step in `seconds`. */
export const onePole = (seconds: number, sampleRate: number) => (seconds <= 0 ? 0 : Math.exp(-1 / (seconds * sampleRate)));

export interface BeatClock {
  beatAt(seconds: number): number;
  secondsAt(beat: number): number;
}

/** The song's beats as a clock (`Performance.beats`): the beat at a second, and the second of a beat. Between two
 *  beats the time is linear; before the first and after the last, the nearest interval goes on. No beats: 120 a
 *  minute from 0. */
export function beatClock(beats: readonly number[] | undefined): BeatClock {
  const grid = beats && beats.length >= 2 ? beats : null;
  if (!grid) return { beatAt: (s) => s * 2, secondsAt: (b) => b / 2 };
  const last = grid.length - 1;
  return {
    beatAt(s) {
      if (s <= grid[0]!) return (s - grid[0]!) / (grid[1]! - grid[0]!);
      if (s >= grid[last]!) return last + (s - grid[last]!) / (grid[last]! - grid[last - 1]!);
      let lo = 0, hi = last;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (grid[mid]! <= s) lo = mid;
        else hi = mid;
      }
      return lo + (s - grid[lo]!) / (grid[lo + 1]! - grid[lo]!);
    },
    secondsAt(b) {
      if (b <= 0) return grid[0]! + b * (grid[1]! - grid[0]!);
      if (b >= last) return grid[last]! + (b - last) * (grid[last]! - grid[last - 1]!);
      const i = Math.floor(b);
      return grid[i]! + (b - i) * (grid[i + 1]! - grid[i]!);
    },
  };
}

/** The performance's frame of each sample an effect is given: the renderer's clock, or the effect's own count of
 *  the frames it was given when it runs alone. Call `advance` once at the end of each block. */
export function frameCounter() {
  let count = 0;
  return {
    at: (reader: ((i: number) => number) | undefined, i: number) => (reader ? reader(i) : count + i),
    advance(frames: number) {
      count += frames;
    },
  };
}
