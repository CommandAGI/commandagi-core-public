/**
 * THE ROUTER — negotiated-congestion routing (PathFinder) on a grid over the board's copper layers, driven by the
 * constraint model's net rules (docs/eda-layout.md § routing). It is the board's one router: the layout loop, the
 * agent's `pcb_route_nets`, and (one connection at a time, `routePath`) the interactive shove and the diff pair.
 *
 * - Each net has its rule (`constraints.ts` `ruleOf`): track width, clearance, via. Nets of one width and clearance
 *   share a routing class. For each class the board holds, per layer, which cells a track centre of that class may
 *   use: a cell is blocked by copper of another net nearer than the larger clearance of the two nets plus both half
 *   widths, by the board edge (the edge clearance), and by a keep-out. A via has its own map: it is a through via, so
 *   it keeps its rule from other nets' copper on every copper layer (the pair's clearance and its radius, no margin:
 *   a via stands on a cell centre, so the distance is exact), its hole from the holes (the board's hole to hole) and
 *   its copper from a hole of no copper (the board's copper to a hole). In its own net's pad it stands only where the
 *   board's `<fab viaInPad>` says the house fills and caps it; else its ring keeps off its own pads.
 * - What a net still needs is read from the board's declared topology, as the ratsnest reads it: its islands (pads
 *   and copper joined by declared contacts). Copper the router was not asked to rip up stays; it is part of its
 *   net's islands. A net is routed as a tree: from the island it starts on to the nearest island it does not reach
 *   yet, by A* (eight directions, a via to change layer), from any pad, via or run point of the tree to any of the
 *   island's. Where a point of the tree and a point of the island coincide on a routing layer and one is a run point
 *   that holds no declaration yet, the run point is declared on the other (a junction), with no copper laid.
 * - Nets negotiate: a cell another net already uses costs more, and more each round it stays shared (its history);
 *   nets that share a cell are routed again, until no two nets share one. A last round routes each net still in
 *   conflict with every other net's copper as a hard obstacle; what it cannot route is reported, by net and ends,
 *   never laid.
 * - When the board's classes state noisy and sensitive nets, a sensitive net pays for the field of the noisy copper
 *   along its path (`emi.ts`), so it bends away from it.
 * - Every cell check keeps a margin over the rule for the copper between two cell centres, so the result passes the
 *   design rule check with the same rules (`drc.ts`), which the layout loop runs after it.
 *
 * The result is committed to the board as runs and vias, each run's ends landing on what they touch (a pad, a via, a
 * point of a run), so the board in code says them (`from`, `to`).
 *
 * PURE: a board and a model in, copper on the board out.
 */
import { copperTopology } from "../engine/copper-topology";
import { fillZone } from "../engine/zone-fill";
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import { flattenChain } from "@commandagi/2d-core/geometry/values";
import { pointInPoly, rotate, type Pt } from "../core/geometry";
import { refuseNonPlanar, type BoardContact, type BoardView, type DocumentBoard, type RouteContact } from "../model/board-view";
import type { PadView, ZoneView } from "../model/types";
import { boardProfile } from "../model/board-outline";
import { loopPolygon, type ProfileLoop } from "../export/step-assembly";
import { DEFAULT_DRC_RULES } from "../engine/drc";
import { ZONE_FILL_DEFAULTS } from "../model/kicad-forms";
import { clearanceBetween, namesNet, ruleOf, VIA_GROUP_MM, type ConstraintModel, type Keepout, type NetRule } from "./constraints";
import { emitterStrength, FIELD_R0, type Emitter } from "./emi";
import { inPolygon, padDistance, segmentDistance } from "./geometry";

export interface LayoutRouteOptions {
  /** The nets to route (default: every net). */
  nets?: string[];
  /** Rip up the nets' copper first and route each whole. Otherwise their copper stays and only what is open is routed. @default false */
  ripUp?: boolean;
  /**
   * The copper layers tracks may use (default: every copper layer of the board that holds no plane, `routingLayers`).
   * Vias are through vias, so a plane layer is crossed only by vias.
   */
  layers?: string[];
  /** The grid pitch (mm). @default 0.25 */
  grid?: number;
  /** Negotiation rounds before the last, strict round. @default 40 */
  rounds?: number;
  /** The least gap between copper and the board edge (mm). @default 0.5 */
  edgeClearance?: number;
  /** The least gap between a hole and a via's hole (mm). @default 0.25 */
  holeClearance?: number;
  /**
   * The length of track a via is worth (mm): the search pays it each time a path changes layer, so it lays only the
   * vias the score is willing to pay for. @default the board's `<objective>`: its `vias` weight over its `wirelength`
   * weight (2 mm)
   */
  viaCost?: number;
  /**
   * The length of track a bend is worth (mm): the search pays it each time a path turns, so it aims for the fewer bends
   * the score counts. @default the board's `<objective>`: its `bends` weight over its `wirelength` weight (1 mm)
   */
  bendCost?: number;
  /** What a millimetre of a sensitive net costs, in millimetres of track, per unit of the noisy nets' field. @default 10 */
  fieldWeight?: number;
  /** Stop negotiating at this time (ms since the epoch); the strict round still runs. */
  deadline?: number;
}

export interface UnroutedLink {
  net: string;
  from: string;
  to: string;
  reason: string;
}

export interface LayoutRouteResult {
  /** Nets that were open and whose every island is now reached. */
  routed: string[];
  unrouted: UnroutedLink[];
  complete: boolean;
  /** Connections made: paths laid, junctions declared and plane fan-outs. */
  connections: number;
  vias: number;
  /** Of the vias, those that join a pad to its net's plane on a layer the router does not use (`planeFanout`). */
  planeVias?: number;
  /** The copper layers the router used. */
  layers: string[];
  /** The board's plane layers (`planeLayers`): no track of the router is on them, only its vias pass through. */
  planes: string[];
  /** Track length laid (mm). */
  length: number;
  /** Negotiation rounds run, and the nets still sharing a cell after them (before the strict round). */
  rounds: number;
  sharedAfterRounds: number;
  /** The noisy nets' field along the sensitive nets' new copper (field × mm), when the board states both kinds. */
  fieldExposure?: number;
  ms: number;
}

/** A clearance margin over each rule, for the copper between two cell centres (see the header). */
const MARGIN = 0.035;
/**
 * What a via's distances keep over the rule: a via stands on a cell centre, so its distance to fixed copper is exact,
 * and this is only the rounding of a cell's point (`round4`).
 */
const VIA_EPS = 0.001;
/**
 * What a path pays (mm of track) to meet a row pin off its axis (`statesOf`): more than its row access's stub (three
 * cells at most) and the turns into it, so a pin whose axis is open is met on it. 1 mm let the 0.4 mm-pitch QFN of
 * route.test.ts end off its axis at 0.25 mm.
 */
const OFF_AXIS_COST = 2;
/** What a cell of another net's thermal spoke costs a track, in cells of length (`padWays`). */
const SPOKE_COST = 6;
/** A failed search that expanded more states than this builds its net's static reach (`gridSearch`). */
const REACH_AFTER = 20_000;
/** The nets whose static reach is kept (`gridSearch`): an Int32Array of every state each. */
const REACH_KEEP = 64;
/**
 * The negotiation ends when the mean number of nets in conflict over this many rounds is no lower than over the rounds
 * before them. The hub (2026-11-14): about 250 of 370 nets stayed in conflict from round 10 to 40, and those rounds were
 * 246 s of its 305 s of search; R1E's tile still lowers its count at round 40, so it runs all of them.
 */
const STALL_ROUNDS = 10;
/** How far a fine-pitch pin's escape reaches past its pad (mm). */
const ESCAPE_LENGTH = 1;
/** Pads nearer than this (centre to centre, mm) on one footprint are fine pitch: each pin's escape is kept open. */
const FINE_PITCH = 0.8;
/** What a cell of a net's least width costs where its full width is not free, in cells of length. */
const NECK_COST = 4;
/** The sagitta an arc's chords keep to (`flattenChain`), and what each chord is grown by on each side to hold it. */
const ARC_CHORD = 0.01;
/** How far the field of one emitter is counted (mm). */
const FIELD_REACH = 10;
/** What a cell costs a pair's second net (per cell of length, over its usual cost) where it is not at the pair's spacing. */
const COUPLE_COST = 1;
/** The least a turn costs a path (cells of length): among paths of one length, the one that turns least. */
const TURN_COST = 0.2;
const DIRS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

// ── the grid: static obstacles per routing class ─────────────────────────────────────────────────────────────────

/** A routing class: half the track width, the clearance, the via's radius and drill, and its copper's gap to a hole. */
interface RouteClass {
  hw: number;
  cl: number;
  rv: number;
  drill: number;
  /** The least gap from its copper to a hole (its rule's `holeClearance`); absent: the copper's clearance. */
  hcl?: number;
}

interface GridSetup {
  layers: string[];
  g: number;
  edge: number;
  /** The least gap between two holes (mm). */
  holeClr: number;
  /** A net's via may stand in its own pads (`<fab viaInPad>`). */
  viaInPad?: boolean;
  classes: RouteClass[];
  /** The clearance of copper on a net (code). */
  clOf: (net: number) => number;
  keepouts: readonly Keepout[];
  /** Closed rings no track or via centre may enter, as given. */
  rings?: readonly (readonly Pt[])[];
  /** Points the box must hold (a connection's ends). */
  include?: readonly Pt[];
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * The board's cells and, per class, what blocks them: `trackStatic[k * L + l]` and `viaStatic[k]` hold 0 (free), -1
 * (blocked for every net) or the one net (code) whose copper is there.
 */
function routingGrid(doc: BoardView, s: GridSetup) {
  const { layers, g, classes } = s;
  const L = layers.length, K = classes.length;
  const copperLayers = new Set(doc.copperLayers());
  const outline = outlineBox(doc);
  // With no outline: the extent of the board's drawings and copper, with room to go around it.
  let box: Box = outline ?? grow(copperExtent(doc), Math.max(2, g * 4));
  for (const p of s.include ?? []) box = { minX: Math.min(box.minX, p.x - 2 * g), minY: Math.min(box.minY, p.y - 2 * g), maxX: Math.max(box.maxX, p.x + 2 * g), maxY: Math.max(box.maxY, p.y + 2 * g) };
  const cols = Math.floor((box.maxX - box.minX) / g + 1e-9) + 1;
  const rows = Math.floor((box.maxY - box.minY) / g + 1e-9) + 1;
  const N = cols * rows;
  const cx = (c: number) => box.minX + (c % cols) * g;
  const cy = (c: number) => box.minY + Math.floor(c / cols) * g;
  const at = (c: number): Pt => ({ x: round4(cx(c)), y: round4(cy(c)) });
  const cellOf = (p: Pt) => {
    const i = Math.round((p.x - box.minX) / g), j = Math.round((p.y - box.minY) / g);
    return i < 0 || j < 0 || i >= cols || j >= rows ? -1 : j * cols + i;
  };
  /** Every cell whose centre is within the box [x0, y0, x1, y1]. */
  const cellsIn = (x0: number, y0: number, x1: number, y1: number, each: (c: number, p: Pt) => void) => {
    const i0 = Math.max(0, Math.ceil((x0 - box.minX) / g - 1e-9)), i1 = Math.min(cols - 1, Math.floor((x1 - box.minX) / g + 1e-9));
    const j0 = Math.max(0, Math.ceil((y0 - box.minY) / g - 1e-9)), j1 = Math.min(rows - 1, Math.floor((y1 - box.minY) / g + 1e-9));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) each(j * cols + i, { x: box.minX + i * g, y: box.minY + j * g });
  };

  const allPads: PadView[] = [];
  for (const fp of doc.footprints()) for (const pad of fp.pads) allPads.push(pad);
  const trackStatic = Array.from({ length: K * L }, () => new Int32Array(N));
  const viaStatic = Array.from({ length: K }, () => new Int32Array(N));
  const mark = (arr: Int32Array, c: number, owner: number) => {
    const v = arr[c]!;
    if (v === 0) arr[c] = owner;
    else if (v !== owner) arr[c] = -1;
  };
  const layerIndex = (name: string) => layers.indexOf(name);
  // A hole of no copper (an NPTH pad) is in every layer, whatever copper layers its pad names.
  const isHole = (pad: PadView) => pad.padType === "np_thru_hole";
  const padLayers = (pad: PadView): number[] =>
    isHole(pad) || pad.layers.some((l) => l === "*.Cu" || l === "F&B.Cu") ? layers.map((_, i) => i) : pad.layers.map(layerIndex).filter((i) => i >= 0);
  for (const pad of allPads) {
    const owner = (!isHole(pad) && pad.net) || -1;
    // The pad's reach from its centre is its half diagonal: a pad turned by 45° reaches past its longer half side, and
    // the cells beyond that half side were never marked (R1E's 0201s at 135°: a via 0.057 mm from one).
    const reach = Math.hypot(pad.size.w, pad.size.h) / 2;
    const onLayers = padLayers(pad);
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      // Copper keeps its clearance from another net's pad, and its gap to a hole from a hole of no copper.
      const gap = isHole(pad) ? (cls.hcl ?? Math.max(s.clOf(0), cls.cl)) : Math.max(s.clOf(pad.net), cls.cl);
      // A pad turned off the grid's axes (45° in R1E's field) points an edge at 45° to a leg between two cells, so the
      // leg can pass nearer than both its cells: (rule + g/2)/√2 − rule over the rule holds it (0.05 mm at 0.25 mm,
      // the usual margin at 0.1 mm).
      const rule = gap + cls.hw;
      const r = rule + (pad.rot % 90 ? Math.max(MARGIN, (rule + g / 2) / Math.SQRT2 - rule + 0.002) : MARGIN);
      for (const l of onLayers)
        cellsIn(pad.at.x - reach - r, pad.at.y - reach - r, pad.at.x + reach + r, pad.at.y + reach + r, (c, p) => {
          if (padDist(pad, p) < r) mark(trackStatic[k * L + l]!, c, owner);
        });
      // A via is copper on every layer: it keeps the gap from another net's pad and from a hole (its ring, and its own
      // hole by its class's gap to a hole), its hole the board's hole to hole from a drilled pad's, and its ring off its
      // own net's pad unless the house caps a via in a pad. A pad on no layer the router routes still meets it.
      const rv = Math.max(gap + cls.rv, cls.drill / 2 + (cls.hcl ?? 0)) + VIA_EPS;
      const hole = pad.drill ? Math.max(pad.drill.w, pad.drill.h) / 2 + s.holeClr + cls.drill / 2 + VIA_EPS : 0;
      const ownRing = owner > 0 && !s.viaInPad ? cls.rv + VIA_EPS : 0;
      const rr = Math.max(rv, hole - reach);
      cellsIn(pad.at.x - reach - rr, pad.at.y - reach - rr, pad.at.x + reach + rr, pad.at.y + reach + rr, (c, p) => {
        const d = padDist(pad, p);
        if ((pad.drill && Math.hypot(p.x - pad.at.x, p.y - pad.at.y) < hole) || d < ownRing) viaStatic[k]![c] = -1;
        else if (d < rv) mark(viaStatic[k]!, c, owner);
      });
    }
  }
  // Copper on the board: an obstacle of its net. An arc is its chords, each grown by the arc's sagitta over them
  // (`ARC_CHORD`), so the chords hold the whole arc. A through via passes copper on every copper layer.
  const legs: { points: readonly [Pt, Pt]; widthMm: number; layer: string; net: number }[] = [...doc.tracks()];
  for (const arc of doc.arcs()) {
    const chain = arcThroughThreePoints(arc.points);
    if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
    const pts = flattenChain(chain, ARC_CHORD);
    for (let i = 1; i < pts.length; i++) legs.push({ points: [pts[i - 1]!, pts[i]!], widthMm: arc.widthMm + 2 * ARC_CHORD, layer: arc.layer, net: arc.net });
  }
  for (const t of legs) {
    const l = layerIndex(t.layer);
    const [a, b] = t.points;
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      const r = t.widthMm / 2 + Math.max(s.clOf(t.net), cls.cl) + cls.hw + MARGIN;
      if (l >= 0) cellsIn(Math.min(a.x, b.x) - r, Math.min(a.y, b.y) - r, Math.max(a.x, b.x) + r, Math.max(a.y, b.y) + r, (c, p) => segmentDistance(p, a, b) < r && mark(trackStatic[k * L + l]!, c, t.net || -1));
      const rv = Math.max(t.widthMm / 2 + Math.max(s.clOf(t.net), cls.cl) + cls.rv, t.widthMm / 2 + cls.drill / 2 + (cls.hcl ?? 0)) + VIA_EPS;
      if (copperLayers.has(t.layer)) cellsIn(Math.min(a.x, b.x) - rv, Math.min(a.y, b.y) - rv, Math.max(a.x, b.x) + rv, Math.max(a.y, b.y) + rv, (c, p) => segmentDistance(p, a, b) < rv && mark(viaStatic[k]!, c, t.net || -1));
    }
  }
  for (const v of doc.vias())
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      const r = v.size / 2 + Math.max(s.clOf(v.net), cls.cl) + cls.hw + MARGIN;
      for (let l = 0; l < L; l++) cellsIn(v.at.x - r, v.at.y - r, v.at.x + r, v.at.y + r, (c, p) => Math.hypot(p.x - v.at.x, p.y - v.at.y) < r && mark(trackStatic[k * L + l]!, c, v.net || -1));
      // Its ring is its net's (another via of the net may touch it); its hole is no via's.
      const rv = v.size / 2 + Math.max(s.clOf(v.net), cls.cl) + cls.rv + VIA_EPS, rh = v.drill / 2 + s.holeClr + cls.drill / 2 + VIA_EPS, rr = Math.max(rv, rh);
      cellsIn(v.at.x - rr, v.at.y - rr, v.at.x + rr, v.at.y + rr, (c, p) => {
        const d = Math.hypot(p.x - v.at.x, p.y - v.at.y);
        if (d < rh) viaStatic[k]![c] = -1;
        else if (d < rv) mark(viaStatic[k]!, c, v.net || -1);
      });
    }
  // The board edge (when it has an outline), the keep-outs, and the given rings.
  const edge = outline ? edgeLoops(doc, outline) : null;
  const edgeDistance = new Float64Array(N), edgeInside = new Uint8Array(N);
  if (edge)
    for (let c = 0; c < N; c++) {
      const p = { x: cx(c), y: cy(c) };
      // Outside the outline, or in a cut-out, is off the board however far a cell is from a drawing.
      edgeInside[c] = inPolygon(p, edge.outer) && !edge.cutouts.some((cut) => inPolygon(p, cut)) ? 1 : 0;
      // The gap to the edge itself, whichever side of it the cell is on (`polygonDistance` answers 0 inside).
      let d = ringDistance(p, edge.outer);
      for (const cut of edge.cutouts) d = Math.min(d, ringDistance(p, cut));
      edgeDistance[c] = d;
    }
  for (let k = 0; k < K; k++) {
    const cls = classes[k]!;
    if (outline) {
      const rt = s.edge + cls.hw + MARGIN, rv = s.edge + cls.rv + VIA_EPS;
      for (let c = 0; c < N; c++) {
        // A board whose outline IS its bounding box keeps the cheap box test; one that is not (a shape, a notch, a
        // cut-out) is read as the polygon it is.
        const d = edge ? edgeDistance[c]! : Math.min(cx(c) - outline.minX, outline.maxX - cx(c), cy(c) - outline.minY, outline.maxY - cy(c));
        const off = edge ? !edgeInside[c] : false;
        if (off || d < rt) for (let l = 0; l < L; l++) trackStatic[k * L + l]![c] = -1;
        if (off || d < rv) viaStatic[k]![c] = -1;
      }
    }
    for (const ko of s.keepouts) {
      const no = new Set(ko.no ?? ["track", "via", "component", "pour"]);
      const on = (ko.layers ?? layers).map(layerIndex).filter((i) => i >= 0);
      const xs = ko.points.map((p) => p[0]), ys = ko.points.map((p) => p[1]);
      const reach = Math.max(cls.hw, cls.rv) + MARGIN;
      cellsIn(Math.min(...xs) - reach, Math.min(...ys) - reach, Math.max(...xs) + reach, Math.max(...ys) + reach, (c, p) => {
        const d = polygonDistance(p, ko.points);
        if (no.has("track") && d < cls.hw + MARGIN) for (const l of on) trackStatic[k * L + l]![c] = -1;
        if (no.has("via") && d < cls.rv + MARGIN) viaStatic[k]![c] = -1;
      });
    }
    for (const ring of s.rings ?? []) {
      if (ring.length < 3) continue;
      const poly = ring.map((p) => [p.x, p.y] as const);
      const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y);
      cellsIn(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (c, p) => {
        if (!inPolygon(p, poly)) return;
        for (let l = 0; l < L; l++) trackStatic[k * L + l]![c] = -1;
        viaStatic[k]![c] = -1;
      });
    }
  }
  return { box, cols, rows, N, L, K, g, layers, classes, at, cellOf, cellsIn, trackStatic, viaStatic, layerIndex, padLayers, allPads };
}
type Grid = ReturnType<typeof routingGrid>;

