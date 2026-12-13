// WHICH NUMBER OF A FILE SETS WHICH PROP OF AN ELEMENT A HELPER MADE — the probe a traced run makes inside its sandbox
// (`./declare.ts`; the browser's worker, the host's vm context and the cloud's QuickJS share it). No imports, so the
// sandbox's bundle stays without sucrase.
//
// A product's file writes hundreds of numbers (UpperBody-001's `Arm.3d.tsx`: about 700), and many of them set nothing a
// helper makes (a joint's limits, a mass). The probe runs the file again with numbers moved by 5 %:
//
//   1. once with nothing moved: it must make the same elements (a file that differs from itself is not traced);
//   2. a group of 8 numbers at a time, all moved: a group that moves nothing is done in one run;
//   3. each number of a group that moved something, alone: the props it moves, exactly, and by how much;
//   4. each number that is the only source of a prop it alone moves, moved down too: the prop follows it in
//      proportion when its rate is the same both ways.
//
// Runs of numbers that move no element in common (a group of 8 numbers' footprint bounds each member) are made together (`runApart`), in two groupings in which no two meet
// twice; a result that the two do not agree on is made alone. The Arm's trace: 1735 runs before, 1016 after.
//
// A number whose run fails or makes other elements (a count, an index, an angle a box may only turn by quarters)
// changes what is made ("shapes"): it is never written into. The probe stops at its bounds (runs and milliseconds); a
// run past them traces nothing, and the editor refuses as it does for an untraced file.
//
// The sources of a prop are the numbers that move it. Of those, a number that moves far more values than the others (a
// unit or a factor every part shares: the `2` that turns a diameter into a radius in every rod) is left as it is, so a
// part's radius is set by its diameter's literal. One source left: that number sets it, unless the value moves more than
// 4 times as fast as it (a sign times a size the file computes). More: they set it together. Each coordinate of a vector
// prop (a feature's `center`) is a value of its own, `center.0`, and so is a vector inside an object prop (a revolve's
// axis through two points: `axis.a.0`).
//
// Each number that moves only a few elements (at most 64) keeps its rate on every value of each (`rates`): the editor
// solves an edit two numbers make together (a box's two ends set its height and its centre) and a part's move over
// them, keeping the element's other values (`./number-solve.ts`).
//
// Runs of numbers whose elements are known to be apart are made together (`runApart`): a group of 8 numbers' footprint
// bounds each of its members, and a down run or a pair is bounded by the elements its number moved up. A joint run is
// halved when it fails or reaches another element, two groupings in which no two moves meet twice must agree, and a
// move made alone is exact. The Arm's trace takes 1016 runs, not 1735.
//
// PURE: the run is the caller's.

import type { NumberRecord } from "./helper-record.js";

/** What a run made: the elements helpers made, in the order of their markers. */
export type Snapshot = { type: unknown; props: Record<string, unknown> }[];

export interface ProbeLimits {
  maxRuns: number;
  maxMs: number;
  now: () => number;
  /** Each number's step, where it is not 5 % of it (a Rust integer moves by whole steps). */
  steps?: readonly (number | undefined)[];
  /** Called where what follows depends on the runs before. */
  stage?: () => void;
}

/** The probe's bounds (docs/formats.md § a feature a shared helper makes states what the products' files take). */
export const PROBE_LIMITS = { maxRuns: 2000, maxMs: 30000 } as const;

/**
 * The probe's clock. Where the process counts its own CPU time (Node) the bound is that: a computer busy with other
 * jobs must not cut a trace short and change which refusal a person reads. A page has only the wall clock.
 */
export const probeClock = (): number => {
  const cpu = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }).process?.cpuUsage;
  if (cpu) {
    const u = cpu();
    return (u.user + u.system) / 1000;
  }
  return typeof performance !== "undefined" ? performance.now() : Date.now();
};

/** Numbers moved together in the first pass. */
const GROUP = 8;
/** A source that moves more than this many times the values of the most specific source is a shared factor. */
const BROAD = 4;
/** A number the value moves more than this many times as fast as scales it (`sx * (d.base.x - inset)`'s `sx`). */
const SCALE = 4;
/** The numbers named of a prop several set together. */
const TOGETHER = 12;
/** A number that moves at most this many elements keeps its rates on each (a part's elements, for its move). */
export const LOCAL = 64;

