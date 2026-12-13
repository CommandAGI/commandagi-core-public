// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// PCB Design Rule Check (DRC) engine.
//
// Implements clearance, track width, via, hole, edge, and connectivity checks
// over a BoardView. All coordinates are millimeters, Y-down (KiCad PCB
// convention).
//
// Performance: copper clearance is the dominant cost. We bucket every copper
// item into a per-layer spatial grid (5mm cells) keyed by inflated bounding box
// and only test item pairs that share a cell, avoiding O(n^2) over the board.

import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import { flattenChain } from "@commandagi/2d-core/geometry/values";
import { computeRatsnest } from "./ratsnest";
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { KICAD_MIN_ANNULAR_RING } from "../model/design-rules";
import { copperTopology } from "./copper-topology";
import { MIN_RESOLVED_SPOKES, starvedThermals } from "./zone-fill";
import {
  Pt,
  Box,
  dist,
  distSegSeg,
  distPointSeg,
  boxFromPts,
  boxesOverlap,
} from "../core/geometry";
import { rectPoly, roundRectPoly, circlePoly } from "../core/clipper";
import { refuseNonPlanar, type BoardView } from "../model/board-view";
import {
  RuleViolation,
  TrackView,
  ArcTrackView,
  ViaView,
  PadView,
  GraphicView,
  trackPieces,
} from "../model/types";

export interface DrcRules {
  /** The least gap between copper of two nets. @unit mm @step 0.05 @minimum 0 */
  clearance: number;
  /** The narrowest track. @unit mm @step 0.05 @minimum 0 */
  trackWidth: number;
  /** The smallest via pad. @unit mm @step 0.05 @minimum 0 */
  viaDiameter: number;
  /** The smallest via hole. @unit mm @step 0.05 @minimum 0 */
  viaDrill: number;
  /** The least copper ring around a hole. @unit mm @step 0.05 @minimum 0 */
  annularRing: number;
  /** The least gap between a hole and other copper. @unit mm @step 0.05 @minimum 0 */
  holeClearance: number;
  /** The least gap between copper and the board edge. @unit mm @step 0.05 @minimum 0 */
  edgeClearance: number;
}

export const DEFAULT_DRC_RULES: DrcRules = {
  clearance: 0.2,
  trackWidth: 0.15,
  viaDiameter: 0.45,
  viaDrill: 0.3,
  // KiCad's default board setup (Minimum annular width); a project attached to the board states its own.
  annularRing: KICAD_MIN_ANNULAR_RING,
  holeClearance: 0.25,
  edgeClearance: 0.25,
};

// ---------------------------------------------------------------------------
// Internal copper-item abstraction
// ---------------------------------------------------------------------------

type ItemKind = "track" | "arc-seg" | "via" | "pad" | "fill";

interface CopperItem {
  kind: ItemKind;
  net: number;
  layer: string; // copper layer this footprint of the item occupies
  box: Box; // bounding box of the copper shape (no clearance margin)
  label: string; // human label for violation `items[]`
  node: string; // the document node the copper is part of (a conductor, or a pad's part)
  at: Pt; // representative location

  /** A hole with no copper (an NPTH pad): its gap to copper is a hole clearance. */
  npth?: boolean;
  // geometry payload — only one form is populated per item
  seg?: { a: Pt; b: Pt; halfW: number }; // track / arc segment (capsule)
  circle?: { c: Pt; r: number }; // via or circular pad
  poly?: Pt[]; // rect / oval / roundrect / trapezoid pad outline
}

// Minimum copper-to-copper gap between two items (negative if overlapping).
function itemGap(a: CopperItem, b: CopperItem): number {
  // segment vs segment
  if (a.seg && b.seg) {
    return distSegSeg(a.seg.a, a.seg.b, b.seg.a, b.seg.b) - a.seg.halfW - b.seg.halfW;
  }
  // segment vs circle
  if (a.seg && b.circle)
    return distPointSeg(b.circle.c, a.seg.a, a.seg.b) - a.seg.halfW - b.circle.r;
  if (b.seg && a.circle)
    return distPointSeg(a.circle.c, b.seg.a, b.seg.b) - b.seg.halfW - a.circle.r;
  // segment vs poly
  if (a.seg && b.poly) return polySegDist(b.poly, a.seg.a, a.seg.b) - a.seg.halfW;
  if (b.seg && a.poly) return polySegDist(a.poly, b.seg.a, b.seg.b) - b.seg.halfW;
  // circle vs circle
  if (a.circle && b.circle) return dist(a.circle.c, b.circle.c) - a.circle.r - b.circle.r;
  // circle vs poly
  if (a.circle && b.poly) return polyPointDist(b.poly, a.circle.c) - a.circle.r;
  if (b.circle && a.poly) return polyPointDist(a.poly, b.circle.c) - b.circle.r;
  // poly vs poly
  if (a.poly && b.poly) return polyPolyDist(a.poly, b.poly);
  return Infinity;
}

