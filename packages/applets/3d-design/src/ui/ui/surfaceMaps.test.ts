// A body's photographed maps repeat over it by its own millimetres: each face takes the two axes across its normal.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { projectSurfaceUv, restoreSurfaceUv } from "./surfaceMaps";

test("a wall's maps repeat every `size` along its faces, each face across its own normal, and its own coordinates come back", () => {
  // A wall 4 m long (x), 0.15 m thick (y), 2.8 m high (z), its corner at the origin.
  const g = new THREE.BoxGeometry(4000, 150, 2800).translate(2000, 75, 1400);
  const own = g.getAttribute("uv");
  projectSurfaceUv(g, [1200, 1400]);
  const pos = g.getAttribute("position"), nrm = g.getAttribute("normal"), uv = g.getAttribute("uv");
  let faces = 0;
  for (let i = 0; i < pos.count; i++) {
    const n = [nrm.getX(i), nrm.getY(i), nrm.getZ(i)].map(Math.abs);
    const [u, v] = n[2]! > 0.5 ? [pos.getX(i), pos.getY(i)] : n[0]! > 0.5 ? [pos.getY(i), pos.getZ(i)] : [pos.getX(i), pos.getZ(i)];
    assert.ok(Math.abs(uv.getX(i) - u / 1200) < 1e-6 && Math.abs(uv.getY(i) - v / 1400) < 1e-6, `vertex ${i}`);
    if (n[1]! > 0.5) faces++;
  }
  assert.ok(faces > 0);
  // The broad face of the wall (normal along y): 4 m along x is 3.33 copies, 2.8 m up is 2 copies.
  let umax = 0, vmax = 0;
  for (let i = 0; i < pos.count; i++) if (Math.abs(nrm.getY(i)) > 0.5) { umax = Math.max(umax, uv.getX(i)); vmax = Math.max(vmax, uv.getY(i)); }
  assert.ok(Math.abs(umax - 4000 / 1200) < 1e-6 && Math.abs(vmax - 2) < 1e-6);
  restoreSurfaceUv(g);
  assert.equal(g.getAttribute("uv"), own);
});

test("a placed model's own body draws its maps: the reader is asked for each one and its faces carry their coordinates", async () => {
  const { meshBodyLook } = await import("./surfaceMaps");
  // A placed model's mesh (a desk's top), 1.2 m × 0.6 m, 25 mm thick, at 0.75 m.
  const g = new THREE.BoxGeometry(1200, 600, 25).translate(0, 0, 750);
  const asked: string[] = [];
  const read = async (ref: string) => {
    asked.push(ref);
    return null;
  };
  const look = meshBodyLook(g, { color: "#c8a070", maps: { color: "oak_diff.jpg", normal: "oak_nor_gl.png", roughness: "oak_rough.jpg", size: [600, 600] } }, read, () => {});
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked.sort(), ["oak_diff.jpg", "oak_nor_gl.png", "oak_rough.jpg"]);
  assert.equal(g.userData.surfaceUv, "600x600");
  // Its colour is the one it states (the map multiplies it); its roughness, which it leaves out, is 1 under the map.
  assert.equal(`#${look.color.getHexString()}`, "#c8a070");
  assert.equal(look.roughness, 1);
  // A look with no maps keeps the geometry's own coordinates (the file's unwrap).
  const h = new THREE.BoxGeometry(10, 10, 10), own = h.getAttribute("uv");
  meshBodyLook(h, { color: "#ffffff" }, read, () => {});
  assert.equal(h.getAttribute("uv"), own);
});

test("an alpha map cuts its surface where it is open, seen from both sides, and every other map leaves the surface whole", async () => {
  const { putMap } = await import("./surfaceMaps");
  const mesh = new THREE.MeshStandardMaterial(), t = new THREE.Texture();
  putMap(mesh, "alphaMap", t);
  assert.equal(mesh.alphaMap, t);
  assert.equal(mesh.alphaTest, 0.5, "drawn only where the map is over half");
  assert.equal(mesh.side, THREE.DoubleSide, "the far side is seen through the openings");
  const plate = new THREE.MeshStandardMaterial();
  putMap(plate, "normalMap", new THREE.Texture());
  assert.equal(plate.alphaTest, 0);
  assert.equal(plate.side, THREE.FrontSide);
});