class OutOfBounds extends Error {}

const stable = (v: unknown): string => {
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return String(v);
  }
};

/** A prop's change from `was` to `now`: a number's difference, `true` for another value, or undefined. */
function change(was: unknown, now: unknown): number | true | undefined {
  if (typeof was === "number" && typeof now === "number") return Math.abs(now - was) > 1e-9 * Math.max(1, Math.abs(was)) ? now - was : undefined;
  return stable(was) === stable(now) ? undefined : true;
}

/** Changes, by `<marker>\0<prop>`. */
type Changes = Map<string, number | true>;

const isVector = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= 4 && v.every((x) => typeof x === "number");
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A value of an element's props by its key (`radius`, `center.0`, `axis.a.0`), when it is a number. */
export function numberAt(props: Record<string, unknown>, key: string): number | undefined {
  // A flat record (a graph node's inputs at their paths) holds the key itself.
  if (key in props) return typeof props[key] === "number" ? (props[key] as number) : undefined;
  let v: unknown = props;
  for (const k of key.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "number" ? v : undefined;
}

/**
 * The change of one prop, by key (`<marker>\0<prop><sub>`, built only for a change: a run compares thousands of props) into `out`: a vector's coordinates each (`center.0`), an object's fields one level down
 * (`axis.a.0`), the prop itself else (`true` when its shape changed).
 */
function changed(was: unknown, is: unknown, marker: number, prop: string, sub: string, out: Changes, depth = 0): void {
  if (was === is) return;
  if (isVector(was) && isVector(is) && was.length === is.length) {
    for (let j = 0; j < was.length; j++) {
      const c = change(was[j], is[j]);
      if (c !== undefined) out.set(`${marker}\0${prop}${sub}.${j}`, c);
    }
    return;
  }
  if (depth < 1 && isObject(was) && isObject(is)) {
    const keys = Object.keys(was);
    if (keys.length === Object.keys(is).length && keys.every((k) => k in is)) {
      for (const k of keys) changed(was[k], is[k], marker, prop, `${sub}.${k}`, out, depth + 1);
      return;
    }
  }
  const c = change(was, is);
  if (c !== undefined) out.set(`${marker}\0${prop}${sub}`, c);
}

function diff(base: Snapshot, now: Snapshot): Changes {
  const out: Changes = new Map();
  base.forEach((el, n) => {
    const p = now[n]!.props;
    const was = el.props;
    for (const prop in was) changed(was[prop], p[prop], n, prop, "", out);
    for (const prop in p) if (!(prop in was)) changed(undefined, p[prop], n, prop, "", out);
  });
  return out;
}

/** One run to make: the numbers moved, and the elements (markers) the move touches. */
type Move = { moved: [number, number][]; markers: readonly number[] };

/** Two changes of one value, made by runs that moved other numbers too: equal but for the float's rounding. */
const agreeing = (x: number | true | undefined, y: number | true | undefined): boolean =>
  typeof x === "number" && typeof y === "number" ? Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y)) : x === y;

/**
 * The changes of each move, with fewer runs than moves: moves that touch no element in common are made in one run and
 * each takes the changes of its own elements. A move that touches an element only when moved (a number clamped one
 * way) may change what another makes, so the moves are made in two groupings in which no two moves meet twice, and a
 * move whose two results differ, or whose run fails, is made alone. `once` gives null when the run fails or the bounds
 * leave no room.
 */