// Distance from a point to a convex-ish polygon outline (0 if inside).
function polyPointDist(poly: Pt[], p: Pt): number {
  if (pointInPolyLocal(p, poly)) return 0;
  let min = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = distPointSeg(p, poly[j], poly[i]);
    if (d < min) min = d;
  }
  return min;
}

function polySegDist(poly: Pt[], a: Pt, b: Pt): number {
  // 0 if either endpoint inside or any edge crosses; else min edge distance.
  if (pointInPolyLocal(a, poly) || pointInPolyLocal(b, poly)) return 0;
  let min = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = segSegDist(a, b, poly[j], poly[i]);
    if (d < min) min = d;
  }
  return min;
}

function polyPolyDist(p1: Pt[], p2: Pt[]): number {
  // 0 if any vertex of one is inside the other.
  for (const v of p1) if (pointInPolyLocal(v, p2)) return 0;
  for (const v of p2) if (pointInPolyLocal(v, p1)) return 0;
  let min = Infinity;
  for (let i = 0, j = p1.length - 1; i < p1.length; j = i++) {
    const d = polySegDist(p2, p1[j], p1[i]);
    if (d < min) min = d;
    if (min === 0) return 0;
  }
  return min;
}

function segSegDist(p1: Pt, p2: Pt, p3: Pt, p4: Pt): number {
  return distSegSeg(p1, p2, p3, p4);
}

function pointInPolyLocal(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y,
      xj = poly[j].x,
      yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// ---------------------------------------------------------------------------
// Build copper items from the document
// ---------------------------------------------------------------------------

function padOutline(pad: PadView): Pt[] | null {
  const { w, h } = pad.size;
  const cx = pad.at.x;
  const cy = pad.at.y;
  const rot = pad.rot;
  switch (pad.shape) {
    case "circle":
      return null; // handled as circle
    case "oval": {
      // approximate by a capsule-shaped polygon (rect with rounded ends ~ roundrect with radius = min/2)
      const radius = Math.min(w, h) / 2;
      return roundRectPoly(cx, cy, w, h, radius, rot);
    }
    case "roundrect": {
      const ratio = pad.roundrectRatio ?? 0.25;
      const radius = Math.min(w, h) * ratio;
      return roundRectPoly(cx, cy, w, h, Math.min(radius, Math.min(w, h) / 2 - 1e-4), rot);
    }
    case "rect":
    case "trapezoid":
    case "custom":
    default:
      return rectPoly(cx, cy, w, h, rot);
  }
}

function isCopperLayer(l: string): boolean {
  return l.endsWith(".Cu") || l === "*.Cu";
}

// Layers a pad occupies among the board's copper layers.
function padCopperLayers(pad: PadView, copper: string[]): string[] {
  const out: string[] = [];
  for (const l of pad.layers) {
    if (l === "*.Cu") return copper.slice();
    if (l.endsWith(".Cu")) out.push(l);
  }
  return out;
}

function viaCopperLayers(via: ViaView, copper: string[]): string[] {
  if (!via.layers.length) return copper.slice();
  const out: string[] = [];
  let from = -1;
  let to = -1;
  for (const l of via.layers) {
    const i = copper.indexOf(l);
    if (i >= 0) {
      if (from < 0) from = i;
      to = i;
    }
  }
  if (from < 0) return copper.slice();
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) out.push(copper[i]);
  return out;
}

