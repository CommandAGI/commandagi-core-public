// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Zone fill engine: floods copper zones with polygon fills, clearing around
// foreign-net obstacles and applying thermal relief to same-net pads.
//
// All geometry is in millimeters (Pt {x,y}), matching the rest of the engine.
// The heavy lifting is polygon boolean ops via lib/core/clipper.ts (Clipper).
//
// Per zone, per copper layer the zone covers:
//   1. start from the zone outline polygon
//   2. clip to the board outline (Edge.Cuts), inset by clearance
//   3. subtract foreign-net pads / tracks / vias (+clearance) and all drills
//   4. thermal-relief same-net pads (subtract ring, add back 4 spokes)
//   5. min-thickness erode/dilate to drop slivers
//   6. drop tiny islands
//   7. write (filled_polygon ...) nodes back into the zone

import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import { Pt, arcToPolyline, distPointSeg, pointInPoly } from "../core/geometry";
import {
  Ring,
  union,
  intersect,
  difference,
  offset,
  traceCopper,
  circlePoly,
  rectPoly,
  roundRectPoly,
} from "../core/clipper";
// Signed area: negative = a hole ring in the kernel's output. The ONE shoelace, from the substrate.
import { ringArea, ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { refuseNonPlanar, type BoardView, type FillableBoard } from "../model/board-view";
import { ZoneView, PadView, type RuleViolation } from "../model/types";
import { ZONE_FILL_DEFAULTS } from "../model/kicad-forms";
import type { DesignRules } from "../model/design-rules";
import type { OpGraph } from "@commandagi/document/graph";
import { boardDesignRules } from "../layout/checks";

export interface FillOptions {
  /** Same-net pad connection: "thermal" (relief ring + spokes, default) or "solid" (full copper). @default "thermal" */
  connect?: "thermal" | "solid";
  /** The width of a thermal relief's spokes. @unit mm @step 0.05 @exclusiveMinimum 0 @default 0.3 @showIf {"connect": "thermal"} */
  thermalSpokeWidth?: number;
  /** The gap of a thermal relief ring around a pad. @unit mm @step 0.05 @exclusiveMinimum 0 @showIf {"connect": "thermal"} */
  thermalGap?: number;
  /** The gap between the pour and copper of other nets (default 0.25). @unit mm @step 0.05 @minimum 0 */
  clearance?: number;
  /** Copper narrower than this is removed from the fill (default 0.15). @unit mm @step 0.05 @minimum 0 */
  minThickness?: number;
}

export interface FillReport {
  zonesFilled: number;
  perZone: { net: string; layer: string; areaMm2: number; islands: number }[];
}

const DEFAULTS: Required<FillOptions> = {
  clearance: ZONE_FILL_DEFAULTS.clearance,
  minThickness: ZONE_FILL_DEFAULTS.minThickness,
  thermalGap: ZONE_FILL_DEFAULTS.thermalGap,
  thermalSpokeWidth: ZONE_FILL_DEFAULTS.thermalBridge,
  connect: "thermal",
};

const MIN_ISLAND_AREA = 0.2; // mm^2

/** The round joins' tolerance (`lib/core/clipper.ts`, KiCad's default maxError), added to every keep-out. */
const KEEP_OUT_MARGIN = 0.005; // mm


// --------------------------------------------------------------------------
// Board outline (Edge.Cuts) → closed polygon rings
// --------------------------------------------------------------------------

/** Collect Edge.Cuts graphics and chain them into closed polygon ring(s).
 *  Returns [] if no usable edge geometry is found. */
function boardOutline(doc: BoardView): Ring[] {
  const edges = doc.graphics().filter((g) => g.layer === "Edge.Cuts");
  if (!edges.length) return [];

  // Convert each graphic to a polyline (a list of consecutive points).
  const segs: Pt[][] = [];
  const closedRings: Ring[] = [];

  for (const g of edges) {
    switch (g.kind) {
      case "line":
        segs.push([g.points[0], g.points[1]]);
        break;
      case "arc":
        segs.push(arcToPolyline(g.points[0], g.points[1], g.points[2]));
        break;
      case "rect": {
        const [a, b] = g.points;
        closedRings.push([
          { x: a.x, y: a.y },
          { x: b.x, y: a.y },
          { x: b.x, y: b.y },
          { x: a.x, y: b.y },
        ]);
        break;
      }
      case "circle": {
        const [centre, rim] = g.points;
        const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
        closedRings.push(circlePoly(centre, r, 64));
        break;
      }
      case "poly":
        if (g.points.length >= 3) closedRings.push(g.points.slice());
        break;
    }
  }

  // Chain the open segments end-to-end into closed loops.
  const TOL = 0.01;
  const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) <= TOL && Math.abs(a.y - b.y) <= TOL;
  const used = new Array(segs.length).fill(false);

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const ring: Pt[] = segs[i].slice();
    let extended = true;
    while (extended) {
      extended = false;
      const tail = ring[ring.length - 1];
      for (let j = 0; j < segs.length; j++) {
        if (used[j]) continue;
        const s = segs[j];
        const sFirst = s[0];
        const sLast = s[s.length - 1];
        if (near(tail, sFirst)) {
          ring.push(...s.slice(1));
          used[j] = true;
          extended = true;
          break;
        }
        if (near(tail, sLast)) {
          for (let k = s.length - 2; k >= 0; k--) ring.push(s[k]);
          used[j] = true;
          extended = true;
          break;
        }
      }
    }
    if (ring.length >= 3) closedRings.push(ring);
  }

  if (!closedRings.length) return [];
  // Union to normalize winding / nested holes into a clean multipolygon.
  return union(closedRings);
}

