/**
 * THE LAYOUT'S GEOMETRY — each part as the placer and the router read it: its pads in footprint coordinates with
 * their nets, its courtyard, where it sits; and the board's outline. Read once from the circuit; a placement moves a
 * part without a new projection of the document.
 *
 * Coordinates are the board's: millimetres, Y down. A rotation is KiCad's (degrees, counterclockwise on the screen),
 * the board view's `rotate`.
 *
 * PURE.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { boardParams, documentNetlist, readParts } from "../../model/circuit";
import { rotate, type Box, type Pt } from "../core/geometry";
import type { EdgeName } from "./constraints";

export interface LayoutPad {
  number: string;
  /** Footprint coordinates, and the pad's rotation in the footprint. */
  local: Pt;
  localRot: number;
  w: number;
  h: number;
  shape: string;
  roundrectRatio: number;
  /** Copper layers, or every copper layer (a plated hole). */
  layers: string[] | "all";
  drill?: number;
  /** An unplated hole (a locating peg's): no copper, and no body through to the other side. */
  npth?: boolean;
  net: string | null;
}

export interface LayoutPart {
  ref: string;
  /** The part's node id: where a placement is written. */
  id: string;
  pads: LayoutPad[];
  /** The courtyard in footprint coordinates (the library's F.CrtYd, else the pads grown by 0.25 mm). */
  courtyard: Box;
  /** The footprint's silkscreen in footprint coordinates, its stroke included; none when it draws none (`silkExtent`). */
  silk?: Box;
  placed: boolean;
  x: number;
  y: number;
  rot: number;
  side: "top" | "bottom";
}

/** A pad where it is on the board. */
export interface PlacedPad {
  ref: string;
  number: string;
  at: Pt;
  rot: number;
  w: number;
  h: number;
  shape: string;
  roundrectRatio: number;
  layers: string[] | "all";
  drill?: number;
  net: string | null;
}

const COURTYARDS = new Set(["F.CrtYd", "B.CrtYd"]);

/** Every part of the circuit that has a footprint with pads, with its pads' nets. */
export function layoutParts(graph: OpGraph): LayoutPart[] {
  const netOf = new Map<string, string>();
  for (const net of documentNetlist(graph).nets) for (const n of net.nodes) netOf.set(`${n.ref}\u0000${n.pin}`, net.name);
  const out: LayoutPart[] = [];
  for (const part of readParts(graph)) {
    const p = part.params;
    if (p.powerSymbol) continue;
    const pads: LayoutPad[] = [];
    for (const pin of p.pins) {
      if (!pin.pad) continue;
      const pad = pin.pad;
      const all = pad.layers.some((l) => l === "*.Cu" || l === "F&B.Cu");
      pads.push({
        number: pin.number,
        local: { x: pad.at.x, y: pad.at.y },
        localRot: pad.at.rot ?? 0,
        w: pad.size.w,
        h: pad.size.h,
        shape: pad.shape,
        roundrectRatio: pad.roundrectRatio ?? 0.25,
        layers: all ? "all" : pad.layers.filter((l) => /\.Cu$/.test(l)),
        ...(pad.drill ? { drill: Math.max(pad.drill.w, pad.drill.h) } : {}),
        ...(pad.type === "np_thru_hole" ? { npth: true } : {}),
        net: netOf.get(`${p.ref}\u0000${pin.number}`) ?? null,
      });
    }
    if (!pads.length) continue;
    const silk = silkExtent(p.boardArtwork?.graphics ?? []);
    out.push({
      ref: p.ref,
      id: part.node.id,
      pads,
      courtyard: courtyardOf(p.boardArtwork?.graphics ?? [], pads),
      ...(silk ? { silk } : {}),
      placed: !!p.placement,
      x: p.placement?.x ?? 0,
      y: p.placement?.y ?? 0,
      rot: p.placement?.rot ?? 0,
      side: p.placement?.side ?? "top",
    });
  }
  return out;
}

function courtyardOf(graphics: readonly { layer?: unknown; points?: unknown; kind?: unknown }[], pads: LayoutPad[]): Box {
  const pts: Pt[] = [];
  for (const g of graphics) {
    if (typeof g.layer !== "string" || !COURTYARDS.has(g.layer) || !Array.isArray(g.points)) continue;
    if (g.kind === "circle") {
      const [c, rim] = g.points as Pt[];
      const r = Math.hypot(rim!.x - c!.x, rim!.y - c!.y);
      pts.push({ x: c!.x - r, y: c!.y - r }, { x: c!.x + r, y: c!.y + r });
    } else pts.push(...(g.points as Pt[]));
  }
  if (pts.length) return boxOf(pts);
  const corners = pads.flatMap((p) => padCorners(p.local, p.localRot, p.w, p.h));
  const b = boxOf(corners);
  return { minX: b.minX - 0.25, minY: b.minY - 0.25, maxX: b.maxX + 0.25, maxY: b.maxY + 0.25 };
}

