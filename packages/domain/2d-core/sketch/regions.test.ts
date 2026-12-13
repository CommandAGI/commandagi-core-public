import { test } from "node:test";
import assert from "node:assert/strict";
import { circleAsNurbs } from "../geometry/curves/nurbs.js";
import { emptySketch, type Sketch, type SketchSegment } from "./model.js";
import { splitSegmentAt } from "./ops.js";
import { ringArea } from "../geometry/measure.js";
import { closedRegions, profileEdgePolyline, regionAt, type ProfileLoop, type ProfileRegion } from "./regions.js";

/**
 * `closedRegions` against geometry whose answer is known without this code: a square with a round hole
 * has one region with one hole; an island inside that hole is a second region; an open or branched
 * chain encloses nothing. Areas are checked against the closed-form value, not against a previous run.
 */

function pt(s: Sketch, id: string, x: number, y: number): string {
  s.points[id] = { id, x, y };
  s.pointOrder.push(id);
  return id;
}
function seg(s: Sketch, g: SketchSegment): void {
  s.segments[g.id] = g;
  s.segmentOrder.push(g.id);
}
function square(s: Sketch, prefix: string, x0: number, y0: number, side: number): void {
  const ids = [
    pt(s, `${prefix}1`, x0, y0),
    pt(s, `${prefix}2`, x0 + side, y0),
    pt(s, `${prefix}3`, x0 + side, y0 + side),
    pt(s, `${prefix}4`, x0, y0 + side),
  ];
  ids.forEach((a, i) => seg(s, { id: `${prefix}l${i}`, type: "line", a, b: ids[(i + 1) % 4]! }));
}
function loopArea(loop: ProfileLoop): number {
  const poly = loop.flatMap((e) => profileEdgePolyline(e));
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a / 2);
}

test("a square with a circular hole is one region with one hole; an island in the hole is another", () => {
  const s = emptySketch();
  square(s, "o", 0, 0, 100);
  seg(s, { id: "hole", type: "circle", center: pt(s, "c", 50, 50), radius: 30 });
  square(s, "i", 45, 45, 10);
  const regions = closedRegions(s);
  assert.equal(regions.length, 2);
  const outer = regions.find((r) => r.outer.length === 4 && loopArea(r.outer) > 5000)!;
  assert.ok(outer, "the 100x100 square is a region");
  assert.equal(outer.holes.length, 1);
  assert.equal(outer.holes[0]![0]!.type, "circle");
  assert.ok(Math.abs(loopArea(outer.outer) - 10_000) < 1e-9);
  const island = regions.find((r) => r !== outer)!;
  assert.equal(island.holes.length, 0);
  assert.ok(Math.abs(loopArea(island.outer) - 100) < 1e-9);
});

test("with islands, each hole is a region of its own after the others, less what is nested in it", () => {
  const s = emptySketch();
  square(s, "o", 0, 0, 100);
  seg(s, { id: "hole", type: "circle", center: pt(s, "c", 50, 50), radius: 30 });
  square(s, "i", 45, 45, 10);
  const plain = closedRegions(s);
  const all = closedRegions(s, { islands: true });
  assert.equal(all.length, 3);
  assert.deepEqual(all.slice(0, plain.length), plain, "the regions without islands keep their indices");
  const disc = all[2]!;
  assert.equal(disc.outer[0]!.type, "circle", "the hole is the third region");
  assert.equal(disc.holes.length, 1, "the island inside the hole is the disc's hole");
  assert.ok(Math.abs(loopArea(disc.holes[0]!) - 100) < 1e-9);
});