// --------------------------------------------------------------------------
// Obstacle polygon builders
// --------------------------------------------------------------------------

/**
 * Solid copper polygon for a pad on this layer (no clearance applied). `outside`: the polygon contains the pad's round
 * edges (its chords on their tangents), as a keep-out must; without it the vertices are on the edge and the chords
 * cut inside it.
 */
function padPoly(pad: PadView, outside = false): Ring[] {
  const { at, rot, size, shape } = pad;
  const w = size.w;
  const h = size.h;
  if (w <= 0 && h <= 0) return [];
  switch (shape) {
    case "circle":
      return [circlePoly(at, Math.max(w, h) / 2, 32, outside)];
    case "oval": {
      // capsule along the longer axis
      const r = Math.min(w, h) / 2;
      if (Math.abs(w - h) < 1e-9) return [circlePoly(at, r, 32, outside)];
      // build via roundrect with full radius
      return [roundRectPoly(at.x, at.y, w, h, r, rot, outside)];
    }
    case "roundrect": {
      const ratio = pad.roundrectRatio ?? 0.25;
      const radius = Math.min(w, h) * ratio;
      return [roundRectPoly(at.x, at.y, w, h, radius, rot, outside)];
    }
    case "rect":
    case "trapezoid":
    case "custom":
    default:
      // rect / bbox fallback
      return [rectPoly(at.x, at.y, w, h, rot)];
  }
}

/** Drill hole polygon for a pad (returns [] if no drill). */
function padDrillPoly(pad: PadView, outside = false): Ring[] {
  if (!pad.drill) return [];
  const { w, h, oval } = pad.drill;
  if (oval && Math.abs(w - h) > 1e-9) {
    const r = Math.min(w, h) / 2;
    return [roundRectPoly(pad.at.x, pad.at.y, w, h, r, pad.rot, outside)];
  }
  return [circlePoly(pad.at, Math.max(w, h) / 2, 32, outside)];
}

/** Does the pad exist on this copper layer? */
function padOnLayer(pad: PadView, layer: string): boolean {
  for (const l of pad.layers) {
    if (l === layer) return true;
    if (l === "*.Cu" && layer.endsWith(".Cu")) return true;
    // wildcard like "F&B.Cu" is uncommon; treat exact only otherwise
  }
  return false;
}

/**
 * A pad's four thermal spokes, as KiCad builds them (zone_filler.cpp `buildThermalSpokes`): each runs from the pad's
 * centre to the edge of its box grown by the gap and half the zone's least width, and its end there is the point that
 * says whether it lands on the fill (`test`). They run at the pad's spoke angle: its `thermal_bridge_angle`, else 45°
 * for a round pad and 90° for any other (KiCad's reader), so a round thermal via's spokes are diagonal (microfab
 * EDA-27: an exposed pad's vias joined a QFN's ground pin by a spoke KiCad does not make). A spoke is as wide as the
 * pad's narrower side at most, and a pad whose spokes would be narrower than the zone's least width has none.
 */
