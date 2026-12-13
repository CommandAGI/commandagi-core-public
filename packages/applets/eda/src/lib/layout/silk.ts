/**
 * THE REFERENCE AND THE VALUE TEXTS OFF COPPER AND OFF EACH OTHER (docs/eda-layout.md § silkscreen). After placement,
 * each part's reference text — and its value text when it is on a silkscreen layer, the only ones KiCad's silkscreen
 * checks read — whose box is over a pad, over another part's silkscreen or field text, or off the board moves to the
 * nearest free place around its part's courtyard: above, below, left, right, then a ring farther out. When the rings
 * sample none (eight places a ring), the whole 6 mm band is searched on a 0.25 mm grid, and a reference in both
 * orientations too (the text as it reads, then turned a quarter), so a text stays put only when its part has no free
 * place at all. The new place, and a reference's turn, are that text in its footprint's frame; the board's code says
 * them as `<component refAt>`, `<component refRot>` and `<component valueAt>`.
 *
 * The text's box is an estimate of KiCad's stroke font (a character 0.85 of the height wide, plus the stroke), turned
 * with the text. KiCad's DRC (`silk_over_copper`, `silk_overlap`, `silk_edge_clearance`) referees the result.
 *
 * PURE: a graph in, a graph out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { readParts } from "../../model/circuit";
import { rotate, type Box, type Pt } from "../core/geometry";
import { DocumentBoard } from "../model/board-view";
import { withFootprintFieldAt, withFootprintFieldRotation, type BoardArtwork } from "../../model/board-graphics";
import { courtyardAt, layoutParts, outlineOf, overlapArea } from "./geometry";

/** The gap a reference keeps from a pad's copper, another silkscreen item and the board edge (mm). */
const SILK_GAP = 0.15;
/**
 * The gap between two references (mm): wider than a drawing's, so two texts side by side read as two ("C3 R11", not
 * "C3R11" at 0.15 mm, Pengu's board of 2026-11-08). Half a character of the 1 mm text.
 */
const TEXT_GAP = 0.5;

/** A footprint text the pass may move: its reference, or its value when it is on a silkscreen layer. */
export type FieldText = "reference" | "value";

export interface ReferenceMove {
  ref: string;
  field: FieldText;
  /** The text's centre on the board before and after. */
  from: Pt;
  to: Pt;
  /** Its turn on the board after the move, when the pass turned it (degrees); the text's own turn when absent. */
  rot?: number;
}

export interface ReferencePlacement {
  graph: OpGraph;
  moved: ReferenceMove[];
  /** The parts one of whose texts found no free place; that text stays where it was. */
  stuck: string[];
}

/** A text's box on the board, centred on `at`, turned by `rot` (to the nearest quarter turn). */
function textBox(text: string, size: number, thickness: number, at: Pt, rot: number): Box {
  const w = text.length * size * 0.85 + thickness, h = size + thickness;
  const quarter = Math.round((((rot % 180) + 180) % 180) / 90) % 2 === 1;
  const [hw, hh] = quarter ? [h / 2, w / 2] : [w / 2, h / 2];
  return { minX: at.x - hw, minY: at.y - hh, maxX: at.x + hw, maxY: at.y + hh };
}

const grow = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
const boxDistance = (p: Pt, b: Box) => Math.hypot(Math.max(0, b.minX - p.x, p.x - b.maxX), Math.max(0, b.minY - p.y, p.y - b.maxY));

/** How far a reference may leave its part (mm), and the step the band's search takes. */
const REACH = 6;
const BAND_STEP = 0.25;

/**
 * Every place a text of half size `hw`, `hh` may sit within `REACH` of the courtyard, on a `BAND_STEP` grid, nearest
 * the courtyard's edge first (then left to right, top to bottom, so two runs say the same place).
 */
