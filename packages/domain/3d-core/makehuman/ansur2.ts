/**
 * SCORING A BODY'S GIRTHS AGAINST ANSUR II — the join, and the harness that reports where each
 * measurement falls.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 * THE DISTINCTION THIS FILE EXISTS TO KEEP
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * ANSUR II gets used to answer two questions as if they were one. They are not, and only the first is
 * answerable with it:
 *
 *   1. **"Does our girth MEASUREMENT compute the number a tape measure would?"** — geometry
 *      validation. ANSUR II is excellent for this. Military anthropometry has unusually rigorous,
 *      unusually well-documented measurement protocols: every variable in
 *      `./ansur2-reference.ts` carries the survey's own words for where the tape goes and what the
 *      participant is doing. What that needs is PRECISION and a DOCUMENTED METHOD. It does not need
 *      the sample to look like humanity.
 *
 *   2. **"Do our bodies span the range of real humans?"** — **ANSUR II CANNOT ANSWER THIS**, and
 *      using it as though it could would bake military selection into the product. See
 *      {@link ANSUR2_COVERAGE_GAP}.
 *
 * This file BUILDS (1) and NAMES (2) as unanswered. Everything below is a statement about our
 * measurement, never about whether our bodies are representative.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 * THE JOIN IS HAND-REVIEWED, AND FIVE OF FIFTEEN SITES ARE DECLARED UNMATCHED
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * `thighcircumference` and `lowerthighcircumference` are both plausible for one site and **measure
 * different places** — the gluteal furrow and the top of the knee. Name similarity would pick either.
 * The repo has already paid for a plausible wrong number here: a femur-only thigh read **260 mm
 * against a real ~581 mm** and read perfectly well as a thigh.
 *
 * So every row below either quotes the protocol that makes the correspondence defensible, or says
 * there is no defensible counterpart. **An honest "10 of 15" beats 15 forced matches**, and the five
 * unmatched sites are unmatched for two reasons that are documented rather than glossed:
 *
 *   - **`neck`** is not the anthropometric neck site, and `landmarks.ts` says so in its own
 *     declaration — it sits above the thyroid cartilage where ANSUR's sits at it or below it.
 *   - **`upper_arm` and `forearm`** have ANSUR counterparts measured **FLEXED**, with the fist
 *     clenched under maximum voluntary contraction. Our surface is a relaxed rest pose. There is no
 *     relaxed upper-arm or forearm circumference in ANSUR II, so there is nothing to match to.
 *
 * An unmatched site still carries a {@link GirthAnsurUnmatched.nearest} expectation — the variable it
 * is nearest to and which way it must differ. That is a real, falsifiable check on a site we refuse to
 * score, and it is how a refusal to match stays honest instead of becoming a place to hide.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 * SIDES
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * ANSUR II measures the **right side only** for every sided variable. Both `.L` and `.R` therefore
 * join to the same variable. That is defensible here and only here: hm08 is exactly mirror-symmetric
 * and `skeleton.test.ts` asserts the two sides agree to 1e-6 relative, so there is one number to score.
 */

import type { Girth } from "./landmarks";
import { GIRTH_SITES } from "./landmarks";
import {
  ANSUR2_PERCENTILE_LEVELS,
  ANSUR2_VARIABLES,
  type Ansur2SexStats,
  type Ansur2Variable,
} from "./ansur2-reference";

/**
 * Which ANSUR II database a body is being compared against.
 *
 * The survey publishes two stratified databases and **no pooled table**, so this is required rather
 * than defaulted. It is the caller's claim about which stratum the body belongs to; scoring a body
 * built at an intermediate `gender` against either one is not meaningful, and there is no third table
 * to fall back on.
 */
export type Ansur2Sex = "male" | "female";

// -------------------------------------------------------------------------------------------------
// The join
// -------------------------------------------------------------------------------------------------

export interface GirthAnsurMatch {
  /** A `GIRTH_SITES` id. */
  readonly girth: string;
  /** An `ANSUR2_VARIABLES` id. */
  readonly variable: string;
  /** WHY that variable is this site — the protocol correspondence, not the name similarity. */
  readonly because: string;
  /**
   * Every way the two protocols still differ. These are not disclaimers; each one is a reason the
   * measured difference may be real rather than a defect, and a reader who skips them will
   * over-read the residual.
   */
  readonly caveats: readonly string[];
}

