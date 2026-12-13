/**
 * PARASITIC EXTRACTION — the R, L and C the board itself adds, computed from the copper that is
 * actually drawn and the cross-section it is actually built on.
 *
 * ── WHY THIS IS THE POINT ───────────────────────────────────────────────────────────────────────────
 *
 * A SPICE deck exported from a schematic simulates the circuit somebody DREW. The circuit that gets
 * BUILT also contains every track's resistance and inductance, every via's inductance, the capacitance
 * from each track to the plane under it, and the mutual coupling between neighbours. Those are not
 * second-order corrections at the frequencies real designs run at — a 1 nH via is 6 Ω at 1 GHz, and
 * crosstalk between two parallel traces is the reason boards fail after they simulate perfectly.
 *
 * The platform has the geometry: the conductors carry the real runs, arcs and barrels, and `LayerStack`
 * carries the real cross-section. Extracting parasitics from them and handing them to the circuit
 * kernel is the difference between simulating a schematic and simulating a board. It is also the
 * concrete, useful form of circuit/field unification — the field answer is precomputed into lumped
 * elements, which is exactly right while the board is electrically small.
 *
 * ── EVERY NUMBER STATES WHERE IT CAME FROM ──────────────────────────────────────────────────────────
 *
 * `LayerStack` is deliberately value-free: no default Dk, no assumed 1 oz copper, and
 * `layerElevations` refuses rather than inventing. That law is right and this module keeps it. A stack
 * that does not state a copper thickness cannot be extracted from, and this REFUSES — naming the layer
 * and the missing field — rather than substituting a plausible 35 µm.
 *
 * Where a number genuinely must be assumed to proceed, the caller states it in {@link Assumptions} and
 * the assumption is recorded in the result's {@link Provenance}. An extracted inductance that silently
 * depended on a guessed dielectric constant is worse than no extraction, because it arrives with the
 * authority of a computation.
 *
 * ── WHAT THIS MODEL IS, AND WHAT IT IS NOT ──────────────────────────────────────────────────────────
 *
 * Closed-form quasi-static formulas for canonical cross-sections — Hammerstad–Jensen microstrip,
 * the standard stripline form, partial self-inductance of a rectangular bar, the usual via barrel.
 * They are accurate to roughly a percent for geometries inside their stated validity windows and are
 * what every signal-integrity rule of thumb is built on.
 *
 * They are NOT a field solve. They assume a uniform reference plane directly beneath, straight
 * conductors of constant width, no proximity effect between more than two conductors, no discontinuity
 * modelling at bends, pads or plane splits, and no radiation. A board with a split plane under a fast
 * edge is the classic case where this model is confidently wrong and only a 3-D solver is right — the
 * `unmodelled` list on each result is where such a thing gets said rather than implied.
 *
 * PURE: arithmetic only. No DOM, no IO. Deterministic.
 */

import type { LayerStack, StackLayer } from "../../model/layer-stack";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import { UNIT_MM, stackLayer } from "../../model/layer-stack";
import {
  preconditionWindow,
  requirePrecondition,
  type Precondition,
  type PreconditionClause,
  type PreconditionFacts,
} from "@commandagi/3d-core/precondition";
import { COPPER_CONDUCTIVITY_S_PER_M } from "@commandagi/3d-core/materials";

// ── Physical constants ──────────────────────────────────────────────────────────────────────────────

/** Vacuum permeability, H/m. Exact by the pre-2019 SI definition and still the working value. */
export const MU0 = 4 * Math.PI * 1e-7;
/** Vacuum permittivity, F/m. */
export const EPS0 = 8.854_187_8128e-12;
/** Speed of light in vacuum, m/s. Exact by SI definition. */
export const C0 = 299_792_458;
/**
 * Copper resistivity at 20 °C, Ω·m — DERIVED from the one conductivity the tree declares.
 *
 * It was `1.68e-8`, the CRC figure for pure annealed bar stock, declared here independently of
 * `COPPER_CONDUCTIVITY_S_PER_M = 5.8e7` (IEC 60028 100 % IACS) — the number
 * `model/conductor-lowering.ts` STAMPS on every conductor whose cross-section states none, which is
 * every real board (KiCad's stackup format carries no conductivity). So a lowered trace DECLARED
 * σ = 5.8e7 while `extractTrack`, reading the same stack, fell back to σ = 5.952e7: two accounts of
 * one constant, 2.6 % apart, inside one conductor. Measured on a 10 mm × 0.25 mm × 0.035 mm run —
 * 0.019200 Ω computed against 0.019704 Ω from the conductor's own declaration.
 *
 * IACS is the surviving one. Finished plated foil is not bar stock, and 100 % IACS is what a board
 * house quotes; the declaration carries the IEC 60028 anchor and a test that derives it from the
 * published `1/58 Ω·mm²/m` rather than from the constant.
 */
export const RHO_COPPER_20C = 1 / COPPER_CONDUCTIVITY_S_PER_M;
/** Copper's temperature coefficient of resistivity, per K. */
export const ALPHA_COPPER = 3.93e-3;

/**
 * Thickness of one ounce of copper spread over a square foot, in metres.
 *
 * DERIVED rather than quoted: 1 oz avoirdupois = 28.349523125 g exactly, 1 ft² = 929.0304 cm² exactly,
 * copper density 8.96 g/cm³ ⇒ 34.06 µm. The number the industry quotes is 1.37 mil = 34.8 µm, which is
 * the same figure with plating allowance folded in. Both are stated because a reader who finds 34.06
 * where they expected 34.8 needs to know it is a definition difference and not an error.
 */
export const OZ_COPPER_METRES = 28.349523125 / (8.96 * 929.0304) / 100;

/** Copper resistivity at a temperature, Ω·m. Linear model, valid over ordinary board temperatures. */
export function copperResistivity(temperatureC = 20): number {
  return RHO_COPPER_20C * (1 + ALPHA_COPPER * (temperatureC - 20));
}

/**
 * Skin depth in a conductor at a frequency, metres: δ = √(ρ/(π f µ)).
 *
 * The single most useful number in this file. Copper at 1 MHz is 65 µm — thicker than any PCB foil, so
 * the track is fully used. At 1 GHz it is 2.1 µm, an order of magnitude thinner than 1 oz copper, so
 * the DC resistance is off by that ratio and every loss estimate built on it is wrong.
 */
export function skinDepth(frequencyHz: number, resistivity = RHO_COPPER_20C, muR = 1): number {
  if (!(frequencyHz > 0))
    throw new Error(`skin depth needs a positive frequency, got ${frequencyHz}`);
  return Math.sqrt(resistivity / (Math.PI * frequencyHz * MU0 * muR));
}

// ── Provenance ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Numbers the caller supplies because the stack does not state them.
 *
 * Every field is optional and every one that is USED is recorded in the result. Absent means the
 * extraction refuses rather than guessing — which is the same law `layerElevations` already follows,
 * and the reason a board file that carries no cross-section produces an error instead of a number.
 */
