import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { resolveMaterial } from "@commandagi/3d-core/materials";
import { applyAperiodicMetal } from "./surfaceRelief";
import { applySurfaceMottle } from "./drawnMaterials";
import { addRenderBevelAttributes, applyRenderBevel, bevelScaleForMaterial } from "./renderBevel";

test("bevelScaleForMaterial: hard materials keep a crisper edge than paints, soft ones a rounder one, emitters none", () => {
  const hardened = bevelScaleForMaterial({ metalness: 0.96, roughness: 0.14 });
  const glass = bevelScaleForMaterial(resolveMaterial({ preset: "glass" }));
  const aluminum = bevelScaleForMaterial(resolveMaterial({ preset: "aluminum" }));
  const abs = bevelScaleForMaterial(resolveMaterial({ preset: "abs" }));
  const rubber = bevelScaleForMaterial({ ...resolveMaterial({ preset: "rubber" }), name: "rubber" });
  const emitter = bevelScaleForMaterial({ metalness: 0, roughness: 0.5, emissiveIntensity: 2.0 });
  assert.equal(emitter, 0, "an emitter is not rounded");
  assert.equal(glass, hardened);
  assert.ok(hardened < aluminum && aluminum <= abs && abs < rubber, `${hardened} < ${aluminum} <= ${abs} < ${rubber}`);
});

/** The signed distance (mm, positive inside) from a vertex's face coordinates to its face's rounded sides. */
function inside(geo: THREE.BufferGeometry, i: number): number {
  const uv = geo.getAttribute("aFaceUV") as THREE.BufferAttribute, box = geo.getAttribute("aFaceBox") as THREE.BufferAttribute;
  const r = box.getW(i), qx = Math.abs(uv.getX(i)) - (box.getX(i) - r), qy = Math.abs(uv.getY(i)) - (box.getY(i) - r);
  return -(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r);
}

test("a box's six faces are each measured to their own four sides, and the round is sized by the box", () => {
  const box = new THREE.BoxGeometry(400, 30, 750);
  const index = box.getIndex()!.array;
  addRenderBevelAttributes(box);
  assert.equal(box.getIndex()!.array, index, "the index is kept");
  assert.equal(box.userData.renderBevelFaces, 6);
  const bevel = box.getAttribute("aFaceBox") as THREE.BufferAttribute;
  for (let i = 0; i < bevel.count; i++) {
    assert.ok(Math.abs(inside(box, i)) < 1e-3, `vertex ${i} is a corner of its face: on its sides (${inside(box, i)})`);
    // The narrowest face it meets is 30 mm: 8% of that.
    assert.ok(Math.abs(bevel.getZ(i) - 2.4) < 1e-6, `bevel ${bevel.getZ(i)}`);
  }
});

test("a cylinder's caps are discs and its side is the band between its rims; a sphere has no face to round", () => {
  const cyl = new THREE.CylinderGeometry(75, 75, 1000, 32);
  addRenderBevelAttributes(cyl);
  assert.equal(cyl.userData.renderBevelFaces, 3, "two caps and the side");
  const box = cyl.getAttribute("aFaceBox") as THREE.BufferAttribute;
  const n = cyl.getAttribute("normal") as THREE.BufferAttribute;
  let caps = 0, side = 0;
  for (let i = 0; i < box.count; i++) {
    if (Math.abs(n.getY(i)) > 0.9) {
      if (box.getX(i) === 0 && box.getY(i) === 0) continue; // a cap's centre vertex: its face is still fitted
      caps++;
      assert.ok(box.getW(i) > 60, `a cap is a disc: corner radius ${box.getW(i)}`);
    } else if (box.getZ(i) > 0) {
      side++;
      assert.ok(Math.abs(inside(cyl, i)) < 1e-3, "a side vertex is on a rim");
    }
    assert.ok(Math.abs(box.getZ(i) - 12) < 0.1 || box.getZ(i) === 0, `the narrowest face is the 150 mm cap: ${box.getZ(i)}`);
  }
  assert.ok(caps > 0 && side > 0);
  const sphere = new THREE.SphereGeometry(100, 24, 16);
  addRenderBevelAttributes(sphere);
  assert.equal(sphere.userData.renderBevelFaces, 0, "a smooth organic surface is left as it is");
});

test("applyRenderBevel chains cleanly over applyAperiodicMetal and applySurfaceMottle without symbol collisions", () => {
  const mat = new THREE.MeshPhysicalMaterial({ color: "#b8c0ca", metalness: 0.88, roughness: 0.25 });
  applyAperiodicMetal(mat, { roughness: 0.25 });
  applySurfaceMottle(mat, "machined");
  assert.equal(applyRenderBevel(mat, 0.8), true);
  assert.equal(applyRenderBevel(mat, 0), false);

  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  assert.equal((shader.uniforms.uBevelScale as { value: number }).value, 0.8);
  assert.ok(shader.vertexShader.includes("attribute vec2 aFaceUV;"), "face coordinates declared");
  assert.ok(shader.vertexShader.includes("attribute vec4 aFaceBox;"), "face shape declared");
  assert.ok(shader.vertexShader.includes("vReliefPos = position;"), "prior relief hook preserved");
  assert.ok(shader.vertexShader.includes("vMottlePos = position;"), "prior mottle hook preserved");
  assert.ok(shader.fragmentShader.includes("normal = normalize( bN * cos( bphi ) + bOut * sin( bphi ) );"), "the normal turns at a round");
  assert.ok(mat.customProgramCacheKey().includes("|bevel"), "cache key names the bevel");
});
