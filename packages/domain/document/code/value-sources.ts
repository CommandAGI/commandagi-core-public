// WHICH NUMBERS OF A FILE MOVE ONE VALUE IT COMPUTES — the search an edit of a computed value makes in the file held open
// (`./declare.ts` ElementSession `values`; docs/code-sandbox.md § an edit of a value the file computes). An inspector's
// edit of a number the file computes (a part made by a helper called in a loop, an attribute written as an expression)
// is written into the literal that moves it, when one does: the value trace finds it here, and the editor checks the
// edit's whole effect with a step before it writes (`elementEditGraph`).
//
// The file's numbers are moved in groups, each run reading only the edited value, so a run that changes other elements'
// shape still answers. A group that moves the value (or whose run fails) is split in two, level by level, each level
// asked in one message, until each source is one number: its rate is the value's change over the number's. A file of
// about 1,000 numbers with one source takes about 50 runs.
//
// PURE: the runs are the caller's.

/** A number of the file that moves the value: its index among the file's numbers, and d(value)/d(number). */
export interface ValueSource {
  index: number;
  rate: number;
}

/** Runs of the file with other numbers (a value for each), the value read in each; null when the session is gone. */
export type AskValues = (runs: number[][]) => Promise<(number | null)[] | null>;

/** The search's bounds: runs in all, and the size of the first groups. */
export const VALUE_SEARCH = { maxRuns: 400, group: 32 } as const;

/** How far a number is moved to see what it moves: 5 %, or 0.05 for a zero. */
const delta = (v: number) => (v === 0 ? 0.05 : v * 0.05);

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * The numbers that move the value now `was` (`base`: the value of each of the file's numbers), with their rates. Null
 * when the session is gone, or the value is not where the edit says (`was` is not what the run reads). `runs`: how many
 * runs the search made.
 */
export async function valueSources(ask: AskValues, base: readonly number[], was: number, limits = VALUE_SEARCH): Promise<{ sources: ValueSource[]; runs: number } | null> {
  const first = await ask([base.slice()]);
  if (!first || first[0] === null || !same(first[0]!, was)) return null;
  const v0 = first[0]!;
  let runs = 1;
  const sources: ValueSource[] = [];
  const moved = (group: readonly number[]) => {
    const v = base.slice();
    for (const i of group) v[i] = base[i]! + delta(base[i]!);
    return v;
  };
  let level: number[][] = [];
  for (let i = 0; i < base.length; i += limits.group) level.push(Array.from({ length: Math.min(limits.group, base.length - i) }, (_, k) => i + k));
  while (level.length) {
    if (runs + level.length > limits.maxRuns) break;
    const read = await ask(level.map(moved));
    if (!read) return null;
    runs += level.length;
    const next: number[][] = [];
    level.forEach((group, g) => {
      const v = read[g];
      // A run that failed may hold a source beside the number that broke it: split, as for one that moved the value.
      if (v !== null && v !== undefined && same(v, v0)) return;
      if (group.length === 1) {
        if (v !== null && v !== undefined) sources.push({ index: group[0]!, rate: (v - v0) / delta(base[group[0]!]!) });
        return;
      }
      const half = Math.ceil(group.length / 2);
      next.push(group.slice(0, half), group.slice(half));
    });
    level = next;
  }
  return { sources, runs };
}

/** The value of source `s` that moves the value from `was` to `now` at its rate (12 significant digits, as written). */
export const sourceValue = (base: readonly number[], s: ValueSource, was: number, now: number): number => Number((base[s.index]! + (now - was) / s.rate).toPrecision(12));