function bandPlace(cy: Box, hw: number, hh: number): Pt[] {
  const out: Pt[] = [];
  const x0 = cy.minX - REACH - hw, y0 = cy.minY - REACH - hh;
  const nx = Math.floor((2 * (REACH + hw)) / BAND_STEP), ny = Math.floor((2 * (REACH + hh)) / BAND_STEP);
  for (let i = 0; i <= nx; i++)
    for (let j = 0; j <= ny; j++) {
      const p = { x: Math.round((x0 + i * BAND_STEP) * 1e4) / 1e4, y: Math.round((y0 + j * BAND_STEP) * 1e4) / 1e4 };
      if (boxDistance(p, cy) <= REACH) out.push(p);
    }
  return out.sort((a, b) => boxDistance(a, cy) - boxDistance(b, cy) || a.y - b.y || a.x - b.x);
}

/** Whether a stroke from `a` to `b` of width `w` comes within `gap` of box `box`. */
function strokeHits(a: Pt, b: Pt, w: number, box: Box, gap: number): boolean {
  const g = grow(box, gap + w / 2);
  const inside = (p: Pt) => p.x >= g.minX && p.x <= g.maxX && p.y >= g.minY && p.y <= g.maxY;
  if (inside(a) || inside(b)) return true;
  const corners: Pt[] = [{ x: g.minX, y: g.minY }, { x: g.maxX, y: g.minY }, { x: g.maxX, y: g.maxY }, { x: g.minX, y: g.maxY }];
  const cross = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  for (let i = 0; i < 4; i++) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
  }
  return false;
}

/** What a reference text may not be over: a pad's mask opening, a footprint's silkscreen, another reference, an edge, a part's body (its courtyard). */
export type SilkFault = "pad" | "silkscreen" | "reference" | "edge" | "body";

/**
 * The board read once against silkscreen rules: the pads, the footprints' silkscreen drawings, and each reference
 * text's box. The pass that moves a text and the check that reports one read these same rules, so the check names
 * exactly what the pass would move.
 */
