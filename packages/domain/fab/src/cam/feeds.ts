/**
 * FEEDS AND SPEEDS — the mill's craft, and the knowledge a CAM workspace is missing.
 *
 * `/fab/cam` turns a solid into a toolpath, but every parameter that decides whether that toolpath cuts
 * or breaks the tool is baked into an opaque profile id inside the Lambda's config bundle. A CAM
 * workspace whose only control is a dropdown of three strings is not a workspace; it is a button. This
 * is the layer that makes those numbers inspectable, adjustable, and checkable against the machine you
 * actually have.
 *
 * ## The arithmetic is not the interesting part
 *
 * Four textbook relations, and they are genuinely standard — the same ones in every machinist's
 * handbook, which is what makes them testable against something that is not this code:
 *
 *   n  = 1000 · Vc / (π · D)      spindle speed (rpm) from cutting speed (m/min) and diameter (mm)
 *   vf = fz · z · n               feed (mm/min) from chip load per tooth, flute count and rpm
 *   Q  = ap · ae · vf / 1000      material removal rate (cm³/min) from depth, width and feed
 *   Pc = Q · kc / 60000           cutting power (kW) from removal rate and specific cutting force
 *
 * What matters is what surrounds them.
 *
 * ## A machine has limits, and the answer must be the one your machine can do
 *
 * The recommended rpm for a 3 mm carbide endmill in aluminium is around 30,000. A hobby router tops out
 * at 24,000 and a Bridgeport at 4,200. Returning the textbook number and letting the caller discover the
 * gap is how a tool gets dragged rather than cut, because a spindle clamped to its maximum while the
 * feed stays at the number computed for the higher speed is exactly a broken endmill.
 *
 * So the limits are inputs, the result says whether it was CLAMPED, and — the load-bearing part — when
 * rpm is clamped the feed is RECOMPUTED from the clamped rpm rather than left where it was. Chip load
 * is the quantity that must be preserved; it is the physical thing (how much material each tooth takes)
 * and everything else is a consequence.
 *
 * ## Thin chips are the failure nobody expects
 *
 * The instinct when a cut sounds bad is to slow the feed. Past a point that makes it worse: below about
 * 0.02 mm per tooth the edge stops cutting and starts rubbing, which generates heat instead of chips and
 * work-hardens the surface — in stainless, fast enough to ruin the tool in one pass. {@link evaluateCut}
 * says so rather than returning a number that looks fine.
 */

/** How a computed value ended up where it is. `clamped` is the one a caller must not ignore. */
export type CutLimit = "ok" | "clamped_rpm_max" | "clamped_rpm_min" | "clamped_feed_max";

export interface CuttingTool {
  /** Cutter diameter, mm. */
  diameterMm: number;
  /** Number of cutting edges. */
  flutes: number;
  /** Carbide runs roughly 2-3x the surface speed of HSS in the same material. */
  material?: "carbide" | "hss";
}

export interface StockMaterial {
  id: string;
  label: string;
  /**
   * Recommended cutting speed for CARBIDE, m/min. Handbook mid-range values; a specific tool's
   * manufacturer data always wins over a table, which is why {@link CutRequest.surfaceSpeedMPerMin}
   * exists to override it.
   */
  carbideVcMPerMin: number;
  /** Recommended chip load per tooth at a nominal 6 mm cutter, mm. Scaled by diameter in use. */
  chipLoadMmAt6mm: number;
  /** Specific cutting force, N/mm² — what turns a removal rate into a power draw. */
  kcNPerMm2: number;
}

/**
 * The materials a hobby-to-workshop machine actually cuts.
 *
 * A table, not a switch: adding a material is a row. Values are handbook mid-ranges and are DELIBERATELY
 * conservative — a table that recommended the aggressive end would be right for a rigid machine and
 * would break tools on everything else, and the person who most needs a recommendation is the one least
 * able to tell it was too aggressive.
 */
