import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { rebuildFromObservation } from "../model/rebuild-thin";
import { meshFromObservedBodies } from "../model/observedPart";
import type { MeshBodyData } from "../model/rebuild";
import { BATCHED_LAYER, DrawBatches, drawCallsOf, materialKey } from "./drawBatches";

// A scene as the viewport holds one: each body a mesh of its look (shared by the bodies that look the same) and its
// edges, its vertices in the world (as the kernel gives them), in the body group. Bunker's care unit drew 1,648 such
// bodies as 7,221 calls a frame.
function scene(n: number, looks: number) {
  const root = new THREE.Scene();
  const bodies = new THREE.Group();
  root.add(bodies);
  const mats = Array.from({ length: looks }, (_, k) => {
    const m = new THREE.MeshPhysicalMaterial({ color: new THREE.Color().setHSL(k / looks, 0.6, 0.5) });
    m.userData.shared = true;
    return m;
  });
  const edgeLook = new THREE.LineBasicMaterial({ color: 0x222222 });
  edgeLook.userData.shared = true;
  const meshes: THREE.Mesh[] = [];
  for (let k = 0; k < n; k++) {
    // Ten sizes of part, each placed many times along x: the same vertices up to a translation.
    const s = 1 + (k % 10);
    const geo = new THREE.BoxGeometry(s, s, s).translate(k * 20, 0, 0);
    const mesh = new THREE.Mesh(geo, mats[k % looks]);
    mesh.castShadow = true;
    mesh.userData.bodyId = `body${k}`;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeLook);
    edges.userData.bodyId = `body${k}`;
    bodies.add(mesh, edges);
    meshes.push(mesh);
  }
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 1e5);
  camera.position.set(n * 10, -n * 20, n * 10);
  camera.lookAt(n * 10, 0, 0);
  camera.updateMatrixWorld();
  return { root, bodies, meshes, camera, mats };
}

/** The viewport's pick: its raycaster (which sees the batched layer) from the camera through a body's centre. */
function pick(camera: THREE.Camera, objects: THREE.Object3D[], at: THREE.Vector3, layers = true) {
  const ray = new THREE.Raycaster();
  if (layers) ray.layers.enable(BATCHED_LAYER);
  ray.setFromCamera(new THREE.Vector2().copy(at.clone().project(camera)), camera);
  return ray.intersectObjects(objects, false)[0]?.object ?? null;
}

test("500 bodies of 5 materials, with their edges, draw in at most 20 calls; repeated parts share their geometry", () => {
  const { root, bodies, camera } = scene(500, 5);
  assert.equal(drawCallsOf(root, camera), 1000, "unbatched: a call per body and per edge set");
  const batches = new DrawBatches();
  root.add(batches.group);
  const stats = batches.build([bodies]);
  const calls = drawCallsOf(root, camera);
  assert.ok(calls <= 20, `batched: ${calls} calls`);
  assert.equal(stats.batches, 5, "a batch per look");
  assert.equal(stats.lineBatches, 1, "one batch of edges");
  assert.equal(stats.batched, 1000);
  // Body k has look k % 5 and size k % 10: two sizes a look, and the edges have all ten.
  assert.equal(stats.geometries, 5 * 2 + 10, "translated copies draw from one geometry");
  assert.equal(stats.instances, 1000);
});

test("a pick on a batched body returns that body, and its instance maps back to it", () => {
  const { root, bodies, meshes, camera } = scene(500, 5);
  const batches = new DrawBatches();
  root.add(batches.group);
  batches.build([bodies]);
  for (const k of [0, 137, 251, 499]) {
    const centre = new THREE.Box3().setFromObject(meshes[k]!).getCenter(new THREE.Vector3());
    assert.equal(pick(camera, meshes, centre), meshes[k], `the pick at body ${k}'s centre`);
    assert.equal(pick(camera, meshes, centre, false), null, "no camera's layers draw the body's own mesh");
    const owned = batches.group.children.flatMap((b) => {
      const batch = b as THREE.BatchedMesh;
      return Array.from({ length: batch.instanceCount }, (_, i) => batches.bodyAt(batch, i)).filter((o) => o === meshes[k]);
    });
    assert.equal(owned.length, 1, `body ${k} is one instance of one batch`);
  }
});