export interface Assumptions {
  /** Metres of copper per oz/ft², when a layer states a weight but not a thickness. */
  ozToMetres?: number;
  /** Relative permittivity, when the dielectric names no `dk`. */
  dk?: number;
  /** Conductor temperature, °C. Defaults to 20 and is always recorded. */
  temperatureC?: number;
  /** Conductor resistivity, Ω·m, when the material states no `conductivity`. */
  resistivity?: number;
}

/** What an extracted value was computed from, so a number can be argued with. */
export interface Provenance {
  /** The closed form used, by name, so it can be looked up and checked. */
  formula: string;
  /** Every {@link Assumptions} field this value actually depended on, with its value. */
  assumed: Record<string, number>;
  /** Facts read from the stack or the geometry. */
  measured: Record<string, number>;
  /** Effects this formula does NOT capture. Never empty — every closed form omits something. */
  unmodelled: string[];
  /**
   * THE PRECONDITION THIS RESULT SATISFIED — the method it belongs to, the window rendered from the
   * clause list that refuses, and every clause id that was checked.
   *
   * It used to be `{ window, holds: true }` with `holds` written as a LITERAL, which made the one test
   * that asserted it unable to fail for any input: a returned value is by construction a value whose
   * window was met, because the alternative is a throw. A boolean that can only be `true` is not
   * provenance, it is decoration. The CLAUSE IDS are the thing a reader with the number in hand can
   * actually use, and they cannot drift from the list that refuses because they are read off it.
   */
  validity: { method: string; window: string; clauses: readonly string[] };
}

/** A frequency-dependent extracted element. */
export interface Extracted {
  /** Series resistance, Ω. */
  resistanceOhm: number;
  /** Series inductance, H. */
  inductanceH: number;
  /** Shunt capacitance to the reference plane, F. Zero when there is no plane. */
  capacitanceF: number;
  /**
   * Height above the reference plane, metres, or undefined for a via.
   *
   * Reported for the same reason as {@link Extracted.epsEff}: it was solved for here, out of the
   * stack, and the coupling between two tracks is a function of it. Recomputing it in the caller is
   * how the two come to disagree about which layers lie between a track and its plane.
   */
  heightM?: number;
  /**
   * The EFFECTIVE permittivity the wave on this line actually sees, or undefined for a via.
   *
   * On the surface of a board a microstrip's field is partly in the laminate and partly in air, so it
   * is neither `epsR` nor 1 — and it is the number the coupling between two coplanar tracks is a
   * function of. It is reported rather than recomputed by the caller because it was already solved for
   * here, and solving it twice from the same stack is how the two come to disagree.
   */
  epsEff?: number;
  provenance: Provenance;
}

function requireNumber(v: number | undefined, what: string): number {
  if (v === undefined || !Number.isFinite(v)) {
    throw new Error(
      `parasitic extraction needs ${what}, and the stack does not state it. LayerStack carries no ` +
        `default values on purpose — supply it through Assumptions so the number is recorded as ` +
        `something a person asserted rather than something this module invented.`,
    );
  }
  return v;
}

/** A conductor layer's finished thickness in METRES, from `thickness` or from `copperWeightOz`. */
export function conductorThicknessM(
  layer: StackLayer,
  stack: LayerStack,
  a: Assumptions = {},
): number {
  if (layer.thickness !== undefined) return layer.thickness * UNIT_MM[stack.units] * 1e-3;
  if (layer.copperWeightOz !== undefined) {
    const perOz = a.ozToMetres;
    if (perOz === undefined) {
      throw new Error(
        `layer "${layer.name}" states ${layer.copperWeightOz} oz/ft² but no thickness, and the oz→m ` +
          `conversion depends on the plating process — supply Assumptions.ozToMetres (the geometric ` +
          `value is ${(OZ_COPPER_METRES * 1e6).toFixed(2)} µm; the industry nominal is 34.8 µm).`,
      );
    }
    return layer.copperWeightOz * perOz;
  }
  throw new Error(`layer "${layer.name}" states neither a thickness nor a copper weight`);
}

// ── Resistance ──────────────────────────────────────────────────────────────────────────────────────

/**
 * DC resistance of a straight track: R = ρL/(W·t).
 *
 * The one formula in this file with no approximation in it at all.
 */
export function trackResistanceDc(
  lengthM: number,
  widthM: number,
  thicknessM: number,
  resistivity = RHO_COPPER_20C,
): number {
  if (!(lengthM > 0) || !(widthM > 0) || !(thicknessM > 0)) {
    throw new Error(`track resistance needs positive length, width and thickness`);
  }
  return (resistivity * lengthM) / (widthM * thicknessM);
}

/**
 * AC resistance including the skin effect.
 *
 * Below the frequency where the skin depth exceeds half the thickness the current fills the conductor
 * and R is the DC value; above it the current crowds into a shell of depth δ around the perimeter.
 * The crossover is smoothed as √(R_dc² + R_skin²), which is the standard engineering interpolation —
 * a hard switch produces a discontinuity in every loss curve at one arbitrary frequency, which looks
 * like a resonance.
 *
 * Proximity effect is NOT included: a return current in a nearby plane crowds the track's current to
 * the face nearest the plane, which raises R further. That is named in `unmodelled` rather than
 * folded in with a fudge factor.
 */
export function trackResistanceAc(
  lengthM: number,
  widthM: number,
  thicknessM: number,
  frequencyHz: number,
  resistivity = RHO_COPPER_20C,
): number {
  const rdc = trackResistanceDc(lengthM, widthM, thicknessM, resistivity);
  if (frequencyHz <= 0) return rdc;
  const area = widthM * thicknessM;
  const d = skinDepth(frequencyHz, resistivity);
  // A shell of depth δ around the rectangle's perimeter, less the four corners the perimeter form
  // double-counts.
  const shell = 2 * d * (widthM + thicknessM) - 4 * d * d;
  // Capped at the FULL cross-section, which is what makes this reduce to DC exactly rather than
  // approximately: once δ exceeds the conductor the whole conductor carries current and there is
  // nothing left to interpolate. A negative shell area means δ is enormous and is the same case.
  //
  // No blending formula is used, and the first version's was WRONG: it returned 1.29·R_dc where the
  // two agreed, because `sqrt(a²+a²)/√2 + a(1−1/√2)` is not `a`. A smooth blend between two quantities
  // that are equal in the limit has nothing to smooth, and adding one manufactured a 29% error at
  // every frequency below the skin frequency — the whole range where the answer was already exact.
  const effective = shell <= 0 || shell >= area ? area : shell;
  return (resistivity * lengthM) / effective;
}

// ── Inductance ──────────────────────────────────────────────────────────────────────────────────────

