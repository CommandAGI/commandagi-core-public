/**
 * FAMILY 1 — polyline, spline, nurbs. The flattening bound is checked TWO-SIDED against the curve's own
 * evaluator (dense samples of `sampleSpline` / `evalNurbs`), and the NURBS span extraction is held to a
 * closed form that is not this code: the exact rational circle, whose every chain vertex must lie on it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { type Vec2, distanceToSegment } from "../2d/geometry.js";
import { evaluateGeometry, type GeometryResult } from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { chainLength, chainVertices, points, type Chain } from "./values.js";
import { catmullRomSpans, sampleSpline } from "./curves/spline.js";
import {
  circleAsNurbs,
  evalNurbs,
  nurbsBezierSpans,
  periodicUniformKnots,
  type NurbsSpec,
} from "./curves/nurbs.js";

const R = builtinGeometryOperators();

function run(op: string, pts: readonly Vec2[], params: Record<string, unknown> = {}): GeometryResult {
  return evaluateGeometry(R, op, params, points(pts), { dim: "0D", vertexCount: pts.length }, PORTABLE_ONLY);
}
function chain(op: string, pts: readonly Vec2[], params: Record<string, unknown> = {}): Chain {
  const out = run(op, pts, params);
  assert.equal(out.kind, "value", JSON.stringify(out));
  return (out as { value: { chain: Chain } }).value.chain;
}
const code = (r: GeometryResult): string => (r as { code: string }).code;

/** Distance from p to the nearest segment of a polyline (closed adds the wrap). */
function distToPolyline(p: Vec2, poly: readonly Vec2[], closed: boolean): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i + 1 < n + (closed ? 1 : 0); i++) {
    best = Math.min(best, distanceToSegment(p, poly[i]!, poly[(i + 1) % n]!));
  }
  return best;
}

function bezier(c: readonly Vec2[], t: number): Vec2 {
  let row = [...c];
  while (row.length > 1) {
    row = row.slice(1).map((q, i) => ({ x: row[i]!.x + t * (q.x - row[i]!.x), y: row[i]!.y + t * (q.y - row[i]!.y) }));
  }
  return row[0]!;
}
function rationalBezier(c: readonly Vec2[], w: readonly number[], t: number): Vec2 {
  const hx = bezier(c.map((p, i) => ({ x: p.x * w[i]!, y: p.y * w[i]! })), t);
  const hw = bezier(w.map((x) => ({ x, y: 0 })), t).x;
  return { x: hx.x / hw, y: hx.y / hw };
}

const ZIG: Vec2[] = [
  { x: 0, y: 0 },
  { x: 3, y: 4 },
  { x: 7, y: -1 },
  { x: 10, y: 2 },
  { x: 11, y: 8 },
];

/* ── polyline ────────────────────────────────────────────────────────────────────────────────────── */

test("polyline is the unconstrained chain: one straight segment per consecutive pair, exact length", () => {
  const open = chain("polyline", ZIG);
  assert.equal(open.closed, false);
  assert.equal(open.segments.length, 4);
  assert.ok(open.segments.every((s) => s.kind === "line"));
  assert.deepEqual(chainVertices(open), ZIG);
  // 5 + √41 + √18 + √37, summed independently of chainLength.
  const expected = 5 + Math.sqrt(41) + Math.sqrt(18) + Math.sqrt(37);
  assert.ok(Math.abs(chainLength(open) - expected) < 1e-12);

  const closed = chain("polyline", ZIG, { closed: true });
  assert.equal(closed.closed, true);
  assert.equal(closed.segments.length, 5, "a closed polyline carries its own closing segment");
  assert.deepEqual(closed.segments[4]!.to, ZIG[0]);
});

test("polyline refuses what would make a segment with no direction, and says which", () => {
  assert.equal(code(run("polyline", [{ x: 0, y: 0 }])), "too-few-points");
  assert.equal(code(run("polyline", ZIG.slice(0, 2), { closed: true })), "too-few-points");
  const dup = run("polyline", [ZIG[0]!, ZIG[1]!, ZIG[1]!, ZIG[2]!]);
  assert.equal(code(dup), "coincident-points");
  assert.match((dup as { detail: string }).detail, /points 1 and 2/);
  const repeat = run("polyline", [...ZIG, ZIG[0]!], { closed: true });
  assert.equal(code(repeat), "coincident-points");
  assert.match((repeat as { detail: string }).detail, /closes itself/);
  assert.equal(code(run("polyline", [{ x: 0, y: 0 }, { x: NaN, y: 1 }])), "points-not-finite");
  assert.equal(code(run("polyline", ZIG, { closed: "yes" })), "invalid-parameter");
});

/* ── spline ──────────────────────────────────────────────────────────────────────────────────────── */

test("catmullRomSpans is the SAME curve sampleSpline draws — to 1e-12, open and closed", () => {
  for (const closed of [false, true]) {
    const perSeg = 16;
    const samples = sampleSpline(ZIG, closed, perSeg);
    const spans = catmullRomSpans(ZIG, closed);
    for (let i = 0; i < spans.length; i++) {
      for (let j = 0; j < perSeg; j++) {
        const a = bezier(spans[i]!, j / perSeg);
        const b = samples[i * perSeg + j]!;
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-12, `closed=${closed} span ${i} sample ${j}`);
      }
    }
  }
});

