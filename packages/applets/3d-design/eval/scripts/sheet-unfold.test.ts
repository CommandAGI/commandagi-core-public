// The sheet-metal flat pattern of a flange tree (docs/research/cad-kernels.md § CommandAGI's weaknesses 3). The unfold
// used to resolve every flange's edge on the flat base sheet: a flange on a flange was refused ("not found"), and a
// chained edge within a few millimetres of a base edge could be matched to that base edge. Each flange is now
// unfolded on its parent's developed tab, parent first. Closed form: flat length = base + Σ (wall + bend allowance).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";

type V3 = [number, number, number];
const K = 0.44;
const developed = (wall: number, radius: number, thickness: number) => wall + (Math.PI / 2) * (radius + K * thickness);
const edge = (point: V3) => ({ kind: "edge" as const, signature: { point, length: 50, dir: [1, 0, 0] as V3 } });

/** A 50 × 30 base sheet of thickness `t` (z 0..t), flange A on its front edge, flange B on A's far inner edge. */
function chain(t: number, a: number, b: number, r: number, thickness = true): ThreeDDocument {
  const th = thickness ? { thickness: t } : {};
  // A's wall stands at y = -15 - r - t .. -15 - r, from z = t + r up to t + r + a; its far inner edge is at y = -15 - r.
  const features = [
    { id: "base", name: "Base sheet", type: "box", center: [0, 0, t / 2], size: [50, 30, t], operation: "new" },
    { id: "fa", name: "A", type: "sheetFlange", edge: edge([0, -15, t]), length: a, angle: Math.PI / 2, bendRadius: r, ...th },
    { id: "fb", name: "B", type: "sheetFlange", edge: edge([0, -15 - r, t + r + a]), length: b, angle: Math.PI / 2, bendRadius: r, ...th },
    { id: "flat", name: "Flat pattern", type: "unfold", kFactor: K },
  ] as Feature[];
  return features.reduce((doc, f) => addFeature(doc, f), newDocument("Chained flanges"));
}

async function flat(doc: ThreeDDocument) {
  const kernel = await getKernel();
  const result = rebuild(doc, kernel as never);
  const one = result.bodies.length === 1 ? result.bodies[0]!.shape : null;
  return {
    errors: result.errors,
    bodies: result.bodies.length,
    bounds: one === null ? null : kernel.occ.getBoundingBox(one),
    volume: one === null ? null : kernel.occ.getVolume(one),
  };
}

function assertFlat(out: Awaited<ReturnType<typeof flat>>, t: number, length: number) {
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  const { min, max } = out.bounds!;
  assert.ok(Math.abs(max[0] - min[0] - 50) < 1e-6, `width ${max[0] - min[0]}`);
  assert.ok(Math.abs(max[1] - min[1] - length) < 1e-6, `flat length ${max[1] - min[1]}, expected ${length}`);
  assert.ok(Math.abs(max[2] - min[2] - t) < 1e-6, `the flat pattern is ${max[2] - min[2]} thick, not ${t}: not flat`);
  assert.ok(Math.abs(out.volume! - t * 50 * length) < 1e-6 * t * 50 * length, `volume ${out.volume}, expected ${t * 50 * length}`);
}

test("a flange on a flange unfolds: flat length = base + dev(A) + dev(B)", { timeout: 120_000 }, async () => {
  const t = 2, r = 2;
  assertFlat(await flat(chain(t, 20, 10, r)), t, 30 + developed(20, r, t) + developed(10, r, t));
});

test("two flanges on opposite edges of the base (the battery tray's flat) unfold to base + 2 dev", { timeout: 120_000 }, async () => {
  const t = 2, r = 2;
  const features = [
    { id: "base", name: "Base sheet", type: "box", center: [0, 0, t / 2], size: [50, 30, t], operation: "new" },
    { id: "fa", name: "A", type: "sheetFlange", edge: edge([0, -15, t]), length: 20, angle: Math.PI / 2, thickness: t, bendRadius: r },
    { id: "fb", name: "B", type: "sheetFlange", edge: edge([0, 15, t]), length: 20, angle: Math.PI / 2, thickness: t, bendRadius: r },
    { id: "flat", name: "Flat pattern", type: "unfold", kFactor: K },
  ] as Feature[];
  const doc = features.reduce((d, f) => addFeature(d, f), newDocument("Tray"));
  assertFlat(await flat(doc), t, 30 + 2 * developed(20, r, t));
});

test("a chained edge a few millimetres from a base edge unfolds on its own flange, not on the base", { timeout: 120_000 }, async () => {
  // B's edge (0, -16, 3) is 2.2 mm from the base sheet's front edge (0, -15, 1).
  const t = 1, r = 1;
  assertFlat(await flat(chain(t, 1, 8, r)), t, 30 + developed(1, r, t) + developed(8, r, t));
});

test("a chained flange with no thickness given takes the sheet's thickness, not the folded part's extent", { timeout: 120_000 }, async () => {
  const t = 2, r = 2;
  assertFlat(await flat(chain(t, 20, 10, r, false)), t, 30 + developed(20, r, t) + developed(10, r, t));
});