/**
 * PARTIAL self-inductance of a straight rectangular conductor, henries.
 *
 * L = (µ0/2π)·l·[ln(2l/(w+t)) + 0.5 + 0.2235(w+t)/l]
 *
 * "Partial" is the load-bearing word. Inductance is a property of a LOOP, not of a wire, and this is
 * the wire's share of whatever loop it ends up in — Ruehli's partial-element decomposition. It is the
 * right quantity to hand a circuit simulator, because the return path is another element that will
 * contribute its own partial inductance and their mutual term.
 *
 * A designer who reads this number as "the inductance of my trace" and forgets the return path will
 * be wrong by whatever the mutual term is, which for a track over a close plane is most of it.
 */
export function partialSelfInductance(lengthM: number, widthM: number, thicknessM: number): number {
  if (!(lengthM > 0) || !(widthM > 0) || !(thicknessM > 0)) {
    throw new Error(`partial inductance needs positive length, width and thickness`);
  }
  const wt = widthM + thicknessM;
  return (
    (MU0 / (2 * Math.PI)) * lengthM * (Math.log((2 * lengthM) / wt) + 0.5 + (0.2235 * wt) / lengthM)
  );
}

/**
 * Mutual inductance between two parallel conductors of equal length at centre spacing `d`.
 *
 * M = (µ0/2π)·l·[ln(2l/d) − 1 + d/l]
 *
 * This is where crosstalk comes from, and the reason it is here rather than in a rule of thumb: it
 * falls only LOGARITHMICALLY with spacing, so doubling the gap between two traces buys far less
 * isolation than intuition suggests.
 */
export function mutualInductance(lengthM: number, spacingM: number): number {
  if (!(lengthM > 0) || !(spacingM > 0))
    throw new Error(`mutual inductance needs positive length and spacing`);
  return (
    (MU0 / (2 * Math.PI)) * lengthM * (Math.log((2 * lengthM) / spacingM) - 1 + spacingM / lengthM)
  );
}

/**
 * Mutual LOOP inductance between two conductors at height `h` over a ground plane, at centre spacing
 * `d`: M = (µ0/4π)·l·ln(1 + (2h/d)²).
 *
 * ── THIS IS NOT {@link mutualInductance}, AND SUBSTITUTING ONE FOR THE OTHER GIVES k > 1 ────────────
 *
 * The filament formula above is the mutual between two isolated wires — no return path, no plane. On a
 * board there is a plane, the return current flows in it directly under each trace, and the two return
 * currents largely cancel the coupling the outbound currents create. Ignoring that overstates the
 * mutual term by roughly the ratio ln(2l/d) : ln(2h/d), which for a 50 mm run at 0.5 mm spacing over a
 * 0.2 mm dielectric is a factor of about eleven.
 *
 * That is not a tolerable error, and it does not present as one: the SELF inductance a microstrip
 * extraction reports is a LOOP inductance (trace plus its return), so pairing it with a filament mutual
 * compares two quantities defined against different return paths. The coupling coefficient comes out
 * ABOVE ONE — measured at 2.04 for two 0.2 mm tracks 0.5 mm apart on a 0.2 mm laminate, and 2.47 at a
 * spacing so tight the tracks would touch — which is physically impossible and would make the
 * inductance matrix indefinite. The `|k| < 1` check in coupled-lines.ts
 * is what caught it, and it is the reason that check is a refusal rather than a clamp.
 *
 * ── WHERE THE FORM COMES FROM ───────────────────────────────────────────────────────────────────────
 *
 * Images. A conductor at height h over a perfect plane is equivalent to the conductor plus an image
 * carrying the opposite current at −h. The mutual between loop 1 and loop 2 is then the mutual to the
 * real conductor minus the mutual to its image:
 *
 *     M/l = (µ0/2π)·[ln(1/d) − ln(1/√(d² + 4h²))] = (µ0/4π)·ln(1 + (2h/d)²)
 *
 * Both limits are built in rather than arranged, which is the reason to derive it this way. As d → ∞
 * the coupling goes to ZERO — the plane shields completely — where the filament formula falls only
 * logarithmically and never reaches zero at all. As d → 0 it becomes (µ0/2π)·ln(2h/d), the coupling of
 * a wire to another wire's image, which is the tightly-coupled limit.
 *
 * `d` is CENTRE-TO-CENTRE. The coupling capacitance takes the edge-to-edge GAP instead, and the two
 * differ by a track width — a distinction that changes the answer by tens of percent on fine pitch.
 */
export function mutualInductanceOverPlane(
  lengthM: number,
  spacingM: number,
  heightM: number,
): number {
  if (!(lengthM > 0)) throw new Error(`mutual inductance needs a positive length`);
  if (!(spacingM > 0)) throw new Error(`mutual inductance needs a positive centre spacing`);
  if (!(heightM > 0))
    throw new Error(
      `mutual inductance over a plane needs the height above that plane — without it the return ` +
        `current has no path and the answer is the free-space filament value, which is an order of ` +
        `magnitude too large and yields a coupling coefficient above one`,
    );
  const ratio = (2 * heightM) / spacingM;
  return (MU0 / (4 * Math.PI)) * lengthM * Math.log(1 + ratio * ratio);
}

/**
 * Inductance of a cylindrical via barrel: L = (µ0/2π)·h·[ln(4h/d) + 1].
 *
 * A 1.6 mm through-via of 0.3 mm drill is about 1.3 nH — which is 8 Ω of reactance at 1 GHz, in
 * series with a signal, from a feature nobody drew as a component. This is the single most commonly
 * ignored parasitic on a fast board.
 */
export function viaInductance(heightM: number, drillDiameterM: number): number {
  if (!(heightM > 0) || !(drillDiameterM > 0))
    throw new Error(`via inductance needs positive height and drill`);
  return (MU0 / (2 * Math.PI)) * heightM * (Math.log((4 * heightM) / drillDiameterM) + 1);
}

// ── What a closed form REQUIRES before it may answer ────────────────────────────────────────────────

/**
 * THE PRECONDITIONS, DECLARED — and this is the correction the whole arc turns on.
 *
 * The brief for this work said the file applied Hammerstad-Jensen "to whatever it was handed", with "no
 * precondition test at all". That is not what was here. `extractTrack` ALREADY COMPUTED the window and
 * recorded it:
 *
 *     validity: { note: "0.05 <= W/h <= 20 and epsR <= 16 (Hammerstad-Jensen)",
 *                 holds: u >= 0.05 && u <= 20 && dk <= 16 }
 *
 * and `extractVia` did the same for `h > 2d`. It was RETURNED AND NEVER READ. Nothing threw, nothing
 * warned, and the one test that touched `holds` asserted it was `true` for an in-window geometry — so
 * no test anywhere handed it an out-of-window one. The file was precondition-INERT, not
 * precondition-free, and that is a worse state than the brief described: someone had already worked out
 * what had to be true, and the work sat there being provenance.
 *
 * Meanwhile `microstrip()` and `stripline()` themselves checked NOTHING. Hand them u = 1000 or
 * epsR = 50 and they returned a plausible number.
 *
 * So this is not a new predicate. It is the existing one, moved from a field nobody reads to a
 * declaration that REFUSES — and the same declaration is what renders the window a result records, so
 * the two can no longer drift.
 *
 * ── The layering, and why it is two lists and not one ───────────────────────────────────────────────
 *
 * A FIT clause is decidable from the closed form's OWN ARGUMENTS, so the closed form checks it and
 * every caller inherits the check. A CROSS-SECTION clause is about the situation the conductor is in —
 * whether there is a return plane, whether the conductors are coplanar, whether the run is short
 * against a wavelength — which no function taking `(w, h, epsR)` can see. Those are checked where the
 * geometry is, in the extraction.
 *
 * ── And this is the seam a distortion field plugs into ──────────────────────────────────────────────
 *
 * The eventual rule for non-planar interconnect is *unwrap isometric AND a single flat face AND a
 * return plane at fixed height ⇒ the planar closed form is admissible; anything else ⇒ refused naming
 * the clause*. That needs NO new mechanism here: it supplies `coplanar` and `referencePlaneContinuous`
 * from a measurement instead of from the type, under the same names, and the clause list is unchanged.
 * A track that is a 3D curve on a moulded surface is not a microstrip, and this is where it will be
 * told so rather than being handed a cross-section it does not have.
 */

