/**
 * THE LAYOUT'S CONSTRAINT MODEL — the board's design intent, read from the board file (`<netclass>`, `<diffpair>`,
 * `<group>`, `<keepout>`, `<thermal>`, `<objective>`; docs/eda-layout.md).
 *
 * The join folds each constraint element into the board node's `constraints` (`model/board-code.ts`). This module
 * reads them, checks them against the circuit (a net or a part a constraint names must exist), and resolves the
 * rules of each net. The placer, the router, the layout score and the layout checks all read the one model, so a
 * decision of one is auditable by the others. Edits (`setConstraint`, `removeConstraint`) change the board node; the
 * write-back writes each one into the file as its element.
 *
 * PURE: a graph in, a model or a new graph out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { boardNode, boardParams, documentNetlist, readParts, stackOf } from "../../model/circuit";
import { UNIT_MM } from "../../model/layer-stack";
import { lineGeometry, widthForImpedance } from "./impedance";
import { KICAD_MIN_ANNULAR_RING } from "../model/design-rules";

export type NetKind = "signal" | "power" | "ground" | "noisy" | "sensitive" | "highspeed";
export type KeepoutKind = "track" | "via" | "component" | "pour";

export interface NetClass {
  constraint: "netclass";
  name: string;
  /** Net names; a name ending in `*` matches by prefix. */
  nets: string[];
  kind?: NetKind;
  /** The width the router lays. */
  width?: number;
  /** The narrowest track allowed (a neck-down); `width` when absent. */
  minWidth?: number;
  clearance?: number;
  /** The least gap from its copper to the board edge, and to a hole. */
  edgeClearance?: number;
  holeClearance?: number;
  /** Its rules on inner copper layers (KiCad's `(layer inner)`). */
  inner?: { clearance?: number; width?: number; minWidth?: number };
  /** The fewest thermal spokes a pad of its nets needs to a pour (KiCad's `min_resolved_spokes`). */
  minSpokes?: number;
  viaDiameter?: number;
  viaDrill?: number;
  current?: number;
  criticality?: number;
  maxLength?: number;
  maxVias?: number;
  impedance?: number;
}
export interface DiffPair {
  constraint: "diffpair";
  name: string;
  positive: string;
  negative: string;
  gap?: number;
  width?: number;
  impedance?: number;
  maxSkew?: number;
}
export interface Group {
  constraint: "group";
  name: string;
  parts: string[];
  /** [x0, y0, x1, y1] in board mm. */
  region?: [number, number, number, number];
  /** A part (".J1") or a pin (".J1 > .pin5"). */
  near?: string;
  maxDistance?: number;
  /** 0 (free) to 1 (held where it is). */
  conviction?: number;
  /** The side its parts sit on; `any` lets the placer turn each part over where that costs less. */
  side?: "top" | "bottom" | "any";
  /** The board edge its parts sit against, their mating side facing out (an edge connector). */
  edge?: EdgeName;
  /** The side of each part's footprint (in its own frame, unturned) that mates; by default the courtyard's side farthest from the pads. */
  mating?: EdgeName;
}
/** A side of a box in board coordinates (Y down): `top` is the least Y. */
export type EdgeName = "left" | "right" | "top" | "bottom";
export interface Keepout {
  constraint: "keepout";
  name?: string;
  points: [number, number][];
  /** Copper layers; all when absent. */
  layers?: string[];
  /** What may not be there; everything when absent. */
  no?: KeepoutKind[];
}
export interface Thermal {
  constraint: "thermal";
  name: string;
  parts: string[];
  watts: number;
  spacing?: number;
  awayFrom?: string[];
  distance?: number;
}
export interface Objective {
  constraint: "objective";
  weights: Partial<Record<ScoreTerm, number>>;
}
/** Nets that run together: where their tracks run side by side they are parallel, at one pitch (`checks.ts` bus). */
export interface Bus {
  constraint: "bus";
  name: string;
  /** Net names, in no order; a name ending in `*` matches by prefix. */
  nets: string[];
  /** The distance between the centres of two neighbouring tracks (mm); absent: the one pitch the bus has most. */
  pitch?: number;
}
/**
 * How the board is made (`<fab>`, docs/formats.md § logistics): the house that makes it and what it can make. The
 * board's own facts (layers, thickness, copper) stay on the board and are not restated here.
 */