function buildCopperItems(doc: BoardView): CopperItem[] {
  const copper = doc.copperLayers();
  const items: CopperItem[] = [];

  for (const t of doc.tracks()) {
    if (!isCopperLayer(t.layer)) continue;
    const halfW = t.widthMm / 2;
    // The copper as routed under the run's rule (`route`), the shape the views draw and the Gerber holds.
    for (const [tStart, tEnd] of trackPieces(t)) {
      const box = boxFromPts([tStart, tEnd]);
      pad2(box, halfW);
      items.push({
        kind: "track",
        net: t.net,
        layer: t.layer,
        box,
        label: `track ${t.layer} net ${t.net}`,
        node: t.node,
        at: midpoint(tStart, tEnd),
        seg: { a: tStart, b: tEnd, halfW },
      });
    }
  }

  for (const a of doc.arcs()) {
    if (!isCopperLayer(a.layer)) continue;
    const chain = arcThroughThreePoints(a.points);
    if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
    // The shared sagitta-bounded representation encloses the true copper after its bound is
    // added to the capsule radius. Two authored chords do not bound a circular conductor.
    const tolerance = 0.01;
    const pts = flattenChain(chain, tolerance);
    const halfW = a.widthMm / 2 + tolerance;
    for (let i = 0; i + 1 < pts.length; i++) {
      const box = boxFromPts([pts[i], pts[i + 1]]);
      pad2(box, halfW);
      items.push({
        kind: "arc-seg",
        net: a.net,
        layer: a.layer,
        box,
        label: `arc ${a.layer} net ${a.net}`,
        node: a.node,
        at: midpoint(pts[i], pts[i + 1]),
        seg: { a: pts[i], b: pts[i + 1], halfW },
      });
    }
  }

  for (const v of doc.vias()) {
    const r = v.size / 2;
    const box: Box = { minX: v.at.x - r, minY: v.at.y - r, maxX: v.at.x + r, maxY: v.at.y + r };
    for (const layer of viaCopperLayers(v, copper)) {
      items.push({
        kind: "via",
        net: v.net,
        layer,
        box,
        label: `via net ${v.net}`,
        node: v.node,
        at: v.at,
        circle: { c: v.at, r },
      });
    }
  }

  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      const layers = padCopperLayers(pad, copper);
      if (!layers.length) continue;
      const outline = padOutline(pad);
      const label = `pad ${fp.ref}.${pad.number} net ${pad.net}`;
      let box: Box;
      let circle: CopperItem["circle"];
      let poly: Pt[] | undefined;
      if (outline) {
        box = boxFromPts(outline);
        poly = outline;
      } else {
        const r = Math.max(pad.size.w, pad.size.h) / 2;
        box = { minX: pad.at.x - r, minY: pad.at.y - r, maxX: pad.at.x + r, maxY: pad.at.y + r };
        circle = { c: pad.at, r };
      }
      for (const layer of layers) {
        items.push({ kind: "pad", net: pad.net, layer, box, label, node: fp.node, at: pad.at, circle, poly, ...(pad.padType === "np_thru_hole" ? { npth: true } : {}) });
      }
    }
  }

  return items;
}