/** {@link microstrip}'s published fit window — decidable from its own arguments. */
export const MICROSTRIP_FIT: Precondition = [
  {
    id: "w-over-h",
    requires: "0.05 <= W/h <= 20 (Hammerstad-Jensen)",
    reads: ["widthOverHeight"],
    holds: (f) => {
      const u = f.widthOverHeight as number;
      return (u >= 0.05 && u <= 20) || `W/h is ${u}`;
    },
  },
  {
    id: "eps-r",
    requires: "1 <= epsR <= 16 (Hammerstad-Jensen)",
    reads: ["epsR"],
    holds: (f) => {
      const e = f.epsR as number;
      return (e >= 1 && e <= 16) || `epsR is ${e}`;
    },
  },
];

/**
 * {@link stripline}'s published window — and it was computed NOWHERE until now.
 *
 * The docblock has said "Valid for W/(b - t) < 0.35 and t/b < 0.25" since the function was written and
 * nothing ever evaluated it, which is a weaker state than microstrip's: microstrip at least recorded
 * its window as provenance. The first thing this clause did on being switched on was refuse this
 * package's own stripline test fixture, which sat at W/(b - t) = 0.43 — outside the form's own window,
 * asserting numbers from it, for as long as the file has existed.
 */
export const STRIPLINE_FIT: Precondition = [
  {
    id: "w-over-b-minus-t",
    requires: "W/(b - t) < 0.35 — the NARROW-stripline form",
    reads: ["widthOverGap"],
    holds: (f) => {
      const r = f.widthOverGap as number;
      return (
        r < 0.35 ||
        `W/(b - t) is ${r}. Above 0.35 the wide-strip form applies instead, and this one is not it`
      );
    },
  },
  {
    id: "t-over-b",
    requires: "t/b < 0.25",
    reads: ["thicknessOverSeparation"],
    holds: (f) => {
      const r = f.thicknessOverSeparation as number;
      return r < 0.25 || `t/b is ${r}`;
    },
  },
  {
    id: "eps-r",
    requires: "epsR >= 1",
    reads: ["epsR"],
    holds: (f) => ((f.epsR as number) >= 1 ? true : `epsR is ${f.epsR}`),
  },
];

/**
 * What a PLANAR closed form needs of the situation, as opposed to of its own arguments.
 *
 * `electricallyShort` is the clause the file's provenance never had and needed most. Every formula here
 * is QUASI-STATIC: it returns R, L and C per metre, which is a lumped description, and a lumped
 * description of a conductor that is an appreciable fraction of a wavelength long is not a coarser
 * answer — it is the wrong kind of answer. The textbook criterion is l < lambda/10, and it is quoted
 * rather than tuned. `lowering.ts` already names the adjacent hazard in prose: `extractTrack` freezes a
 * trace at ONE frequency and a sweep then runs it across many, so the extraction frequency is the one
 * this clause has to be decided at.
 */
/**
 * THE LUMPED-ELEMENT CRITERION, on its own — because it is not a planar fact, it is a LUMPED one.
 *
 * It sits inside {@link PLANAR_CROSS_SECTION} because a planar closed form is one way of producing a
 * lumped description. It is not the only one: `model/circuit-kernel.ts` registers a modified-nodal-
 * analysis kernel whose whole premise is that the network IS lumped, and its precondition is exactly
 * this clause and nothing else — the other two members below are about the cross-section a closed form
 * integrates over, which a netlist does not have.
 *
 * ONE OBJECT, both places. The window a lumped EXTRACTION records as provenance and the window that
 * refuses a lumped SOLVE are then the same text and the same predicate, and cannot drift.
 */
export const ELECTRICALLY_SHORT: PreconditionClause = {
  id: "electrically-short",
  requires: "length < lambda/10 at the extraction frequency (the lumped-element criterion)",
  reads: ["electricalLength"],
  holds: (f) => {
    const n = f.electricalLength as number;
    return (
      n <= 0.1 ||
      `the run is ${n.toFixed(3)} wavelengths long at the extraction frequency. A lumped R/L/C is ` +
        `not a coarser model of a distributed line, it is a different one`
    );
  },
};

export const PLANAR_CROSS_SECTION: Precondition = [
  {
    id: "reference-plane",
    requires: "a continuous return plane runs under the whole conductor (no split, no void)",
    reads: ["referencePlaneContinuous"],
    holds: (f) =>
      f.referencePlaneContinuous === true ||
      "the caller states the return plane is split or voided under this run, which is the single most " +
        "common cause of a planar extraction being confidently wrong",
  },
  {
    id: "coplanar",
    requires: "the conductor lies in ONE plane, at a fixed height above that return plane",
    reads: ["coplanar"],
    holds: (f) =>
      f.coplanar === true ||
      "the caller states the conductor is not planar, so it has no constant cross-section and there is " +
        "nothing for a 2D closed form to be a closed form OF",
  },
  ELECTRICALLY_SHORT,
];

/**
 * ONE DIELECTRIC CONSTANT between the conductor and its plane(s).
 *
 * Both closed forms are single-substrate solutions. The extraction used to take whichever dk it read
 * LAST off the layers in between, so a stack with 4.4 prepreg against 3.6 core silently answered from
 * one of them. Which is a choice, and a choice nobody made is exactly what this file exists to stop.
 */
const ONE_DIELECTRIC: PreconditionClause = {
  id: "homogeneous-dielectric",
  requires:
    "one dielectric constant across the separation (both closed forms are single-substrate)",
  reads: ["distinctDielectricConstants"],
  holds: (f) =>
    f.distinctDielectricConstants === 1 ||
    `the layers between this conductor and its plane state ${f.distinctDielectricConstants} different ` +
      `dielectric constants. A single-substrate closed form applied to a stratified medium answers ` +
      `from whichever layer it happened to read`,
};