/** One search's net: its class, its code, and what its path pays. */
interface SearchNet {
  cls: number;
  /** The class its copper has on a layer (an inner layer takes the wider class a current needs there). */
  clsOn?: (l: number) => number;
  code: number;
  viaCost: number;
  noVias: boolean;
  /** What a turn costs (cells of length). */
  turnCost: number;
  /**
   * A net searched at its least width (`minWidth`): its full-width class on a layer, and what a cell costs (per cell of
   * length) where a track of that class is not free, so the path is narrow only where it must be.
   */
  wideOn?: (l: number) => number;
  neckCost?: number;
  /** Other nets' thermal spokes are closed to it, not only dearer (the strict round's first try). */
  keepSpokes?: boolean;
  /** The field it pays for along its path (a sensitive net), with the weight. */
  field?: Float32Array;
  fieldWeight?: number;
  /** Start states a via may leave at once: a cell inside a pad of the net, where a via in a pad is allowed. */
  viaStarts?: ReadonlySet<number>;
  /** States a track may neither leave nor enter on its layer, only by a via: the cells inside a row pin (`rowAxis`). */
  viaOnly?: ReadonlySet<number>;
  /**
   * The stubs at the search's ends, by state: the way from the cell into its stub. A path enters a target there, and
   * leaves a source, only at a right angle to that way or along it, so the track makes no acute corner at the stub.
   */
  entry?: ReadonlyMap<number, Pt>;
  /** What a path pays (cells of length) to start on a source state, or to end on a target state: a row pin's off its axis. */
  endCost?: (state: number) => number;
  /** What a failed connection's reason asks (`whyUnrouted`): the routed nets' copper as no obstacle, and a via on any cell. */
  ignoreRouted?: boolean;
  anyVia?: boolean;
}

/**
 * A* over the grid's states (`layer * N + cell`), from any source to any target. `dyn` counts how many routed nets'
 * copper reaches each cell (per class: tracks per layer, then vias), `hist` how long a cell has stayed shared; a used
 * cell costs `pres` per net there, and a strict search does not enter one. `ways` (`padWays`) are the ways pads need
 * open: another net pays `SPOKE_COST` to enter a thermal spoke's, and a wide net is not full width on any.
 */
function gridSearch(grid: Grid, dyn: Uint16Array[], hist: Float32Array[], ways?: { pins: Int32Array[]; spokes: Int32Array[] }) {
  const { N, L, cols, rows, layers, trackStatic, viaStatic } = grid;
  const K = grid.K;
  const escape = ways?.spokes;
  const fullFree = (k: number, l: number, c: number, code: number) => {
    const o = trackStatic[k * L + l]![c]!, e = escape?.[k * L + l]![c] ?? 0, p = ways?.pins[k * L + l]![c] ?? 0;
    return (o === 0 || o === code) && dyn[k * L + l]![c] === 0 && (e === 0 || e === code) && (p === 0 || p === code);
  };
  const S = L * N;
  const gScore = new Float64Array(S);
  const seen = new Uint32Array(S);
  const closed = new Uint32Array(S);
  const came = new Int32Array(S);
  const dirIn = new Int8Array(S);
  const isTarget = new Uint32Array(S);
  let searchGen = 0;
  const heap = new MinHeap();
  const dirCost = (l: number, dx: number, dy: number) => {
    // F.Cu prefers horizontal runs and the other layers vertical, so the layers cross instead of competing.
    const along = layers[l] === layers[0] ? dx !== 0 && dy === 0 : dy !== 0 && dx === 0;
    if (L === 1 || along) return 1;
    return dx !== 0 && dy !== 0 ? 1.08 : 1.25;
  };
  const trace = (s: number) => {
    const out: number[] = [];
    for (let t = s; t !== -1; t = came[t]!) out.push(t);
    return out.reverse();
  };
  // STATIC REACH: which states a net's track could ever join, by its static obstacles alone (its layers' classes, the
  // via sites), as the components of the free states under every move a search could make between them and more (no
  // stub direction, no via-only cell, no routed copper). A source on a state no track may enter (a via's cell on a layer
  // it never entered) reaches only the components of the moves out of it. A target in no component a source reaches is
  // unreachable, and the search says so at once, with the answer the search would give. Why: a connection the fixed
  // copper closes fails in every round, each time after a search of every state its sources reach (R1E's 11-05 input,
  // 2026-11-14: 743 failed searches in the rounds; the route 151 s to 117 s). Built for a net only once one of its
  // searches has failed after `REACH_AFTER` states, and for at most `REACH_KEEP` nets: a component array per net.
  const reachOf = new Map<string, Int32Array>();
  const reachKey = (net: SearchNet) => {
    let key = `${net.code}|${net.noVias ? 0 : net.anyVia ? 2 : 1}`;
    for (let l = 0; l < L; l++) key += `|${net.clsOn?.(l) ?? net.cls}`;
    return key;
  };
  const buildReach = (net: SearchNet): Int32Array => {
    const parent = new Int32Array(S);
    for (let i = 0; i < S; i++) parent[i] = i;
    const find = (i: number) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    const join = (a: number, b: number) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };
    const code = net.code, k = net.cls;
    const free = (arr: Int32Array, c: number) => arr[c] === 0 || arr[c] === code;
    for (let l = 0; l < L; l++) {
      const arr = trackStatic[(net.clsOn?.(l) ?? k) * L + l]!;
      for (let c = 0; c < N; c++) {
        if (!free(arr, c)) continue;
        const x = c % cols, y = (c - x) / cols;
        for (const [dx, dy] of DIRS) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const nc = ny * cols + nx;
          if (!free(arr, nc) || (dx !== 0 && dy !== 0 && (!free(arr, y * cols + nx) || !free(arr, ny * cols + x)))) continue;
          join(l * N + c, l * N + nc);
        }
      }
    }
    if (!net.noVias && L > 1) {
      const vArr = viaStatic[k]!;
      for (let c = 0; c < N; c++) {
        if (!net.anyVia && !free(vArr, c)) continue;
        for (let l = 0; l < L; l++)
          for (let m = l + 1; m < L; m++)
            if (free(trackStatic[(net.clsOn?.(l) ?? k) * L + l]!, c) && free(trackStatic[(net.clsOn?.(m) ?? k) * L + m]!, c)) join(l * N + c, m * N + c);
      }
    }
    for (let i = 0; i < S; i++) parent[i] = find(i);
    return parent;
  };
  const unreachable = (net: SearchNet, sources: readonly number[], targets: readonly number[]) => {
    const reach = reachOf.get(reachKey(net));
    if (!reach) return false;
    const code = net.code, k = net.cls;
    const free = (l: number, c: number) => {
      const o = trackStatic[(net.clsOn?.(l) ?? k) * L + l]![c]!;
      return o === 0 || o === code;
    };
    const from = new Set<number>();
    for (const s of sources) {
      const l = Math.floor(s / N), c = s - l * N;
      if (free(l, c)) {
        from.add(reach[s]!);
        continue;
      }
      const x = c % cols, y = (c - x) / cols;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (free(l, ny * cols + nx) && (dx === 0 || dy === 0 || (free(l, y * cols + nx) && free(l, ny * cols + x)))) from.add(reach[l * N + ny * cols + nx]!);
      }
      const vo = viaStatic[k]![c]!;
      if (!net.noVias && (net.anyVia || vo === 0 || vo === code)) for (let m = 0; m < L; m++) if (m !== l && free(m, c)) from.add(reach[m * N + c]!);
    }
    for (const t of targets) if (from.has(reach[t]!)) return false;
    return true;
  };
  const searchFn = (net: SearchNet, sources: number[], targets: number[], pres: number, strict: boolean): number[] | null => {
    if (unreachable(net, sources, targets)) return null;
    const found = searchStates(net, sources, targets, pres, strict);
    if (!found && !strict && !net.ignoreRouted && lastExpanded > REACH_AFTER && reachOf.size < REACH_KEEP) {
      const key = reachKey(net);
      if (!reachOf.has(key)) reachOf.set(key, buildReach(net));
    }
    return found;
  };
  let lastExpanded = 0;
  const searchStates = (net: SearchNet, sources: number[], targets: number[], pres: number, strict: boolean): number[] | null => {
    searchGen++;
    heap.clear();
    const k = net.cls;
    let tx0 = Infinity, ty0 = Infinity, tx1 = -Infinity, ty1 = -Infinity;
    for (const s of targets) {
      isTarget[s] = searchGen;
      const c = s % N, x = c % cols, y = Math.floor(c / cols);
      tx0 = Math.min(tx0, x), tx1 = Math.max(tx1, x), ty0 = Math.min(ty0, y), ty1 = Math.max(ty1, y);
    }
    const h = (c: number) => {
      const x = c % cols, y = Math.floor(c / cols);
      const dx = x < tx0 ? tx0 - x : x > tx1 ? x - tx1 : 0, dy = y < ty0 ? ty0 - y : y > ty1 ? y - ty1 : 0;
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    };
    for (const s of sources) {
      const g0 = net.endCost?.(s) ?? 0;
      if (seen[s] === searchGen && gScore[s]! <= g0) continue;
      seen[s] = searchGen;
      gScore[s] = g0;
      came[s] = -1;
      dirIn[s] = -1;
      heap.push(g0 + h(s % N), s);
    }
    const field = net.field, fw = net.fieldWeight ?? 0;
    const vArr = viaStatic[k]!, vDyn = dyn[K * L + k]!, vEsc = escape?.[K * L + k];
    const wideOn = net.wideOn, neckCost = net.neckCost ?? 0, keep = !!net.keepSpokes;
    let expanded = 0;
    while (heap.size) {
      const s = heap.pop();
      if (closed[s] === searchGen) continue;
      closed[s] = searchGen;
      if (isTarget[s] === searchGen) return trace(s);
      if (++expanded > 3_000_000) return (lastExpanded = expanded), null;
      const l = Math.floor(s / N), c = s - l * N;
      const x = c % cols, y = (c - x) / cols;
      const kl = net.clsOn?.(l) ?? k;
      const arr = trackStatic[kl * L + l]!, d = dyn[kl * L + l]!, hl = hist[l]!, esc = escape?.[kl * L + l];
      const g0 = gScore[s]!;
      const viaOnly = net.viaOnly;
      const out = came[s] === -1 ? net.entry?.get(s) : undefined;
      for (let di = viaOnly?.has(s) ? 8 : 0; di < 8; di++) {
        const [dx, dy, len] = DIRS[di]!;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const nc = ny * cols + nx;
        if (viaOnly?.has(l * N + nc)) continue;
        // Leaving a source's stub cell back over the stub, or coming into a target's against its stub, is an acute corner.
        if (out && dx * out.x + dy * out.y > 1e-9) continue;
        if (isTarget[l * N + nc] === searchGen) {
          const into = net.entry?.get(l * N + nc);
          if (into && dx * into.x + dy * into.y < -1e-9) continue;
        }
        const o = arr[nc]!;
        if (o !== 0 && o !== net.code) continue;
        if (dx !== 0 && dy !== 0) {
          const o1 = arr[y * cols + nx]!, o2 = arr[ny * cols + x]!;
          if ((o1 !== 0 && o1 !== net.code) || (o2 !== 0 && o2 !== net.code)) continue;
        }
        // A diagonal leg runs between the two cells beside it: another net's copper there is in its way too (the hub at
        // 0.25 mm: a diagonal leg 0.087 mm from a track's end that both of its own cells kept clear of).
        const used = net.ignoreRouted ? 0 : dx !== 0 && dy !== 0 ? Math.max(d[nc]!, d[y * cols + nx]!, d[ny * cols + x]!) : d[nc]!;
        if (strict && used > 0) continue;
        const ns = l * N + nc;
        if (closed[ns] === searchGen) continue;
        const turn = dirIn[s]! >= 0 && dirIn[s] !== di ? net.turnCost : 0;
        const e = esc ? esc[nc]! : 0;
        if (keep && e !== 0 && e !== net.code) continue;
        const extra = (e !== 0 && e !== net.code ? SPOKE_COST : 0) + (wideOn !== undefined && !fullFree(wideOn(l), l, nc, net.code) ? neckCost : 0);
        const ns0 = l * N + nc;
        const cost = g0 + len * (dirCost(l, dx, dy) * (1 + hl[nc]!) * (1 + pres * used) + (field ? fw * field[nc]! : 0) + extra) + turn + (isTarget[ns0] === searchGen ? (net.endCost?.(ns0) ?? 0) : 0);
        if (seen[ns] !== searchGen || cost < gScore[ns]!) {
          seen[ns] = searchGen;
          gScore[ns] = cost;
          came[ns] = s;
          dirIn[ns] = di;
          heap.push(cost + h(nc), ns);
        }
      }
      // A via: the same cell on the other layers; never on the state a path starts from (its piece would have no
      // length), unless that state is inside a pad of the net and the via stands in the pad.
      if (L > 1 && (came[s] !== -1 || net.viaStarts?.has(s)) && !net.noVias) {
        const vo = net.anyVia ? 0 : vArr[c]!, vUsed = net.ignoreRouted || net.anyVia ? 0 : vDyn[c]!;
        if ((vo === 0 || vo === net.code) && !(strict && vUsed > 0)) {
          for (let m = 0; m < L; m++) {
            if (m === l) continue;
            const km = net.clsOn?.(m) ?? k;
            const o = trackStatic[km * L + m]![c]!;
            if (o !== 0 && o !== net.code) continue;
            if (strict && !net.ignoreRouted && dyn[km * L + m]![c]! > 0) continue;
            const ns = m * N + c;
            if (closed[ns] === searchGen) continue;
            const ve = vEsc ? vEsc[c]! : 0;
            if (keep && ve !== 0 && ve !== net.code) continue;
            const cost = g0 + net.viaCost * (1 + hist[L]![c]!) * (1 + pres * vUsed) + (ve !== 0 && ve !== net.code ? 2 * SPOKE_COST : 0) + (isTarget[ns] === searchGen ? (net.endCost?.(ns) ?? 0) : 0);
            if (seen[ns] !== searchGen || cost < gScore[ns]!) {
              seen[ns] = searchGen;
              gScore[ns] = cost;
              came[ns] = s;
              dirIn[ns] = -1;
              heap.push(cost + h(c), ns);
            }
          }
        }
      }
    }
    lastExpanded = expanded;
    return null;
  };

  return Object.assign(searchFn, { fullFree });
}

