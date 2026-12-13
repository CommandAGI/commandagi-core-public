import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { resolveLinkedModel } from "./linkedAsset";
import { findDriveCompanion } from "./companion";
import { importCadBuffer } from "../ui/importFile";
import { parseImportFile } from "../ui/importMesh";
import { newDocument } from "@commandagi/3d-core/document";
import { runCodeSource } from "@commandagi/document/code/runner";
import { threeDCode } from "./data-files";

// Three's browser loader emits ProgressEvent while fetching data/blob resources.
if (typeof globalThis.ProgressEvent === "undefined") {
  class NodeProgressEvent extends Event {
    readonly loaded: number;
    readonly total: number;
    constructor(type: string, init: { loaded?: number; total?: number } = {}) {
      super(type);
      this.loaded = init.loaded ?? 0;
      this.total = init.total ?? 0;
    }
  }
  Object.defineProperty(globalThis, "ProgressEvent", { value: NodeProgressEvent });
}

const WRL = `#VRML V2.0 utf8
Shape {
  geometry IndexedFaceSet {
    coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] }
    coordIndex [ 0, 1, 2, -1 ]
  }
}`;

const bytes = () => new TextEncoder().encode(WRL).buffer as ArrayBuffer;

const STL = `solid triangle
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
endsolid triangle`;

function triangleBin(): ArrayBuffer {
  const out = new ArrayBuffer(42);
  new Float32Array(out, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Uint16Array(out, 36, 3).set([0, 1, 2]);
  return out;
}

function triangleGltf(bufferUri: string): string {
  return JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: 42, uri: bufferUri }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
}

test("linked WRL resolves through the shared 3D runtime with explicit source units", async () => {
  const resolved = await resolveLinkedModel(bytes(), {
    id: "model-a",
    fileName: "${KICAD9_3DMODEL_DIR}/Package.wrl",
    importer: "wrl",
    unitScaleMm: 2.54,
  });
  assert.equal(resolved.format, "wrl");
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind !== "mesh") return;
  assert.ok(Math.abs(Math.max(...resolved.geometry.positions) - 2.54) < 1e-5);
  assert.equal(resolved.geometry.indices.length, 3);
});

test("VRML Inline geometry resolves recursively through companion fallback URLs", async () => {
  const root = `#VRML V2.0 utf8
Shape {
  geometry IndexedFaceSet {
    coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] }
    coordIndex [ 0, 1, 2, -1 ]
  }
}
Transform {
  translation 2 0 0
  children [ Inline { url [ "missing.wrl" "parts/child.wrl" ] } ]
}`;
  const child = `#VRML V2.0 utf8
Shape {
  geometry IndexedFaceSet {
    coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] }
    coordIndex [ 0, 1, 2, -1 ]
  }
}`;
  const requested: string[] = [];
  const resolved = await resolveLinkedModel(
    new TextEncoder().encode(root).buffer as ArrayBuffer,
    { id: "inline-wrl", fileName: "root.wrl", importer: "wrl", unitScaleMm: 1 },
    {
      readCompanion: async (uri) => {
        requested.push(uri);
        if (uri === "missing.wrl") return null;
        if (uri === "parts/child.wrl") {
          return new TextEncoder().encode(child).buffer as ArrayBuffer;
        }
        return null;
      },
    },
  );
  assert.deepEqual(requested, ["missing.wrl", "parts/child.wrl"]);
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind !== "mesh") return;
  assert.equal(resolved.geometry.indices.length, 6);
  assert.equal(Math.max(...resolved.geometry.positions), 3);
});

