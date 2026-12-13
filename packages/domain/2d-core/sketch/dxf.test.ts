import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, type Sketch } from "./model.js";
import {
  insertArc,
  insertCircle,
  insertEllipse,
  insertLine,
  insertNurbs,
  insertPoint,
  insertSpline,
} from "./edit.js";
import { sketchToDxf } from "./dxf.js";
import { sampleSpline } from "../geometry/curves/spline.js";
import { evalNurbs } from "../geometry/curves/nurbs.js";

/**
 * The DXF writer, checked by READING THE FILE BACK — with a group-code parser and a de Boor evaluator
 * written here, from the DXF reference, rather than with the writer's own helpers. A test that asked
 * the writer what it meant would agree with it by construction.
 *
 * What is held: the R2000 skeleton a reader needs (sections in order, unique handles, `$HANDSEED`
 * above every one of them, every entity owned by `*Model_Space`); one entity per segment carrying its
 * sketch id; and that every entity IS the sketch's curve — the ARC's angles land on the arc's points,
 * the ELLIPSE's parameters on the elliptical arc's end points and its outline on the focal definition,
 * and each SPLINE, evaluated from its own knots and poles, passes through the samples the sketch draws.
 */

type Pair = [number, string];

function parse(dxf: string): Pair[] {
  const lines = dxf.split("\r\n");
  assert.equal(lines.pop(), "", "the file ends with a line break");
  assert.equal(lines.length % 2, 0, "group codes and values pair up");
  const out: Pair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i]);
    assert.ok(Number.isInteger(code), `line ${i + 1} is a group code: ${JSON.stringify(lines[i])}`);
    out.push([code, lines[i + 1]!]);
  }
  return out;
}

function section(pairs: Pair[], name: string): Pair[] {
  const start = pairs.findIndex(
    ([c, v], i) =>
      c === 0 && v === "SECTION" && pairs[i + 1]?.[0] === 2 && pairs[i + 1]?.[1] === name,
  );
  assert.ok(start >= 0, `a ${name} section`);
  const end = pairs.findIndex(([c, v], i) => i > start && c === 0 && v === "ENDSEC");
  return pairs.slice(start + 2, end);
}

interface Entity {
  type: string;
  pairs: Pair[];
  get(code: number): string | undefined;
  num(code: number): number;
  all(code: number): number[];
}

function records(pairs: Pair[]): Entity[] {
  const out: Entity[] = [];
  for (const p of pairs) {
    if (p[0] === 0) {
      const pr: Pair[] = [];
      out.push({
        type: p[1],
        pairs: pr,
        get: (c) => pr.find(([k]) => k === c)?.[1],
        num: (c) => Number(pr.find(([k]) => k === c)?.[1]),
        all: (c) => pr.filter(([k]) => k === c).map(([, v]) => Number(v)),
      });
    } else out[out.length - 1]!.pairs.push(p);
  }
  return out;
}

/** de Boor over a flat knot vector — from the definition, independent of `geometry/curves/nurbs.ts`. */
function deBoor(
  poles: { x: number; y: number }[],
  weights: number[],
  knots: number[],
  degree: number,
  t: number,
) {
  const n = poles.length;
  let k = degree;
  while (k < n - 1 && t >= knots[k + 1]!) k++;
  const d: number[][] = [];
  for (let j = 0; j <= degree; j++) {
    const w = weights[k - degree + j]!;
    const p = poles[k - degree + j]!;
    d.push([p.x * w, p.y * w, w]);
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const den = knots[i + degree - r + 1]! - knots[i]!;
      const a = den === 0 ? 0 : (t - knots[i]!) / den;
      d[j] = d[j]!.map((v, m) => (1 - a) * d[j - 1]![m]! + a * v);
    }
  }
  const [x, y, w] = d[degree]!;
  return { x: x! / w!, y: y! / w! };
}