test("a posed body moves its instance, a hidden one hides it, and a body with a look of its own leaves its batch", () => {
  const { root, bodies, meshes, camera, mats } = scene(100, 2);
  const batches = new DrawBatches();
  root.add(batches.group);
  batches.build([bodies]);
  const before = drawCallsOf(root, camera);
  const body = meshes[42]!;
  const instanceOf = () => {
    for (const b of batches.group.children as THREE.BatchedMesh[])
      for (let i = 0; i < b.instanceCount; i++) if (batches.bodyAt(b, i) === body) return { b, i };
    throw Error("not batched");
  };
  // Posed: a recorded run moves the mesh; its instance draws it where it is.
  body.position.set(5, 6, 7);
  root.updateMatrixWorld();
  batches.sync();
  const { b, i } = instanceOf();
  const m = new THREE.Matrix4();
  b.getMatrixAt(i, m);
  const drawnAt = b.getBoundingBoxAt(b.getGeometryIdAt(i), new THREE.Box3())!.applyMatrix4(m).getCenter(new THREE.Vector3());
  const centre = new THREE.Box3().setFromObject(body).getCenter(new THREE.Vector3());
  assert.ok(drawnAt.distanceTo(centre) < 1e-6, `the instance draws the body where it is: ${drawnAt.toArray()} vs ${centre.toArray()}`);
  assert.equal(pick(camera, meshes, centre), body, "the posed body is picked where it is drawn");
  // Hidden.
  body.visible = false;
  batches.sync();
  assert.equal(b.getVisibleAt(i), false);
  body.visible = true;
  batches.sync();
  assert.equal(b.getVisibleAt(i), true);
  // A look of its own: it draws itself, then goes back when the shared look returns.
  body.material = mats[0]!.clone();
  batches.sync();
  assert.equal(body.layers.mask, 1, "back on the camera's layer");
  assert.equal(b.getVisibleAt(i), false);
  assert.equal(drawCallsOf(root, camera), before + 1);
  body.material = mats[42 % 2]!;
  batches.sync();
  assert.equal(body.layers.mask, 1 << BATCHED_LAYER);
  assert.equal(drawCallsOf(root, camera), before);
  // Its vertices changed (a cloth): it draws itself until the batches are built again.
  (body.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  batches.sync();
  assert.equal(body.layers.mask, 1);
  assert.equal(b.getVisibleAt(i), false);
});

// The care unit's shape: placed files whose bodies hold materials their file cloned (so none is shared), differing by
// base colour only, apart from the metal and the glass.
function placedFiles(files: number, tweak?: (m: THREE.MeshPhysicalMaterial, file: number, slot: number) => void) {
  const root = new THREE.Scene();
  const bodies = new THREE.Group();
  root.add(bodies);
  const meshes: THREE.Mesh[] = [];
  for (let f = 0; f < files; f++) {
    const slots = [
      { roughness: 0.5, metalness: 0 },
      { roughness: 0.5, metalness: 0 },
      { roughness: 0.2, metalness: 1 },
      { roughness: 0.5, metalness: 0, transparent: true, opacity: 0.4 },
    ];
    slots.forEach((s, k) => {
      const m = new THREE.MeshPhysicalMaterial({ ...s, color: new THREE.Color().setHSL(((f * 4 + k) % 72) / 72, 0.6, 0.5) });
      tweak?.(m, f, k);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(f * 3, k * 3, 0), m);
      bodies.add(mesh);
      meshes.push(mesh);
    });
  }
  return { root, bodies, meshes };
}

function instanceOf(batches: DrawBatches, mesh: THREE.Mesh) {
  for (const b of batches.group.children as THREE.BatchedMesh[])
    for (let i = 0; i < b.instanceCount; i++) if (batches.bodyAt(b, i) === mesh) return { b, i };
  throw Error("not batched");
}