/**
 * WHAT MAKES A CROSS-SECTION A MICROSTRIP RATHER THAN A STRIPLINE, and the defect this ends.
 *
 * `extractTrack` called `microstrip(w, h, dk)` UNCONDITIONALLY. Measured on a 5-layer stack
 * (F.Cu / prepreg / In1.Cu / prepreg / B.Cu) with the track on In1.Cu and F.Cu named as the reference:
 * the extraction succeeded, reported `epsEff = 3.2222` where the correct homogeneous-medium answer is
 * exactly `epsR = 4.4` — 27% low, ~13% in Z0 and in propagation delay — and recorded its provenance as
 * "Hammerstad-Jensen microstrip" with the window listed as satisfied. That is L4 violated inside the
 * file W2 was written to fix: a specialised method used without proving its precondition, returning a
 * confident number of the right kind from a derivation nobody asked for.
 *
 * Microstrip's defining feature is that the field is SPLIT between the laminate and the air above,
 * which is why its epsEff is strictly between 1 and epsR. Put copper on the far side and there is no
 * air in the problem, so the number is not a coarser answer — it is the wrong one.
 */
const AIR_ABOVE: PreconditionClause = {
  id: "air-above",
  requires: "no conductor layer on the far side of the track from its reference plane",
  reads: ["copperOnFarSide"],
  holds: (f) =>
    f.copperOnFarSide === false ||
    "a conductor layer sits on the far side of this track, so the field is not split with air. That " +
      "is a STRIPLINE cross-section, whose medium is homogeneous and whose epsEff is exactly epsR — " +
      "microstrip's epsEff is strictly between 1 and epsR and is the wrong number for it",
};

const PLANES_BOTH_SIDES: PreconditionClause = {
  id: "planes-both-sides",
  requires: "a conductor layer on BOTH sides of the track — that is what a stripline is",
  reads: ["copperOnFarSide"],
  holds: (f) =>
    f.copperOnFarSide === true ||
    "there is no conductor on the far side of this track, so it is not buried between two planes and " +
      "its field is partly in air. The homogeneous-medium assumption epsEff = epsR does not hold",
};

/** The full declared precondition of the MICROSTRIP extraction, for reporting and for refusing. */
export const MICROSTRIP_EXTRACTION: Precondition = [
  ...PLANAR_CROSS_SECTION,
  AIR_ABOVE,
  ONE_DIELECTRIC,
  ...MICROSTRIP_FIT,
];

/** The full declared precondition of the STRIPLINE extraction. */
export const STRIPLINE_EXTRACTION: Precondition = [
  ...PLANAR_CROSS_SECTION,
  PLANES_BOTH_SIDES,
  ONE_DIELECTRIC,
  ...STRIPLINE_FIT,
];

/** The cross-section clauses the EXTRACTION checks (the fit half is checked inside the closed form). */
const MICROSTRIP_CROSS_SECTION: Precondition = [...PLANAR_CROSS_SECTION, AIR_ABOVE, ONE_DIELECTRIC];
const STRIPLINE_CROSS_SECTION: Precondition = [
  ...PLANAR_CROSS_SECTION,
  PLANES_BOTH_SIDES,
  ONE_DIELECTRIC,
];

/** A via barrel is a barrel and not a pad. `h >> d`, recorded as `h > 2d` since this file was written. */
export const VIA_BARREL_PRECONDITION: Precondition = [
  {
    id: "barrel-aspect",
    requires: "h > 2d — a barrel, not a pad",
    reads: ["heightOverDrill"],
    holds: (f) => {
      const r = f.heightOverDrill as number;
      return (
        r > 2 ||
        `h/d is ${r}. Below about 2 the via is a pad with a hole in it and the barrel formula's ` +
          `ln(4h/d) term is describing a geometry that is not there`
      );
    },
  },
];

/** The method names, spelled once. NAME THE ALGORITHM, never the subject. */
export const MICROSTRIP_METHOD = "Hammerstad-Jensen microstrip closed form";
export const STRIPLINE_METHOD =
  "narrow-stripline closed form, Z0 = 60/sqrt(epsR)*ln(4b/(0.67*pi*(0.8W+t)))";
export const VIA_BARREL_METHOD = "cylindrical via-barrel partial inductance";

/**
 * WHAT THE CALLER KNOWS about a conductor's placement that a {@link TrackSegment} cannot say.
 *
 * EVERY FIELD IS REQUIRED, and that is the correction. The first version made both optional and read
 * them as `claim.coplanar ?? true` / `claim.referencePlaneContinuous ?? true`, which routed the
 * extraction around its own mechanism: `./precondition.ts` in `sim-core` states the contract in its own
 * words — *"A primitive statement about the problem. Absent is a refusal, never a default"* — and
 * materialising `true` for an absent fact makes the clause decorative. The sole production caller
 * passed no claim at all, so both clauses could only ever fail when a TEST passed `false` by hand:
 * precondition-INERT, one level up from the state this file's clause list was written to end.
 *
 * A derivation is still a derivation — a `TrackSegment` is two 2D points on ONE named layer, so the
 * caller holding that geometry can state `coplanar: true` and be right — but the CALLER states it, in
 * its own words, at the line that stops being true the day a track is a 3D curve on a moulded surface
 * (W16). `referencePlaneContinuous` is not a derivation at all: several nets pouring the reference
 * layer is a split plane, which `parasitic-netlist.ts` already measures for the shunt capacitance's
 * far terminal, and it is the single most common cause of a planar extraction being confidently wrong.
 */
export interface PlanarClaim {
  /** False when the conductor does not lie in one plane at a fixed height. */
  coplanar: boolean;
  /** False when the return plane is split or voided under this run. */
  referencePlaneContinuous: boolean;
}

// ── Transmission-line cross-sections ────────────────────────────────────────────────────────────────

export interface LineParameters {
  /** Characteristic impedance, Ω. */
  z0: number;
  /** Effective relative permittivity the wave actually sees. */
  epsEff: number;
  /** Inductance per metre, H/m. */
  lPerM: number;
  /** Capacitance per metre, F/m. */
  cPerM: number;
  /** Propagation delay, s/m. */
  deleyPerM: number;
}

function lineFrom(z0: number, epsEff: number): LineParameters {
  const v = C0 / Math.sqrt(epsEff);
  return { z0, epsEff, lPerM: z0 / v, cPerM: 1 / (z0 * v), deleyPerM: 1 / v };
}

/**
 * MICROSTRIP — a track on an outer layer over a reference plane, Hammerstad–Jensen.
 *
 * The defining feature is that the field is SPLIT between the laminate and the air above, so the wave
 * sees an EFFECTIVE permittivity strictly between 1 and εr. That is why microstrip is faster than
 * stripline on the same laminate (about 6.0 vs 7.0 ns/m on FR-4) and why an implementation that uses
 * εr directly gets stripline right and microstrip wrong by ~15%.
 *
 * Accurate to about 0.2% for 0.05 ≤ W/h ≤ 20 and εr ≤ 16.
 */
