import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { findDriveCompanion } from "./companion";
import {
  colladaImageUris,
  fbxImageUris,
  parseTriangleAsset,
  threeMfUnitScaleMm,
  triangleAssetUnitScaleMm,
} from "./meshAsset";
import { sceneToMesh } from "../ui/decodeGlb";
import { importCadBuffer } from "../ui/importFile";
import { parseImportFile } from "../ui/importMesh";

const ASCII_STL = `solid triangle
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
endsolid triangle`;

test("shared triangle decoder preserves the 3D document's unit conventions", () => {
  assert.equal(triangleAssetUnitScaleMm("gltf"), 1000);
  assert.equal(triangleAssetUnitScaleMm("wrl"), 1000);
  assert.equal(triangleAssetUnitScaleMm("dae"), 1000);
  assert.equal(triangleAssetUnitScaleMm("fbx"), 10);
  assert.equal(triangleAssetUnitScaleMm("3mf"), 1);
  assert.equal(triangleAssetUnitScaleMm("ply"), 1);
  assert.equal(triangleAssetUnitScaleMm("stl"), 1);
  assert.equal(triangleAssetUnitScaleMm("glb", 25.4), 25.4);
  assert.equal(triangleAssetUnitScaleMm("fbx", undefined, 1000), 1000);
});

const TRIANGLE_PLY = `ply
format ascii 1.0
element vertex 3
property float x
property float y
property float z
element face 1
property list uchar int vertex_indices
end_header
0 0 0
2 0 0
0 3 0
3 0 1 2
`;

const POINT_PLY = `ply
format ascii 1.0
element vertex 3
property float x
property float y
property float z
end_header
0 0 0
2 0 0
0 3 0
`;

test("surface PLY uses the shared triangle decoder while faceless PLY stays a point cloud", async () => {
  const surfaceBytes = new TextEncoder().encode(TRIANGLE_PLY).buffer as ArrayBuffer;
  const parsed = await parseTriangleAsset(surfaceBytes, TRIANGLE_PLY, "ply");
  assert.equal(parsed.hasFaces, true);
  assert.equal(sceneToMesh(parsed.scene, "none")?.indices.length, 3);

  const imported = await importCadBuffer(surfaceBytes, "surface.ply");
  assert.equal(imported.kind, "feature");
  if (imported.kind === "feature") assert.equal(imported.feature.type, "meshBody");

  const points = await importCadBuffer(
    new TextEncoder().encode(POINT_PLY).buffer as ArrayBuffer,
    "points.ply",
  );
  assert.equal(points.kind, "feature");
  if (points.kind === "feature") assert.equal(points.feature.type, "pointCloud");
});

test("3MF authored units are read from the package model document", () => {
  const packageBytes = zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "_rels/.rels": strToU8("<Relationships/>"),
    "3D/3dmodel.model": strToU8(
      '<model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources/><build/></model>',
    ),
  });
  assert.equal(
    threeMfUnitScaleMm(
      packageBytes.buffer.slice(
        packageBytes.byteOffset,
        packageBytes.byteOffset + packageBytes.byteLength,
      ),
    ),
    25.4,
  );
});

test("DAE and FBX external texture discovery ignores embedded media and preserves declared paths", () => {
  assert.deepEqual(
    colladaImageUris(`
      <library_images>
        <image id="paint"><init_from>textures/body%20paint.png</init_from></image>
        <image id="embedded"><init_from>data:image/png;base64,AAAA</init_from></image>
      </library_images>
    `),
    ["textures/body%20paint.png"],
  );

  const asciiFbx = `; FBX 7.4.0 project file
Objects: {
  Video: 1, "Video::external", "Clip" {
    Type: "Clip"
    FileName: "C:\\\\artist\\\\textures\\\\metal.png"
    RelativeFilename: "textures\\\\metal.png"
  }
  Video: 2, "Video::embedded", "Clip" {
    FileName: "embedded.png"
    Content: "AAAA"
  }
}`;
  const bytes = new TextEncoder().encode(asciiFbx).buffer as ArrayBuffer;
  assert.deepEqual(fbxImageUris(bytes, asciiFbx), ["textures\\metal.png"]);
});