function silkScene(graph: OpGraph) {
  const board = new DocumentBoard(graph);
  const outline = outlineOf(graph);
  // A field text is read where KiCad's silkscreen checks read one: on a silkscreen layer. Our libraries keep a value on
  // `F.Fab` (hidden), and a small part's reference may be there too (the assembly drawing), which those checks do not
  // read, so neither is moved.
  const fieldTexts = board
    .texts()
    .filter((t) => !t.hidden && (t.kind === "reference" || t.kind === "value") && /\.SilkS$/.test(t.layer))
    .map((t) => ({ key: `${t.node}\u0000${t.kind}`, node: t.node, kind: t.kind as FieldText, t }));
  const pads = board.footprints().flatMap((f) => f.pads.map((p) => ({ part: f.id, p })));
  const silk = board.footprintGraphics().filter((g) => /\.SilkS$/.test(g.layer));
  const sideOf = (layer: string) => layer.split(".")[0]!;
  // The texts' boxes as they are now; each moved one replaces its own.
  const boxes = new Map<string, { box: Box; side: string }>();
  for (const { key, t } of fieldTexts) boxes.set(key, { box: textBox(t.text, t.size, t.thickness, t.at, t.rot), side: sideOf(t.layer) });

  const padHits = (box: Box, side: string) =>
    pads.some(({ p }) => {
      if (!p.layers.some((l) => l === `${side}.Cu` || l === "*.Cu" || l === "F&B.Cu")) return false;
      const r = rotate({ x: p.size.w / 2, y: p.size.h / 2 }, p.rot), s = rotate({ x: p.size.w / 2, y: -p.size.h / 2 }, p.rot);
      const hx = Math.max(Math.abs(r.x), Math.abs(s.x)), hy = Math.max(Math.abs(r.y), Math.abs(s.y));
      const m = (p.maskMargin ?? 0) + SILK_GAP;
      return overlapArea(box, { minX: p.at.x - hx - m, minY: p.at.y - hy - m, maxX: p.at.x + hx + m, maxY: p.at.y + hy + m }) > 0;
    });
  // Its own drawings too: KiCad checks a reference against its own footprint's silkscreen.
  const silkHits = (box: Box, side: string) =>
    silk.some((g) => {
      if (sideOf(g.layer) !== side) return false;
      const w = g.widthMm ?? 0.12;
      if (g.kind === "circle") {
        const [c, rim] = g.points;
        const r = Math.hypot(rim.x - c.x, rim.y - c.y);
        const near = boxDistance(c, box);
        const far = Math.max(...[box.minX, box.maxX].flatMap((x) => [box.minY, box.maxY].map((y) => Math.hypot(x - c.x, y - c.y))));
        return near <= r + w / 2 + SILK_GAP && (g.filled || far >= r - w / 2 - SILK_GAP);
      }
      const pts = g.kind === "rect" ? [g.points[0], { x: g.points[1].x, y: g.points[0].y }, g.points[1], { x: g.points[0].x, y: g.points[1].y }, g.points[0]] : g.kind === "poly" ? [...g.points, g.points[0]!] : [...g.points];
      for (let i = 0; i + 1 < pts.length; i++) if (strokeHits(pts[i]!, pts[i + 1]!, w, box, SILK_GAP)) return true;
      return false;
    });
  const refHits = (box: Box, side: string, self: string) => [...boxes].some(([key, b]) => key !== self && b.side === side && overlapArea(grow(box, TEXT_GAP / 2), grow(b.box, TEXT_GAP / 2)) > 0);
  // A part's body (its courtyard, on its side): a label there is under the part once it is placed, and cannot be read
  // (Waterer, 2026-11-08: "J4" under J4's connector, "U2" inside SW2's outline). The courtyard less 0.05 mm, so a
  // label may sit against it.
  const bodies = layoutParts(graph).filter((lp) => lp.placed).map((lp) => ({ side: lp.side === "bottom" ? "B" : "F", box: courtyardAt(lp, lp.x, lp.y, lp.rot) }));
  const bodyHits = (box: Box, side: string) => bodies.some((b) => b.side === side && overlapArea(box, grow(b.box, -0.05)) > 0);
  const offBoard = (box: Box) => !!outline && (box.minX < outline.minX + SILK_GAP || box.minY < outline.minY + SILK_GAP || box.maxX > outline.maxX - SILK_GAP || box.maxY > outline.maxY - SILK_GAP);
  const free = (box: Box, side: string, self: string) => !offBoard(box) && !padHits(box, side) && !silkHits(box, side) && !refHits(box, side, self) && !bodyHits(box, side);
  /** Every rule a text's box breaks, on its side. */
  const faults = (box: Box, side: string, self: string): SilkFault[] => [
    ...(padHits(box, side) ? ["pad" as const] : []),
    ...(silkHits(box, side) ? ["silkscreen" as const] : []),
    ...(refHits(box, side, self) ? ["reference" as const] : []),
    ...(offBoard(box) ? ["edge" as const] : []),
    ...(bodyHits(box, side) ? ["body" as const] : []),
  ];
  return { fieldTexts, boxes, free, faults };
}

/**
 * Move each field text that is over copper, over other silkscreen or off the board to a free place by its part: its
 * reference, and its value when that is on a silkscreen layer.
 */