for (const tolerance of [0.1, 0.01, 0.001]) {
  test(`spline stays within its tolerance ${tolerance} of the true curve, both ways, and its vertices are ON it`, () => {
    for (const closed of [false, true]) {
      const c = chain("spline", ZIG, { closed, tolerance });
      const flat = chainVertices(c);
      if (closed) flat.pop();
      // Curve → chain: dense samples of the evaluator the sketch uses.
      for (const p of sampleSpline(ZIG, closed, 400)) {
        const d = distToPolyline(p, flat, closed);
        assert.ok(d <= tolerance + 1e-12, `closed=${closed}: curve point ${d} from the chain`);
      }
      // Chain → curve: every vertex is a subdivision point, so it lies on the curve — to the dense
      // reference's own chord error (~1e-6 at 2000 samples a span), a hundredth of the tolerance.
      const dense = sampleSpline(ZIG, closed, 2000);
      for (const v of flat) assert.ok(distToPolyline(v, dense, false) < tolerance / 100);
    }
  });
}

test("a tighter spline tolerance costs vertices, and a closed spline closes without repeating its start", () => {
  const coarse = chain("spline", ZIG, { tolerance: 0.1 }).segments.length;
  const fine = chain("spline", ZIG, { tolerance: 0.001 }).segments.length;
  assert.ok(fine > coarse * 2, `${fine} vs ${coarse}`);
  const loop = chain("spline", ZIG, { closed: true });
  const v = chainVertices(loop);
  assert.deepEqual(v[0], v[v.length - 1], "the closing SEGMENT returns to the start");
  assert.notDeepEqual(v[v.length - 2], v[0], "…and there is no zero-length segment before it");
});

test("spline refuses a bad tolerance, and a tolerance floating point cannot resolve", () => {
  assert.equal(code(run("spline", ZIG, { tolerance: 0 })), "invalid-parameter");
  assert.equal(code(run("spline", ZIG, { tolerance: -1 })), "invalid-parameter");
  assert.equal(code(run("spline", ZIG, { tolerance: 1e-300 })), "tolerance-unreachable");
  assert.equal(code(run("spline", ZIG.slice(0, 2), { closed: true })), "too-few-points");
});

/* ── nurbs ───────────────────────────────────────────────────────────────────────────────────────── */

test("nurbsBezierSpans is the SAME curve evalNurbs evaluates — clamped uniform, rational, to 1e-12", () => {
  const spec: NurbsSpec = { degree: 3, weights: [1, 2, 0.5, 1, 3, 1] };
  const poles: Vec2[] = [...ZIG, { x: 14, y: 3 }];
  const spans = nurbsBezierSpans(poles, spec);
  // 6 poles, degree 3, clamped uniform → 3 equal knot spans over [0, 1].
  assert.equal(spans.length, 3);
  for (let i = 0; i < spans.length; i++) {
    for (let j = 0; j <= 20; j++) {
      const t = j / 20;
      const a = rationalBezier(spans[i]!.poles, spans[i]!.weights, t);
      const b = evalNurbs(poles, spec, (i + t) / spans.length);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-12, `span ${i} t=${t}`);
    }
  }
});

test("the exact rational circle flattens to vertices ON the circle, chords within tolerance", () => {
  const { poles, nurbs } = circleAsNurbs({ x: 3, y: -2 }, 5);
  for (const tolerance of [0.05, 0.001]) {
    const c = chain("nurbs", poles, { spec: nurbs, tolerance });
    assert.equal(c.closed, false, "a clamped circle spec is an open curve that happens to meet itself");
    const v = chainVertices(c);
    for (const p of v) assert.ok(Math.abs(Math.hypot(p.x - 3, p.y + 2) - 5) < 1e-12, "a vertex off the true circle");
    for (const s of c.segments) {
      const mid = { x: (s.from.x + s.to.x) / 2, y: (s.from.y + s.to.y) / 2 };
      assert.ok(5 - Math.hypot(mid.x - 3, mid.y + 2) <= tolerance + 1e-12, "a chord's sagitta past the tolerance");
    }
    // Inscribed, so strictly short of 2πr, and by no more than the sagitta budget allows.
    const len = chainLength(c);
    assert.ok(len < 10 * Math.PI && len > 10 * Math.PI * (1 - tolerance), `${len}`);
  }
});

test("a periodic NURBS becomes a CLOSED chain that stays within tolerance of evalNurbs", () => {
  const poles: Vec2[] = [
    { x: 0, y: 0 },
    { x: 4, y: -1 },
    { x: 8, y: 2 },
    { x: 7, y: 7 },
    { x: 2, y: 8 },
    { x: -2, y: 4 },
  ];
  const spec: NurbsSpec = { degree: 3, periodic: true, ...periodicUniformKnots(poles.length, 3) };
  const tolerance = 0.01;
  const c = chain("nurbs", poles, { spec, tolerance });
  assert.equal(c.closed, true);
  const flat = chainVertices(c);
  flat.pop();
  for (let j = 0; j <= 600; j++) {
    const p = evalNurbs(poles, spec, j / 600);
    assert.ok(distToPolyline(p, flat, true) <= tolerance + 1e-12);
  }
});

test("nurbs refuses an invalid spec with the rule it breaks, never a best-effort curve", () => {
  const bad = run("nurbs", ZIG.slice(0, 3), { spec: { degree: 5 } });
  assert.equal(code(bad), "invalid-nurbs");
  assert.match((bad as { detail: string }).detail, /at least 6 control points/);
  assert.equal(code(run("nurbs", ZIG, { spec: { degree: 3, weights: [1, 1, -1, 1, 1] } })), "invalid-nurbs");
  assert.equal(code(run("nurbs", ZIG, {})), "invalid-parameter");
});
