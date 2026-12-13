import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, sketchProblems, type Sketch } from "./model.js";
import { insertArc, insertCircle, insertEllipse, insertLine, insertNurbs, insertPoint, insertSpline } from "./edit.js";
import { sketchToDxf } from "./dxf.js";
import { dxfToSketch, svgToSketch } from "./import.js";
import { closedRegions } from "./regions.js";
import { sketchSegmentSamples } from "./scene.js";
import { ellipseFrame } from "../geometry/curves/ellipse.js";
import { evalNurbs } from "../geometry/curves/nurbs.js";

/**
 * The readers, held three ways: a sketch written by `sketchToDxf` comes back as the same curves (every
 * segment kind, to 1e-6); an SVG of known shapes comes back at its declared size; and what comes back is a
 * well-formed sketch whose closed outline is a region.
 */

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const closeTo = (p: { x: number; y: number }, q: { x: number; y: number }, tol = 1e-6) =>
  assert.ok(near(p.x, q.x, tol) && near(p.y, q.y, tol), `(${p.x}, ${p.y}) is not (${q.x}, ${q.y})`);

/** Every kind a sketch has, with shared ends: a closed outline of a line, an arc, a line and a NURBS. */
function everyKind(): Sketch {
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 40, 0);
  const c = insertPoint(s, 40, 20);
  const d = insertPoint(s, 0, 20);
  insertLine(s, a, b);
  const ac = insertPoint(s, 40, 10);
  insertArc(s, ac, b, c, 10);
  insertLine(s, c, d);
  const m1 = insertPoint(s, -8, 15);
  const m2 = insertPoint(s, -8, 5);
  insertNurbs(s, [d, m1, m2, a], { degree: 3, weights: [1, 0.7, 1.3, 1] });
  insertCircle(s, insertPoint(s, 20, 10), 4);
  insertEllipse(s, insertPoint(s, 70, 10), 12, 5, 0.4);
  // An elliptical arc: centre, focus, and two ends on the ellipse.
  const ec = insertPoint(s, 70, 50);
  const ef = insertPoint(s, 70 + Math.sqrt(12 ** 2 - 5 ** 2), 50);
  const st = insertPoint(s, 82, 50);
  const en = insertPoint(s, 70, 55);
  const ea = "ea";
  s.segments[ea] = { id: ea, type: "ellipseArc", center: ec, focus: ef, minorRadius: 5, start: st, end: en };
  s.segmentOrder.push(ea);
  const sp = [insertPoint(s, 0, 40), insertPoint(s, 10, 48), insertPoint(s, 20, 42), insertPoint(s, 30, 50)];
  insertSpline(s, sp, false);
  return s;
}

test("a sketch written by sketchToDxf reads back as the same curves", () => {
  const original = everyKind();
  const { dxf } = sketchToDxf(original);
  const read = dxfToSketch(dxf);
  assert.deepEqual(read.skipped, []);
  assert.deepEqual(read.units, { from: "mm", assumed: false });
  assert.deepEqual(sketchProblems(read.sketch), []);
  assert.equal(read.segments, original.segmentOrder.length);
  const P = (s: Sketch, id: string) => s.points[id]!;
  for (let k = 0; k < original.segmentOrder.length; k++) {
    const o = original.segments[original.segmentOrder[k]!]!;
    const r = read.sketch.segments[read.sketch.segmentOrder[k]!]!;
    switch (o.type) {
      case "line":
      case "circle":
      case "arc":
        assert.equal(r.type, o.type);
        // Same samples, point for point: the drawn curve.
        sketchSegmentSamples(original, o.id).forEach((p, i) => closeTo(p, sketchSegmentSamples(read.sketch, r.id)[i]!));
        if (o.type === "circle" && r.type === "circle") assert.ok(near(o.radius, r.radius));
        break;
      case "ellipse":
      case "ellipseArc": {
        assert.equal(r.type, o.type);
        const fo = ellipseFrame(P(original, o.center), P(original, o.focus), o.minorRadius);
        assert.ok(r.type === "ellipse" || r.type === "ellipseArc");
        const fr = ellipseFrame(P(read.sketch, r.center), P(read.sketch, r.focus), r.minorRadius);
        assert.ok(near(fo.a, fr.a) && near(fo.b, fr.b) && near(Math.cos(2 * fo.rotation), Math.cos(2 * fr.rotation)));
        closeTo(fo.center, fr.center);
        if (o.type === "ellipseArc" && r.type === "ellipseArc") {
          closeTo(P(original, o.start), P(read.sketch, r.start));
          closeTo(P(original, o.end), P(read.sketch, r.end));
        }
        break;
      }
      case "spline": {
        assert.equal(r.type, "spline");
        assert.ok(r.type === "spline" && r.nurbs);
        const poles = r.points.map((id) => P(read.sketch, id));
        if (o.nurbs) {
          const op = o.points.map((id) => P(original, id));
          for (let i = 0; i <= 20; i++) closeTo(evalNurbs(op, o.nurbs, i / 20), evalNurbs(poles, r.nurbs!, i / 20));
        } else {
          // The Catmull-Rom interpolant as Béziers: through every point at each knot, and the same curve between.
          const op = o.points.map((id) => P(original, id));
          const spans = op.length - 1;
          for (let k2 = 0; k2 <= spans; k2++) closeTo(evalNurbs(poles, r.nurbs!, k2 / spans), op[k2]!);
          // Between: each span's middle is (−p0 + 9 p1 + 9 p2 − p3) / 16, the Catmull-Rom curve at t = 1/2.
          const get = (i: number) => op[Math.max(0, Math.min(spans, i))]!;
          for (let k2 = 0; k2 < spans; k2++) {
            const [p0, p1, p2, p3] = [get(k2 - 1), get(k2), get(k2 + 1), get(k2 + 2)];
            const mid = { x: (-p0.x + 9 * p1.x + 9 * p2.x - p3.x) / 16, y: (-p0.y + 9 * p1.y + 9 * p2.y - p3.y) / 16 };
            closeTo(evalNurbs(poles, r.nurbs!, (k2 + 0.5) / spans), mid);
          }
        }
        break;
      }
    }
  }
  // The closed outline (line, arc, line, NURBS) shares its ends, so it is a region.
  assert.ok(closedRegions(read.sketch).length >= 1);
});