function silkExtent(graphics: readonly { layer?: unknown; points?: unknown; kind?: unknown; widthMm?: unknown }[]): Box | null {
  const pts: Pt[] = [];
  for (const g of graphics) {
    if (typeof g.layer !== "string" || !/\.SilkS$/.test(g.layer) || !Array.isArray(g.points)) continue;
    const w = (typeof g.widthMm === "number" ? g.widthMm : 0.12) / 2;
    const ps = g.points as Pt[];
    if (g.kind === "circle") {
      const [c, rim] = ps;
      const r = Math.hypot(rim!.x - c!.x, rim!.y - c!.y) + w;
      pts.push({ x: c!.x - r, y: c!.y - r }, { x: c!.x + r, y: c!.y + r });
      continue;
    }
    for (const p of ps) pts.push({ x: p.x - w, y: p.y - w }, { x: p.x + w, y: p.y + w });
  }
  return pts.length ? boxOf(pts) : null;
}

export function boxOf(pts: readonly Pt[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function padCorners(at: Pt, rot: number, w: number, h: number): Pt[] {
  return [
    { x: -w / 2, y: -h / 2 },
    { x: w / 2, y: -h / 2 },
    { x: w / 2, y: h / 2 },
    { x: -w / 2, y: h / 2 },
  ].map((c) => {
    const r = rotate(c, rot);
    return { x: at.x + r.x, y: at.y + r.y };
  });
}

/**
 * The sides of the board a part's body takes, as bits: 1 the top, 2 the bottom. A part with a hole (a through-hole
 * pin, a mounting hole) takes both; a surface-mount part takes its own side. Two courtyards collide only when they
 * share a side (KiCad's courtyard check is per side too).
 */
export function sidesOf(part: Pick<LayoutPart, "pads" | "side">): number {
  // A plated pad through the board puts the part on both sides, and so does a part that is only holes (a mounting
  // hole: its screw is on both). Unplated holes beside a side's pads are that part's locating pegs: they do not.
  if (part.pads.some((p) => !p.npth && (p.drill !== undefined || p.layers === "all"))) return 3;
  if (part.pads.length && part.pads.every((p) => p.npth)) return 3;
  return part.side === "bottom" ? 2 : 1;
}

/**
 * The part turned over, as `mirroredFootprint` turns a footprint (board-view.ts): each pad and the courtyard mirrored
 * about the footprint's X axis, a pad's angle negated, `F.Cu` and `B.Cu` swapped, and the other side. Twice is the
 * identity.
 */
export function flippedPart(part: LayoutPart): LayoutPart {
  const flip = (l: string) => (l.startsWith("F.") ? `B.${l.slice(2)}` : l.startsWith("B.") ? `F.${l.slice(2)}` : l);
  const c = part.courtyard;
  return {
    ...part,
    pads: part.pads.map((p) => ({ ...p, local: { x: p.local.x, y: 0 - p.local.y }, localRot: 0 - p.localRot, layers: p.layers === "all" ? "all" : p.layers.map(flip) })),
    courtyard: { minX: c.minX, minY: 0 - c.maxY, maxX: c.maxX, maxY: 0 - c.minY },
    ...(part.silk ? { silk: { minX: part.silk.minX, minY: 0 - part.silk.maxY, maxX: part.silk.maxX, maxY: 0 - part.silk.minY } } : {}),
    side: part.side === "bottom" ? "top" : "bottom",
  };
}

/** The outward direction of each side of a box, in board coordinates (Y down). */
export const EDGE_OUT: Record<EdgeName, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

/**
 * The direction a part mates in, in its own frame as it sits (unturned): `mating` names the side in the library
 * footprint's frame (on the top; a part on the bottom is mirrored, and so is its mating side). With none, the
 * courtyard's side farthest from the pads' centre (a receptacle's shell past its pins); the top on a tie.
 */
export function matingDirection(part: LayoutPart, mating?: EdgeName): Pt {
  if (mating) {
    const m = EDGE_OUT[mating];
    return part.side === "bottom" ? { x: m.x, y: 0 - m.y } : m;
  }
  const c = part.courtyard;
  const cx = part.pads.reduce((a, q) => a + q.local.x, 0) / part.pads.length, cy = part.pads.reduce((a, q) => a + q.local.y, 0) / part.pads.length;
  const reach: [Pt, number][] = [[EDGE_OUT.top, cy - c.minY], [EDGE_OUT.bottom, c.maxY - cy], [EDGE_OUT.left, cx - c.minX], [EDGE_OUT.right, c.maxX - cx]];
  return reach.reduce((a, b) => (b[1] > a[1] + 1e-9 ? b : a))[0];
}

/** The turn (0, 90, 180 or 270) that points a part's mating side out of the board's `edge`. */
export function edgeTurn(part: LayoutPart, edge: EdgeName, mating?: EdgeName): number {
  const dir = matingDirection(part, mating), out = EDGE_OUT[edge];
  let rot = 0, best = -Infinity;
  for (const r of [0, 90, 180, 270]) {
    const v = rotate(dir, r);
    const dot = v.x * out.x + v.y * out.y;
    if (dot > best + 1e-9) (best = dot), (rot = r);
  }
  return rot;
}

/** The part's pads where they are when it sits at (x, y) turned by `rot`. */
export function padsAt(part: LayoutPart, x = part.x, y = part.y, rot = part.rot): PlacedPad[] {
  return part.pads.map((p) => {
    const r = rotate(p.local, rot);
    return {
      ref: part.ref,
      number: p.number,
      at: { x: x + r.x, y: y + r.y },
      rot: rot + p.localRot,
      w: p.w,
      h: p.h,
      shape: p.shape,
      roundrectRatio: p.roundrectRatio,
      layers: p.layers,
      ...(p.drill !== undefined ? { drill: p.drill } : {}),
      net: p.net,
    };
  });
}

/** The courtyard where it is when the part sits at (x, y) turned by `rot` (its box on the board). */
export function courtyardAt(part: LayoutPart, x = part.x, y = part.y, rot = part.rot): Box {
  const c = part.courtyard;
  const corners = [
    { x: c.minX, y: c.minY },
    { x: c.maxX, y: c.minY },
    { x: c.maxX, y: c.maxY },
    { x: c.minX, y: c.maxY },
  ].map((p) => rotate(p, rot));
  const b = boxOf(corners);
  return { minX: b.minX + x, minY: b.minY + y, maxX: b.maxX + x, maxY: b.maxY + y };
}

/** The part's silkscreen on the board at its place, or null when its footprint draws none (`silkAt`). */
export function silkAt(part: LayoutPart, x = part.x, y = part.y, rot = part.rot): Box | null {
  const s = part.silk;
  if (!s) return null;
  const corners = [
    { x: s.minX, y: s.minY },
    { x: s.maxX, y: s.minY },
    { x: s.maxX, y: s.maxY },
    { x: s.minX, y: s.maxY },
  ].map((p) => rotate(p, rot));
  const b = boxOf(corners);
  return { minX: b.minX + x, minY: b.minY + y, maxX: b.maxX + x, maxY: b.maxY + y };
}

/**
 * The distance from `p` to the pad's copper (0 inside it). Exact for a rectangle, a rounded rectangle, a circle and
 * an oval; a custom or trapezoid pad is read as its rectangle.
 */
export function padDistance(pad: Pick<PlacedPad, "at" | "rot" | "w" | "h" | "shape" | "roundrectRatio">, p: Pt): number {
  const local = rotate({ x: p.x - pad.at.x, y: p.y - pad.at.y }, -pad.rot);
  const hw = pad.w / 2, hh = pad.h / 2;
  let r = 0;
  if (pad.shape === "circle") r = Math.max(hw, hh);
  else if (pad.shape === "oval") r = Math.min(hw, hh);
  else if (pad.shape === "roundrect") r = Math.min(pad.w, pad.h) * pad.roundrectRatio;
  if (pad.shape === "circle") return Math.max(0, Math.hypot(local.x, local.y) - r);
  const dx = Math.max(0, Math.abs(local.x) - (hw - r));
  const dy = Math.max(0, Math.abs(local.y) - (hh - r));
  return Math.max(0, Math.hypot(dx, dy) - r);
}



/** The board's outline box (its Edge.Cuts drawings), or null when it has none. */
export function outlineOf(graph: OpGraph): Box | null {
  const graphics = boardParams(graph)?.boardArtwork?.graphics ?? [];
  const pts: Pt[] = [];
  for (const g of graphics) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "circle") {
      const [c, rim] = g.points as unknown as Pt[];
      const r = Math.hypot(rim!.x - c!.x, rim!.y - c!.y);
      pts.push({ x: c!.x - r, y: c!.y - r }, { x: c!.x + r, y: c!.y + r });
    } else pts.push(...(g.points as unknown as Pt[]));
  }
  if (!pts.length) return null;
  const b = boxOf(pts);
  return b.maxX > b.minX && b.maxY > b.minY ? b : null;
}

/** Whether a point is inside a polygon (even-odd). */
export function inPolygon(p: Pt, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The distance from `p` to the segment a–b. */
export function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The overlap area of two boxes. */
export function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return w > 0 && h > 0 ? w * h : 0;
}