function runApart(moves: readonly Move[], once: (moved: [number, number][]) => Changes | null, stage?: () => void): (Changes | null)[] {
  const met = new Set<string>();
  const exact = new Set<number>();
  /** The moves `at` made in one run; a run that fails or reaches an element none of them touches is halved. */
  const together = (at: number[], out: (Changes | null)[]): void => {
    if (at.length === 1) {
      out[at[0]!] = once(moves[at[0]!]!.moved);
      exact.add(at[0]!);
      return;
    }
    const seen = new Set(at.flatMap((k) => moves[k]!.markers));
    const joint = once(at.flatMap((k) => moves[k]!.moved));
    if (joint && [...joint.keys()].every((key) => seen.has(markerOf(key)))) {
      for (const k of at) {
        const mine = new Set(moves[k]!.markers);
        out[k] = new Map([...joint].filter(([key]) => mine.has(markerOf(key))));
      }
    } else {
      const half = at.length >> 1;
      together(at.slice(0, half), out);
      together(at.slice(half), out);
    }
  };
  const grouped = (): (Changes | null)[] => {
    const rounds: { at: number[]; seen: Set<number> }[] = [];
    moves.forEach((m, at) => {
      const round = rounds.find((r) => r.at.every((o) => !met.has(`${o}\0${at}`)) && m.markers.every((k) => !r.seen.has(k)));
      if (round) {
        round.at.push(at);
        for (const k of m.markers) round.seen.add(k);
      } else rounds.push({ at: [at], seen: new Set(m.markers) });
    });
    const out: (Changes | null)[] = moves.map(() => null);
    for (const { at } of rounds) {
      together(at, out);
      for (const k of at) for (const o of at) met.add(`${k}\0${o}`);
    }
    return out;
  };
  const first = grouped();
  stage?.();
  const done = new Set(exact);
  const second = grouped();
  stage?.();
  return moves.map((m, k) => {
    // A move made alone in either grouping is exact.
    if (done.has(k)) return first[k]!;
    if (exact.has(k)) return second[k]!;
    const a = first[k], b = second[k];
    return a && b && a.size === b.size && [...a].every(([key, v]) => agreeing(v, b.get(key))) ? a : once(m.moved);
  });
}

/** A rate as the simple fraction it is (a helper halves a diameter); a probe's rounding is 1e-6 of a millimetre. */
function snapped(rate: number): number {
  for (let q = 1; q <= 64; q++) {
    const p = Math.round(rate * q);
    if (Math.abs(p / q - rate) <= 1e-4 * Math.max(1, Math.abs(rate))) return p / q;
  }
  return rate;
}

const markerOf = (key: string) => Number(key.slice(0, key.indexOf("\0")));
const propOf = (key: string) => key.slice(key.indexOf("\0") + 1);

/**
 * The rates of the numbers an edit may solve with (`./number-solve.ts`): each moves at most LOCAL elements, every value
 * it moves is a number, and none moves faster than SCALE (a sign, a factor). An edit is solved as if each value were the
 * sum of what each number does to it, so all of them are moved together, up and then down: a value that moves
 * otherwise than the sum (two numbers multiplied, `D * 2`; a number squared) is not solved, and neither is any number
 * that moves it. Two runs; none when the bounds leave no room (`run` gives null), or the runs make other elements.
 */
function solvableRates(column: Map<number, Changes>, moves: NumberRecord["moves"], step: readonly number[], run: (moved: [number, number][]) => Changes | null): NumberRecord["rates"] | null {
  const rateOf = new Map<number, Map<string, number>>();
  for (const [i, c] of column) {
    if (moves[i]!.made.length > LOCAL) continue;
    const r = new Map<string, number>();
    for (const [key, d] of c) {
      if (typeof d !== "number" || Math.abs(d / step[i]!) > SCALE * (1 + 1e-9)) break;
      r.set(key, snapped(d / step[i]!));
    }
    if (r.size === c.size) rateOf.set(i, r);
  }
  if (!rateOf.size) return {};
  const moved = [...rateOf.keys()];
  const up = run(moved.map((i) => [i, 1]));
  const down = up && run(moved.map((i) => [i, -1]));
  if (!up || !down) return null;
  const sum = new Map<string, number>();
  for (const i of moved) for (const [key, d] of column.get(i)!) sum.set(key, (sum.get(key) ?? 0) + (d as number));
  const bad = new Set<string>();
  for (const key of new Set([...sum.keys(), ...up.keys(), ...down.keys()])) {
    const s = sum.get(key) ?? 0, a = up.get(key) ?? 0, b = down.get(key) ?? 0;
    if (typeof a !== "number" || typeof b !== "number" || Math.abs(a - s) > 1e-4 * Math.max(1, Math.abs(s)) || Math.abs(b + s) > 1e-4 * Math.max(1, Math.abs(s))) bad.add(key);
  }
  const badMarkers = new Set([...bad].filter((k) => !sum.has(k)).map(markerOf));
  const rates: NonNullable<NumberRecord["rates"]> = {};
  for (const [i, r] of rateOf) {
    if ([...r.keys()].some((k) => bad.has(k) || badMarkers.has(markerOf(k)))) continue;
    for (const [key, rate] of r) ((rates[markerOf(key)] ??= {})[i] ??= {})[propOf(key)] = rate;
  }
  return rates;
}