export function microstrip(widthM: number, heightM: number, epsR: number): LineParameters {
  if (!(widthM > 0) || !(heightM > 0))
    throw new Error(`microstrip needs positive width and height`);
  const u = widthM / heightM;
  // THE FIT'S OWN WINDOW, CHECKED. This function used to check nothing beyond positivity: hand it
  // u = 1000 or epsR = 50 and it returned a number of the right kind, the right units and the right
  // order of magnitude for a geometry the Hammerstad-Jensen coefficients were never fitted to.
  // `epsR >= 1` is one of the clauses now rather than a line above them, so there is one place a
  // reader looks for what this form requires.
  requirePrecondition(MICROSTRIP_METHOD, MICROSTRIP_FIT, { widthOverHeight: u, epsR });
  const correction = u < 1 ? 0.04 * (1 - u) ** 2 : 0;
  const epsEff = (epsR + 1) / 2 + ((epsR - 1) / 2) * (1 / Math.sqrt(1 + 12 / u) + correction);
  const z0 =
    u <= 1
      ? (60 / Math.sqrt(epsEff)) * Math.log(8 / u + u / 4)
      : (120 * Math.PI) / (Math.sqrt(epsEff) * (u + 1.393 + 0.667 * Math.log(u + 1.444)));
  return lineFrom(z0, epsEff);
}

/**
 * STRIPLINE — a track buried between two reference planes.
 *
 * The medium is HOMOGENEOUS, so the effective permittivity is exactly εr with no approximation. That
 * is a structural fact rather than a modelling choice, and the test suite asserts it as such: a
 * stripline model whose epsEff is anything but εr is wrong regardless of what its impedance says.
 *
 * Valid for W/(b − t) < 0.35 and t/b < 0.25.
 */
export function stripline(
  widthM: number,
  plateSeparationM: number,
  thicknessM: number,
  epsR: number,
): LineParameters {
  if (!(widthM > 0) || !(plateSeparationM > 0) || !(thicknessM >= 0)) {
    throw new Error(`stripline needs positive width and plate separation`);
  }
  // THE WINDOW IN THE DOCBLOCK ABOVE, EVALUATED — which it never was until now. It refused this
  // package's own fixture on the first run: `stripline(0.2e-3, 0.5e-3, 35e-6, 4.4)` is
  // W/(b - t) = 0.43, outside the narrow-strip form's own 0.35, and two tests had been asserting
  // numbers from it since the function was written.
  requirePrecondition(STRIPLINE_METHOD, STRIPLINE_FIT, {
    widthOverGap: widthM / (plateSeparationM - thicknessM),
    thicknessOverSeparation: thicknessM / plateSeparationM,
    epsR,
  });
  const z0 =
    (60 / Math.sqrt(epsR)) *
    Math.log((4 * plateSeparationM) / (0.67 * Math.PI * (0.8 * widthM + thicknessM)));
  return lineFrom(z0, epsR);
}

/**
 * Capacitance per metre from a track to the plane beneath it, from the microstrip solution.
 *
 * Deliberately derived from {@link microstrip} rather than from a parallel-plate formula. A parallel
 * plate ignores the fringing field off the track's edges, which for a typical 0.2 mm track over 0.2 mm
 * of prepreg is not a correction but roughly HALF the capacitance.
 */
export function trackCapacitancePerM(widthM: number, heightM: number, epsR: number): number {
  return microstrip(widthM, heightM, epsR).cPerM;
}

/**
 * Complete elliptic integral of the first kind K(k), by the arithmetic–geometric mean.
 *
 * AGM converges quadratically — a handful of iterations reach machine precision — and is the standard
 * evaluation. It is here because the conformal-mapping solution below is expressed in K, and
 * approximating K would put the approximation in the wrong place.
 */
export function ellipticK(k: number): number {
  if (!(k >= 0 && k < 1)) throw new Error(`elliptic K needs 0 <= k < 1, got ${k}`);
  let a = 1;
  let b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 60; i++) {
    if (Math.abs(a - b) < 1e-16 * a) break;
    const an = (a + b) / 2;
    b = Math.sqrt(a * b);
    a = an;
  }
  return Math.PI / (2 * a);
}

/**
 * Coupling capacitance per metre between two coplanar tracks of width `w` separated by gap `s`.
 *
 * C = ε0·ε_eff·K(k′)/K(k) with k = s/(s + 2w) — the conformal-mapping result for coplanar strips
 * (Wen, 1969), exact for zero-thickness conductors in a homogeneous medium.
 *
 * The first version of this function was an assembled sum of a 1/s term and a "fringing" term, and the
 * fringing term ROSE with spacing, so the total was not monotonic: moving two traces apart increased
 * their coupling. The test that caught it asserts only that a wider gap couples less — the weakest
 * possible statement about the physics — and that was still enough.
 *
 * That is the argument for a DERIVED form over an assembled one. The conformal map has the limits
 * built in rather than needing them arranged: s→0 gives k→0 and K(k′)→∞, so touching strips diverge;
 * s→∞ gives k→1 and C→0.
 *
 * THREE REAL LIMITS, named rather than corrected — a fudge factor here would be the same mistake in a
 * different place:
 *   • Zero thickness. A thick trace couples more through its sidewall.
 *   • Homogeneous medium. A track over a plane has part of its field in air; pass the microstrip
 *     `epsEff` rather than the bulk `epsR` to account for it approximately.
 *   • NO GROUND PLANE, and this one bites at large spacing. The conformal map is for an unbounded
 *     medium, so the coupling decays only logarithmically and never reaches zero — a metre of
 *     separation still returns ~9 pF/m. A real board's plane shields the pair and the true coupling
 *     falls far faster. Trust this formula for neighbours; do not use it to argue that two traces on
 *     opposite sides of a board are coupled.
 */
export function couplingCapacitancePerM(widthM: number, spacingM: number, epsEff: number): number {
  if (!(widthM > 0)) throw new Error(`coupling capacitance needs a positive width`);
  if (!(spacingM > 0)) throw new Error(`coupling capacitance needs a positive spacing`);
  if (!(epsEff >= 1)) throw new Error(`effective permittivity must be at least 1, got ${epsEff}`);
  const k = spacingM / (spacingM + 2 * widthM);
  const kPrime = Math.sqrt(1 - k * k);
  return (EPS0 * epsEff * ellipticK(kPrime)) / ellipticK(k);
}

// ── Extraction from real geometry ───────────────────────────────────────────────────────────────────

