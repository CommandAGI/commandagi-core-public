// @ts-nocheck — this writer follows the eda-x engine/render code beside it, whose proven code predates the monorepo's
// noUncheckedIndexedAccess; it is intentionally not type-rechecked here.
// IPC-2581 (revision C) export for a BoardView.
//
// Writes the board whole: the stackup, a package and a component per part, a logical net per electrical net, and one
// <LayerFeature> per fabrication layer — the copper with its tracks, arc tracks, pads and pours, each in the <Set> of
// the net it belongs to; the silkscreen, the mask and the paste with their pads (grown for that layer) and drawings;
// and the outline. A text is drawn as the strokes of the stroke font (`stroke-font.ts`), as KiCad's own exporter
// draws it, so a reader needs no font; the set names the string it is.
//
// What a layer holds is not decided here (`layer-shapes.ts`): the same reader serves ODB++ and these features, so the
// two files of a board draw one board. The frame is IPC-2581's: millimetres, X right, Y up — KiCad's Y is negated.
//
// It is structurally faithful to IPC-2581's nesting but is not checked against the schema; the tests read it back
// (`layer-outputs.test.ts`).
import type { BoardView } from "../model/board-view";
import { Pt, arcToPolyline } from "../core/geometry";
import { TECH_LAYERS } from "./gerber";
import { layerContent, type LayerText } from "./layer-shapes";

function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function num(n: number): string {
  return (Math.round(n * 1e6) / 1e6).toString();
}

/** IPC-2581 is Y up; KiCad's board is Y down. */
function fy(y: number): string {
  return num(-y);
}

function layerFunction(layer: string): string {
  if (layer.endsWith(".Cu")) return "CONDUCTOR";
  if (layer.endsWith(".SilkS")) return "SILKSCREEN";
  if (layer.endsWith(".Mask")) return "SOLDERMASK";
  if (layer.endsWith(".Paste")) return "SOLDERPASTE";
  if (layer === "Edge.Cuts") return "BOARD_OUTLINE";
  return "DOCUMENT";
}

function layerSide(layer: string, copper: readonly string[]): string {
  if (layer === "Edge.Cuts") return "ALL";
  if (layer.startsWith("F.")) return "TOP";
  if (layer.startsWith("B.")) return "BOTTOM";
  const i = copper.indexOf(layer);
  if (i < 0) return "INTERNAL";
  if (i === 0) return "TOP";
  if (i === copper.length - 1) return "BOTTOM";
  return "INTERNAL";
}

