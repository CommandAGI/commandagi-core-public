// DesignRules — net-class-aware design rule model built from a .kicad_pro project.
// Parses net classes via parsePro, maps each net name to its owning class, and
// exposes clearance/track-width lookups with graceful fallbacks. Units are mm.
import { parsePro, NetClass } from "../kicad-pro";

export interface NetClassRule {
  name: string;
  clearance: number;
  trackWidth: number;
  viaDiameter: number;
  viaDrill: number;
  nets: string[];
  /** The narrowest track allowed (a neck-down); `trackWidth` when absent. */
  minTrackWidth?: number;
  /** The least gap from the class's copper to the board edge, and to a hole (a hole of no copper: an NPTH pad). */
  edgeClearance?: number;
  holeClearance?: number;
  /** The fewest thermal spokes a pad of the class needs to a pour (KiCad's `min_resolved_spokes`). */
  minSpokes?: number;
  /** The rules on inner copper layers (KiCad's `(layer inner)`). */
  inner?: { clearance?: number; trackWidth?: number; minTrackWidth?: number };
}

/** A copper layer between the outer two (`In1.Cu` …): where a class's `inner` rules hold. */
export const isInnerLayer = (layer: string | undefined) => !!layer && /^In\d+\.Cu$/.test(layer);

/** KiCad's default board setup: Minimum annular width (mm). */
export const KICAD_MIN_ANNULAR_RING = 0.1;

const FALLBACK = {
  clearance: 0.2,
  trackWidth: 0.2,
  viaDiameter: 0.6,
  viaDrill: 0.3,
};

function ruleFromClass(c: NetClass, fallback = FALLBACK): NetClassRule {
  return {
    name: c.name || "Default",
    clearance: numOr(c.clearance, fallback.clearance),
    trackWidth: numOr(c.track_width, fallback.trackWidth),
    viaDiameter: numOr(c.via_diameter, fallback.viaDiameter),
    viaDrill: numOr(c.via_drill, fallback.viaDrill),
    nets: Array.isArray(c.nets) ? c.nets.slice() : [],
  };
}