/**
 * ONE PIECE OF A CONDUCTOR'S CENTRELINE, as the closed forms below actually consume it.
 *
 * ── WHY THIS IS A LENGTH AND NOT TWO ENDPOINTS ───────────────────────────────────────────────────
 *
 * It WAS `{ startMm, endMm, widthMm, layer }`, and that shape is the reason the planar extraction
 * stack could not express a conformal conductor: two 2D endpoints against a reference plane IS the
 * assumption, written into the type, so every caller inherited it whether or not the geometry
 * supported it. `extractTrack` never needed the endpoints — it needs a LENGTH, a width and a layer,
 * because Hammerstad–Jensen is a cross-section formula and `R = ρl/A` is a length one. The endpoints
 * were subtracted on line one and thrown away.
 *
 * So the caller — which holds the geometry, and after W5 holds the conductor's own routed CENTRELINE
 * (`route`'s output, a chain of lines and arcs) — measures each piece and hands the length over.
 * Three things follow. An ARC's length is `r·θ` rather than a chord, exactly, because `chainLength`
 * is exact over arcs. A run on a curved surface has a length on the PART rather than in a flat view.
 * And the topology stays where the topology is, instead of being smuggled through a formula's input.
 */
export interface ConductorCrossSection {
  /** Centreline length of this piece, mm. Exact over arcs; never a chord sum. */
  lengthMm: number;
  /** Finished width, mm. */
  widthMm: number;
  /** The copper layer it lies on — the join key into the cross-section. */
  layer: string;
  /**
   * WHAT THE CONDUCTOR ITSELF DECLARES ITS COPPER IS. Required, and it is the number `R = ρl/A` uses.
   *
   * MEASURED, and this field is the repair: the electrical block on a lowered conductor
   * (`ConductorElectrical`, written by `model/conductor-lowering.ts` and carried on every conductor
   * BODY) was WRITE-ONLY. Repo-wide its only readers were two materials panels and a validator, while
   * `extractTrack` re-derived its resistivity from `layer.material?.conductivity` on the LAYER STACK
   * and fell back to `copperResistivity(temperatureC)` — so the trace's own declaration was
   * decorative and the simulator computed with something else. A verifier stamped ALUMINIUM
   * (3.5e7 S/m, a 40 % error) on every lowered conductor and the whole 702-test suite stayed green.
   *
   * Reading it here also removes an inconsistency the two-source version had: when the stack DID
   * state a conductivity, `assumptions.temperatureC` was silently ignored; when it did not, the
   * temperature coefficient applied. Now there is one expression, `ρ(T) = (1/σ)·(1 + α·(T − 20))`,
   * and σ is always the conductor's own 20 °C declaration.
   */
  electrical: ConductorElectrical;
}

/** Extract R, L and C for one piece of a conductor's centreline over a named reference plane. */
export function extractTrack(
  track: ConductorCrossSection,
  stack: LayerStack,
  referencePlaneLayer: string,
  frequencyHz: number,
  assumptions: Assumptions = {},
  /**
   * What the caller knows about the conductor's placement that a {@link TrackSegment} cannot say.
   *
   * REQUIRED, both fields. See {@link PlanarClaim}: an absent fact is a refusal and never a default,
   * so there is nowhere in this function that materialises one. The caller holding the geometry states
   * what it knows, and the day a track is a 3D curve on a moulded surface that call site is where it
   * changes.
   */
  claim: PlanarClaim,
): Extracted {
  const layer = stackLayer(stack, track.layer);
  if (!layer)
    throw new Error(`track is on layer "${track.layer}", which the stack does not describe`);
  if (layer.role !== "conductor") {
    throw new Error(`layer "${track.layer}" has role "${layer.role}" — a track cannot live on it`);
  }
  const plane = stackLayer(stack, referencePlaneLayer);
  if (!plane) throw new Error(`reference plane "${referencePlaneLayer}" is not in the stack`);

  const assumed: Record<string, number> = {};
  const temperatureC = assumptions.temperatureC ?? 20;
  assumed.temperatureC = temperatureC;
  // THE CONDUCTOR'S OWN DECLARATION, not the layer's. See `ConductorCrossSection.electrical`: this
  // read `layer.material?.conductivity` on the stack, so a trace that declared σ = 5.8e7 was
  // extracted with whatever the cross-section happened to say — or, on every real KiCad board (the
  // format carries no conductivity at all), with a THIRD constant declared in this file. One
  // expression now, and the temperature coefficient applies whatever σ is.
  const sigma = requireNumber(
    track.electrical.conductivitySPerM,
    `conductivity declared by the conductor on "${track.layer}"`,
  );
  const resistivity =
    assumptions.resistivity ?? (1 / sigma) * (1 + ALPHA_COPPER * (temperatureC - 20));
  if (assumptions.resistivity !== undefined) assumed.resistivity = assumptions.resistivity;

  const t = conductorThicknessM(layer, stack, assumptions);
  if (layer.thickness === undefined && assumptions.ozToMetres !== undefined) {
    assumed.ozToMetres = assumptions.ozToMetres;
  }
  const w = track.widthMm * 1e-3;
  const len = track.lengthMm * 1e-3;
  if (!(len > 0)) throw new Error(`track on "${track.layer}" has zero length`);

  // ── WHICH CROSS-SECTION THIS TRACK IS IN, decided from the stack ────────────────────────────────
  //
  // Read the layers, do not assume. This function applied the microstrip closed form unconditionally,
  // which is right for an outer-layer trace and wrong by 27% in epsEff for an inner-layer one.
  const names = stack.layers.map((l) => l.name);
  const i = names.indexOf(track.layer);
  const j = names.indexOf(referencePlaneLayer);
  const toward = i < j ? 1 : -1;

  /** Thickness and dielectric constants of the layers STRICTLY between two stack indices. */
  const span = (a: number, b: number): { metres: number; dks: number[] } => {
    const [lo, hi] = a < b ? [a + 1, b] : [b + 1, a];
    let metres = 0;
    const dks: number[] = [];
    for (let k = lo; k < hi; k++) {
      const l = stack.layers[k]!;
      metres +=
        requireNumber(
          l.thickness,
          `a thickness for layer "${l.name}" between the track and its plane`,
        ) *
        UNIT_MM[stack.units] *
        1e-3;
      if (l.role === "dielectric" && l.material?.dk !== undefined) dks.push(l.material.dk);
    }
    return { metres, dks };
  };

  // THE NEAREST PLANE IS THE REFERENCE. A conductor layer between this track and the layer the caller
  // named carries the return current and shields the track from everything beyond it, so naming the
  // farther one is not a coarser choice — it is a different problem.
  for (let k = i + toward; k !== j; k += toward) {
    if (stack.layers[k]!.role === "conductor") {
      throw new Error(
        `"${stack.layers[k]!.name}" is a conductor layer between "${track.layer}" and the reference ` +
          `plane "${referencePlaneLayer}" this extraction was given. The nearest plane is the ` +
          `reference: the copper in between carries the return current and shields this track from ` +
          `the layer beyond it.`,
      );
    }
  }

  // Is there copper on the OTHER side? That is the whole difference between the two closed forms.
  let farPlane: number | null = null;
  for (let k = i - toward; k >= 0 && k < stack.layers.length; k -= toward) {
    if (stack.layers[k]!.role === "conductor") {
      farPlane = k;
      break;
    }
  }

  const near = span(i, j);
  const h = near.metres;
  if (!(h > 0))
    throw new Error(`there is no dielectric between "${track.layer}" and "${referencePlaneLayer}"`);

  // The separation the closed form actually takes: microstrip's `h` is track-to-plane, stripline's `b`
  // is plane-to-plane and INCLUDES the buried conductor's own thickness.
  const between = farPlane === null ? near : span(farPlane, j);
  const stated = [...new Set(between.dks)];
  let dk: number;
  if (stated.length === 0) {
    dk = requireNumber(
      assumptions.dk,
      `a dielectric constant between "${track.layer}" and "${referencePlaneLayer}"`,
    );
    assumed.dk = dk;
  } else {
    // Take the first and let the `homogeneous-dielectric` clause below refuse a stratified stack. The
    // previous code took the LAST silently, which is a choice nobody made.
    dk = stated[0]!;
  }

  // THE CROSS-SECTION CLAUSES, which no function taking (w, h, epsR) can see, checked BEFORE the
  // closed form runs — except `electricallyShort`, which needs the epsEff the form produces. So the
  // structural clauses gate the DISPATCH and the electrical one is checked on the result.
  //
  // `electricalLength` is computed here and nowhere else: a lumped R/L/C describes a conductor that is
  // short against a wavelength, and at the extraction frequency this is the only place both the length
  // and epsEff exist. `lowering.ts` names the adjacent hazard — the extraction freezes a trace at ONE
  // frequency and a sweep then runs it across many — so the frequency this is decided at is the one
  // the numbers were frozen at.
  const structural = {
    coplanar: claim.coplanar,
    referencePlaneContinuous: claim.referencePlaneContinuous,
    copperOnFarSide: farPlane !== null,
    distinctDielectricConstants: Math.max(1, stated.length),
  };
  const method = farPlane === null ? MICROSTRIP_METHOD : STRIPLINE_METHOD;
  const clauses = farPlane === null ? MICROSTRIP_CROSS_SECTION : STRIPLINE_CROSS_SECTION;
  const declared = farPlane === null ? MICROSTRIP_EXTRACTION : STRIPLINE_EXTRACTION;
  requirePrecondition(
    method,
    clauses.filter((c) => c.id !== "electrically-short"),
    structural,
  );

  // The FIT window is checked inside the closed form — every caller of it inherits that check.
  const line = farPlane === null ? microstrip(w, h, dk) : stripline(w, between.metres, t, dk);
  const facts: PreconditionFacts = {
    ...structural,
    electricalLength: len / (C0 / (frequencyHz * Math.sqrt(line.epsEff))),
  };
  requirePrecondition(method, clauses, facts);
  return {
    resistanceOhm: trackResistanceAc(len, w, t, frequencyHz, resistivity),
    inductanceH: line.lPerM * len,
    capacitanceF: line.cPerM * len,
    epsEff: line.epsEff,
    heightM: h,
    provenance: {
      formula:
        farPlane === null
          ? "Hammerstad–Jensen microstrip; R from rho·L/A with a skin-depth shell"
          : `narrow stripline between "${names[farPlane]}" and "${referencePlaneLayer}"; ` +
            `R from rho·L/A with a skin-depth shell`,
      assumed,
      measured: {
        lengthM: len,
        widthM: w,
        thicknessM: t,
        heightM: h,
        separationM: between.metres,
        epsR: dk,
        frequencyHz,
      },
      unmodelled: [
        "proximity effect (return current crowding raises R above this)",
        "bends, pads and width changes (each is a discontinuity this treats as straight track)",
        // A split ACROSS NETS is no longer in this list: `parasitic-netlist.ts` measures it off the
        // pours and states `referencePlaneContinuous: false`, which REFUSES here. What is still
        // unmodelled is a void or antipad WITHIN one net's pour, which this data cannot see.
        "voids and antipads within the plane's own pour (a split across nets is refused, not modelled)",
        "dielectric loss (Df is not applied; this R is conductor loss only)",
        "radiation",
      ],
      // ONE TEXT, from the declaration that refuses — not a second hand-kept string beside it. The
      // old pair was `"0.05 <= W/h <= 20 and epsR <= 16 (Hammerstad-Jensen)"` next to a boolean, and
      // the string outlived every attempt to act on the boolean because nothing consumed either.
      validity: {
        method,
        window: preconditionWindow(declared),
        clauses: declared.map((c) => c.id),
      },
    },
  };
}