test("an open chain and construction geometry enclose nothing; a spur is no edge of the loop it stands on", () => {
  const s = emptySketch();
  const a = pt(s, "a", 0, 0);
  const b = pt(s, "b", 10, 0);
  const c = pt(s, "c", 10, 10);
  seg(s, { id: "l1", type: "line", a, b });
  seg(s, { id: "l2", type: "line", a: b, b: c });
  assert.deepEqual(closedRegions(s), [], "open chain");
  seg(s, { id: "l3", type: "line", a: c, b: a });
  assert.equal(closedRegions(s).length, 1, "closing it makes a region");
  seg(s, { id: "spur", type: "line", a: b, b: pt(s, "d", 20, 0) });
  seg(s, { id: "inner", type: "line", a: c, b: pt(s, "e", 8, 4) });
  const [tri, ...rest] = closedRegions(s);
  assert.equal(rest.length, 0);
  assert.equal(tri!.ref, "l1+l2+l3", "the spur outside and the one inside are left out");
  assert.ok(Math.abs(loopArea(tri!.outer) - 50) < 1e-9);
  const t = emptySketch();
  seg(t, { id: "k", type: "circle", center: pt(t, "c", 0, 0), radius: 5, construction: true });
  assert.deepEqual(closedRegions(t), [], "construction circle");
});

test("a line + arc slot closes; the arc's polyline stays on its radius and ends at its end", () => {
  const s = emptySketch();
  // A D-shape: diameter from (-10,0) to (10,0), arc CCW from (10,0) through (0,10) back to (-10,0).
  const l = pt(s, "l", -10, 0);
  const r = pt(s, "r", 10, 0);
  seg(s, { id: "d", type: "line", a: l, b: r });
  seg(s, { id: "arc", type: "arc", center: pt(s, "c", 0, 0), start: r, end: l, radius: 10 });
  const [region] = closedRegions(s);
  assert.ok(region);
  const arc = region.outer.find((e) => e.type === "arc")!;
  const poly = profileEdgePolyline(arc);
  assert.equal(poly.length, 25);
  for (const p of poly) assert.ok(Math.abs(Math.hypot(p.x, p.y) - 10) < 1e-9);
  assert.ok(Math.abs(poly[24]!.x + 10) < 1e-9 && Math.abs(poly[24]!.y) < 1e-9);
  // Half a disc of radius 10, to within the 24-segment chord error.
  const area = loopArea(region.outer);
  assert.ok(Math.abs(area - Math.PI * 50) / (Math.PI * 50) < 0.01, `area ${area}`);
});

test("an exact NURBS circle is a loop whatever its closed flag says, and carries its poles", () => {
  const s = emptySketch();
  const { poles, nurbs } = circleAsNurbs({ x: 0, y: 0 }, 5);
  const ids = poles.map((p, i) => pt(s, `n${i}`, p.x, p.y));
  seg(s, { id: "sp", type: "spline", points: ids, nurbs });
  const [region] = closedRegions(s);
  assert.ok(region, "a clamped NURBS whose last pole repeats its first closes");
  const edge = region.outer[0]!;
  assert.equal(edge.type, "spline");
  if (edge.type !== "spline") return;
  assert.equal(edge.nurbs?.poles.length, poles.length);
  for (const p of edge.pts) assert.ok(Math.abs(Math.hypot(p.x, p.y) - 5) < 1e-9, "samples lie on the circle");
});

test("an ellipse is its own loop, with the frame its focus implies", () => {
  const s = emptySketch();
  // a = 5, b = 3 ⇒ c = 4: focus at (4, 0).
  seg(s, { id: "e", type: "ellipse", center: pt(s, "c", 0, 0), focus: pt(s, "f", 4, 0), minorRadius: 3 });
  const [region] = closedRegions(s);
  assert.ok(region);
  const e = region.outer[0]!;
  assert.equal(e.type, "ellipse");
  if (e.type !== "ellipse") return;
  assert.ok(Math.abs(e.frame.a - 5) < 1e-12 && Math.abs(e.frame.b - 3) < 1e-12);
  assert.ok(Math.abs(loopArea(region.outer) - Math.PI * 15) / (Math.PI * 15) < 0.01);
});