export interface GirthAnsurUnmatched {
  readonly girth: string;
  readonly variable: null;
  /** Why NO variable is a defensible counterpart. */
  readonly because: string;
  /**
   * The nearest variable, and which way this site must differ from it. Falsifiable: if our relaxed
   * biceps exceeded ANSUR's maximally contracted one, something is wrong even though the sites do not
   * correspond.
   */
  readonly nearest: {
    readonly variable: string;
    readonly expect: "below" | "above";
    readonly because: string;
  };
}

export type GirthAnsurJoin = GirthAnsurMatch | GirthAnsurUnmatched;

/**
 * The relation, one row per `GIRTH_SITES` entry.
 *
 * Sided sites are declared once and expanded, exactly as `GIRTH_SITES` is, so a one-sided omission is
 * not expressible.
 */
export const GIRTH_ANSUR_JOIN: readonly GirthAnsurJoin[] = (() => {
  const out: GirthAnsurJoin[] = [];
  const push = (row: GirthAnsurJoin, sided: boolean): void => {
    if (!sided) {
      out.push(row);
      return;
    }
    for (const side of ["L", "R"] as const) out.push({ ...row, girth: `${row.girth}.${side}` });
  };

  push(
    {
      girth: "chest",
      variable: "chestcircumference",
      because:
        "ANSUR's is 'the maximum horizontal circumference of the chest', and the report adds that it " +
        "was taken 'at the fullest part of the breast'. Our site is declared as the fullest thoracic " +
        "section and its skin set names both breasts, so the two are the same intent on the same tissue.",
      caveats: [
        "ANSUR's plane is HORIZONTAL; ours is perpendicular to spine.4, which in the rest pose is not " +
          "vertical. An oblique section through a tapering trunk reads slightly larger than a " +
          "horizontal one at the same height.",
        "ANSUR's is a MAXIMUM located by the measurer; ours is at a fixed fraction along a bone, so " +
          "ours can only be at or below the true maximum on our own mesh.",
        "ANSUR takes it 'at the maximum point of quiet respiration'. Our mesh has no respiratory state.",
      ],
    },
    false,
  );

  push(
    {
      girth: "waist",
      variable: "waistcircumference",
      because:
        "The only waist circumference ANSUR II publishes. Ours is the lumbar segment between ribcage " +
        "and pelvis, which is the same region of the trunk.",
      caveats: [
        "THE LEVEL IS THE WEAK PART OF THIS ROW. ANSUR's is taken at the OMPHALION (the navel), a " +
          "drawn landmark; ours is the midpoint of spine.3. Nothing establishes that the navel falls " +
          "at that midpoint, and this is the matched row whose site correspondence is least secured.",
        "ANSUR's is horizontal and at the maximum point of quiet respiration; ours is perpendicular " +
          "to the lumbar bone and has no respiratory state.",
      ],
    },
    false,
  );

  push(
    {
      girth: "hip",
      variable: "buttockcircumference",
      because:
        "The trap here is the NAME. ANSUR II has `hipbreadth`, which is a BREADTH and not a girth at " +
        "all; the circumference a tailor calls the hip is ANSUR's BUTTOCK CIRCUMFERENCE — 'the " +
        "horizontal circumference of the trunk at the level of the buttock point, posterior'. Our " +
        "site is at the sacrum across the widest part of the pelvis, with the buttock skin included " +
        "in its set, so it is that measurement.",
      caveats: [
        "ANSUR's level is the buttock point (maximum posterior protrusion); ours is fixed at the " +
          "sacrum end of the spine chain. These are close but not defined to be the same height.",
        "ANSUR is measured with the HEELS TOGETHER, which presses the thighs together and can only " +
          "reduce the girth. Our rest pose has the legs apart.",
      ],
    },
    false,
  );

  push(
    {
      girth: "head",
      variable: "headcircumference",
      because:
        "ANSUR's is 'the maximum circumference of the head above the attachment of the ears... just " +
        "above the ridges of the eyebrows and around the back of the head'. Our site is declared as " +
        "around the skull above the brow and below the crown. Same loop.",
      caveats: [
        "ANSUR's is a MAXIMUM; ours is at a fixed fraction along the head bone. Measured on this " +
          "mesh, our site sits ~7-9 mm below its own local maximum along that axis.",
        "FEMALE ONLY: ANSUR's female head circumference INCLUDES styled hair for participants with " +
          "braids or cornrows, and the report flags it as not equivalent to the 1988 ANSUR for " +
          "females. Our mesh is bald, so the female reference is inflated by an unpublished amount.",
      ],
    },
    false,
  );

  push(
    {
      girth: "wrist",
      variable: "wristcircumference",
      because:
        "The closest correspondence in the whole join. ANSUR's is 'the circumference of the wrist, " +
        "PERPENDICULAR TO THE LONG AXIS of the forearm, passing over the stylion landmark' — the " +
        "distal radius, i.e. the radiocarpal joint. Our site is at that joint and its plane normal is " +
        "a bone axis, so even the sectioning convention matches.",
      caveats: [
        "Our plane normal is the HAND bone's axis, not the forearm's. In the rest pose the two are " +
          "nearly collinear; under a wrist pose they would not be, and this site is measured at rest.",
      ],
    },
    true,
  );

  push(
    {
      girth: "thigh",
      variable: "thighcircumference",
      because:
        "THE ROW MOST AT RISK OF BEING GUESSED WRONG, and the protocol settles it. ANSUR's THIGH " +
        "CIRCUMFERENCE is 'at the gluteal furrow landmark... taken PERPENDICULAR TO THE LONG AXIS of " +
        "the thigh'. Its LOWER THIGH CIRCUMFERENCE is a different site entirely — 'the horizontal " +
        "circumference at the level of the suprapatella landmark at the top of the knee'. Our site is " +
        "declared as the proximal femur just below the gluteal fold, so it is the former, and the " +
        "perpendicular-to-long-axis convention matches ours exactly rather than approximately.",
      caveats: [
        "ANSUR's is AT the gluteal furrow; ours is at 0.25 along the femur, which is distal to it. " +
          "The thigh tapers distally, so ours should read somewhat smaller for that reason alone.",
        "ANSUR spreads the legs 'just enough so that the thighs do not touch'; our rest pose stance " +
          "is fixed and is not that stance.",
      ],
    },
    true,
  );

  push(
    {
      girth: "calf",
      variable: "calfcircumference",
      because:
        "ANSUR's is 'the maximum horizontal circumference of the right calf'. Our site is at the " +
        "belly of the calf, which is where that maximum is.",
      caveats: [
        "ANSUR's is a MAXIMUM located by the measurer; ours is at a fixed fraction along the tibia, " +
          "so ours can only be at or below the true maximum on our own mesh.",
        "ANSUR's is horizontal; ours is perpendicular to the tibia.",
      ],
    },
    true,
  );

  push(
    {
      girth: "neck",
      variable: null,
      because:
        "There is no ANSUR II neck circumference at this level, and `landmarks.ts` already says so in " +
        "the site's own declaration: ours is mid-cervical, ABOVE the thyroid cartilage and clear of " +
        "the trapezius. ANSUR publishes two neck girths and both are lower — NECK CIRCUMFERENCE is " +
        "'at the level of the infrathyroid landmark (Adam's apple)' and NECK CIRCUMFERENCE, BASE is " +
        "lower still. The neck widens sharply downward into the shoulders, so matching to either " +
        "would report a large 'error' that is entirely a difference of site.",
      nearest: {
        variable: "neckcircumference",
        expect: "below",
        because:
          "ANSUR's site is below ours and the neck widens downward, so our value must be smaller. " +
          "This is the check that our site is where it claims to be rather than mis-sited upward or " +
          "downward by a lot.",
      },
    },
    false,
  );

  push(
    {
      girth: "upper_arm",
      variable: null,
      because:
        "ANSUR II's only upper-arm girth is BICEPS CIRCUMFERENCE, FLEXED, and the protocol is a " +
        "different PHYSICAL STATE rather than a different place: 'the elbow flexed 90°, the fist " +
        "clenched, and the participant exerts MAXIMUM EFFORT in contracting the biceps brachii'. Our " +
        "surface is a relaxed rest pose. A relaxed upper arm and a maximally contracted one are not " +
        "the same measurement of the same body, and ANSUR II publishes no relaxed counterpart.",
      nearest: {
        variable: "bicepscircumferenceflexed",
        expect: "below",
        because:
          "Contracting the biceps can only add girth at the mid-humerus, so a relaxed arm on an " +
          "otherwise comparable body must read below the flexed value.",
      },
    },
    true,
  );

  push(
    {
      girth: "forearm",
      variable: null,
      because:
        "Same reason as `upper_arm`, and the site differs too. ANSUR's FOREARM CIRCUMFERENCE, FLEXED " +
        "is taken with 'the elbow flexed 90° and the fist TIGHTLY CLENCHED', across the crease at the " +
        "elbow — more proximal than our site, and in a contracted state our mesh is not in.",
      nearest: {
        variable: "forearmcircumferenceflexed",
        expect: "below",
        because:
          "Clenching the fist and flexing the elbow can only add girth to the proximal forearm, and " +
          "ANSUR's site is the more proximal of the two, so ours must read below it.",
      },
    },
    true,
  );

  return out;
})();