// ── one connection ───────────────────────────────────────────────────────────────────────────────────────────────

export interface PathOptions {
  /** The copper layer. @default the board's first copper layer */
  layer?: string;
  /** The track width (mm). @default 0.2 */
  width?: number;
  /** The clearance to other copper (mm). @default 0.2 */
  clearance?: number;
  /** The grid pitch (mm). @default 0.2 */
  grid?: number;
  /** The net (code) the track is on: copper of that net is not an obstacle. @default 0 */
  net?: number;
  /** Closed rings no track centre may enter, as given (they carry their own clearance). */
  keepOut?: readonly (readonly Pt[])[];
}

export interface PathResult {
  ok: boolean;
  /** The track's centre line from `a` to `b`. */
  path: Pt[];
  layer: string;
  reason?: string;
}

/**
 * The path of one track from `a` to `b` on one layer, around the board's copper: the router's search for one
 * connection, with nothing committed. The interactive shove and the diff pair lay their own copper from it.
 */
export function routePath(doc: BoardView, a: Pt, b: Pt, o: PathOptions = {}): PathResult {
  const layer = o.layer ?? doc.copperLayers()[0] ?? "F.Cu";
  // No net (0, or a negative code): every piece of copper is an obstacle. -1 in the grid means blocked for all.
  const width = o.width ?? 0.2, clearance = o.clearance ?? 0.2, g = o.grid ?? 0.2, code = Math.max(0, o.net ?? 0);
  const grid = routingGrid(doc, {
    layers: [layer],
    g,
    edge: DEFAULT_DRC_RULES.edgeClearance,
    holeClr: DEFAULT_DRC_RULES.holeClearance,
    classes: [{ hw: width / 2, cl: clearance, rv: DEFAULT_DRC_RULES.viaDiameter / 2, drill: DEFAULT_DRC_RULES.viaDrill }],
    clOf: () => clearance,
    keepouts: [],
    rings: o.keepOut,
    include: [a, b],
  });
  const start = grid.cellOf(a), goal = grid.cellOf(b);
  if (start < 0 || goal < 0) return { ok: false, path: [], layer, reason: "an end is off the board" };
  // The ends are open to the track: a track must be able to leave the copper it starts on.
  grid.trackStatic[0]![start] = code;
  grid.trackStatic[0]![goal] = code;
  if (start === goal) return { ok: true, path: [{ ...a }, { ...b }], layer };
  const search = gridSearch(grid, [new Uint16Array(grid.N), new Uint16Array(grid.N)], [new Float32Array(grid.N), new Float32Array(grid.N)]);
  const found = search({ cls: 0, code, viaCost: 0, noVias: true, turnCost: TURN_COST }, [start], [goal], 0, false);
  if (!found) return { ok: false, path: [], layer, reason: `no path on ${layer} at a ${g} mm grid with ${clearance} mm clearance` };
  const pts = found.map((s) => grid.at(s));
  pts[0] = { ...a };
  pts[pts.length - 1] = { ...b };
  return { ok: true, path: straightened(pts), layer };
}

// ── the nets ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface NetInfo {
  name: string;
  code: number;
  rule: NetRule;
  cls: number;
  hw: number;
  rv: number;
  pads: PadView[];
  /** The net at its class's least width (`minWidth`), for a connection its full width cannot make. */
  narrow?: NetInfo;
  /** The net at its widest pad's narrow side, for a stub into a pad narrower than the net (`planeFanout`). */
  neck?: NetInfo;
  /**
   * The net on an inner layer, where its `current` needs about twice the copper (`currentWidthInner`): the wider
   * routing class its copper takes there, so a via prices and a search judges each layer at that layer's width.
   */
  inner?: NetInfo;
}

/** A point of a net's copper a track may start or end on: a pad, a via, a point of a run. */
type End =
  | { kind: "pad"; pad: PadView; at: Pt; layers: string[] }
  | { kind: "via"; id: string; at: Pt; layers: string[] }
  | { kind: "run"; id: string; point: string; at: Pt; layers: string[]; index: number; accepts: boolean };

/** Pads and copper joined by declared contacts: the points a track may land on, and every point it has. */
interface Island {
  ends: End[];
  /** Every point of it, for distances and coincidences. */
  points: Pt[];
}

/** What a tree state is: a point of copper on the board, a via of this routing, or a cell of a run piece of it. */
type TreeAt = { kind: "end"; end: End } | { kind: "via"; via: number } | { kind: "run"; path: number; piece: number; cell: number };

interface Piece {
  layer: number;
  cells: number[];
}
interface RoutedPath {
  /** The point the path starts on, and the one it ends on. */
  from: TreeAt;
  to: End;
  pieces: Piece[];
  /** Grid states of the path (layer * N + cell), in order: for the conflict test. */
  states: number[];
  /** The via cells (one per layer change). */
  viaCells: number[];
  /** A cell index in a piece where a later path starts: kept as a vertex. */
  junctions: Set<string>;
  /**
   * Found at the net's least width (its routing class `cls`): no path at its full width. It is that narrow only on the
   * states (layer × N + cell) in `cells`, where the full width is not free, and at its ends; elsewhere it is full width.
   */
  narrow?: { width: number; cls: number; cells: Set<number> };
}
interface NetRoute {
  paths: RoutedPath[];
  /** Run points declared on what they coincide with: the run, the point's index, the contact. */
  joins: { run: string; index: number; contact: BoardContact }[];
  /** Stamps laid by this net: (array id, cell) pairs. */
  stamps: number[];
  /** Its copper as laid: each leg (layer index, ends, half width) and each via (centre, radius). */
  legs?: { l: number; a: Pt; b: Pt; hw: number }[];
  vias?: { at: Pt; r: number }[];
  failed: UnroutedLink[];
}

const contactOf = (e: End): BoardContact =>
  e.kind === "pad" ? { kind: "pad", id: e.pad.id } : e.kind === "via" ? { kind: "via", id: e.id } : { kind: "run", id: e.id, point: e.point };

/** How far (mm) a plane fan-out searches for its via when no straight way out of the pad has one within 3 mm. */
const FANOUT_REACH = 6;

/**
 * The via a pad with no straight way out reaches: the shortest run of cells free for its class on one of the pad's
 * layers, from its access, out to `FANOUT_REACH`, bending where it must (the microfab tracer's U4.3 and U7.5 are
 * walled in). Null when no free via cell is that near.
 */
function fanoutRoundTheCorner(
  pad: PadView,
  ways: readonly { l: number; cells: readonly number[] }[],
  grid: { N: number; cols: number; rows: number; g: number; at: (c: number) => Pt; viaOk: (c: number) => boolean; freeOn: (l: number, c: number) => boolean },
): { l: number; cells: number[]; cost: number } | null {
  const { N, cols, rows, g, at, viaOk, freeOn } = grid;
  const dist = new Map<number, number>();
  const came = new Map<number, number>();
  const done = new Set<number>();
  const heap = new MinHeap();
  for (const { l, cells } of ways)
    for (const a of cells) {
      const key = l * N + a;
      const lead = Math.hypot(at(a).x - pad.at.x, at(a).y - pad.at.y);
      if (lead >= (dist.get(key) ?? Infinity)) continue;
      dist.set(key, lead);
      came.set(key, -1);
      heap.push(lead, key);
    }
  while (heap.size) {
    const key = heap.pop();
    if (done.has(key)) continue;
    done.add(key);
    const cost = dist.get(key)!;
    if (viaOk(key % N)) {
      const cells: number[] = [];
      for (let k: number | undefined = key; k !== undefined && k >= 0; k = came.get(k)) cells.push(k % N);
      return { l: Math.floor(key / N), cells: cells.reverse(), cost };
    }
    const c = key % N, l = (key - c) / N, i = c % cols, j = (c - i) / cols;
    for (const [dx, dy, len] of DIRS) {
      const ni = i + dx, nj = j + dy;
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const n = nj * cols + ni;
      const p = at(n);
      if (Math.hypot(p.x - pad.at.x, p.y - pad.at.y) > FANOUT_REACH || !freeOn(l, n)) continue;
      // A diagonal leg runs between two cells it does not stand on: they must be free too, as the search asks.
      if (dx !== 0 && dy !== 0 && (!freeOn(l, j * cols + ni) || !freeOn(l, nj * cols + i))) continue;
      const nKey = l * N + n, next = cost + len * g;
      if (next >= (dist.get(nKey) ?? Infinity)) continue;
      dist.set(nKey, next);
      came.set(nKey, key);
      heap.push(next, nKey);
    }
  }
  return null;
}

/**
 * PLANE FAN-OUT (microfab EDA-23): a pad of a net that has a pour on a copper layer the router does not route on (an
 * inner plane) gets a short stub on its own layer and a through via into that plane, unless its copper already reaches
 * the plane. The plane then joins the net's pads, and no track the router lays on its layers can cut that join, as a
 * track cuts an outer pour. The stub runs straight from the pad along one of the grid's eight directions, over cells
 * free for the stub's own width — the pad's narrow side for a net wider than its pad, the net's width else, searched on
 * the narrowest class that holds it (the net's least width when the pad is finer than its width); the via
 * stands on a cell free for a via of the class, inside the plane's largest fill island and in none of its holes. A
 * net whose class states a `current` gets the vias in parallel one barrel carries (`viasForCurrent`), each on a stub
 * of its own from the pad, as many as the pad has room for. A pad with no such place inside 3 mm searches farther
 * (`FANOUT_REACH`) and round what is in its way, as the microfab tracer's U4.3 and U7.5 need. A pad with no such
 * place keeps its pour join, and the route's last count says whether that join still holds. Returns the vias laid.
 */
function planeFanout(doc: DocumentBoard, s: GridSetup, nets: readonly NetInfo[], viaLayers: string[]): number {
  const planeLayers = doc.copperLayers().filter((l) => !s.layers.includes(l));
  if (!planeLayers.length) return 0;
  const zones = [...doc.zones()].filter((z) => z.net > 0 && z.mount === "plane").sort((a, b) => b.priority - a.priority);
  const wanted = new Map(nets.map((n) => [n.code, n]));
  if (!zones.some((z) => wanted.has(z.net) && z.layers.some((l) => planeLayers.includes(l)))) return 0;
  // Each net's plane on each plane layer: its largest fill island and that island's holes.
  const planes = new Map<number, { layer: string; ring: Pt[]; holes: Pt[][] }[]>();
  const before: { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[] = [];
  for (const zone of zones) {
    const filled = fillZone(doc, zone, {}, before);
    before.push({ zone, filled });
    if (!wanted.has(zone.net)) continue;
    for (const layer of zone.layers.filter((l) => planeLayers.includes(l))) {
      const rings = filled.filter((f) => f.layer === layer);
      const outer = rings.filter((f) => ringSignedArea(f.pts) > 0).sort((a, b) => ringSignedArea(b.pts) - ringSignedArea(a.pts))[0];
      if (!outer) continue;
      const holes = rings.filter((f) => ringSignedArea(f.pts) < 0).map((f) => f.pts);
      planes.set(zone.net, [...(planes.get(zone.net) ?? []), { layer, ring: outer.pts, holes }]);
    }
  }
  if (!planes.size) return 0;
  const inPlane = (net: number, p: Pt) => (planes.get(net) ?? []).some((pl) => pointInPoly(p, pl.ring) && !pl.holes.some((h) => pointInPoly(p, h)));
  // The copper each pad is joined to by declaration and drawing (no pour): a pad whose island already has a point in
  // its plane (a via there, a through-hole pad) needs no fan-out.
  const base = doc.routingTopology();
  const parent = base.points.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (const [a, b] of base.joins) if (base.points[a]!.net === base.points[b]!.net) parent[find(a)] = find(b);
  const reaches = new Set<number>();
  base.points.forEach((p, i) => {
    // As `copperTopology` joins copper to a fill: inside its outline (an own via's relief is a hole of the fill).
    if ((planes.get(p.net) ?? []).some((pl) => p.layers.includes(pl.layer) && pointInPoly(p.at, pl.ring))) reaches.add(find(i));
  });
  const padRoot = new Map<string, number>();
  base.points.forEach((p, i) => p.contact?.kind === "pad" && padRoot.set(p.contact.id, find(i)));

  const grid = routingGrid(doc, s);
  const { N, L, cols, rows, at, cellsIn, trackStatic, viaStatic, padLayers, allPads, classes } = grid;
  const maxCl = Math.max(...classes.map((c) => c.cl)), maxRv = Math.max(...classes.map((c) => c.rv)), maxHw = Math.max(...classes.map((c) => c.hw));
  // The copper laid here, by owner, as the grid marks copper: 0 free, a net's code, -1 two nets.
  const usedTrack = Array.from({ length: L }, () => new Int32Array(N));
  const usedVia = new Int32Array(N);
  const holes: { at: Pt; drill: number }[] = [];
  const mark = (arr: Int32Array, c: number, owner: number) => (arr[c] = arr[c] === 0 || arr[c] === owner ? owner : -1);
  const ok = (v: number, code: number) => v === 0 || v === code;
  let laid = 0;
  for (const pad of allPads) {
    const net = wanted.get(pad.net);
    if (!net || !planes.has(pad.net)) continue;
    const root = padRoot.get(pad.id);
    if (root !== undefined && reaches.has(root)) continue;
    const onLayers = padLayers(pad);
    if (!onLayers.length) continue;
    const code = net.code;
    // The other pads near, each with the gap the net's copper keeps from it (from a hole of no copper, its gap to a hole).
    const others = allPads
      .filter((q) => q !== pad && (q.net !== code || q.padType === "np_thru_hole") && Math.abs(q.at.x - pad.at.x) < 2 && Math.abs(q.at.y - pad.at.y) < 2)
      .map((q) => ({ pad: q, on: padLayers(q), gap: q.padType === "np_thru_hole" ? (net.rule.holeClearance ?? Math.max(s.clOf(0), net.rule.clearance)) : Math.max(net.rule.clearance, s.clOf(q.net)) }));
    // The stub is laid no wider than the pad's narrow side, within the net's width, and it is searched on the narrowest
    // class that holds it: the pad's narrow side (`neck`) or the net's least width (`narrow`) when the pad is finer than
    // the net. The search asks for the room of the copper laid, not of the net's full width, and it falls back to the
    // narrowest class when the full width finds no way: a corridor can be as wide as the least width and narrower than
    // the net's (microfab 0.6.2's U4.3, a pad finer than its net, and U7.5, a pad as wide as its net, had no fan-out).
    const natural = Math.min(net.rule.width, Math.max(Math.min(pad.size.w, pad.size.h), 0.1));
    const narrowest = [net.neck, net.narrow].reduce<NetInfo>((a, b) => (b && b.rule.width < a.rule.width ? b : a), net);
    // A neck-down is legal only near its pad (`isNeckDown`); a fan-out runs up to `FANOUT_REACH`, so a stub of the pad's
    // side that strays past that reach is copper the board's DRC faults (`track-width`). The net's own width is then the
    // way: the narrowest the DRC allows anywhere (`narrow` states a least width and is legal everywhere).
    const necked = narrowest !== net && narrowest !== net.narrow;
    const tries: { fit: NetInfo; full: boolean }[] = narrowest === net ? [{ fit: net, full: false }]
      : natural < net.rule.width - 1e-9 ? [{ fit: narrowest, full: false }, ...(necked ? [{ fit: net, full: true }] : [])]
      : [{ fit: net, full: false }, { fit: narrowest, full: false }];
    const neckReach = Math.max(pad.size.w, pad.size.h) / 2 + net.rule.width / 2 + net.rule.clearance + 1;
    // The vias a current needs stand in parallel, each on a stub of its own; as many as the pad has room for.
    const need = net.rule.viasForCurrent ?? 1;
    for (let n = 0; n < need; n++) {
      let best: { l: number; cells: number[]; cost: number; width: number } | null = null;
      for (const { fit, full } of tries) {
        const width = full ? fit.rule.width : Math.min(natural, fit.rule.width);
        const k = fit.cls;
        const viaOk = (c: number) => {
          if (!ok(viaStatic[k]![c]!, code) || !ok(usedVia[c]!, code) || !inPlane(code, at(c))) return false;
          const p = at(c);
          return holes.every((h) => Math.hypot(h.at.x - p.x, h.at.y - p.y) >= (h.drill + net.rule.viaDrill) / 2 + s.holeClr + VIA_EPS);
        };
        // The leg from the pad's centre to an access cell outside the pad is off the grid: it keeps the clearance
        // from every other pad, measured exactly (R1E's 0201s: a stub 0.059 mm from a pad).
        const legClear = (l: number, a: Pt, b: Pt) => {
          const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.02));
          for (let i = 0; i <= n; i++) {
            const q = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
            for (const o of others) if (o.on.includes(l) && padDist(o.pad, q) < o.gap + width / 2 + 1e-4) return false;
          }
          return keepoutClear(s.keepouts, s.layers[l]!, a, b, width / 2);
        };
        // Each layer's access to the pad, for the slower search a pad with no straight way out gets.
        const ways: { l: number; cells: number[] }[] = [];
        const freeOn = (l: number, c: number) => ok(trackStatic[k * L + l]![c]!, code) && ok(usedTrack[l]![c]!, code);
        for (const l of onLayers) {
          const reach = Math.max(pad.size.w, pad.size.h) / 2;
          // The pad's access: a cell inside it, or the free cell nearest its centre.
          const access: number[] = [];
          let nearest = -1, nearestD = s.g * 0.75;
          cellsIn(pad.at.x - reach - s.g, pad.at.y - reach - s.g, pad.at.x + reach + s.g, pad.at.y + reach + s.g, (c, p) => {
            if (!freeOn(l, c)) return;
            const d = padDist(pad, p);
            // A cell inside the pad is joined to its centre by a leg too, which a keep-out may hold.
            if (d <= 1e-9) {
              if (keepoutClear(s.keepouts, s.layers[l]!, pad.at, p, width / 2)) access.push(c);
            }
            else if (d < nearestD) (nearestD = d), (nearest = c);
          });
          if (!access.length && nearest >= 0 && legClear(l, pad.at, at(nearest))) access.push(nearest);
          ways.push({ l, cells: access });
          for (const a of access) {
            const ai = a % cols, aj = Math.floor(a / cols);
            const lead = Math.hypot(at(a).x - pad.at.x, at(a).y - pad.at.y);
            // A via in the pad, where the house caps one (`<fab viaInPad>`): no stub at all.
            if (s.viaInPad && padDist(pad, at(a)) <= 1e-9 && viaOk(a) && (!best || lead < best.cost)) {
              best = { l, cells: [a], cost: lead, width };
              continue;
            }
            for (const [dx, dy, len] of DIRS)
              for (let step = 1; step <= Math.ceil(3 / s.g); step++) {
                const i = ai + dx * step, j = aj + dy * step;
                if (i < 0 || j < 0 || i >= cols || j >= rows) break;
                const c = j * cols + i;
                if (!freeOn(l, c)) break;
                // A diagonal leg passes between two cells it does not stand on (R1E's 0201s at 45°: a stub across a
                // pad's corner): both must be free, as the search asks of its own diagonal moves.
                if (dx !== 0 && dy !== 0 && (!freeOn(l, j * cols + (i - dx)) || !freeOn(l, (j - dy) * cols + i))) break;
                const cost = lead + step * len * s.g;
                if (best && cost >= best.cost) break;
                if (viaOk(c)) {
                  best = { l, cells: [a, c], cost, width };
                  break;
                }
              }
          }
        }
        if (!best) {
          const found = fanoutRoundTheCorner(pad, ways, { N, cols, rows, g: s.g, at, viaOk, freeOn });
          if (found) best = { ...found, width };
        }
        if (best && best.width < net.rule.width - 1e-9 && fit !== net.narrow && best.cells.some((c) => Math.hypot(at(c).x - pad.at.x, at(c).y - pad.at.y) > neckReach))
          best = fit === net ? { ...best, width: net.rule.width } : null;
        if (best) break;
      }
      if (!best) break;
      const viaAt = at(best.cells[best.cells.length - 1]!);
      // A via in its pad joins it where it stands (`drawnJoins`: a via's barrel in a pad of its net): no stub.
      const inPad = best.cells.length === 1;
      const pts = inPad ? [] : straightened([pad.at, ...best.cells.map(at)]);
      const viaId = doc.addVia(viaAt, net.rule.viaDiameter, net.rule.viaDrill, [...viaLayers], code);
      if (!inPad) doc.addRun(pts, best.width, s.layers[best.l]!, code, [{ point: 0, contact: { kind: "pad", id: pad.id } }, { point: pts.length - 1, contact: { kind: "via", id: viaId } }]);
      holes.push({ at: viaAt, drill: net.rule.viaDrill });
      laid++;
      // What later fan-outs of other nets keep clear of: the via on every layer, the stub on its own. A later net may be
      // of any class, this one's too: the widest half width of them all (it was "the widest of the other classes", so a
      // net of the same class kept its stub one half width short: R1E's 0.088 mm from a fan-out via).
      const rt = net.rv + maxCl + maxHw + MARGIN, rv = 2 * maxRv + maxCl + VIA_EPS;
      cellsIn(viaAt.x - rv, viaAt.y - rv, viaAt.x + rv, viaAt.y + rv, (c, p) => {
        const d = Math.hypot(p.x - viaAt.x, p.y - viaAt.y);
        if (d < rv) mark(usedVia, c, code);
        if (d < rt) for (let l = 0; l < L; l++) mark(usedTrack[l]!, c, code);
      });
      for (let q = 1; q < pts.length; q++) {
        const a = pts[q - 1]!, b = pts[q]!;
        const r = best.width / 2 + maxCl + maxHw + MARGIN, r2 = best.width / 2 + maxCl + maxRv + VIA_EPS;
        cellsIn(Math.min(a.x, b.x) - r2, Math.min(a.y, b.y) - r2, Math.max(a.x, b.x) + r2, Math.max(a.y, b.y) + r2, (c, p) => {
          const d = segmentDistance(p, a, b);
          if (d < r) mark(usedTrack[best!.l]!, c, code);
          if (d < r2) mark(usedVia, c, code);
        });
      }
    }
  }
  return laid;
}