// bunker's gripper finger (g2__jaw_b__finger, jaw a beside it): a hub's half disc under a straight-sided outline, a bore
// and a small hole. A hole was dropped from the finger (and refused as "the inner wire takes no area" when the solver
// had moved the points) when the walk of the outline ran a segment from its end to its start: the loop's polygon took
// the wrong end of that line, lost a corner, and a hole near that corner lay outside the polygon and became a region of
// its own. Each side of the outline is stored backwards in turn, and the hole sits in each corner.
test("a hole nests in an outline whichever of its segments are stored backwards", () => {
  for (const backwards of ["", "right", "top", "left", "right top", "top left"]) {
    // Each hole inside the outline: one at 7,2 of radius 1.1 crossed the side x = 8, and a crossing now cuts.
    for (const [hx, hy] of [[6, 18], [-6, 18], [6.5, 2]] as const) {
      const s = emptySketch();
      const p = (id: string, x: number, y: number) => pt(s, id, x, y);
      seg(s, { id: "disc", type: "arc", center: p("c", 0, 0), start: p("p0", -8, 0), end: p("p1", 8, 0), radius: 8 });
      const up = (id: string, a: string, b: string) => seg(s, backwards.split(" ").includes(id) ? { id, type: "line", a: b, b: a } : { id, type: "line", a, b });
      up("right", "p1", p("p2", 8, 20));
      up("top", "p2", p("p3", -8, 20));
      up("left", "p3", "p0");
      seg(s, { id: "bore", type: "circle", center: p("h0", 0, 0), radius: 2.5 });
      seg(s, { id: "hole", type: "circle", center: p("h1", hx, hy), radius: 1.1 });
      const regions = closedRegions(s);
      const label = `backwards [${backwards}], hole at ${hx},${hy}`;
      assert.equal(regions.length, 1, `the outline with its two holes and no region of its own: ${label}`);
      assert.equal(regions[0]!.holes.length, 2, label);
    }
  }
});

/* ── regions carry the ids of their segments, a reference and a pick ─────────────────────────────── */

function framed(): Sketch {
  const s = emptySketch();
  square(s, "o", 0, 0, 100);
  seg(s, { id: "disc", type: "circle", center: pt(s, "c", 50, 50), radius: 30 });
  return s;
}
const crossing = (s: Sketch) => {
  seg(s, { id: "x1", type: "line", a: pt(s, "x1a", 10, 10), b: pt(s, "x1b", 20, 20) });
  seg(s, { id: "x2", type: "line", a: pt(s, "x2a", 10, 20), b: pt(s, "x2b", 20, 10) });
};

test("each region's edges name the segments they were made from", () => {
  const s = framed();
  crossing(s);
  const regions = closedRegions(s, { islands: true });
  assert.equal(regions.length, 2, "two crossing lines enclose nothing");
  const [rect, disc] = regions;
  assert.deepEqual(rect!.outer.map((e) => e.src).sort(), ["ol0", "ol1", "ol2", "ol3"]);
  assert.deepEqual(rect!.holes.map((h) => h.map((e) => e.src)), [["disc"]], "the hole is the circle");
  assert.deepEqual(disc!.outer.map((e) => e.src), ["disc"]);
  assert.equal(rect!.ref, "ol0+ol1+ol2+ol3");
  assert.equal(disc!.ref, "disc");
});

test("a click inside picks the smallest region holding it; the hole is its own region and the outer excludes it", () => {
  const s = framed();
  crossing(s);
  const regions = closedRegions(s, { islands: true });
  const pick = (x: number, y: number) => regions[regionAt(regions, { x, y })]?.ref;
  assert.equal(pick(50, 50), "disc", "in the hole: the disc");
  assert.equal(pick(5, 5), "ol0+ol1+ol2+ol3", "outside the hole: the rectangle");
  assert.equal(pick(15, 15), "ol0+ol1+ol2+ol3", "on the crossing lines the rectangle still holds the point");
  assert.equal(regionAt(regions, { x: 150, y: 50 }), -1, "outside everything");
});