function splineOf(e: Entity) {
  const degree = e.num(71);
  const knots = e.all(40);
  const xs = e.all(10);
  const ys = e.all(20);
  const poles = xs.map((x, i) => ({ x, y: ys[i]! }));
  const w = e.all(41);
  assert.equal(knots.length, e.num(72), "72 counts the knots");
  assert.equal(poles.length, e.num(73), "73 counts the control points");
  assert.equal(knots.length, poles.length + degree + 1, "knots = poles + degree + 1");
  const weights = w.length ? w : poles.map(() => 1);
  const lo = knots[degree]!;
  const hi = knots[poles.length]!;
  return {
    degree,
    knots,
    poles,
    weights,
    lo,
    hi,
    at: (t: number) => deBoor(poles, weights, knots, degree, t),
  };
}

const close = (
  a: { x: number; y: number },
  b: { x: number; y: number },
  what: string,
  tol = 1e-7,
) =>
  assert.ok(
    Math.hypot(a.x - b.x, a.y - b.y) < tol,
    `${what}: (${a.x}, ${a.y}) vs (${b.x}, ${b.y})`,
  );

function everything(): { s: Sketch; ids: Record<string, string> } {
  const s = emptySketch();
  const P = (x: number, y: number) => insertPoint(s, x, y);
  const ids: Record<string, string> = {};
  ids.line = insertLine(s, P(0, 0), P(40, 0), "line");
  ids.circle = insertCircle(s, P(30, 10), 5, "circle");
  ids.arc = insertArc(s, P(10, 10), P(15, 10), P(10, 15), 5, "arc");
  ids.ellipse = insertEllipse(s, P(60, 20), 8, 3, Math.PI / 6, "ellipse");
  const ec = P(60, -20);
  const ef = insertPoint(s, 60 + Math.sqrt(64 - 9), -20);
  s.segments.ellipseArc = {
    id: "ellipseArc",
    type: "ellipseArc",
    center: ec,
    focus: ef,
    minorRadius: 3,
    start: P(52, -20),
    end: P(60, -17),
  };
  s.segmentOrder.push("ellipseArc");
  ids.cr = insertSpline(s, [P(0, 30), P(10, 40), P(20, 28), P(30, 36)], false, "cr");
  ids.crClosed = insertSpline(s, [P(0, 60), P(10, 70), P(20, 60), P(10, 52)], true, "crClosed");
  ids.nurbs = insertNurbs(
    s,
    [P(40, 40), P(45, 55), P(55, 55), P(60, 40), P(70, 45)],
    { degree: 3, weights: [1, 2, 0.5, 1, 1] },
    false,
    "nurbs",
  );
  ids.periodic = insertNurbs(
    s,
    [P(80, 0), P(90, 10), P(80, 20), P(70, 10)],
    { degree: 2, periodic: true },
    true,
    "periodic",
  );
  ids.construction = insertLine(s, P(0, 0), P(40, 20), "construction");
  s.segments.construction!.construction = true;
  ids.projected = insertLine(s, P(0, -5), P(40, -5), "projected");
  (s.segments.projected as { from?: string }).from = "edge-1";
  s.constraints.d = {
    id: "d",
    kind: "distance",
    entities: [s.pointOrder[0]!, s.pointOrder[1]!],
    value: 40,
  };
  s.constraints.h = { id: "h", kind: "horizontal", entities: ["line"] };
  s.constraintOrder.push("d", "h");
  return { s, ids };
}

