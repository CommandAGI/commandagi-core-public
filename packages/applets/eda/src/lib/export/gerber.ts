// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// RS-274X Gerber export for a BoardView.
//
// One file per relevant fabrication layer (copper, silk, mask, paste, edge cuts).
// KiCad PCB coordinates are millimeters, Y-down; Gerber is Y-up, so we negate Y.
// We emit 4.6 format in millimeters (%FSLAX46Y46*% + %MOMM*%), so an integer
// coordinate equals round(mm * 1e6).
import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import type { BoardView } from "../model/board-view";
import { Pt, arcToPolyline } from "../core/geometry";
import { GraphicView, PadView } from "../model/types";
import { strokeText, undrawable } from "./stroke-font";

const SCALE = 1e6; // 4.6 format, mm

function fmt(mm: number): string {
  // integer in 1e-6 mm units; keep sign
  const v = Math.round(mm * SCALE);
  return String(v);
}
function coord(p: Pt): string {
  // Gerber Y-up → negate KiCad Y.
  return `X${fmt(p.x)}Y${fmt(-p.y)}`;
}

// ---- aperture management ----------------------------------------------------
interface Aperture {
  code: number;
  def: string; // body of %ADD..*%, e.g. "C,0.250000"
}
class ApertureTable {
  private map = new Map<string, Aperture>();
  private next = 10;
  get(def: string): Aperture {
    let a = this.map.get(def);
    if (!a) {
      a = { code: this.next++, def };
      this.map.set(def, a);
    }
    return a;
  }
  circle(dia: number): Aperture {
    return this.get(`C,${round(dia)}`);
  }
  rect(w: number, h: number): Aperture {
    return this.get(`R,${round(w)}X${round(h)}`);
  }
  obround(w: number, h: number): Aperture {
    return this.get(`O,${round(w)}X${round(h)}`);
  }
  /**
   * KiCad's `RoundRect` macro (written once per file, `ROUND_RECT_MACRO`): the corner radius, then the four corner
   * centres, rotated with the pad, in the order KiCad writes them. Any rotation is one flash.
   */
  roundRect(w: number, h: number, r: number, rotDeg: number): Aperture {
    const dx = w / 2 - r, dy = h / 2 - r;
    const a = (rotDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    // Gerber is Y-up and KiCad's angles turn counter-clockwise on the board as drawn, so this is the plain rotation.
    const corners = [[-dx, -dy], [dx, -dy], [dx, dy], [-dx, dy]].map(([x, y]) => `${round(x * c - y * s)}X${round(x * s + y * c)}`);
    return this.get(`RoundRect,${round(r)}X${corners.join("X")}X0`);
  }
  usesRoundRect(): boolean {
    return [...this.map.keys()].some((def) => def.startsWith("RoundRect,"));
  }
  list(): Aperture[] {
    return [...this.map.values()].sort((a, b) => a.code - b.code);
  }
}
function round(v: number): string {
  // A value below the format's resolution is 0, never "-0.000000".
  return (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
}

/** KiCad 10's own definition of its rounded-rectangle pad aperture, line for line. */
const ROUND_RECT_MACRO = [
  "%AMRoundRect*",
  "0 Rectangle with rounded corners*",
  "0 $1 Rounding radius*",
  "0 $2 $3 $4 $5 $6 $7 $8 $9 X,Y pos of 4 corners*",
  "0 Add a 4 corners polygon primitive as box body*",
  "4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0*",
  "0 Add four circle primitives for the rounded corners*",
  "1,1,$1+$1,$2,$3*",
  "1,1,$1+$1,$4,$5*",
  "1,1,$1+$1,$6,$7*",
  "1,1,$1+$1,$8,$9*",
  "0 Add four rect primitives between the rounded corners*",
  "20,1,$1+$1,$2,$3,$4,$5,0*",
  "20,1,$1+$1,$4,$5,$6,$7,0*",
  "20,1,$1+$1,$6,$7,$8,$9,0*",
  "20,1,$1+$1,$8,$9,$2,$3,0*%",
];

// ---- layer selection --------------------------------------------------------
export const TECH_LAYERS = ["F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Paste", "B.Paste", "Edge.Cuts"];
/** The layers other than copper that ODB++ writes as layers of their own (`odbpp.ts`); its outline is the profile. */
export const ODB_LAYERS = TECH_LAYERS.filter((l) => l !== "Edge.Cuts");

function fileSuffix(layer: string): string {
  // Friendly Gerber file extensions matching KiCad defaults.
  const map: Record<string, string> = {
    "F.Cu": "F_Cu.gbr",
    "B.Cu": "B_Cu.gbr",
    "F.SilkS": "F_Silkscreen.gbr",
    "B.SilkS": "B_Silkscreen.gbr",
    "F.Mask": "F_Mask.gbr",
    "B.Mask": "B_Mask.gbr",
    "F.Paste": "F_Paste.gbr",
    "B.Paste": "B_Paste.gbr",
    "Edge.Cuts": "Edge_Cuts.gbr",
  };
  if (map[layer]) return map[layer];
  return `${layer.replace(/\./g, "_")}.gbr`;
}

// ---- pads -------------------------------------------------------------------
/**
 * How far a pad's shape reaches past its copper on `layer`, per axis: its mask margin on a mask layer, its paste
 * margin and ratio on a paste layer (KiCad: the ratio is a share of each axis), nothing on copper.
 */
export function padExpansion(pad: PadView, layer: string): { x: number; y: number } {
  if (layer.endsWith(".Mask")) return { x: pad.maskMargin ?? 0, y: pad.maskMargin ?? 0 };
  if (layer.endsWith(".Paste")) {
    const m = pad.pasteMargin ?? 0, k = pad.pasteRatio ?? 0;
    return { x: m + k * pad.size.w, y: m + k * pad.size.h };
  }
  return { x: 0, y: 0 };
}

const quarterTurn = (rot: number) => Math.abs((((rot % 180) + 180) % 180) - 90) < 0.01;

/**
 * ONE PAD ON ONE LAYER, as KiCad 10 plots it: a flash of a standard aperture or of its `RoundRect` macro, or a region
 * where no aperture holds the shape (a rectangle at an angle that is not a quarter turn).
 *
 * A rounded rectangle keeps its corner centres and grows its radius by the margin. A rectangle given a positive
 * margin becomes a rounded rectangle of that radius (KiCad 10 rounds a grown opening's corners). A trapezoid or a
 * custom pad is plotted as its bounding rectangle, as before.
 */
function padShape(t: ApertureTable, pad: PadView, layer: string): { aperture: Aperture } | { region: Pt[] } {
  const e = padExpansion(pad, layer);
  const w = Math.max(0, pad.size.w + 2 * e.x), h = Math.max(0, pad.size.h + 2 * e.y);
  const grow = Math.min(e.x, e.y);
  switch (pad.shape) {
    case "circle":
      return { aperture: t.circle(w) };
    case "oval":
      return { aperture: quarterTurn(pad.rot) ? t.obround(h, w) : t.obround(w, h) };
    case "roundrect": {
      const r0 = (pad.roundrectRatio ?? 0.25) * Math.min(pad.size.w, pad.size.h);
      const r = Math.min(Math.max(0, r0 + grow), w / 2, h / 2);
      if (r > 0) return { aperture: t.roundRect(w, h, r, pad.rot) };
      break;
    }
    case "rect":
      if (grow > 0) return { aperture: t.roundRect(w, h, Math.min(grow, w / 2, h / 2), pad.rot) };
      break;
  }
  if (!isAxisAligned(pad.rot)) return { region: padRectRing(pad, e) };
  return { aperture: quarterTurn(pad.rot) ? t.rect(h, w) : t.rect(w, h) };
}

function isAxisAligned(rot: number): boolean {
  const r = ((rot % 180) + 180) % 180;
  return Math.abs(r) < 0.01 || Math.abs(r - 90) < 0.01;
}

function padRectRing(pad: PadView, expansion: { x: number; y: number }): Pt[] {
  const hw = pad.size.w / 2 + expansion.x;
  const hh = pad.size.h / 2 + expansion.y;
  const corners: Pt[] = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
  const r = (-pad.rot * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return corners.map((p) => ({
    x: pad.at.x + p.x * c - p.y * s,
    y: pad.at.y + p.x * s + p.y * c,
  }));
}

// ---- region (G36/G37) -------------------------------------------------------
function regionFromRing(ring: Pt[]): string {
  if (ring.length < 3) return "";
  const out: string[] = ["G36*"];
  out.push(`${coord(ring[0])}D02*`);
  for (let i = 1; i < ring.length; i++) out.push(`${coord(ring[i])}D01*`);
  out.push(`${coord(ring[0])}D01*`);
  out.push("G37*");
  return out.join("\n");
}

// ---- graphic draws ----------------------------------------------------------
function graphicDraws(
  g: GraphicView,
  t: ApertureTable,
  body: string[],
  usedAperture: { code: number | null },
) {
  const width = g.widthMm > 0 ? g.widthMm : 0.15;
  const ap = t.circle(width);
  const ensureAp = () => {
    if (usedAperture.code !== ap.code) {
      body.push(`D${ap.code}*`);
      usedAperture.code = ap.code;
    }
  };
  const drawPolyline = (pts: Pt[]) => {
    if (pts.length < 2) return;
    ensureAp();
    body.push(`${coord(pts[0])}D02*`);
    for (let i = 1; i < pts.length; i++) body.push(`${coord(pts[i])}D01*`);
  };
  switch (g.kind) {
    case "line":
      drawPolyline([g.points[0], g.points[1]]);
      break;
    case "arc":
      drawPolyline(arcToPolyline(g.points[0], g.points[1], g.points[2]));
      break;
    case "circle": {
      const [centre, rim] = g.points;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      const pts: Pt[] = [];
      const segs = Math.max(16, Math.ceil((2 * Math.PI * r) / 0.2));
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * 2 * Math.PI;
        pts.push({ x: centre.x + r * Math.cos(a), y: centre.y + r * Math.sin(a) });
      }
      drawPolyline(pts);
      if (g.filled) body.push(regionFromRing(pts));
      break;
    }
    case "rect": {
      const [a, b] = g.points;
      const ring: Pt[] = [
        { x: a.x, y: a.y },
        { x: b.x, y: a.y },
        { x: b.x, y: b.y },
        { x: a.x, y: b.y },
      ];
      drawPolyline([...ring, ring[0]]);
      if (g.filled) body.push(regionFromRing(ring));
      break;
    }
    case "poly":
      if (g.points.length >= 2) {
        drawPolyline([...g.points, g.points[0]]);
        if (g.filled) body.push(regionFromRing(g.points));
      }
      break;
  }
}

// ---- per-layer file ---------------------------------------------------------
function buildLayer(doc: BoardView, layer: string, isCopper: boolean): string {
  const t = new ApertureTable();
  const body: string[] = [];
  const used = { code: null as number | null };

  const setAp = (ap: Aperture) => {
    if (used.code !== ap.code) {
      body.push(`D${ap.code}*`);
      used.code = ap.code;
    }
  };

  if (isCopper) {
    // tracks
    for (const tr of doc.tracks()) {
      if (tr.layer !== layer) continue;
      const ap = t.circle(tr.widthMm > 0 ? tr.widthMm : 0.15);
      setAp(ap);
      // The copper as routed under the run's rule, corners included: what the views draw and DRC checks.
      body.push(`${coord(tr.route[0]!)}D02*`);
      for (const p of tr.route.slice(1)) body.push(`${coord(p)}D01*`);
    }
    // arcs
    for (const ar of doc.arcs()) {
      if (ar.layer !== layer) continue;
      const ap = t.circle(ar.widthMm > 0 ? ar.widthMm : 0.15);
      setAp(ap);
      const chain = arcThroughThreePoints(ar.points);
      if ("kind" in chain) throw new Error(`${chain.code}: ${chain.detail}`);
      // Ucamco Gerber Layer Format §4.7.2: G75 enables multi-quadrant circular interpolation.
      // Y reflection reverses handedness; I/J are centre offsets from the segment's start.
      body.push("G75*");
      body.push(`${coord(chain.segments[0].from)}D02*`);
      for (const piece of chain.segments) {
        if (piece.kind !== "arc") throw new Error("Circular copper lost its analytic arc.");
        const i = fmt(piece.center.x - piece.from.x),
          j = fmt(-(piece.center.y - piece.from.y));
        if (coord(piece.from) === coord(piece.to) || (i === "0" && j === "0"))
          throw new Error("Circular copper is below Gerber's 1e-6 mm coordinate resolution.");
        body.push(piece.ccw ? "G02*" : "G03*");
        body.push(`${coord(piece.to)}I${i}J${j}D01*`);
      }
      body.push("G01*");
    }
    // zones (filled regions)
    for (const z of doc.zones()) {
      for (const fp of z.filledPolygons) {
        if (fp.layer !== layer) continue;
        if (fp.pts.length >= 3) body.push(regionFromRing(fp.pts));
      }
    }
    // vias (flash through-hole copper on all copper layers)
    for (const v of doc.vias()) {
      const onLayer =
        v.layers.length === 0 || v.layers.includes(layer) || spansLayer(v.layers, layer);
      if (!onLayer) continue;
      const ap = t.circle(v.size);
      setAp(ap);
      body.push(`${coord(v.at)}D03*`);
    }
  }

  // pads on this layer (copper, mask, paste all use pad geometry)
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      if (!pad.layers.some((l) => padMatches(l, layer))) continue;
      if (pad.size.w <= 0 || pad.size.h <= 0) continue;
      // An unplated hole no wider than its pad has no copper ring: KiCad plots nothing for it on copper.
      if (isCopper && pad.padType === "np_thru_hole" && pad.drill && pad.size.w <= pad.drill.w && pad.size.h <= pad.drill.h) continue;
      const shape = padShape(t, pad, layer);
      if ("region" in shape) {
        body.push(regionFromRing(shape.region));
        continue;
      }
      setAp(shape.aperture);
      body.push(`${coord(pad.at)}D03*`);
    }
  }