// -------------------------------------------------------------------------------------------------
// Lookup
// -------------------------------------------------------------------------------------------------

const BY_ID = new Map<string, Ansur2Variable>(ANSUR2_VARIABLES.map((v) => [v.id, v]));

/** One ANSUR II variable, or a named error. Never a silent `undefined`. */
export function ansur2Variable(id: string): Ansur2Variable {
  const v = BY_ID.get(id);
  if (!v) throw new Error(`no ANSUR II variable ${JSON.stringify(id)}`);
  return v;
}

export function ansur2Stats(id: string, sex: Ansur2Sex): Ansur2SexStats {
  return ansur2Variable(id)[sex];
}

export interface Ansur2Percentile {
  /**
   * Where the value falls, interpolated LINEARLY between the two published percentile levels that
   * bracket it. `null` when it falls outside the published table entirely — which the table cannot
   * resolve and this must not invent.
   */
  readonly percentile: number | null;
  /** Set when {@link percentile} is null, saying which end it went off. */
  readonly beyond: "below-1st" | "above-99th" | null;
  /** The published levels bracketing the value, for a reader who wants the raw table entry. */
  readonly bracket: readonly [number, number] | null;
}

/**
 * Where `mm` falls in a variable's published percentile table.
 *
 * Interpolation is linear between adjacent PUBLISHED levels — never a normal approximation. These
 * distributions are right-skewed (waist circumference has a 1,379 mm maximum against a 941 mm mean),
 * so a Gaussian percentile would be confidently wrong in exactly the tails that matter.
 */