export function placeReferences(graph: OpGraph, opts: { parts?: string[]; again?: boolean } = {}): ReferencePlacement {
  const only = opts.parts ? new Set(opts.parts) : null;
  const layout = new Map(layoutParts(graph).map((p) => [p.id, p]));
  const parts = readParts(graph).filter((p) => p.params.placement && layout.has(p.node.id));
  const { fieldTexts, boxes, free } = silkScene(graph);

  let next = graph;
  const moved: ReferenceMove[] = [];
  const stuck: string[] = [];
  for (const part of parts) {
    if (only && !only.has(part.params.ref)) continue;
    const lp = layout.get(part.node.id)!;
    const place = part.params.placement!;
    for (const { key, kind, t } of fieldTexts.filter((x) => x.node === part.node.id)) {
      const side = boxes.get(key)!.side;
      const now = boxes.get(key)!.box;
      if (free(now, side, key)) continue;
      const cy = courtyardAt(lp, place.x, place.y, place.rot);
      const hw = (now.maxX - now.minX) / 2, hh = (now.maxY - now.minY) / 2;
      const cx = (cy.minX + cy.maxX) / 2, cyy = (cy.minY + cy.maxY) / 2;
      // The text as it reads, then the same text turned a quarter: a long reference fits an upright slot rarely and a
      // turned one where two parts stand closer than its length. Only the reference turns — the board's code states a
      // reference's turn (`refRot`), and a value text keeps its library's.
      const tries: { hw: number; hh: number; rot?: number }[] = [{ hw, hh }, ...(kind === "reference" ? [{ hw: hh, hh: hw, rot: t.rot + 90 }] : [])];
      let to: Pt | undefined, turn: number | undefined, half = { hw, hh };
      for (const tryIt of tries) {
        // Around the courtyard, nearest first: above, below, left, right, each a ring farther out (0.25 mm a ring, out to 6 mm).
        const candidates: Pt[] = [];
        for (let ring = 0; ring < REACH / BAND_STEP; ring++) {
          const d = SILK_GAP + ring * BAND_STEP;
          candidates.push({ x: cx, y: cy.minY - d - tryIt.hh }, { x: cx, y: cy.maxY + d + tryIt.hh }, { x: cy.minX - d - tryIt.hw, y: cyy }, { x: cy.maxX + d + tryIt.hw, y: cyy });
          for (const sgn of [-1, 1]) candidates.push({ x: cx + sgn * (cy.maxX - cy.minX) / 2, y: cy.minY - d - tryIt.hh }, { x: cx + sgn * (cy.maxX - cy.minX) / 2, y: cy.maxY + d + tryIt.hh });
        }
        const fits = (c: Pt) => free({ minX: c.x - tryIt.hw, minY: c.y - tryIt.hh, maxX: c.x + tryIt.hw, maxY: c.y + tryIt.hh }, side, key);
        to = candidates.find(fits);
        if (!to) {
          // The rings sample eight places each; a slot between two of them can still be free. Search the whole 6 mm band
          // on 0.25 mm steps, nearest the courtyard first, so a text finds a place wherever one exists.
          to = bandPlace(cy, tryIt.hw, tryIt.hh).find(fits);
        }
        if (to) {
          turn = tryIt.rot;
          half = { hw: tryIt.hw, hh: tryIt.hh };
          break;
        }
      }
      if (!to) {
        if (!stuck.includes(part.params.ref)) stuck.push(part.params.ref);
        continue;
      }
      const r6 = (v: number) => Math.round(v * 1e4) / 1e4;
      const local = rotate({ x: to.x - place.x, y: to.y - place.y }, -place.rot);
      const node = next.nodes[part.node.id]!;
      let inputs = withFootprintFieldAt(node.inputs as { boardArtwork?: BoardArtwork }, kind, { x: r6(local.x), y: r6(local.y) }) as Record<string, unknown>;
      // A turned text is the component's (`refRot`), in the footprint's frame as its place is; the rest of the artwork
      // stays its library's, so the turn is written there and the board's code states it, as it states `refAt`.
      if (turn !== undefined) inputs = withFootprintFieldRotation(inputs as { boardArtwork?: BoardArtwork }, kind, (((turn - place.rot) % 360) + 360) % 360) as Record<string, unknown>;
      next = { ...next, nodes: { ...next.nodes, [part.node.id]: { ...node, inputs } } };
      boxes.set(key, { box: { minX: to.x - half.hw, minY: to.y - half.hh, maxX: to.x + half.hw, maxY: to.y + half.hh }, side });
      moved.push({ ref: part.params.ref, field: kind, from: t.at, to: { x: r6(to.x), y: r6(to.y) }, ...(turn !== undefined ? { rot: turn } : {}) });
    }
  }
  // A text kept where it was can be at fault once its neighbours moved (two texts that touch read as one): the texts
  // still at fault get one more pass, and what is left is what the check finds, so the pass and the check agree.
  const left = [...new Set(textFaults(next).map((f) => f.ref))];
  if (left.length && !opts.again) {
    const second = placeReferences(next, { parts: left, again: true });
    return { graph: second.graph, moved: [...moved, ...second.moved], stuck: second.stuck };
  }
  return { graph: next, moved, stuck: left.length ? left : stuck.filter((r) => left.includes(r)) };
}