export interface Fab {
  constraint: "fab";
  /** The house's offer: its name is the fab house, its price is per board. */
  suppliers?: Record<string, unknown>[];
  finish?: string;
  mask?: string;
  silk?: string;
  minTrack?: number;
  minSpace?: number;
  minDrill?: number;
  minAnnularRing?: number;
  minViaDiameter?: number;
  /** The least gap from copper to a hole, and between two holes (mm). */
  minHoleClearance?: number;
  minHoleToHole?: number;
  minEdgeClearance?: number;
  /** The house fills and caps a via in a pad: a net's via may stand in that net's own pads. */
  viaInPad?: boolean;
  maxLayers?: number;
  thicknesses?: number[];
  assembly?: { house?: string; sides?: ("top" | "bottom")[] };
  inspection?: Record<string, unknown>;
  compliance?: Record<string, unknown>;
  shipping?: Record<string, unknown>;
}
export type Constraint = NetClass | DiffPair | Group | Keepout | Thermal | Objective | Bus | Fab;

/** The terms of the layout score (`score.ts`), each a number that is better smaller. */
export const SCORE_TERMS = [
  "unrouted",
  "drc",
  "overlap",
  "offBoard",
  "keepout",
  "region",
  "near",
  "thermal",
  "emi",
  "wirelength",
  "vias",
  "detour",
  "length",
  "skew",
  "nonOctolinear",
  "width",
  "edge",
  "bends",
] as const;
export type ScoreTerm = (typeof SCORE_TERMS)[number];

/**
 * The weights when the board states none. A broken rule outweighs every preference: an unrouted connection, a
 * DRC error, an overlap, copper in a keep-out. Then the declared placement intent, then the length of the copper.
 */
export const DEFAULT_WEIGHTS: Record<ScoreTerm, number> = {
  unrouted: 1000,
  drc: 1000,
  overlap: 500,
  offBoard: 500,
  keepout: 500,
  region: 50,
  // As heavy as an overlap: a group's `near` distance is a hard constraint, not a cost the nets outweigh (EDA-20).
  near: 500,
  thermal: 50,
  emi: 50,
  wirelength: 1,
  vias: 2,
  detour: 5,
  length: 20,
  skew: 20,
  nonOctolinear: 1,
  width: 100,
  // A connector off its edge cannot mate: as heavy as a part outside its `near` distance.
  edge: 500,
  // Readability: a bend costs about as much as a millimetre of track.
  bends: 1,
};

/**
 * The rules of one net, resolved from the net classes that name it: a class naming the net itself before one whose
 * pattern matches it, then the file's order; the first class that states a property gives it.
 */
export interface NetRule {
  net: string;
  classes: string[];
  kind: NetKind;
  width: number;
  /** The narrowest track its class allows (a neck-down), when narrower than `width`. */
  minWidth?: number;
  clearance: number;
  /** The least gap from its copper to a hole: its class's `holeClearance`, never under the board's `<fab minHoleClearance>`. */
  holeClearance?: number;
  viaDiameter: number;
  viaDrill: number;
  current?: number;
  /** The width its `current` needs on this board's outer copper (IPC-2221), whether or not a class states `width`. */
  currentWidth?: number;
  /**
   * The width its `current` needs on an inner layer: IPC-2221's inner-conductor curve (half the outer constant) in the
   * board's own inner copper, so a rail inside the board is about twice as wide as the same rail outside it.
   */
  currentWidthInner?: number;
  /** The vias in parallel that carry its `current` (`viaAmpacity`), at its own drill: one per pad, at least. */
  viasForCurrent?: number;
  criticality: number;
  maxLength?: number;
  maxVias?: number;
  impedance?: number;
}

/** The rules a net has when no class names it. */
export const DEFAULT_RULE = { width: 0.25, clearance: 0.2, viaDiameter: 0.6, viaDrill: 0.3, criticality: 0.5 } as const;