test("$INSUNITS scales into the sketch's unit; none is millimetres, said", () => {
  const s = emptySketch();
  insertLine(s, insertPoint(s, 0, 0), insertPoint(s, 2, 0));
  const inch = dxfToSketch(sketchToDxf(s, { unit: "in" }).dxf);
  assert.deepEqual(inch.units, { from: "in", assumed: false });
  const pts = inch.sketch.pointOrder.map((id) => inch.sketch.points[id]!.x);
  assert.deepEqual(pts, [0, 50.8]);
  const kept = dxfToSketch(sketchToDxf(s, { unit: "in" }).dxf, { unit: "in" }).sketch;
  assert.deepEqual(kept.pointOrder.map((id) => kept.points[id]!.x), [0, 2]);
  const unitless = dxfToSketch(sketchToDxf(s, { unit: "unitless" }).dxf);
  assert.deepEqual(unitless.units, { from: "mm", assumed: true });
});

/** A DXF as another program writes it: a minimal R12 file, a bulged closed polyline, a block and text. */
const R12 = [
  "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
  "0", "SECTION", "2", "BLOCKS",
  "0", "BLOCK", "2", "HOLE", "10", "0", "20", "0",
  "0", "CIRCLE", "8", "0", "10", "0", "20", "0", "40", "2",
  "0", "ENDBLK",
  "0", "ENDSEC",
  "0", "SECTION", "2", "ENTITIES",
  // A 60 × 30 plate with a semicircular right end: a bulge of 1 is a half circle.
  "0", "POLYLINE", "8", "0", "66", "1", "70", "1",
  "0", "VERTEX", "8", "0", "10", "0", "20", "0",
  "0", "VERTEX", "8", "0", "10", "45", "20", "0", "42", "1",
  "0", "VERTEX", "8", "0", "10", "45", "20", "30",
  "0", "VERTEX", "8", "0", "10", "0", "20", "30",
  "0", "SEQEND",
  "0", "INSERT", "8", "0", "2", "HOLE", "10", "10", "20", "15", "41", "1.5", "42", "1.5",
  "0", "TEXT", "8", "0", "10", "0", "20", "0", "40", "3", "1", "A",
  "0", "ENDSEC", "0", "EOF",
].join("\n");

test("a polyline's bulge is the exact arc, a block is placed, and text is listed as skipped", () => {
  const r = dxfToSketch(R12);
  assert.deepEqual(sketchProblems(r.sketch), []);
  assert.deepEqual(r.skipped, [{ entity: "TEXT", reason: "not a curve of a sketch" }]);
  const arc = Object.values(r.sketch.segments).find((s) => s.type === "arc");
  assert.ok(arc && arc.type === "arc");
  closeTo(r.sketch.points[arc.center]!, { x: 45, y: 15 });
  assert.ok(near(arc.radius, 15));
  // Counter-clockwise from (45, 0) to (45, 30): the half to the right.
  closeTo(r.sketch.points[arc.start]!, { x: 45, y: 0 });
  const circle = Object.values(r.sketch.segments).find((s) => s.type === "circle");
  assert.ok(circle && circle.type === "circle");
  assert.ok(near(circle.radius, 3));
  closeTo(r.sketch.points[circle.center]!, { x: 10, y: 15 });
  // The plate with its hole: the outline is one region (the hole another, as an island).
  assert.equal(closedRegions(r.sketch).length, 1);
  assert.equal(r.sketch.pointOrder.length, 4 + 1 + 1, "four shared corners, the arc's centre and the hole's");
});

