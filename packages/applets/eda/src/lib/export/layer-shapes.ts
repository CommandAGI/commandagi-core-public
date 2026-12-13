/**
 * WHAT ONE LAYER HOLDS, for the fabrication outputs that are not Gerber: the pads (grown by the mask or paste margin,
 * as KiCad grows them), the copper, the drawings and the texts of a board's or a footprint's layer.
 *
 * The exchange formats (ODB++ `odbpp.ts`, IPC-2581 `ipc2581.ts`) read a layer here, so the two files of one board draw
 * the same board as each other and as the Gerber layer. The rules themselves are not repeated: a pad's growth on a
 * mask or a paste layer and whether its layers name this one are the Gerber writer's (`padExpansion`, `padMatches`),
 * and a text's strokes are the stroke font's (`strokeText`).
 *
 * Pure: a board view in, plain geometry out, in KiCad's frame (millimetres, Y down). A writer that needs Y up
 * negates it, as `odbpp.ts` does.
 */
import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import type { BoardView } from "../model/board-view";
import { trackPieces, type GraphicView, type PadView, type TextView } from "../model/types";
import type { Pt } from "../core/geometry";
import { padExpansion, padMatches, spansLayer } from "./gerber";
import { strokeText } from "./stroke-font";

/** A pad as one layer holds it: its shape and its size grown for that layer (a mask opening, a paste stencil). */
export interface LayerPad {
  /** The flash's centre, on the board. */
  at: Pt;
  rot: number;
  shape: string;
  w: number;
  h: number;
  /** A round rectangle's corner radius; absent for the other shapes. */
  radius?: number;
  net: number;
  /** The part and pin it is, for a footprint's pad; absent for a via. */
  ref?: string;
  pin?: string;
}

/** A straight piece of copper or ink. `net` is the copper's; ink has none (0). */
export interface LayerStroke {
  a: Pt;
  b: Pt;
  width: number;
  net: number;
}

/**
 * An arc of copper or ink: the three points the board states (its ends and a point it passes through), and the
 * analytic pieces between them — a writer with an arc record uses the pieces, a writer with none draws the points.
 */
export interface LayerArc {
  points: [Pt, Pt, Pt];
  pieces: { from: Pt; to: Pt; center: Pt; ccw: boolean }[];
  width: number;
  net: number;
}

/** A filled area: a zone's fill, or a drawing the board fills. `net` is the zone's; a drawing has none (0). */
export interface LayerRegion {
  ring: Pt[];
  net: number;
}

/** A text of the layer, as the strokes the stroke font draws it with. */
export interface LayerText {
  text: TextView;
  strokes: Pt[][];
}

export interface LayerContent {
  pads: LayerPad[];
  strokes: LayerStroke[];
  arcs: LayerArc[];
  regions: LayerRegion[];
  texts: LayerText[];
}

const WIDTH = (w: number) => (w > 0 ? w : 0.15);

/** A pad on this layer, or null: not on it, or nothing to draw. `copper` leaves out an unplated hole with no ring. */
export function padOnLayer(pad: PadView, layer: string, copper: boolean): LayerPad | null {
  if (!pad.layers.some((l) => padMatches(l, layer))) return null;
  if (pad.size.w <= 0 || pad.size.h <= 0) return null;
  if (copper && pad.padType === "np_thru_hole" && pad.drill && pad.size.w <= pad.drill.w && pad.size.h <= pad.drill.h) return null;
  const e = padExpansion(pad, layer);
  const w = Math.max(0, pad.size.w + 2 * e.x), h = Math.max(0, pad.size.h + 2 * e.y);
  if (!(w > 0) || !(h > 0)) return null;
  const pad2 = { at: pad.at, rot: pad.rot, shape: pad.shape, w, h, net: pad.net };
  // A round rectangle keeps its corner centres and grows its radius by the margin; a grown rectangle gets round
  // corners of that radius, as KiCad 10 grows a mask opening.
  if (pad.shape === "roundrect") {
    const r0 = (pad.roundrectRatio ?? 0.25) * Math.min(pad.size.w, pad.size.h);
    return { ...pad2, radius: Math.min(Math.max(0, r0 + Math.min(e.x, e.y)), w / 2, h / 2) };
  }
  if (pad.shape === "rect" && Math.min(e.x, e.y) > 0) return { ...pad2, radius: Math.min(Math.min(e.x, e.y), w / 2, h / 2) };
  return pad2;
}