test("OBJ keeps every MTL material assignment and authored texture coordinate set", async () => {
  const obj = `mtllib materials/board.mtl
v 0 0 0
v 1 0 0
v 0 1 0
v 2 0 0
v 3 0 0
v 2 1 0
vt 0 0
vt 1 0
vt 0 1
usemtl copper
f 1/1 2/2 3/3
usemtl mask
f 4/1 5/2 6/3`;
  const mtl = `newmtl copper
Kd 0.8 0.2 0.1
newmtl mask
Kd 0.1 0.2 0.8`;
  const requested: string[] = [];
  const resolved = await resolveLinkedModel(
    new TextEncoder().encode(obj).buffer as ArrayBuffer,
    { id: "multi-obj", fileName: "board.obj", importer: "obj" },
    {
      readCompanion: async (uri) => {
        requested.push(uri);
        return uri === "materials/board.mtl"
          ? (new TextEncoder().encode(mtl).buffer as ArrayBuffer)
          : null;
      },
    },
  );
  assert.deepEqual(requested, ["materials/board.mtl"]);
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind !== "mesh") return;
  assert.equal(resolved.geometry.sourceMaterials?.length, 2);
  assert.deepEqual(resolved.geometry.materialGroups, [
    { start: 0, count: 3, materialIndex: 0 },
    { start: 3, count: 3, materialIndex: 1 },
  ]);
  assert.deepEqual(
    Array.from(resolved.geometry.sourceUv ?? []),
    [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  );
  const colors = resolved.geometry.sourceMaterials?.map((material) =>
    (material as import("three").MeshPhongMaterial).color.getHexString(),
  );
  assert.deepEqual(colors, ["cc331a", "1a33cc"]);
});

test("direct OBJ import serializes material groups and authored UVs into the meshBody feature", async () => {
  const obj = `mtllib board.mtl
v 0 0 0
v 1 0 0
v 0 1 0
v 2 0 0
v 3 0 0
v 2 1 0
vt 0 0
vt 1 0
vt 0 1
usemtl copper
f 1/1 2/2 3/3
usemtl mask
f 4/1 5/2 6/3`;
  const mtl = `newmtl copper
Kd 0.8 0.2 0.1
newmtl mask
Kd 0.1 0.2 0.8`;
  const imported = await importCadBuffer(
    new TextEncoder().encode(obj).buffer as ArrayBuffer,
    "board.obj",
    {
      readCompanion: async (uri) =>
        uri === "board.mtl" ? (new TextEncoder().encode(mtl).buffer as ArrayBuffer) : null,
    },
  );
  assert.equal(imported.kind, "feature");
  if (imported.kind !== "feature" || imported.feature.type !== "meshBody") return;
  assert.equal(imported.feature.sourceMaterials?.length, 2);
  assert.deepEqual(imported.feature.materialGroups, [
    { start: 0, count: 3, materialIndex: 0 },
    { start: 3, count: 3, materialIndex: 1 },
  ]);
  assert.deepEqual(imported.feature.sourceUv, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(
    imported.feature.sourceMaterials?.map((material) => material.color),
    ["#cc331a", "#1a33cc"],
  );
});

test("binary USD links preserve composed materials and convert the rich scene to the document's axes and mm", async () => {
  const fixture = new Uint8Array(
    readFileSync(new URL("../../io/usd-fixtures/nested-material.usdc", import.meta.url)),
  );
  const resolved = await resolveLinkedModel(
    fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength),
    { id: "usd-panel", fileName: "nested-material.usdc", importer: "usd" },
  );
  assert.equal(resolved.format, "usd");
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind !== "mesh") return;
  assert.deepEqual(
    Array.from(resolved.geometry.positions.slice(0, 9)),
    [10, -30, 20, 30, -30, 20, 30, -30, 30],
  );
  assert.equal(resolved.geometry.sourceMaterials?.length, 1);
  const material = resolved.geometry.sourceMaterials?.[0] as
    | import("three").MeshPhysicalMaterial
    | undefined;
  assert.equal(material?.color.getHexString(), "cc1a0d");
  assert.equal(material?.metalness, 0.25);
  assert.ok(Math.abs((material?.roughness ?? 0) - 0.4) < 1e-6);
  assert.equal(resolved.geometry.sourceUv?.length, 12);
});

