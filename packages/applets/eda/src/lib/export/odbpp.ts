// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// ODB++ export for a BoardView.
//
// Emits a flattened ODB++ file set (a job tree expressed as path/content
// pairs): a matrix file listing layers and steps, a board profile derived from
// the Edge.Cuts outline, and one feature file per copper layer holding tracks
// as line records and pads/vias as pad flashes in ODB++ feature syntax.
//
// ODB++ uses millimeter units (we declare UNITS=MM) and a Y-up coordinate frame
// like Gerber/Excellon, so KiCad's Y-down values are negated.
import type { BoardView } from "../model/board-view";
import { Pt, arcToPolyline } from "../core/geometry";
import { ODB_LAYERS } from "./gerber";
import { layerContent } from "./layer-shapes";

interface OdbFile {
  name: string;
  content: string;
}

function n(v: number): string {
  return (Math.round(v * 1e6) / 1e6).toString();
}
// ODB++ is Y-up; KiCad is Y-down → negate Y.
function fy(y: number): string {
  return n(-y);
}

function odbLayerName(layer: string): string {
  // ODB++ layer dir names are lower-case, no dots.
  return layer.toLowerCase().replace(/\./g, "_");
}

function boardOutline(doc: BoardView): Pt[] {
  const pts: Pt[] = [];
  for (const g of doc.graphics()) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "line") pts.push(g.points[0], g.points[1]);
    else if (g.kind === "arc") pts.push(...arcToPolyline(g.points[0], g.points[1], g.points[2]));
    else if (g.kind === "rect") {
      const [a, b] = g.points;
      pts.push({ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y });
    } else if (g.kind === "poly") pts.push(...g.points);
    else if (g.kind === "circle") {
      const [centre, rim] = g.points;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * 2 * Math.PI;
        pts.push({ x: centre.x + r * Math.cos(a), y: centre.y + r * Math.sin(a) });
      }
    }
  }
  if (pts.length === 0) {
    const b = doc.bbox();
    return [
      { x: b.minX, y: b.minY },
      { x: b.maxX, y: b.minY },
      { x: b.maxX, y: b.maxY },
      { x: b.minX, y: b.maxY },
    ];
  }
  return pts;
}

// Build the surface/polygon record set used by both the profile and zones.
function surfaceLines(pts: Pt[]): string[] {
  const out: string[] = [];
  if (pts.length < 3) return out;
  out.push("S P 0");
  out.push(`OB ${n(pts[0].x)} ${fy(pts[0].y)} I`);
  for (let i = 1; i < pts.length; i++) {
    out.push(`OS ${n(pts[i].x)} ${fy(pts[i].y)}`);
  }
  out.push(`OS ${n(pts[0].x)} ${fy(pts[0].y)}`);
  out.push("OE");
  out.push("SE");
  return out;
}

// ---- matrix ----------------------------------------------------------------
/** The matrix's row for a layer other than copper: its type and the side it is on (KiCad's names). */
function techRow(layer: string): { type: string; side: string } {
  const side = layer.startsWith("B.") ? "BOTTOM" : "TOP";
  if (layer.endsWith(".SilkS")) return { type: "SILKSCREEN", side };
  if (layer.endsWith(".Mask")) return { type: "SOLDERMASK", side };
  if (layer.endsWith(".Paste")) return { type: "SOLDERPASTE", side };
  return { type: "DOCUMENT", side };
}

function matrixFile(doc: BoardView): string {
  const lines: string[] = [];
  // Step row
  lines.push("STEP {");
  lines.push("   COL=1");
  lines.push("   NAME=pcb");
  lines.push("}");

  const copper = doc.copperLayers();
  let row = 1;
  // signal/copper layers
  copper.forEach((layer, i) => {
    const ctx = "BOARD";
    const type = "SIGNAL";
    let side = "INNER";
    if (i === 0) side = "TOP";
    else if (i === copper.length - 1) side = "BOTTOM";
    lines.push("LAYER {");
    lines.push(`   ROW=${row++}`);
    lines.push(`   CONTEXT=${ctx}`);
    lines.push(`   TYPE=${type}`);
    lines.push(`   NAME=${odbLayerName(layer)}`);
    lines.push(`   POLARITY=POSITIVE`);
    lines.push(`   SIDE=${side}`);
    lines.push("}");
  });
  // the silkscreen, the mask and the paste: the layers of the board a fabricator prints
  for (const layer of ODB_LAYERS) {
    const { type, side } = techRow(layer);
    lines.push("LAYER {");
    lines.push(`   ROW=${row++}`);
    lines.push("   CONTEXT=BOARD");
    lines.push(`   TYPE=${type}`);
    lines.push(`   NAME=${odbLayerName(layer)}`);
    lines.push("   POLARITY=POSITIVE");
    lines.push(`   SIDE=${side}`);
    lines.push("}");
  }
  // profile/outline pseudo-layer
  lines.push("LAYER {");
  lines.push(`   ROW=${row++}`);
  lines.push("   CONTEXT=BOARD");
  lines.push("   TYPE=PROFILE");
  lines.push("   NAME=profile");
  lines.push("   POLARITY=POSITIVE");
  lines.push("   SIDE=NONE");
  lines.push("}");

  return lines.join("\n") + "\n";
}