/**
 * THE WAYS A PAD NEEDS OPEN (microfab EDA-20), as arrays in the order of the search's (per class: tracks per layer,
 * then vias) holding 0, the net whose way a track or via of that class there would close, or -1 where two nets' ways
 * meet:
 * - `pins`: each pin of a fine-pitch row (a QFN's, a USB-C receptacle's) whose net is to be routed leaves straight along
 *   its pad, away from its part, out to `ESCAPE_LENGTH` past the pad, as narrow as its net can be. A wide net does not
 *   widen across another pin's way (the axis node's OA1 widened over BRA's, OB1 over BRB's, and left them boxed in).
 *   Narrow copper may cross it: a pin's way is no cost to a signal, which keeps the 4-layer tracer's routing as it was.
 * - `spokes`: each through-hole pad of a pour's net joins the pour by four thermal spokes; another net's copper across
 *   one starves the relief, which KiCad's DRC refuses (`starved_thermal`, the axis node's tracks under the TMC2209's
 *   exposed pad). Another net pays `SPOKE_COST` to enter one, the strict round first routes with them closed, and a
 *   wide net does not widen there either.
 */
function padWays(doc: DocumentBoard, grid: Grid, nets: readonly NetInfo[], clOf: (code: number) => number): { pins: Int32Array[]; spokes: Int32Array[] } {
  const { N, L, K, classes, cellsIn, padLayers } = grid;
  const pins = Array.from({ length: K * L + K }, () => new Int32Array(N));
  const spokes = Array.from({ length: K * L + K }, () => new Int32Array(N));
  const maxCl = Math.max(...classes.map((c) => c.cl));
  const routed = new Map(nets.map((n) => [n.code, n]));
  const mark = (arr: Int32Array, c: number, owner: number) => (arr[c] = arr[c] === 0 || arr[c] === owner ? owner : -1);
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      const net = routed.get(pad.net);
      const axis = net && rowAxis(pad, fp.pads);
      if (!net || !axis) continue;
      const long = Math.max(pad.size.w, pad.size.h), short = Math.min(pad.size.w, pad.size.h);
      const side = (pad.at.x - fp.at.x) * axis.x + (pad.at.y - fp.at.y) * axis.y;
      if (Math.abs(side) < 1e-6) continue;
      const out1 = Math.sign(side) * (long / 2 + ESCAPE_LENGTH);
      const a = pad.at, b = { x: pad.at.x + axis.x * out1, y: pad.at.y + axis.y * out1 };
      const hw = Math.min((net.narrow ?? net).rule.width, short) / 2;
      keep(pins, pad.net, a, b, hw, padLayers(pad));
    }
  }
  for (const zone of doc.zones()) {
    if (zone.net <= 0 || zone.mount !== "plane") continue;
    const on = zone.layers.map(grid.layerIndex).filter((l) => l >= 0);
    if (!on.length) continue;
    const gap = zone.thermalGap ?? ZONE_FILL_DEFAULTS.thermalGap, bridge = zone.thermalBridge ?? ZONE_FILL_DEFAULTS.thermalBridge;
    const reach = gap + (zone.minThickness ?? ZONE_FILL_DEFAULTS.minThickness) / 2;
    for (const fp of doc.footprints())
      for (const pad of fp.pads) {
        if (pad.net !== zone.net || pad.padType !== "thru_hole") continue;
        for (const [ux, uy, half] of [[1, 0, pad.size.w / 2], [-1, 0, pad.size.w / 2], [0, 1, pad.size.h / 2], [0, -1, pad.size.h / 2]] as const) {
          const u = rotate({ x: ux, y: uy }, pad.rot);
          keep(spokes, pad.net, pad.at, { x: pad.at.x + u.x * (half + reach), y: pad.at.y + u.y * (half + reach) }, bridge / 2, padLayers(pad).filter((l) => on.includes(l)));
        }
      }
  }
  return { pins, spokes };

  /** Keep the way from `a` to `b` (half width `hw`) open for `net` on `layersOn`: the cells where another net's track or via would close it. */
  function keep(out: Int32Array[], net: number, a: Pt, b: Pt, hw: number, layersOn: number[]) {
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      const rt = hw + Math.max(clOf(net), cls.cl) + cls.hw + MARGIN, rv = hw + maxCl + cls.rv + MARGIN, r = Math.max(rt, rv);
      cellsIn(Math.min(a.x, b.x) - r, Math.min(a.y, b.y) - r, Math.max(a.x, b.x) + r, Math.max(a.y, b.y) + r, (c, p) => {
        const d = segmentDistance(p, a, b);
        if (d < rt) for (const l of layersOn) mark(out[k * L + l]!, c, net);
        if (d < rv) mark(out[K * L + k]!, c, net);
      });
    }
  }
}

/**
 * A PIN OF A FINE-PITCH ROW (a QFN's, a QFP's, a USB-C receptacle's): an SMD pad with another SMD pad of its
 * footprint nearer than `FINE_PITCH`, half again as long as it is wide. Its unit long axis, or null for another pad.
 */
function rowAxis(pad: PadView, pads: readonly PadView[]): Pt | null {
  if (pad.padType !== "smd") return null;
  const long = Math.max(pad.size.w, pad.size.h), short = Math.min(pad.size.w, pad.size.h);
  if (long < 1.5 * short) return null;
  if (!pads.some((q) => q !== pad && q.padType === "smd" && Math.hypot(q.at.x - pad.at.x, q.at.y - pad.at.y) < FINE_PITCH)) return null;
  return rotate(pad.size.h > pad.size.w ? { x: 0, y: 1 } : { x: 1, y: 0 }, pad.rot);
}

/**
 * Route `opts.nets` (default all) on the board with the model's rules, and commit the copper. The board's other
 * copper stays; the nets' own copper stays too unless `ripUp`.
 */
/**
 * The routing classes of the board's nets (one per width, clearance and via; a `minWidth` adds its narrow class, a net
 * wider than a pad's narrow side gets a class at the widest such side, as the router necks a track into a pad, and a
 * `current` adds its inner-layer width).
 */
function routeClasses(doc: BoardView, model: ConstraintModel): { classes: RouteClass[]; infoOfCode: Map<number, NetInfo> } {
  const netNames = doc.nets();
  const classKey = (r: NetRule) => `${r.width}|${r.clearance}|${r.viaDiameter}|${r.viaDrill}|${r.holeClearance ?? ""}`;
  const classOf = (r: NetRule, width = r.width): RouteClass => ({ hw: width / 2, cl: r.clearance, rv: r.viaDiameter / 2, drill: r.viaDrill, ...(r.holeClearance !== undefined ? { hcl: r.holeClearance } : {}) });
  const classes: RouteClass[] = [];
  const classIndex = new Map<string, number>();
  const infoOfCode = new Map<number, NetInfo>();
  // A board's inner copper layers, where a current needs the wider class (`currentWidthInner`): none on a two-layer
  // board, whose classes stay as they were.
  const inner = new Set(doc.copperLayers().slice(1, -1));
  // The widest narrow side among each net's pads, for a net wider than one of them: its stub into that pad is that
  // wide (the widest, so a search at the class fits every pad's stub of the net).
  const padSide = new Map<number, number>();
  for (const fp of doc.footprints())
    for (const p of fp.pads) {
      if (!p.net) continue;
      padSide.set(p.net, Math.max(padSide.get(p.net) ?? 0, Math.min(p.size.w, p.size.h)));
    }
  for (const [code, name] of netNames) {
    const rule = ruleOf(model, name);
    const key = classKey(rule);
    if (!classIndex.has(key)) {
      classIndex.set(key, classes.length);
      classes.push(classOf(rule));
    }
    const info: NetInfo = { name, code, rule, cls: classIndex.get(key)!, hw: rule.width / 2, rv: rule.viaDiameter / 2, pads: [] };
    const addClass = (width: number) => {
      const at = { ...rule, width };
      const k = classKey(at);
      if (!classIndex.has(k)) {
        classIndex.set(k, classes.length);
        classes.push(classOf(rule, width));
      }
      return classIndex.get(k)!;
    };
    // A class with a least width under its width gets a routing class at that width too (microfab EDA-20).
    if (rule.minWidth !== undefined) info.narrow = { ...info, rule: { ...rule, width: rule.minWidth }, cls: addClass(rule.minWidth), hw: rule.minWidth / 2 };
    // A current's width on an inner layer: IPC-2221's inner curve in the board's inner copper, about twice the outer
    // width, which the search takes on every inner layer (`net.inner`).
    if (inner.size && rule.currentWidthInner !== undefined && rule.currentWidthInner > rule.width + 1e-9)
      info.inner = { ...info, rule: { ...rule, width: rule.currentWidthInner }, cls: addClass(rule.currentWidthInner), hw: rule.currentWidthInner / 2 };
    // A net wider than a pad meets the pad at the pad's narrow side (`neckOf`): a plane fan-out's stub is that wide,
    // so its cells are read at that width, not the net's (a 20 A rail's half width blocks every cell).
    const side = padSide.get(code);
    if (side !== undefined && side > 0 && rule.width > side + 1e-9) info.neck = { ...info, rule: { ...rule, width: side }, cls: addClass(side), hw: side / 2 };
    infoOfCode.set(code, info);
  }
  if (!classes.length) classes.push({ hw: 0.125, cl: 0.2, rv: 0.3, drill: 0.3 });
  return { classes, infoOfCode };
}

/**
 * The bytes of the typed arrays one routing pass holds per grid cell, with K routing classes on L layers: the static
 * obstacles (`routingGrid`), the pins' and spokes' ways (`padWays`), the dynamic stamps, their generations and the
 * history, the field, and the search's state per layer (`gridSearch`). It is counted from the allocations above, so
 * a change of them changes it here.
 */
export function routeBytesPerCell(K: number, L: number): number {
  const A = K * L + K;
  return 4 * A + 8 * A + 2 * A + 4 * A + 4 * (L + 1) + 4 + L * (8 + 4 + 4 + 4 + 1 + 4);
}

/**
 * The board's PLANE LAYERS: each inner copper layer whose zones are all of one net and one of them covers nine tenths
 * of the board (`box`, default its outline's box). Such a layer is the net's plane, not a routing layer: a track there
 * would cut it, and the plane fan-out joins its pads through it (the microfab tracer's In1.Cu ground plane, routed on
 * before 2026-10-23, was cut by tracks and left 4 ground connections open). A layer of several nets' islands is routed
 * on, and an outer layer is never a plane: its pour fills round the tracks routed on it.
 */
export function planeLayers(doc: BoardView, box: Box = outlineBox(doc) ?? copperExtent(doc)): string[] {
  const board = (box.maxX - box.minX) * (box.maxY - box.minY);
  const zones = doc.zones();
  return doc.copperLayers().slice(1, -1).filter((l) => {
    const on = zones.filter((z) => z.layers.includes(l));
    return on.length > 0 && new Set(on.map((z) => z.net)).size === 1 && on.some((z) => Math.abs(ringSignedArea(z.outline)) >= 0.9 * board);
  });
}

/** The layers the router uses when it is given none: every copper layer but the plane layers (`planeLayers`). */
export function routingLayers(doc: BoardView): string[] {
  const copper = doc.copperLayers();
  if (!copper.length) return ["F.Cu"];
  const planes = new Set(planeLayers(doc));
  return copper.filter((l) => !planes.has(l));
}

/** The size of the router's grid on this board: its cells at pitch `grid`, its layers and its routing classes. */
export function routeGridSize(doc: BoardView, model: ConstraintModel, opts: { grid: number; layers?: string[] }): { cells: number; layers: number; classes: number; box: Box } {
  const L = opts.layers?.length ? new Set(opts.layers).size : routingLayers(doc).length;
  const { classes } = routeClasses(doc, model);
  const g = opts.grid;
  const box = outlineBox(doc) ?? grow(copperExtent(doc), Math.max(2, g * 4));
  const cols = Math.floor((box.maxX - box.minX) / g + 1e-9) + 1;
  const rows = Math.floor((box.maxY - box.minY) / g + 1e-9) + 1;
  return { cells: cols * rows, layers: L, classes: classes.length, box };
}

