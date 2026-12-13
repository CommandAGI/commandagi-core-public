/**
 * THE MACRO AXES — the eight sliders plus ethnicity, and the tent bases that turn a slider into named
 * factor weights.
 *
 * WHAT THIS IS DERIVED FROM. MakeHuman's macro system is fully specified by CC0 **data**: MPFB2's
 * `macro.json` (mirrored verbatim at `data/macro.json`) declares every axis, every reserved value
 * keyword and the five target families; the target FILENAMES declare which factors each target depends
 * on. Nothing here is transliterated from MakeHuman's AGPL Python or MPFB2's GPL Python — the shape of
 * this module is a partition-of-unity basis over declared knots, which is not the shape either program
 * has. See `docs/records/findings/2026-08-26-the-makehuman-macro-system-is-cc0-data-plus-200-lines-of-arithmetic.md`.
 *
 * WHY KNOTS AND NOT `macro.json`'s SEGMENTS. `macro.json` describes each axis as a list of segments
 * `{lowest, low, high, highest}` padded outwards to `[-0.01, 1.01]`, so that a strict
 * `lowest < value < highest` test still admits the endpoints. That padding is an implementation
 * artefact of MPFB2's interval search and it **changes the answer**: at age 1.0 it yields
 * `old 0.9804, young 0.0196` where MakeHuman yields `old 1.0`, and at the extremes the per-axis weights
 * stop summing to 1 — up to 2% of the target amplitude is lost. `height` is worse: its segments leave a
 * dead band `(0.49, 0.51)` in which NO height target fires at all.
 *
 * The platform currently ships MPFB2's approximation, so this port produces slightly different bodies at
 * slider extremes. **That is the port being right, not a port bug.** We therefore declare the knots
 * un-padded — `[0, …, 1]` with the interior boundaries at their intended values — and
 * `macro.test.ts` checks the declaration back against `macro.json` so it cannot drift from the data.
 */

/** A macro axis id. These are `macro.json`'s `macrotargets` keys, plus `race` (see below). */
export type MacroAxisId =
  | "race"
  | "gender"
  | "age"
  | "muscle"
  | "weight"
  | "height"
  | "proportions"
  | "cupsize"
  | "firmness";

/**
 * One knot of a tent basis.
 *
 * `token` is the filename keyword this knot contributes, or `null` where the axis's neutral has **no
 * target of its own** — height and proportions are like that: their average case is carried by the
 * `universal-…` family, which names no height or proportion token at all. A null token still takes its
 * share of unity; it simply multiplies nothing.
 */
export interface MacroKnot {
  /** Slider position where this knot's weight is 1 and every other knot's is 0. */
  readonly at: number;
  readonly token: string | null;
}

/** Every axis except `race`, i.e. the ones that really are a 0..1 slider with a tent basis. */
export type SliderAxisId = Exclude<MacroAxisId, "race">;

export interface MacroAxis {
  readonly id: SliderAxisId;
  readonly label: string;
  /** Ascending knots spanning exactly [0, 1]. */
  readonly knots: readonly MacroKnot[];
}

/**
 * The axes.
 *
 * `race` is NOT in `macro.json` — MPFB2 carries ethnicity as three separate 0..1 properties rather than
 * one slider, and `macro.json` names it only in the `racegenderage` combination. It is also the one axis
 * that is not a tent: it is a **simplex**, three independent weights renormalised to sum to 1, so it gets
 * its own representation below rather than a knot list.
 */