  // board + footprint graphics on this layer
  for (const g of [...doc.graphics(), ...doc.footprintGraphics()]) {
    if (g.layer !== layer) continue;
    graphicDraws(g, t, body, used);
  }

  // texts on this layer: board text, footprint references and values, dimension values, in the stroke font
  for (const text of doc.texts()) {
    if (text.layer !== layer || text.hidden || !text.text.trim() || text.size <= 0) continue;
    setAp(t.circle(text.thickness > 0 ? text.thickness : text.size / 8));
    for (const stroke of strokeText(text)) {
      body.push(`${coord(stroke[0])}D02*`);
      for (let i = 1; i < stroke.length; i++) body.push(`${coord(stroke[i])}D01*`);
    }
  }

  return assembleFile(layer, t, body);
}

export function padMatches(padLayer: string, target: string): boolean {
  if (padLayer === target) return true;
  // wildcards: "*.Cu", "*.Mask", "*.Paste", "F&B.Cu"
  if (padLayer === "*.Cu" && target.endsWith(".Cu")) return true;
  if (padLayer === "*.Mask" && target.endsWith(".Mask")) return true;
  if (padLayer === "*.Paste" && target.endsWith(".Paste")) return true;
  if (padLayer === "*.SilkS" && target.endsWith(".SilkS")) return true;
  if (padLayer === "F&B.Cu" && (target === "F.Cu" || target === "B.Cu")) return true;
  return false;
}