/** As Inkscape saves a drawing in millimetres: a rounded rectangle, a circle, and a path of arcs and curves. */
const INKSCAPE = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg width="100mm" height="60mm" viewBox="0 0 100 60" version="1.1" id="svg1"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg">
  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" inkscape:document-units="mm" />
  <defs id="defs1"><rect id="hidden" width="5" height="5" /></defs>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1" transform="translate(5,5)">
    <rect style="fill:none;stroke:#000000;stroke-width:0.26" id="rect1" width="40" height="20" x="0" y="0" ry="4" />
    <circle style="fill:none;stroke:#000000" id="path1" cx="60" cy="10" r="6" />
    <path style="fill:none;stroke:#000000" d="m 0,30 h 30 a 10,10 0 0 1 10,10 c 0,5 -10,10 -20,10 q -20,0 -20,-10 z" id="path2" />
    <text x="0" y="55">label</text>
  </g>
</svg>`;

test("an Inkscape millimetre file: declared units, exact arcs, curves as NURBS, y up", () => {
  const r = svgToSketch(INKSCAPE);
  assert.deepEqual(r.units, { from: "mm", assumed: false });
  assert.deepEqual(sketchProblems(r.sketch), []);
  assert.deepEqual(r.skipped.map((s) => s.entity), ["<text>"]);
  const segs = r.sketch.segmentOrder.map((id) => r.sketch.segments[id]!);
  const kinds = segs.map((s) => s.type);
  // rect: 4 lines + 4 arcs; circle; path: line, arc, cubic, quadratic, closing line.
  assert.deepEqual(kinds, ["line", "arc", "line", "arc", "line", "arc", "line", "arc", "circle", "line", "arc", "spline", "spline", "line"]);
  const circle = segs[8]!;
  assert.ok(circle.type === "circle");
  assert.ok(near(circle.radius, 6));
  // (60 + 5, 10 + 5) in the drawing, y flipped about the 60 mm height.
  closeTo(r.sketch.points[circle.center]!, { x: 65, y: 45 });
  const corner = segs[1]!;
  assert.ok(corner.type === "arc" && near(corner.radius, 4));
  // The path's arc: a quarter of radius 10, centred at (35, 45) in the drawing → (35, 15) in the sketch.
  const quarter = segs[10]!;
  assert.ok(quarter.type === "arc" && near(quarter.radius, 10));
  closeTo(r.sketch.points[quarter.center]!, { x: 35, y: 15 });
  const quad = segs[12]!;
  assert.ok(quad.type === "spline" && quad.nurbs?.degree === 3);
  // The rounded rectangle and the path are each one closed region, and the circle a third.
  assert.equal(closedRegions(r.sketch).length, 3);
});

test("a px file without units is read at 96 dpi and says so; a transform with a skew makes an ellipse", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><g transform="matrix(1,0,0.5,1,0,0)"><circle cx="48" cy="48" r="24"/></g><polygon points="0,0 96,0 96,96"/></svg>`;
  const r = svgToSketch(svg);
  assert.deepEqual(r.units, { from: "px", assumed: true });
  assert.deepEqual(sketchProblems(r.sketch), []);
  const e = Object.values(r.sketch.segments).find((s) => s.type === "ellipse");
  assert.ok(e && e.type === "ellipse", "a skewed circle is an ellipse");
  // The ellipse lies inside the triangle: a hole of it, and an island of its own.
  assert.equal(closedRegions(r.sketch).length, 1);
  assert.equal(closedRegions(r.sketch, { islands: true }).length, 2);
  // 96 px is one inch: the triangle's legs are 25.4 mm.
  const xs = r.sketch.pointOrder.map((id) => r.sketch.points[id]!.x);
  assert.ok(near(Math.max(...xs), 25.4));
});

test("compact arc flags and a mirrored arc keep the arc's side", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20"><path d="M0 10a10 10 0 0110 -10"/></svg>`;
  const r = svgToSketch(svg);
  const arc = Object.values(r.sketch.segments).find((s) => s.type === "arc");
  assert.ok(arc && arc.type === "arc");
  // From (0,10) to (10,0) in the drawing with sweep 1 (clockwise on screen): centre (10,10) → (10,10) in the sketch.
  closeTo(r.sketch.points[arc.center]!, { x: 10, y: 10 });
  const mid = sketchSegmentSamples(r.sketch, arc.id);
  const m = mid[Math.floor(mid.length / 2)]!;
  assert.ok(m.x < 10 && m.y > 10, "the arc bulges to the upper left");
});