test("an R2000 skeleton a reader can open: sections in order, unique handles, $HANDSEED above them all", () => {
  const { s } = everything();
  const { dxf } = sketchToDxf(s);
  const pairs = parse(dxf);
  const sections = pairs
    .filter(([c], i) => c === 2 && pairs[i - 1]?.[1] === "SECTION")
    .map(([, v]) => v);
  assert.deepEqual(sections, ["HEADER", "CLASSES", "TABLES", "BLOCKS", "ENTITIES", "OBJECTS"]);
  assert.deepEqual(pairs[pairs.length - 1], [0, "EOF"]);

  const header = section(pairs, "HEADER");
  const hv = (name: string) => header[header.findIndex(([c, v]) => c === 9 && v === name) + 1]?.[1];
  assert.equal(hv("$ACADVER"), "AC1015");
  assert.equal(hv("$INSUNITS"), "4", "millimetres");

  const handles = pairs
    .filter(([c], i) => (c === 5 || c === 105) && pairs[i - 1]?.[0] !== 9)
    .map(([, v]) => parseInt(v, 16));
  assert.equal(new Set(handles).size, handles.length, "every handle is unique");
  assert.ok(
    parseInt(hv("$HANDSEED")!, 16) > Math.max(...handles),
    "$HANDSEED is above every handle used",
  );

  const tables = records(section(pairs, "TABLES"));
  const tableNames = tables.filter((r) => r.type === "TABLE").map((r) => r.get(2));
  assert.deepEqual(tableNames, [
    "VPORT",
    "LTYPE",
    "LAYER",
    "STYLE",
    "VIEW",
    "UCS",
    "APPID",
    "DIMSTYLE",
    "BLOCK_RECORD",
  ]);
  const layers = tables.filter((r) => r.type === "LAYER");
  assert.deepEqual(
    layers.map((l) => l.get(2)),
    ["0", "PROFILE", "CONSTRUCTION", "PROJECTED"],
  );
  assert.equal(
    layers.find((l) => l.get(2) === "CONSTRUCTION")!.get(6),
    "DASHED",
    "construction is dashed",
  );
  assert.ok(
    tables.some((r) => r.type === "APPID" && r.get(2) === "COMMANDAGI"),
    "the XDATA application is registered",
  );
  const model = tables.find((r) => r.type === "BLOCK_RECORD" && r.get(2) === "*Model_Space")!;

  for (const e of records(section(pairs, "ENTITIES"))) {
    assert.equal(e.get(330), model.get(5), `${e.type} is owned by *Model_Space`);
    assert.equal(e.get(100), "AcDbEntity");
  }
  // Numbers are plain decimals: no exponent, no NaN, no -0.
  for (const [c, v] of pairs) {
    if ((c >= 10 && c <= 59) || (c >= 210 && c <= 239))
      assert.match(v, /^-?\d+(\.\d+)?$/, `group ${c} = ${v}`);
  }
});

test("one entity per segment, in order, each naming its segment and on its layer", () => {
  const { s } = everything();
  const { dxf, entities, degradations } = sketchToDxf(s);
  const ents = records(section(parse(dxf), "ENTITIES"));
  assert.equal(entities, s.segmentOrder.length);
  assert.deepEqual(
    ents.map((e) => e.type),
    [
      "LINE",
      "CIRCLE",
      "ARC",
      "ELLIPSE",
      "ELLIPSE",
      "SPLINE",
      "SPLINE",
      "SPLINE",
      "SPLINE",
      "LINE",
      "LINE",
    ],
  );
  assert.deepEqual(
    ents.map((e) => e.get(1000)),
    s.segmentOrder,
    "XDATA carries the sketch id",
  );
  assert.deepEqual(
    ents.map((e) => e.get(1001)),
    s.segmentOrder.map(() => "COMMANDAGI"),
  );
  assert.deepEqual(
    ents.map((e) => e.get(8)),
    [...s.segmentOrder.slice(0, 9).map(() => "PROFILE"), "CONSTRUCTION", "PROJECTED"],
  );
  assert.deepEqual(
    degradations.map((d) => [d.code, d.severity]),
    [["dxf-constraints-not-exported", "info"]],
    "the constraints are said not to travel, and nothing else is lost",
  );
  assert.match(degradations[0]!.detail, /^2 constraint/);
});

test("the writing product names the XDATA application: VibeCAD's studio files its ids under VIBECAD", () => {
  const { s } = everything();
  const pairs = parse(sketchToDxf(s, { application: "VibeCAD" }).dxf);
  const apps = records(section(pairs, "TABLES")).filter((r) => r.type === "APPID").map((r) => r.get(2));
  assert.deepEqual(apps, ["ACAD", "VIBECAD"]);
  assert.ok(records(section(pairs, "ENTITIES")).every((e) => e.get(1001) === "VIBECAD"));
  assert.ok(!sketchToDxf(s, { application: "VibeCAD" }).dxf.includes("COMMANDAGI"));
});

