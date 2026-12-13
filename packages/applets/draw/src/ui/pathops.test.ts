// The path operations against the real polygon kernel: areas and outlines a person can check by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import type { SubPath, Vec2 } from "../types.js";
import { anchorsOf, cutShapes, cutStroke, flatten, hitsShape, moveAnchor, offsetPath, pathfinder, polylineSubpath, simplifyPath, splitPieces, strokeRegion, type PathShape } from "./pathops.js";

const kernel = registerClipperKernel(builtinGeometryOperators());
const square = (x: number, y: number, s: number): PathShape[] => [
  { subpaths: [polylineSubpath([{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }])] },
];
const circle = (cx: number, cy: number, r: number, n = 400): PathShape[] => [
  {
    subpaths: [
      polylineSubpath(Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((i / n) * 2 * Math.PI), y: cy + r * Math.sin((i / n) * 2 * Math.PI) }))),
    ],
  },
];
/** Signed areas summed: holes count negative when the kernel winds them the other way. */
const area = (subs: SubPath[]) =>
  Math.abs(
    subs.reduce((t, sp) => {
      const p = flatten(sp, 0.01);
      let a = 0;
      for (let i = 0; i < p.length; i++) {
        const q = p[i]!, r = p[(i + 1) % p.length]!;
        a += q.x * r.y - r.x * q.y;
      }
      return t + a / 2;
    }, 0),
  );
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} (expected ${b} ± ${tol})`);

test("pathfinder on two overlapping squares: unite, minus front, intersect, exclude", () => {
  const back = square(0, 0, 100), front = square(50, 50, 100);
  near(area(pathfinder(kernel, "unite", [back, front])), 17500, 1, "unite");
  near(area(pathfinder(kernel, "minusFront", [back, front])), 7500, 1, "minus front");
  near(area(pathfinder(kernel, "intersect", [back, front])), 2500, 1, "intersect");
  near(area(pathfinder(kernel, "exclude", [back, front])), 15000, 1, "exclude");
  // A square cut by a square is straight lines only, with its six corners kept.
  const cut = pathfinder(kernel, "minusFront", [back, front]);
  assert.equal(cut.length, 1);
  assert.equal(cut[0]!.segs.length, 6);
  assert.ok(cut[0]!.segs.every((s) => !s.c1 && !s.c2), "no curve where the outline is straight");
});

test("a circle minus a circle is a crescent of few smooth curves, within the fit tolerance", () => {
  const out = pathfinder(kernel, "minusFront", [circle(100, 100, 80), circle(140, 80, 70)]);
  assert.equal(out.length, 1);
  assert.ok(out[0]!.segs.length < 20, `${out[0]!.segs.length} segments`);
  assert.ok(out[0]!.segs.some((s) => s.c1 && s.c2));
  const exact = pathfinder(kernel, "minusFront", [circle(100, 100, 80, 2000), circle(140, 80, 70, 2000)]);
  near(area(out), area(exact), area(exact) * 0.01, "area");
});

test("offset path grows a square by its distance on every side, and shrinks it", () => {
  const grown = offsetPath(kernel, square(0, 0, 100), 10, "miter");
  near(area(grown), 120 * 120, 1, "outset");
  const pts = flatten(grown[0]!);
  near(Math.min(...pts.map((p) => p.x)), -10, 0.01, "left edge");
  near(area(offsetPath(kernel, square(0, 0, 100), -10)), 80 * 80, 1, "inset");
});

test("simplify keeps a hand-drawn circle's shape with far fewer anchors", () => {
  const wobbly: Vec2[] = Array.from({ length: 240 }, (_, i) => {
    const a = (i / 240) * 2 * Math.PI, r = 100 + Math.sin(i * 7) * 0.4;
    return { x: 200 + r * Math.cos(a), y: 200 + r * Math.sin(a) };
  });
  const before: SubPath[] = [polylineSubpath(wobbly)];
  const after = simplifyPath(before, 1.5);
  assert.ok(after[0]!.segs.length <= 8, `${after[0]!.segs.length} segments`);
  near(area(after), Math.PI * 100 * 100, Math.PI * 100 * 100 * 0.01, "area");
});

test("moving an anchor of a closed path moves its handles; moving a handle moves only it", () => {
  const sp: SubPath = {
    start: { x: 0, y: 0 },
    segs: [
      { c1: { x: 10, y: -10 }, c2: { x: 40, y: -10 }, to: { x: 50, y: 0 } },
      { c1: { x: 40, y: 10 }, c2: { x: 10, y: 10 }, to: { x: 0, y: 0 } },
    ],
    closed: true,
  };
  assert.equal(anchorsOf([sp]).length, 2, "the start is one anchor though the path returns to it");
  const moved = moveAnchor([sp], 0, 0, "anchor", { x: 5, y: 5 })[0]!;
  assert.deepEqual(moved.start, { x: 5, y: 5 });
  assert.deepEqual(moved.segs[1]!.to, { x: 5, y: 5 }, "the closing segment ends on the moved start");
  assert.deepEqual(moved.segs[0]!.c1, { x: 15, y: -5 });
  assert.deepEqual(moved.segs[1]!.c2, { x: 15, y: 15 });
  const handle = moveAnchor([sp], 0, 1, "out", { x: 0, y: 5 })[0]!;
  assert.deepEqual(handle.segs[1]!.c1, { x: 40, y: 15 });
  assert.deepEqual(handle.segs[0]!.to, { x: 50, y: 0 });
});

test("the eraser cuts a band out of a filled square, and misses what it does not cross", () => {
  const band = strokeRegion(kernel, [{ x: -20, y: 50 }, { x: 120, y: 50 }], 10);
  const cut = cutShapes(kernel, square(0, 0, 100), band);
  assert.ok(cut);
  near(area(cut!), 100 * 100 - 100 * 10, 2, "area left");
  assert.equal(splitPieces(cut!).length, 2, "two pieces");
  assert.equal(cutShapes(kernel, square(200, 200, 50), band), null);
});

/** The anchors of a piece, start first. */
const ends = (sp: SubPath) => [sp.start, ...sp.segs.map((g) => g.to)];
const at = (p: Vec2, q: Vec2, tol: number, what: string) => assert.ok(Math.hypot(p.x - q.x, p.y - q.y) <= tol, `${what}: (${p.x}, ${p.y}) is not (${q.x}, ${q.y})`);

test("the eraser cuts a line in two where its stroke crosses it, and misses a line it does not cross", () => {
  const line: PathShape[] = [{ subpaths: [polylineSubpath([{ x: 0, y: 50 }, { x: 200, y: 50 }], false)] }];
  const across = strokeRegion(kernel, [{ x: 100, y: 0 }, { x: 100, y: 100 }], 20);
  const pieces = cutStroke(line, across)!;
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((p) => !p.closed && p.segs.length === 1 && !p.segs[0]!.c1));
  at(pieces[0]!.start, { x: 0, y: 50 }, 1e-9, "the first piece starts where the line does");
  at(pieces[0]!.segs[0]!.to, { x: 90, y: 50 }, 1e-3, "and ends at the eraser's left edge");
  at(pieces[1]!.start, { x: 110, y: 50 }, 1e-3, "the second starts at its right edge");
  at(pieces[1]!.segs[0]!.to, { x: 200, y: 50 }, 1e-9, "and ends where the line does");
  assert.equal(cutStroke(line, strokeRegion(kernel, [{ x: 300, y: 0 }, { x: 300, y: 100 }], 20)), null);
  // Over one end: one piece is left, the line shortened.
  const end = cutStroke(line, strokeRegion(kernel, [{ x: 200, y: 0 }, { x: 200, y: 100 }], 20))!;
  assert.equal(end.length, 1);
  at(end[0]!.segs[0]!.to, { x: 190, y: 50 }, 1e-3, "the shortened end");
  // Over all of it: nothing is left.
  assert.deepEqual(cutStroke(line, strokeRegion(kernel, [{ x: -20, y: 50 }, { x: 220, y: 50 }], 20)), []);
});

test("the eraser cuts a Bézier into two Béziers that lie on the curve it was", () => {
  const p0 = { x: 0, y: 0 }, c1 = { x: 0, y: 120 }, c2 = { x: 200, y: 120 }, p3 = { x: 200, y: 0 };
  const curve: PathShape[] = [{ subpaths: [{ start: p0, segs: [{ c1, c2, to: p3 }], closed: false }] }];
  const pieces = cutStroke(curve, strokeRegion(kernel, [{ x: 100, y: -50 }, { x: 100, y: 200 }], 20))!;
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((p) => p.segs.length === 1 && p.segs[0]!.c1 && p.segs[0]!.c2), "each piece is still a curve");
  near(pieces[0]!.segs[0]!.to.x, 90, 1e-3, "the left piece ends at the eraser's edge");
  near(pieces[1]!.start.x, 110, 1e-3, "the right piece starts at its other edge");
  // Every point of each piece is on the original curve (the split is exact, not refitted).
  const B = (t: number, a: number, b: number, c: number, d: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
  const original = Array.from({ length: 20001 }, (_, i) => ({ x: B(i / 20000, p0.x, c1.x, c2.x, p3.x), y: B(i / 20000, p0.y, c1.y, c2.y, p3.y) }));
  for (const piece of pieces)
    for (const p of flatten(piece, 0.05)) {
      const d = Math.min(...original.map((q) => Math.hypot(p.x - q.x, p.y - q.y)));
      assert.ok(d < 0.05, `(${p.x}, ${p.y}) is ${d} px off the curve`);
    }
});

test("the eraser cuts a path that crosses itself by where the path runs, not where it crosses", () => {
  // A bow tie drawn in one stroke: its first and last segments cross at (50, 50).
  const bow: PathShape[] = [{ subpaths: [polylineSubpath([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }], false)] }];
  // A band across the middle crosses the path three times: four pieces.
  const band = cutStroke(bow, strokeRegion(kernel, [{ x: -20, y: 50 }, { x: 120, y: 50 }], 10))!;
  assert.equal(band.length, 4);
  assert.deepEqual(band.map((p) => p.segs.length), [1, 2, 2, 1]);
  at(band[1]!.segs[0]!.to, { x: 100, y: 100 }, 1e-9, "the second piece keeps the corner at (100, 100)");
  // A dab on the crossing cuts both strands there: three pieces, and the middle one runs round the far corners.
  const dab = cutStroke(bow, strokeRegion(kernel, [{ x: 49, y: 50 }, { x: 51, y: 50 }], 8))!;
  assert.equal(dab.length, 3);
  assert.deepEqual(ends(dab[1]!).slice(1, 3), [{ x: 100, y: 100 }, { x: 100, y: 0 }]);
  at(dab[0]!.start, { x: 0, y: 0 }, 1e-9, "the first piece starts at the path's start");
  at(dab[2]!.segs.at(-1)!.to, { x: 0, y: 100 }, 1e-9, "the last piece ends at the path's end");
});

test("the eraser opens an unfilled closed outline: the piece through its start stays one", () => {
  const outline: PathShape[] = [{ subpaths: [polylineSubpath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }])] }];
  const pieces = cutStroke(outline, strokeRegion(kernel, [{ x: -20, y: 50 }, { x: 120, y: 50 }], 10))!;
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((p) => !p.closed));
  // The top piece runs from the left side, through the start (0, 0), round to the right side.
  const top = pieces.find((p) => ends(p).some((q) => q.x === 0 && q.y === 0))!;
  assert.deepEqual(ends(top).slice(1, 3), [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
});

test("a click inside a crescent's hollow misses it; on its body or its edge hits", () => {
  const [crescent] = [pathfinder(kernel, "minusFront", [circle(100, 100, 80), circle(140, 80, 70)])];
  const shape = { subpaths: crescent, fill: { kind: "solid" } };
  assert.equal(hitsShape(shape, { x: 140, y: 80 }, 2), false);
  assert.equal(hitsShape(shape, { x: 40, y: 120 }, 2), true);
  const line = { subpaths: [polylineSubpath([{ x: 0, y: 0 }, { x: 100, y: 0 }], false)], stroke: { width: 4, paint: { kind: "solid" } } };
  assert.equal(hitsShape(line, { x: 50, y: 3 }, 2), true);
  assert.equal(hitsShape(line, { x: 50, y: 8 }, 2), false);
});

test("a ring with a hole is one piece; two rings apart are two", () => {
  const ring = pathfinder(kernel, "minusFront", [square(0, 0, 100), square(25, 25, 50)]);
  assert.equal(ring.length, 2, "an outline and its hole");
  assert.equal(splitPieces(ring).length, 1);
  assert.equal(splitPieces([...ring, ...pathfinder(kernel, "unite", [square(200, 0, 10), square(205, 0, 10)])]).length, 2);
});

// ── anchor edits ──
import { anchorsInPolygon, anchorsInRect, averageAnchors, convertAnchor, cutAt, deleteAnchor, dragAnchorHandles, insertAnchor, isSmooth, joinPaths, joinTwo, nearestOnPath } from "./pathops.js";

const curve: SubPath = { start: { x: 0, y: 0 }, segs: [{ c1: { x: 0, y: 100 }, c2: { x: 200, y: 100 }, to: { x: 200, y: 0 } }, { to: { x: 300, y: 0 } }], closed: false };
const onOutline = (subs: SubPath[], pts: Vec2[], tol: number) => {
  for (const p of pts) assert.ok((nearestOnPath(subs, p)?.dist ?? Infinity) < tol, `(${p.x}, ${p.y}) is on the outline`);
};

test("add anchor keeps the outline; delete takes the anchor out; a line stays a line", () => {
  const before = flatten(curve, 0.05);
  const hit = nearestOnPath([curve], { x: 100, y: 80 })!;
  assert.equal(hit.seg, 0);
  near(hit.at.x, 100, 0.01, "nearest x");
  const added = insertAnchor([curve], 0, hit.seg, hit.t);
  assert.equal(anchorsOf(added).length, 4);
  onOutline(added, before, 0.05);
  onOutline([curve], flatten(added[0]!, 0.05), 0.05);
  const onLine = insertAnchor([curve], 0, 1, 0.5);
  assert.deepEqual(onLine[0]!.segs.slice(1), [{ to: { x: 250, y: 0 } }, { to: { x: 300, y: 0 } }]);
  assert.equal(anchorsOf(deleteAnchor(added, 0, 1)).length, 3);
  // A path left with one anchor is gone.
  assert.equal(deleteAnchor(deleteAnchor([curve], 0, 0), 0, 0).length, 0);
});

test("the anchor point tool: a corner becomes smooth with collinear handles, and back; a drag pulls symmetric handles", () => {
  const sq = square(0, 0, 100)[0]!.subpaths as SubPath[];
  assert.equal(isSmooth(sq, 0, 1), false);
  const smooth = convertAnchor(sq, 0, 1);
  const a = anchorsOf(smooth)[1]!;
  assert.ok(a.in && a.out && isSmooth(smooth, 0, 1));
  const u = { x: a.out!.x - a.at.x, y: a.out!.y - a.at.y }, v = { x: a.at.x - a.in!.x, y: a.at.y - a.in!.y };
  near(u.x * v.y - u.y * v.x, 0, 1e-6, "collinear");
  assert.equal(anchorsOf(convertAnchor(smooth, 0, 1))[1]!.out, undefined);
  const pulled = anchorsOf(dragAnchorHandles(sq, 0, 2, { x: 130, y: 100 }))[2]!;
  assert.deepEqual([pulled.out, pulled.in], [{ x: 130, y: 100 }, { x: 70, y: 100 }]);
});

test("scissors open a closed path at the cut and split an open one in two; join and average put them back", () => {
  const sq = square(0, 0, 100)[0]!.subpaths as SubPath[];
  const opened = cutAt(sq, 0, { seg: 0, t: 0.5 });
  assert.equal(opened.length, 1);
  assert.equal(opened[0]!.closed, false);
  assert.deepEqual([opened[0]!.start, opened[0]!.segs.at(-1)!.to], [{ x: 50, y: 0 }, { x: 50, y: 0 }]);
  const closedAgain = joinPaths(opened);
  assert.equal(closedAgain[0]!.closed, true);
  near(area(closedAgain), 10000, 0.01, "closed area");
  const two = cutAt([curve], 0, { index: 1 });
  assert.equal(two.length, 2);
  assert.deepEqual(cutAt([curve], 0, { index: 0 }), [curve]);
  const back = joinPaths(two);
  assert.equal(back.length, 1);
  assert.equal(anchorsOf(back).length, 3);
  const joined = joinTwo({ start: { x: 0, y: 0 }, segs: [{ to: { x: 10, y: 0 } }] }, { start: { x: 30, y: 0 }, segs: [{ to: { x: 20, y: 0 } }] });
  assert.deepEqual(anchorsOf([joined]).map((a) => a.at.x), [0, 10, 20, 30]);
  // Horizontal lines them up on one horizontal line; vertical on one vertical line.
  const avg = averageAnchors(sq, [{ sub: 0, index: 1 }, { sub: 0, index: 2 }], "horizontal");
  assert.deepEqual(anchorsOf(avg).slice(1, 3).map((a) => a.at), [{ x: 100, y: 50 }, { x: 100, y: 50 }]);
  const vert = averageAnchors(sq, [{ sub: 0, index: 0 }, { sub: 0, index: 1 }], "vertical");
  assert.deepEqual(anchorsOf(vert).slice(0, 2).map((a) => a.at), [{ x: 50, y: 0 }, { x: 50, y: 0 }]);
  const mid = averageAnchors(sq, [{ sub: 0, index: 0 }, { sub: 0, index: 2 }]);
  assert.deepEqual([anchorsOf(mid)[0]!.at, anchorsOf(mid)[2]!.at], [{ x: 50, y: 50 }, { x: 50, y: 50 }]);
});

test("a marquee and a lasso pick the anchors inside them", () => {
  const sq = square(0, 0, 100)[0]!.subpaths as SubPath[];
  assert.deepEqual(anchorsInRect(sq, { x: 50, y: -10, w: 60, h: 120 }), [{ sub: 0, index: 1 }, { sub: 0, index: 2 }]);
  assert.deepEqual(anchorsInPolygon(sq, [{ x: -10, y: -10 }, { x: 130, y: -10 }, { x: -10, y: 130 }]), [{ sub: 0, index: 0 }, { sub: 0, index: 1 }, { sub: 0, index: 3 }]);
});
