// A compiled scene's bodies as the simulation editor draws them: each body's own triangles about its scene body's rest
// centre, and its look by the viewport's rules (a solid's <body material> with its photographed maps on its rest
// surface; a placed model's own materials and textures on its own coordinates, unless its placement states a look).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { surfaceUv } from "@commandagi/world/surface-maps.js";
import { emptyThreeD } from "../ui/model/code-source";
import type { RebuildResult } from "../ui/model/rebuild";
import type { CompiledScene } from "./compile";
import { geomsOfResult, sceneLooks } from "./scene-looks";

/** A box's triangles (mm), indexed, with its face normals. */
function boxMesh(size: [number, number, number], at: [number, number, number]) {
  const g = new THREE.BoxGeometry(...size).translate(...at);
  return { positions: Float32Array.from(g.getAttribute("position").array), normals: Float32Array.from(g.getAttribute("normal").array), indices: Uint32Array.from(g.getIndex()!.array), uv: Float32Array.from(g.getAttribute("uv").array) };
}

test("a scene's bodies are drawn with their looks: a solid's maps on its rest surface, a placed model's own textures on its own coordinates", () => {
  // A floor slab (a solid with photographed carpet), and a placed desk (a mesh of two materials: a textured top, steel legs).
  const floor = boxMesh([4000, 3000, 200], [0, 0, -100]);
  const desk = boxMesh([1200, 600, 750], [500, 200, 375]);
  const carpet = { color: "#c3cad6", maps: { color: "carpet_diff.jpg", normal: "carpet_nor_gl.png", roughness: "carpet_rough.jpg", size: [700, 700] } };
  const doc = { ...emptyThreeD("office"), bodyMeta: { floor: { material: carpet } } } as never;
  const wood = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.6, metalness: 0 });
  wood.map = new THREE.Texture({ width: 4, height: 4 } as never);
  wood.map.repeat.set(2, 2);
  const steel = new THREE.MeshStandardMaterial({ color: "#808080", roughness: 0.3, metalness: 1 });
  const n = desk.indices.length;
  const result = {
    doc,
    bodies: [{ id: "floor", featureIds: ["floor"] }],
    meshes: [{ id: "floor", featureIds: ["floor"], mesh: floor }],
    meshBodies: [{ id: "desk", featureId: "desk", ...desk, sourceUv: desk.uv, sourceMaterials: [wood, steel], materialGroups: [{ start: 0, count: n - 12, materialIndex: 0 }, { start: n - 12, count: 12, materialIndex: 1 }] }],
    extras: [],
  } as unknown as RebuildResult;
  const geoms = geomsOfResult(result);
  assert.deepEqual(geoms.map((g) => [g.bodyId, g.isMesh]), [["floor", false], ["desk", true]]);
  const center = (id: string) => geoms.find((g) => g.bodyId === id)!.center;
  const compiled = { bodies: [{ bodyId: "floor", featureId: "floor", kind: "rigid", sceneId: "floor", center: center("floor") }, { bodyId: "desk", featureId: "desk", kind: "rigid", sceneId: "desk", center: center("desk") }] } as unknown as CompiledScene;
  const looks = sceneLooks(result, compiled);

  const f = looks.filter((l) => l.body === "floor");
  assert.equal(f.length, 1);
  assert.deepEqual(f[0]!.material.surface, { color: "carpet_diff.jpg", normal: "carpet_nor_gl.png", roughness: "carpet_rough.jpg" });
  // Its colour as stated (the map multiplies it); its roughness, which it leaves out, is 1 under the map.
  assert.deepEqual(f[0]!.color.map((v) => Math.round(v * 255)), [0xc3, 0xca, 0xd6]);
  assert.equal(f[0]!.material.roughness, 1);
  // The coordinates are the rest surface's, as the viewport projects them (world/surface-maps.js), whatever the frame.
  const want = surfaceUv(floor.positions, floor.normals, [700, 700]);
  const local = f[0]!.local, c = center("floor");
  for (let i = 0; i < local.positions.length / 3; i++) {
    const rest = [0, 1, 2].map((a) => local.positions[3 * i + a]! * 1000 + c[a]!);
    const k = [...Array(floor.positions.length / 3).keys()].find((v) => [0, 1, 2].every((a) => Math.abs(floor.positions[3 * v + a]! - rest[a]!) < 1e-3) && [0, 1, 2].every((a) => Math.abs(floor.normals[3 * v + a]! - local.normals[3 * i + a]!) < 1e-6))!;
    assert.ok(Math.abs(local.uv![2 * i]! - want[2 * k]!) < 1e-5 && Math.abs(local.uv![2 * i + 1]! - want[2 * k + 1]!) < 1e-5, `vertex ${i}`);
  }

  const d = looks.filter((l) => l.body === "desk");
  assert.equal(d.length, 2, "a piece a material");
  assert.ok(d[0]!.material.surface?.color && typeof d[0]!.material.surface.color === "object", "the file's own texture image");
  assert.equal(d[1]!.material.surface, null);
  assert.equal(d[1]!.material.metallic, 1);
  assert.equal(d[0]!.local.indices.length + d[1]!.local.indices.length, n);
  // The file's own coordinates, through the texture's transform (a repeat of 2).
  assert.ok(Math.max(...d[0]!.local.uv!) > 1.5);
  // A placement that states its look wins over the file's materials.
  const stated = sceneLooks({ ...result, doc: { ...emptyThreeD("office"), bodyMeta: { desk: { material: { color: "#335577" } } } } } as unknown as RebuildResult, compiled).filter((l) => l.body === "desk");
  assert.equal(stated.length, 1);
  assert.deepEqual(stated[0]!.color.map((v) => Math.round(v * 255)), [0x33, 0x55, 0x77]);
});
