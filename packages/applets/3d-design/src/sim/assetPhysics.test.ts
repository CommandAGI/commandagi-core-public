// A SimReady asset placed in a design falls, collides and rests with the physics its file declares. The asset is
// NVIDIA's accessory_eyeglasses_a01 as released (io/usd-fixtures/simready/nvidia/), placed as an `<externalPart>`
// above the ground, read through the same path a placement takes (resolveLinkedModel → rebuild → the one compiler →
// the one engine), with nothing mocked.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { resolveLinkedModel } from "../ui/model/linkedAsset";
import { rebuild } from "../ui/model/rebuild";
import { renderMeshes } from "../ui/model/render-meshes";
import { boundingSphere, documentToSimScene, type BodyGeom } from "./compile";
import { EngineWorld, ensureRapier } from "./engine-world";
import { validateSim } from "@commandagi/world/sim.js";

const asset = new URL("../io/usd-fixtures/simready/nvidia/", import.meta.url);
const file = (path: string) => {
  try {
    const b = readFileSync(new URL(path, asset));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  } catch {
    return null; // the fixture holds no textures
  }
};

/** A 3D document placing `ref`'s file, built and compiled for a simulation as the editor and the service do. */
async function placed(bytes: ArrayBuffer, ref: ExternalPartRef, read: (uri: string) => Promise<ArrayBuffer | null>) {
  const resolved = await resolveLinkedModel(bytes, ref, { readCompanion: read });
  const doc = addFeature(newDocument("Drop"), ref);
  const result = rebuild(doc, null, new Map([[linkedModelCacheKey(ref), resolved.geometry]]));
  assert.deepEqual(result.errors, {});
  const geoms: BodyGeom[] = renderMeshes(result).map((body) => {
    const { center, radius } = boundingSphere(body.mesh.positions);
    const physics = "physics" in body.mesh ? body.mesh.physics : undefined;
    return {
      featureId: body.featureIds[0]!, featureLineage: body.featureIds, bodyId: body.id, center, radius,
      vertices: new Float32Array(body.mesh.positions), indices: new Uint32Array(body.mesh.indices), isMesh: true,
      ...(physics ? { physics } : {}),
    };
  });
  const compiled = documentToSimScene(result.doc, geoms);
  validateSim(compiled.scene); // the one format's own rules
  return { resolved, compiled };
}

type SceneBody = { id: string; type?: string; mass?: number; density?: number; friction?: number; restitution?: number; inertia?: { com: number[]; principal: number[] }; shape: { type: string; points?: [number, number, number][]; pieces?: [number, number, number][][] } };

