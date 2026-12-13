// Exact volume on freeform faces (impl.ts getVolume, volume.ts): OCCT 8's VolumeProperties integrates a rational face
// with a fixed Gauss rule and misses by up to 0.3%; the kernel integrates such a body itself. Each case has a closed form.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Vec3 } from "@commandagi/app-3d-design/ui/kernel/geom";
import { fileURLToPath } from "node:url";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";

const W = Math.SQRT1_2;
/** The exact rational-quadratic circle of radius r about `c` in the plane z = c[2] (9 poles, 4 spans). */
function circle(r: number, c: Vec3 = [0, 0, 0]) {
  const at = ([x, y]: [number, number]): Vec3 => [c[0] + x * r, c[1] + y * r, c[2]];
  return {
    poles: ([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]] as [number, number][]).map(at),
    weights: [1, W, 1, W, 1, W, 1, W, 1],
    knots: [0, 1, 2, 3, 4],
    multiplicities: [3, 2, 2, 2, 3],
    degree: 2,
  };
}
const near = (actual: number, expected: number, what: string, rel = 1e-9) =>
  assert.ok(Math.abs(actual / expected - 1) < rel, `${what}: ${actual}, expected ${expected} (${(actual / expected - 1).toExponential(2)})`);

test("a rational circle extruded has the volume of the cylinder, and keeps it when moved", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const solid = occ.extrude(occ.makeFace(occ.makeNurbsWire(circle(20))), [0, 0, 1], 3);
    near(occ.getVolume(solid), Math.PI * 400 * 3, "extruded");
    near(occ.getVolume(occ.rotate(occ.translate(solid, [7, -3, 11]), [1, 2, 3], [1, 1, 0], 0.7)), Math.PI * 400 * 3, "moved");
  });
});

test("a rational half circle revolved is a sphere, and offset from its axis a torus", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    // The half circle x ≥ 0 in the XZ plane, closed by its diameter on the Z axis.
    const half = (R: number, r: number) => {
      const arc = occ.makeNurbsEdge({
        poles: [[R, 0, -r], [R + r, 0, -r], [R + r, 0, 0], [R + r, 0, r], [R, 0, r]],
        weights: [1, W, 1, W, 1],
        knots: [0, 1, 2],
        multiplicities: [3, 2, 3],
        degree: 2,
      });
      return occ.makeFace(occ.makeWire([arc, occ.makeLineEdge([R, 0, r], [R, 0, -r])]));
    };
    near(occ.getVolume(occ.revolve(half(0, 5), [0, 0, 0], [0, 0, 1], 2 * Math.PI)), (4 / 3) * Math.PI * 125, "sphere");
    // A half torus tube's profile is a half disk; a whole one is two. The half disk swept about the axis at R = 12.
    const tube = occ.revolve(half(12, 3), [0, 0, 0], [0, 0, 1], 2 * Math.PI);
    // The half disk's centroid is at R + 4r/(3π) from the axis (Pappus).
    near(occ.getVolume(tube), 2 * Math.PI * (12 + (4 * 3) / (3 * Math.PI)) * (Math.PI * 9) / 2, "half torus");
  });
});

test("a loft between two rational circles is the frustum they bound", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const solid = occ.loft([occ.makeNurbsWire(circle(10)), occ.makeNurbsWire(circle(20, [0, 0, 30]))]);
    near(occ.getVolume(solid), (Math.PI * 30 * (100 + 200 + 400)) / 3, "frustum");
  });
});

test("the fan rotor's rational blades measure what a Gauss–Kronrod integration measured", { timeout: 120_000 }, async () => {
  // A golden value on real data: 51194.085521193 mm³ (OCCT 7.4's VolumePropertiesGK at 1e-9, the 2026-10-15 corpus).
  // OCCT 8's fixed Gauss rule says 51192.2988 (−3.5e-5).
  const kernel = await getKernel();
  const path = fileURLToPath(new URL("../../../../../working/home+org-commandagi+Demos/Fan rotor.3d.tsx", import.meta.url));
  const result = rebuild(deserializeDocument(serializeDocument(await readThreeD(path))), kernel as never);
  assert.equal(result.bodies.length, 1);
  near(kernel.occ.getVolume(result.bodies[0]!.shape), 51194.085521193396, "fan rotor", 1e-8);
});