/**
 * The rates of every other number that moves a value (one that moves many parts: a link's length; one that turns a part:
 * an angle; one whose values do not add up with the others'), from a run with it moved down too: each value's rate is
 * the mean of its two ways (exact to the step's square for a turn), and a value that is not a number is `"*"`. A number
 * whose two ways differ is `curved` (an angle: its values follow a sine). The editor fits a part's move to these
 * (`docs/formats.md` § the file's own numbers: a part placed by numbers other parts share, a part's turn).
 */
function farRates(column: Map<number, Changes>, solved: ReadonlySet<number>, step: readonly number[], downs: (is: number[]) => Map<number, Changes | null>): { far: NonNullable<NumberRecord["far"]>; curved: number[] } {
  const far: NonNullable<NumberRecord["far"]> = {};
  const curved: number[] = [];
  const down = downs([...column.keys()].filter((i) => !solved.has(i)));
  for (const [i, up] of column) {
    if (solved.has(i)) continue;
    const d = down.get(i);
    if (!d) continue;
    let bent = false;
    for (const key of new Set([...up.keys(), ...d.keys()])) {
      const a = up.get(key) ?? 0, b = d.get(key) ?? 0;
      const at = ((far[markerOf(key)] ??= {})[i] ??= {});
      if (typeof a !== "number" || typeof b !== "number") {
        at["*"] = 1;
        continue;
      }
      const r1 = a / step[i]!, r2 = -b / step[i]!;
      const curve = Math.abs(r1 - r2) > 1e-4 * Math.max(1, Math.abs(r1), Math.abs(r2));
      bent ||= curve;
      at[propOf(key)] = curve ? (r1 + r2) / 2 : snapped((r1 + r2) / 2);
    }
    if (bent) curved.push(i);
  }
  return { far, curved };
}

/** Pair runs a trace may make to place the numbers that move a turned part (`turnPairs`). */
const PAIRS = 128;

/**
 * Which numbers that move a part act inside its turn and which after it (`C.turn(…, C.move(by, tree))` or
 * `C.move(by, C.turn(…, tree))`): an edit that turns the part and keeps a point where it is moves it by such a number,
 * and a number inside the turn moves the part along the turned frame. Each curved number that moves at most LOCAL
 * elements is moved together with each other number of the elements it moves, once: a number inside the turn changes
 * the values otherwise than the sum of the two alone. At most PAIRS runs.
 */
function turnPairs(column: Map<number, Changes>, curved: readonly number[], moves: NumberRecord["moves"], run: (moves: Move[]) => (Changes | null)[]): NonNullable<NumberRecord["turns"]> {
  const out: NonNullable<NumberRecord["turns"]> = {};
  const bent = new Set(curved);
  let left = PAIRS;
  const asked: { i: number; j: number }[] = [];
  for (const i of curved) {
    // A turn turns a direction (a cylinder's axis, a plane's normal); a curve of sizes alone is no turn.
    if (moves[i]!.made.length > LOCAL || ![...column.get(i)!.keys()].some((k) => /^(axis|normal|xAxis)\.\d$/.test(propOf(k)))) continue;
    const mine = new Set(moves[i]!.made);
    for (const j of column.keys()) {
      if (j === i || bent.has(j) || moves[j]!.made.length > LOCAL || !moves[j]!.made.some((m) => mine.has(m))) continue;
      if (left-- <= 0) break;
      asked.push({ i, j });
    }
  }
  // Pairs that touch no element in common are made in one run.
  const made = run(asked.map(({ i, j }) => ({ moved: [[i, 1], [j, 1]], markers: [...new Set([...moves[i]!.made, ...moves[j]!.made])] })));
  asked.forEach(({ i, j }, at) => {
    const both = made[at];
    if (!both) return;
    const mine = new Set(moves[i]!.made);
    const ci = column.get(i)!, cj = column.get(j)!;
    let sums = true;
    for (const key of new Set([...ci.keys(), ...cj.keys(), ...both.keys()])) {
      if (!mine.has(markerOf(key))) continue;
      const a = ci.get(key) ?? 0, b = cj.get(key) ?? 0, c = both.get(key) ?? 0;
      if (typeof a !== "number" || typeof b !== "number" || typeof c !== "number" || Math.abs(c - a - b) > 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))) {
        sums = false;
        break;
      }
    }
    const t = (out[i] ??= { inside: [], after: [] });
    (sums ? t.after : t.inside).push(j);
  });
  return out;
}