export function routeLayout(doc: DocumentBoard, model: ConstraintModel, opts: LayoutRouteOptions = {}, pass = 1): LayoutRouteResult {
  const t0 = Date.now();
  refuseNonPlanar(doc, "the router");
  const g = opts.grid ?? 0.25;
  // A bend and a via are worth what the score says (microfab: the score counted bends and only the polish lowered
  // them; a via was priced at a fixed 1.5 mm whatever the `<objective>` said it was worth).
  const { bends: bendWeight, vias: viaWeight, wirelength: lengthWeight } = model.weights;
  const viaCostMm = opts.viaCost ?? Math.max(g, lengthWeight > 0 ? viaWeight / lengthWeight : 0);
  const turnCost = Math.max(TURN_COST, (opts.bendCost ?? (lengthWeight > 0 ? bendWeight / lengthWeight : 0)) / g);
  const copper = doc.copperLayers();
  // Every copper layer that holds no plane (R1E at 0.1 mm: four layers instead of the two outer ones took the open
  // connections from 157 to 54, docs/research/eda-routing.md).
  const layers = opts.layers?.length ? [...new Set(opts.layers)] : routingLayers(doc);
  const planes = planeLayers(doc).filter((l) => !layers.includes(l));
  for (const l of layers) if (copper.length && !copper.includes(l)) throw new Error(`"${l}" is not a copper layer of this board (${copper.join(", ")})`);
  const viaLayers = copper.length > 1 ? [copper[0]!, copper[copper.length - 1]!] : layers;
  const L = layers.length;
  // A current needs about twice the copper on an inner layer (IPC-2221's inner curve), so a net whose class states a
  // `current` has a wider class there (`routeClasses`): every place the router reads a net's class or width on a
  // layer reads the layer's.
  const innerCopper = new Set(copper.slice(1, -1));
  const onInner = (l: number) => innerCopper.has(layers[l]!);
  const clsOf = (net: NetInfo, l: number) => (onInner(l) && net.inner ? net.inner.cls : net.cls);
  const widthOf = (net: NetInfo, l: number) => (onInner(l) && net.inner ? net.inner.rule.width : net.rule.width);

  // ── nets ──
  const netNames = doc.nets();
  const wanted = new Set(opts.nets ?? [...netNames.values()]);
  for (const n of opts.nets ?? []) if (![...netNames.values()].includes(n)) throw new Error(`the board has no net ${n}`);
  const { classes, infoOfCode } = routeClasses(doc, model);
  // Copper on no net (an unused pin's pad) keeps the board's default clearance (a class named Default may lower it).
  const noNet = ruleOf(model, null).clearance;
  const clOf = (code: number) => (code ? (infoOfCode.get(code)?.rule.clearance ?? noNet) : noNet);

  // Rip up the copper of the nets to route, when asked (the ids first: a removal changes the board's lists).
  if (opts.ripUp) {
    const codes = new Set([...infoOfCode.values()].filter((n) => wanted.has(n.name)).map((n) => n.code));
    const ripped = new Set([...doc.tracks(), ...doc.arcs(), ...doc.vias()].filter((c) => codes.has(c.net)).map((c) => c.node));
    for (const id of ripped) doc.removeConductor(id);
  }

  // The board's own `<fab>` minima are its edge and hole-to-hole gaps, and its `viaInPad` lets a net's via into its pads.
  const setup: GridSetup = { layers, g, edge: opts.edgeClearance ?? model.minima.edgeClearance ?? 0.5, holeClr: opts.holeClearance ?? model.minima.holeToHole ?? 0.25, viaInPad: model.viaInPad, classes, clOf, keepouts: model.keepouts };
  const planeVias = planeFanout(doc, setup, [...infoOfCode.values()].filter((n) => wanted.has(n.name)), viaLayers);
  const grid = routingGrid(doc, setup);
  const { N, K, at, cellOf, cellsIn, trackStatic, allPads } = grid;
  for (const pad of allPads) if (pad.net) infoOfCode.get(pad.net)?.pads.push(pad);
  // The copper on the board before routing (the plane fan-outs' stubs and vias, copper not ripped up): a stub to a pad's
  // centre is off the grid, so it keeps its clearance from this copper measured exactly (the hub, 2026-11-14: a stub of
  // CHG_SW 0.055 mm from a GND fan-out via). Copper already nearer the pad than its clearance is the pad's own fault,
  // which no stub into the pad makes worse.
  const fixedVias = doc.vias(), fixedTracks = doc.tracks();
  const fixedClear = (l: number, p: Pt, q: Pt, hw: number, code: number, cl: number, pad: PadView) => {
    const x0 = Math.min(p.x, q.x) - 1, x1 = Math.max(p.x, q.x) + 1, y0 = Math.min(p.y, q.y) - 1, y1 = Math.max(p.y, q.y) + 1;
    for (const v of fixedVias) {
      if (v.net === code || v.at.x <= x0 || v.at.x >= x1 || v.at.y <= y0 || v.at.y >= y1) continue;
      const gap = Math.max(cl, clOf(v.net)) + v.size / 2;
      if (segmentDistance(v.at, p, q) < gap + hw + 1e-4 && padDist(pad, v.at) >= gap) return false;
    }
    for (const tr of fixedTracks) {
      if (tr.net === code || tr.layer !== layers[l]) continue;
      const gap = Math.max(cl, clOf(tr.net)) + tr.widthMm / 2;
      if (segmentSegmentDistance(p, q, tr.points[0], tr.points[1]) < gap + hw + 1e-4 && Math.min(padDist(pad, tr.points[0]), padDist(pad, tr.points[1])) >= gap) return false;
    }
    return true;
  };
  // Each row pin's axis (`rowAxis`), and the states inside row pins, which only a via may use (`statesOf`).
  const rowAxisOf = new Map<string, Pt>();
  for (const fp of doc.footprints())
    for (const pad of fp.pads) {
      const axis = rowAxis(pad, fp.pads);
      if (axis) rowAxisOf.set(pad.id, axis);
    }
  const viaOnly = new Set<number>();
  /** The states a row pin offers off its axis (`statesOf`): a path pays `OFF_AXIS_COST` to start or end on one. */
  const offAxis = new Set<number>();

  // ── what each net still needs: its islands, from the board's declared topology ──
  const islandsOf = netIslands(doc);
  const nets = [...infoOfCode.values()].filter((n) => wanted.has(n.name) && (islandsOf.get(n.code)?.length ?? 0) > 1);

  // ── the EMI field: noisy copper emits, sensitive nets pay for it along their paths ──
  const sensitive = new Set(nets.filter((n) => n.rule.kind === "sensitive").map((n) => n.code));
  const noisyRule = (code: number) => {
    const r = infoOfCode.get(code)?.rule;
    return r?.kind === "noisy" ? r : undefined;
  };
  const addToField = (target: Float32Array | undefined, emitters: readonly Emitter[]) => {
    if (!target) return;
    for (const e of emitters)
      cellsIn(e.at.x - FIELD_REACH, e.at.y - FIELD_REACH, e.at.x + FIELD_REACH, e.at.y + FIELD_REACH, (c, p) => {
        target[c]! += e.strength / ((p.x - e.at.x) ** 2 + (p.y - e.at.y) ** 2 + FIELD_R0 * FIELD_R0);
      });
  };
  /** What the board itself states: its noisy pads and the noisy copper already on it. */
  const boardEmitters = (): Emitter[] => {
    const emitters: Emitter[] = [];
    for (const pad of allPads) {
      const r = noisyRule(pad.net);
      if (r) emitters.push({ at: pad.at, strength: emitterStrength(r) });
    }
    for (const t of doc.tracks()) {
      const r = noisyRule(t.net);
      if (!r) continue;
      const [a, b] = t.points;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
      for (let i = 0; i <= steps; i++) emitters.push({ at: { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, strength: emitterStrength(r) / (steps + 1) });
    }
    for (const v of doc.vias()) {
      const r = noisyRule(v.net);
      if (r) emitters.push({ at: v.at, strength: emitterStrength(r) });
    }
    return emitters;
  };
  let field: Float32Array | undefined;
  if (sensitive.size) {
    const emitters = boardEmitters();
    if (emitters.length) {
      field = new Float32Array(N);
      addToField(field, emitters);
    }
  }
  const fieldBase = field ? Float32Array.from(field) : undefined;
  /** The noisy copper THIS CALL has laid, as emitters: each net's legs and vias, spread along the leg. */
  const laidEmitters = (): Emitter[] => {
    const out: Emitter[] = [];
    for (const [code, route] of routes) {
      const r = noisyRule(code);
      if (!r) continue;
      const strength = emitterStrength(r);
      for (const leg of route.legs ?? []) {
        const steps = Math.max(1, Math.ceil(Math.hypot(leg.b.x - leg.a.x, leg.b.y - leg.a.y) / 0.5));
        for (let i = 0; i <= steps; i++)
          out.push({ at: { x: leg.a.x + ((leg.b.x - leg.a.x) * i) / steps, y: leg.a.y + ((leg.b.y - leg.a.y) * i) / steps }, strength: strength / (steps + 1) });
      }
      for (const v of route.vias ?? []) out.push({ at: v.at, strength });
    }
    return out;
  };
  /**
   * The field a sensitive net is routed in: the board's, plus the noisy copper this call has laid so far — so a run
   * routed before it is paid for as much as a pad is, not only what the board held before the call. Rebuilt from the
   * board's field each time, never added to twice.
   */
  const refreshField = () => {
    if (!field || !fieldBase) return;
    field.set(fieldBase);
    addToField(field, laidEmitters());
  };
  const fieldWeight = opts.fieldWeight ?? 10;

  // ── differential pairs: the negative net of a <diffpair> follows the positive one at the pair's spacing ──
  // Each cell costs it `COUPLE_COST` more in proportion to how far it is from the spacing (centre to centre: the two
  // half widths and the pair's gap), so it runs beside its partner where there is room, and leaves it only to reach
  // its own pads. The lengths then differ by the corners and the ends, and the skew check passes where room allows.
  const codeOf = new Map([...infoOfCode.values()].map((n) => [n.name, n.code]));
  const leaderOf = new Map<number, { leader: number; spacing: number; weight?: number }>();
  for (const d of model.diffPairs) {
    const p = codeOf.get(d.positive), n = codeOf.get(d.negative);
    if (p === undefined || n === undefined || p === n || leaderOf.has(p)) continue;
    const rp = infoOfCode.get(p)!.rule, rn = infoOfCode.get(n)!.rule;
    leaderOf.set(n, { leader: p, spacing: rp.width / 2 + rn.width / 2 + (d.gap ?? Math.max(rp.clearance, rn.clearance)) });
  }
  // ── buses: the nets of a <bus> run together at its pitch, in the order the bus names them ──
  // Each net follows the one before it in the chain at the bus's pitch (centre to centre, as `bus.ts` measures it), so
  // it runs beside it, and the chain of them is the bus. A bus with no pitch states nothing to keep to: the check reads
  // the pitch off the copper, so the router leaves those nets to the geometry.
  // A bus pays more than a pair for leaving its lane. The search's heuristic counts cells, not millimetres, so it pulls
  // the follower back onto the shortest path unless a cell off the lane costs about the pitch over the grid squared.
  // A pair's fine spacing is inside a cell and needs no such weight.
  for (const bus of model.buses) {
    if (bus.pitch === undefined || bus.pitch <= 0) continue;
    const chain: number[] = [];
    for (const pattern of bus.nets) for (const [code, name] of netNames) if (namesNet(pattern, name) && !chain.includes(code)) chain.push(code);
    for (let i = 1; i < chain.length; i++) {
      const code = chain[i]!, before = chain[i - 1]!;
      // Never a loop between two nets' orderings (a pair and a bus that name each other): the negotiation's order is a
      // filter, and two nets that follow each other would never be routed.
      if (leaderOf.has(code) || leaderOf.get(before)?.leader === code) continue;
      leaderOf.set(code, { leader: before, spacing: bus.pitch, weight: bus.pitch / (g * g) });
    }
  }
  const couplingOf = (net: NetInfo): Float32Array | undefined => {
    const pair = leaderOf.get(net.code);
    const legs = pair && routes.get(pair.leader)?.legs;
    if (!pair || !legs?.length) return undefined;
    const sp = pair.spacing, reach = 2 * sp + g, cap = COUPLE_COST * (pair.weight ?? 1);
    const out = new Float32Array(N).fill(cap);
    for (const { a, b } of legs)
      cellsIn(Math.min(a.x, b.x) - reach, Math.min(a.y, b.y) - reach, Math.max(a.x, b.x) + reach, Math.max(a.y, b.y) + reach, (c, q) => {
        const v = Math.min(cap, (cap * Math.abs(segmentDistance(q, a, b) - sp)) / sp);
        if (v < out[c]!) out[c] = v;
      });
    if (field && sensitive.has(net.code)) for (let c = 0; c < N; c++) out[c]! += fieldWeight * field[c]!;
    return out;
  };
  const ways = padWays(doc, grid, nets, clOf);

  // ── dynamic stamps: how many routed nets' copper reaches each cell, per class (tracks per layer, then vias) ──
  const A = K * L + K;
  const dyn = Array.from({ length: A }, () => new Uint16Array(N));
  const stampGen = Array.from({ length: A }, () => new Uint32Array(N));
  let gen = 0;
  const hist = Array.from({ length: L + 1 }, () => new Float32Array(N));
  const trackArr = (k: number, l: number) => k * L + l;
  const viaArr = (k: number) => K * L + k;
  const maxCl = Math.max(...classes.map((c) => c.cl));
  const holeClr = setup.holeClr;

  // A via of class k stands on a cell centre, so what it keeps from this copper is exact: the pair's clearance and both
  // radii (`VIA_EPS`, no margin); a track's cell keeps the margin, since its copper runs between cell centres.
  const stampDisk = (stamps: number[], p: Pt, own: number, hwOwn: number, ownCl: number, layersHit: number[], isVia: boolean) => {
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      const rt = hwOwn + Math.max(ownCl, cls.cl) + cls.hw + MARGIN;
      for (const l of layersHit) cellsIn(p.x - rt, p.y - rt, p.x + rt, p.y + rt, (c, q) => Math.hypot(q.x - p.x, q.y - p.y) < rt && stampOne(stamps, trackArr(k, l), c));
      const rv = Math.max(hwOwn + Math.max(ownCl, cls.cl) + cls.rv, isVia ? classes[own]!.drill / 2 + holeClr + cls.drill / 2 : 0) + VIA_EPS;
      cellsIn(p.x - rv, p.y - rv, p.x + rv, p.y + rv, (c, q) => Math.hypot(q.x - p.x, q.y - p.y) < rv && stampOne(stamps, viaArr(k), c));
    }
  };
  const stampSegment = (stamps: number[], a: Pt, b: Pt, hwOwn: number, ownCl: number, l: number) => {
    for (let k = 0; k < K; k++) {
      const cls = classes[k]!;
      const rt = hwOwn + Math.max(ownCl, cls.cl) + cls.hw + MARGIN;
      cellsIn(Math.min(a.x, b.x) - rt, Math.min(a.y, b.y) - rt, Math.max(a.x, b.x) + rt, Math.max(a.y, b.y) + rt, (c, q) => segmentDistance(q, a, b) < rt && stampOne(stamps, trackArr(k, l), c));
      const rv = hwOwn + Math.max(ownCl, cls.cl) + cls.rv + VIA_EPS;
      cellsIn(Math.min(a.x, b.x) - rv, Math.min(a.y, b.y) - rv, Math.max(a.x, b.x) + rv, Math.max(a.y, b.y) + rv, (c, q) => segmentDistance(q, a, b) < rv && stampOne(stamps, viaArr(k), c));
    }
  };
  function stampOne(stamps: number[], arr: number, c: number) {
    if (stampGen[arr]![c] === gen) return;
    stampGen[arr]![c] = gen;
    dyn[arr]![c]!++;
    stamps.push(arr, c);
  }
  const unstamp = (route: NetRoute) => {
    for (let i = 0; i < route.stamps.length; i += 2) dyn[route.stamps[i]!]![route.stamps[i + 1]!]!--;
    route.stamps = [];
  };
  const stampNet = (net: NetInfo, route: NetRoute) => {
    gen++;
    const stamps: number[] = [];
    const legs: NonNullable<NetRoute["legs"]> = [], viaDisks: NonNullable<NetRoute["vias"]> = [];
    for (const path of route.paths) {
      geometryOf(path).forEach((piece, pi) => {
        for (let i = 1; i < piece.points.length; i++) {
          const hw = widthAt(path, net, pi, i, piece.points.length) / 2;
          stampSegment(stamps, piece.points[i - 1]!, piece.points[i]!, hw, net.rule.clearance, piece.layer);
          legs.push({ l: piece.layer, a: piece.points[i - 1]!, b: piece.points[i]!, hw });
        }
      });
      for (const c of path.viaCells) {
        stampDisk(stamps, at(c), net.cls, net.rv, net.rule.clearance, layers.map((_, i) => i), true);
        viaDisks.push({ at: at(c), r: net.rv });
      }
    }
    route.stamps = stamps;
    route.legs = legs;
    route.vias = viaDisks;
  };

  // ── the geometry of a path: its pieces as points, with the stubs to the exact points it starts and ends on ──
  // An end's own cell reaches it or it does not: a cell inside a pad reaches the pad (a contact lands anywhere in
  // its copper, `conductor-bindings.ts`, as KiCad joins drawn copper), and a via's or a run point's cell is exact.
  // A track that ends inside its pad needs no stub to the pad's centre, so it grows no bend there: most of the
  // bends a layout had left were that stub (319 of 505 on the benchmark, 2026-10-23).
  const exact = (end: End, cell: number) =>
    end.kind === "pad"
      ? padDist(end.pad, at(cell)) <= 1e-9
      : Math.hypot(at(cell).x - end.at.x, at(cell).y - end.at.y) <= 1e-9;
  function geometryOf(path: RoutedPath): { layer: number; points: Pt[] }[] {
    return path.pieces.map((piece, i) => {
      const pts = piece.cells.map(at);
      if (i === 0 && path.from.kind === "end" && !exact(path.from.end, piece.cells[0]!)) {
        const b = bendAt(path.from.end, piece.layer, piece.cells[0]!);
        if (b) pts.unshift(b);
        pts.unshift({ ...path.from.end.at });
      }
      if (i === path.pieces.length - 1 && !exact(path.to, piece.cells[piece.cells.length - 1]!)) {
        const b = bendAt(path.to, piece.layer, piece.cells[piece.cells.length - 1]!);
        if (b) pts.push(b);
        pts.push({ ...path.to.at });
      }
      return { layer: piece.layer, points: pts };
    });
  }
  /** The points `geometryOf` puts before a path's first cell: its start and the stub's bend. */
  const leadOf = (path: RoutedPath) =>
    path.from.kind === "end" && !exact(path.from.end, path.pieces[0]!.cells[0]!)
      ? 1 + (bendAt(path.from.end, path.pieces[0]!.layer, path.pieces[0]!.cells[0]!) ? 1 : 0)
      : 0;
  // The bend of a stub to a fine-pitch pad, by the pad and the state (layer × N + cell) it is reached from.
  const bends = new Map<string, Pt>();
  /** A far access's stub (cell, bend, pad centre), its half width and clearance, by class, pad and state (layer × N + cell). */
  const stubs = new Map<string, { pts: Pt[]; hw: number; cl: number }>();
  /** A far access's way into its stub (from the cell to the stub's next point), by pad and state (`SearchNet.entry`). */
  const entries = new Map<string, Pt>();
  /**
   * Whether the stub an end's state leads to keeps its clearance from every other net's copper laid so far: the stub is
   * not on the grid, so the cells a search checks do not hold it (microfab EDA-20: a necked stub crossed a track).
   */
  const stubFree = (cls: number, end: End | undefined, state: number, code: number) => {
    if (end?.kind !== "pad") return true;
    const stub = stubs.get(`${cls}|${end.pad.id}|${state}`);
    if (!stub) return true;
    const l = Math.floor(state / N);
    for (const [other, r] of routes) {
      if (other === code) continue;
      const cl = Math.max(stub.cl, infoOfCode.get(other)?.rule.clearance ?? 0) + stub.hw;
      for (const leg of r.legs ?? [])
        if (leg.l === l)
          for (let i = 1; i < stub.pts.length; i++) if (segmentSegmentDistance(stub.pts[i - 1]!, stub.pts[i]!, leg.a, leg.b) < cl + leg.hw) return false;
      for (const v of r.vias ?? []) for (let i = 1; i < stub.pts.length; i++) if (segmentDistance(v.at, stub.pts[i - 1]!, stub.pts[i]!) < cl + v.r) return false;
    }
    return true;
  };
  /** The ways into the stubs of a search's ends, by state (`SearchNet.entry`). */
  const entryOf = (ends: readonly (readonly [number, End | undefined])[]) => {
    const out = new Map<number, Pt>();
    for (const [st, end] of ends) {
      const way = end?.kind === "pad" ? entries.get(`${end.pad.id}|${st}`) : undefined;
      if (way) out.set(st, way);
    }
    return out;
  };
  const bendAt = (end: End, layer: number, cell: number) => (end.kind === "pad" ? bends.get(`${end.pad.id}|${layer * N + cell}`) : undefined);
  /**
   * NECK-DOWN (microfab EDA-20): a net wider than a pad's narrow side meets the pad at that width. The stub from the
   * access cell to the pad is that narrow; the track keeps the net's width from the cell on. Null: the net's width fits.
   */
  // Never narrower than the least width a class states: the board's minimum (KiCad's min_track_width, ./kicad.ts).
  const leastWidth = Math.min(...classes.map((c) => c.hw * 2));
  const neckOf = (end: End, net: NetInfo, width: number): number | null => {
    if (end.kind !== "pad") return null;
    // Nor narrower than the net's own least width (`minWidth`): KiCad holds the class to it (./kicad.ts
    // `netClassRules`), so a stub at a pad finer than it stays at it and overlaps the pad.
    const neck = Math.max(Math.min(end.pad.size.w, end.pad.size.h), leastWidth, net.narrow?.rule.width ?? 0);
    return width > neck + 1e-9 ? neck : null;
  };
  /** How many points of a path's first piece are the stub at its start, and of its last piece at its end, when necked. */
  const necks = (path: RoutedPath, net: NetInfo) => {
    const last = path.pieces[path.pieces.length - 1]!;
    // A cell that reaches its end (inside its pad) has no stub to neck.
    const away = (end: End, cell: number) => !exact(end, cell);
    const start = path.from.kind === "end" && away(path.from.end, path.pieces[0]!.cells[0]!) ? neckOf(path.from.end, net, widthOf(net, path.pieces[0]!.layer)) : null;
    const end = away(path.to, last.cells[last.cells.length - 1]!) ? neckOf(path.to, net, widthOf(net, last.layer)) : null;
    return {
      start: start === null ? null : { width: start, points: leadOf(path) },
      end: end === null ? null : { width: end, points: 1 + (bendAt(path.to, last.layer, last.cells[last.cells.length - 1]!) ? 1 : 0) },
    };
  };
  /** The width of the segment that ends at point `j` of piece `i` (of `count` points). */
  const widthAt = (path: RoutedPath, net: NetInfo, i: number, j: number, count: number): number => {
    if (path.narrow) {
      // A leg between two cells is full width where both are free for it. A stub to an end is as wide as the cell it
      // leaves allows, never wider than the pad's narrow side; a stub with a bend was cleared at the least width only.
      const lead = i === 0 ? leadOf(path) : 0, piece = path.pieces[i]!;
      const a = j - 1 - lead, b = j - lead;
      const narrowAt = (k: number) => path.narrow!.cells.has(piece.layer * N + piece.cells[k]!);
      if (a >= 0 && b < piece.cells.length) return narrowAt(a) || narrowAt(b) ? path.narrow.width : widthOf(net, piece.layer);
      const cell = a < 0 ? 0 : piece.cells.length - 1;
      const end = a < 0 ? (path.from.kind === "end" ? path.from.end : null) : path.to;
      const bent = !!end && !!bendAt(end, piece.layer, piece.cells[cell]!);
      const w = widthAt({ ...path, narrow: undefined }, net, i, j, count);
      return narrowAt(cell) || bent ? Math.min(path.narrow.width, w) : w;
    }
    const n = necks(path, net);
    if (i === 0 && n.start && j <= n.start.points) return n.start.width;
    if (i === path.pieces.length - 1 && n.end && j > count - 1 - n.end.points) return n.end.width;
    return widthOf(net, path.pieces[i]!.layer);
  };

  // ── the states an end offers a track of the net: the cells inside a pad, the cell at a via or a run point ──
  const stateCache = new Map<string, number[]>();
  /** The row accesses of the pin whose other states are being asked (`statesOf` with `row` false). */
  let rowTaken = new Set<number>();
  /**
   * `row` false: a row pin's states as any other pad's (its cells, the nearest cell, a stub with one bend). Its far
   * accesses take no state the row access took, so the two never share a stub.
   */
  const statesOf = (end: End, net: NetInfo, row = true): number[] => {
    const key = `${end.kind}|${end.kind === "pad" ? end.pad.id : end.kind === "via" ? end.id : `${end.id}|${end.point}`}|${net.cls}${row ? "" : "|any"}`;
    const hit = stateCache.get(key);
    if (hit) return hit;
    const out: number[] = [];
    const onLayers = end.kind === "pad" ? grid.padLayers(end.pad) : end.layers.map(grid.layerIndex).filter((i) => i >= 0);
    const reach = end.kind === "pad" ? Math.max(end.pad.size.w, end.pad.size.h) / 2 : 0;
    const inside = (p: Pt) => (end.kind === "pad" ? padDist(end.pad, p) : Math.hypot(p.x - end.at.x, p.y - end.at.y));
    // A row pin is met on its axis, at its centre: a track to a cell inside it, off its centreline, would leave it
    // sideways towards its neighbours (KiCad: an off-centre stub at 0.4 mm pitch), so its own cells are only a via's.
    const axis = row && end.kind === "pad" ? rowAxisOf.get(end.pad.id) : undefined;
    const taken = row ? null : rowTaken;
    for (const l of onLayers) {
      const k = clsOf(net, l);
      const arr = trackStatic[trackArr(k, l)]!;
      let best = -1, bestD = Infinity;
      cellsIn(end.at.x - reach - g, end.at.y - reach - g, end.at.x + reach + g, end.at.y + reach + g, (c, p) => {
        const d = inside(p);
        const free = arr[c] === net.code;
        if (end.kind === "pad" && d <= 1e-9 && free) {
          if (!axis) {
            if (!viaOnly.has(l * N + c)) out.push(l * N + c);
          }
          else if (setup.viaInPad) out.push(l * N + c), viaOnly.add(l * N + c);
        } else if (!axis && free && d < g * 0.75) {
          const dc = Math.hypot(p.x - end.at.x, p.y - end.at.y);
          if (dc < bestD) (bestD = dc), (best = l * N + c);
        }
      });
      // A pad no cell centre falls inside, a via, a run point: the free cell nearest its centre, joined by a stub.
      if (!out.some((s) => Math.floor(s / N) === l) && best >= 0 && (end.kind !== "pad" || (keepoutClear(setup.keepouts, layers[l]!, at(best % N), end.at, widthOf(net, l) / 2) && fixedClear(l, at(best % N), end.at, widthOf(net, l) / 2, net.code, net.rule.clearance, end.pad)))) out.push(best);
      // A fine-pitch pad (0.4 mm pitch) can have no free cell on it or next to it: its neighbours' clearance leaves a
      // band narrower than the grid. Then a free cell a little farther out is the pad's access, joined by a stub with
      // one bend: across to the pad's long axis, then along it to the centre. Each leg keeps the clearance from every
      // other pad, measured exactly. A row pin's access is always this, off either end of the pad, within three
      // quarters of a cell of its axis: the stub leaves the pad along its axis, so the grid can be coarser than the pitch.
      if (end.kind === "pad" && (axis || !out.some((s) => Math.floor(s / N) === l && !viaOnly.has(s)))) {
        // A necked stub is narrower than the net, so its access cell (free for the net's own width) may be farther out.
        const width = widthOf(net, l), neck = neckOf(end, net, width), stubHw = (neck ?? width) / 2;
        const out3 = neck === null ? 3 * g : Math.max(3 * g, width / 2 + net.rule.clearance + 2 * g);
        const pad = end.pad, far = reach + out3;
        const near = allPads.filter((q) => q !== pad && q.net !== net.code && Math.abs(q.at.x - pad.at.x) < far + 2 && Math.abs(q.at.y - pad.at.y) < far + 2);
        const long = axis ?? rotate(pad.size.h > pad.size.w ? { x: 0, y: 1 } : { x: 1, y: 0 }, pad.rot);
        const halfLong = Math.max(pad.size.w, pad.size.h) / 2;
        const clear = (p: Pt, q: Pt) => {
          const n = Math.max(2, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.02));
          for (let i = 0; i <= n; i++) {
            const s = { x: p.x + ((q.x - p.x) * i) / n, y: p.y + ((q.y - p.y) * i) / n };
            for (const o of near) if (padDist(o, s) < Math.max(net.rule.clearance, clOf(o.net)) + stubHw + MARGIN) return false;
          }
          return keepoutClear(setup.keepouts, layers[l]!, p, q, stubHw) && fixedClear(l, p, q, stubHw, net.code, net.rule.clearance, pad);
        };
        // The nearest access (for a necked pad, off each end of it: a row's pin leaves inward or outward, whichever its
        // neighbours' copper leaves open).
        const tries: { c: number; p: Pt; d: number; t: number }[] = [];
        cellsIn(pad.at.x - far, pad.at.y - far, pad.at.x + far, pad.at.y + far, (c, p) => {
          if ((arr[c] !== net.code && arr[c] !== 0) || padDist(pad, p) > out3) return;
          const t = (p.x - pad.at.x) * long.x + (p.y - pad.at.y) * long.y;
          if (axis && (Math.abs(t) <= halfLong + 1e-9 || Math.abs((p.x - pad.at.x) * long.y - (p.y - pad.at.y) * long.x) > 0.75 * g + 1e-9)) return;
          tries.push({ c, p, d: Math.hypot(p.x - pad.at.x, p.y - pad.at.y), t });
        });
        tries.sort((a, b) => a.d - b.d);
        for (const sides of neck === null && !axis ? [[-Infinity, Infinity]] : [[-Infinity, 0], [0, Infinity]])
          for (const x of tries) {
            if (x.t < sides[0]! || x.t >= sides[1]!) continue;
            if (taken?.has(l * N + x.c)) continue;
            const corner = { x: round4(pad.at.x + long.x * x.t), y: round4(pad.at.y + long.y * x.t) };
            // A cell on the axis needs no bend: its stub is one straight leg to the centre.
            const straight = Math.hypot(corner.x - x.p.x, corner.y - x.p.y) < 1e-6;
            if (!(straight || clear(x.p, corner)) || !clear(corner, pad.at)) continue;
            out.push(l * N + x.c);
            if (!straight) bends.set(`${pad.id}|${l * N + x.c}`, corner);
            // The stub's legs: another net's new copper must keep its clearance from them too (`stubFree`).
            stubs.set(`${k}|${pad.id}|${l * N + x.c}`, { pts: straight ? [x.p, pad.at] : [x.p, corner, pad.at], hw: stubHw, cl: net.rule.clearance });
            const next = straight ? pad.at : corner;
            if (axis) entries.set(`${pad.id}|${l * N + x.c}`, { x: next.x - x.p.x, y: next.y - x.p.y });
            break;
          }
      }
    }
    let states = out;
    if (taken) states = out.filter((s) => !taken.has(s));
    else if (axis) {
      // THE ROW ACCESS IS AN ADDITION: a row pin also offers the states any pad has (its cells, the nearest cell, a stub
      // with one bend), each at `OFF_AXIS_COST` more, so a path meets the pin on its axis wherever that way is open and
      // takes another only where it is not. R1E's tile lost 29 of its connections when the row access replaced them
      // (2026-11-08 to 11-14): its SC-70 and QFN pins had no free cell on their axis beyond either end (an 0201, a plane
      // fan-out's via or the body there), or one that led nowhere (docs/research/eda-routing.md, 2026-11-14).
      rowTaken = new Set(out);
      const more = statesOf(end, net, false);
      // A pin with no row access at all meets its other states at no cost: there is no axis way to prefer.
      if (out.length) for (const s of more) offAxis.add(s);
      states = [...out, ...more];
    }
    stateCache.set(key, states);
    return states;
  };

  // ── one net: a tree from the island it starts on to each island it does not reach yet ──
  const routes = new Map<number, NetRoute>();
  const nameOf = (e: End | undefined) => {
    if (!e) return "copper with no point a track can land on";
    if (e.kind === "pad") {
      const fp = doc.footprints().find((f) => f.id === e.pad.footprint);
      return `${fp?.ref ?? e.pad.footprint}.${e.pad.number}`;
    }
    return e.kind === "via" ? `via ${e.id}` : `track ${e.id}`;
  };
  const viaFactor = new Map<number, number>();
  const search = gridSearch(grid, dyn, hist, ways);
  /** The connections a search found no path for, with that search, until `whyUnrouted` names their reason. */
  const unexplained = new Map<UnroutedLink, { net: NetInfo; search: SearchNet; sources: number[]; targets: number[] }>();
  const whyUnrouted = ({ net, search: s, sources, targets }: { net: NetInfo; search: SearchNet; sources: number[]; targets: number[] }): string => {
    const named = L === 1 ? `the routing layer ${layers[0]}` : `the routing layers ${layers.join(", ")}`;
    const rules = `width ${net.rule.width}${net.narrow ? `, necked to ${net.narrow.rule.width} where it must be` : ""}, clearance ${net.rule.clearance}`;
    const free = search({ ...s, ignoreRouted: true }, sources, targets, 0, true);
    if (free) {
      // The nets whose copper lies on the way it would take, most cells first.
      const count = new Map<number, number>();
      const hw = widthOf(net, 0) / 2;
      for (const st of free) {
        const l = Math.floor(st / N), p = at(st % N);
        for (const [other, r] of routes) {
          if (other === net.code) continue;
          const cl = Math.max(net.rule.clearance, infoOfCode.get(other)?.rule.clearance ?? 0) + hw + MARGIN;
          const hit = (r.legs ?? []).some((leg) => leg.l === l && segmentDistance(p, leg.a, leg.b) < cl + leg.hw) || (r.vias ?? []).some((v) => Math.hypot(p.x - v.at.x, p.y - v.at.y) < cl + v.r);
          if (hit) count.set(other, (count.get(other) ?? 0) + 1);
        }
      }
      const by = [...count].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code]) => infoOfCode.get(code)?.name ?? String(code));
      return `congestion: other nets' copper takes every way on ${named} at a ${g} mm grid${by.length ? ` (on its way: ${by.join(", ")})` : ""}`;
    }
    if (L > 1 && !s.noVias && search({ ...s, ignoreRouted: true, anyVia: true }, sources, targets, 0, true))
      return `no via site: the connection changes layer, and every cell it could change on is too near other copper for a ${net.rule.viaDiameter} mm via with clearance ${net.rule.clearance}${setup.viaInPad ? "" : " (the board's <fab> does not allow a via in a pad)"}`;
    return `clearance: pads, holes, keep-outs or the board edge close every way on ${named} at a ${g} mm grid with the net's rules (${rules})`;
  };
  const routeNet = (net: NetInfo, pres: number, strict: boolean): NetRoute => {
    // A sensitive net is routed in the field as it stands: what the board holds AND what this call has laid.
    if (field && sensitive.has(net.code)) refreshField();
    const route: NetRoute = { paths: [], joins: [], stamps: [], failed: [] };
    for (const f of routes.get(net.code)?.failed ?? []) unexplained.delete(f);
    const islands = islandsOf.get(net.code)!;
    const tree = new Map<number, TreeAt>();
    const treeEnds: End[] = [];
    const treePts: Pt[] = [];
    const declared = new Set<string>();
    // A net with a least width is searched at it, and is that narrow only where its full width is not free.
    const as = net.narrow ?? net;
    const coupling = couplingOf(net);
    const addIsland = (isl: Island) => {
      for (const end of isl.ends) {
        treeEnds.push(end);
        for (const s of statesOf(end, as)) if (!tree.has(s)) tree.set(s, { kind: "end", end });
      }
      treePts.push(...isl.points);
    };
    // Start on the island of the pad nearest the net's centre; then always the unreached island nearest the tree.
    let first = islands[0]!;
    if (net.pads.length) {
      const cxm = net.pads.reduce((a, p) => a + p.at.x, 0) / net.pads.length, cym = net.pads.reduce((a, p) => a + p.at.y, 0) / net.pads.length;
      const pad = [...net.pads].sort((a, b) => Math.hypot(a.at.x - cxm, a.at.y - cym) - Math.hypot(b.at.x - cxm, b.at.y - cym))[0]!;
      first = islands.find((isl) => isl.ends.some((e) => e.kind === "pad" && e.pad.id === pad.id)) ?? first;
    }
    addIsland(first);
    let left = islands.filter((isl) => isl !== first);
    const roots = new Set<Island>([first]);
    while (left.length) {
      let best = left[0]!, bestD = Infinity;
      for (const isl of left) for (const p of isl.points) for (const q of treePts) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < bestD) (bestD = d), (best = isl);
      }
      left = left.filter((isl) => isl !== best);
      // Two points on one spot, on a routing layer both reach: a run point there that holds no declaration names the other.
      const join = coincident(best.ends, treeEnds, layers, declared);
      if (join) {
        declared.add(`${join.run.id}|${join.run.point}`);
        route.joins.push({ run: join.run.id, index: join.run.index, contact: contactOf(join.other) });
        addIsland(best);
        continue;
      }
      const targetOf = new Map<number, End>();
      for (const end of best.ends) for (const s of statesOf(end, as)) if (!targetOf.has(s)) targetOf.set(s, end);
      // In the strict round a stub another net's copper crosses is no way in or out (microfab EDA-20: a necked stub
      // crossed a track routed before it).
      const usable = (end: End | undefined, st: number) => !strict || stubFree(clsOf(as, Math.floor(st / N)), end, st, net.code);
      const targets = [...targetOf.keys()].filter((st) => usable(targetOf.get(st), st));
      // A pad of the net the tree already covers (the copper runs through it) still gets its own branch.
      const sources = [...tree.keys()].filter((st) => {
        const at = tree.get(st)!;
        return !targetOf.has(st) && usable(at.kind === "end" ? at.end : undefined, st);
      });
      // NECK-DOWN TO THE LEAST WIDTH (microfab EDA-20): a net whose class states `minWidth` (a 0.8 mm motor net into a
      // 0.5 mm-pitch QFN) is searched at that width, and each cell where its full width is not free costs `NECK_COST`
      // more, so the path is narrow only where it must be, and as briefly as it can.
      const searchNet: SearchNet = {
        cls: as.cls,
        ...(as.inner ? { clsOn: (l: number) => clsOf(as, l) } : {}),
        code: as.code,
        viaCost: (viaCostMm / g) * (viaFactor.get(as.code) ?? 1),
        noVias: as.rule.maxVias === 0,
        turnCost,
        ...(net.narrow ? { wideOn: (l: number) => clsOf(net, l), neckCost: NECK_COST } : {}),
        ...(coupling ? { field: coupling, fieldWeight: 1 } : field && sensitive.has(as.code) ? { field, fieldWeight } : {}),
        ...(setup.viaInPad ? { viaStarts: new Set(sources.filter((st) => { const at = tree.get(st)!; return at.kind === "end" && at.end.kind === "pad" && exact(at.end, st % N); })), viaOnly } : {}),
        ...(offAxis.size ? { endCost: (s: number) => (offAxis.has(s) ? OFF_AXIS_COST / g : 0) } : {}),
        entry: entryOf([...sources.map((st): [number, End | undefined] => { const at = tree.get(st)!; return [st, at.kind === "end" ? at.end : undefined]; }), ...targets.map((st): [number, End | undefined] => [st, targetOf.get(st)])]),
      };
      // The strict round first leaves every other net's thermal spokes open; a connection with no other way crosses one.
      const found =
        targets.length && sources.length
          ? ((strict ? search({ ...searchNet, keepSpokes: true }, sources, targets, pres, strict) : null) ?? search(searchNet, sources, targets, pres, strict))
          : null;
      // Necked only where the full width is not free: a fixed obstacle, another net's copper or another pad's way out.
      const narrow: RoutedPath["narrow"] =
        found && net.narrow
          ? { width: net.narrow.rule.width, cls: net.narrow.cls, cells: new Set(found.filter((st) => !search.fullFree(clsOf(net, Math.floor(st / N)), Math.floor(st / N), st % N, net.code))) }
          : undefined;
      if (!found && !route.paths.length && !route.joins.length && !roots.has(best)) {
        // Nothing has left the start island yet: it may be the one boxed in (a fine-pitch pad its neighbours' copper
        // closes). The tree starts again on the island it could not reach, and the start island waits its turn, so one
        // boxed pad does not leave a whole ground net open.
        roots.add(best);
        tree.clear();
        treeEnds.length = 0;
        treePts.length = 0;
        left.push(first);
        first = best;
        addIsland(best);
        continue;
      }
      if (!found) {
        const named = L === 1 ? `the routing layer ${layers[0]}` : `the routing layers ${layers.join(", ")}`;
        const onLayers = (ends: readonly End[]) => ends.some((e) => (e.kind === "pad" ? grid.padLayers(e.pad).length : e.layers.some((l) => layers.includes(l))));
        const reason = !best.ends.length
          ? "its copper names no point a track can land on"
          : !onLayers(best.ends) || !onLayers(treeEnds)
            ? `the connection needs copper outside ${named}; add an explicit plated transition`
            : !targets.length
              ? `no cell inside its copper is free for a ${as.rule.width} mm track${net.narrow ? ` (its least width; its width is ${net.rule.width} mm)` : ""}`
              : `no path on ${named} at a ${g} mm grid with the net's rules (width ${net.rule.width}${net.narrow ? `, necked to ${net.narrow.rule.width} where it must be` : ""}, clearance ${net.rule.clearance})`;
        const link = { net: net.name, from: nameOf(first.ends[0]), to: nameOf(best.ends[0]), reason };
        route.failed.push(link);
        // A search that found no path is asked why once the routing is done, with every net's copper laid (`whyUnrouted`).
        if (targets.length && sources.length && onLayers(best.ends) && onLayers(treeEnds)) unexplained.set(link, { net, search: searchNet, sources, targets });
        continue;
      }
      const from = tree.get(found[0]!)!;
      const pieces: Piece[] = [];
      const viaCells: number[] = [];
      let layer = Math.floor(found[0]! / N);
      let piece: Piece = { layer, cells: [] };
      for (const s of found) {
        const l = Math.floor(s / N), c = s - l * N;
        if (l !== layer) {
          pieces.push(piece);
          viaCells.push(c);
          piece = { layer: l, cells: [] };
          layer = l;
        }
        piece.cells.push(c);
      }
      pieces.push(piece);
      const path: RoutedPath = { from, to: targetOf.get(found[found.length - 1]!)!, pieces, states: found, viaCells, junctions: new Set(), ...(narrow ? { narrow } : {}) };
      if (from.kind === "run") route.paths[from.path]!.junctions.add(`${from.piece}:${from.cell}`);
      const index = route.paths.push(path) - 1;
      // The island it reached joins the tree, then the path: its cells as run points (where the island's own points are
      // not: a later branch lands on a pad or via, not on a run point over it), and its vias.
      addIsland(best);
      pieces.forEach((pc, pi) => pc.cells.forEach((c, ci) => {
        const s = pc.layer * N + c;
        if (!tree.has(s)) tree.set(s, { kind: "run", path: index, piece: pi, cell: ci });
      }));
      viaCells.forEach((c, vi) => {
        for (let l = 0; l < L; l++) tree.set(l * N + c, { kind: "via", via: index * 1000 + vi });
      });
      for (const s of found) treePts.push(at(s % N));
    }
    return route;
  };

  // ── negotiation ──
  const sorted = [...nets].sort((a, b) => b.rule.criticality - a.rule.criticality || spread(a) - spread(b));
  // A pair's second net is routed right after its first, beside the copper it follows.
  const routedHere = new Set(sorted.map((n) => n.code));
  const follows = (n: NetInfo) => routedHere.has(leaderOf.get(n.code)?.leader ?? -1);
  const order = sorted.filter((n) => !follows(n)).flatMap((n) => [n, ...sorted.filter((m) => follows(m) && leaderOf.get(m.code)!.leader === n.code)]);
  /** The class a path's copper has at a state: its least width where it is necked, else the layer's full width. */
  const classAt = (net: NetInfo, path: RoutedPath, s: number) => (path.narrow && path.narrow.cells.has(s) ? path.narrow.cls : clsOf(net, Math.floor(s / N)));
  const conflicted = (net: NetInfo, route: NetRoute) => {
    for (const path of route.paths) {
      const as = net.narrow ?? net;
      const k = path.narrow?.cls ?? net.cls;
      const first = path.states[0]!, last = path.states[path.states.length - 1]!;
      const stubAt = (st: number) => (path.narrow?.cls ?? clsOf(as, Math.floor(st / N)));
      if (!stubFree(stubAt(first), path.from.kind === "end" ? path.from.end : undefined, first, net.code) || !stubFree(stubAt(last), path.to, last, net.code)) return true;
      // A cell laid at full width conflicts with copper its full width reaches, and a diagonal leg with copper at the
      // two cells it passes between.
      for (let i = 0; i < path.states.length; i++) {
        const s = path.states[i]!;
        const l = Math.floor(s / N), c = s - l * N;
        const arr = dyn[trackArr(classAt(net, path, s), l)]!;
        if (arr[c]! >= 2) return true;
        const p = i > 0 ? path.states[i - 1]! : -1;
        if (p >= 0 && Math.floor(p / N) === l) {
          const pc = p - l * N, x = c % grid.cols, y = (c - x) / grid.cols, px = pc % grid.cols, py = (pc - px) / grid.cols;
          if (x !== px && y !== py && (arr[py * grid.cols + x]! >= 2 || arr[y * grid.cols + px]! >= 2)) return true;
        }
      }
      for (const c of path.viaCells) if (dyn[viaArr(k)]![c]! >= 2) return true;
    }
    return false;
  };
  const rounds = opts.rounds ?? 40;
  let round = 0;
  let pres = 0.5;
  let todo = order;
  /** How many nets each round left in conflict (`STALL_ROUNDS`). */
  const left: number[] = [];
  for (; round < rounds && todo.length; round++) {
    for (const net of todo) {
      const old = routes.get(net.code);
      if (old) unstamp(old);
      const r = routeNet(net, pres, false);
      routes.set(net.code, r);
      stampNet(net, r);
    }
    const overVias = (n: NetInfo) => n.rule.maxVias !== undefined && routes.get(n.code)!.paths.reduce((a, p) => a + p.viaCells.length, 0) > n.rule.maxVias;
    for (const n of order) if (overVias(n)) viaFactor.set(n.code, (viaFactor.get(n.code) ?? 1) * 2.5);
    const again = new Set(order.filter((n) => conflicted(n, routes.get(n.code)!) || overVias(n)).map((n) => n.code));
    // A pair's second net follows its first again when the first is routed again.
    todo = order.filter((n) => again.has(n.code) || again.has(leaderOf.get(n.code)?.leader ?? -1));
    // A shared cell costs more each round it stays shared.
    for (const net of todo)
      for (const path of routes.get(net.code)!.paths) {
        for (const s of path.states) {
          const l = Math.floor(s / N), c = s - l * N;
          if (dyn[trackArr(classAt(net, path, s), l)]![c]! >= 2) hist[l]![c]! += 0.4;
        }
        for (const c of path.viaCells) if (dyn[viaArr(path.narrow?.cls ?? net.cls)]![c]! >= 2) hist[L]![c]! += 0.4;
      }
    pres *= 1.6;
    // A negotiation that has stopped: the last STALL_ROUNDS rounds left as many nets in conflict as the rounds before
    // them. Rounds after that only raise the cost of shared copper, and the strict round settles what is left.
    left.push(todo.length);
    const w = STALL_ROUNDS, n = left.length;
    if (n >= 2 * w && left.slice(n - w).reduce((a, b) => a + b, 0) >= left.slice(n - 2 * w, n - w).reduce((a, b) => a + b, 0)) {
      round++;
      break;
    }
    if (opts.deadline && Date.now() > opts.deadline) {
      round++;
      break;
    }
  }
  const sharedAfterRounds = todo.length;
  // The strict round: every other net's copper is an obstacle.
  for (const net of todo) {
    const old = routes.get(net.code);
    if (old) unstamp(old);
    const r = routeNet(net, 0, true);
    routes.set(net.code, r);
    stampNet(net, r);
  }

  // ── why each connection left open is open: the search again, without what may have closed it ──
  // A path when the routed nets' copper is no obstacle: congestion, and the nets whose copper is on that path. Else a
  // path when a via may stand on any cell a track may: no via site. Else the fixed copper (pads, holes, keep-outs, the
  // edge) closes every way at this grid and the net's rules.
  for (const net of order) {
    const route = routes.get(net.code)!;
    const asked = route.failed.filter((f) => unexplained.has(f));
    if (!asked.length) continue;
    unstamp(route);
    for (const link of asked) link.reason = whyUnrouted(unexplained.get(link)!);
    stampNet(net, route);
  }

  // ── commit ──
  // The exposure the answer reports is measured on the field as it stands after routing, the call's own copper in it.
  if (field) refreshField();
  let vias = 0;
  let length = 0;
  let connections = 0;
  let exposure = 0;
  const unrouted: UnroutedLink[] = [];
  const routed: string[] = [];
  // Each layer change of a net that carries a current, for the barrels it needs beside the one the search laid.
  const transitions: { net: NetInfo; at: Pt; via: string; layer: number }[] = [];
  for (const net of order) {
    const route = routes.get(net.code)!;
    unrouted.push(...route.failed);
    if (!route.failed.length) routed.push(net.name);
    connections += route.paths.length + route.joins.length;
    for (const j of route.joins) doc.declareRunContacts(j.run, [{ point: j.index, contact: j.contact }]);
    // Where a later path starts on a cell of an earlier one: the run that ends there, and its last point. A piece is
    // cut into runs at each such cell, so a branch always lands on a run's end, never in a run's middle.
    const junctionAt = new Map<string, BoardContact>();
    const viaIds = new Map<number, string>();
    route.paths.forEach((path, pi) => {
      const geo = geometryOf(path);
      const pieceViaIds = path.viaCells.map((c, vi) => {
        const id = doc.addVia(at(c), net.rule.viaDiameter, net.rule.viaDrill, [...viaLayers], net.code);
        viaIds.set(pi * 1000 + vi, id);
        vias++;
        if ((net.rule.viasForCurrent ?? 1) > 1) transitions.push({ net, at: at(c), via: id, layer: path.pieces[vi + 1]?.layer ?? path.pieces[vi]!.layer });
        return id;
      });
      geo.forEach((pc, i) => {
        const piece = path.pieces[i]!;
        const lead = i === 0 ? leadOf(path) : 0;
        const key = (cell: number) => `${pi}:${i}:${cell}`;
        const junction = (j: number) => {
          const cell = j - lead;
          return cell >= 0 && cell < piece.cells.length && path.junctions.has(`${i}:${cell}`);
        };
        let start: BoardContact =
          i > 0
            ? { kind: "via", id: pieceViaIds[i - 1]! }
            : path.from.kind === "end"
              ? contactOf(path.from.end)
              : path.from.kind === "via"
                ? { kind: "via", id: viaIds.get(path.from.via)! }
                : junctionAt.get(`${path.from.path}:${path.from.piece}:${path.from.cell}`)!;
        // A junction on the piece's first point: the branch lands where this piece starts.
        if (junction(0)) junctionAt.set(key(0 - lead), start);
        let from = 0;
        const count = pc.points.length;
        for (let j = 1; j < count; j++) {
          const last = j === count - 1;
          // A run has one width: a necked stub is a run of its own.
          const necked = !last && widthAt(path, net, i, j, count) !== widthAt(path, net, i, j + 1, count);
          if (!last && !junction(j) && !necked) continue;
          const pts = straightened(pc.points.slice(from, j + 1));
          const end: BoardContact | null = last ? (i < geo.length - 1 ? { kind: "via", id: pieceViaIds[i]! } : contactOf(path.to)) : null;
          if (pts.length >= 2) {
            for (let q = 1; q < pts.length; q++) {
              const d = Math.hypot(pts[q]!.x - pts[q - 1]!.x, pts[q]!.y - pts[q - 1]!.y);
              length += d;
              if (field && sensitive.has(net.code)) {
                const c = cellOf({ x: (pts[q]!.x + pts[q - 1]!.x) / 2, y: (pts[q]!.y + pts[q - 1]!.y) / 2 });
                if (c >= 0) exposure += field[c]! * d;
              }
            }
            const contacts: RouteContact[] = [{ point: 0, contact: start }, ...(end ? [{ point: pts.length - 1, contact: end }] : [])];
            const id = doc.addRun(pts, widthAt(path, net, i, j, count), layers[pc.layer]!, net.code, contacts);
            start = { kind: "run", id, point: `p${pts.length - 1}` };
          }
          if (junction(j)) junctionAt.set(key(j - lead), start);
          from = j;
        }
      });
    });
  }
  // ── the barrels a current's change of layer needs ──
  // One via's barrel carries about 0.9 A at the 0.3 mm drill and 0.025 mm plating the boards use (`viaAmpacity`), so a
  // net whose class states a `current` changes layer through `viasForCurrent` vias in parallel: the companions stand
  // beside the transition, each joined to it by a stub on the layer the track arrives on, as many as the board has
  // room for. The grid is read again here, after the copper is laid, so a companion keeps clear of every other net's.
  if (transitions.length) {
    const spare = routingGrid(doc, setup);
    const usedVia = new Set<number>(), usedTrack = new Set<number>();
    for (const t of transitions) {
      const need = (t.net.rule.viasForCurrent ?? 1) - 1;
      if (need <= 0) continue;
      const c0 = spare.cellOf(t.at);
      if (c0 < 0) continue;
      // A companion joins copper on both sides of the change of layer, or it carries no current: its stub is laid on
      // each layer the via joins that the route uses.
      const sides = [...new Set([t.layer, ...viaLayers.map((n) => layers.indexOf(n)).filter((i) => i >= 0)])];
      const k = clsOf(t.net, t.layer), l = t.layer;
      const viaArr = spare.viaStatic[k]!;
      const clearOn = (sl: number, c: number) => {
        const a = spare.trackStatic[clsOf(t.net, sl) * spare.L + sl]![c];
        return a === 0 || a === t.net.code;
      };
      const clear = (c: number) => sides.every((sl) => clearOn(sl, c));
      const free = (c: number) => clear(c) && sides.every((sl) => !usedTrack.has(sl * spare.N + c));
      const viaFree = (c: number) => (viaArr[c] === 0 || viaArr[c] === t.net.code) && !usedVia.has(c);
      const i0 = c0 % spare.cols, j0 = Math.floor(c0 / spare.cols);
      const reach = Math.floor(VIA_GROUP_MM / g + 1e-9);
      let laid = 0;
      for (const [dx, dy] of DIRS) {
        for (let step = 1; step <= reach && laid < need; step++) {
          const i = i0 + dx * step, j = j0 + dy * step;
          if (i < 0 || j < 0 || i >= spare.cols || j >= spare.rows) break;
          const c = j * spare.cols + i;
          // The stub runs straight: copper in the way ends this direction, while a companion already laid is only
          // this stub's own to cross (its copper is near the transition every way out).
          if (!clear(c)) break;
          if (!free(c)) continue;
          if (!viaFree(c)) continue;
          const p = spare.at(c), a = { ...t.at };
          const id = doc.addVia(p, t.net.rule.viaDiameter, t.net.rule.viaDrill, [...viaLayers], t.net.code);
          for (const sl of sides)
            doc.addRun([a, p], widthOf(t.net, sl), layers[sl]!, t.net.code, [
              { point: 0, contact: { kind: "via", id: t.via } },
              { point: 1, contact: { kind: "via", id } },
            ]);
          vias++;
          length += Math.hypot(p.x - a.x, p.y - a.y);
          laid++;
          // What a later companion keeps clear of: this via's copper on every layer, its stub's on this one.
          const vgap = t.net.rv + maxCl + MARGIN, tgap = widthOf(t.net, l) / 2 + maxCl + MARGIN;
          spare.cellsIn(p.x - vgap, p.y - vgap, p.x + vgap, p.y + vgap, (cc, q) => {
            if (Math.hypot(q.x - p.x, q.y - p.y) >= vgap) return;
            usedVia.add(cc);
            for (let ll = 0; ll < spare.L; ll++) usedTrack.add(ll * spare.N + cc);
          });
          spare.cellsIn(Math.min(a.x, p.x) - tgap, Math.min(a.y, p.y) - tgap, Math.max(a.x, p.x) + tgap, Math.max(a.y, p.y) + tgap, (cc, q) => {
            if (segmentDistance(q, a, p) < tgap) for (const sl of sides) usedTrack.add(sl * spare.N + cc);
          });
        }
      }
    }
  }
  // What the copper joins now, pours included (microfab EDA-23): a track laid across an outer pour can cut the pour
  // into pieces, so a net the pour joined before routing may be open after it. Those nets are routed once more from
  // their pieces; each piece still apart after that is named open.
  const after = netIslands(doc);
  const cut = [...infoOfCode.values()].filter((n) => wanted.has(n.name) && (after.get(n.code)?.length ?? 0) > 1 && !unrouted.some((u) => u.net === n.name));
  for (const net of cut) routed.splice(routed.indexOf(net.name), routed.includes(net.name) ? 1 : 0);
  if (cut.length && pass === 1) {
    const again = routeLayout(doc, model, { ...opts, nets: cut.map((n) => n.name), ripUp: false }, 2);
    routed.push(...again.routed);
    unrouted.push(...again.unrouted);
    connections += again.connections;
    vias += again.vias;
    length += again.length;
  } else {
    const named = (isl: Island) => nameOf(isl.ends.find((e) => e.kind === "pad") ?? isl.ends[0]);
    for (const net of cut) {
      const pieces = after.get(net.code)!;
      for (const isl of pieces.slice(1))
        unrouted.push({ net: net.name, from: named(pieces[0]!), to: named(isl), reason: `the net's copper is in ${pieces.length} pieces after routing: a track cut the pour that joined them, and no path joins them again` });
    }
  }
  const complete = unrouted.length === 0;
  return {
    routed,
    unrouted,
    complete,
    connections: connections + planeVias,
    vias: vias + planeVias,
    ...(planeVias ? { planeVias } : {}),
    layers,
    planes,
    length: Math.round(length * 100) / 100,
    rounds: round,
    sharedAfterRounds,
    ...(field ? { fieldExposure: Math.round(exposure * 1000) / 1000 } : {}),
    ms: Date.now() - t0,
  };
}