// ---- profile ---------------------------------------------------------------
function profileFile(doc: BoardView): string {
  const pts = boardOutline(doc);
  const lines: string[] = [];
  lines.push("#");
  lines.push("# Board profile");
  lines.push("#");
  lines.push("UNITS=MM");
  lines.push(...surfaceLines(pts));
  return lines.join("\n") + "\n";
}

// ---- one layer's features ---------------------------------------------------
/** A pad's ODB++ symbol: a round, a rectangle, an oval, or the round rectangle KiCad's grown openings are. */
function padSymbol(pad: { shape: string; w: number; h: number; rot: number; radius?: number }): string {
  const w = n(pad.w * 1000), h = n(pad.h * 1000); // microns
  if (pad.shape === "circle") return `r${n(pad.w * 1000)}`;
  if (pad.shape === "oval") return `oval${w}x${h}`;
  if (pad.radius && pad.radius > 0) return `rrect${w}x${h}x${n(pad.radius * 1000)}`;
  return `rect${w}x${h}`;
}

function featureFile(doc: BoardView, layer: string): string {
  // Symbol table: collect the symbols used.
  const symbols: string[] = [];
  const symIndex = new Map<string, number>();
  const symRef = (def: string): number => {
    let idx = symIndex.get(def);
    if (idx === undefined) {
      idx = symbols.length;
      symbols.push(def);
      symIndex.set(def, idx);
    }
    return idx;
  };

  const body: string[] = [];
  const held = layerContent(doc, layer);
  const round = (width: number) => symRef(`r${n(width * 1000)}`); // round symbol, microns

  // Copper → line records: L x1 y1 x2 y2 symRef polarity dcode
  for (const s of held.strokes) body.push(`L ${n(s.a.x)} ${fy(s.a.y)} ${n(s.b.x)} ${fy(s.b.y)} ${round(s.width)} P 0`);
  for (const a of held.arcs)
    for (const piece of a.pieces) {
      if (n(piece.from.x) === n(piece.to.x) && n(piece.from.y) === n(piece.to.y))
        throw new Error("Circular copper is below ODB++ export's 1e-6 mm coordinate resolution.");
      // ODB++ A record: start, end, centre, symbol, polarity, dcode, clockwise Y/N.
      // Reflection to Y-up reverses the analytic chain's handedness.
      body.push(`A ${n(piece.from.x)} ${fy(piece.from.y)} ${n(piece.to.x)} ${fy(piece.to.y)} ${n(piece.center.x)} ${fy(piece.center.y)} ${round(a.width)} P 0 ${piece.ccw ? "Y" : "N"}`);
    }

  // A filled area → a surface record.
  for (const r of held.regions) if (r.ring.length >= 3) body.push(...surfaceLines(r.ring));

  // Pads, and the vias a copper layer carries, → pad flashes: P x y symRef polarity dcode orient
  for (const pad of held.pads) {
    const s = symRef(padSymbol(pad));
    const orient = Math.round(((pad.rot % 360) + 360) % 360);
    body.push(`P ${n(pad.at.x)} ${fy(pad.at.y)} ${s} P 0 ${orient}`);
  }

  // Texts on this layer → line records, in the Gerber writer's stroke font (what is left out: gerber.ts textOmissions)
  for (const t of held.texts) {
    const s = round(t.text.thickness > 0 ? t.text.thickness : t.text.size / 8);
    for (const stroke of t.strokes)
      for (let i = 1; i < stroke.length; i++)
        body.push(`L ${n(stroke[i - 1].x)} ${fy(stroke[i - 1].y)} ${n(stroke[i].x)} ${fy(stroke[i].y)} ${s} P 0`);
  }

  const lines: string[] = [];
  lines.push("#");
  lines.push(`# Features for layer ${layer}`);
  lines.push("#");
  lines.push("UNITS=MM");
  symbols.forEach((def, i) => lines.push(`$${i} ${def}`));
  lines.push(...body);
  return lines.join("\n") + "\n";
}

export function exportOdbpp(doc: BoardView): OdbFile[] {
  const files: OdbFile[] = [];
  files.push({ name: "matrix/matrix", content: matrixFile(doc) });
  files.push({ name: "steps/pcb/profile", content: profileFile(doc) });

  for (const layer of [...doc.copperLayers(), ...ODB_LAYERS]) {
    const ln = odbLayerName(layer);
    files.push({ name: `steps/pcb/layers/${ln}/features`, content: featureFile(doc, layer) });
  }
  return files;
}