export function ansur2Percentile(id: string, sex: Ansur2Sex, mm: number): Ansur2Percentile {
  const p = ansur2Stats(id, sex).percentilesMm;
  const levels = ANSUR2_PERCENTILE_LEVELS;
  if (mm < p[0]!) return { percentile: null, beyond: "below-1st", bracket: null };
  if (mm > p[p.length - 1]!) return { percentile: null, beyond: "above-99th", bracket: null };
  for (let i = 0; i + 1 < p.length; i++) {
    const lo = p[i]!;
    const hi = p[i + 1]!;
    if (mm > hi) continue;
    // Published percentiles are printed to 0.1 mm and can repeat (two adjacent levels with the same
    // value). A zero-width bracket has no interpolant, so it reports its own lower level.
    const t = hi === lo ? 0 : (mm - lo) / (hi - lo);
    return {
      percentile: levels[i]! + t * (levels[i + 1]! - levels[i]!),
      beyond: null,
      bracket: [levels[i]!, levels[i + 1]!],
    };
  }
  return { percentile: 99, beyond: null, bracket: [99, 99] };
}

// -------------------------------------------------------------------------------------------------
// The harness
// -------------------------------------------------------------------------------------------------

/**
 * What a scored girth is relative to the survey.
 *
 * `outside-observed-range` is the strong signal and it is deliberately NOT called "impossible":
 * ANSUR II's minimum is the minimum of 6,068 fitness-selected soldiers, not a bound on humanity. It
 * means either the measurement is wrong or the body is unusual for THIS population, and the harness
 * cannot tell which on its own. It is still worth failing on, because for the one use case where a
 * girth is load-bearing — fitting a garment or a harness — a body outside the range of every measured
 * adult is worth knowing about whichever cause it has.
 */