export const STOCK_MATERIALS: readonly StockMaterial[] = [
  {
    id: "aluminium",
    label: "Aluminium",
    carbideVcMPerMin: 300,
    chipLoadMmAt6mm: 0.05,
    kcNPerMm2: 800,
  },
  { id: "brass", label: "Brass", carbideVcMPerMin: 200, chipLoadMmAt6mm: 0.05, kcNPerMm2: 900 },
  {
    id: "mild-steel",
    label: "Mild steel",
    carbideVcMPerMin: 120,
    chipLoadMmAt6mm: 0.04,
    kcNPerMm2: 2000,
  },
  {
    id: "stainless",
    label: "Stainless steel",
    carbideVcMPerMin: 80,
    chipLoadMmAt6mm: 0.03,
    kcNPerMm2: 2600,
  },
  {
    id: "hardwood",
    label: "Hardwood",
    carbideVcMPerMin: 400,
    chipLoadMmAt6mm: 0.15,
    kcNPerMm2: 60,
  },
  { id: "plywood", label: "Plywood", carbideVcMPerMin: 400, chipLoadMmAt6mm: 0.12, kcNPerMm2: 50 },
  { id: "acrylic", label: "Acrylic", carbideVcMPerMin: 250, chipLoadMmAt6mm: 0.08, kcNPerMm2: 100 },
  { id: "hdpe", label: "HDPE", carbideVcMPerMin: 300, chipLoadMmAt6mm: 0.1, kcNPerMm2: 60 },
];

export function stockMaterial(id: string): StockMaterial | undefined {
  return STOCK_MATERIALS.find((m) => m.id === id);
}

/** What a machine can actually do. Every field optional: an unstated limit is not enforced, and is not
 *  quietly assumed either. */
export interface MachineLimits {
  maxSpindleRpm?: number;
  minSpindleRpm?: number;
  /** Fastest the machine will move under feed, mm/min. */
  maxFeedMmPerMin?: number;
  /** Continuous spindle power, kW — what decides whether a cut is possible, not just fast. */
  spindlePowerKw?: number;
}

export interface CutRequest {
  tool: CuttingTool;
  materialId: string;
  /** Axial depth of cut, mm — how deep the cutter goes. */
  depthOfCutMm: number;
  /** Radial width of cut, mm. Defaults to a full-diameter slot, which is the hardest case. */
  widthOfCutMm?: number;
  /** Override the material table's cutting speed with tooling-manufacturer data, m/min. */
  surfaceSpeedMPerMin?: number;
  /** Override the computed chip load, mm/tooth. */
  chipLoadMm?: number;
  limits?: MachineLimits;
}

export interface CutResult {
  spindleRpm: number;
  feedMmPerMin: number;
  /** Chip load actually achieved, mm/tooth — the quantity that is preserved through clamping. */
  chipLoadMm: number;
  /** Surface speed actually achieved, m/min. */
  surfaceSpeedMPerMin: number;
  /** Material removal rate, cm³/min. */
  removalRateCm3PerMin: number;
  /** Cutting power required at the tool, kW. */
  cuttingPowerKw: number;
  /** Which limits bit, in the order they were applied. Empty when nothing was clamped. */
  limits: CutLimit[];
  /** Things a machinist would say out loud. Not decoration — see the header on thin chips. */
  warnings: string[];
}

/** Below this, the edge rubs instead of cutting: heat instead of chips, and a work-hardened surface. */
const RUBBING_CHIP_LOAD_MM = 0.02;

/**
 * Chip load scales with cutter diameter — a 1 mm cutter cannot take the bite a 12 mm one can, and the
 * relationship is closer to linear-in-diameter than constant. Anchored on the table's 6 mm value and
 * clamped so a very large or very small cutter does not extrapolate into nonsense.
 */
function chipLoadFor(material: StockMaterial, diameterMm: number): number {
  const scaled = material.chipLoadMmAt6mm * (diameterMm / 6);
  return Math.max(
    material.chipLoadMmAt6mm * 0.25,
    Math.min(material.chipLoadMmAt6mm * 2.5, scaled),
  );
}

/**
 * Recommend spindle speed and feed for one cut, honouring the machine's limits.
 *
 * Throws on inputs that describe no cut (a zero-diameter tool, a flute-less cutter, an unknown material)
 * rather than returning zeros — a feed of 0 mm/min reads as "very conservative" and is actually "this
 * program will sit still while the spindle runs".
 */