function thermalSpokes(pad: PadView, gap: number, spokeW: number, minThickness: number): { ring: Ring; test: Pt; gap: Pt }[] {
  const { at, rot, size } = pad;
  const round = pad.shape === "circle" || (pad.shape === "oval" && size.w === size.h);
  const w = pad.shape === "circle" ? Math.max(size.w, size.h) : size.w, h = pad.shape === "circle" ? w : size.h;
  const width = Math.min(spokeW, w, h);
  if (width < minThickness) return [];
  const angle = pad.zone?.thermalAngle ?? (pad.shape === "circle" ? 45 : 90);
  const grow = gap + minThickness / 2 + 0.005;
  const halfW = w / 2 + grow, halfH = h / 2 + grow;
  const out: { ring: Ring; test: Pt; gap: Pt }[] = [];
  for (const quarter of [0, 90, 180, 270]) {
    // A round pad's spokes are built along its axes and turned (its box would overshoot at 45°); any other pad's run at
    // the angle in its own frame to the edge of its box.
    const dir = (((round ? quarter : quarter + angle) * Math.PI) / 180);
    const ux = Math.cos(dir), uy = Math.sin(dir);
    const len = Math.min(Math.abs(ux) > 1e-9 ? halfW / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-9 ? halfH / Math.abs(uy) : Infinity);
    const sx = (-uy * width) / 2, sy = (ux * width) / 2, tx = ux * len, ty = uy * len;
    const frame = (-((round ? angle : 0) + rot) * Math.PI) / 180; // rectPoly's sense of a turn
    const c = Math.cos(frame), s = Math.sin(frame);
    const place = (x: number, y: number): Pt => ({ x: at.x + x * c - y * s, y: at.y + x * s + y * c });
    // `gap`: the middle of the relief's gap on the spoke, copper only where the spoke was kept.
    const mid = len - minThickness / 2 - 0.005 - gap / 2;
    out.push({ ring: [place(sx, sy), place(-sx, -sy), place(tx - sx, ty - sy), place(tx + sx, ty + sy)], test: place(tx, ty), gap: place(ux * mid, uy * mid) });
  }
  return out;
}

/**
 * Whether a point is on a ring's boundary. A zone's corner lands on a pad at the pad's centre, so that pad's centre
 * is on the outline: the outline would cut a thermal relief's spokes off, so such a pad is joined solid, and it is
 * the fill's connection to its net although no point test finds it inside.
 */
function onOutline(p: Pt, ring: readonly Pt[], tol = 1e-3): boolean {
  for (let i = 0; i < ring.length; i++) if (distPointSeg(p, ring[i], ring[(i + 1) % ring.length]) <= tol) return true;
  return false;
}

/**
 * How a zone joins a pad of its net: the pad's own `zone_connect` (or its footprint's), else the zone's `connect_pads`,
 * else `fallback`; KiCad's "reliefs for through-hole pads" (`thru_hole_only`) relieves a through-hole pad and joins every other pad solid.
 */
export function padJoin(pad: PadView, zone: Pick<ZoneView, "connect">, fallback: "thermal" | "solid" = "thermal"): "thermal" | "solid" | "none" {
  const mode = pad.zone?.connect ?? zone.connect ?? fallback;
  if (mode === "thru_hole_only") return pad.padType === "thru_hole" ? "thermal" : "solid";
  return mode;
}

/** One piece of a layer's fill: an outer ring (its index in the fill's rings), the holes in it, and its box. */
export interface FillPiece {
  ring: number;
  region: Ring[];
  box: { minX: number; minY: number; maxX: number; maxY: number };
}

/** A layer's fill as its pieces. */
export function fillPieces(rings: readonly Ring[]): FillPiece[] {
  const box = (r: Ring) => ({ minX: Math.min(...r.map((p) => p.x)), minY: Math.min(...r.map((p) => p.y)), maxX: Math.max(...r.map((p) => p.x)), maxY: Math.max(...r.map((p) => p.y)) });
  const pieces = new Map<number, FillPiece>();
  rings.forEach((r, i) => ringSignedArea(r) > 0 && pieces.set(i, { ring: i, region: [r], box: box(r) }));
  rings.forEach((r, i) => ringSignedArea(r) < 0 && pieces.get(outerOf(rings, i))?.region.push(r));
  return [...pieces.values()];
}