/**
 * Each net's islands (by code): its pads, vias and run points joined by the board's declared contacts, as the
 * ratsnest reads them. A run point a track may land on has an identity; a pad or via counts on the routing layers
 * it reaches.
 */
function netIslands(doc: DocumentBoard): Map<number, Island[]> {
  const topology = copperTopology(doc);
  const parent = topology.points.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (const [a, b] of topology.joins) if (topology.points[a]!.net === topology.points[b]!.net) parent[find(a)] = find(b);
  const padOf = new Map<string, PadView>();
  for (const fp of doc.footprints()) for (const pad of fp.pads) padOf.set(pad.id, pad);
  // A run point's index in its run: the topology lists a run's points in order.
  const runIndex = new Map<string, number>();
  const seenRun = new Map<string, number>();
  topology.points.forEach((p) => {
    if (p.contact?.kind !== "run") return;
    const n = seenRun.get(p.contact.id) ?? 0;
    runIndex.set(`${p.contact.id}|${p.contact.point}`, n);
    seenRun.set(p.contact.id, n + 1);
  });
  const groups = new Map<number, Map<number, Island & { seen: Set<string> }>>();
  topology.points.forEach((p, i) => {
    if (p.net <= 0) return;
    const byRoot = groups.get(p.net) ?? new Map<number, Island & { seen: Set<string> }>();
    groups.set(p.net, byRoot);
    const root = find(i);
    const isl = byRoot.get(root) ?? { ends: [] as End[], points: [] as Pt[], seen: new Set<string>() };
    byRoot.set(root, isl);
    isl.points.push(p.at);
    const c = p.contact;
    if (!c) return;
    const key = c.kind === "run" ? `run|${c.id}|${c.point}` : `${c.kind}|${c.id}`;
    if (isl.seen.has(key)) {
      // One pad on several faces: one end, on every face it has.
      const e = isl.ends.find((x) => (x.kind === "pad" ? `pad|${x.pad.id}` : x.kind === "via" ? `via|${x.id}` : `run|${x.id}|${x.point}`) === key);
      if (e) for (const l of p.layers) if (!e.layers.includes(l)) e.layers.push(l);
      return;
    }
    if (c.kind !== "run") {
      const pad = c.kind === "pad" ? padOf.get(c.id) : undefined;
      if (c.kind === "pad" && !pad) return;
      isl.seen.add(key);
      isl.ends.push(pad ? { kind: "pad", pad, at: pad.at, layers: [...p.layers] } : { kind: "via", id: c.id, at: p.at, layers: [...p.layers] });
    } else if (!c.point.startsWith("unidentified:")) {
      isl.seen.add(key);
      isl.ends.push({ kind: "run", id: c.id, point: c.point, at: p.at, layers: [...p.layers], index: runIndex.get(`${c.id}|${c.point}`)!, accepts: p.acceptsContact !== false });
    }
  });
  const out = new Map<number, Island[]>();
  for (const [net, byRoot] of groups) out.set(net, [...byRoot.values()].map(({ ends, points }) => ({ ends, points })));
  return out;
}

