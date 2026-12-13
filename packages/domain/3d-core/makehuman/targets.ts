/**
 * THE WEIGHT SOLVER — sliders in, `(target path, weight)` out.
 *
 * ONE RULE, and it comes from the data rather than from any table we keep:
 *
 *   **A target's weight is the product of the factor values named by the tokens in its own filename.**
 *
 * `targets/macrodetails/height/female-young-maxmuscle-minweight-maxheight.target` splits into the tokens
 * `female · young · maxmuscle · minweight · maxheight`; each is a reserved value keyword of some axis
 * (`macro.ts`'s `RESERVED_TOKENS`, itself derived from `macro.json`), so the target's weight is
 * `female(g) · young(a) · maxmuscle(m) · minweight(w) · maxheight(h)`. Tokens that are not reserved —
 * `universal` — are part of the group name and contribute nothing. **There is no lookup table anywhere:
 * the filename IS the declaration.** That property is what let the spike verify the whole system against
 * a bare directory listing, and it is why `parseTargetFactors` below is the real implementation and
 * `MACRO_FAMILIES` is only an enumeration order.
 *
 * The families come straight from `macro.json`'s `combinations` block; `targets.test.ts` asserts the two
 * agree, so a family cannot drift from the mirrored data.
 */

import {
  RESERVED_TOKENS,
  macroAxis,
  macroFactors,
  type MacroAxisId,
  type MacroFactor,
  type MacroParameters,
  type SliderAxisId,
} from "./macro";

/** A path segment of a target filename: either an axis to iterate, or a fixed token. */
export type FamilySegment =
  | { readonly kind: "axis"; readonly axis: MacroAxisId }
  | { readonly kind: "literal"; readonly token: string };

export interface TargetFamily {
  /** The `macro.json` `combinations` key this family realises. */
  readonly id: string;
  /** Directory under `targets/`. */
  readonly dir: string;
  /** Filename stem segments, joined with `-`. */
  readonly segments: readonly FamilySegment[];
  /**
   * Whether this family morphs EXTERNAL SEXUAL SURFACE ANATOMY.
   *
   * Required rather than optional, and stated per family rather than kept in a set somewhere else,
   * because it is the input to the youth-neutrality constraint below: a new family must decide this,
   * and an omitted answer must not silently read as "no". See {@link violatesYouthNeutrality}.
   */
  readonly externalSexualAnatomy: boolean;
}

const axis = (id: MacroAxisId): FamilySegment => ({ kind: "axis", axis: id });
const literal = (token: string): FamilySegment => ({ kind: "literal", token });

/**
 * The five macro target families, 564 files in total.
 *
 * The breast family pins the gender segment to the literal `female`. That is not a special case in the
 * weight rule — `female` is a reserved gender keyword like any other, so a breast target is weighted by
 * `1 - gender` and a fully male body gets no breast morph at all. It is only a special case in the
 * ENUMERATION: there is no `breast/male-…` file to iterate to. (MPFB2 drops the gender factor here
 * entirely, which is one more place the two implementations diverge; the filename-token rule is
 * MakeHuman's and it is the one that behaves sensibly at `gender = 1`.)
 */
export const MACRO_FAMILIES: readonly TargetFamily[] = [
  {
    id: "racegenderage",
    dir: "macrodetails",
    segments: [axis("race"), axis("gender"), axis("age")],
    externalSexualAnatomy: false,
  },
  {
    id: "genderagemuscleweight",
    dir: "macrodetails",
    segments: [literal("universal"), axis("gender"), axis("age"), axis("muscle"), axis("weight")],
    externalSexualAnatomy: false,
  },
  {
    id: "genderagemuscleweightheight",
    dir: "macrodetails/height",
    segments: [axis("gender"), axis("age"), axis("muscle"), axis("weight"), axis("height")],
    externalSexualAnatomy: false,
  },
  {
    id: "genderagemuscleweightproportions",
    dir: "macrodetails/proportions",
    segments: [axis("gender"), axis("age"), axis("muscle"), axis("weight"), axis("proportions")],
    externalSexualAnatomy: false,
  },
  {
    id: "genderagemuscleweightcupsizefirmness",
    dir: "breast",
    segments: [
      literal("female"),
      axis("age"),
      axis("muscle"),
      axis("weight"),
      axis("cupsize"),
      axis("firmness"),
    ],
    // The breast morph family is the whole of the macro system's external sexual surface anatomy: the
    // other four families move stature, girth, muscle relief and proportions, none of which this
    // constraint is about.
    externalSexualAnatomy: true,
  },
];