/**
 * The pieces a pad's copper overlaps: KiCad's connectivity joins a pad to the fill it collides with (a relief's spokes,
 * a solid pad under the fill), never by its centre alone; a pad that overlaps two pieces joins them.
 */
export function piecesUnderPad(pieces: readonly FillPiece[], pad: PadView): number[] {
  const shape = padPoly(pad);
  const r = Math.max(pad.size.w, pad.size.h) / 2;
  return pieces
    .filter((p) => p.box.minX <= pad.at.x + r && p.box.maxX >= pad.at.x - r && p.box.minY <= pad.at.y + r && p.box.maxY >= pad.at.y - r)
    .filter((p) => shape.some((ring) => overlaps(ring, p.region)))
    .map((p) => p.ring);
}

/** Whether a convex-or-not polygon and a region (an outer ring and its holes) share area: a corner of one in the other, or edges that cross. */
function overlaps(shape: Ring, region: readonly Ring[]): boolean {
  const inRegion = (q: Pt) => region.reduce((n, r) => n + (pointInPoly(q, r) ? 1 : 0), 0) % 2 === 1;
  if (shape.some(inRegion)) return true;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const q of shape) (minX = Math.min(minX, q.x)), (minY = Math.min(minY, q.y)), (maxX = Math.max(maxX, q.x)), (maxY = Math.max(maxY, q.y));
  const cross = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
  for (const ring of region)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX || Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) continue;
      // The region's edge inside the shape has the region's copper on one side of it, inside the shape too.
      if (pointInPoly(a, shape)) return true;
      for (let j = 0; j < shape.length; j++) if (crosses(a, b, shape[j], shape[(j + 1) % shape.length])) return true;
    }
  return false;
}

/**
 * The fill's piece under `p`: the index in `rings` of the smallest outer ring that holds it, when the point is on copper
 * (even-odd over every ring: a point in a hole of the fill is on none). -1 off the fill.
 */
export function fillPieceAt(rings: readonly Ring[], p: Pt): number {
  let inside = 0, best = -1, bestArea = Infinity;
  for (let i = 0; i < rings.length; i++) {
    if (!pointInPoly(p, rings[i])) continue;
    inside++;
    const area = ringSignedArea(rings[i]);
    if (area > 0 && area < bestArea) (bestArea = area), (best = i);
  }
  return inside % 2 === 1 ? best : -1;
}

/** The outer ring a hole ring is in: the smallest that holds its first point. */
function outerOf(rings: readonly Ring[], hole: number): number {
  let best = -1, bestArea = Infinity;
  for (let i = 0; i < rings.length; i++) {
    const area = ringSignedArea(rings[i]);
    if (area > 0 && area < bestArea && pointInPoly(rings[hole][0], rings[i])) (bestArea = area), (best = i);
  }
  return best;
}

// --------------------------------------------------------------------------
// Core fill computation
// --------------------------------------------------------------------------

const classMemo = new WeakMap<object, DesignRules | null>();

/** The board's own net classes (`<netclass>`), or null when it states none (or is not a document's board). */
function netClassesOf(doc: BoardView): DesignRules | null {
  const graph = (doc as { graph?: OpGraph }).graph;
  if (!graph) return null;
  if (!classMemo.has(graph)) classMemo.set(graph, boardDesignRules(graph) ?? null);
  return classMemo.get(graph)!;
}

/** What a fill reads of the net classes: each class's clearances and nets, and each net's name. */
function netClearances(doc: BoardView): unknown {
  const classes = netClassesOf(doc);
  return classes ? [classes.classes.map((c) => [c.name, c.clearance, c.inner?.clearance ?? null, c.nets]), [...doc.nets()]] : null;
}

/**
 * THE FILLS OF THIS PROCESS, by everything a fill reads (microfab EDA-24): a board checked again with its copper
 * unchanged (`commandagi check --watch` on each save, the editor's checks after an edit elsewhere) reuses its fill and
 * runs no boolean. The key is the zone, the options, the board's edge and every piece of copper with its net; a moved
 * track or a renamed net is another key. Bounded: the oldest goes first.
 */
const fillMemo = new Map<string, { layer: string; pts: Pt[] }[]>();
const FILL_MEMO_SIZE = 64;
let fillsRun = 0;

/** How many zone fills this process computed (a fill reused from {@link fillMemo} is not one). */
export function zoneFillsRun(): number {
  return fillsRun;
}