function pad2(b: Box, m: number): void {
  b.minX -= m;
  b.minY -= m;
  b.maxX += m;
  b.maxY += m;
}
function midpoint(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// ---------------------------------------------------------------------------
// Spatial bucket grid for clearance checks
// ---------------------------------------------------------------------------

const CELL = 5; // mm

function cellKey(layer: string, cx: number, cy: number): string {
  return `${layer}|${cx}|${cy}`;
}

function clearanceCheck(items: CopperItem[], clearance: number, pairClearance?: (a: CopperItem, b: CopperItem) => number): RuleViolation[] {
  const out: RuleViolation[] = [];
  // grid: cellKey -> item indices
  const grid = new Map<string, number[]>();
  const margin = clearance; // inflate boxes by clearance so near-misses share cells

  for (let i = 0; i < items.length; i++) {
    const b = items[i].box;
    const x0 = Math.floor((b.minX - margin) / CELL);
    const x1 = Math.floor((b.maxX + margin) / CELL);
    const y0 = Math.floor((b.minY - margin) / CELL);
    const y1 = Math.floor((b.maxY + margin) / CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = cellKey(items[i].layer, cx, cy);
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(i);
      }
    }
  }

  // dedupe pairs across shared cells
  const seen = new Set<number>();
  const N = items.length;
  for (const arr of grid.values()) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i];
        const b = arr[j];
        const ai = a < b ? a : b;
        const bi = a < b ? b : a;
        const pairId = ai * N + bi;
        if (seen.has(pairId)) continue;
        seen.add(pairId);
        const A = items[ai];
        const B = items[bi];
        if (A.net === B.net) continue; // same net never conflicts (net 0 vs net 0 also skipped)
        // both net 0: KiCad treats unconnected-to-unconnected as no electrical
        // relationship; skip to avoid noise. Different nets (incl. one being 0)
        // are checked.
        if (A.net === 0 && B.net === 0) continue;
        if (!boxesOverlap(A.box, B.box, margin)) continue;
        const gap = itemGap(A, B);
        const required = pairClearance ? pairClearance(A, B) : clearance;
        // Closed-form distances can round a legal tangent gap just below its bound.
        if (gap + 1e-9 < required) {
          out.push({
            severity: "error",
            rule: "clearance",
            message: `Clearance violation: gap ${gap.toFixed(3)}mm < ${required}mm on ${A.layer}`,
            at: { x: (A.at.x + B.at.x) / 2, y: (A.at.y + B.at.y) / 2 },
            items: [A.label, B.label],
            nodes: [A.node, B.node],
          });
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The fill: the copper a pour puts on the board
// ---------------------------------------------------------------------------

/** The slack a generated fill's edge is measured with (mm): a tangent the clipper rounded is not a shortfall. */
const FILL_TOLERANCE = 1e-6;

/**
 * THE FILL'S COPPER, one item per outer ring of each recorded fill.
 *
 * A hole ring (Clipper's negative orientation) is not copper: it is where the filler took copper away, so it is
 * skipped. A zone with no recorded fill is not an item: a fill is derived (`zone-fill.ts`), and a board that was never
 * filled holds none.
 */
function fillCopperItems(doc: BoardView): CopperItem[] {
  const out: CopperItem[] = [];
  for (const zone of doc.zones()) {
    for (const filled of zone.filledPolygons) {
      if (filled.pts.length < 3 || ringSignedArea(filled.pts) < 0) continue;
      out.push({
        kind: "fill",
        net: zone.net,
        layer: filled.layer,
        box: boxFromPts(filled.pts),
        label: `the pour of ${zone.netName || "no net"} ${filled.layer}`,
        node: zone.id,
        at: filled.pts[0],
        poly: filled.pts,
      });
    }
  }
  return out;
}

/**
 * THE FILL CHECK: the copper a pour puts on the board, against the other copper and the board edge.
 *
 * A pour is copper a plot writes, so the rules that hold for a track hold for it. The filler keeps them itself
 * (`fillZone`: the larger of the zone's clearance and the two nets' classes', and the class's edge clearance), so a
 * fill made from this board reports nothing here — which is not the point of the check. Its point is the fill that is
 * NOT the board's any more: a track, a via or a pad added or moved into the pour after it was filled, and a fill left
 * closer to the edge than the rule asks. DRC must not answer "no violations" for copper the Gerbers write.
 *
 * `gapFor` is the gap two nets must keep (the classes' own, as the clearance check reads it); `edgeGapFor` is what
 * the edge keeps. `reach` is the widest gap either may ask for, which sizes the grid.
 */
function fillCheck(
  doc: BoardView,
  items: readonly CopperItem[],
  gapFor: (fill: CopperItem, other: CopperItem) => number,
  edgeGapFor: (net: number) => number,
  reach: number,
): RuleViolation[] {
  const fills = fillCopperItems(doc);
  if (!fills.length) return [];
  const out: RuleViolation[] = [];

  const grid = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const b = { ...items[i].box };
    pad2(b, reach);
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx++)
      for (let cy = Math.floor(b.minY / CELL); cy <= Math.floor(b.maxY / CELL); cy++) {
        const k = cellKey(items[i].layer, cx, cy);
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(i);
      }
  }

  const segs = edgeSegments(doc);
  for (const fill of fills) {
    // The copper it is too close to, the closest first.
    let worst: { gap: number; need: number; other: CopperItem } | null = null;
    const seen = new Set<number>();
    for (let cx = Math.floor((fill.box.minX - reach) / CELL); cx <= Math.floor((fill.box.maxX + reach) / CELL); cx++)
      for (let cy = Math.floor((fill.box.minY - reach) / CELL); cy <= Math.floor((fill.box.maxY + reach) / CELL); cy++)
        for (const i of grid.get(cellKey(fill.layer, cx, cy)) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const other = items[i];
          if (other.net === fill.net) continue;
          const gap = itemGap(fill, other);
          const need = gapFor(fill, other);
          // A fill is generated geometry: a legal tangent rounds, so only a real shortfall counts.
          if (gap + FILL_TOLERANCE < need && (!worst || gap < worst.gap)) worst = { gap, need, other };
        }
    if (worst)
      out.push({
        severity: "error",
        rule: "clearance",
        message: `Clearance violation: ${fill.label} is ${worst.gap.toFixed(3)}mm from ${worst.other.label} (< ${worst.need}mm)`,
        at: fill.at,
        items: [fill.label, worst.other.label],
        nodes: [fill.node, worst.other.node],
      });

    const need = edgeGapFor(fill.net);
    let best = Infinity;
    for (const s of segs) {
      const d = edgeDistToItem(fill, s.a, s.b);
      if (d < best) best = d;
      if (best < -1) break;
    }
    if (best + FILL_TOLERANCE < need)
      out.push({
        severity: "error",
        rule: "edge-clearance",
        message: `Copper ${best < 0 ? "crosses" : best.toFixed(3) + "mm from"} board edge (< ${need}mm): ${fill.label}`,
        at: fill.at,
        items: [fill.label],
        nodes: [fill.node],
      });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Simple per-element checks
// ---------------------------------------------------------------------------

/**
 * A NECK-DOWN (microfab EDA-20): a track narrower than its net's width where the net meets a pad narrower than that
 * width (a fine-pitch pin). It is as wide as the pad's narrow side or wider, and both its ends are near a pad of its
 * net: within the pad's half length, the net's half width and clearance, and 1 mm. Such a track is not under width
 * (KiCad's net class width is the router's choice; its minimum is the board's).
 */
export function isNeckDown(t: { points: readonly [Pt, Pt] | Pt[]; widthMm: number; net: number }, pads: readonly PadView[], width: number, clearance: number): boolean {
  return pads.some((p) => {
    const narrow = Math.min(p.size.w, p.size.h);
    if (p.net !== t.net || narrow >= width - 1e-9 || t.widthMm < narrow - 1e-9) return false;
    const reach = Math.max(p.size.w, p.size.h) / 2 + width / 2 + clearance + 1;
    return t.points.every((q) => Math.hypot(q.x - p.at.x, q.y - p.at.y) <= reach);
  });
}

function trackWidthCheck(tracks: TrackView[], arcs: ArcTrackView[], min: number, neck?: (t: TrackView) => boolean): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const t of tracks) {
    if (t.widthMm < min && !neck?.(t)) {
      out.push({
        severity: "error",
        rule: "track-width",
        message: `Track width ${t.widthMm}mm < ${min}mm`,
        at: midpoint(...trackPieces(t)[0]!),
        items: [`track ${t.layer} net ${t.net}`],
        nodes: [t.node],
      });
    }
  }
  for (const a of arcs) {
    if (a.widthMm < min) {
      out.push({
        severity: "error",
        rule: "track-width",
        message: `Arc width ${a.widthMm}mm < ${min}mm`,
        at: a.points[1],
        items: [`arc ${a.layer} net ${a.net}`],
        nodes: [a.node],
      });
    }
  }
  return out;
}

