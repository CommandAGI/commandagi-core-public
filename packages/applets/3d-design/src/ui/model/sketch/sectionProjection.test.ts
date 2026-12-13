// The sketch's Intersect over the page's own kernel: a section of a real box and a real cylinder by the sketch plane,
// cut again when the body changes, with stable ids.
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/sketch/sectionProjection.test.ts
import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { Frame } from "../../kernel/geom";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import { OccApiImpl } from "../../kernel/occ/impl";
import { loadOcct } from "../../../../eval/src/occ";
import { resolveSketchProjections } from "./projections";

let occ: OccApiImpl;
before(async () => {
  occ = new OccApiImpl(await loadOcct());
});

/** The XY plane lifted to z = 5: it cuts a 40 × 20 × 10 box centred at the origin's middle height. */
const AT5: Frame = { origin: [0, 0, 5], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };

function sectioning(feature: string): Sketch {
  const s = emptySketch();
  s.projections = { sec: { id: "sec", feature, section: true, label: "Box" } };
  s.projectionOrder = ["sec"];
  return s;
}

const lengths = (s: Sketch) =>
  s.segmentOrder
    .map((id) => s.segments[id]!)
    .filter((g) => g.type === "line")
    .map((g) => {
      const a = s.points[(g as { a: string }).a]!;
      const b = s.points[(g as { b: string }).b]!;
      return Math.round(Math.hypot(b.x - a.x, b.y - a.y) * 1000) / 1000;
    })
    .sort((x, y) => x - y);

test("a box cut by the sketch plane is its rectangle, and the rectangle follows the box", () => {
  const box = occ.makeBox([0, 0, 5], [40, 20, 10]);
  const s = sectioning("feat_box");
  const made = resolveSketchProjections(s, AT5, occ, [{ shape: box, featureIds: ["feat_box"] }]);
  assert.equal(made, 4);
  assert.deepEqual(lengths(s), [20, 20, 40, 40]);
  for (const id of s.pointOrder) {
    assert.equal(s.points[id]!.fixed, true, "the model places every point");
    assert.match(id, /^sec\.p\d+$/);
  }
  const ids = [...s.segmentOrder];

  // The box grows: the same section, cut again, is the new rectangle under the same ids.
  const wider = occ.makeBox([0, 0, 5], [60, 20, 10]);
  resolveSketchProjections(s, AT5, occ, [{ shape: wider, featureIds: ["feat_box"] }]);
  assert.deepEqual(lengths(s), [20, 20, 60, 60]);
  assert.deepEqual(s.segmentOrder, ids, "a constraint on the section keeps its entities");
});

test("a cylinder across the plane is cut in a circle, exact", () => {
  const cyl = occ.makeCylinder([3, 4, 0], [0, 0, 1], 7.5, 10);
  const s = sectioning("feat_cyl");
  const before = occ.shapeCount();
  resolveSketchProjections(s, AT5, occ, [{ shape: cyl, featureIds: ["feat_cyl"] }]);
  const circles = s.segmentOrder.map((id) => s.segments[id]!).filter((g) => g.type === "circle");
  assert.equal(circles.length, 1);
  const c = circles[0] as { center: string; radius: number };
  assert.ok(Math.abs(c.radius - 7.5) < 1e-6);
  const p = s.points[c.center]!;
  assert.ok(Math.abs(p.x - 3) < 1e-6 && Math.abs(p.y - 4) < 1e-6);
  assert.equal(occ.shapeCount(), before, "the section's shapes are released");
});

test("a plane that misses the body intersects it in nothing", () => {
  const box = occ.makeBox([0, 0, 50], [10, 10, 10]);
  const s = sectioning("feat_far");
  assert.equal(resolveSketchProjections(s, AT5, occ, [{ shape: box, featureIds: ["feat_far"] }]), 0);
  assert.equal(s.segmentOrder.length, 0);
});