test("a reference survives an unrelated segment and a split of one of its sides", () => {
  const s = framed();
  const before = closedRegions(s, { islands: true }).map((r) => r.ref);
  crossing(s);
  seg(s, { id: "tail", type: "line", a: pt(s, "ta", 200, 0), b: pt(s, "tb", 210, 5) });
  assert.deepEqual(closedRegions(s, { islands: true }).map((r) => r.ref), before);
  splitSegmentAt(s, "ol1", { x: 100, y: 40 });
  const after = closedRegions(s, { islands: true });
  assert.equal(after[0]!.outer.length, 5, "the side is two edges now");
  assert.equal(after[0]!.outer.filter((e) => e.src === "ol1").length, 2, "each piece keeps the source id");
  assert.deepEqual(after.map((r) => r.ref), before);
});

/* ── segments that cross cut each other: the planar arrangement ─────────────────────────────────── */

const line = (s: Sketch, id: string, x0: number, y0: number, x1: number, y1: number) =>
  seg(s, { id, type: "line", a: pt(s, `${id}a`, x0, y0), b: pt(s, `${id}b`, x1, y1) });
// A face's edges keep their own directions (an arc runs counter-clockwise), so its area is its outline's.
const areas = (regions: ProfileRegion[]) => regions.map((r) => Math.round(ringArea(r.outline) * 1e6) / 1e6).sort((a, b) => a - b);

test("two lines across a rectangle cut it into four regions, each named by its sides and the lines", () => {
  for (const reach of [10, 0]) {
    // Past the sides (their ends dangle, and are left out), and ending on them (a T on each side).
    const s = emptySketch();
    square(s, "o", 0, 0, 100);
    line(s, "h", -reach, 40, 100 + reach, 40);
    line(s, "v", 30, -reach, 30, 100 + reach);
    const regions = closedRegions(s, { islands: true });
    assert.deepEqual(areas(regions), [1200, 2800, 1800, 4200].sort((a, b) => a - b), `reach ${reach}`);
    const pick = (x: number, y: number) => regions[regionAt(regions, { x, y })]!.ref;
    assert.equal(pick(10, 10), "h+ol0+ol3+v");
    assert.equal(pick(60, 10), "h+ol0+ol1+v");
    assert.equal(pick(60, 70), "h+ol1+ol2+v");
    assert.equal(pick(10, 70), "h+ol2+ol3+v");
    const quarter = regions[regionAt(regions, { x: 10, y: 10 })]!;
    assert.deepEqual(quarter.outer.map((e) => e.src).sort(), ["h", "ol0", "ol3", "v"], "each piece names its segment");
  }
});

test("a split piece crossed by a line keeps its source; a closed outline that nothing crosses keeps its old loop", () => {
  const s = emptySketch();
  square(s, "o", 0, 0, 100);
  splitSegmentAt(s, "ol1", { x: 100, y: 40 });
  const alone = closedRegions(s);
  line(s, "h", -10, 70, 110, 70);
  const regions = closedRegions(s);
  assert.equal(regions.length, 2);
  for (const r of regions) assert.ok(r.outer.every((e) => ["h", "ol0", "ol1", "ol2", "ol3"].includes(e.src!)), "no edge names a piece's own id");
  assert.deepEqual(regions.map((r) => r.ref).sort(), ["h+ol0+ol1+ol3", "h+ol1+ol2+ol3"]);
  assert.equal(alone[0]!.outer.length, 5, "without the line, the split outline is the single cycle it was");
});