/** The drawings of a layer, as strokes, arcs and filled rings. */
function drawings(g: GraphicView, out: LayerContent): void {
  const width = WIDTH(g.widthMm);
  switch (g.kind) {
    case "line":
      out.strokes.push({ a: g.points[0], b: g.points[1], width, net: 0 });
      break;
    case "arc": {
      const points = g.points as [Pt, Pt, Pt];
      const chain = arcThroughThreePoints(points);
      if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
      const pieces = chain.segments.filter((p) => p.kind === "arc").map((p) => ({ from: p.from, to: p.to, center: p.center, ccw: p.ccw }));
      for (const p of chain.segments) if (p.kind !== "arc") out.strokes.push({ a: p.from, b: p.to, width, net: 0 });
      if (pieces.length) out.arcs.push({ points, pieces, width, net: 0 });
      break;
    }
    case "circle": {
      const [centre, rim] = g.points;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      const ring: Pt[] = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * 2 * Math.PI;
        ring.push({ x: centre.x + r * Math.cos(a), y: centre.y + r * Math.sin(a) });
      }
      ring.forEach((p, i) => out.strokes.push({ a: p, b: ring[(i + 1) % ring.length]!, width, net: 0 }));
      if (g.filled) out.regions.push({ ring, net: 0 });
      break;
    }
    case "rect": {
      const [a, b] = g.points;
      const ring = [
        { x: a.x, y: a.y },
        { x: b.x, y: a.y },
        { x: b.x, y: b.y },
        { x: a.x, y: b.y },
      ];
      ring.forEach((p, i) => out.strokes.push({ a: p, b: ring[(i + 1) % ring.length]!, width, net: 0 }));
      if (g.filled) out.regions.push({ ring, net: 0 });
      break;
    }
    case "poly": {
      const ring = [...g.points];
      if (ring.length >= 2) ring.forEach((p, i) => out.strokes.push({ a: p, b: ring[(i + 1) % ring.length]!, width, net: 0 }));
      if (g.filled && ring.length >= 3) out.regions.push({ ring, net: 0 });
      break;
    }
  }
}

/**
 * ONE LAYER'S CONTENT. A copper layer holds the tracks, the arc tracks, the vias, the zones' fills and the pads; a mask
 * or a paste layer holds the pads grown for it and a drawing; a silkscreen holds a drawing and the texts. Every layer
 * holds its texts, except a hidden one (not drawn on purpose) and an empty one.
 */
export function layerContent(doc: BoardView, layer: string): LayerContent {
  const copper = doc.copperLayers().includes(layer);
  const out: LayerContent = { pads: [], strokes: [], arcs: [], regions: [], texts: [] };
  for (const fp of doc.footprints())
    for (const pad of fp.pads) {
      const held = padOnLayer(pad, layer, copper);
      if (held) out.pads.push({ ...held, ref: fp.ref, pin: pad.number });
    }
  if (copper) {
    for (const t of doc.tracks())
      if (t.layer === layer) for (const [a, b] of trackPieces(t)) out.strokes.push({ a, b, width: WIDTH(t.widthMm), net: t.net });
    for (const a of doc.arcs()) {
      if (a.layer !== layer) continue;
      const chain = arcThroughThreePoints(a.points);
      if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
      const pieces = chain.segments.filter((p) => p.kind === "arc").map((p) => ({ from: p.from, to: p.to, center: p.center, ccw: p.ccw }));
      for (const p of chain.segments) if (p.kind !== "arc") out.strokes.push({ a: p.from, b: p.to, width: WIDTH(a.widthMm), net: a.net });
      if (pieces.length) out.arcs.push({ points: a.points as [Pt, Pt, Pt], pieces, width: WIDTH(a.widthMm), net: a.net });
    }
    for (const v of doc.vias()) {
      const on = v.layers.length === 0 || v.layers.includes(layer) || spansLayer(v.layers, layer);
      if (on && v.size > 0) out.pads.push({ at: v.at, rot: 0, shape: "circle", w: v.size, h: v.size, net: v.net });
    }
    for (const z of doc.zones())
      for (const fill of z.filledPolygons) if (fill.layer === layer && fill.pts.length >= 3) out.regions.push({ ring: [...fill.pts], net: z.net });
  }
  for (const g of [...doc.graphics(), ...doc.footprintGraphics()]) if (g.layer === layer) drawings(g, out);
  for (const text of doc.texts()) {
    if (text.layer !== layer || text.hidden || !String(text.text ?? "").trim() || text.size <= 0) continue;
    out.texts.push({ text, strokes: strokeText(text) });
  }
  return out;
}