test("materials that differ only by base colour share one batch: 18 placed files, 72 batches before and 3 after", () => {
  const { root, bodies, meshes } = placedFiles(18);
  const before = new Set(meshes.map((m) => materialKey(m.material as THREE.Material)));
  assert.equal(before.size, 72, "split by colour: a batch per file and slot");
  const batches = new DrawBatches();
  root.add(batches.group);
  const stats = batches.build([bodies]);
  assert.equal(stats.batches, 3, "opaque rough, metal, glass");
  assert.equal(stats.batched, 72);
  // Each instance draws its body's own colour; the bodies' materials are untouched.
  for (const mesh of meshes) {
    const mat = mesh.material as THREE.MeshPhysicalMaterial;
    const { b, i } = instanceOf(batches, mesh);
    const c = b.getColorAt(i, new THREE.Color());
    assert.ok(Math.abs(c.r - mat.color.r) + Math.abs(c.g - mat.color.g) + Math.abs(c.b - mat.color.b) < 1e-6);
    assert.ok(mat.color.r + mat.color.g + mat.color.b < 3, "the body's material keeps its colour");
    assert.deepEqual((b.material as THREE.MeshPhysicalMaterial).color.toArray(), [1, 1, 1], "the batch's material is white");
  }
  const glass = batches.group.children.find((b) => ((b as THREE.BatchedMesh).material as THREE.Material).transparent) as THREE.BatchedMesh;
  assert.equal(glass.instanceCount, 18);
  assert.equal(glass.sortObjects, true, "transparent instances stay sorted by depth");
});

test("any other difference still splits a batch: roughness, emissive, a map, a shader hook, a side", () => {
  const map = new THREE.Texture();
  const { root, bodies } = placedFiles(18, (m, f, k) => {
    if (k !== 0) return;
    if (f === 0) m.roughness = 0.6;
    if (f === 1) m.emissive.setRGB(0.2, 0, 0);
    if (f === 2) m.map = map;
    if (f === 3) m.onBeforeCompile = () => {};
    if (f === 4) m.side = THREE.DoubleSide;
  });
  const batches = new DrawBatches();
  root.add(batches.group);
  assert.equal(batches.build([bodies]).batches, 3 + 5, "the 3 batches and one for each of the five odd bodies");
});

test("a colour changed in place on a batched body reaches its own instance only", () => {
  const { root, bodies, meshes } = placedFiles(18);
  const batches = new DrawBatches();
  root.add(batches.group);
  batches.build([bodies]);
  const a = instanceOf(batches, meshes[0]!), other = instanceOf(batches, meshes[4]!);
  const otherBefore = other.b.getColorAt(other.i, new THREE.Color()).getHex();
  (meshes[0]!.material as THREE.MeshPhysicalMaterial).color.setHex(0xffc74a);
  batches.sync();
  assert.equal(a.b.getColorAt(a.i, new THREE.Color()).getHex(), new THREE.Color(0xffc74a).getHex());
  assert.equal(other.b.getColorAt(other.i, new THREE.Color()).getHex(), otherBefore);
  assert.equal(meshes[0]!.layers.mask, 1 << BATCHED_LAYER, "still batched, and still the pick's mesh");
});

// A placed 3D document as the page holds it (observed once, `meshFromObservedBodies`), placed 40 times at 40 angles
// as bunker's cartridges are, rebuilt as the page rebuilds an assembly (`rebuildFromObservation`), and drawn as the
// viewport draws mesh bodies: each body's vertices in the world, its mesh at the origin.
function placedAtAngles(placements: number) {
  const shapes = [new THREE.BoxGeometry(3, 5, 7), new THREE.CylinderGeometry(1, 2, 6, 9)];
  const local: MeshBodyData[] = shapes.map((g, k) => ({
    id: `b${k}`,
    featureId: `b${k}`,
    positions: new Float32Array(g.getAttribute("position").array),
    normals: new Float32Array(g.getAttribute("normal").array),
    indices: new Uint32Array(g.getIndex()!.array),
    uv: new Float32Array(g.getAttribute("uv").array),
  }));
  const part = meshFromObservedBodies([], local)!;
  let doc = newDocument();
  const q = new THREE.Quaternion();
  for (let k = 0; k < placements; k++) {
    q.setFromEuler(new THREE.Euler(k * 0.37, k * 0.91, k * 1.3));
    const feature = { id: `cartridge${k}`, name: `cartridge${k}`, type: "externalPart", path: "parts/cartridge.3d.tsx", importer: "3d", operation: "new", placement: { position: [k * 50, 1000 + k, -2000], quaternion: [q.x, q.y, q.z, q.w], scale: 1 } } as ExternalPartRef;
    doc = addFeature(doc, feature);
  }
  const key = linkedModelCacheKey(Object.values(doc.features)[0] as ExternalPartRef);
  const built = rebuildFromObservation(doc, { documentId: doc.id, digest: "", bodies: [], errors: {}, rebuildMs: 0 }, [], {} as never, new Map([[key, part]]));
  const root = new THREE.Scene();
  const bodies = new THREE.Group();
  root.add(bodies);
  const look = new THREE.MeshStandardMaterial();
  look.userData.shared = true;
  const meshes = built.meshBodies.map((mb) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mb.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(mb.normals, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(mb.uv!, 2));
    geo.setIndex(new THREE.BufferAttribute(mb.indices, 1));
    const mesh = new THREE.Mesh(geo, look);
    bodies.add(mesh);
    return mesh;
  });
  return { root, bodies, meshes, part };
}