/** What one run changed, as data that crosses between workers; null when it failed or made other elements. */
export type ProbeChanges = [key: string, change: number | true][] | null;

/** What a run that made `made` changed from `base`. */
export function probeChanges(base: Snapshot, made: Snapshot | null): ProbeChanges {
  return made && made.length === base.length && made.every((el, k) => el.type === base[k]!.type) ? [...diff(base, made)] : null;
}

/**
 * Trace each of `values` (the file's numbers) to the props of `base` (the elements a run made) it moves. `run` runs
 * the file with the numbers given, and returns null when it fails.
 */
export function probeNumbers(values: readonly number[], base: Snapshot, run: (values: number[]) => Snapshot | null, limits: ProbeLimits): NumberRecord | null {
  return recordOf(values, base, (moved) => {
    const c = probeChanges(base, run(moved));
    return c && new Map(c);
  }, limits);
}

/**
 * The same record, from runs made anywhere and many at a time. The probe is replayed: each run it has an answer for gets
 * that answer, and each it has none for is asked for and taken, for now, to have changed nothing, so the replay goes on and
 * finds the other runs of the same stage. It stops where the next stage would depend on those answers (`stage`). A replay that asked for nothing used a real answer for every run, in the
 * probe's own order, so its record is the one `probeNumbers` makes. A run asked for on a guess is only work lost.
 * Time does not bound it here: the caller stops the whole trace.
 */
const UNANSWERED = new Error("runs wait for their answers");

export async function probeInParallel(values: readonly number[], base: Snapshot, runAll: (moved: number[][]) => Promise<ProbeChanges[]>, limits: Pick<ProbeLimits, "maxRuns" | "steps">): Promise<NumberRecord | null> {
  const known = new Map<string, Changes | null>();
  const started = Date.now();
  for (;;) {
    const asked = new Map<string, number[]>();
    let record: NumberRecord | null = null;
    try {
      record = recordOf(values, base, (moved) => {
        const key = moved.join();
        const answer = known.get(key);
        if (answer !== undefined || known.has(key)) return answer ?? null;
        asked.set(key, moved);
        return new Map();
      }, {
        ...limits,
        maxMs: Infinity,
        now: () => 0,
        stage: () => {
          if (asked.size) throw UNANSWERED;
        },
      });
    } catch (e) {
      if (e !== UNANSWERED) throw e;
    }
    if (!asked.size) return record && { ...record, ms: Date.now() - started };
    const runs = [...asked];
    const answers = await runAll(runs.map(([, moved]) => moved));
    runs.forEach(([key], at) => known.set(key, answers[at] ? new Map(answers[at]!) : null));
  }
}