export const MACRO_AXES: readonly MacroAxis[] = [
  {
    id: "gender",
    label: "Gender",
    // Two knots: `female = 1 - g`, `male = g`. The linear case of the same tent basis.
    knots: [
      { at: 0, token: "female" },
      { at: 1, token: "male" },
    ],
  },
  {
    id: "age",
    label: "Age",
    // The one non-uniform axis: childhood is compressed into the first 3/16 of the slider.
    knots: [
      { at: 0, token: "baby" },
      { at: 0.1875, token: "child" },
      { at: 0.5, token: "young" },
      { at: 1, token: "old" },
    ],
  },
  {
    id: "muscle",
    label: "Muscularity",
    knots: [
      { at: 0, token: "minmuscle" },
      { at: 0.5, token: "averagemuscle" },
      { at: 1, token: "maxmuscle" },
    ],
  },
  {
    id: "weight",
    label: "Weight",
    knots: [
      { at: 0, token: "minweight" },
      { at: 0.5, token: "averageweight" },
      { at: 1, token: "maxweight" },
    ],
  },
  {
    id: "height",
    label: "Height",
    // No `averageheight` target exists: average height IS the `universal-…` body, and the min/max height
    // targets are deltas layered on top of it. 144 files = 2 genders × 4 ages × 3 muscle × 3 weight × 2.
    knots: [
      { at: 0, token: "minheight" },
      { at: 0.5, token: null },
      { at: 1, token: "maxheight" },
    ],
  },
  {
    id: "proportions",
    label: "Proportions",
    knots: [
      { at: 0, token: "uncommonproportions" },
      { at: 0.5, token: null },
      { at: 1, token: "idealproportions" },
    ],
  },
  {
    id: "cupsize",
    label: "Cup size",
    knots: [
      { at: 0, token: "mincup" },
      { at: 0.5, token: "averagecup" },
      { at: 1, token: "maxcup" },
    ],
  },
  {
    id: "firmness",
    label: "Breast firmness",
    knots: [
      { at: 0, token: "minfirmness" },
      { at: 0.5, token: "averagefirmness" },
      { at: 1, token: "maxfirmness" },
    ],
  },
];

/** The ethnicity simplex, in the order the corpus filenames use. */
export const RACE_TOKENS = ["african", "asian", "caucasian"] as const;
export type RaceToken = (typeof RACE_TOKENS)[number];

const AXIS_BY_ID = new Map<SliderAxisId, MacroAxis>(MACRO_AXES.map((a) => [a.id, a]));

/** Look up an axis, loudly. A missing axis is a programming error, never a data condition. */
export function macroAxis(id: SliderAxisId): MacroAxis {
  const axis = AXIS_BY_ID.get(id);
  if (!axis) throw new Error(`unknown macro axis ${JSON.stringify(id)}`);
  return axis;
}

/** Every reserved value keyword, across all axes plus race. A filename token in this set is a factor. */
export const RESERVED_TOKENS: ReadonlyMap<string, MacroAxisId> = (() => {
  const map = new Map<string, MacroAxisId>();
  for (const axis of MACRO_AXES)
    for (const knot of axis.knots) {
      if (knot.token === null) continue;
      const existing = map.get(knot.token);
      if (existing)
        throw new Error(`token ${knot.token} is claimed by both ${existing} and ${axis.id}`);
      map.set(knot.token, axis.id);
    }
  for (const token of RACE_TOKENS) {
    if (map.has(token)) throw new Error(`race token ${token} collides with axis ${map.get(token)}`);
    map.set(token, "race");
  }
  return map;
})();

/**
 * The eleven numbers that describe a body. Every slider is 0..1; the three race weights are 0..1 and are
 * renormalised to sum to 1 (all-zero is an error, not a silent fallback to uniform).
 */
export interface MacroParameters {
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  gender: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  age: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  muscle: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  weight: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  height: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  proportions: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  cupsize: number;
  /** @minimum 0 @maximum 1 @default 0.5 @widget slider @step 0.01 */
  firmness: number;
  /** One third of the ethnicity simplex (the three sum to 1). @minimum 0 @maximum 1 @default 0.3333333333333333 @widget slider @step 0.01 */
  african: number;
  /** @minimum 0 @maximum 1 @default 0.3333333333333333 @widget slider @step 0.01 */
  asian: number;
  /** @minimum 0 @maximum 1 @default 0.3333333333333333 @widget slider @step 0.01 */
  caucasian: number;
}