test("a part placed at 40 angles draws its 2 bodies from 2 geometries, each instance where its body is", () => {
  const { root, bodies, meshes } = placedAtAngles(40);
  assert.equal(meshes.length, 80);
  const batches = new DrawBatches();
  root.add(batches.group);
  const stats = batches.build([bodies]);
  assert.equal(stats.batches, 1);
  assert.equal(stats.instances, 80);
  assert.equal(stats.geometries, 2, "copies turned and moved draw from one geometry (80 before 2026-11-08: only moved copies shared)");
  const at = new THREE.Vector3(), own = new THREE.Vector3(), m = new THREE.Matrix4();
  for (const mesh of meshes) {
    const { b, i } = instanceOf(batches, mesh);
    const range = b.getGeometryRangeAt(b.getGeometryIdAt(i))!;
    b.getMatrixAt(i, m);
    const p = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (const v of [0, Math.floor(p.count / 2), p.count - 1]) {
      at.fromBufferAttribute(b.geometry.getAttribute("position") as THREE.BufferAttribute, range.vertexStart + v).applyMatrix4(m);
      assert.ok(at.distanceTo(own.fromBufferAttribute(p, v)) < 1e-3, `vertex ${v} of a body drawn where the body is (off by ${at.distanceTo(own)})`);
    }
  }
});

test("a batch drops its copy of the vertices once the GPU has it; the bodies keep theirs, and a pick still finds them", () => {
  const { root, bodies, meshes } = placedAtAngles(40);
  const batches = new DrawBatches();
  root.add(batches.group);
  batches.build([bodies]);
  for (const b of batches.group.children as THREE.BatchedMesh[]) {
    const uploaded = [...Object.values(b.geometry.attributes), b.geometry.index!] as THREE.BufferAttribute[];
    const counts = uploaded.map((a) => a.count);
    // What WebGLAttributes calls once it has copied an attribute to the GPU.
    for (const a of uploaded) (a as unknown as { onUploadCallback: () => void }).onUploadCallback.call(a);
    assert.deepEqual(uploaded.map((a) => a.array.length), uploaded.map(() => 0), "no CPU copy left in the batch");
    assert.deepEqual(uploaded.map((a) => a.count), counts, "the counts the draw ranges read are kept");
  }
  // The box of the 19th placement (its cylinder is inside it).
  const target = meshes[36]!;
  assert.ok(target.geometry.getAttribute("position").array.length > 0, "a body keeps the rebuild's vertices");
  const centre = new THREE.Box3().setFromObject(target).getCenter(new THREE.Vector3());
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 1e5);
  camera.position.copy(centre).add(new THREE.Vector3(0, -200, 40));
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  assert.equal(pick(camera, meshes, centre), target, "the pick returns the body's own mesh");
});

test("an observed part makes no merged copy of its bodies for its placements", () => {
  const { part } = placedAtAngles(3);
  const made = Object.getOwnPropertyDescriptor(part, "positions");
  assert.ok(made?.get, "the whole is made on reading");
  // Read, it is every body's vertices in one list.
  assert.equal(part.positions.length, part.bodyMeshes!.reduce((n, b) => n + b.positions.length, 0));
});

