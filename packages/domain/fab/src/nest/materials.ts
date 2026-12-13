/**
 * MATERIALS — what is on the bed, and what the beam should do about it.
 *
 * The nest editor shipped with one set of cut parameters for a whole sheet: a feed, a power, a pass
 * count, typed by hand. That is the same shape the slicer had before it took real parameters — a number
 * you must already know in order to ask for it — and it is wrong in a way that costs material, because
 * cutting 3 mm plywood and 10 mm acrylic are not the same job and nothing in the document knew which one
 * it was.
 *
 * ## Why this is a MODEL and not a settings table
 *
 * The obvious implementation is a lookup: material x thickness -> feed, power, passes. Every hobby
 * laser forum has one. It is also wrong the moment the machine changes, and machines vary by more than
 * an order of magnitude — a 5 W diode, a 40 W K40 tube and a 100 W CO2 are all "a laser cutter", and a
 * table copied from one of them will either fail to cut through or set fire to the work on another. A
 * table would need a row per (material, thickness, machine), which nobody maintains, so in practice it
 * gets one machine's rows and silently misapplies them.
 *
 * So the table holds a PHYSICAL property — the energy it takes to cut a millimetre of a millimetre —
 * and the machine's wattage is an input. That gets the scaling right in the two directions that matter
 * and that a table gets wrong:
 *
 *   line energy needed (J/mm) = specific cut energy (J/mm2) x thickness (mm)
 *   feed (mm/min)             = 60 x delivered watts / line energy needed
 *
 * Double the thickness and the feed halves. Double the machine's power and the feed doubles. Both are
 * true, both are checked by tests, and neither falls out of a lookup table.
 *
 * It is still an ESTIMATE and says so. Focus, lens, air assist, tube age, humidity in the plywood and
 * the colour of the acrylic all move the real number, which is why every serious operator cuts a test
 * ladder. What this replaces is not that test — it is the blank field you had to fill before you could
 * run one.
 *
 * ## The refusals are the most important thing in this file
 *
 * Some materials must never be put in front of a laser, and the reasons are not "the cut will be poor":
 *
 *   - **PVC and anything vinyl** releases chlorine gas, which becomes hydrochloric acid on contact with
 *     moisture. It destroys the machine's optics, rails and electronics from the inside, and it is
 *     acutely harmful to the person standing next to it.
 *   - **Polycarbonate** absorbs strongly at 10.6 um, so it does not cut cleanly at any setting — it
 *     chars, discolours and catches fire.
 *   - **ABS** melts rather than vaporising and releases cyanide.
 *   - **Fibreglass / carbon-fibre composites** release the resin's decomposition products and abrade
 *     the optics.
 *
 * A field that offered these with a footnote would be a field somebody sets at two in the morning. They
 * are in the vocabulary so the app can NAME them and REFUSE, which is strictly better than omitting
 * them — an unknown material id is a typo, and a known-dangerous one is a person about to be hurt, and
 * those deserve different sentences.
 */

/** What the beam is being asked to do. Ordering matters when they are combined — see {@link OPERATION_ORDER}. */
export const LASER_OPERATIONS = ["engrave", "score", "cut"] as const;
export type LaserOperation = (typeof LASER_OPERATIONS)[number];

/**
 * THE ORDER OPERATIONS MUST RUN IN, and it is not a preference.
 *
 * Cutting frees the part. A part that is no longer attached to the sheet can shift, tip into the
 * honeycomb, or be blown by the air assist — so anything done to it after it is cut lands somewhere
 * else, and on a part with a decorative face that is the whole part wasted. Engrave first, score, then
 * cut, and within the cut do the interior holes before the outline for the same reason.
 *
 * This is the single most common way a first laser job is ruined, and it is entirely preventable by an
 * emitter that refuses to interleave.
 */
export const OPERATION_ORDER: readonly LaserOperation[] = ["engrave", "score", "cut"];

/** Why a material is refused. Each of these is a different sentence to a person. */
export type LaserHazard = "toxic-gas" | "corrosive-gas" | "fire" | "optics-damage";