/**
 * A run point of one side on the same spot and a shared routing layer as a point of the other, holding no declaration
 * yet: the junction that joins them with no copper.
 */
function coincident(ends: readonly End[], tree: readonly End[], layers: readonly string[], declared: Set<string>): { run: Extract<End, { kind: "run" }>; other: End } | null {
  const shares = (a: End, b: End) => a.layers.some((l) => layers.includes(l) && b.layers.includes(l));
  const open = (e: End): e is Extract<End, { kind: "run" }> => e.kind === "run" && e.accepts && !declared.has(`${e.id}|${e.point}`);
  for (const a of ends)
    for (const b of tree) {
      if (Math.abs(a.at.x - b.at.x) > 1e-6 || Math.abs(a.at.y - b.at.y) > 1e-6 || !shares(a, b)) continue;
      if (open(a)) return { run: a, other: b };
      if (open(b)) return { run: b, other: a };
    }
  return null;
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** The least distance between two segments (0 when they cross). */
function segmentSegmentDistance(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(segmentDistance(a, c, d), segmentDistance(b, c, d), segmentDistance(c, a, b), segmentDistance(d, a, b));
}
const grow = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });

/** A polyline with each point that only continues a straight line, and each repeated point, left out. */
function straightened(points: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) continue;
    const prev = out[out.length - 2];
    if (prev && last && Math.abs((last.x - prev.x) * (p.y - prev.y) - (last.y - prev.y) * (p.x - prev.x)) < 1e-9 && (last.x - prev.x) * (p.x - last.x) + (last.y - prev.y) * (p.y - last.y) > 0) out[out.length - 1] = { ...p };
    else out.push({ ...p });
  }
  return out;
}
const spread = (n: NetInfo) => {
  if (!n.pads.length) return 0;
  const xs = n.pads.map((p) => p.at.x), ys = n.pads.map((p) => p.at.y);
  return Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys);
};
const padDist = (pad: PadView, p: Pt) =>
  padDistance({ at: pad.at, rot: pad.rot, w: pad.size.w, h: pad.size.h, shape: pad.shape, roundrectRatio: pad.roundrectRatio ?? 0.25 }, p);