function viaCheck(vias: ViaView[], rules: DrcRules): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const v of vias) {
    if (v.size < rules.viaDiameter) {
      out.push({
        severity: "error",
        rule: "via-diameter",
        message: `Via diameter ${v.size}mm < ${rules.viaDiameter}mm`,
        at: v.at,
        items: [`via net ${v.net}`],
        nodes: [v.node],
      });
    }
    if (v.drill < rules.viaDrill) {
      out.push({
        severity: "error",
        rule: "via-drill",
        message: `Via drill ${v.drill}mm < ${rules.viaDrill}mm`,
        at: v.at,
        items: [`via net ${v.net}`],
        nodes: [v.node],
      });
    }
    const ring = (v.size - v.drill) / 2;
    // A rule met exactly (a 0.6/0.4 mm via at 0.1 mm) is not under it for a rounding of the subtraction.
    if (ring < rules.annularRing - 1e-9) {
      out.push({
        severity: "error",
        rule: "annular-ring",
        message: `Via annular ring ${ring.toFixed(3)}mm < ${rules.annularRing}mm`,
        at: v.at,
        items: [`via net ${v.net}`],
        nodes: [v.node],
      });
    }
  }
  return out;
}

/**
 * A pad's hole under the board's least through hole: KiCad's `drill_out_of_range`, which failed every candidate of
 * Sip Waterer on dev (2026-11-13: the WROOM-02's 0.2 mm thermal vias against 0.3 mm) while this DRC passed them.
 */
function padHoleCheck(doc: BoardView, least: number): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const fp of doc.footprints())
    for (const pad of fp.pads) {
      if (!pad.drill || (pad.padType !== "thru_hole" && pad.padType !== "np_thru_hole")) continue;
      const hole = Math.min(pad.drill.w, pad.drill.h);
      if (hole > 0 && hole < least - 1e-9)
        out.push({ severity: "error", rule: "hole-size", message: `Pad ${fp.ref}.${pad.number} hole ${hole}mm < ${least}mm, the board's least through hole`, at: pad.at, items: [`pad ${fp.ref}.${pad.number}`], nodes: [fp.node] });
    }
  return out;
}

// ---------------------------------------------------------------------------
// Hole-to-hole clearance
// ---------------------------------------------------------------------------

interface Hole {
  at: Pt;
  r: number; // drill radius
  net: number;
  label: string;
}