type SilkShape =
  | { kind: "stroke"; a: Pt; b: Pt; w: number }
  | { kind: "ring"; c: Pt; r: number; w: number }
  | { kind: "area"; pts: Pt[] };

type SilkGraphic = { kind: "line" | "arc" | "circle" | "rect" | "poly"; points: readonly Pt[]; widthMm?: number; filled?: boolean };

function shapesOf(g: SilkGraphic): SilkShape[] {
  const w = g.widthMm ?? 0.12;
  const closed = (pts: readonly Pt[]): SilkShape[] => pts.map((p, i) => ({ kind: "stroke" as const, a: p, b: pts[(i + 1) % pts.length]!, w }));
  const corners = (a: Pt, b: Pt): Pt[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  if (g.kind === "line") return [{ kind: "stroke", a: g.points[0]!, b: g.points[1]!, w }];
  if (g.kind === "arc") return [g.points[0]!, g.points[1]!, g.points[2]!].slice(1).map((p, i) => ({ kind: "stroke" as const, a: g.points[i]!, b: p, w }));
  if (g.kind === "circle") {
    const [c, rim] = g.points;
    const r = Math.hypot(rim!.x - c!.x, rim!.y - c!.y);
    return [{ kind: "ring", c: c!, r, w }, ...(g.filled ? [{ kind: "area" as const, pts: ringAround(c!, r) }] : [])];
  }
  if (g.kind === "rect") {
    const ps = corners(g.points[0]!, g.points[1]!);
    return [...closed(ps), ...(g.filled ? [{ kind: "area" as const, pts: ps }] : [])];
  }
  const ps = g.points as Pt[];
  return [...closed(ps), ...(g.filled ? [{ kind: "area" as const, pts: ps }] : [])];
}

/** A circle as a polygon its area test reads (24 points: finer than any silkscreen drawing our libraries hold). */
const ringAround = (c: Pt, r: number): Pt[] => Array.from({ length: 24 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 12), y: c.y + r * Math.sin((i * Math.PI) / 12) }));

const pointSegDistance = (p: Pt, a: Pt, b: Pt): number => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

/** The least distance between two strokes' centrelines (0 when they cross). */
function segDistance(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const side = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(pointSegDistance(a, c, d), pointSegDistance(b, c, d), pointSegDistance(c, a, b), pointSegDistance(d, a, b));
}

const inside = (p: Pt, pts: Pt[]): boolean => {
  let on = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!, b = pts[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) on = !on;
  }
  return on;
};

/** Whether `p` is on what shape `s` covers (its stroke, its ring, or its area). */
function covers(s: SilkShape, p: Pt): boolean {
  if (s.kind === "stroke") return pointSegDistance(p, s.a, s.b) <= s.w / 2;
  if (s.kind === "ring") return Math.abs(Math.hypot(p.x - s.c.x, p.y - s.c.y) - s.r) <= s.w / 2;
  return inside(p, s.pts);
}