export interface LaserMaterial {
  id: string;
  label: string;
  /**
   * Specific cut energy, J/mm2 — the energy needed to sever one millimetre of cut length per millimetre
   * of thickness. This is the property that makes the model portable across machines; see the header.
   * Mid-range values for a focused CO2 beam.
   */
  cutEnergyJPerMm2: number;
  /**
   * How much wider than the beam the cut opens up, per mm of thickness. Kerf is not one number: a
   * 10 mm sheet has a visibly wider slot than a 3 mm one because the beam diverges below focus.
   */
  kerfWidenPerMm: number;
  /** The thickest this material is normally cut on a shop laser, mm. Above it, say so. */
  maxThicknessMm: number;
  /**
   * Present ⇒ THIS MATERIAL MUST NOT BE LASERED. See the header. A material with a hazard has no
   * parameters because there are none: the answer is a saw.
   */
  hazard?: { kind: LaserHazard; detail: string };
}

/**
 * The materials a laser bed actually sees, and the four that must never reach one.
 *
 * A table, not a switch: adding a material is a row. Energies are mid-range for a focused CO2 beam and
 * are a STARTING POINT — see the header on why that is stated rather than hidden.
 */
export const LASER_MATERIALS: readonly LaserMaterial[] = [
  // ── Wood and paper ──
  {
    id: "plywood",
    label: "Plywood",
    cutEnergyJPerMm2: 3.6,
    kerfWidenPerMm: 0.012,
    maxThicknessMm: 12,
  },
  { id: "mdf", label: "MDF", cutEnergyJPerMm2: 4.4, kerfWidenPerMm: 0.014, maxThicknessMm: 12 },
  {
    id: "hardwood",
    label: "Hardwood",
    cutEnergyJPerMm2: 5.2,
    kerfWidenPerMm: 0.012,
    maxThicknessMm: 10,
  },
  {
    id: "cardstock",
    label: "Card / paper",
    cutEnergyJPerMm2: 1.1,
    kerfWidenPerMm: 0.005,
    maxThicknessMm: 3,
  },
  // ── Plastics that are safe ──
  {
    id: "acrylic",
    label: "Acrylic (PMMA)",
    cutEnergyJPerMm2: 2.6,
    kerfWidenPerMm: 0.02,
    maxThicknessMm: 20,
  },
  {
    id: "delrin",
    label: "Delrin (POM)",
    cutEnergyJPerMm2: 3.4,
    kerfWidenPerMm: 0.015,
    maxThicknessMm: 10,
  },
  { id: "hdpe", label: "HDPE", cutEnergyJPerMm2: 3.9, kerfWidenPerMm: 0.02, maxThicknessMm: 6 },
  // ── Textiles and rubber ──
  {
    id: "leather",
    label: "Leather",
    cutEnergyJPerMm2: 2.9,
    kerfWidenPerMm: 0.01,
    maxThicknessMm: 6,
  },
  {
    id: "felt",
    label: "Wool felt",
    cutEnergyJPerMm2: 1.6,
    kerfWidenPerMm: 0.008,
    maxThicknessMm: 6,
  },
  {
    id: "rubber",
    label: "Laser rubber",
    cutEnergyJPerMm2: 4.6,
    kerfWidenPerMm: 0.018,
    maxThicknessMm: 6,
  },

  // ── THE REFUSALS. See the header: named so they can be refused, not omitted so they look unheard-of.
  {
    id: "pvc",
    label: "PVC / vinyl",
    cutEnergyJPerMm2: 0,
    kerfWidenPerMm: 0,
    maxThicknessMm: 0,
    hazard: {
      kind: "corrosive-gas",
      detail:
        "PVC releases chlorine gas, which becomes hydrochloric acid on any moisture — including the moisture in your lungs and the moisture inside the machine. It corrodes the optics, the rails and the electronics from the inside out, and the damage is not reversible. Cut it on a saw.",
    },
  },
  {
    id: "polycarbonate",
    label: "Polycarbonate",
    cutEnergyJPerMm2: 0,
    kerfWidenPerMm: 0,
    maxThicknessMm: 0,
    hazard: {
      kind: "fire",
      detail:
        "Polycarbonate absorbs strongly at 10.6 um, so it does not cut cleanly at any setting — it chars, discolours and readily catches fire. Acrylic looks identical and cuts beautifully; check which one you have.",
    },
  },
  {
    id: "abs",
    label: "ABS",
    cutEnergyJPerMm2: 0,
    kerfWidenPerMm: 0,
    maxThicknessMm: 0,
    hazard: {
      kind: "toxic-gas",
      detail:
        "ABS melts rather than vaporising, so it leaves a poor edge, and it releases hydrogen cyanide while doing it.",
    },
  },
  {
    id: "fibreglass",
    label: "Fibreglass / carbon composite",
    cutEnergyJPerMm2: 0,
    kerfWidenPerMm: 0,
    maxThicknessMm: 0,
    hazard: {
      kind: "optics-damage",
      detail:
        "The resin's decomposition products coat the lens and the glass fibres abrade everything downstream. Composites are routed, not lasered.",
    },
  },
];