function numOr(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** KiCad's least through hole when a board setup states none (its `min_through_hole_diameter` default). */
export const KICAD_MIN_THROUGH_HOLE = 0.3;

export class DesignRules {
  readonly classes: NetClassRule[];
  private readonly byNet: Map<string, NetClassRule>;
  private readonly _default: NetClassRule;
  /** The least copper ring around a via's hole (the board setup's; KiCad's default when it states none). */
  readonly annularRing: number;
  /**
   * The board setup's least gaps (KiCad's `min_hole_clearance`, `min_hole_to_hole`, `min_copper_edge_clearance`): a
   * floor under every class's own, absent when the setup states none.
   */
  readonly holeClearance?: number;
  readonly holeToHole?: number;
  readonly edgeClearance?: number;
  /** The least hole a pad or a via may have (KiCad's `min_through_hole_diameter`; its 0.3 mm when the setup states none). */
  readonly minThroughHole: number;

  private constructor(classes: NetClassRule[], annularRing = KICAD_MIN_ANNULAR_RING, gaps: { holeClearance?: number; holeToHole?: number; edgeClearance?: number; minThroughHole?: number } = {}) {
    this.classes = classes;
    this.annularRing = annularRing;
    this.holeClearance = gaps.holeClearance;
    this.holeToHole = gaps.holeToHole;
    this.edgeClearance = gaps.edgeClearance;
    this.minThroughHole = gaps.minThroughHole ?? KICAD_MIN_THROUGH_HOLE;
    this.byNet = new Map();
    // Pick the Default class (case-insensitive) as fallback; else first class; else hard fallback.
    const dflt = classes.find((c) => c.name.toLowerCase() === "default") ||
      classes[0] || { name: "Default", ...FALLBACK, nets: [] };
    this._default = dflt;
    // Map every net listed in a class to that class's rule.
    for (const c of classes) {
      for (const net of c.nets) {
        if (this.byNet.has(net) && this.byNet.get(net) !== c)
          throw new Error(`Net ${net} belongs to more than one net class`);
        this.byNet.set(net, c);
      }
    }
  }

  static fromProjectText(proText: string, name = "project"): DesignRules {
    // Parsing for enforcement must not use the metadata reader's recovery fallback.
    const raw = JSON.parse(proText);
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("Board rules must be a JSON object");
    if (raw.net_settings?.classes !== undefined && !Array.isArray(raw.net_settings.classes))
      throw new Error("Net classes must be an array");
    if (raw.net_settings?.netclass_patterns?.length)
      throw new Error(
        "Pattern-based net class assignments are not supported; assign nets explicitly",
      );
    const meta = parsePro(proText, name);
    const seen = new Set<string>();
    for (const c of meta.netClasses) {
      if (typeof c.name !== "string" || !c.name.trim() || seen.has(c.name.toLowerCase()))
        throw new Error("Net class names must be nonempty and unique");
      seen.add(c.name.toLowerCase());
      for (const key of ["clearance", "track_width", "via_diameter", "via_drill"] as const) {
        const value = c[key];
        if (
          value !== undefined &&
          (typeof value !== "number" ||
            !Number.isFinite(value) ||
            (key === "clearance" ? value < 0 : value <= 0))
        )
          throw new Error(
            `Net class ${c.name}: ${key} must be ${key === "clearance" ? "nonnegative" : "positive"}`,
          );
      }
      if (
        c.nets !== undefined &&
        (!Array.isArray(c.nets) || c.nets.some((n) => typeof n !== "string" || !n))
      )
        throw new Error(`Net class ${c.name}: invalid nets`);
    }
    const minima = meta.designRules ?? {};
    for (const [key, value] of Object.entries(minima))
      if (
        value !== undefined &&
        (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      )
        throw new Error(`Board minimum ${key} must be nonnegative`);
    const declaredDefault = meta.netClasses.find((c) => c.name.toLowerCase() === "default");
    const defaults = declaredDefault ? ruleFromClass(declaredDefault) : { ...FALLBACK };
    const classes = meta.netClasses.map((c) => ruleFromClass(c, defaults));
    if (!declaredDefault) classes.unshift({ name: "Default", ...FALLBACK, nets: [] });
    for (const c of classes) {
      c.clearance = Math.max(c.clearance, minima.minClearance ?? 0);
      c.trackWidth = Math.max(c.trackWidth, minima.minTrackWidth ?? 0);
      c.viaDiameter = Math.max(c.viaDiameter, minima.minViaDiameter ?? 0);
      c.viaDrill = Math.max(c.viaDrill, minima.minThroughHole ?? 0);
      if (c.viaDrill >= c.viaDiameter)
        throw new Error(`Net class ${c.name}: via drill must be smaller than via diameter`);
    }
    const assignments = raw.net_settings?.netclass_assignments ?? {};
    for (const [net, className] of Object.entries(assignments)) {
      const target = classes.find((c) => c.name === className);
      if (!target) throw new Error(`Net ${net}: unknown net class ${className}`);
      target.nets.push(net);
    }
    return new DesignRules(classes, minima.minAnnularRing, { holeClearance: minima.minHoleClearance, holeToHole: minima.minHoleToHole, edgeClearance: minima.minEdgeClearance, minThroughHole: minima.minThroughHole });
  }

  defaultRule(): NetClassRule {
    return this._default;
  }

  ruleForNet(netName: string): NetClassRule {
    return this.byNet.get(netName) || this._default;
  }

  /** The least gap from a net's copper to a hole of no copper (an NPTH pad): its class's, never under the board's. */
  holeClearanceFor(netName: string): number | undefined {
    const own = this.ruleForNet(netName).holeClearance;
    return own === undefined ? this.holeClearance : Math.max(own, this.holeClearance ?? 0);
  }

  /** The least gap from a net's copper to the board edge: its class's, never under the board's. */
  edgeClearanceFor(netName: string): number | undefined {
    const own = this.ruleForNet(netName).edgeClearance;
    return own === undefined ? this.edgeClearance : Math.max(own, this.edgeClearance ?? 0);
  }

  /** Max of the two nets' clearances (the governing pairwise clearance), on `layer` when given. */
  clearanceBetween(netA: string, netB: string, layer?: string): number {
    const of = (r: NetClassRule) => (isInnerLayer(layer) ? (r.inner?.clearance ?? r.clearance) : r.clearance);
    return Math.max(of(this.ruleForNet(netA)), of(this.ruleForNet(netB)));
  }

  /** The narrowest track a net may have on `layer`. */
  minTrackWidthFor(netName: string, layer?: string): number {
    const r = this.ruleForNet(netName);
    const outer = r.minTrackWidth ?? r.trackWidth;
    return isInnerLayer(layer) ? (r.inner?.minTrackWidth ?? r.inner?.trackWidth ?? outer) : outer;
  }

  trackWidthFor(netName: string): number {
    return this.ruleForNet(netName).trackWidth;
  }
}