/** The points a shape is read by when it is tested against another's area: its ends, its middle, its centre and its rim. */
function samples(s: SilkShape): Pt[] {
  if (s.kind === "stroke") return [s.a, s.b, { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }];
  if (s.kind === "ring") return [s.c, { x: s.c.x + s.r, y: s.c.y }];
  return s.pts;
}

/** Whether two shapes meet, to within `gap` (a stroke's and a ring's widths included). */
function meet(s: SilkShape, t: SilkShape, gap: number): boolean {
  const touch = (d: number, w: number) => d <= w / 2 + gap;
  if (s.kind === "stroke" && t.kind === "stroke") return touch(segDistance(s.a, s.b, t.a, t.b), s.w + t.w);
  if (s.kind === "ring" && t.kind === "ring") {
    const d = Math.hypot(s.c.x - t.c.x, s.c.y - t.c.y);
    const apart = d >= s.r + t.r ? d - s.r - t.r : d <= Math.abs(s.r - t.r) ? Math.abs(s.r - t.r) - d : 0;
    return touch(apart, s.w + t.w);
  }
  if (s.kind === "stroke" && t.kind === "ring") {
    const d = pointSegDistance(t.c, s.a, s.b);
    const far = Math.max(Math.hypot(s.a.x - t.c.x, s.a.y - t.c.y), Math.hypot(s.b.x - t.c.x, s.b.y - t.c.y));
    return d <= t.r + s.w / 2 + t.w / 2 + gap && far >= t.r - s.w / 2 - t.w / 2 - gap;
  }
  if (s.kind === "ring" && t.kind === "stroke") return meet(t, s, gap);
  // An area meets a stroke or a ring when it holds a sample of it.
  if (s.kind === "area") return t.kind === "area" ? t.pts.some((p) => inside(p, s.pts)) || s.pts.some((p) => inside(p, t.pts)) : samples(t).some((p) => inside(p, s.pts));
  return meet(t, s, gap);
}

/** Each pair of parts whose silkscreen drawings are over each other on one side of the board: what KiCad's `silk_overlap` names. */
export function drawingFaults(graph: OpGraph): { ref: string; over: string; at: Pt }[] {
  const refOf = new Map(readParts(graph).map((p) => [p.node.id, p.params.ref]));
  const board = new DocumentBoard(graph);
  const drawn = board
    .footprintGraphics()
    .filter((g) => /\.SilkS$/.test(g.layer))
    .map((g) => ({ node: g.node, side: g.layer.split(".")[0]!, shapes: shapesOf(g as unknown as SilkGraphic) }));
  const out: { ref: string; over: string; at: Pt }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i]!, b = drawn[j]!;
      if (a.node === b.node || a.side !== b.side) continue;
      const hit = a.shapes.find((s) => b.shapes.some((t) => meet(s, t, 0)));
      if (!hit) continue;
      const key = [a.node, b.node].sort().join("\u0000");
      if (seen.has(key)) continue;
      seen.add(key);
      const first = samples(hit)[0]!;
      out.push({ ref: refOf.get(a.node) ?? a.node, over: refOf.get(b.node) ?? b.node, at: first });
    }
  return out;
}

/**
 * Each field text over a pad, over silkscreen, over another field text, or off the board: what `placeReferences` moves.
 * `field` says which text of the part it is (its reference, or its value on a silkscreen layer).
 */
export function textFaults(graph: OpGraph): { ref: string; field: FieldText; over: SilkFault; at: Pt }[] {
  const refOf = new Map(readParts(graph).map((p) => [p.node.id, p.params.ref]));
  const { fieldTexts, boxes, faults } = silkScene(graph);
  const out: { ref: string; field: FieldText; over: SilkFault; at: Pt }[] = [];
  for (const { key, node, kind, t } of fieldTexts) {
    const { box, side } = boxes.get(key)!;
    for (const over of faults(box, side, key)) out.push({ ref: refOf.get(node) ?? t.text, field: kind, over, at: t.at });
  }
  return out;
}