export interface ConstraintModel {
  constraints: Constraint[];
  netClasses: NetClass[];
  diffPairs: DiffPair[];
  groups: Group[];
  keepouts: Keepout[];
  thermals: Thermal[];
  buses: Bus[];
  weights: Record<ScoreTerm, number>;
  /** Every net of the circuit, by name, with its rules. */
  rules: Map<string, NetRule>;
  /** Each part's conviction (0 free, 1 fixed): the most any group holding it says. */
  conviction: Map<string, number>;
  /** What the model names that the circuit does not have (a net, a part, a pin), each a sentence. */
  problems: string[];
  /**
   * The rule of a net no class names, and of copper on no net: `DEFAULT_RULE`, or what the class named `Default`
   * states (KiCad's Default class).
   */
  defaultRule?: { width: number; clearance: number; viaDiameter: number; viaDrill: number; criticality: number };
  /** The least copper ring around a via's hole (mm): the board's `<fab minAnnularRing>`, else KiCad's 0.1 mm. */
  annularRing?: number;
  /** The board's least dimensions its `<fab>` states (KiCad's board setup), each absent when it states none. */
  minima: BoardMinima;
  /** Whether a net's via may stand in its own pads: the board's `<fab viaInPad>`, false when it says nothing. */
  viaInPad: boolean;
}

/** What a board's `<fab>` says of the least copper it may have, as KiCad's board setup (`design_settings.rules`) says it. */
export interface BoardMinima {
  track?: number;
  space?: number;
  drill?: number;
  viaDiameter?: number;
  /** Copper to a hole. */
  holeClearance?: number;
  holeToHole?: number;
  edgeClearance?: number;
}

/** The `<fab>` attributes that are the board's minima, by the name `BoardMinima` gives each. */
export const FAB_MINIMA = { track: "minTrack", space: "minSpace", drill: "minDrill", viaDiameter: "minViaDiameter", holeClearance: "minHoleClearance", holeToHole: "minHoleToHole", edgeClearance: "minEdgeClearance" } as const;

/** Whether a net class's pattern names a net: an exact name, or a prefix ending in `*`. */
export const namesNet = (pattern: string, net: string) => (pattern.endsWith("*") ? net.startsWith(pattern.slice(0, -1)) : pattern === net);

/** The constraints the board node holds, as the file states them. */
export function readConstraints(graph: OpGraph): Constraint[] {
  const list = boardNode(graph)?.inputs.constraints;
  return Array.isArray(list) ? (structuredClone(list) as Constraint[]) : [];
}

/** IPC-2221's constant for a conductor in the air (an outer layer) and inside the board (an inner layer, half of it). */
const IPC_K = { outer: 0.048, inner: 0.024 } as const;

/** The cross-section (mm²) IPC-2221 asks for `amps` at a `riseC` rise, on an outer or an inner conductor. */
export function ipc2221Area(amps: number, riseC = 10, layer: keyof typeof IPC_K = "outer"): number {
  const areaMil2 = Math.pow(amps / (IPC_K[layer] * Math.pow(riseC, 0.44)), 1 / 0.725);
  return areaMil2 * 0.0254 * 0.0254;
}

/** The minimum width (mm) of a track for `amps` at a 10 °C rise in `copperMm` of copper (IPC-2221). */
export function ipc2221Width(amps: number, copperMm = 0.035, riseC = 10, layer: keyof typeof IPC_K = "outer"): number {
  return ipc2221Area(amps, riseC, layer) / copperMm;
}

/** The plating a fab house puts in a via's barrel (mm): IPC-6012 Class 3's least. No board states one. */
export const VIA_PLATING_MM = 0.025;

/**
 * The current (A) one via's barrel carries at a 10 °C rise: IPC-2221's inner-conductor curve on the barrel's copper
 * (its circumference × the plating, π × drill × plating) — the barrel is inside the board. Not a fab house's table,
 * and not IPC-2152's charts: an order for vias, as the width is for tracks.
 */
export function viaAmpacity(drillMm: number, platingMm = VIA_PLATING_MM, riseC = 10): number {
  const areaMil2 = (Math.PI * drillMm * platingMm) / (0.0254 * 0.0254);
  return IPC_K.inner * Math.pow(riseC, 0.44) * Math.pow(areaMil2, 0.725);
}

/** How many vias carry `amps` in parallel, each at the net's drill: every barrel takes its own share. */
export function viasForCurrent(amps: number, drillMm: number, platingMm = VIA_PLATING_MM): number {
  const each = viaAmpacity(drillMm, platingMm);
  return each > 0 ? Math.max(1, Math.ceil(amps / each - 1e-9)) : 1;
}

/**
 * How near the vias of one connection stand (mm): the barrels that carry a current in parallel are one rosette, and
 * the check reads them as that connection's. Two joins farther apart than this are two connections, each with its own
 * barrels.
 */