test("the entities ARE the sketch's curves", () => {
  const { s } = everything();
  const ents = records(section(parse(sketchToDxf(s).dxf), "ENTITIES"));
  const by = (id: string) => ents.find((e) => e.get(1000) === id)!;
  const P = (id: string) => s.points[id]!;

  const line = by("line");
  close({ x: line.num(10), y: line.num(20) }, { x: 0, y: 0 }, "LINE start");
  close({ x: line.num(11), y: line.num(21) }, { x: 40, y: 0 }, "LINE end");

  const circle = by("circle");
  assert.deepEqual([circle.num(10), circle.num(20), circle.num(40)], [30, 10, 5]);

  // ARC: CCW from 50 to 51 (degrees) on radius 40, and those angles land on the arc's own points.
  const arc = by("arc");
  const a = s.segments.arc as Extract<Sketch["segments"][string], { type: "arc" }>;
  const rad = (d: number) => (d * Math.PI) / 180;
  const on = (d: number) => ({
    x: arc.num(10) + arc.num(40) * Math.cos(rad(d)),
    y: arc.num(20) + arc.num(40) * Math.sin(rad(d)),
  });
  close(on(arc.num(50)), P(a.start), "ARC start angle");
  close(on(arc.num(51)), P(a.end), "ARC end angle");

  // ELLIPSE, full: every point on it satisfies the FOCAL definition, |X-F1| + |X-F2| = 2a, with the focus
  // the sketch stores. Evaluated from the DXF fields alone: centre 10, major axis 11, ratio 40, Z normal.
  const ellipseAt = (e: Entity, t: number) => {
    const mx = e.num(11);
    const my = e.num(21);
    const r = e.num(40);
    return {
      x: e.num(10) + mx * Math.cos(t) - my * r * Math.sin(t),
      y: e.num(20) + my * Math.cos(t) + mx * r * Math.sin(t),
    };
  };
  const el = by("ellipse");
  const es = s.segments.ellipse as { center: string; focus: string; minorRadius: number };
  const c = P(es.center);
  const f1 = P(es.focus);
  const f2 = { x: 2 * c.x - f1.x, y: 2 * c.y - f1.y };
  const major = Math.sqrt(Math.hypot(f1.x - c.x, f1.y - c.y) ** 2 + es.minorRadius ** 2);
  assert.equal(el.num(41), 0);
  assert.ok(Math.abs(el.num(42) - 2 * Math.PI) < 1e-9, "a full ellipse runs 0 → 2π");
  for (let i = 0; i < 12; i++) {
    const X = ellipseAt(el, (i / 12) * 2 * Math.PI);
    const sum = Math.hypot(X.x - f1.x, X.y - f1.y) + Math.hypot(X.x - f2.x, X.y - f2.y);
    assert.ok(Math.abs(sum - 2 * major) < 1e-7, `focal sum at ${i}: ${sum} vs ${2 * major}`);
  }
  // ELLIPSE, arc: the start and end PARAMETERS (not polar angles) land on the arc's end points.
  const ea = by("ellipseArc");
  const eas = s.segments.ellipseArc as { start: string; end: string };
  close(ellipseAt(ea, ea.num(41)), P(eas.start), "elliptical arc start parameter");
  close(ellipseAt(ea, ea.num(42)), P(eas.end), "elliptical arc end parameter");
  assert.ok(ea.num(42) > ea.num(41), "the arc runs CCW, start → end");

  // SPLINE from the Catmull-Rom interpolant: the SAME curve, sample for sample. `sampleSpline` takes 16
  // samples per span at t = j/16, and span i of the DXF curve is the knot interval [i, i + 1].
  for (const id of ["cr", "crClosed"]) {
    const seg = s.segments[id] as { points: string[]; closed?: boolean };
    const samples = sampleSpline(seg.points.map(P), seg.closed);
    const sp = splineOf(by(id));
    assert.equal(sp.degree, 3);
    assert.equal(sp.hi - sp.lo, (samples.length - 1) / 16, `${id}: one knot interval per span`);
    samples.forEach((p, k) => close(sp.at(sp.lo + k / 16), p, `${id} sample ${k}`, 1e-9));
    assert.equal(by(id).num(70) & 1, seg.closed ? 1 : 0, `${id}: closed flag`);
  }

  // SPLINE from a true NURBS — rational and clamped, then periodic — against `evalNurbs`.
  for (const id of ["nurbs", "periodic"]) {
    const seg = s.segments[id] as { points: string[]; nurbs: Parameters<typeof evalNurbs>[1] };
    const sp = splineOf(by(id));
    assert.equal(sp.degree, seg.nurbs.degree);
    const flags = by(id).num(70);
    assert.equal(!!(flags & 4), id === "nurbs", `${id}: rational flag`);
    assert.equal(!!(flags & 2), id === "periodic", `${id}: periodic flag`);
    for (let i = 0; i <= 40; i++) {
      const u = i / 40;
      close(
        sp.at(sp.lo + (sp.hi - sp.lo) * u),
        evalNurbs(seg.points.map(P), seg.nurbs, u),
        `${id} at ${u}`,
        1e-9,
      );
    }
  }
});