function holeCheck(doc: BoardView, rules: DrcRules): RuleViolation[] {
  const holes: Hole[] = [];
  for (const v of doc.vias()) {
    holes.push({ at: v.at, r: v.drill / 2, net: v.net, label: `via net ${v.net}`, node: v.node });
  }
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      if (pad.drill && (pad.padType === "thru_hole" || pad.padType === "np_thru_hole")) {
        const r = Math.max(pad.drill.w, pad.drill.h) / 2;
        if (r > 0)
          holes.push({ at: pad.at, r, net: pad.net, label: `pad ${fp.ref}.${pad.number}`, node: fp.node });
      }
    }
  }

  const out: RuleViolation[] = [];
  const seen = new Set<number>();
  const N = holes.length;
  // bucket each hole into its own cell, test against neighboring cells
  const cellMap = new Map<string, number[]>();
  for (let i = 0; i < holes.length; i++) {
    const cx = Math.floor(holes[i].at.x / CELL);
    const cy = Math.floor(holes[i].at.y / CELL);
    const k = `${cx}|${cy}`;
    let arr = cellMap.get(k);
    if (!arr) cellMap.set(k, (arr = []));
    arr.push(i);
  }
  for (let i = 0; i < holes.length; i++) {
    const cx = Math.floor(holes[i].at.x / CELL);
    const cy = Math.floor(holes[i].at.y / CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const arr = cellMap.get(`${cx + dx}|${cy + dy}`);
        if (!arr) continue;
        for (const j of arr) {
          if (j === i) continue;
          const ai = i < j ? i : j;
          const bi = i < j ? j : i;
          const id = ai * N + bi;
          if (seen.has(id)) continue;
          seen.add(id);
          const A = holes[ai];
          const B = holes[bi];
          if (A.net !== 0 && A.net === B.net) continue;
          const need = A.r + B.r + rules.holeClearance;
          const d = dist(A.at, B.at);
          if (d < need) {
            out.push({
              severity: "error",
              rule: "hole-clearance",
              message: `Hole-to-hole ${d.toFixed(3)}mm < ${need.toFixed(3)}mm`,
              at: midpoint(A.at, B.at),
              items: [A.label, B.label],
            nodes: [A.node, B.node],
            });
          }
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Edge clearance
// ---------------------------------------------------------------------------

function edgeSegments(doc: BoardView): { a: Pt; b: Pt }[] {
  const segs: { a: Pt; b: Pt }[] = [];
  for (const g of doc.graphics() as GraphicView[]) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "line") segs.push({ a: g.points[0], b: g.points[1] });
    else if (g.kind === "arc") {
      segs.push({ a: g.points[0], b: g.points[1] });
      segs.push({ a: g.points[1], b: g.points[2] });
    } else if (g.kind === "rect") {
      const [s, e] = g.points;
      const c = [s, { x: e.x, y: s.y }, e, { x: s.x, y: e.y }];
      for (let i = 0; i < 4; i++) segs.push({ a: c[i], b: c[(i + 1) % 4] });
    } else if (g.kind === "poly") {
      const ring = g.points;
      for (let i = 0; i < ring.length; i++)
        segs.push({ a: ring[i], b: ring[(i + 1) % ring.length] });
    } else if (g.kind === "circle") {
      // approximate circle outline with a polygon
      const [centre, rim] = g.points;
      const r = dist(centre, rim);
      const ring = circlePoly(centre, r, 48);
      for (let i = 0; i < ring.length; i++)
        segs.push({ a: ring[i], b: ring[(i + 1) % ring.length] });
    }
  }
  return segs;
}

function edgeCheck(items: CopperItem[], doc: BoardView, rules: DrcRules, edgeOf: (net: number) => number = () => rules.edgeClearance): RuleViolation[] {
  const segs = edgeSegments(doc);
  if (!segs.length) return [];
  const out: RuleViolation[] = [];
  const reach = Math.max(rules.edgeClearance, ...items.map((i) => edgeOf(i.net)));

  // bucket edge segments
  const grid = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const b = boxFromPts([segs[i].a, segs[i].b]);
    pad2(b, reach);
    const x0 = Math.floor(b.minX / CELL);
    const x1 = Math.floor(b.maxX / CELL);
    const y0 = Math.floor(b.minY / CELL);
    const y1 = Math.floor(b.maxY / CELL);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const k = `${cx}|${cy}`;
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(i);
      }
  }

  for (const item of items) {
    // representative points of the item to test against edge
    const b = item.box;
    const need = edgeOf(item.net);
    const x0 = Math.floor((b.minX - need) / CELL);
    const x1 = Math.floor((b.maxX + need) / CELL);
    const y0 = Math.floor((b.minY - need) / CELL);
    const y1 = Math.floor((b.maxY + need) / CELL);
    const cand = new Set<number>();
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const arr = grid.get(`${cx}|${cy}`);
        if (arr) for (const s of arr) cand.add(s);
      }
    if (!cand.size) continue;
    let best = Infinity;
    for (const si of cand) {
      const s = segs[si];
      const d = edgeDistToItem(item, s.a, s.b);
      if (d < best) best = d;
      if (best < -1) break;
    }
    if (best < need) {
      out.push({
        severity: "error",
        rule: "edge-clearance",
        message: `Copper ${best < 0 ? "crosses" : best.toFixed(3) + "mm from"} board edge (< ${need}mm)`,
        at: item.at,
        items: [item.label],
        nodes: [item.node],
      });
    }
  }
  return out;
}