/**
 * Combinations the corpus deliberately does not contain.
 *
 * These are not workarounds — they are anatomical statements MakeHuman makes by omission, and each one is
 * checked in both directions by `targets.test.ts`: every name we generate must exist in the mirrored
 * 564-file index, AND every exclusion must actually be needed (an exclusion that never fires would mean
 * we had invented a constraint the data does not have).
 */
export interface FamilyExclusion {
  readonly family: string;
  /** Human-readable justification; this is anatomy, not a bug workaround. */
  readonly because: string;
  readonly excludes: (tokens: ReadonlyMap<MacroAxisId, string>) => boolean;
}

export const MACRO_EXCLUSIONS: readonly FamilyExclusion[] = [
  {
    family: "genderagemuscleweightproportions",
    because: "a baby has no ideal/uncommon adult proportions to be redistributed towards",
    excludes: (t) => t.get("age") === "baby",
  },
  {
    family: "genderagemuscleweightcupsizefirmness",
    because: "a baby has no breast morph",
    excludes: (t) => t.get("age") === "baby",
  },
  {
    family: "genderagemuscleweightcupsizefirmness",
    because: "average cup at average firmness is by definition no deviation from the base body",
    excludes: (t) => t.get("cupsize") === "averagecup" && t.get("firmness") === "averagefirmness",
  },
];

function isExcluded(
  family: TargetFamily,
  tokens: ReadonlyMap<MacroAxisId, string>,
  rules: readonly FamilyExclusion[],
): boolean {
  for (const rule of rules) if (rule.family === family.id && rule.excludes(tokens)) return true;
  return false;
}

/** `targets/<dir>/<stem>.target`, the path as it appears in MakeHuman's tree and on our mirror. */
export function targetPath(dir: string, stem: string): string {
  return `${dir}/${stem}.target`;
}

/**
 * Split a target path into the factor tokens it declares.
 *
 * Splitting on `-`, `_` and `.` and keeping only reserved keywords is the whole of MakeHuman's
 * declaration parser. Everything else in the name is the group key, which the macro system never reads.
 */