// Board outline as an ordered list of points, from Edge.Cuts graphics.
function boardOutline(doc: BoardView): Pt[] {
  const pts: Pt[] = [];
  for (const g of doc.graphics()) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "line") {
      pts.push(g.points[0], g.points[1]);
    } else if (g.kind === "arc") {
      pts.push(...arcToPolyline(g.points[0], g.points[1], g.points[2]));
    } else if (g.kind === "rect") {
      const [a, b] = g.points;
      pts.push({ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y });
    } else if (g.kind === "poly") {
      pts.push(...g.points);
    } else if (g.kind === "circle") {
      const [centre, rim] = g.points;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      const segs = 48;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * 2 * Math.PI;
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

function polygonXml(pts: Pt[], indent: string): string[] {
  if (pts.length === 0) return [];
  const lines: string[] = [];
  lines.push(`${indent}<Polygon>`);
  lines.push(`${indent}  <PolyBegin x="${num(pts[0].x)}" y="${fy(pts[0].y)}"/>`);
  for (let i = 1; i < pts.length; i++) lines.push(`${indent}  <PolyStepSegment x="${num(pts[i].x)}" y="${fy(pts[i].y)}"/>`);
  lines.push(`${indent}</Polygon>`);
  return lines;
}

/** The stroke a line width is drawn with, inline (a reader needs no dictionary entry). */
const lineDesc = (width: number, indent: string) => `${indent}<LineDesc lineWidth="${num(width > 0 ? width : 0.15)}" lineEnd="ROUND"/>`;

/** A pad's standard primitive: KiCad's own forms for a circle, an oval, a rectangle and a round rectangle. */
interface Primitive {
  id: string;
  xml: string;
}
class PrimitiveTable {
  readonly entries: Primitive[] = [];
  private byDef = new Map<string, Primitive>();
  of(pad: { shape: string; w: number; h: number; radius?: number }): Primitive {
    const kind = pad.shape === "circle" ? "CIRCLE" : pad.shape === "oval" ? "OVAL" : pad.radius ? "ROUNDRECT" : "RECT";
    const def = `${kind}:${num(pad.w)}:${num(pad.h)}:${num(pad.radius ?? 0)}`;
    const held = this.byDef.get(def);
    if (held) return held;
    const id = `${kind}_${this.entries.length + 1}`;
    const xml =
      kind === "CIRCLE"
        ? `<Circle diameter="${num(pad.w)}"/>`
        : kind === "OVAL"
          ? `<Oval width="${num(pad.w)}" height="${num(pad.h)}"/>`
          : kind === "ROUNDRECT"
            ? `<RectRound width="${num(pad.w)}" height="${num(pad.h)}" radius="${num(pad.radius)}" upperRight="true" upperLeft="true" lowerRight="true" lowerLeft="true"/>`
            : `<RectCenter width="${num(pad.w)}" height="${num(pad.h)}"/>`;
    const made = { id, xml };
    this.byDef.set(def, made);
    this.entries.push(made);
    return made;
  }
}

/**
 * ONE LAYER'S FEATURES. Copper items sit in the <Set> of their net; a layer's drawings sit in one graphic set; a
 * layer's pads in their own; and its texts in a TEXT set that names the string each draws.
 */
function layerFeature(doc: BoardView, layer: string, prims: PrimitiveTable): string[] {
  const held = layerContent(doc, layer);
  const copper = doc.copperLayers().includes(layer);
  const out: string[] = [];
  out.push(`        <LayerFeature layerRef="${esc(layer)}">`);

  const features = (items: string[], indent: string) =>
    items.length ? [`${indent}<Features>`, ...items, `${indent}</Features>`] : [];

  const strokeXml = (s: { a: Pt; b: Pt; width: number }, indent: string) => [
    `${indent}<Line startX="${num(s.a.x)}" startY="${fy(s.a.y)}" endX="${num(s.b.x)}" endY="${fy(s.b.y)}">`,
    lineDesc(s.width, `${indent}  `),
    `${indent}</Line>`,
  ];
  const arcXml = (a: { points: [Pt, Pt, Pt]; width: number }, indent: string) => {
    const pts = arcToPolyline(a.points[0], a.points[1], a.points[2]);
    if (pts.length < 2) return [];
    return [
      `${indent}<Polyline>`,
      `${indent}  <PolyBegin x="${num(pts[0].x)}" y="${fy(pts[0].y)}"/>`,
      ...pts.slice(1).map((p) => `${indent}  <PolyStepSegment x="${num(p.x)}" y="${fy(p.y)}"/>`),
      lineDesc(a.width, `${indent}  `),
      `${indent}</Polyline>`,
    ];
  };
  const regionXml = (r: { ring: Pt[] }, indent: string) =>
    polygonXml(r.ring, `${indent}  `).length ? [`${indent}<Contour>`, ...polygonXml(r.ring, `${indent}  `), `${indent}</Contour>`] : [];
  const padXml = (pad, indent: string) => {
    const prim = prims.of(pad);
    const lines = [`${indent}<Pad>`];
    lines.push(`${indent}  <Location x="${num(pad.at.x)}" y="${fy(pad.at.y)}"/>`);
    if (pad.rot) lines.push(`${indent}  <Xform rotation="${num(pad.rot)}"/>`);
    lines.push(`${indent}  <StandardPrimitiveRef id="${prim.id}"/>`);
    if (pad.ref) lines.push(`${indent}  <PinRef componentRef="${esc(pad.ref)}" pin="${esc(pad.pin ?? "")}"/>`);
    lines.push(`${indent}</Pad>`);
    return lines;
  };

  if (copper) {
    // Copper is grouped by its net, so a reader joins a track to the pads it reaches without a geometry test.
    const byNet = new Map<number, string[]>();
    const add = (net: number, xml: string[]) => byNet.set(net, [...(byNet.get(net) ?? []), ...xml]);
    for (const pad of held.pads) add(pad.net, padXml(pad, "              "));
    for (const s of held.strokes) add(s.net, strokeXml(s, "              "));
    for (const a of held.arcs) add(a.net, arcXml(a, "              "));
    for (const r of held.regions) add(r.net, regionXml(r, "              "));
    for (const [net, items] of byNet) {
      const name = net ? doc.netName(net) : "";
      out.push(name ? `          <Set net="${esc(name)}">` : `          <Set>`);
      out.push(...features(items, "            "));
      out.push(`          </Set>`);
    }
    // A text on copper is not copper: it is a marking, and its net is none.
    if (held.texts.length) {
      out.push(`          <Set geometryUsage="TEXT">`);
      out.push(...features(held.texts.flatMap((t) => textXml(t, "              ")), "            "));
      out.push(`          </Set>`);
    }
  } else {
    const drawings = [...held.strokes.flatMap((s) => strokeXml(s, "              ")), ...held.arcs.flatMap((a) => arcXml(a, "              "))];
    const regions = held.regions.flatMap((r) => regionXml(r, "              "));
    if (drawings.length || regions.length) {
      out.push(`          <Set geometryUsage="GRAPHIC">`);
      out.push(...features([...drawings, ...regions], "            "));
      out.push(`          </Set>`);
    }
    if (held.pads.length) {
      out.push(`          <Set>`);
      out.push(...features(held.pads.flatMap((pad) => padXml(pad, "              ")), "            "));
      out.push(`          </Set>`);
    }
    if (held.texts.length) {
      out.push(`          <Set geometryUsage="TEXT">`);
      out.push(...features(held.texts.flatMap((t) => textXml(t, "              ")), "            "));
      out.push(`          </Set>`);
    }
  }

  out.push(`        </LayerFeature>`);
  return out;

  /** A text as the strokes the font draws it with, and the string it is, so a reader can select it. */
  function textXml(t: LayerText, indent: string): string[] {
    const width = t.text.thickness > 0 ? t.text.thickness : t.text.size / 8;
    return [
      `${indent}<NonstandardAttribute name="TEXT" value="${esc(t.text.text)}" type="STRING"/>`,
      ...t.strokes.flatMap((stroke) =>
        stroke.length < 2
          ? []
          : [
              `${indent}<Polyline>`,
              `${indent}  <PolyBegin x="${num(stroke[0].x)}" y="${fy(stroke[0].y)}"/>`,
              ...stroke.slice(1).map((p) => `${indent}  <PolyStepSegment x="${num(p.x)}" y="${fy(p.y)}"/>`),
              lineDesc(width, `${indent}  `),
              `${indent}</Polyline>`,
            ],
      ),
    ];
  }
}

export function exportIpc2581(doc: BoardView): string {
  const copper = doc.copperLayers();
  const layers = [...copper, ...TECH_LAYERS];
  const nets = doc.nets();
  const footprints = doc.footprints();
  const outline = boardOutline(doc);
  const prims = new PrimitiveTable();
  // The dictionary is written before the step that names its entries, so gather them first.
  const layerXml = layers.map((layer) => layerFeature(doc, layer, prims));

  const L: string[] = [];
  L.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  L.push(`<IPC-2581 revision="C" xmlns="http://webstds.ipc.org/2581">`);

  // ---- Content ----
  L.push(`  <Content>`);
  L.push(`    <FunctionMode mode="ASSEMBLY"/>`);
  L.push(`    <StepRef name="pcb"/>`);
  for (const layer of layers) L.push(`    <LayerRef name="${esc(layer)}"/>`);
  L.push(`    <DictionaryStandard units="MILLIMETER">`);
  for (const prim of prims.entries) L.push(`      <EntryStandard id="${prim.id}">`, `        ${prim.xml}`, `      </EntryStandard>`);
  L.push(`    </DictionaryStandard>`);
  L.push(`  </Content>`);

  // ---- Bom (minimal) ----
  L.push(`  <Bom name="bom_pcb">`);
  L.push(`    <BomHeader assembly="pcb" revision="1"/>`);
  for (const fp of footprints) {
    L.push(
      `    <BomItem OEMDesignNumberRef="${esc(fp.value || fp.libId)}" quantity="1">` +
        `<RefDes name="${esc(fp.ref)}" packageRef="${esc(fp.libId)}"/></BomItem>`,
    );
  }
  L.push(`  </Bom>`);

  // ---- Ecad ----
  L.push(`  <Ecad name="kicad-viewer">`);
  L.push(`    <CadHeader units="MILLIMETER"/>`);
  L.push(`    <CadData>`);

  layers.forEach((layer) =>
    L.push(
      `      <Layer name="${esc(layer)}" layerFunction="${layerFunction(layer)}" side="${layerSide(layer, copper)}" polarity="POSITIVE"/>`,
    ),
  );

  // Stackup
  L.push(`      <Stackup overallThickness="${num(doc.thickness)}" tolPlus="0.1" tolMinus="0.1">`);
  L.push(`        <StackupGroup name="primary" thickness="${num(doc.thickness)}">`);
  copper.forEach((layer, i) => {
    L.push(`          <StackupLayer layerOrGroupRef="${esc(layer)}" thickness="0.035" sequence="${i + 1}"/>`);
  });
  L.push(`        </StackupGroup>`);
  L.push(`      </Stackup>`);

  L.push(`      <Step name="pcb">`);
  L.push(`        <Datum x="0" y="0"/>`);
  L.push(`        <Profile>`);
  L.push(...polygonXml(outline, "          "));
  L.push(`        </Profile>`);

  // Packages (one per footprint lib id, deduped)
  const seenPkg = new Set<string>();
  for (const fp of footprints) {
    if (seenPkg.has(fp.libId)) continue;
    seenPkg.add(fp.libId);
    L.push(`        <Package name="${esc(fp.libId)}" type="OTHER" pinOne="1" pinOneOrientation="OTHER">`);
    for (const pad of fp.pads) {
      L.push(
        `          <Pin number="${esc(pad.number)}" type="${esc(pad.padType)}">` +
          `<Location x="${num(pad.local.x)}" y="${num(pad.local.y)}"/></Pin>`,
      );
    }
    L.push(`        </Package>`);
  }

  // Components
  for (const fp of footprints) {
    L.push(
      `        <Component refDes="${esc(fp.ref)}" packageRef="${esc(fp.libId)}" layerRef="${esc(fp.layer)}" part="${esc(
        fp.value || fp.libId,
      )}">` +
        `<Location x="${num(fp.at.x)}" y="${fy(fp.at.y)}"/>` +
        `<Xform rotation="${num(fp.rot)}"/></Component>`,
    );
  }

  // Logical nets: gather pin refs per net code
  const netPins = new Map<number, { ref: string; pin: string }[]>();
  for (const fp of footprints) {
    for (const pad of fp.pads) {
      if (!pad.net) continue;
      const arr = netPins.get(pad.net);
      const entry = { ref: fp.ref, pin: pad.number };
      if (arr) arr.push(entry);
      else netPins.set(pad.net, [entry]);
    }
  }
  for (const [code, name] of nets) {
    if (code === 0) continue;
    const pins = netPins.get(code) || [];
    L.push(`        <LogicalNet name="${esc(name)}">`);
    for (const pin of pins) L.push(`          <PinRef componentRef="${esc(pin.ref)}" pin="${esc(pin.pin)}"/>`);
    L.push(`        </LogicalNet>`);
  }

  // The layers' features, in the order the layers are declared.
  layers.forEach((layer, i) => L.push(...layerXml[i]!));

  L.push(`      </Step>`);
  L.push(`    </CadData>`);
  L.push(`  </Ecad>`);
  L.push(`</IPC-2581>`);

  return L.join("\n");
}