test("a section whose body is gone fails by name", () => {
  const s = sectioning("feat_gone");
  assert.throws(() => resolveSketchProjections(s, AT5, occ, []), /intersection \(Box\) has no body/);
});

test("the page's intersection without a kernel: the rebuild cuts the section into its observation, and the page reads it there", async () => {
  const { newDocument, addFeature } = await import("@commandagi/3d-core/document");
  const { rebuild } = await import("../rebuild");
  const { observeRebuild } = await import("../observe");
  const { rebuildFromObservation } = await import("../rebuild-thin");
  const { createNodePlaneGcs } = await import("@commandagi/gcs-core/node");
  const gcs = await createNodePlaneGcs();
  let doc = addFeature(newDocument(), { id: "box", name: "Box", type: "box", center: [0, 0, 0], size: [60, 40, 10], operation: "new" } as never);
  const sketch = sectioning("box");
  doc = addFeature(doc, { id: "cut", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xz" }, sketch } as never);
  const built = rebuild(doc, { occ, gcs } as never, new Map());
  assert.deepEqual(built.errors, {});
  const observation = observeRebuild(built, doc.id, "", { meshes: false });
  assert.equal(observation.sections?.length, 1, "one body cut by one plane");
  const page = rebuildFromObservation(doc, observation, [], gcs, new Map());
  assert.deepEqual(page.errors, {}, "the page regenerates the intersection from the observation");
  const solved = page.sketches.get("cut")!.sketch;
  assert.deepEqual(lengths(solved), [10, 10, 60, 60], "the box's section by the front plane");
  assert.equal(page.sketches.get("cut")!.regions.length, 1, "the section is one closed profile");
  // The generated entities are in the document's sketch, and the document is still code the writer and reader take.
  const { serializeDocument, deserializeDocument } = await import("@commandagi/3d-core/io");
  const back = deserializeDocument(serializeDocument(doc));
  const kept = back.features.cut as { sketch: { projections: Record<string, { section?: boolean }> } };
  assert.equal(kept.sketch.projections.sec?.section, true);
});

test("a picked face cut by the sketch plane: only that face's curve, on the kernel and on the page from the observation", async () => {
  const { newDocument, addFeature } = await import("@commandagi/3d-core/document");
  const { rebuild } = await import("../rebuild");
  const { observeRebuild } = await import("../observe");
  const { rebuildFromObservation } = await import("../rebuild-thin");
  const { captureFaceRef } = await import("../topology");
  const { createNodePlaneGcs } = await import("@commandagi/gcs-core/node");
  const gcs = await createNodePlaneGcs();
  let doc = addFeature(newDocument(), { id: "box", name: "Box", type: "box", center: [0, 0, 0], size: [60, 40, 10], operation: "new" } as never);
  const first = rebuild(doc, { occ, gcs } as never, new Map());
  const body = first.meshes[0]!.shape;
  // The box's top face (its normal +z), picked as the viewport picks one.
  const top = occ.getFaces(body).find((f) => occ.faceNormal(f)[2] > 0.99)!;
  const ref = captureFaceRef(occ, top, "box");
  const sketch = emptySketch();
  sketch.projections = { top: { id: "top", feature: "box", ref, section: true, label: "Box face" } };
  sketch.projectionOrder = ["top"];
  doc = addFeature(doc, { id: "cut", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xz" }, sketch } as never);
  const built = rebuild(doc, { occ, gcs } as never, new Map());
  assert.deepEqual(built.errors, {});
  assert.deepEqual(lengths(built.sketches.get("cut")!.sketch), [60], "one line, the top face's width; not the box's rectangle");
  const observation = observeRebuild(built, doc.id, "", { meshes: false });
  assert.equal(observation.sections?.[0]?.face !== undefined, true, "the observation names the face it cut");
  const page = rebuildFromObservation(doc, observation, [], gcs, new Map());
  assert.deepEqual(page.errors, {});
  assert.deepEqual(lengths(page.sketches.get("cut")!.sketch), [60], "the page draws the same one line");
});
