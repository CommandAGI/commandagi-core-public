// THE DATA FILES OF A 3D DOCUMENT IN CODE — images (baked overlay textures, sticker images, imported material
// textures) are files beside the `.3d.tsx`, named by relative path, never data-URLs in the code. Invariants pinned:
// threeDCode → run → openDeclared restores every image byte-for-byte and the document means the same, the code names
// each image by its relative path, writing is byte-stable, and a missing image is an error.
//
// Run:  pnpm --filter @commandagi/app-3d-design test
import assert from "node:assert/strict";
import { test } from "node:test";

import { runCodeSource } from "@commandagi/document/code/runner";
import { openDeclared, threeDCode, type ThreeDWrite } from "./data-files";
import { threeDMeaning } from "./code-source";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

// A 1x1 PNG (valid data-URL) used as a paint texture + a sticker asset.
const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function paintedDoc(): ThreeDDocument {
  const doc = {
    id: "doc_paint",
    name: "Painted",
    units: "mm",
    planes: {},
    features: { f1: { id: "f1", name: "Box", type: "extrude", profile: { sketch: "s1" }, distance: 10, operation: "new" } },
    parameters: {},
    bodyMeta: {
      body_a: {
        name: "Body A",
        visible: true,
        paint: {
          tex: PNG_DATA_URL,
          doc: { assets: { sticker_1: { data: PNG_DATA_URL, mime: "image/png" } } },
        },
      },
    },
  };
  return doc as unknown as ThreeDDocument;
}

function texturedMeshDoc(): ThreeDDocument {
  return {
    id: "doc_materials",
    name: "Imported materials",
    units: "mm",
    planes: {},
    features: {
      mesh_1: {
        id: "mesh_1",
        name: "Imported GLB",
        type: "meshBody",
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        indices: [0, 1, 2],
        sourceMaterials: [
          {
            kind: "standard",
            textures: {
              map: { kind: "image", data: PNG_DATA_URL },
              normalMap: {
                kind: "data",
                width: 1,
                height: 1,
                data: btoa(String.fromCharCode(128, 128, 255, 255)),
                format: 1023,
                type: 1009,
              },
              roughnessMap: {
                kind: "compressed",
                width: 4,
                height: 4,
                format: 33776,
                type: 1009,
                mipmaps: [
                  {
                    width: 4,
                    height: 4,
                    data: btoa(String.fromCharCode(1, 2, 3, 4)),
                  },
                ],
              },
            },
          },
        ],
        materialGroups: [{ start: 0, count: 3, materialIndex: 0 }],
      },
    },
    parameters: {},
    bodyMeta: {},
  } as ThreeDDocument;
}

const ok = (w: ThreeDWrite) => {
  if (w.kind !== "ok") assert.fail(w.reason);
  return w;
};
const reopen = (name: string, w: Extract<ThreeDWrite, { kind: "ok" }>) =>
  openDeclared(runCodeSource({ path: `${name}.3d.tsx`, source: w.text, inputs: {} }).graph, async (path) => w.files[path] ?? null);

test("threeDCode → run → openDeclared restores paint data-URLs byte-for-byte", async () => {
  const doc = paintedDoc();
  const original = structuredClone(doc);
  const back = await reopen("Painted", ok(threeDCode(doc, "Painted")));
  assert.equal(threeDMeaning(back), threeDMeaning(original), "the code declares the same document");
  assert.deepEqual(back.bodyMeta, original.bodyMeta, "every image back as the data-URL the editor works with");
  assert.deepEqual(doc, original, "source document untouched");
});

test("images are data files and the code names them by relative path", () => {
  const written = ok(threeDCode(paintedDoc(), "Painted"));
  assert.deepEqual(Object.keys(written.files).sort(), [
    "Painted.assets/paint/body_a/sticker_1.png",
    "Painted.assets/paint/body_a/tex.png",
  ]);
  assert.ok(written.text.includes(`tex: { $file: "Painted.assets/paint/body_a/tex.png", mime: "image/png" }`), written.text);
  assert.ok(!written.text.includes("data:image"), "no data-URL in the code");
});

test("writing is BYTE-STABLE", () => {
  assert.equal(ok(threeDCode(paintedDoc(), "a")).text, ok(threeDCode(paintedDoc(), "a")).text);
});

test("imported material textures are files and survive a write and a reopen byte-for-byte", async () => {
  const doc = texturedMeshDoc();
  const original = structuredClone(doc);
  const written = ok(threeDCode(doc, "Imported"));
  assert.deepEqual(Object.keys(written.files).sort(), [
    "Imported.assets/materials/mesh_1/0/map.png",
    "Imported.assets/materials/mesh_1/0/normalMap.pixels",
    "Imported.assets/materials/mesh_1/0/roughnessMap.0.mip",
  ]);
  const back = await reopen("Imported", written);
  assert.deepEqual(back.features.mesh_1, original.features.mesh_1);
  assert.deepEqual(doc, original, "writing never mutates the live imported feature");
});

test("openDeclared reads the images through the host; a missing one is an error naming it", async () => {
  const written = ok(threeDCode(paintedDoc(), "Painted"));
  const graph = runCodeSource({ path: "Painted.3d.tsx", source: written.text, inputs: {} }).graph;
  await assert.rejects(openDeclared(graph, async () => null), /Painted\.assets\/paint\/body_a/);
});

test("a document with nothing to hold in a data file is code alone", () => {
  const plain = {
    id: "np",
    name: "NoPaint",
    units: "mm",
    planes: {},
    features: {},
    parameters: {},
    bodyMeta: { body_a: { name: "A", visible: true } },
  } as unknown as ThreeDDocument;
  assert.deepEqual(ok(threeDCode(plain, "np")).files, {});
});