test("the eyeglasses placed in a design: four bodies with their CAD masses and friction, their joints, a drop that comes to rest", async () => {
  const ref: ExternalPartRef = {
    id: "eyeglasses", name: "accessory_eyeglasses_a01", type: "externalPart", operation: "new",
    path: "sm_accessory_eyeglasses_a01_01.usd", importer: "usd",
    // 150 mm above the ground plane (the asset's lowest point is at 0.106 mm).
    placement: { position: [0, 0, 150], quaternion: [0, 0, 0, 1], scale: 1 },
  } as ExternalPartRef;
  const { resolved, compiled } = await placed(file("sm_accessory_eyeglasses_a01_01.usd")!, ref, async (uri) => file(uri));
  // Each rigid body the asset declares is a body of its own, and nothing else of the asset is.
  assert.deepEqual(compiled.bodies.map((b) => [b.bodyId, b.kind]), [
    ["eyeglasses/base_01_obj_00", "rigid"],
    ["eyeglasses/glass_01_obj_00", "rigid"],
    ["eyeglasses/arm_02_obj_00", "rigid"],
    ["eyeglasses/arm_01_obj_00", "rigid"],
  ]);
  const bodies = compiled.scene.bodies as SceneBody[];
  const byId = (id: string) => bodies.find((b) => b.id === compiled.bodies.find((m) => m.bodyId === `eyeglasses/${id}`)!.sceneId)!;
  // The masses Physics/physics.usda declares (kg), and the friction and restitution of each body's physics material
  // (metal 0.47 / 0.1, glass 0.4 / 0.05, plastic 0.4 / 0.4: the dynamic friction).
  assert.deepEqual(
    ["base_01_obj_00", "glass_01_obj_00", "arm_02_obj_00", "arm_01_obj_00"].map((id) => {
      const b = byId(id);
      return [id, b.type, b.mass, b.friction, b.restitution];
    }),
    [
      ["base_01_obj_00", undefined, 0.012804377, 0.47, 0.1],
      ["glass_01_obj_00", undefined, 0.15072262, 0.4, 0.05],
      ["arm_02_obj_00", undefined, 0.0057755406, 0.4, 0.4],
      ["arm_01_obj_00", undefined, 0.005775589, 0.4, 0.4],
    ],
  );
  // The declared principal inertia (kg·m²) and the centre of mass, placed: the base's is (43.61, -0.08, 29.27) mm in
  // the asset, so 150 mm higher here.
  const base = byId("base_01_obj_00");
  assert.deepEqual(base.inertia!.principal.map((x) => +x.toExponential(4)), [2.8346e-5, 3.1398e-6, 2.5407e-5]);
  const baseMeta = compiled.bodies.find((m) => m.bodyId === "eyeglasses/base_01_obj_00")!;
  assert.deepEqual(base.inertia!.com.map((x, d) => +(x * 1000 + baseMeta.center[d]!).toFixed(3)), [43.61, -0.081, 179.271]);
  // The joints the asset declares: the lenses fixed to the frame, and two hinges with
  // their limits (degrees in the file, radians here).
  const constraints = compiled.scene.constraints as { id: string; type: string; axis?: number[]; limits?: number[] }[];
  assert.deepEqual(
    constraints.map((c) => [c.type, c.axis, c.limits?.map((x) => +x.toFixed(4))]),
    [
      ["fixed", undefined, undefined],
      ["revolute", [0, 0, 1], [-1.5708, 0]],
      ["revolute", [0, 0, 1], [0, 1.5708]],
    ],
  );
  // The asset asks for SDF colliders; the import says the engine collides convex pieces instead. It declares every mass.
  assert.ok(resolved.warnings.some((w) => /SDF .* convex pieces/.test(w)), resolved.warnings.join("\n"));
  // The frame is concave (the lenses sit in its rims): it collides as convex pieces, within the budget, and the pieces
  // hold less than half again its volume (one hull holds 11.8 times it). Its mesh is open, so its signed volume is used.
  const frame = compiled.colliders.find((c) => c.bodyId === "eyeglasses/base_01_obj_00");
  assert.ok(frame && frame.pieces > 1 && frame.pieces <= 32 && frame.error > 0 && frame.error < 0.5 && frame.volumeFrom === "open mesh", JSON.stringify(compiled.colliders));
  assert.equal(byId("base_01_obj_00").shape.type, "hulls")
  assert.ok(!resolved.warnings.some((w) => /no mass/.test(w)));

  await ensureRapier();
  const world = new EngineWorld(compiled);
  try {
    for (let i = 0; i < 4 * 60; i++) world.step(1 / 60);
    let lowest = Infinity, fastest = 0;
    for (const entry of world.engine.bodyList) {
      const spec = entry.spec as SceneBody;
      if (spec.type === "fixed") continue;
      const p = entry.rb.translation(), q = entry.rb.rotation(), v = entry.rb.linvel();
      fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z));
      for (const [x, y, z] of spec.shape.points ?? spec.shape.pieces!.flat()) {
        // z of the point turned by q and moved to p.
        const ix = q.w * x + q.y * z - q.z * y, iy = q.w * y + q.z * x - q.x * z, iz = q.w * z + q.x * y - q.y * x, iw = -q.x * x - q.y * y - q.z * z;
        lowest = Math.min(lowest, p.z + iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x);
      }
    }
    // It fell 150 mm, met the ground plane and rests on it.
    assert.ok(Math.abs(lowest) < 0.002, `the lowest point is ${(lowest * 1000).toFixed(2)} mm from the ground`);
    assert.ok(fastest < 0.01, `a body still moves at ${fastest.toFixed(4)} m/s`);
  } finally {
    world.dispose();
  }
});

test("a rigid body that declares no mass and no density: the import says so and the scene states the engine's default density", async () => {
  const usda = `#usda 1.0
(
    metersPerUnit = 0.001
    upAxis = "Z"
)
def Xform "Block" (
    prepend apiSchemas = ["PhysicsRigidBodyAPI"]
)
{
    def Mesh "shell" (
        prepend apiSchemas = ["PhysicsCollisionAPI"]
    )
    {
        int[] faceVertexCounts = [3, 3, 3, 3]
        int[] faceVertexIndices = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]
        point3f[] points = [(0, 0, 0), (40, 0, 0), (0, 40, 0), (0, 0, 40)]
    }
}
`;
  const ref = {
    id: "block", name: "block", type: "externalPart", operation: "new", path: "block.usda", importer: "usd",
    placement: { position: [0, 0, 50], quaternion: [0, 0, 0, 1], scale: 1 },
  } as ExternalPartRef;
  const { resolved, compiled } = await placed(new TextEncoder().encode(usda).buffer as ArrayBuffer, ref, async () => null);
  assert.ok(resolved.warnings.some((w) => /\/Block declares no mass and no density; .* default density, 1000 kg\/m³/.test(w)), resolved.warnings.join("\n"));
  const body = (compiled.scene.bodies as SceneBody[]).find((b) => b.id === compiled.bodies[0]!.sceneId)!;
  assert.equal(body.mass, undefined, "no mass is made up");
  assert.equal(body.density, 1000);
});