test("WRL works through both direct 3D import entry points", async () => {
  const routed = await importCadBuffer(bytes(), "Package.wrl");
  assert.equal(routed.kind, "feature");
  if (routed.kind === "feature") assert.equal(routed.feature.type, "meshBody");

  const parsed = await parseImportFile(new File([WRL], "Package.vrml", { type: "model/vrml" }));
  assert.equal(parsed.kind, "mesh");
  if (parsed.kind === "mesh") {
    assert.equal(parsed.stats.tris, 1);
    assert.deepEqual(parsed.stats.size, [1000, 1000, 0]);
  }
});

test("STL triangle soup remains a surface instead of being misclassified as points", async () => {
  const parsed = await parseImportFile(new File([STL], "triangle.stl", { type: "model/stl" }));
  assert.equal(parsed.kind, "mesh");
  if (parsed.kind !== "mesh") return;
  assert.equal(parsed.pointsCandidate, false);
  assert.equal(parsed.stats.tris, 1);
  assert.deepEqual(parsed.stats.size, [10, 10, 0]);
});

test("glTF uses spec metres and resolves external Drive companion bytes", async () => {
  const binary = triangleBin();
  const source = new TextEncoder().encode(triangleGltf("mesh.bin")).buffer as ArrayBuffer;
  const requested: string[] = [];
  const imported = await importCadBuffer(source, "triangle.gltf", {
    readCompanion: async (uri) => {
      requested.push(uri);
      return uri === "mesh.bin" ? binary : null;
    },
  });
  assert.equal(imported.kind, "feature");
  if (imported.kind !== "feature" || imported.feature.type !== "meshBody") return;
  assert.deepEqual(requested, ["mesh.bin"]);
  assert.equal(Math.max(...imported.feature.positions), 1000);

  const withoutCompanion = await importCadBuffer(source, "triangle.gltf");
  assert.equal(withoutCompanion.kind, "unsupported");
  if (withoutCompanion.kind === "unsupported") {
    assert.match(withoutCompanion.message, /companion file "mesh\.bin"/i);
  }
});

test("embedded glTF works for picker and linked runtime with consistent units", async () => {
  const data = Buffer.from(triangleBin()).toString("base64");
  const gltf = triangleGltf(`data:application/octet-stream;base64,${data}`);
  const picked = await parseImportFile(
    new File([gltf], "triangle.gltf", { type: "model/gltf+json" }),
  );
  assert.equal(picked.kind, "mesh");
  if (picked.kind === "mesh") {
    assert.equal(picked.pointsCandidate, false);
    assert.deepEqual(picked.stats.size, [1000, 1000, 0]);
  }

  const resolved = await resolveLinkedModel(new TextEncoder().encode(gltf).buffer as ArrayBuffer, {
    id: "model-gltf",
    fileName: "triangle.gltf",
    importer: "gltf",
  });
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind === "mesh") {
    assert.equal(Math.max(...resolved.geometry.positions), 1000);
  }
});

test("STEP, IGES, and a 3D document in code retain their exact import contracts", async () => {
  const step = await importCadBuffer(
    new TextEncoder().encode("ISO-10303-21;END-ISO-10303-21;").buffer as ArrayBuffer,
    "part.step",
  );
  assert.equal(step.kind, "solid");
  if (step.kind === "solid") assert.equal(step.format, "step");

  const iges = await resolveLinkedModel(
    new TextEncoder().encode("S      1").buffer as ArrayBuffer,
    { id: "model-iges", fileName: "part.igs", importer: "iges" },
  );
  assert.equal(iges.geometry.kind, "solid");
  if (iges.geometry.kind === "solid") assert.equal(iges.geometry.format, "iges");

  const code = threeDCode(newDocument("Code fixture"), "part");
  if (code.kind !== "ok") assert.fail(code.reason);
  const native = await resolveLinkedModel(
    new TextEncoder().encode(code.text).buffer as ArrayBuffer,
    { id: "model-code", fileName: "part.3d.tsx" },
    { runCode: async (source, path) => runCodeSource({ path, source, inputs: {} }).graph },
  );
  assert.equal(native.format, "3d", "a .3d.tsx is a 3D document by its name");
  assert.equal(native.geometry.kind, "document");
  if (native.geometry.kind === "document") assert.equal(native.geometry.doc.name, "Code fixture");
});