export function evaluateCut(req: CutRequest): CutResult {
  const { tool } = req;
  if (!(tool.diameterMm > 0)) throw new Error("feeds: tool diameter must be positive");
  if (!Number.isInteger(tool.flutes) || tool.flutes < 1) {
    throw new Error("feeds: a cutter needs at least one flute");
  }
  if (!(req.depthOfCutMm > 0)) throw new Error("feeds: depth of cut must be positive");
  const material = stockMaterial(req.materialId);
  if (!material) {
    throw new Error(
      `feeds: unknown material "${req.materialId}" — one of ${STOCK_MATERIALS.map((m) => m.id).join(", ")}`,
    );
  }

  const widthOfCutMm = req.widthOfCutMm ?? tool.diameterMm;
  const warnings: string[] = [];
  const limits: CutLimit[] = [];

  // HSS runs at roughly 40% of carbide's surface speed in the same material. Stated once here rather
  // than as a second column in the table, because it is a property of the TOOL, not of the stock.
  const hssFactor = tool.material === "hss" ? 0.4 : 1;
  const vc = req.surfaceSpeedMPerMin ?? material.carbideVcMPerMin * hssFactor;

  let rpm = (1000 * vc) / (Math.PI * tool.diameterMm);
  const chipLoad = req.chipLoadMm ?? chipLoadFor(material, tool.diameterMm);

  const lim = req.limits ?? {};
  if (lim.maxSpindleRpm !== undefined && rpm > lim.maxSpindleRpm) {
    rpm = lim.maxSpindleRpm;
    limits.push("clamped_rpm_max");
  }
  if (lim.minSpindleRpm !== undefined && rpm < lim.minSpindleRpm) {
    rpm = lim.minSpindleRpm;
    limits.push("clamped_rpm_min");
  }

  // THE POINT OF THE CLAMP: the feed is derived from the rpm the machine will actually run, so chip load
  // is preserved. Leaving the feed at the unclamped number is what breaks the tool.
  let feed = chipLoad * tool.flutes * rpm;
  let achievedChipLoad = chipLoad;
  if (lim.maxFeedMmPerMin !== undefined && feed > lim.maxFeedMmPerMin) {
    feed = lim.maxFeedMmPerMin;
    limits.push("clamped_feed_max");
    // Now chip load is the consequence rather than the input, and it may have fallen into rubbing.
    achievedChipLoad = feed / (tool.flutes * rpm);
  }

  if (achievedChipLoad < RUBBING_CHIP_LOAD_MM) {
    warnings.push(
      `chip load is ${achievedChipLoad.toFixed(4)} mm/tooth, below ${RUBBING_CHIP_LOAD_MM} — the edge will rub rather than cut, generating heat and work-hardening the surface. Reduce spindle speed rather than feed.`,
    );
  }
  if (req.depthOfCutMm > tool.diameterMm) {
    warnings.push(
      `depth of cut (${req.depthOfCutMm} mm) exceeds the cutter diameter (${tool.diameterMm} mm) — deflection and chip evacuation both get worse fast beyond 1xD.`,
    );
  }
  if (widthOfCutMm >= tool.diameterMm) {
    warnings.push(
      "full-width slotting: the cutter is engaged on both sides with nowhere for chips to go. Take a lighter depth than a profiling pass, or trochoid it.",
    );
  }

  const removalRateCm3PerMin = (req.depthOfCutMm * widthOfCutMm * feed) / 1000;
  const cuttingPowerKw = (removalRateCm3PerMin * material.kcNPerMm2) / 60000;
  if (lim.spindlePowerKw !== undefined && cuttingPowerKw > lim.spindlePowerKw) {
    warnings.push(
      `this cut needs ${cuttingPowerKw.toFixed(2)} kW at the tool but the spindle is rated ${lim.spindlePowerKw} kW — it will stall or bog. Reduce depth or width of cut, not feed.`,
    );
  }

  return {
    spindleRpm: Math.round(rpm),
    feedMmPerMin: Math.round(feed),
    chipLoadMm: achievedChipLoad,
    surfaceSpeedMPerMin: (Math.PI * tool.diameterMm * rpm) / 1000,
    removalRateCm3PerMin,
    cuttingPowerKw,
    limits,
    warnings,
  };
}