/** Extract a via's series R and L. Capacitance to the surrounding plane is not modelled — see below. */
export function extractVia(
  via: { drillMm: number; sizeMm: number; lengthMm?: number },
  stack: LayerStack,
  frequencyHz: number,
  assumptions: Assumptions = {},
): Extracted {
  const heightMm =
    via.lengthMm ??
    requireNumber(
      stack.overallThickness ??
        stack.layers.reduce<number | undefined>(
          (sum, l) =>
            sum === undefined || l.thickness === undefined ? undefined : sum + l.thickness,
          0,
        ),
      "a board thickness (either overallThickness or a thickness on every layer)",
    ) * UNIT_MM[stack.units];
  const h = heightMm * 1e-3;
  const d = via.drillMm * 1e-3;
  const plating = ((via.sizeMm - via.drillMm) / 2) * 1e-3;
  if (!(plating > 0))
    throw new Error(`via size ${via.sizeMm}mm must exceed its drill ${via.drillMm}mm`);
  const temperatureC = assumptions.temperatureC ?? 20;
  const resistivity = assumptions.resistivity ?? copperResistivity(temperatureC);
  // `h > 2d`, which this file has COMPUTED and recorded as provenance since it was written, and never
  // acted on. Below it the ln(4h/d) term is describing a barrel that is not there.
  requirePrecondition(VIA_BARREL_METHOD, VIA_BARREL_PRECONDITION, { heightOverDrill: h / d });
  // The barrel is an annulus, not a rod: the drill is a hole.
  const area = Math.PI * ((d / 2 + plating) ** 2 - (d / 2) ** 2);
  return {
    resistanceOhm: (resistivity * h) / area,
    inductanceH: viaInductance(h, d),
    capacitanceF: 0,
    provenance: {
      formula: "L = (mu0/2pi)·h·[ln(4h/d) + 1]; R from rho·h/A over the plated annulus",
      assumed: { temperatureC },
      measured: { heightM: h, drillM: d, platingM: plating, frequencyHz },
      unmodelled: [
        "antipad capacitance to the planes the via passes through (lowers the effective impedance)",
        "the stub below the last connected layer (a resonator on a fast board)",
        "skin effect in the barrel",
        "actual barrel wall plating is not separately declared: the modeled outer diameter is the annular-pad diameter",
        "pad spreading and antipad geometry",
      ],
      validity: {
        method: VIA_BARREL_METHOD,
        window: preconditionWindow(VIA_BARREL_PRECONDITION),
        clauses: VIA_BARREL_PRECONDITION.map((c) => c.id),
      },
    },
  };
}
