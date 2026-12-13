// A released material keeps its program for the next equal material (./released-materials.ts). three.js destroys a
// program when the last material holding it is disposed; the exocortex helmet's open linked 60 programs of 42 distinct.
// The renderer stands in by `properties` alone (each material's programs by cache key): WebGL is the edge Node cannot run.
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { disposeAll, disposeReleased, releaseMaterial } from "./released-materials";

function renderer(programsOf: Map<THREE.Material, string[]>) {
  return { properties: { get: (m: THREE.Material) => ({ programs: new Map((programsOf.get(m) ?? []).map((k) => [k, {}])) }) } } as unknown as THREE.WebGLRenderer;
}
const disposed = (m: THREE.Material) => {
  const seen = { n: 0 };
  m.addEventListener("dispose", () => seen.n++);
  return seen;
};

test("the last holder of a program is kept, an equal one disposed; nothing goes while a batch build is pending", () => {
  const [a, b, never] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial(), new THREE.MeshBasicMaterial()];
  const r = renderer(new Map([[a, ["lit"]], [b, ["lit"]]]));
  const [da, db, dn] = [disposed(a), disposed(b), disposed(never)];
  releaseMaterial(a);
  disposeReleased(r, false);
  assert.equal(da.n, 0, "held while the batches are not built");
  disposeReleased(r);
  assert.deepEqual([da.n, dn.n], [0, 0], "a is the program's last holder: kept");
  releaseMaterial(b);
  releaseMaterial(never);
  disposeReleased(r);
  assert.deepEqual([db.n, dn.n], [1, 1], "b's program is kept by a; a material never drawn holds none");
  disposeAll(r);
  assert.equal(da.n, 1, "the view's end disposes what it kept");
});

test("at most 96 materials are kept for their programs, the oldest let go first", () => {
  const ms = Array.from({ length: 100 }, () => new THREE.MeshStandardMaterial());
  const r = renderer(new Map(ms.map((m, i) => [m, [`p${i}`]])));
  const counts = ms.map(disposed);
  for (const m of ms) releaseMaterial(m);
  disposeReleased(r);
  assert.deepEqual(counts.map((c) => c.n), ms.map((_, i) => (i < 4 ? 1 : 0)));
  disposeAll(r);
});