// Removing the ceiling of the 1970s office (owner, 2026-11-21): every body left its batch and the batches were built
// again, about a second of the page's thread for 155 bodies. The bodies a rebuild kept keep their batches.
test("a body removed from a batched scene hides its instance and nothing is built again; a new body asks for a build", () => {
  const { root, bodies, meshes, camera } = scene(100, 2);
  const batches = new DrawBatches();
  root.add(batches.group);
  batches.build([bodies]);
  const groups = [...batches.group.children];
  const calls = drawCallsOf(root, camera);
  const gone = meshes[42]!;
  const { b, i } = instanceOf(batches, gone);
  const edges = bodies.children.find((c) => c !== gone && c.userData.bodyId === "body42")!;
  bodies.remove(gone, edges);
  assert.equal(batches.retain([bodies]), true, "the batches still draw every body");
  assert.deepEqual([...batches.group.children], groups, "the same batches: nothing built again");
  assert.equal(b.getVisibleAt(i), false, "the removed body's instance is hidden");
  assert.equal(batches.bodyAt(b, i), null);
  assert.equal(drawCallsOf(root, camera), calls);
  assert.ok(batches.isBatched(meshes[41]!), "a kept body stays in its batch");
  // A body the rebuild made anew draws itself until the batches are built again.
  bodies.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), meshes[0]!.material));
  assert.equal(batches.retain([bodies]), false);
});

// The placed models of an office are instances of their files' geometry (one geometry, each placement its own object and
// matrix; owner, 2026-11-21): a batch draws one copy of each file's material ranges for all its placements, each
// instance where its object stands, and a pick still finds the placement's own object.
test("instances of one geometry of two materials batch as one copy of each range, each where its object stands", () => {
  const root = new THREE.Scene();
  const bodies = new THREE.Group();
  root.add(bodies);
  const geo = new THREE.BoxGeometry(400, 200, 750, 2, 2, 2);
  geo.clearGroups();
  const half = geo.getIndex()!.count / 2;
  geo.addGroup(0, half, 0);
  geo.addGroup(half, half, 1);
  const looks = [new THREE.MeshStandardMaterial({ color: 0x884422 }), new THREE.MeshStandardMaterial({ color: 0x224488 })];
  for (const m of looks) m.userData.shared = true;
  const placed: THREE.Mesh[] = [];
  for (let k = 0; k < 40; k++) {
    const mesh = new THREE.Mesh(geo, looks);
    mesh.position.set(k * 1000, (k % 3) * 900, 0);
    mesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), k / 7);
    mesh.scale.setScalar(1 + (k % 2));
    mesh.userData.bodyId = `mesh_desk-${k}`;
    bodies.add(mesh);
    placed.push(mesh);
  }
  const batches = new DrawBatches();
  root.add(batches.group);
  const stats = batches.build([bodies]);
  assert.equal(stats.batched, 40);
  assert.equal(stats.geometries, 2, "one copy of each material range for the 40 placements");
  assert.equal(stats.instances, 80);
  // Each instance draws where its object stands: the batch's matrix is the object's (its placement).
  for (const batch of batches.group.children as THREE.BatchedMesh[]) {
    const m = new THREE.Matrix4();
    for (let i = 0; i < 40; i++) {
      batch.getMatrixAt(i, m);
      const owner = batches.bodyAt(batch, i)!;
      assert.ok(m.elements.every((x, j) => Math.abs(x - owner.matrixWorld.elements[j]!) < 1e-3 * Math.max(1, Math.abs(x))), `${owner.userData.bodyId}'s instance is at its placement`);
    }
  }
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 1e6);
  camera.position.set(20000, -30000, 20000);
  camera.lookAt(20000, 900, 0);
  camera.updateMatrixWorld();
  const centre = new THREE.Box3().setFromObject(placed[11]!).getCenter(new THREE.Vector3());
  assert.equal(pick(camera, bodies.children, centre)?.userData.bodyId, "mesh_desk-11");
});