export type Ansur2Verdict = "in-range" | "extreme" | "outside-observed-range" | "unmatched";

export interface GirthScore {
  /** The `GIRTH_SITES` id. */
  readonly girth: string;
  readonly measuredMm: number;
  /** The joined variable, or null for a site declared unmatched. */
  readonly variable: string | null;
  readonly verdict: Ansur2Verdict;
  /** Everything below is null for an unmatched site. */
  readonly reference: Ansur2SexStats | null;
  readonly deltaMm: number | null;
  /** Difference as a share of the published mean. */
  readonly deltaPct: number | null;
  /** Difference in published standard deviations. */
  readonly z: number | null;
  readonly percentile: Ansur2Percentile | null;
  /** For an unmatched site: whether its declared directional expectation held. */
  readonly directional: {
    readonly variable: string;
    readonly expect: "below" | "above";
    readonly referenceMeanMm: number;
    readonly held: boolean;
  } | null;
  readonly caveats: readonly string[];
}

const JOIN_BY_GIRTH = new Map<string, GirthAnsurJoin>(GIRTH_ANSUR_JOIN.map((r) => [r.girth, r]));

/**
 * Score every girth of a body against ANSUR II.
 *
 * `girths` is `bodyGirths()`'s output. Every site must be present and every site must have a join
 * row — a girth this file has never reviewed is an error rather than a skipped row, because a
 * silently-skipped site is how a validation table stops covering what it claims to.
 */
export function scoreGirths(girths: readonly Girth[], sex: Ansur2Sex): GirthScore[] {
  if (girths.length !== GIRTH_SITES.length)
    throw new Error(`expected ${GIRTH_SITES.length} girths, got ${girths.length}`);

  return girths.map((g) => {
    const row = JOIN_BY_GIRTH.get(g.id);
    if (!row) throw new Error(`girth ${g.id} has no ANSUR II join row`);
    const mm = g.circumferenceMm;

    if (row.variable === null) {
      const ref = ansur2Stats(row.nearest.variable, sex);
      return {
        girth: g.id,
        measuredMm: mm,
        variable: null,
        verdict: "unmatched" as const,
        reference: null,
        deltaMm: null,
        deltaPct: null,
        z: null,
        percentile: null,
        directional: {
          variable: row.nearest.variable,
          expect: row.nearest.expect,
          referenceMeanMm: ref.meanMm,
          held: row.nearest.expect === "below" ? mm < ref.meanMm : mm > ref.meanMm,
        },
        caveats: [],
      };
    }

    const ref = ansur2Stats(row.variable, sex);
    const percentile = ansur2Percentile(row.variable, sex, mm);
    const outside = mm < ref.minMm || mm > ref.maxMm;
    return {
      girth: g.id,
      measuredMm: mm,
      variable: row.variable,
      verdict: outside
        ? ("outside-observed-range" as const)
        : percentile.beyond !== null
          ? ("extreme" as const)
          : ("in-range" as const),
      reference: ref,
      deltaMm: mm - ref.meanMm,
      deltaPct: ((mm - ref.meanMm) / ref.meanMm) * 100,
      z: (mm - ref.meanMm) / ref.sdMm,
      percentile,
      directional: null,
      caveats: row.caveats,
    };
  });
}

