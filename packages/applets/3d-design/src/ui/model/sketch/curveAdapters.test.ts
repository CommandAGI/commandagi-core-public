import { test } from "node:test";
import assert from "node:assert/strict";
import * as G from "@commandagi/2d-core/geometry/curves";
import type { Vec2 } from "../../kernel/geom";
import { circleAsNurbs, evalNurbs, sampleNurbs } from "./nurbs";
import { sampleSpline } from "./spline";
import {
  closestOnEllipse,
  ellipseFrame,
  ellipseParam,
  ellipsePoint,
  focusFor,
  sampleEllipse,
  sampleEllipseArc,
} from "./ellipse";

/**
 * The tuple adapters are ONLY a coordinate-shape conversion over `@commandagi/2d-core`'s curve math
 * (moved there 2026-09-11, S2 — the closed-form tests moved with it). So the claim tested here is
 * exact equality: every adapter returns bit-for-bit the numbers graphics returns for the same input.
 * A drift of one ulp would mean a second implementation had crept back in.
 */

const xy = (p: Vec2) => ({ x: p[0], y: p[1] });
const tup = (p: { x: number; y: number }): Vec2 => [p.x, p.y];

test("spline and NURBS adapters return graphics' numbers exactly", () => {
  const ctrl: Vec2[] = [
    [0, 0],
    [5, 10],
    [15, 10],
    [20, 0],
    [25, -10],
  ];
  assert.deepEqual(sampleSpline(ctrl, true, 8), G.sampleSpline(ctrl.map(xy), true, 8).map(tup));
  const spec = { degree: 3 };
  assert.deepEqual(sampleNurbs(ctrl, spec), G.sampleNurbs(ctrl.map(xy), spec).map(tup));
  assert.deepEqual(evalNurbs(ctrl, spec, 0.37), tup(G.evalNurbs(ctrl.map(xy), spec, 0.37)));
  const c = circleAsNurbs([3, -4], 17.5);
  const g = G.circleAsNurbs({ x: 3, y: -4 }, 17.5);
  assert.deepEqual(c.poles, g.poles.map(tup));
  assert.deepEqual(c.nurbs, g.nurbs);
});

test("ellipse adapters return graphics' numbers exactly, frame included", () => {
  const center: Vec2 = [-5, 4];
  const focus = focusFor(center, 20, 12, 0.4);
  assert.deepEqual(focus, tup(G.focusFor(xy(center), 20, 12, 0.4)));
  const f = ellipseFrame(center, focus, 12);
  const gf = G.ellipseFrame(xy(center), xy(focus), 12);
  assert.deepEqual(f, {
    center: tup(gf.center),
    majorDir: tup(gf.majorDir),
    minorDir: tup(gf.minorDir),
    a: gf.a,
    b: gf.b,
    rotation: gf.rotation,
  });
  const probe: Vec2 = [12, 9];
  assert.deepEqual(ellipsePoint(f, 1.1), tup(G.ellipsePoint(gf, 1.1)));
  assert.equal(ellipseParam(f, probe), G.ellipseParam(gf, xy(probe)));
  assert.deepEqual(sampleEllipse(f, 16), G.sampleEllipse(gf, 16).map(tup));
  const s = ellipsePoint(f, 0.2);
  const e = ellipsePoint(f, 2.1);
  assert.deepEqual(sampleEllipseArc(f, s, e, 8), G.sampleEllipseArc(gf, xy(s), xy(e), 8).map(tup));
  assert.deepEqual(closestOnEllipse(f, probe), tup(G.closestOnEllipse(gf, xy(probe))));
});
