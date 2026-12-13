/**
 * INSERT A DXF OR AN SVG INTO THE SKETCH BEING EDITED.
 *
 * The reading is `@commandagi/2d-core/sketch`'s (`dxfToSketch`, `svgToSketch`: exact curves, units, shared
 * ends). What is here is the merge: the drawing's entities get ids of their own so they never meet an id
 * the sketch has, and the drawing may be placed with its middle at a point of the sketch. What the reader
 * assumed or could not read becomes one plain sentence for the person who inserted it.
 */
import { dxfToSketch, newSketchId, sketchSegmentSamples, svgToSketch, type DrawingImport } from "@commandagi/2d-core/sketch";
import type { Sketch, SketchSegment } from "@commandagi/3d-core/sketch/types";

export type DrawingFormat = "dxf" | "svg";

/** A drawing's file into `sketch` (mutated). `at`: where the middle of the drawing's bounding box goes. */
export function insertDrawingIntoSketch(sketch: Sketch, text: string, format: DrawingFormat, at?: [number, number]): { added: number; note: string | null } {
  const read: DrawingImport = format === "dxf" ? dxfToSketch(text) : svgToSketch(text);
  const src = read.sketch;
  let dx = 0;
  let dy = 0;
  if (at) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of src.segmentOrder)
      for (const p of sketchSegmentSamples(src, id)) {
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
      }
    if (Number.isFinite(x0)) {
      dx = at[0] - (x0 + x1) / 2;
      dy = at[1] - (y0 + y1) / 2;
    }
  }
  const fresh = (prefix: string, taken: Record<string, unknown>) => {
    let id = newSketchId(`${prefix}_${format}`);
    while (taken[id]) id = newSketchId(`${prefix}_${format}`);
    return id;
  };
  const pointId = new Map<string, string>();
  for (const id of src.pointOrder) {
    const p = src.points[id]!;
    const nid = fresh("pt", sketch.points);
    pointId.set(id, nid);
    sketch.points[nid] = { id: nid, x: p.x + dx, y: p.y + dy, ...(p.fixed ? { fixed: true } : {}) };
    sketch.pointOrder.push(nid);
  }
  const P = (id: string) => pointId.get(id)!;
  for (const id of src.segmentOrder) {
    const s = src.segments[id]!;
    const nid = fresh("seg", sketch.segments);
    const c = s.construction ? { construction: true } : {};
    let seg: SketchSegment;
    switch (s.type) {
      case "line":
        seg = { id: nid, type: "line", a: P(s.a), b: P(s.b), ...c };
        break;
      case "circle":
        seg = { id: nid, type: "circle", center: P(s.center), radius: s.radius, ...c };
        break;
      case "arc":
        seg = { id: nid, type: "arc", center: P(s.center), start: P(s.start), end: P(s.end), radius: s.radius, ...c };
        break;
      case "ellipse":
        seg = { id: nid, type: "ellipse", center: P(s.center), focus: P(s.focus), minorRadius: s.minorRadius, ...c };
        break;
      case "ellipseArc":
        seg = { id: nid, type: "ellipseArc", center: P(s.center), focus: P(s.focus), minorRadius: s.minorRadius, start: P(s.start), end: P(s.end), ...c };
        break;
      case "spline":
        seg = { id: nid, type: "spline", points: s.points.map(P), ...(s.closed ? { closed: true } : {}), ...(s.nurbs ? { nurbs: s.nurbs } : {}), ...c };
        break;
    }
    sketch.segments[nid] = seg;
    sketch.segmentOrder.push(nid);
  }
  const parts: string[] = [];
  if (read.units.assumed) parts.push(`The file names no unit, so it was read as ${read.units.from === "px" ? "CSS pixels at 96 per inch" : "millimetres"}`);
  if (read.skipped.length) {
    const kinds = [...new Set(read.skipped.map((s) => s.entity))];
    parts.push(`${read.skipped.length} ${read.skipped.length === 1 ? "entity was" : "entities were"} not read (${kinds.join(", ")}: ${read.skipped[0]!.reason})`);
  }
  parts.push(...read.notes);
  return { added: read.segments, note: parts.length ? `${parts.join(". ").replace(/\.$/, "")}.` : null };
}