function recordOf(values: readonly number[], base: Snapshot, changesOf: (values: number[]) => Changes | null, limits: ProbeLimits): NumberRecord | null {
  const started = limits.now();
  const n = values.length;
  if (!n || !base.length) return null;
  let runs = 0;
  const step = values.map((v, i) => limits.steps?.[i] ?? (v === 0 ? 0.05 : Math.abs(v) * 0.05));
  /** The changes of moving each of `moved` by its step times its sign, or null when the run fails or makes other elements. */
  const once = (moved: [number, number][]): Changes | null => {
    if (runs >= limits.maxRuns || limits.now() - started > limits.maxMs) throw new OutOfBounds();
    runs++;
    const vals = values.slice();
    for (const [i, sign] of moved) vals[i] = vals[i]! + sign * step[i]!;
    return changesOf(vals);
  };
  try {
    const same = once([]);
    if (!same || same.size) return null;
    const shapes: number[] = [];
    const column = new Map<number, Changes>();
    const alone: { i: number; markers: number[] }[] = [];
    const found = new Map<number, Changes | null>();
    for (let g = 0; g < n; g += GROUP) {
      const members = [...Array(Math.min(GROUP, n - g)).keys()].map((k) => g + k);
      const together = once(members.map((i) => [i, 1]));
      if (together && !together.size) continue;
      if (members.length === 1 && together) {
        found.set(members[0]!, together);
        continue;
      }
      // A group that made other elements has no footprint: its numbers are run one at a time.
      if (!together) {
        for (const i of members) {
          const c = once([[i, 1]]);
          found.set(i, c);
        }
        continue;
      }
      const markers = [...new Set([...together.keys()].map(markerOf))];
      for (const i of members) alone.push({ i, markers });
    }
    limits.stage?.();
    // The numbers of different groups that move no element in common are run together (`runApart`).
    const each = runApart(alone.map(({ i, markers }) => ({ moved: [[i, 1]] as [number, number][], markers })), once, limits.stage);
    alone.forEach(({ i }, at) => {
      found.set(i, each[at]!);
    });
    limits.stage?.();
    // In the order of the file's numbers: the sources of a prop are named in it.
    for (const i of [...found.keys()].sort((a, b) => a - b)) {
      const c = found.get(i)!;
      if (!c) shapes.push(i);
      else if (c.size) column.set(i, c);
    }
    const sources = new Map<string, number[]>();
    for (const [i, c] of column) for (const key of c.keys()) (sources.get(key) ?? sources.set(key, []).get(key)!).push(i);
    const sets: NumberRecord["sets"] = {};
    const moves: NumberRecord["moves"] = {};
    for (const [i, c] of column) moves[i] = { touches: c.size, made: [...new Set([...c.keys()].map(markerOf))] };
    const downs = new Map<number, Changes | null>();
    for (const [key, all] of sources) {
      const m = markerOf(key), prop = propOf(key);
      if (numberAt(base[m]!.props, prop) === undefined) continue;
      const least = Math.min(...all.map((i) => column.get(i)!.size));
      const own = all.filter((i) => column.get(i)!.size <= BROAD * least);
      if (own.length > 1) {
        (sets[m] ??= {})[prop] = { together: own.slice(0, TOGETHER), count: own.length };
        continue;
      }
      const i = own[0]!;
      const up = column.get(i)!.get(key) as number;
      let rate: number | null = null;
      // Only a number that sets this one value is written into: its rate is checked both ways.
      if (column.get(i)!.size === 1) {
        if (!downs.has(i)) downs.set(i, once([[i, -1]]));
        const down = downs.get(i)?.get(key);
        const r1 = up / step[i]!, r2 = typeof down === "number" ? -down / step[i]! : NaN;
        if (Math.abs(r1 - r2) <= 1e-4 * Math.max(1, Math.abs(r1))) rate = snapped((r1 + r2) / 2);
      } else rate = snapped(up / step[i]!);
      // A number the value is many times (a sign, a unit count times a size the file computes): it scales the value
      // and is not its size, so the value is left to what computes it.
      if (rate !== null && Math.abs(rate) > SCALE) continue;
      (sets[m] ??= {})[prop] = { one: i, rate };
    }
    limits.stage?.();
    const room = () => runs + 1 < limits.maxRuns && limits.now() - started <= limits.maxMs;
    const rates = solvableRates(column, moves, step, (moved) => (room() ? once(moved) : null));
    limits.stage?.();
    const solved = new Set(Object.values(rates ?? {}).flatMap((byNumber) => Object.keys(byNumber).map(Number)));
    // The down runs of numbers that move no element in common are made in one run.
    const downsOf = (is: number[]): Map<number, Changes | null> => {
      const todo = is.filter((i) => !downs.has(i));
      const made = runApart(todo.map((i) => ({ moved: [[i, -1]] as [number, number][], markers: moves[i]!.made })), (moved) => (room() ? once(moved) : null), limits.stage);
      todo.forEach((i, at) => downs.set(i, made[at]!));
      return downs;
    };
    const { far, curved } = farRates(column, solved, step, downsOf);
    limits.stage?.();
    const turns = turnPairs(column, curved, moves, (pairs) => runApart(pairs, (moved) => (room() ? once(moved) : null), limits.stage));
    return { runs, ms: Math.round(limits.now() - started), shapes, sets, moves, ...(rates ? { rates } : {}), ...(Object.keys(far).length ? { far, curved } : {}), ...(Object.keys(turns).length ? { turns } : {}) };
  } catch (e) {
    if (e instanceof OutOfBounds) return null;
    throw e;
  }
}
