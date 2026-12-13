// EXTERNAL PART REBUILD — a LINKED (`externalPart`) component must tessellate into a first-class body
// whose id === the feature id, placed at `feature.placement`, so it is pickable / gizmo-attachable and
// wired to the live constraint solver (isConstraintPart/movePartLive → frame.rigid[featureId]). This
// pins the two invariants the whole feature rests on: (1) body.id === feature.id, (2) the placement
// translation is baked into the OCC shape. Uses a mock OccApi (the real kernel is WASM) that records the
// net translation applied to each shape handle, so the placed transform is observable without OpenCASCADE.
//
// Run:  node --import tsx --test deployments/platform/cloudflare/web-app-worker/src/editors/3d/model/externalPart.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";

import { rebuild, type LoadedPart } from "./rebuild";
import { newDocument } from "@commandagi/3d-core/document";
import { addExternalPart } from "@commandagi/3d-core/assembly";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";

// A shape handle that carries the net translation applied to it, so we can assert the placement landed.
type H = { tag: string; t: [number, number, number] };
const mk = (tag: string): H => ({ tag, t: [0, 0, 0] });

function mockKernel() {
  const occ = {
    makeBox: (_c: unknown, _s: unknown): H => mk("box"),
    translate: (s: H, v: [number, number, number]): H => ({
      tag: s.tag,
      t: [s.t[0] + v[0], s.t[1] + v[1], s.t[2] + v[2]],
    }),
    scale: (s: H): H => s,
    rotate: (s: H): H => s,
    makeCompound: (shapes: H[]): H => ({ tag: "compound", t: [0, 0, 0], ...shapes }),
    fuse: (a: H): H => a,
    cut: (a: H): H => a,
    intersect: (a: H): H => a,
    getSolids: (s: H): H[] => [s],
    getBounds: (_s: H) => ({ min: [0, 0, 0], max: [1, 1, 1] }),
    mesh: (_s: H) => ({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
    }),
  };
  return { occ, gcs: {} } as unknown as import("../kernel").Kernel;
}