test("DAE remote resources are refused rather than falling through to a network fetch", async () => {
  const dae = `
    <COLLADA>
      <library_images><image><init_from>https://cdn.example/paint.png</init_from></image></library_images>
    </COLLADA>`;
  await assert.rejects(
    parseTriangleAsset(new TextEncoder().encode(dae).buffer as ArrayBuffer, dae, "dae"),
    /remote texture.*not fetched/i,
  );
});

test("non-indexed STL remains a triangle mesh instead of defaulting to a point cloud", async () => {
  const file = new File([ASCII_STL], "triangle.stl", { type: "model/stl" });
  const parsed = await parseImportFile(file);
  assert.equal(parsed.kind, "mesh");
  if (parsed.kind !== "mesh") return;
  assert.equal(parsed.pointsCandidate, false);
  assert.equal(parsed.stats.tris, 1);

  const bytes = await file.arrayBuffer();
  const shared = await parseTriangleAsset(bytes, ASCII_STL, "stl");
  assert.equal(sceneToMesh(shared.scene, "none")?.indices.length, 3);
});

test("external glTF companions fail with actionable guidance when unavailable", async () => {
  const text = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ uri: "mesh.bin", byteLength: 12 }],
  });
  await assert.rejects(
    parseTriangleAsset(new TextEncoder().encode(text).buffer, text, "gltf"),
    /companion file "mesh\.bin".*self-contained GLB/i,
  );
});

test("VRML ImageTexture bytes load only through the companion reader", async () => {
  class FakeImage {
    complete = false;
    crossOrigin = "";
    private value = "";
    private readonly listeners = new Map<string, Set<(this: FakeImage) => void>>();
    addEventListener(type: string, listener: (this: FakeImage) => void) {
      const listeners = this.listeners.get(type) ?? new Set();
      listeners.add(listener);
      this.listeners.set(type, listeners);
    }
    removeEventListener(type: string, listener: (this: FakeImage) => void) {
      this.listeners.get(type)?.delete(listener);
    }
    set src(value: string) {
      this.value = value;
      queueMicrotask(() => {
        this.complete = true;
        for (const listener of this.listeners.get("load") ?? []) listener.call(this);
      });
    }
    get src() {
      return this.value;
    }
    get currentSrc() {
      return this.value;
    }
  }
  const previousDocument = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => ({ getContext: () => null }),
      createElementNS: (_namespace: string, name: string) =>
        name === "img" ? new FakeImage() : { getContext: () => null },
    },
  });
  try {
    const wrl = `#VRML V2.0 utf8
Shape {
  appearance Appearance { texture ImageTexture { url "textures/board.png" } }
  geometry IndexedFaceSet {
    coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] }
    texCoord TextureCoordinate { point [ 0 0, 1 0, 0 1 ] }
    coordIndex [ 0, 1, 2, -1 ]
  }
}`;
    const requested: string[] = [];
    const parsed = await parseTriangleAsset(
      new TextEncoder().encode(wrl).buffer as ArrayBuffer,
      wrl,
      "wrl",
      {
        readCompanion: async (uri) => {
          requested.push(uri);
          return new Uint8Array([137, 80, 78, 71]).buffer;
        },
      },
    );
    assert.deepEqual(requested, ["textures/board.png"]);
    let map: import("three").Texture | null = null;
    parsed.scene.traverse((object) => {
      const material = (object as import("three").Mesh).material as
        | import("three").MeshPhongMaterial
        | undefined;
      if (material?.map) map = material.map;
    });
    assert.ok(map, "VRML surface retains its asynchronously loaded external texture");
    const loadedMap = map as import("three").Texture;
    assert.match((loadedMap.image as FakeImage).src, /^blob:/);
  } finally {
    if (previousDocument === undefined) Reflect.deleteProperty(globalThis, "document");
    else
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: previousDocument,
      });
  }
});

test("Drive companion lookup resolves encoded relative paths beside the source", () => {
  const files = [
    {
      id: "model",
      name: "assembly.gltf",
      path: "projects/robot",
      type: "other" as const,
      ownerType: "user",
      ownerId: "owner",
    },
    {
      id: "mesh",
      name: "body mesh.bin",
      path: "projects/robot/buffers",
      type: "other" as const,
      ownerType: "user",
      ownerId: "owner",
    },
  ];
  assert.equal(
    findDriveCompanion(
      { fileId: "model", fileName: "assembly.gltf" },
      "buffers/body%20mesh.bin?rev=2",
      files,
    )?.id,
    "mesh",
  );
});