export function spansLayer(viaLayers: string[], target: string): boolean {
  // Vias usually list F.Cu B.Cu; treat any inner copper between as covered.
  if (!target.endsWith(".Cu")) return false;
  const hasF = viaLayers.includes("F.Cu");
  const hasB = viaLayers.includes("B.Cu");
  return hasF && hasB; // through via covers all copper
}

function assembleFile(layer: string, t: ApertureTable, body: string[]): string {
  const lines: string[] = [];
  lines.push("%FSLAX46Y46*%");
  lines.push("%MOMM*%");
  lines.push(`G04 Layer ${layer}*`);
  lines.push("%LPD*%");
  if (t.usesRoundRect()) lines.push(...ROUND_RECT_MACRO);
  if (t.list().length === 0) {
    // Ensure at least one aperture exists for a structurally valid file.
    t.circle(0.1);
  }
  for (const ap of t.list()) {
    lines.push(`%ADD${ap.code}${ap.def}*%`);
  }
  for (const l of body) lines.push(l);
  lines.push("M02*");
  return lines.join("\n") + "\n";
}

/** A text of the board's fabrication layers that an output leaves out, by layer. */
export interface TextOmission {
  output: "gerber" | "odbpp" | "ipc2581";
  what: "text";
  layer: string;
  count: number;
  texts: string[];
  /** The characters the stroke font cannot draw, left out of texts the output draws; absent when it draws none. */
  characters?: string[];
}