test("polyline mode: LWPOLYLINE everywhere, exact bulges for arcs and circles, flattened curves reported", () => {
  const { s } = everything();
  const { dxf, degradations } = sketchToDxf(s, { curves: "polyline" });
  const ents = records(section(parse(dxf), "ENTITIES"));
  assert.ok(
    ents.every((e) => e.type === "LWPOLYLINE"),
    "nothing but LWPOLYLINE",
  );
  const by = (id: string) => ents.find((e) => e.get(1000) === id)!;

  const circle = by("circle");
  assert.equal(circle.num(90), 2);
  assert.equal(circle.num(70) & 1, 1, "closed");
  assert.deepEqual(circle.all(42), [1, 1], "two half-circle bulges");
  assert.deepEqual(
    [circle.all(10), circle.all(20)],
    [
      [35, 25],
      [10, 10],
    ],
  );

  // A bulge is tan(sweep / 4); a quarter arc is tan(π/8), and its sagitta point is on the circle.
  const arc = by("arc");
  const b = arc.all(42)[0]!;
  assert.ok(Math.abs(b - Math.tan(Math.PI / 8)) < 1e-9, `quarter-arc bulge ${b}`);
  const [xa, xb] = arc.all(10);
  const [ya, yb] = arc.all(20);
  const chordMid = { x: (xa! + xb!) / 2, y: (ya! + yb!) / 2 };
  const half = Math.hypot(xb! - xa!, yb! - ya!) / 2;
  // A positive bulge runs CCW, so the centre is LEFT of the chord and the apex is RIGHT of it.
  const nx = (yb! - ya!) / (2 * half);
  const ny = -(xb! - xa!) / (2 * half);
  const sag = { x: chordMid.x + nx * b * half, y: chordMid.y + ny * b * half };
  assert.ok(
    Math.abs(Math.hypot(sag.x - 10, sag.y - 10) - 5) < 1e-9,
    "the bulge's apex is on the arc's circle",
  );

  const flattened = degradations.filter((d) => d.code === "dxf-curve-flattened");
  assert.deepEqual(flattened.map((d) => d.nodeId).sort(), [
    "cr",
    "crClosed",
    "ellipse",
    "ellipseArc",
    "nurbs",
    "periodic",
  ]);
  assert.ok(flattened.every((d) => d.severity === "approximation"));
  assert.equal(by("ellipse").num(70) & 1, 1, "a full ellipse is a closed polyline");
  assert.equal(by("ellipse").num(90), 64, "the drawing's 64 samples, without the repeated first");
});

test("construction can be left out; a segment naming a missing point is dropped and says so", () => {
  const { s } = everything();
  const ents = records(section(parse(sketchToDxf(s, { construction: false }).dxf), "ENTITIES"));
  assert.ok(!ents.some((e) => e.get(1000) === "construction"));
  assert.equal(ents.length, s.segmentOrder.length - 1);

  const broken = emptySketch();
  insertLine(broken, insertPoint(broken, 0, 0), "nowhere", "bad");
  const out = sketchToDxf(broken, { unit: "in" });
  assert.equal(out.entities, 0);
  assert.deepEqual(
    out.degradations.map((d) => [d.code, d.nodeId, d.severity]),
    [["sketch-segment-unresolved", "bad", "dropped"]],
  );
  const header = section(parse(out.dxf), "HEADER");
  assert.equal(
    header[header.findIndex(([c, v]) => c === 9 && v === "$INSUNITS") + 1]![1],
    "1",
    "inches",
  );
});