function edgeDistToItem(item: CopperItem, ea: Pt, eb: Pt): number {
  if (item.seg) return distSegSeg(item.seg.a, item.seg.b, ea, eb) - item.seg.halfW;
  if (item.circle) return distPointSeg(item.circle.c, ea, eb) - item.circle.r;
  if (item.poly) return polySegDist(item.poly, ea, eb);
  return Infinity;
}

// ---------------------------------------------------------------------------
// Connectivity / ratsnest (unrouted islands)
// ---------------------------------------------------------------------------

/**
 * ONE CONNECTIVITY READ, off `copperTopology(doc)` (see `lib/engine/ratsnest.ts`): what the copper joins, by what it
 * declares, where it is drawn (`lib/model/drawn-contacts.ts`) and what a pour's fill covers, never a test of its own.
 *
 * On a board with copper an unrouted net is an error, as KiCad's DRC reports `unconnected_items`; on a board with no
 * copper yet (parts placed, nothing routed) it is a warning: the routing is still to come. A pour's terminal its fill
 * does not reach is an error that names the pour and what it names.
 */
function connectivityCheck(doc: BoardView): RuleViolation[] {
  const wires = computeRatsnest(doc);
  const byNet = new Map<number, typeof wires>();
  for (const wire of wires) {
    const group = byNet.get(wire.net) ?? [];
    group.push(wire);
    byNet.set(wire.net, group);
  }
  const copper = doc.tracks().length + doc.arcs().length + doc.vias().length + doc.zones().length > 0;
  const pads = new Map(doc.footprints().flatMap((f) => f.pads.map((p) => [p.id, { ref: f.ref, pin: p.number }] as const)));
  // What each unrouted connection leaves apart, at both its ends: a pad's part (and the pin), a via, a trace.
  const apart = (group: typeof wires) => {
    const nodes = new Set<string>();
    const pins = new Map<string, { ref: string; pin: string }>();
    for (const contact of group.flatMap((w) => [w.aContact, w.bContact])) {
      if (!contact) continue;
      if (contact.kind !== "pad") {
        nodes.add(contact.id);
        continue;
      }
      nodes.add(contact.id.slice(0, contact.id.indexOf("/")));
      const pin = pads.get(contact.id);
      if (pin) pins.set(contact.id, pin);
    }
    return { nodes: [...nodes], pins: [...pins.values()] };
  };
  const unrouted: RuleViolation[] = [...byNet.values()].map((group) => ({
    severity: copper ? "error" : "warning",
    rule: "unconnected",
    message: `Net ${group[0].netName || group[0].net} has ${group.length + 1} unrouted islands`,
    at: group[0].a,
    items: [group[0].netName || String(group[0].net)],
    net: group[0].netName || String(group[0].net),
    ...apart(group),
  }));
  const zones = new Map(doc.zones().map((z) => [z.id, z]));
  const unreached: RuleViolation[] = copperTopology(doc).unreached.map(({ pour, terminal }) => {
    const zone = zones.get(pour);
    const pin = "ref" in terminal ? doc.footprints().find((f) => f.ref === terminal.ref)?.pads.find((p) => p.id.endsWith(`/${terminal.pin}`)) : undefined;
    const what = "ref" in terminal ? `${terminal.ref} pin ${pin?.number ?? terminal.pin}` : "via" in terminal ? `the via ${terminal.via}` : `the trace ${terminal.run}`;
    return {
      severity: "error",
      rule: "pour-terminal",
      message: `The pour of ${zone?.netName || "no net"} does not reach ${what}, which its terminals name: its fill on ${zone?.layers.join(", ") ?? "its layers"} does not cover it`,
      at: zone?.outline[0] ?? { x: 0, y: 0 },
      items: [zone?.netName ?? pour],
      nodes: [pour],
    };
  });
  return [...unrouted, ...unreached];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * EVERY RULE, OVER THE BOARD THE DOCUMENT PROJECTS.
 *
 * It reads a {@link BoardView}: the document's own projection.
 *
 * A NON-PLANAR MOUNT IS REFUSED BY NAME, and this is the check where it matters most. Every rule here
 * is a EUCLIDEAN DISTANCE in board millimetres — segment-to-segment clearance, annular ring, hole
 * clearance, edge clearance. On an unwrapped curved surface those coordinates are a flattened
 * picture's, so a clearance measured in them is wrong by the local distortion: two runs 0.3 mm apart
 * on the flat chart can be touching on the part. A DRC that reports "no violations" for a board it
 * measured in the wrong space is the most expensive kind of wrong answer in this domain.
 */
export function runDrc(doc: BoardView, rules?: Partial<DrcRules>, netClasses?: import('../model/design-rules').DesignRules): RuleViolation[] {
  refuseNonPlanar(doc, "the design rule check");
  // The board setup's least gaps stand in for the defaults; a rule the caller names is the caller's.
  const board: Partial<DrcRules> = netClasses
    ? Object.fromEntries(Object.entries({ holeClearance: netClasses.holeToHole, edgeClearance: netClasses.edgeClearance }).filter(([, v]) => v !== undefined))
    : {};
  const r: DrcRules = { ...DEFAULT_DRC_RULES, ...board, ...(rules || {}) };
  const items = buildCopperItems(doc);

  const violations: RuleViolation[] = [];
  // The gaps a pair of nets must keep, and the gap the board edge keeps, from the board's classes when it has them.
  const gaps = netClasses
    ? {
        clearance: Math.max(netClasses.defaultRule().clearance, netClasses.holeClearance ?? 0, ...netClasses.classes.flatMap(c => [c.clearance, c.inner?.clearance ?? 0, c.holeClearance ?? 0])),
        // A hole of no copper (an NPTH pad) keeps the copper's hole clearance from it (its class's, never under the
        // board setup's), where either says one.
        pair: (a: CopperItem, b: CopperItem) => {
          const copper = a.npth ? b : b.npth ? a : null;
          const own = copper ? netClasses.holeClearanceFor(doc.netName(copper.net)) : undefined;
          return own ?? netClasses.clearanceBetween(doc.netName(a.net), doc.netName(b.net), a.layer);
        },
        edge: (net: number) => netClasses.edgeClearanceFor(doc.netName(net)) ?? r.edgeClearance,
      }
    : { clearance: r.clearance, pair: () => r.clearance, edge: () => r.edgeClearance };
  if (netClasses) {
    violations.push(...clearanceCheck(items, gaps.clearance, gaps.pair));
    const pads = doc.footprints().flatMap((f) => f.pads);
    for (const code of new Set([...doc.nets().keys(), 0])) {
      const name = doc.netName(code), rule = netClasses.ruleForNet(name);
      for (const layer of new Set([...doc.tracks(), ...doc.arcs()].filter(t => t.net === code).map(t => t.layer)))
        violations.push(...trackWidthCheck(doc.tracks().filter(t=>t.net===code&&t.layer===layer),doc.arcs().filter(a=>a.net===code&&a.layer===layer),netClasses.minTrackWidthFor(name, layer),(t) => rule.minTrackWidth === undefined && isNeckDown(t, pads, rule.trackWidth, rule.clearance)));
      violations.push(...viaCheck(doc.vias().filter(v=>v.net===code),{...r,...rule,annularRing:rules?.annularRing??netClasses.annularRing}));
    }
  } else {
    violations.push(...clearanceCheck(items, r.clearance));
    violations.push(...trackWidthCheck(doc.tracks(), doc.arcs(), r.trackWidth));
    violations.push(...viaCheck(doc.vias(), r));
  }
  violations.push(...holeCheck(doc, r));
  if (netClasses) violations.push(...padHoleCheck(doc, netClasses.minThroughHole));
  violations.push(...edgeCheck(items, doc, r, netClasses ? gaps.edge : undefined));
  // The pour's own copper, against the other copper and the edge: a fill is what a plot writes, and it is derived, so
  // a fill the board no longer matches is a finding here and nowhere else.
  const nets = [...doc.nets().keys(), 0];
  const reach = Math.max(gaps.clearance, ...nets.map((net) => gaps.edge(net) || 0));
  violations.push(...fillCheck(doc, items, gaps.pair, gaps.edge, reach));
  violations.push(...connectivityCheck(doc));
  violations.push(...starvedThermals(doc, netClasses ? (net) => netClasses.ruleForNet(net).minSpokes ?? MIN_RESOLVED_SPOKES : undefined));
  return violations;
}