export function parseTargetFactors(path: string): Map<MacroAxisId, string> {
  const stem = path.slice(path.lastIndexOf("/") + 1).replace(/\.target$/, "");
  const out = new Map<MacroAxisId, string>();
  for (const token of stem.split(/[-_.]/)) {
    const axisId = RESERVED_TOKENS.get(token);
    if (axisId === undefined) continue;
    const previous = out.get(axisId);
    if (previous !== undefined && previous !== token)
      throw new Error(`target ${path} names two ${axisId} values: ${previous} and ${token}`);
    out.set(axisId, token);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// YOUTH NEUTRALITY — the one constraint here that is OURS and not MakeHuman's
// ------------------------------------------------------------------------------------------------

/**
 * THE SAFEGUARDING CONTRACT: **a youth body carries no external sexual surface anatomy.**
 *
 * `docs/architecture/platform/HUMAN_BODY.md` consumer contract #4 — *"Youth presets remain anatomically neutral;
 * explicit external surface anatomy is adult-only."* It used to live as a sentence in the parametric
 * proxy's parameter doc, next to a preset default that nothing enforced; the proxy is deleted and this
 * is where the rule lives now, as a constraint with a test rather than a comment.
 *
 * WHAT IT GATES, AND WHAT IT DELIBERATELY DOES NOT. It gates exactly the families flagged
 * {@link TargetFamily.externalSexualAnatomy} — today, the breast morph family. Pediatric proportions,
 * stature, weight, muscle, ethnicity and every one of the platform's anatomical structures are
 * untouched, so full pediatric anatomy works with the rule in place and removing it would buy the
 * anatomy app nothing.
 *
 * WHY IT IS EXPRESSED PER TARGET AND NOT PER SLIDER. MakeHuman's age axis is a tent basis, so a body at
 * age 0.3 is a blend of `child` and `young`: the breast family fires BOTH a `female-child-…` target and
 * a `female-young-…` target, weighted by how much of each the body is. Refusing on the slider would need
 * a threshold, and any threshold is a cliff — pin cupsize below age 0.5 and the body's chest snaps the
 * instant the slider crosses it. Dropping the youth-token TARGETS instead is exact and continuous: the
 * amount removed is precisely the youth share of the morph, which goes smoothly to zero as the body
 * becomes adult, and an adult body is bit-for-bit unaffected.
 *
 * ENFORCED TWICE, ON PURPOSE, and it is one rule at two boundaries rather than two rules.
 * {@link solveMacroTargets} never emits such a target — that is the normal path, and there is nothing
 * to report because a neutral youth body is the correct answer, not a degraded one. `human.ts`'s
 * `applyResolvedTargets` THROWS on one, before it fetches any bytes — that is the path a hand-built
 * stack takes, so the constraint cannot be walked around by constructing a `WeightedTarget[]` directly.
 */
export const YOUTH_AGE_TOKENS: ReadonlySet<string> = new Set(["baby", "child"]);

/**
 * Directories whose targets morph external sexual surface anatomy, derived from the family flags.
 *
 * Derived rather than typed out so the flag stays the single declaration. Reducing a path to a
 * directory is only sound while no directory holds both a flagged and an unflagged family —
 * `macrodetails` holds two families and neither is flagged — so `targets.test.ts` asserts that.
 */
export const EXTERNAL_SEXUAL_ANATOMY_DIRS: ReadonlySet<string> = new Set(
  MACRO_FAMILIES.filter((f) => f.externalSexualAnatomy).map((f) => f.dir),
);

/**
 * Whether applying this target to a body would put external sexual surface anatomy on a youth body.
 *
 * Path-only, so it holds for a target from ANY source — the solver, a cached stack, a document that
 * recorded its recipe — and needs no parameters to evaluate.
 */
export function violatesYouthNeutrality(path: string): boolean {
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (!EXTERNAL_SEXUAL_ANATOMY_DIRS.has(dir)) return false;
  const age = parseTargetFactors(path).get("age");
  return age !== undefined && YOUTH_AGE_TOKENS.has(age);
}

/**
 * Refuse a stack that violates {@link violatesYouthNeutrality}, loudly.
 *
 * The gate for a stack this module did not produce. It throws rather than filtering because a caller
 * that assembled such a stack asked for something the platform does not build, and quietly returning a
 * different body than the one requested is how a safeguarding rule stops being visible.
 */
export function refuseYouthSexualAnatomy(stack: readonly WeightedTarget[]): void {
  for (const { path } of stack)
    if (violatesYouthNeutrality(path))
      throw new Error(
        `refusing ${path}: external sexual surface anatomy is adult-only, and this target names the ` +
          `youth age token ${JSON.stringify(parseTargetFactors(path).get("age"))}`,
      );
}

/** A target and the weight it should be applied at. */
export interface WeightedTarget {
  /** Path relative to `targets/`, e.g. `macrodetails/height/female-young-…-maxheight.target`. */
  readonly path: string;
  readonly weight: number;
}

/**
 * Every macro target that exists, as declared by the families and their exclusions.
 *
 * This is the enumeration the mirror is built from, and `targets.test.ts` asserts it is set-equal to the
 * 564 real filenames in MakeHuman's published tree — a stronger check than any number of random slider
 * points, because it catches an extra name as well as a missing one.
 */
export function enumerateMacroTargets(
  /**
   * Which exclusions to apply. Defaults to all of them. Overridable so a test can enumerate with one rule
   * removed and prove that rule is load-bearing — an exclusion nobody can show is necessary is a
   * constraint we invented.
   */
  rules: readonly FamilyExclusion[] = MACRO_EXCLUSIONS,
): string[] {
  const out: string[] = [];
  for (const family of MACRO_FAMILIES) {
    const choices: { segment: FamilySegment; tokens: string[] }[] = family.segments.map(
      (segment) => {
        if (segment.kind === "literal") return { segment, tokens: [segment.token] };
        if (segment.axis === "race") return { segment, tokens: ["african", "asian", "caucasian"] };
        const tokens = macroAxis(segment.axis as SliderAxisId)
          .knots.map((k) => k.token)
          .filter((t): t is string => t !== null);
        return { segment, tokens };
      },
    );

    const walk = (depth: number, stem: string[], bound: Map<MacroAxisId, string>): void => {
      if (depth === choices.length) {
        if (isExcluded(family, bound, rules)) return;
        out.push(targetPath(family.dir, stem.join("-")));
        return;
      }
      const { segment, tokens } = choices[depth]!;
      for (const token of tokens) {
        const next = new Map(bound);
        // A literal that happens to be a reserved keyword (breast's `female`) binds its axis too, so an
        // exclusion can see it — the enumeration and the weight rule must read the same tokens.
        const axisId = segment.kind === "axis" ? segment.axis : RESERVED_TOKENS.get(token);
        if (axisId !== undefined) next.set(axisId, token);
        walk(depth + 1, [...stem, token], next);
      }
    };
    walk(0, [], new Map());
  }
  return out;
}

/** Options for {@link solveMacroTargets}. */
export interface SolveOptions {
  /**
   * Drop targets whose weight is at or below this. Default 0 — i.e. drop only the exact zeros the tent
   * bases produce, which is MakeHuman's behaviour. MPFB2 prunes at 0.01 to keep its Blender shape-key
   * count down; we fetch blobs on demand and have no such pressure, so pruning here would only make the
   * result differ from the reference for no benefit. Raise it deliberately if a payload budget demands it.
   */
  readonly minWeight?: number;
}

/**
 * Solve the target stack for one set of macro parameters.
 *
 * Returns paths sorted, so the result is a deterministic function of the parameters alone — two callers
 * that hash it get the same key.
 */
export function solveMacroTargets(
  parameters: MacroParameters,
  options: SolveOptions = {},
): WeightedTarget[] {
  const minWeight = options.minWeight ?? 0;
  if (!Number.isFinite(minWeight) || minWeight < 0)
    throw new Error(`minWeight must be a finite number >= 0, got ${minWeight}`);

  const factors = macroFactors(parameters);
  const out: WeightedTarget[] = [];

  for (const family of MACRO_FAMILIES) {
    const choices: { segment: FamilySegment; factors: MacroFactor[] }[] = family.segments.map(
      (segment) => {
        if (segment.kind === "axis") {
          const list = factors.get(segment.axis);
          if (!list) throw new Error(`no factors resolved for axis ${segment.axis}`);
          return { segment, factors: list };
        }
        // A literal segment that is a reserved keyword still carries that axis's weight — this is the
        // breast family's `female`, and dropping it is how MPFB2 ends up morphing a male chest.
        const axisId = RESERVED_TOKENS.get(segment.token);
        if (axisId === undefined)
          return { segment, factors: [{ token: segment.token, weight: 1 }] };
        const list = factors.get(axisId);
        if (!list) throw new Error(`no factors resolved for axis ${axisId}`);
        const match = list.find((f) => f.token === segment.token);
        return { segment, factors: match ? [match] : [] };
      },
    );

    const walk = (
      depth: number,
      stem: string[],
      weight: number,
      bound: Map<MacroAxisId, string>,
    ): void => {
      if (weight <= minWeight) return;
      if (depth === choices.length) {
        if (isExcluded(family, bound, MACRO_EXCLUSIONS)) return;
        const path = targetPath(family.dir, stem.join("-"));
        // YOUTH NEUTRALITY. Dropped here, at the leaf, rather than by refusing the parameters: the
        // youth and adult shares of a blended age are separate targets, so dropping exactly the youth
        // ones leaves the adult share untouched and is continuous in the slider. See the block comment.
        if (violatesYouthNeutrality(path)) return;
        out.push({ path, weight });
        return;
      }
      const { segment, factors: list } = choices[depth]!;
      for (const factor of list) {
        const next = new Map(bound);
        const axisId = segment.kind === "axis" ? segment.axis : RESERVED_TOKENS.get(factor.token);
        if (axisId !== undefined) next.set(axisId, factor.token);
        walk(depth + 1, [...stem, factor.token], weight * factor.weight, next);
      }
    };
    walk(0, [], 1, new Map());
  }

  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}