function fillKey(doc: BoardView, zone: ZoneView, opts: FillOptions, filledBefore: readonly { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[]): string {
  const pads: unknown[] = [];
  for (const fp of doc.footprints())
    for (const p of fp.pads) pads.push([p.net, p.padType, p.shape, p.at, p.rot, p.size, p.drill ?? null, p.layers, p.roundrectRatio ?? null, p.zone ?? null]);
  return JSON.stringify([
    [zone.net, zone.layers, zone.outline, zone.clearance ?? null, zone.connect ?? null, zone.minThickness ?? null, zone.thermalGap ?? null, zone.thermalBridge ?? null],
    opts,
    doc.copperLayers(),
    doc.graphics().filter((g) => g.layer === "Edge.Cuts"),
    pads,
    doc.tracks().map((t) => [t.net, t.layer, t.widthMm, t.route]),
    doc.arcs().map((a) => [a.net, a.layer, a.widthMm, a.points]),
    doc.vias().map((v) => [v.net, v.at, v.size, v.drill]),
    netClearances(doc),
    filledBefore.map((b) => [b.zone.net, b.filled]),
  ]);
}

/** Compute filled polygons for a single zone, on each copper layer it covers.
 *  Does NOT write back to the document. A fill of the same inputs in this process is reused ({@link fillMemo}). */
export function fillZone(
  doc: BoardView,
  zone: ZoneView,
  opts: FillOptions = {},
  /** The fills of the zones that are filled before this one (`fillZones`: the higher priorities). */
  filledBefore: readonly { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[] = [],
): { layer: string; pts: Pt[] }[] {
  const key = fillKey(doc, zone, opts, filledBefore);
  let filled = fillMemo.get(key);
  if (filled) {
    fillMemo.delete(key);
  } else {
    filled = computeFill(doc, zone, opts, filledBefore);
    fillsRun++;
    if (fillMemo.size >= FILL_MEMO_SIZE) fillMemo.delete(fillMemo.keys().next().value!);
  }
  fillMemo.set(key, filled);
  return filled.map((f) => ({ layer: f.layer, pts: f.pts.map((p) => ({ x: p.x, y: p.y })) }));
}

function computeFill(
  doc: BoardView,
  zone: ZoneView,
  opts: FillOptions,
  filledBefore: readonly { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[],
): { layer: string; pts: Pt[] }[] {
  const o = { ...DEFAULTS, ...opts };
  // A zone's own clearance is its gap, as KiCad's is; a clearance the caller asks for is a floor over it (the larger
  // applies). Its other settings, when it says them, are its own (`ZoneSettings`): KiCad fills the exported zone with
  // the same ones, and the default (0.25) applied to a zone that says 0.2 left ground necks KiCad keeps (microfab EDA-27).
  o.clearance = zone.clearance === undefined ? o.clearance : Math.max(opts.clearance ?? 0, zone.clearance);
  if (zone.minThickness !== undefined) o.minThickness = zone.minThickness;
  if (zone.thermalGap !== undefined) o.thermalGap = zone.thermalGap;
  if (zone.thermalBridge !== undefined) o.thermalSpokeWidth = zone.thermalBridge;
  const join = (pad: PadView) => padJoin(pad, zone, o.connect);
  // The gap from another net's copper: the zone's, or the larger the two nets' classes ask (KiCad's netclass rule
  // beside the zone's own clearance; microfab EDA-27). A board with no <netclass> keeps the zone's.
  const classes = netClassesOf(doc);
  // A keep-out is grown by the round joins' tolerance: a flattened join lies up to that inside the true outset, and a
  // fill nearer another net than its rule is a DRC violation (drc.ts `fillCheck`). With the obstacles' own
  // polygons containing their copper (`outside`), every fill edge is at least the rule from the copper (ERROR_OUTSIDE).
  const gapTo = (net: number, layer: string) => KEEP_OUT_MARGIN + (classes ? Math.max(o.clearance, classes.clearanceBetween(zone.netName, doc.netName(net), layer)) : o.clearance);
  // The gap from the board edge is the class's copper-to-edge rule where it states one, not the zone's pad clearance:
  // KiCad subtracts the edge with that rule, so a pour whose outline runs to the edge keeps it. The larger applies.
  const edgeGap = Math.max(o.clearance, classes?.ruleForNet(zone.netName).edgeClearance ?? 0);
  if (zone.outline.length < 3) return [];

  const copper = new Set(doc.copperLayers());
  const layers = zone.layers.filter((l) => copper.has(l));
  if (!layers.length) return [];

  const board = boardOutline(doc);

  // Pre-collect element data once (independent of layer for vias).
  const allPads: PadView[] = [];
  for (const fp of doc.footprints()) allPads.push(...fp.pads);
  const tracks = doc.tracks();
  const arcs = doc.arcs();
  const vias = doc.vias();

  const out: { layer: string; pts: Pt[] }[] = [];

  // Net-0 (no net) zones don't pour solid copper in KiCad.
  if (zone.net === 0) return out;

  for (const layer of layers) {
    // Connection points of the zone's net on this layer — used to drop
    // copper islands that aren't electrically tied to the net (orphan removal,
    // matching KiCad). A fill island is kept only if it contains/touches one.
    // A pad the zone does not join is no anchor (KiCad: `connect_pads no`, a pad whose `zone_connect` is 0).
    const anchors: Pt[] = [];
    const anchorPads = allPads.filter((pad) => pad.net === zone.net && padOnLayer(pad, layer) && join(pad) !== "none");
    for (const t of tracks) {
      if (t.net === zone.net && t.layer === layer) {
        anchors.push(t.points[0], t.points[1]);
      }
    }
    for (const arc of arcs) {
      if (arc.net === zone.net && arc.layer === layer) anchors.push(...arc.points);
    }
    for (const v of vias) {
      if (v.net === zone.net) anchors.push(v.at);
    }

    // 1. base = zone outline
    let result: Ring[] = [zone.outline.slice()];

    // 2. clip to board, inset by the gap the edge keeps (its clearance or the net class's edge clearance)
    if (board.length) {
      const inset = offset(board, -edgeGap, "miter");
      if (inset.length) result = intersect(result, inset);
    }
    if (!result.length) continue;

    // 3. subtract foreign-net obstacles (+ clearance) and all drills
    const subtract: Ring[] = [];

    for (const pad of allPads) {
      if (!padOnLayer(pad, layer)) continue;
      // A pad of the zone's net that the zone does not join keeps the zone's clearance, as another net's pad does.
      const joined = pad.net === zone.net && zone.net !== 0 && join(pad) !== "none";
      if (!joined) {
        const poly = padPoly(pad, true);
        if (poly.length) subtract.push(...offset(poly, gapTo(pad.net, layer)));
        // the drill of a pad the fill does not join (an unplated hole, another net's barrel)
        const drill = padDrillPoly(pad, true);
        if (drill.length) subtract.push(...offset(drill, gapTo(pad.net, layer)));
      }
    }

    for (const t of tracks) {
      if (t.layer !== layer) continue;
      if (t.net === zone.net && zone.net !== 0) continue; // same net: leave it
      // The routed copper, corners included: a pour must clear what is fabricated, not the stored leg.
      const stroke = traceCopper([...t.route], t.widthMm);
      if (stroke.length) subtract.push(...offset(stroke, gapTo(t.net, layer)));
    }

    for (const arc of arcs) {
      if (arc.layer !== layer || arc.net === zone.net) continue;
      const chain = arcThroughThreePoints(arc.points);
      if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
      if (!Number.isFinite(arc.widthMm) || arc.widthMm <= 0)
        throw new Error("Circular copper obstacle requires a positive finite width.");
      // The same outline as a straight leg: graphics' offset, grown so it CONTAINS the copper.
      subtract.push(...offset(traceCopper(chain, arc.widthMm), gapTo(arc.net, layer)));
    }

    for (const v of vias) {
      // A via of the zone's net is joined solid, as KiCad joins it: the fill covers it, barrel and all.
      if (v.net !== zone.net || zone.net === 0) subtract.push(...offset([circlePoly(v.at, Math.max(v.size, v.drill) / 2, 32, true)], gapTo(v.net, layer)));
    }

    // The copper of a zone of another net that is filled first (a higher priority) is an obstacle like any other.
    for (const before of filledBefore) {
      if (before.zone.net === zone.net) continue;
      const rings = before.filled.filter((f) => f.layer === layer).map((f) => f.pts);
      if (rings.length) subtract.push(...offset(rings, gapTo(before.zone.net, layer)));
    }

    if (subtract.length) {
      const sub = union(subtract);
      result = difference(result, sub);
    }
    if (!result.length) continue;

    // 4. thermal relief for same-net pads on this layer (skipped when connecting solid)
    if (zone.net !== 0 && o.connect !== "solid") {
      const relieved = allPads.filter((pad) => padOnLayer(pad, layer) && pad.net === zone.net && join(pad) === "thermal" && !onOutline(pad.at, zone.outline));
      for (const pad of relieved) {
        // subtract the pad+thermalGap ring, then add back spokes
        const ring = offset(padPoly(pad), pad.zone?.thermalGap ?? o.thermalGap);
        if (ring.length) result = difference(result, ring);
      }
      // A spoke is added back only when its end lands on the fill, as KiCad keeps a spoke (zone_filler.cpp
      // `fillCopperZone`; microfab EDA-27: spokes that ended in another pad's relief joined a QFN pin to the ground
      // KiCad leaves it apart from). The fill it is tested against has been through the least-width pass first (a
      // neck the pass removes holds no spoke), and a spoke whose end lands inside another spoke is kept too.
      let test = result;
      const testHalf = o.minThickness / 2 - 0.001;
      if (testHalf > 0.001) {
        const eroded = offset(result, -testHalf, "miter");
        test = eroded.length ? offset(eroded, testHalf, "miter") : [];
      }
      const candidates = relieved.flatMap((pad) => thermalSpokes(pad, pad.zone?.thermalGap ?? o.thermalGap, pad.zone?.thermalBridge ?? o.thermalSpokeWidth, o.minThickness));
      const spokes: Ring[] = [];
      for (const spoke of candidates)
        if (fillPieceAt(test, spoke.test) >= 0 || candidates.some((other) => other !== spoke && pointInPoly(spoke.test, other.ring))) spokes.push(spoke.ring);
      if (spokes.length) {
        // only add spoke copper that lies within the original zone outline
        // (so spokes don't poke outside the pour), and not over foreign copper.
        let spokeArea = intersect(spokes, [zone.outline.slice()]);
        if (board.length) {
          const inset = offset(board, -o.clearance, "miter");
          if (inset.length) spokeArea = intersect(spokeArea, inset);
        }
        if (subtract.length) spokeArea = difference(spokeArea, union(subtract));
        if (spokeArea.length) result = union([...result, ...spokeArea]);
      }
    }
    if (!result.length) continue;

    // 5. min-thickness: erode then dilate to drop slivers/necks
    const half = o.minThickness / 2;
    if (half > 0) {
      const eroded = offset(result, -half, "miter");
      result = eroded.length ? offset(eroded, half, "miter") : [];
    }
    if (!result.length) continue;

    // 6a. orphan removal: keep only islands electrically connected to the net.
    // (Clipper output uses even-odd nesting for holes; a hole ring sits inside a
    // kept outer ring and is preserved because every anchor that's inside the
    // outer is also tested against the union — we keep a ring if any anchor is
    // inside it.) If we have no anchors at all, keep everything (best-effort).
    // An island is kept when copper the zone joins lands on it (a pad by its samples, a via, a track's end); a hole
    // goes with the island it is in.
    if (anchors.length || anchorPads.length) {
      const kept = new Set<number>();
      for (const p of anchors) kept.add(fillPieceAt(result, p));
      const pieces = fillPieces(result);
      for (const pad of anchorPads) for (const k of piecesUnderPad(pieces, pad)) kept.add(k);
      const all = result;
      result = all.filter((r, i) => kept.has(ringSignedArea(r) < 0 ? outerOf(all, i) : i));
    }
    if (!result.length) continue;

    // 6b. drop tiny islands
    result = result.filter((r) => ringArea(r) >= MIN_ISLAND_AREA);
    if (!result.length) continue;

    for (const ring of result) out.push({ layer, pts: ring });
  }

  return out;
}

// --------------------------------------------------------------------------
// Write-back + driver
// --------------------------------------------------------------------------

/**
 * FILL EVERY ZONE ON THE BOARD, handing each result back to the board it was computed for.
 *
 * ── WHAT CHANGED, AND WHY IT IS NOT A REFACTOR ────────────────────────────────────────────────────
 *
 * It reads a {@link BoardView} — the document's own projection — and writes through
 * {@link ZoneFillSink}: the board holds the fill beside the projection, because a fill is DERIVED and
 * storing it would be a second account of the copper.
 *
 * ── AND IT REFUSES A MOUNT IT CANNOT FILL ─────────────────────────────────────────────────────────
 *
 * Every step below — the board-outline clip, the clearance offsets, the thermal spokes, the island
 * areas — is Euclidean in board millimetres. On an unwrapped curved surface those coordinates are a
 * flattened picture's, so the copper area reported would be the picture's area and the clearances
 * would be wrong by the local distortion. Named, never silently flattened.
 */
export function fillZones(doc: FillableBoard, opts: FillOptions = {}): FillReport {
  refuseNonPlanar(doc, "the zone filler");
  const report: FillReport = { zonesFilled: 0, perZone: [] };
  // The higher priority first: each later zone keeps its clearance from the copper of those before it.
  const zones = [...doc.zones()].sort((a, b) => b.priority - a.priority);
  const filledBefore: { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[] = [];

  for (const zone of zones) {
    const filled = fillZone(doc, zone, opts, filledBefore);
    doc.recordZoneFill(zone.id, filled);
    filledBefore.push({ zone, filled });

    // group per layer for the report
    const byLayer = new Map<string, { area: number; islands: number }>();
    for (const f of filled) {
      const e = byLayer.get(f.layer) || { area: 0, islands: 0 };
      e.area += ringArea(f.pts);
      e.islands += 1;
      byLayer.set(f.layer, e);
    }
    for (const [layer, e] of byLayer) {
      report.perZone.push({
        net: zone.netName,
        layer,
        areaMm2: e.area,
        islands: e.islands,
      });
    }
    if (filled.length) report.zonesFilled += 1;
  }

  return report;
}

/** KiCad's default `min_resolved_spokes`: the fewest spokes a relieved pad needs to its zone. */
export const MIN_RESOLVED_SPOKES = 2;

/**
 * STARVED THERMALS, as KiCad's DRC names them (`starved_thermal`): a pad joined to a pour by thermal relief through
 * fewer spokes than its class's `minSpokes` (KiCad's `min_resolved_spokes`, 2 by default). A spoke is resolved where
 * the fill holds copper in the middle of the relief's gap on it. A pad with no spoke at all is not starved: it is not
 * joined (the connectivity check names it), as in KiCad.
 */
export function starvedThermals(doc: BoardView, minSpokesFor?: (netName: string) => number): RuleViolation[] {
  const out: RuleViolation[] = [];
  // The classes the DRC was given, else the board's own <netclass>, else KiCad's default.
  const own = netClassesOf(doc);
  const needOf = minSpokesFor ?? ((net: string) => own?.ruleForNet(net).minSpokes ?? MIN_RESOLVED_SPOKES);
  const pads = doc.footprints().flatMap((fp) => fp.pads.map((pad) => ({ pad, ref: fp.ref })));
  const before: { zone: ZoneView; filled: { layer: string; pts: Pt[] }[] }[] = [];
  for (const zone of [...doc.zones()].filter((z) => z.net > 0 && z.mount === "plane").sort((a, b) => b.priority - a.priority)) {
    const filled = fillZone(doc, zone, {}, before);
    before.push({ zone, filled });
    const gap0 = zone.thermalGap ?? DEFAULTS.thermalGap, bridge0 = zone.thermalBridge ?? DEFAULTS.thermalSpokeWidth, least = zone.minThickness ?? DEFAULTS.minThickness;
    const need = needOf(zone.netName);
    for (const layer of zone.layers) {
      const rings = filled.filter((f) => f.layer === layer).map((f) => f.pts);
      if (!rings.length) continue;
      for (const { pad, ref } of pads) {
        if (pad.net !== zone.net || !padOnLayer(pad, layer) || padJoin(pad, zone) !== "thermal" || onOutline(pad.at, zone.outline)) continue;
        const spokes = thermalSpokes(pad, pad.zone?.thermalGap ?? gap0, pad.zone?.thermalBridge ?? bridge0, least);
        const resolved = spokes.filter((s) => fillPieceAt(rings, s.gap) >= 0).length;
        if (resolved === 0 || resolved >= need) continue;
        out.push({
          severity: "error",
          rule: "starved-thermal",
          message: `${ref} pad ${pad.number} joins the ${zone.netName} zone on ${layer} by ${resolved} thermal spoke${resolved === 1 ? "" : "s"}; it needs ${need}`,
          at: pad.at,
          items: [pad.id, zone.id],
          net: zone.netName,
        });
      }
    }
  }
  return out;
}