/** All sliders centred, ethnicity uniform. */
export const NEUTRAL_MACRO_PARAMETERS: Readonly<MacroParameters> = Object.freeze({
  gender: 0.5,
  age: 0.5,
  muscle: 0.5,
  weight: 0.5,
  height: 0.5,
  proportions: 0.5,
  cupsize: 0.5,
  firmness: 0.5,
  african: 1 / 3,
  asian: 1 / 3,
  caucasian: 1 / 3,
});

/**
 * Piecewise-linear tent basis over ascending knots: a partition of unity, everywhere.
 *
 * At a knot exactly one weight is 1; between two knots the pair interpolates linearly and every other
 * weight is 0. That is the property the whole macro system rests on — it is what makes the five target
 * families each sum to the same total amplitude no matter where the sliders sit — so it is asserted
 * directly in `macro.test.ts` rather than left implied.
 */
export function tentWeights(axis: MacroAxis, value: number): number[] {
  if (!Number.isFinite(value))
    throw new Error(`macro axis ${axis.id} got a non-finite value ${value}`);
  if (value < 0 || value > 1)
    throw new Error(`macro axis ${axis.id} value ${value} is outside [0, 1]`);
  const knots = axis.knots;
  const out = new Array<number>(knots.length).fill(0);
  if (value <= knots[0]!.at) {
    out[0] = 1;
    return out;
  }
  for (let i = 0; i < knots.length - 1; i++) {
    const lo = knots[i]!.at;
    const hi = knots[i + 1]!.at;
    if (value > hi) continue;
    const t = (value - lo) / (hi - lo);
    out[i] = 1 - t;
    out[i + 1] = t;
    return out;
  }
  out[out.length - 1] = 1;
  return out;
}

/** One resolved factor: the filename token and the weight it contributes to any target naming it. */
export interface MacroFactor {
  readonly token: string;
  readonly weight: number;
}

/**
 * Resolve one axis to its non-zero factors. A null-token knot is dropped here: it has taken its share of
 * unity (which is why the remaining factors may sum to less than 1 on `height` and `proportions`) but
 * there is no target for it to weight.
 */
export function axisFactors(axis: MacroAxis, value: number): MacroFactor[] {
  const weights = tentWeights(axis, value);
  const out: MacroFactor[] = [];
  for (let i = 0; i < axis.knots.length; i++) {
    const token = axis.knots[i]!.token;
    if (token === null || weights[i] === 0) continue;
    out.push({ token, weight: weights[i]! });
  }
  return out;
}

/** Resolve the ethnicity simplex. Throws on an all-zero mix rather than guessing at uniform. */
export function raceFactors(parameters: MacroParameters): MacroFactor[] {
  const raw = RACE_TOKENS.map((token) => {
    const value = parameters[token];
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`ethnicity weight ${token}=${value} must be a finite number >= 0`);
    return value;
  });
  const total = raw[0]! + raw[1]! + raw[2]!;
  if (total <= 0)
    throw new Error(
      "ethnicity weights are all zero — a body has to be somewhere on the race simplex",
    );
  const out: MacroFactor[] = [];
  for (let i = 0; i < RACE_TOKENS.length; i++) {
    if (raw[i] === 0) continue;
    out.push({ token: RACE_TOKENS[i]!, weight: raw[i]! / total });
  }
  return out;
}

/** Every axis's factors, keyed by axis id — the input to the target-name solver. */
export function macroFactors(parameters: MacroParameters): Map<MacroAxisId, MacroFactor[]> {
  const out = new Map<MacroAxisId, MacroFactor[]>();
  out.set("race", raceFactors(parameters));
  for (const axis of MACRO_AXES) out.set(axis.id, axisFactors(axis, parameters[axis.id]));
  return out;
}