export function laserMaterial(id: string): LaserMaterial | undefined {
  return LASER_MATERIALS.find((m) => m.id === id);
}

/** The machine, as far as the beam is concerned. */
export interface LaserMachine {
  /** Tube or diode rating, watts. */
  powerW: number;
  /**
   * Focused spot diameter, mm. The floor on kerf, and the thing an engraving's line interval should be
   * compared against. ~0.1 mm for a focused CO2 lens, ~0.08 for a good diode, wider for a long lens.
   */
  spotMm?: number;
  /** Fastest the gantry will move with the beam on, mm/min. A feed above this is not achievable. */
  maxFeedMmMin?: number;
  /**
   * Slowest usable cutting feed, mm/min. Below this the beam dwells and the work chars or burns instead
   * of cutting, which is why the answer to "too slow" is another PASS rather than a slower pass.
   */
  minFeedMmMin?: number;
  /**
   * The highest percentage the tube should be driven at continuously. A CO2 tube run at 100% ages fast
   * and its output is least stable at the top of its range; 85% is the usual advice. A diode has no
   * such constraint and can be given 100.
   */
  maxDutyPct?: number;
}

/** One operation's beam settings — what actually reaches the G-code. */
export interface BeamSettings {
  operation: LaserOperation;
  feedMmMin: number;
  powerPct: number;
  passes: number;
  /** Kerf this cut will open, mm. Only meaningful for `cut`; a score removes no width worth nesting for. */
  kerfMm: number;
}

export interface BeamAdvice {
  settings: BeamSettings;
  /** Things an operator would want said. Never fatal. */
  notes: string[];
}

/** Thrown when the material must not be lasered at all. Carries the reason so a UI can show it. */
export class LaserMaterialRefused extends Error {
  constructor(
    readonly materialId: string,
    readonly hazard: NonNullable<LaserMaterial["hazard"]>,
  ) {
    super(`${materialId} must not be cut with a laser: ${hazard.detail}`);
    this.name = "LaserMaterialRefused";
  }
}

/** A score marks the surface without penetrating: a small fraction of the energy a cut needs. */
const SCORE_ENERGY_FRACTION = 0.12;
/** An engrave pass removes a shallow layer — more than a score, far less than a cut. */
const ENGRAVE_ENERGY_FRACTION = 0.25;
/** Default duty ceiling. See {@link LaserMachine.maxDutyPct}. */
const DEFAULT_DUTY_PCT = 85;
/** A pass count above this means the wrong machine for the job, not a longer job. */
const MAX_PASSES = 12;

/**
 * Recommend beam settings for one operation on one material at one thickness.
 *
 * THROWS {@link LaserMaterialRefused} for a hazardous material — a thrown error is the point, because
 * the alternative is a returned object with a warning field that some caller does not read. It also
 * throws on an unknown material id rather than falling back: silently cutting plywood settings into
 * acrylic is exactly the class of failure the rest of this codebase refuses.
 */