test("a circle tangent to the four sides of a square: the disc and four corners, also when the solver left it a hair off", () => {
  for (const r of [50, 50 - 1e-10, 50 + 1e-10]) {
    const s = emptySketch();
    square(s, "o", 0, 0, 100);
    seg(s, { id: "disc", type: "circle", center: pt(s, "c", 50, 50), radius: r });
    const regions = closedRegions(s);
    const corner = (10_000 - Math.PI * 2500) / 4;
    assert.equal(regions.length, 5, `radius ${r}`);
    const found = areas(regions);
    for (const a of found.slice(0, 4)) assert.ok(Math.abs(a - corner) / corner < 0.02, `a corner: ${a}`);
    assert.ok(Math.abs(found[4]! - Math.PI * 2500) / (Math.PI * 2500) < 0.01, `the disc: ${found[4]}`);
    const disc = regions[regionAt(regions, { x: 50, y: 50 })]!;
    assert.equal(disc.holes.length, 0);
    assert.ok(disc.outer.every((e) => e.src === "disc" && e.type === "arc"), "the disc is four arcs of the circle");
  }
});

test("a line that overlaps a side, or lies on it, is one edge with the side: one region", () => {
  for (const [x0, x1] of [[20, 60], [0, 100], [-20, 50]] as const) {
    const s = emptySketch();
    square(s, "o", 0, 0, 100);
    line(s, "dup", x0, 0, x1, 0);
    const regions = closedRegions(s, { islands: true });
    assert.equal(regions.length, 1, `${x0} to ${x1}`);
    assert.ok(Math.abs(loopArea(regions[0]!.outer) - 10_000) < 1e-6);
    assert.equal(regions[0]!.ref, "ol0+ol1+ol2+ol3", "the side listed first keeps the shared piece");
  }
});

test("a line across a circle: two halves, told apart by their pieces; an arc crossed by a line", () => {
  const s = emptySketch();
  seg(s, { id: "disc", type: "circle", center: pt(s, "c", 0, 0), radius: 10 });
  line(s, "cut", -20, 0, 20, 0);
  const regions = closedRegions(s);
  assert.equal(regions.length, 2);
  for (const a of areas(regions)) assert.ok(Math.abs(a - Math.PI * 50) / (Math.PI * 50) < 0.01, `half a disc: ${a}`);
  const [top, bottom] = [regionAt(regions, { x: 0, y: 5 }), regionAt(regions, { x: 0, y: -5 })].map((i) => regions[i]!.ref);
  assert.notEqual(top, bottom);
  assert.equal(top, "cut[1]+disc[0]");
  assert.equal(bottom, "cut[1]+disc[1]");

  // A D: a half circle closed by a diameter, and a line up through it.
  const d = emptySketch();
  const l = pt(d, "l", -10, 0);
  const r = pt(d, "r", 10, 0);
  seg(d, { id: "base", type: "line", a: l, b: r });
  seg(d, { id: "dome", type: "arc", center: pt(d, "o", 0, 0), start: r, end: l, radius: 10 });
  line(d, "up", 0, -5, 0, 15);
  const halves = closedRegions(d);
  assert.equal(halves.length, 2);
  for (const a of areas(halves)) assert.ok(Math.abs(a - Math.PI * 25) / (Math.PI * 25) < 0.01, `a quarter disc: ${a}`);
});

test("lines that cross outside any loop, and a loop crossed by another, as the shapes overlap", () => {
  // Two squares that overlap: the overlap and the two L-shaped rests.
  const s = emptySketch();
  square(s, "a", 0, 0, 10);
  square(s, "b", 5, 5, 10);
  const regions = closedRegions(s);
  assert.deepEqual(areas(regions), [25, 75, 75]);
  const [both] = [regionAt(regions, { x: 7, y: 7 })].map((i) => regions[i]!);
  assert.equal(both!.ref, "al1+al2+bl0+bl3");
  // The concave rests hold their own points: each L is picked at its far corner.
  assert.notEqual(regionAt(regions, { x: 1, y: 1 }), regionAt(regions, { x: 14, y: 14 }));
  assert.equal(regions[regionAt(regions, { x: 1, y: 9 })]!.holes.length, 0);
});