test("externalPart (a 3D document as a part) → body with id === feature.id at the placed transform", () => {
  // The linked sub-document: a single box.
  const sub: ThreeDDocument = {
    ...newDocument("Bolt"),
    features: {
      b1: {
        id: "b1",
        name: "Box",
        type: "box",
        center: [0, 0, 0],
        size: [1, 1, 1],
        operation: "new",
      },
    },
  };

  // The assembly doc: one externalPart linking fileId "p1", placed at [5, 0, 0].
  const { doc: base, feature } = addExternalPart(newDocument("Assembly"), {
    fileId: "p1",
    fileName: "bolt.3d.tsx",
    name: "Bolt",
  });
  const doc: ThreeDDocument = {
    ...base,
    features: {
      ...base.features,
      [feature.id]: {
        ...feature,
        placement: { position: [5, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
  };

  const parts = new Map<string, LoadedPart>([
    [linkedModelCacheKey(doc.features[feature.id] as typeof feature), { kind: "document", doc: sub }],
  ]);
  const result = rebuild(doc, mockKernel(), parts);

  // No per-feature errors, and exactly one body carrying the feature id.
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 1);
  const body = result.bodies[0]!;
  assert.equal(
    body.id,
    feature.id,
    "body id must equal the externalPart feature id (end-to-end bodyId)",
  );
  assert.deepEqual(
    (body.shape as unknown as H).t,
    [5, 0, 0],
    "placement translation must be baked into the shape",
  );
});

test("a boolean that names an observed linked part is refused, never made into a body of its own", () => {
  // The hosted site draws a linked part from its own observation — triangles, no b-rep (`observedPart.ts`). A cut that
  // names it has nothing to cut, and `combine()`'s "no bodies" rule then made the CUTTER the body: the assembly drew a
  // solid the file never asked for, with no error. The named operand that produced nothing is the refusal.
  const { doc: base, feature } = addExternalPart(newDocument("Assembly"), {
    fileName: "connector.wrl",
    importer: "wrl",
    name: "Connector",
  });
  const mesh: LoadedPart = {
    kind: "mesh",
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const boolean = (operation: "cut" | "add") => ({
    id: "cutter",
    name: "Cutter",
    type: "box" as const,
    center: [0, 0, 0] as [number, number, number],
    size: [2, 2, 2] as [number, number, number],
    operation,
    consumes: [feature.id],
  });
  for (const operation of ["cut", "add"] as const) {
    const doc = { ...base, features: { ...base.features, [feature.id]: feature, cutter: boolean(operation) } };
    const result = rebuild(doc, mockKernel(), new Map([[linkedModelCacheKey(feature), mesh]]));
    assert.equal(result.errors[feature.id], undefined, "the linked part itself is fine");
    assert.equal(result.bodies.length, 0, `the ${operation} must not become a body`);
    assert.equal(result.meshBodies.length, 1, "the observed part is still drawn");
    assert.match(
      result.errors.cutter ?? "",
      new RegExp(`^Cutter: this ${operation} names ${feature.id}, and none of them left a body\\.`),
    );
  }
});

test("externalPart with no cached geometry → per-feature error (never a silent drop)", () => {
  const { doc, feature } = addExternalPart(newDocument("Assembly"), {
    fileId: "missing",
    name: "Ghost",
  });
  const result = rebuild(doc, mockKernel(), new Map());
  assert.equal(result.bodies.length, 0);
  assert.ok(result.errors[feature.id], "an unresolved linked part must surface an error");
});

test("externalPart with neither fileId nor fileName → per-feature error", () => {
  const { doc, feature } = addExternalPart(newDocument("Assembly"), { name: "Orphan" });
  const result = rebuild(doc, mockKernel(), new Map());
  assert.equal(result.bodies.length, 0);
  assert.ok(result.errors[feature.id], "a part with no source locator must surface an error");
});

test("path-only externalPart resolves without inventing a fileId", () => {
  const { doc, feature } = addExternalPart(newDocument("Assembly"), {
    fileName: "orphan.3d.tsx",
    name: "Orphan",
  });
  const sub: ThreeDDocument = {
    ...newDocument("Part"),
    features: {
      b1: {
        id: "b1",
        name: "Box",
        type: "box",
        center: [0, 0, 0],
        size: [1, 1, 1],
        operation: "new",
      },
    },
  };
  const parts = new Map<string, LoadedPart>([
    [linkedModelCacheKey(feature), { kind: "document", doc: sub }],
  ]);
  const result = rebuild(doc, mockKernel(), parts);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies[0]?.id, feature.id);
});

test("mesh-linked model applies non-uniform XYZ placement before rotation and translation", () => {
  const { doc: base, feature } = addExternalPart(newDocument("Assembly"), {
    fileName: "connector.wrl",
    importer: "wrl",
    name: "Connector",
  });
  const placed = {
    ...feature,
    placement: {
      position: [10, 20, 30] as [number, number, number],
      quaternion: [0, 0, 0, 1] as [number, number, number, number],
      scale: 2,
      scaleXYZ: [2, 3, 4] as [number, number, number],
    },
  };
  const doc = {
    ...base,
    features: { ...base.features, [feature.id]: placed },
  };
  const mesh: LoadedPart = {
    kind: "mesh",
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const result = rebuild(doc, mockKernel(), new Map([[linkedModelCacheKey(placed), mesh]]));
  assert.deepEqual(result.errors, {});
  assert.equal(result.meshBodies.length, 1);
  const positions = result.meshBodies[0]!.positions;
  const triples = Array.from({ length: positions.length / 3 }, (_, i) => [
    positions[i * 3],
    positions[i * 3 + 1],
    positions[i * 3 + 2],
  ]);
  assert.ok(triples.some(([x, y, z]) => x === 14 && y === 20 && z === 30));
  assert.ok(triples.some(([x, y, z]) => x === 10 && y === 26 && z === 30));
});

test("linked mesh rebuild keeps paint-atlas UVs separate from remapped source UVs and material groups", () => {
  const { doc: base, feature } = addExternalPart(newDocument("Textured assembly"), {
    fileName: "panel.obj",
    importer: "obj",
    name: "Panel",
  });
  const mesh: LoadedPart = {
    kind: "mesh",
    // Two disconnected triangles keep material ranges contiguous through the chart unwrap.
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    sourceUv: new Float32Array([0, 0, 1, 0, 0, 1, 0.2, 0.3, 0.8, 0.3, 0.2, 0.9]),
    sourceMaterials: [
      new THREE.MeshStandardMaterial({ color: "red" }),
      new THREE.MeshStandardMaterial({ color: "blue" }),
    ],
    materialGroups: [
      { start: 0, count: 3, materialIndex: 0 },
      { start: 3, count: 3, materialIndex: 1 },
    ],
  };
  const result = rebuild(base, mockKernel(), new Map([[linkedModelCacheKey(feature), mesh]]));
  const rebuilt = result.meshBodies[0]!;
  assert.equal(rebuilt.uv.length, (rebuilt.positions.length / 3) * 2);
  assert.equal(rebuilt.sourceUv?.length, rebuilt.uv.length);
  assert.notDeepEqual(
    Array.from(rebuilt.sourceUv ?? []),
    Array.from(rebuilt.uv),
    "authored texture coordinates must not replace the paint atlas",
  );
  assert.deepEqual(rebuilt.materialGroups, mesh.materialGroups);
  assert.equal(rebuilt.sourceMaterials?.length, 2);
});

test("direct meshBody rebuild retains serializable materials, groups, and authored UVs", () => {
  const feature = {
    id: "mesh_direct",
    name: "Imported panel",
    type: "meshBody" as const,
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 3, 4, 5],
    sourceUv: [0, 0, 1, 0, 0, 1, 0.2, 0.3, 0.8, 0.3, 0.2, 0.9],
    sourceMaterials: [
      { kind: "standard" as const, color: "#ff0000" },
      { kind: "standard" as const, color: "#0000ff" },
    ],
    materialGroups: [
      { start: 0, count: 3, materialIndex: 0 },
      { start: 3, count: 3, materialIndex: 1 },
    ],
  };
  const base = newDocument("Direct material");
  const doc: ThreeDDocument = {
    ...base,
    features: { [feature.id]: feature },
  };
  const rebuilt = rebuild(doc, mockKernel()).meshBodies[0]!;
  assert.deepEqual(rebuilt.sourceMaterialDefs, feature.sourceMaterials);
  assert.deepEqual(rebuilt.materialGroups, feature.materialGroups);
  assert.equal(rebuilt.sourceUv?.length, rebuilt.uv.length);
  assert.notDeepEqual(Array.from(rebuilt.sourceUv ?? []), Array.from(rebuilt.uv));
});

// The 1970s office places 20 files 86 times (owner, 2026-11-21): each placement was unwrapped on its own, 3.5 s of a
// kernel worker's first build. A placement that moves and scales its file uniformly shares the file's atlas.
test("placements of one mesh file share its atlas; a non-uniform scale unwraps its own", () => {
  let doc = newDocument("Office");
  const ids: string[] = [];
  for (const [k, scaleXYZ] of [[0, undefined], [1, undefined], [2, [1, 2, 1]]] as const) {
    const added = addExternalPart(doc, { fileName: "desk.glb", importer: "glb", name: `desk ${k}` });
    const f = added.feature;
    doc = { ...added.doc, features: { ...added.doc.features, [f.id]: { ...f, placement: { position: [k * 1000, 0, 0], quaternion: [0, 0, Math.sin(k / 2), Math.cos(k / 2)], scale: 1 + k, ...(scaleXYZ ? { scaleXYZ } : {}) } } as never } };
    ids.push(f.id);
  }
  const box = new THREE.BoxGeometry(400, 200, 750);
  const mesh: LoadedPart = {
    kind: "mesh",
    positions: box.getAttribute("position").array as Float32Array,
    normals: box.getAttribute("normal").array as Float32Array,
    indices: Uint32Array.from(box.getIndex()!.array),
  };
  const result = rebuild(doc, mockKernel(), new Map([[linkedModelCacheKey(doc.features[ids[0]!] as never), mesh]]));
  assert.deepEqual(result.errors, {});
  const [a, b, c] = ids.map((id) => result.meshBodies.find((m) => m.featureId === id)!);
  assert.equal(a!.uv, b!.uv, "one atlas for both uniform placements");
  assert.notDeepEqual(Array.from(a!.positions), Array.from(b!.positions), "each where it is placed");
  assert.notEqual(c!.uv, a!.uv, "a non-uniform scale is not the file's shape: its own atlas");
  // Memory (owner, 2026-11-21: an office of 86 placements held 665 MB of arrays): the placements share the file's split
  // and are instances of it, each only its placement's matrix; the same arrays at the next rebuild (its view is kept).
  const again = rebuild(doc, mockKernel(), new Map([[linkedModelCacheKey(doc.features[ids[0]!] as never), mesh]]));
  const [a2, b2] = ids.map((id) => again.meshBodies.find((m) => m.featureId === id)!);
  assert.equal(a2!.indices, b2!.indices, "one split for both placements");
  assert.equal(b2!.uv, a!.uv);
});

test("a placed file of units (a factory's cell) builds no body and is no error; a placed file of nothing is one", () => {
  // A workcell: two machines placed as units, no feature of its own (global/factories/library/cells/*).
  const cell: ThreeDDocument = { ...newDocument("Cell"), placements: [{ id: "press", device: "../../devices/press/definition.tsx", position: [0, 0, 0], rotation: 0 }] as ThreeDDocument["placements"] };
  const empty: ThreeDDocument = newDocument("Nothing");
  for (const [sub, error] of [[cell, false], [empty, true]] as const) {
    const { doc, feature } = addExternalPart(newDocument("Facility"), { fileId: "c1", fileName: "cell.3d.tsx", name: "Cell" });
    const result = rebuild(doc, mockKernel(), new Map<string, LoadedPart>([[linkedModelCacheKey(feature), { kind: "document", doc: sub }]]));
    assert.equal(result.bodies.length, 0);
    assert.equal(Object.keys(result.errors).length > 0, error, JSON.stringify(result.errors));
  }
});

// The placements' own moved vertices were the last 180 MB of the 1970s office's arrays (owner, 2026-11-21): a placement
// that moves and scales its file uniformly is an instance of the file's arrays and holds no vertices of its own.
test("a uniform placement of a mesh file is an instance: one set of arrays, each placement its matrix, its vertices where it stands", () => {
  let doc = newDocument("Office");
  const ids: string[] = [];
  const places = [
    { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    { position: [1500, -200, 30], quaternion: [0, 0, Math.sin(0.5), Math.cos(0.5)], scale: 2 },
    { position: [-800, 900, 0], quaternion: [Math.sin(0.3), 0, 0, Math.cos(0.3)], scale: 0.5 },
  ] as const;
  for (const [k, placement] of places.entries()) {
    const added = addExternalPart(doc, { fileName: "chair.glb", importer: "glb", name: `chair ${k}` });
    doc = { ...added.doc, features: { ...added.doc.features, [added.feature.id]: { ...added.feature, placement } as never } };
    ids.push(added.feature.id);
  }
  const box = new THREE.BoxGeometry(400, 200, 750);
  const mesh: LoadedPart = {
    kind: "mesh",
    positions: box.getAttribute("position").array as Float32Array,
    normals: box.getAttribute("normal").array as Float32Array,
    indices: Uint32Array.from(box.getIndex()!.array),
  };
  const parts = new Map([[linkedModelCacheKey(doc.features[ids[0]!] as never), mesh]]);
  const result = rebuild(doc, mockKernel(), parts);
  const bodies = ids.map((id) => result.meshBodies.find((m) => m.featureId === id)!);
  for (const b of bodies) assert.ok(b.instance, `${b.id} is drawn as an instance`);
  assert.equal(bodies[1]!.instance!.positions, bodies[0]!.instance!.positions, "one set of vertices for every placement");
  assert.equal(bodies[2]!.instance!.normals, bodies[0]!.instance!.normals, "and of normals");
  // Its vertices where it stands, as the placement puts them: scaled, turned, then moved.
  for (const [k, b] of bodies.entries()) {
    const p = places[k]!;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...p.position), new THREE.Quaternion(...p.quaternion), new THREE.Vector3(p.scale, p.scale, p.scale));
    assert.deepEqual(Array.from(b.instance!.matrix, (x) => Math.round(x * 1e6) / 1e6), Array.from(m.elements, (x) => Math.round(x * 1e6) / 1e6));
    const local = b.instance!.positions, world = b.positions, v = new THREE.Vector3();
    assert.equal(world.length, local.length);
    for (let i = 0; i < local.length; i += 3) {
      v.set(local[i]!, local[i + 1]!, local[i + 2]!).applyMatrix4(m);
      assert.ok(Math.abs(v.x - world[i]!) < 1e-3 && Math.abs(v.y - world[i + 1]!) < 1e-3 && Math.abs(v.z - world[i + 2]!) < 1e-3, `${b.id} vertex ${i / 3}`);
    }
    const n = b.normals;
    for (let i = 0; i < n.length; i += 3) assert.ok(Math.abs(Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) - 1) < 1e-5, "unit normals where it stands");
  }
  // Moved, a placement is the same arrays with another matrix.
  const moved = { ...doc, features: { ...doc.features, [ids[1]!]: { ...doc.features[ids[1]!], placement: { ...places[1], position: [0, 3000, 0] } } as never } };
  const after = rebuild(moved, mockKernel(), parts).meshBodies.find((m) => m.featureId === ids[1])!;
  assert.equal(after.instance!.positions, bodies[1]!.instance!.positions);
  assert.equal(after.instance!.matrix[12], 0);
  assert.equal(after.instance!.matrix[13], 3000);
});