export function beamFor(
  materialId: string,
  thicknessMm: number,
  operation: LaserOperation,
  machine: LaserMachine,
): BeamAdvice {
  const material = laserMaterial(materialId);
  if (!material) {
    throw new Error(
      `unknown material "${materialId}" — one of ${LASER_MATERIALS.map((m) => m.id).join(", ")}`,
    );
  }
  if (material.hazard) throw new LaserMaterialRefused(material.id, material.hazard);
  if (!(thicknessMm > 0)) throw new Error("thickness must be positive");
  if (!(machine.powerW > 0)) throw new Error("machine power must be positive");

  const notes: string[] = [];
  if (thicknessMm > material.maxThicknessMm) {
    notes.push(
      `${thicknessMm} mm is over the ${material.maxThicknessMm} mm a shop laser normally gets through in ${material.label.toLowerCase()} — expect a tapered edge and heavy charring, if it severs at all.`,
    );
  }

  const dutyPct = machine.maxDutyPct ?? DEFAULT_DUTY_PCT;
  const deliveredW = machine.powerW * (dutyPct / 100);

  // The model. See the header for why it is this and not a lookup.
  const fraction =
    operation === "cut"
      ? 1
      : operation === "score"
        ? SCORE_ENERGY_FRACTION
        : ENGRAVE_ENERGY_FRACTION;
  // A score and an engrave act on the SURFACE, so they do not scale with how thick the stock is; only a
  // cut has to get all the way through. Treating them the same would have a score on 12 mm ply crawl.
  const effectiveThickness = operation === "cut" ? thicknessMm : 1;
  const lineEnergyJPerMm = material.cutEnergyJPerMm2 * effectiveThickness * fraction;
  let feed = (60 * deliveredW) / lineEnergyJPerMm;
  let passes = 1;

  // TOO SLOW ⇒ MORE PASSES, not a slower pass. Below the machine's usable feed the beam dwells, the
  // work chars, and the char absorbs the next pass instead of the material — so a single crawling pass
  // is worse than two quick ones even though the total energy is identical.
  const minFeed = machine.minFeedMmMin ?? 0;
  if (minFeed > 0 && feed < minFeed) {
    passes = Math.ceil(minFeed / feed);
    if (passes > MAX_PASSES) {
      notes.push(
        `this would need ${passes} passes at ${machine.powerW} W — that is the wrong machine for ${thicknessMm} mm ${material.label.toLowerCase()}, not a longer job.`,
      );
      passes = MAX_PASSES;
    }
    feed = feed * passes;
    notes.push(
      `split into ${passes} passes to keep the head above ${minFeed} mm/min — a single slower pass chars the cut, and char absorbs the next pass instead of the material.`,
    );
  }

  // TOO FAST ⇒ clamp and say the machine cannot deliver it. Reporting an unreachable feed would produce
  // G-code the controller silently limits, and a cut that then does not go through for no visible reason.
  const maxFeed = machine.maxFeedMmMin;
  if (maxFeed !== undefined && feed > maxFeed) {
    notes.push(
      `the model wants ${Math.round(feed)} mm/min but the machine tops out at ${maxFeed} — it will run at ${maxFeed} and over-burn. Drop the power instead.`,
    );
    feed = maxFeed;
  }

  const spot = machine.spotMm ?? 0.1;
  const kerfMm = operation === "cut" ? spot + material.kerfWidenPerMm * thicknessMm : 0;

  return {
    settings: {
      operation,
      feedMmMin: Math.round(feed),
      powerPct: Math.round(dutyPct),
      passes,
      kerfMm: Number(kerfMm.toFixed(3)),
    },
    notes,
  };
}

/**
 * The full recipe for a job: one settings block per operation actually used, in the order they must run.
 *
 * The ordering is not the caller's to get right — see {@link OPERATION_ORDER}. An emitter that took an
 * arbitrary list and ran it in the given order would let a caller cut before engraving, and the part
 * would be loose under the beam for the decorative pass.
 */
export function recipeFor(
  materialId: string,
  thicknessMm: number,
  operations: readonly LaserOperation[],
  machine: LaserMachine,
): { steps: BeamSettings[]; notes: string[] } {
  const wanted = new Set(operations);
  const steps: BeamSettings[] = [];
  const notes: string[] = [];
  for (const op of OPERATION_ORDER) {
    if (!wanted.has(op)) continue;
    const advice = beamFor(materialId, thicknessMm, op, machine);
    steps.push(advice.settings);
    for (const n of advice.notes) if (!notes.includes(n)) notes.push(n);
  }
  return { steps, notes };
}

/**
 * The kerf a nest should reserve for this job — a fact about the material and the machine rather than a
 * number somebody types.
 *
 * Returns 0 for a job with no cut, which is correct: an engraving removes nothing to nest around.
 */
export function nestKerfFor(
  materialId: string,
  thicknessMm: number,
  machine: LaserMachine,
): number {
  return beamFor(materialId, thicknessMm, "cut", machine).settings.kerfMm;
}
