// A sketch's holes against the real kernel (bunker's gripper finger, g2__jaw_b__finger): an outline of a hub's half disc
// under straight sides, a Ø5 bore and a Ø2.2 hole near one corner, extruded. The outline's segments are stored in turn
// the way round the sketch's own loop walks them and against it; both bodies are the plate less both holes. A segment
// stored against the walk once lost the loop a corner of its polygon, so the corner hole was no hole of it: the body
// was missing the hole, or the face refused with "Failed to cut a hole in the face: the inner wire takes no area".
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, BASE_PLANE_IDS, newDocument } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/2d-core/sketch";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";

function finger(backwards: string[], hole: [number, number]) {
  const s = emptySketch();
  const pt = (id: string, x: number, y: number) => ((s.points[id] = { id, x, y }), s.pointOrder.push(id), id);
  const add = (g: Record<string, unknown>) => ((s.segments[g.id as string] = g as never), s.segmentOrder.push(g.id as string));
  add({ id: "disc", type: "arc", center: pt("c", 0, 0), start: pt("p0", -8, 0), end: pt("p1", 8, 0), radius: 8 });
  const side = (id: string, a: string, b: string) => add(backwards.includes(id) ? { id, type: "line", a: b, b: a } : { id, type: "line", a, b });
  side("right", "p1", pt("p2", 8, 20));
  side("top", "p2", pt("p3", -8, 20));
  side("left", "p3", "p0");
  add({ id: "bore", type: "circle", center: pt("h0", 0, 0), radius: 2.5 });
  add({ id: "hole", type: "circle", center: pt("h1", hole[0], hole[1]), radius: 1.1 });
  let doc = newDocument("finger");
  doc = addFeature(doc, { id: "profile", type: "sketch", name: "Profile", plane: { type: "datum", plane: BASE_PLANE_IDS.XY }, sketch: s } as never);
  return addFeature(doc, { id: "plate", type: "extrude", name: "Plate", profile: { sketch: "profile" }, distance: 8, operation: "new" } as never);
}

test("a finger's small hole is cut whichever way its outline's segments are stored", { timeout: 120_000 }, async () => {
  const kernel = await getKernel();
  const want = (Math.PI * 32 + 16 * 20 - Math.PI * (2.5 ** 2 + 1.1 ** 2)) * 8;
  for (const backwards of [[], ["top"], ["right"], ["left", "top"]]) {
    for (const hole of [[6, 18], [-6, 18]] as [number, number][]) {
      const label = `backwards [${backwards}], hole at ${hole}`;
      const result = rebuild(finger(backwards, hole), kernel as never);
      assert.deepEqual(result.errors, {}, label);
      const [body] = result.bodies;
      assert.ok(body, label);
      const volume = kernel.occ.getVolume(body.shape as never);
      assert.ok(Math.abs(volume / want - 1) < 1e-3, `${label}: volume ${volume}, the plate less both holes ${want}`);
    }
  }
});

// Segments that cross cut each other into regions (813062816e1), and an extrude names a region by its reference. The
// bodies are measured on the real kernel: a quarter of a rectangle cut by two lines is a box, half a disc is a D.
function cutDocument(build: (s: ReturnType<typeof emptySketch>, pt: (id: string, x: number, y: number) => string) => void) {
  const s = emptySketch();
  const pt = (id: string, x: number, y: number) => ((s.points[id] = { id, x, y }), s.pointOrder.push(id), id);
  build(s, pt);
  return addFeature(newDocument("cut"), { id: "profile", type: "sketch", name: "Profile", plane: { type: "datum", plane: BASE_PLANE_IDS.XY }, sketch: s } as never);
}
function lineIn(s: ReturnType<typeof emptySketch>, pt: (id: string, x: number, y: number) => string, id: string, a: [number, number], b: [number, number]) {
  s.segments[id] = { id, type: "line", a: pt(`${id}a`, ...a), b: pt(`${id}b`, ...b) } as never;
  s.segmentOrder.push(id);
}
const extrudeRegions = (doc: ReturnType<typeof newDocument>, id: string, regions: string[], distance: number) =>
  addFeature(doc, { id, type: "extrude", name: id, profile: { sketch: "profile", regions }, distance, operation: "new" } as never);

test("two lines across a rectangle: each region, extruded by its reference, is a box of its own area", { timeout: 120_000 }, async () => {
  const kernel = await getKernel();
  const rectangle = () =>
    cutDocument((s, pt) => {
      const corner = [pt("o1", 0, 0), pt("o2", 100, 0), pt("o3", 100, 100), pt("o4", 0, 100)];
      corner.forEach((a, i) => {
        s.segments[`ol${i}`] = { id: `ol${i}`, type: "line", a, b: corner[(i + 1) % 4]! } as never;
        s.segmentOrder.push(`ol${i}`);
      });
      lineIn(s, pt, "h", [-10, 40], [110, 40]);
      lineIn(s, pt, "v", [30, -10], [30, 110]);
    });
  const quarters: [string, number][] = [["h+ol0+ol3+v", 1200], ["h+ol0+ol1+v", 2800], ["h+ol1+ol2+v", 4200], ["h+ol2+ol3+v", 1800]];
  const thickness = 5;
  for (const [ref, area] of quarters) {
    const result = rebuild(extrudeRegions(rectangle(), "box", [ref], thickness), kernel as never);
    assert.deepEqual(result.errors, {}, ref);
    assert.equal(result.bodies.length, 1, ref);
    const [body] = result.bodies;
    assert.ok(Math.abs(kernel.occ.getVolume(body!.shape as never) / (area * thickness) - 1) < 1e-6, `${ref}: volume`);
    assert.equal(kernel.occ.getFaces(body!.shape as never).length, 6, `${ref}: a box has six faces`);
  }
  // All four, one body each: together the rectangle, with no region lost or counted twice.
  let all = rectangle();
  quarters.forEach(([ref], i) => (all = extrudeRegions(all, `box${i}`, [ref], thickness)));
  const together = rebuild(all, kernel as never);
  assert.deepEqual(together.errors, {});
  assert.equal(together.bodies.length, 4);
  const total = together.bodies.reduce((sum, b) => sum + kernel.occ.getVolume(b.shape as never), 0);
  assert.ok(Math.abs(total / (100 * 100 * thickness) - 1) < 1e-6, `the four bodies fill the rectangle: ${total}`);
});

test("a line across a circle: each half, extruded by its reference, is a half cylinder", { timeout: 120_000 }, async () => {
  const kernel = await getKernel();
  const circle = () =>
    cutDocument((s, pt) => {
      s.segments.disc = { id: "disc", type: "circle", center: pt("c", 0, 0), radius: 10 } as never;
      s.segmentOrder.push("disc");
      lineIn(s, pt, "cut", [-20, 0], [20, 0]);
    });
  const thickness = 4;
  for (const ref of ["cut[1]+disc[0]", "cut[1]+disc[1]"]) {
    const result = rebuild(extrudeRegions(circle(), "half", [ref], thickness), kernel as never);
    assert.deepEqual(result.errors, {}, ref);
    assert.equal(result.bodies.length, 1, ref);
    const [body] = result.bodies;
    assert.ok(Math.abs(kernel.occ.getVolume(body!.shape as never) / (Math.PI * 50 * thickness) - 1) < 1e-3, `${ref}: half a disc, extruded`);
    assert.equal(kernel.occ.getFaces(body!.shape as never).length, 4, `${ref}: two ends, the cut and the curved side`);
  }
});