test("a 3DXML placement draws the representation its node names, in mm; a binary one is refused by its node", async () => {
  // tests/workbench/fixtures/3dxml/README.md: Bracket.3DRep is a 20 × 10 × 5 mm box of 12 triangles; Motor.3DRep is binary.
  const cell = readFileSync(new URL("../../../../../../tests/workbench/fixtures/3dxml/cell.3dxml", import.meta.url));
  const buffer = cell.buffer.slice(cell.byteOffset, cell.byteOffset + cell.byteLength) as ArrayBuffer;
  const part = { id: "part-1", path: "cell.3dxml" } as const;
  const bracket = await resolveLinkedModel(buffer, { ...part, node: "Cell.3dxml#3" });
  assert.equal(bracket.format, "3dxml", "a .3dxml is read by its name");
  assert.equal(bracket.geometry.kind, "mesh");
  if (bracket.geometry.kind !== "mesh") return;
  assert.equal(bracket.geometry.indices.length / 3, 12);
  const xs = Array.from(bracket.geometry.positions).filter((_, i) => i % 3 === 0);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [0, 20], "3DXML lengths are mm, unscaled");
  assert.equal(bracket.geometry.normals.length, bracket.geometry.positions.length, "normals are made where the file gives none");
  assert.equal(bracket.geometry.sourceMaterial?.color, "#cc1a1a", "the Face's colour is the part's");
  await assert.rejects(resolveLinkedModel(buffer, { ...part, node: "Cell.3dxml#11" }), /Motor_Rep \(Cell\.3dxml#11\).*binary 3DRep/);
  await assert.rejects(resolveLinkedModel(buffer, { ...part }), /node="<structure file>#<ReferenceRep id>"/);
});

test("a JT placement draws the shape its node names at its finest LOD, in mm; a node that is no shape is refused", async () => {
  // tests/workbench/fixtures/jt/README.md: NIST's MTC box assembly (JT 10.5, public domain); shape 49 is the hex nut.
  const nist = readFileSync(new URL("../../../../../../tests/workbench/fixtures/jt/nist-mtc-assembly.jt", import.meta.url));
  const buffer = nist.buffer.slice(nist.byteOffset, nist.byteOffset + nist.byteLength) as ArrayBuffer;
  const part = { id: "part-1", path: "nist-mtc-assembly.jt" } as const;
  const nut = await resolveLinkedModel(buffer, { ...part, node: "49" });
  assert.equal(nut.format, "jt", "a .jt is read by its name");
  assert.equal(nut.geometry.kind, "mesh");
  if (nut.geometry.kind !== "mesh") return;
  assert.equal(nut.geometry.indices.length / 3, 4010);
  const zs = Array.from(nut.geometry.positions).filter((_, i) => i % 3 === 2);
  assert.deepEqual([Math.min(...zs), Math.round(Math.max(...zs) * 1000) / 1000], [0, 3.2], "JT millimetres, unscaled");
  assert.equal(nut.geometry.normals.length, nut.geometry.positions.length, "the file's normals, one per vertex");
  await assert.rejects(resolveLinkedModel(buffer, { ...part, node: "2" }), /object 2 is not a shape node/);
  await assert.rejects(resolveLinkedModel(buffer, { ...part }), /node="<shape node id>"/);
});

const SYNTHETIC_PARTITION_PARTS: Record<string, string> = {
  "catalog.ts": `export const PANEL_THICKNESS = 60;\nexport const PANEL_HEIGHT = 2200;\n`,
  "catalog-equipment.ts": `import { PANEL_THICKNESS, PANEL_HEIGHT } from "./catalog.ts";\nexport const PARTITION = { thickness: PANEL_THICKNESS, height: PANEL_HEIGHT };\n`,
  "shapes.tsx": `export const Slab = ({ id, w }: { id: string; w: number }) => (\n  <sketch id={id + "_sk"} plane={{ type: "datum", plane: "XY" }}>\n    <point id={id + "_o"} x={0} y={0} />\n    <circle id={id + "_c"} center={id + "_o"} radius={w} />\n  </sketch>\n);\nexport const ExtrudeSlab = ({ id, d }: { id: string; d: number }) => (\n  <extrude id={id} profile={{ sketch: id + "_sk" }} distance={d} operation="new" />\n);\n`,
  "partition.3d.tsx": `import { PARTITION } from "./catalog-equipment.ts";\nimport { Slab, ExtrudeSlab } from "./shapes.tsx";\nexport default (\n  <part name="Partition">\n    <Slab id="panel" w={PARTITION.thickness} />\n    <ExtrudeSlab id="panel" d={PARTITION.height} />\n  </part>\n);\n`,
};

const readSyntheticPart = async (uri: string): Promise<ArrayBuffer | null> => {
  const key = uri.replace(/^\.\//, "");
  const src = SYNTHETIC_PARTITION_PARTS[key];
  if (src === undefined) return null;
  const buf = new TextEncoder().encode(src);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
};

test("a placed .3d.tsx runs with the files it imports beside it (partition placed by path)", async () => {
  // partition.3d.tsx imports ./catalog-equipment.ts (which imports ./catalog.ts) and
  // ./shapes.tsx. Its assembly places it as <externalPart path="parts/partition.3d.tsx" importer="3d">, with no fileName.
  const bytes = (await readSyntheticPart("partition.3d.tsx"))!;
  const ran: string[] = [];
  const resolved = await resolveLinkedModel(
    bytes,
    { id: "partition", path: "parts/partition.3d.tsx", importer: "3d" },
    {
      readCompanion: readSyntheticPart,
      runCode: async (source, path, files) => {
        ran.push(path, ...Object.keys(files ?? {}).sort());
        return runCodeSource({ path, source, inputs: {}, ...(files ? { files } : {}) }).graph;
      },
    },
  );
  assert.deepEqual(ran, ["partition.3d.tsx", "catalog-equipment.ts", "catalog.ts", "shapes.tsx"], "run under its own name, given each file it imports");
  assert.equal(resolved.geometry.kind, "document");
  if (resolved.geometry.kind !== "document") return;
  const bodies = Object.values(resolved.geometry.doc.features).filter((f) => f.type === "extrude");
  assert.ok(bodies.length > 0, "the partition's extruded panels are features of the placed document");
});

test("a .3d.tsx placed by a fileName in another folder reads its imports beside itself (a hall placing ../library/…)", async () => {
  const ran: string[] = [];
  const resolved = await resolveLinkedModel((await readSyntheticPart("partition.3d.tsx"))!, { id: "partition", fileName: "../design/parts/partition.3d.tsx", importer: "3d" }, {
    readCompanion: readSyntheticPart,
    runCode: async (source, path, files) => {
      ran.push(path, ...Object.keys(files ?? {}).sort());
      return runCodeSource({ path, source, inputs: {}, ...(files ? { files } : {}) }).graph;
    },
  });
  assert.deepEqual(ran, ["partition.3d.tsx", "catalog-equipment.ts", "catalog.ts", "shapes.tsx"]);
  assert.equal(resolved.geometry.kind, "document");
});

test("Drive companion lookup resolves encoded and parent-relative paths only in scope", () => {
  const files = [
    {
      id: "model",
      name: "part.gltf",
      path: "models/assembly",
      type: "other" as const,
      ownerType: "user",
      ownerId: "owner",
    },
    {
      id: "bin",
      name: "mesh data.bin",
      path: "models/buffers",
      type: "other" as const,
      ownerType: "user",
      ownerId: "owner",
    },
  ];
  assert.equal(
    findDriveCompanion(
      { fileId: "model", fileName: "models/assembly/part.gltf" },
      "../buffers/mesh%20data.bin?download=1",
      files,
    )?.id,
    "bin",
  );
  assert.equal(
    findDriveCompanion({ fileId: "model" }, "https://example.com/mesh.bin", files),
    null,
  );
});

test("a USD part placed by its address composes the layers and textures beside it, read by their addresses", async () => {
  // A library tile from another account's folder places the asset's root layer by its address (the world's library,
  // docs/libraries.md § SimReady assets). The fixture folder stands in for that drive. This is NVIDIA's
  // accessory_eyeglasses_a01 as released: its root layer and its geometry are binary crates.
  const { linkedPartSource } = await import("./linkedPartSource");
  const folder = "cloud://home/user-commandagi/assets/simready/accessory_eyeglasses_a01/simready_usd";
  const fixtures = new URL("../../io/usd-fixtures/simready/nvidia/", import.meta.url);
  const reads: string[] = [];
  const parts = linkedPartSource({
    readSibling: async (at) => {
      reads.push(at);
      if (!at.startsWith(`${folder}/`)) return null;
      try {
        const b = readFileSync(new URL(at.slice(folder.length + 1), fixtures));
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
      } catch {
        return null;
      }
    },
  });
  const ref = {
    id: "eyeglasses",
    path: `${folder}/sm_accessory_eyeglasses_a01_01.usd`,
    importer: "usd" as const,
    type: "externalPart" as const,
    name: "accessory_eyeglasses_a01",
    operation: "new" as const,
  };
  const bytes = await parts.resolvePart(ref as never);
  assert.ok(bytes, "the root layer is read by its address");
  const resolved = await resolveLinkedModel(bytes!, ref, { readCompanion: (uri) => parts.resolveCompanionByPath(ref, uri) });
  assert.equal(resolved.geometry.kind, "mesh");
  if (resolved.geometry.kind !== "mesh") return;
  // OpenUSD composes the asset to 42,168 triangles (usd-fixtures/simready/nvidia/README.md).
  assert.equal(resolved.geometry.indices.length / 3, 42168);
  assert.ok(reads.includes(`${folder}/payloads/geometries.usd`), `the geometry crate is read beside the root (${reads.join(", ")})`);
  assert.ok(reads.some((r) => r.startsWith(`${folder}/Textures/`)), "the textures are read beside it too");
  // The root's PhysX = Enabled variant is composed: its payload is read beside the root, by its path.
  assert.ok(reads.includes(`${folder}/payloads/PhysX/enabled.usda`), reads.join(", "));
  // The fixture holds no textures: the import says so, and that the asset's SDF colliders run as convex hulls.
  assert.deepEqual(
    resolved.warnings.filter((w) => !/^USD: texture Textures\/.* was not found\.$|^USD: MDL .* was not found/.test(w)),
    ["USD: the asset's colliders ask for an SDF or a convex decomposition; the simulation collides each body as convex pieces of its collider triangles (one hull when they are convex)."],
  );
});

test("linkedPartSource retries transient companion errors and coalesces concurrent reads of one path", async () => {
  const { linkedPartSource } = await import("./linkedPartSource");
  let calls = 0;
  const payload = new Uint8Array([1, 2, 3, 4]).buffer;
  const parts = linkedPartSource(
    {
      readSibling: async () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error("HTTP 429 rate limited"), { status: 429 });
        return payload;
      },
    },
    [5, 10],
  );
  const ref = { path: "cloud://home/user-commandagi/assets/polyhaven/models/power_box_01/1k/power_box_01_1k.gltf" };
  const [a, b] = await Promise.all([
    parts.resolveCompanionByPath(ref, "textures/power_box_01_arm_1k.jpg"),
    parts.resolveCompanionByPath(ref, "textures/power_box_01_arm_1k.jpg"),
  ]);
  assert.equal(a, payload);
  assert.equal(b, payload);
  assert.equal(calls, 2, "coalesced into one shared request that retried once after transient 429");
});