export const VIA_GROUP_MM = 1.5;

/** The constraint model of a circuit's board: every net's rules, every part's conviction, and what does not resolve. */
export function constraintModel(graph: OpGraph): ConstraintModel {
  const constraints = readConstraints(graph);
  const netClasses = constraints.filter((c): c is NetClass => c.constraint === "netclass");
  const diffPairs = constraints.filter((c): c is DiffPair => c.constraint === "diffpair");
  const groups = constraints.filter((c): c is Group => c.constraint === "group");
  const keepouts = constraints.filter((c): c is Keepout => c.constraint === "keepout");
  const thermals = constraints.filter((c): c is Thermal => c.constraint === "thermal");
  const buses = constraints.filter((c): c is Bus => c.constraint === "bus");
  const objective = constraints.find((c): c is Objective => c.constraint === "objective");
  const weights = { ...DEFAULT_WEIGHTS };
  const problems: string[] = [];
  for (const [term, w] of Object.entries(objective?.weights ?? {})) {
    if ((SCORE_TERMS as readonly string[]).includes(term)) weights[term as ScoreTerm] = w as number;
    else problems.push(`<objective> weighs ${term}, which is not a term of the layout score (${SCORE_TERMS.join(", ")})`);
  }

  // The board's least dimensions (`<fab>`, KiCad's board setup) are a floor under every class, as KiCad's DRC holds them.
  const fab = constraints.find((c): c is Fab => c.constraint === "fab");
  const minima: BoardMinima = {};
  for (const [k, attr] of Object.entries(FAB_MINIMA) as [keyof BoardMinima, keyof Fab][]) {
    const v = fab?.[attr];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) minima[k] = v;
  }
  const floor = (v: number, min: number | undefined) => Math.max(v, min ?? 0);

  const netlist = documentNetlist(graph);
  const netNames = netlist.nets.map((n) => n.name);
  const refs = new Set(readParts(graph).filter((p) => !p.params.powerSymbol).map((p) => p.params.ref));
  const pinsOf = new Map(readParts(graph).map((p) => [p.params.ref, new Set(p.params.pins.map((pin) => pin.number))]));

  // A class named Default is the board's default rule (a fine-pitch part's pads may be nearer than 0.2 mm): it holds
  // the nets no class names and the copper on no net, as KiCad's Default class does.
  const dc = netClasses.find((c) => c.name === "Default");
  const base = {
    width: floor(dc?.width ?? DEFAULT_RULE.width, minima.track),
    clearance: floor(dc?.clearance ?? DEFAULT_RULE.clearance, minima.space),
    viaDiameter: floor(dc?.viaDiameter ?? DEFAULT_RULE.viaDiameter, minima.viaDiameter),
    viaDrill: floor(dc?.viaDrill ?? DEFAULT_RULE.viaDrill, minima.drill),
    criticality: dc?.criticality ?? DEFAULT_RULE.criticality,
  };
  const rules = new Map<string, NetRule>();
  // A class or a pair that states an impedance and no width gets the width that meets it on the outer copper (the
  // layer the router lays first), from the board's <stack> (impedance.ts).
  const stack = stackOf(graph);
  const outer = stack?.layers.find((l) => l.role === "conductor")?.name ?? "F.Cu";
  // The copper a current's width is read on: the board's own outer copper (its stack's first conductor) outside the
  // board, and its first inner conductor inside it, so a board that pays for 2 oz gets the narrower track and a rail
  // on a 0.5 oz inner layer gets the wider one. A board with no stack, or one that states no thickness, is read at
  // IPC's reference 35 µm; its inner layers are read at its outer copper's (the router lays no other).
  const copperLayersMm = (stack?.layers ?? []).filter((l) => l.role === "conductor" && l.thickness! > 0).map((l) => l.thickness! * (UNIT_MM[stack!.units] ?? 1));
  const copperMm = copperLayersMm[0] ?? 0.035;
  const innerCopperMm = copperLayersMm[1] ?? copperMm;
  const impedanceWidth = (target: number, who: string, gap?: number) => {
    const g = lineGeometry(stack, outer);
    const w = typeof g === "string" ? g : widthForImpedance(g, target, gap);
    if (typeof w === "string") problems.push(`${who} asks for ${target} Ω: ${w}`);
    return typeof w === "number" ? w : undefined;
  };
  const pairWidth = new Map<string, number>();
  for (const d of diffPairs) {
    if (d.impedance === undefined || d.width !== undefined) continue;
    if (d.gap === undefined) {
      problems.push(`<diffpair ${d.name}> asks for ${d.impedance} Ω and states no gap, so no width comes from it`);
      continue;
    }
    const w = impedanceWidth(d.impedance, `<diffpair ${d.name}>`, d.gap);
    if (w !== undefined) for (const n of [d.positive, d.negative]) pairWidth.set(n, w);
  }
  const classWidth = new Map<NetClass, number | undefined>();
  for (const net of netNames) {
    // A class that names the net itself comes before one whose pattern matches it; else the file's order.
    const exact = (c: NetClass) => c.nets.includes(net);
    const classes = netClasses.filter((c) => c.nets.some((p) => namesNet(p, net))).sort((a, b) => Number(exact(b)) - Number(exact(a)));
    const first = <K extends keyof NetClass>(k: K) => classes.find((c) => c[k] !== undefined)?.[k];
    const current = first("current") as number | undefined;
    // A class that states the current and no width gets the width the current needs.
    const impedanceClass = classes.find((c) => c.impedance !== undefined || c.width !== undefined);
    if (impedanceClass?.width === undefined && impedanceClass && !classWidth.has(impedanceClass))
      classWidth.set(impedanceClass, impedanceWidth(impedanceClass.impedance!, `<netclass ${impedanceClass.name}>`));
    const fromImpedance = pairWidth.get(net) ?? (impedanceClass?.width === undefined && impedanceClass ? classWidth.get(impedanceClass) : undefined);
    const currentWidth = current !== undefined ? round(ipc2221Width(current, copperMm), 0.05) : undefined;
    const currentWidthInner = current !== undefined ? round(ipc2221Width(current, innerCopperMm, 10, "inner"), 0.05) : undefined;
    const width = floor((first("width") as number | undefined) ?? fromImpedance ?? (currentWidth !== undefined ? Math.max(base.width, currentWidth) : base.width), minima.track);
    const viaDrill = floor((first("viaDrill") as number | undefined) ?? base.viaDrill, minima.drill);
    const holeClearance = first("holeClearance") as number | undefined;
    rules.set(net, {
      net,
      classes: classes.map((c) => c.name),
      kind: (first("kind") as NetKind | undefined) ?? "signal",
      width,
      ...((first("minWidth") as number | undefined) !== undefined && (first("minWidth") as number) < width ? { minWidth: first("minWidth") as number } : {}),
      clearance: floor((first("clearance") as number | undefined) ?? base.clearance, minima.space),
      ...(holeClearance !== undefined || minima.holeClearance !== undefined ? { holeClearance: floor(holeClearance ?? 0, minima.holeClearance) } : {}),
      viaDiameter: floor((first("viaDiameter") as number | undefined) ?? base.viaDiameter, minima.viaDiameter),
      viaDrill,
      ...(current !== undefined ? { current } : {}),
      ...(currentWidth !== undefined ? { currentWidth } : {}),
      ...(currentWidthInner !== undefined ? { currentWidthInner } : {}),
      ...(current !== undefined ? { viasForCurrent: viasForCurrent(current, viaDrill) } : {}),
      criticality: (first("criticality") as number | undefined) ?? base.criticality,
      ...(first("maxLength") !== undefined ? { maxLength: first("maxLength") as number } : {}),
      ...(first("maxVias") !== undefined ? { maxVias: first("maxVias") as number } : {}),
      ...(first("impedance") !== undefined ? { impedance: first("impedance") as number } : {}),
    });
  }
  for (const c of netClasses)
    for (const p of c.nets) if (!netNames.some((n) => namesNet(p, n))) problems.push(`<netclass ${c.name}> names ${p}, and the circuit has no such net`);
  for (const d of diffPairs)
    for (const n of [d.positive, d.negative]) if (!netNames.includes(n)) problems.push(`<diffpair ${d.name}> names net ${n}, which the circuit does not have`);
  for (const b of buses)
    for (const p of b.nets) if (!netNames.some((n) => namesNet(p, n))) problems.push(`<bus ${b.name}> names ${p}, and the circuit has no such net`);
  const conviction = new Map<string, number>();
  for (const g of groups) {
    for (const ref of g.parts) {
      if (!refs.has(ref)) problems.push(`<group ${g.name}> names ${ref}, which the circuit does not have`);
      conviction.set(ref, Math.max(conviction.get(ref) ?? 0, g.conviction ?? 0));
    }
    if (g.near) {
      const t = parseNear(g.near);
      if (!t || !refs.has(t.ref)) problems.push(`<group ${g.name}> is near ${g.near}, which the circuit does not have`);
      else if (t.pin && !pinsOf.get(t.ref)?.has(t.pin)) problems.push(`<group ${g.name}> is near ${g.near}: ${t.ref} has no pin ${t.pin}`);
    }
  }
  for (const t of thermals)
    for (const ref of [...t.parts, ...(t.awayFrom ?? [])]) if (!refs.has(ref)) problems.push(`<thermal ${t.name}> names ${ref}, which the circuit does not have`);
  // A layer the board's stack does not have keeps nothing out (`In3.Cu` on a 2-layer board).
  const copper = (boardParams(graph)?.layers ?? []).map((l) => l.name).filter((n) => n.endsWith(".Cu"));
  if (copper.length)
    for (const k of keepouts)
      for (const l of k.layers ?? []) if (!copper.includes(l)) problems.push(`<keepout${k.name ? ` ${k.name}` : ""}> names the layer ${l}, which the board does not have (its copper layers: ${copper.join(", ")})`);
  const ring = fab?.minAnnularRing;
  const annularRing = typeof ring === "number" && Number.isFinite(ring) && ring >= 0 ? ring : KICAD_MIN_ANNULAR_RING;
  return { constraints, netClasses, diffPairs, groups, keepouts, thermals, buses, weights, rules, conviction, problems, defaultRule: base, annularRing, minima, viaInPad: fab?.viaInPad === true };
}