/** A fixed-width table of a scored body — what a reader actually wants out of the harness. */
export function formatGirthScores(scores: readonly GirthScore[], sex: Ansur2Sex): string {
  const head =
    `girth vs ANSUR II ${sex} (n=${ANSUR2_VARIABLES[0]![sex].n})\n` +
    `${"site".padEnd(13)}${"ours".padStart(8)}${"ANSUR mean".padStart(12)}` +
    `${"Δmm".padStart(8)}${"Δ%".padStart(8)}${"z".padStart(7)}${"pct".padStart(8)}  verdict`;
  const rows = scores.map((s) => {
    const num = (v: number | null, d: number, w: number): string =>
      v === null ? "—".padStart(w) : v.toFixed(d).padStart(w);
    const pct =
      s.percentile === null
        ? "—"
        : s.percentile.beyond !== null
          ? s.percentile.beyond
          : s.percentile.percentile!.toFixed(1);
    return (
      s.girth.padEnd(13) +
      s.measuredMm.toFixed(1).padStart(8) +
      num(s.reference?.meanMm ?? null, 1, 12) +
      num(s.deltaMm, 1, 8) +
      num(s.deltaPct, 1, 8) +
      num(s.z, 2, 7) +
      pct.padStart(8) +
      "  " +
      s.verdict +
      (s.directional
        ? ` (${s.directional.expect} ${s.directional.variable}: ${s.directional.held ? "held" : "FAILED"})`
        : "")
    );
  });
  return [head, ...rows].join("\n");
}

// -------------------------------------------------------------------------------------------------
// The gap
// -------------------------------------------------------------------------------------------------

/**
 * WHAT THIS VALIDATION DOES NOT COVER — stated here, in the code, rather than in a commit message.
 *
 * ANSUR II is a census of **US Army personnel**: 6,068 soldiers of the Active Duty, Reserve and
 * National Guard, measured in 2012. It is a validation anchor because its PROTOCOLS are rigorous and
 * published. It is not a model of humanity, and the reasons are structural rather than incidental:
 *
 *   - **No children and no elderly.** Participants are roughly 17-58. Every growth and every ageing
 *     effect on body form is outside the sample entirely, so a body built at a child or elderly age
 *     has NOTHING here to be checked against — not a wide band, nothing.
 *   - **No disabled bodies**, and none with the body forms that medical retention standards exclude.
 *   - **Fitness-selected.** Army body-composition standards shape the BMI distribution directly. The
 *     upper tail of the weight axis is cut off by policy, not by biology.
 *   - **Sex-imbalanced** — 4,082 men to 1,986 women, and the two are published as separate databases
 *     with no pooled table.
 *   - **US-specific ancestry mix**, and one that reflects who enlists rather than any population.
 *   - **One country, one institution, one year.**
 *
 * It keeps getting used past this remit for a reason that has nothing to do with fitness for purpose:
 * it is free and cleared for unlimited public release, while the civilian surveys that would answer
 * question (2) — CAESAR, NHANES, the national surveys — are licensed, paid, or access-restricted.
 * "The available data" is not "the right data", and a validation that quietly substitutes one for the
 * other inherits US Army selection as if it were human variation.
 *
 * So: a girth that scores well here has been shown to COMPUTE CORRECTLY against a well-documented
 * protocol. It has not been shown to be right for a child, an elderly person, a disabled person, or
 * anyone outside a 2012 US Army selection window — and no combination of numbers in this file can
 * show that. Answering (2) needs a different dataset, and acquiring one is the open work.
 */
export const ANSUR2_COVERAGE_GAP = {
  validates: [
    "that a girth site computes the circumference its protocol describes, at millimetre resolution",
    "against 6,068 adults measured by trained measurers to a published, reproducible method",
    "stratified by sex, with the survey's own mean, SD, min, max and 25 percentiles per variable",
  ],
  saysNothingAbout: [
    "children — the sample starts at ~17",
    "elderly bodies — the sample ends at ~58",
    "disabled bodies, and body forms excluded by medical retention standards",
    "the upper weight tail, which Army body-composition standards truncate by policy",
    "non-US populations, and any ancestry mix other than that of US Army enlistment",
    "whether our bodies SPAN human variation — this is question (2) and ANSUR II cannot answer it",
  ],
  /** What would answer question (2), and why none of it is wired in. */
  wouldNeed: [
    "CAESAR (civilian, 3 countries) — licensed and paid",
    "NHANES (US civilian, all ages, includes children and elderly) — public, but a different protocol " +
      "set that would need its own join",
    "national civilian surveys (SizeUK, SizeGermany, and the rest) — licensed",
  ],
} as const;