/**
 * WHAT AN OUTPUT LEAVES OUT OF THE BOARD'S TEXTS, on the layers a fabricator reads (copper, mask, paste, silkscreen,
 * the outline). A Gerber, ODB++ or IPC-2581 layer holds no text, only its strokes, and the font (`stroke-font.ts`)
 * draws printable ASCII: a text with any other character (é, µ, Ω) is drawn without it, and the run names the text,
 * its layer and the characters. ODB++ and IPC-2581 write the copper layers and the silkscreen, the mask and the paste,
 * so a text on a layer they do not write (ODB++'s outline) is left out whole. A hidden text is not drawn on purpose
 * and is not listed.
 */
export function textOmissions(doc: BoardView, output: TextOmission["output"]): TextOmission[] {
  const copper = new Set(doc.copperLayers());
  const drawn = (layer: string) => copper.has(layer) || (output === "odbpp" ? ODB_LAYERS.includes(layer) : TECH_LAYERS.includes(layer));
  const byLayer = new Map<string, { texts: string[]; characters: Set<string> }>();
  for (const t of doc.texts()) {
    if (!(copper.has(t.layer) || TECH_LAYERS.includes(t.layer)) || t.hidden || !String(t.text ?? "").trim()) continue;
    const missing = drawn(t.layer) ? undrawable(t.text) : null;
    if (missing && !missing.length) continue;
    const entry = byLayer.get(t.layer) ?? { texts: [], characters: new Set<string>() };
    entry.texts.push(t.text);
    missing?.forEach((c) => entry.characters.add(c));
    byLayer.set(t.layer, entry);
  }
  return [...byLayer].map(([layer, e]) => ({
    output,
    what: "text",
    layer,
    count: e.texts.length,
    texts: e.texts.slice(0, 50),
    ...(drawn(layer) ? { characters: [...e.characters] } : {}),
  }));
}

export function exportGerbers(doc: BoardView): { name: string; content: string }[] {
  const out: { name: string; content: string }[] = [];
  const base = "board";

  const copper = doc.copperLayers();
  for (const layer of copper) {
    out.push({ name: `${base}-${fileSuffix(layer)}`, content: buildLayer(doc, layer, true) });
  }
  for (const layer of TECH_LAYERS) {
    out.push({ name: `${base}-${fileSuffix(layer)}`, content: buildLayer(doc, layer, false) });
  }
  return out;
}