/** `.J1 > .pin5` → { ref: "J1", pin: "5" }; `.J1` → { ref: "J1" }. */
export function parseNear(sel: string): { ref: string; pin?: string } | null {
  const m = /^\s*\.([A-Za-z0-9_#\-]+)\s*(?:>\s*\.([A-Za-z0-9_+\-]+))?\s*$/.exec(sel);
  if (!m) return null;
  return { ref: m[1]!, ...(m[2] ? { pin: /^pin(.+)$/i.exec(m[2])?.[1] ?? m[2] } : {}) };
}

/** The rule of a net, or the default rule for a net no class names (and for copper on no net). */
export function ruleOf(model: ConstraintModel, net: string | null | undefined): NetRule {
  return (net ? model.rules.get(net) : undefined) ?? { net: net ?? "", classes: [], kind: "signal", ...(model.defaultRule ?? DEFAULT_RULE) };
}

/** The clearance between copper of two nets: the larger of their rules (KiCad's rule). */
export const clearanceBetween = (model: ConstraintModel, a: string | null, b: string | null) => Math.max(ruleOf(model, a).clearance, ruleOf(model, b).clearance);

const round = (v: number, step: number) => Math.ceil(v / step - 1e-9) * step;

// ── edits ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Each constraint element's attributes, and the ones it needs (the SDK's `pcb` elements check the rest). */
const ATTRIBUTES: Record<Constraint["constraint"], { all: string[]; needs: string[] }> = {
  netclass: { all: ["name", "nets", "kind", "width", "minWidth", "clearance", "edgeClearance", "holeClearance", "inner", "minSpokes", "viaDiameter", "viaDrill", "current", "criticality", "maxLength", "maxVias", "impedance"], needs: ["name", "nets"] },
  diffpair: { all: ["name", "positive", "negative", "gap", "width", "impedance", "maxSkew"], needs: ["name", "positive", "negative"] },
  group: { all: ["name", "parts", "region", "near", "maxDistance", "conviction", "side", "edge", "mating"], needs: ["name", "parts"] },
  keepout: { all: ["name", "points", "layers", "no"], needs: ["points"] },
  thermal: { all: ["name", "parts", "watts", "spacing", "awayFrom", "distance"], needs: ["name", "parts", "watts"] },
  bus: { all: ["name", "nets", "pitch"], needs: ["name", "nets"] },
  objective: { all: ["weights"], needs: ["weights"] },
  fab: {
    all: ["suppliers", "finish", "mask", "silk", "minTrack", "minSpace", "minDrill", "minAnnularRing", "minViaDiameter", "minHoleClearance", "minHoleToHole", "minEdgeClearance", "viaInPad", "maxLayers", "thicknesses", "assembly", "inspection", "compliance", "shipping"],
    needs: [],
  },
};

/**
 * A constraint from its element's tag, name and attributes, or why not: an attribute the element does not read, one
 * it needs and lacks, a number that is not one, a list of names that is not one. The board file runs it again through
 * the SDK, which checks the rest (ranges, kinds).
 */
export function constraintOf(tag: string, name: string | undefined, attributes: Record<string, unknown> = {}): Constraint {
  const spec = ATTRIBUTES[tag as Constraint["constraint"]];
  if (!spec) throw new Error(`<${tag}> is not a constraint (${Object.keys(ATTRIBUTES).join(", ")})`);
  const attrs: Record<string, unknown> = { ...(name !== undefined ? { name } : {}), ...attributes };
  for (const k of Object.keys(attrs)) if (!spec.all.includes(k)) throw new Error(`<${tag}> does not read ${k} (it reads ${spec.all.join(", ")})`);
  for (const k of spec.needs) if (attrs[k] === undefined) throw new Error(`<${tag}> needs ${k}`);
  const numbers = ["width", "minWidth", "clearance", "edgeClearance", "holeClearance", "minSpokes", "viaDiameter", "viaDrill", "current", "criticality", "maxLength", "maxVias", "impedance", "gap", "maxSkew", "maxDistance", "conviction", "watts", "spacing", "distance", "pitch", "minTrack", "minSpace", "minDrill", "minAnnularRing", "minViaDiameter", "minHoleClearance", "minHoleToHole", "minEdgeClearance", "maxLayers"];
  const lists = ["nets", "parts", "awayFrom", "layers", "no"];
  for (const [k, v] of Object.entries(attrs)) {
    if (numbers.includes(k) && !(typeof v === "number" && Number.isFinite(v))) throw new Error(`<${tag}>: ${k} is a number, not ${JSON.stringify(v)}`);
    if (lists.includes(k) && !(Array.isArray(v) && v.length && v.every((x) => typeof x === "string" && x))) throw new Error(`<${tag}>: ${k} is a list of names, not ${JSON.stringify(v)}`);
  }
  return { constraint: tag, ...attrs } as Constraint;
}

/** A `<fab>`'s attributes in the order the SDK reads and writes them (a fab's meaning is compared in that order). */
export const FAB_ATTRIBUTES: readonly string[] = ATTRIBUTES.fab.all;

const SINGLE = new Set(["objective", "fab"]);
const keyOf = (c: Constraint) => (SINGLE.has(c.constraint) ? c.constraint : "name" in c && c.name ? `${c.constraint}:${c.name}` : null);

/**
 * The graph with `c` set: the constraint of its tag and name replaced, else added. The write-back writes it as its
 * element (a changed attribute in place, a new element after the others).
 */
export function setConstraint(graph: OpGraph, c: Constraint): OpGraph {
  const node = boardNode(graph);
  if (!node) throw new Error("the circuit has no board: create the board before its constraints");
  const list = readConstraints(graph);
  const key = keyOf(c);
  const at = key ? list.findIndex((x) => keyOf(x) === key) : -1;
  const clean = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as Constraint;
  const next = at >= 0 ? list.map((x, i) => (i === at ? clean : x)) : [...list, clean];
  return { ...graph, nodes: { ...graph.nodes, [node.id]: { ...node, inputs: { ...node.inputs, constraints: next } } } };
}

/** The graph without the constraint of this tag and name. */
export function removeConstraint(graph: OpGraph, constraint: Constraint["constraint"], name?: string): OpGraph {
  const node = boardNode(graph);
  if (!node) throw new Error("the circuit has no board");
  const list = readConstraints(graph);
  const key = SINGLE.has(constraint) ? constraint : `${constraint}:${name}`;
  const next = list.filter((x) => keyOf(x) !== key);
  if (next.length === list.length) throw new Error(`the board has no <${constraint}${name ? ` ${name}` : ""}>`);
  const { constraints: _c, ...inputs } = node.inputs;
  return { ...graph, nodes: { ...graph.nodes, [node.id]: { ...node, inputs: next.length ? { ...inputs, constraints: next } : inputs } } };
}