/** The least gap from a point to a closed ring's edges, whichever side of it the point is on. */
function ringDistance(p: Pt, ring: readonly (readonly [number, number])[]): number {
  let d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    d = Math.min(d, segmentDistance(p, { x: ring[j]![0], y: ring[j]![1] }, { x: ring[i]![0], y: ring[i]![1] }));
  return d;
}

/**
 * Whether an off-grid leg `a`–`b` of half width `hw` on `layer` stays out of every keep-out of tracks there (KiCad's
 * rule area: `items_not_allowed`). The grid keeps its cells out of them; a leg from a pad's centre to its access cell
 * is off the grid and is measured here (the hub's antenna: two GND fan-out stubs from a pad inside it, 2026-11-13).
 */
function keepoutClear(keepouts: readonly Keepout[], layer: string, a: Pt, b: Pt, hw: number): boolean {
  for (const ko of keepouts) {
    if ((ko.no && !ko.no.includes("track")) || (ko.layers && !ko.layers.includes(layer))) continue;
    const xs = ko.points.map((p) => p[0]), ys = ko.points.map((p) => p[1]);
    if (Math.max(a.x, b.x) < Math.min(...xs) - hw || Math.min(a.x, b.x) > Math.max(...xs) + hw || Math.max(a.y, b.y) < Math.min(...ys) - hw || Math.min(a.y, b.y) > Math.max(...ys) + hw) continue;
    const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.02));
    for (let i = 0; i <= n; i++) if (polygonDistance({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }, ko.points) < hw + 1e-4) return false;
  }
  return true;
}

/** The distance from `p` to a polygon (0 inside). */
function polygonDistance(p: Pt, poly: readonly (readonly [number, number])[]): number {
  if (inPolygon(p, poly)) return 0;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
    d = Math.min(d, segmentDistance(p, { x: poly[j]![0], y: poly[j]![1] }, { x: poly[i]![0], y: poly[i]![1] }));
  return d;
}

/** The extent of the board's drawings, pads, tracks, arcs and vias. */
function copperExtent(doc: BoardView): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const bump = (x: number, y: number, r = 0) => ((minX = Math.min(minX, x - r)), (minY = Math.min(minY, y - r)), (maxX = Math.max(maxX, x + r)), (maxY = Math.max(maxY, y + r)));
  const b = doc.bbox();
  if (Number.isFinite(b.minX) && Number.isFinite(b.maxX)) bump(b.minX, b.minY), bump(b.maxX, b.maxY);
  for (const fp of doc.footprints()) for (const p of fp.pads) bump(p.at.x, p.at.y, Math.max(p.size.w, p.size.h) / 2);
  for (const t of [...doc.tracks(), ...doc.arcs()]) for (const p of t.points) bump(p.x, p.y, t.widthMm / 2);
  for (const v of doc.vias()) bump(v.at.x, v.at.y, v.size / 2);
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
}

/**
 * THE BOARD EDGE AS THE SHAPE IT IS: the outer loop and the cut-outs inside it, in the board's frame
 * (x, y as KiCad states them), or null when the outline is the bounding box (then the box test says it).
 *
 * `outlineBox` is the extent only, so a notch or a cut-out inside it used to be routable space. The loops come from
 * `boardProfile` — the one reader of Edge.Cuts the STEP assembly and the 3D view already draw from — so the router,
 * the 3D view and the STEP cannot disagree about where the board is.
 */
function edgeLoops(doc: BoardView, box: Box): { outer: [number, number][]; cutouts: [number, number][][] } | null {
  const profile = boardProfile(doc);
  if (profile.source !== "edge cuts") return null;
  const boardFrame = (loop: ProfileLoop) => loopPolygon(loop, 0.2).map((p) => [p.x, -p.y] as [number, number]);
  const outer = boardFrame(profile.outer);
  if (outer.length < 3) return null;
  const cutouts = profile.cutouts.map(boardFrame).filter((ring) => ring.length >= 3);
  // A rectangle that IS the bounding box, with nothing cut out of it: the box test says exactly what the polygon
  // would, so most boards keep the cheaper per-cell arithmetic.
  const key = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
  const corners = new Set(outer.map(([x, y]) => key(x, y)));
  if (outer.length === 4 && !cutouts.length && [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]].every(([x, y]) => corners.has(key(x!, y!))))
    return null;
  return { outer, cutouts };
}

/** The outline's box (Edge.Cuts), from the board view's drawings. */
function outlineBox(doc: BoardView): Box | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const gr of doc.graphics()) {
    if (gr.layer !== "Edge.Cuts") continue;
    const pts = gr.kind === "circle" ? (() => { const [c, rim] = gr.points; const r = Math.hypot(rim.x - c.x, rim.y - c.y); return [{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r }]; })() : gr.points;
    for (const p of pts) (minX = Math.min(minX, p.x)), (minY = Math.min(minY, p.y)), (maxX = Math.max(maxX, p.x)), (maxY = Math.max(maxY, p.y));
  }
  return maxX > minX && maxY > minY ? { minX, minY, maxX, maxY } : null;
}

/** A binary min-heap of states by priority, over growable typed arrays. */
class MinHeap {
  private keys = new Float64Array(1 << 16);
  private vals = new Int32Array(1 << 16);
  size = 0;
  clear() {
    this.size = 0;
  }
  push(key: number, val: number) {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2), v = new Int32Array(this.size * 2);
      k.set(this.keys), v.set(this.vals);
      this.keys = k, this.vals = v;
    }
    let i = this.size++;
    const keys = this.keys, vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      keys[i] = keys[p]!, vals[i] = vals[p]!;
      i = p;
    }
    keys[i] = key, vals[i] = val;
  }
  pop(): number {
    const keys = this.keys, vals = this.vals;
    const top = vals[0]!;
    const n = --this.size;
    if (n > 0) {
      const key = keys[n]!, val = vals[n]!;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1]! < keys[c]!) c++;
        if (keys[c]! >= key) break;
        keys[i] = keys[c]!, vals[i] = vals[c]!;
        i = c;
      }
      keys[i] = key, vals[i] = val;
    }
    return top;
  }
}

export { clearanceBetween };
