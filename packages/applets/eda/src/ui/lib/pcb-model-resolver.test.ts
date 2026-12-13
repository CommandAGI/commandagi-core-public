import assert from "node:assert/strict";
import test from "node:test";
import { createPcbModelResolver } from "./pcb-model-resolver";
import type { RefFileMeta } from "@commandagi/document/references";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
const bytes = (value: string) => new TextEncoder().encode(value).buffer;
const file = (id: string, path: string, name: string, ownerId = "me"): RefFileMeta => ({
  type: "model",
  id,
  path,
  name,
  ownerId,
  ownerType: "user",
});
const reference = (fileName: string, fileId?: string): ExternalPartRef => ({
  id: "part",
  type: "externalPart",
  name: "Part",
  fileName,
  fileId,
  placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  operation: "new",
});

test("qualified model path outranks an earlier basename decoy and resolves companions beside the selected model", async () => {
  const files = [
    file("decoy", "unrelated", "part.gltf"),
    file("model", "vendor/Package.3dshapes", "part.gltf"),
    file("buffer", "vendor/Package.3dshapes", "part.bin"),
    file("other-owner", "vendor/Package.3dshapes", "part.bin", "other"),
  ];
  const reads: string[] = [];
  const resolver = createPcbModelResolver({
    listFiles: async () => files,
    readFileById: async (id) => {
      reads.push(id);
      return bytes(id);
    },
    readSibling: async () => bytes("wrong board-folder companion"),
  });
  const ref = reference("${KICAD9_3DMODEL_DIR}/Package.3dshapes/part.gltf");
  assert.deepEqual(await resolver.resolvePart(ref), bytes("model"));
  assert.deepEqual(await resolver.resolveCompanion(ref, "part.bin"), bytes("buffer"));
  assert.deepEqual(reads, ["model", "buffer"]);
});

test("ambiguous basename and duplicate qualified paths refuse without fetching either model", async () => {
  let reads = 0;
  for (const files of [
    [file("a", "one", "part.step"), file("b", "two", "part.step")],
    [file("a", "vendor", "part.step"), file("b", "vendor", "part.step", "other")],
  ]) {
    const resolver = createPcbModelResolver({
      listFiles: async () => files,
      readFileById: async () => {
        reads++;
        return bytes("wrong");
      },
    });
    await assert.rejects(resolver.resolvePart(reference("vendor/part.step")), /ambiguous/i);
  }
  assert.equal(reads, 0);
});

test("an explicit inaccessible file ID never silently rebinds to a same-name file", async () => {
  const reads: string[] = [];
  const resolver = createPcbModelResolver({
    listFiles: async () => [file("replacement", "", "part.step")],
    readFileById: async (id) => {
      reads.push(id);
      return id === "denied" ? null : bytes("wrong");
    },
    readSibling: async () => bytes("wrong"),
  });
  assert.equal(await resolver.resolvePart(reference("part.step", "denied")), null);
  assert.deepEqual(reads, ["denied"]);
});

test("each document/host resolver owns its listings; failed listings can retry", async () => {
  let attempts = 0;
  const first = createPcbModelResolver({
    listFiles: async () => {
      if (++attempts === 1) throw new Error("offline");
      return [file("first", "", "part.step")];
    },
    readFileById: async (id) => bytes(id),
  });
  await assert.rejects(first.resolvePart(reference("part.step")), /offline/);
  assert.deepEqual(await first.resolvePart(reference("part.step")), bytes("first"));
  const next = createPcbModelResolver({
    listFiles: async () => [file("next", "", "part.step")],
    readFileById: async (id) => bytes(id),
  });
  assert.deepEqual(await next.resolvePart(reference("part.step")), bytes("next"));
});

test("the shared production glTF decoder consumes the resolved model's authorized buffer", async () => {
  const { resolveLinkedModel } = await import("@commandagi/app-3d-design/ui/model/linkedAsset");
  if (typeof globalThis.ProgressEvent === "undefined") {
    Object.defineProperty(globalThis, "ProgressEvent", {
      configurable: true,
      value: class extends Event {
        loaded = 0;
        total = 0;
      },
    });
  }
  const buffer = new Float32Array([0, 0, 0, 0.001, 0, 0, 0, 0.002, 0]).buffer;
  const source = bytes(
    JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: 36, uri: "part.bin" }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 0],
          max: [0.001, 0.002, 0],
        },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    }),
  );
  const reads: string[] = [];
  const resolver = createPcbModelResolver({
    listFiles: async () => [
      file("model", "vendor", "part.gltf"),
      file("bin", "vendor", "part.bin"),
    ],
    readFileById: async (id) => {
      reads.push(id);
      return id === "model" ? source : buffer;
    },
  });
  const ref = reference("vendor/part.gltf");
  const model = await resolver.resolvePart(ref);
  assert.ok(model);
  const result = await resolveLinkedModel(model, ref, {
    readCompanion: (uri) => resolver.resolveCompanion(ref, uri),
  });
  assert.equal(result.geometry.kind, "mesh");
  if (result.geometry.kind !== "mesh") throw new Error("no actual mesh");
  assert.equal(result.geometry.indices.length, 3);
  assert.ok(
    Math.abs(Math.max(...result.geometry.positions) - 2) < 1e-6,
    "glTF metres became the actual 2mm mesh",
  );
  assert.deepEqual(reads, ["model", "bin"]);
  const nestedSource = bytes(
    new TextDecoder().decode(source).replace('"part.bin"', '"data/part.bin"'),
  );
  const unrelatedReads: string[] = [];
  const siblingResolver = createPcbModelResolver({
    readSibling: async (name) => (name === "part.gltf" ? nestedSource : null),
    listFiles: async () => [
      file("decoy-model", "elsewhere", "part.gltf"),
      file("decoy-buffer", "elsewhere/data", "part.bin"),
    ],
    readFileById: async (id) => {
      unrelatedReads.push(id);
      return buffer;
    },
  });
  const sibling = reference("part.gltf");
  const siblingBytes = await siblingResolver.resolvePart(sibling);
  assert.ok(siblingBytes);
  await assert.rejects(
    resolveLinkedModel(siblingBytes, sibling, {
      readCompanion: (uri) => siblingResolver.resolveCompanion(sibling, uri),
    }),
    /missing|not found|unavailable|resolve/i,
  );
  assert.deepEqual(unrelatedReads, [], "the actual decoder cannot ingest another model's buffer");
});

test("an exact full path wins over the same suffix in a nested directory", async () => {
  const resolver = createPcbModelResolver({
    listFiles: async () => [
      file("nested", "nested/vendor", "part.step"),
      file("exact", "vendor", "part.step"),
    ],
    readFileById: async (id) => bytes(id),
  });
  assert.deepEqual(await resolver.resolvePart(reference("vendor/part.step")), bytes("exact"));
});

test("a sibling-read model never adopts another same-name model's nested companion", async () => {
  const reads: string[] = [];
  const resolver = createPcbModelResolver({
    readSibling: async () => bytes("actual board-local model"),
    listFiles: async () => [
      file("other-model", "other-folder", "part.gltf"),
      file("other-buffer", "other-folder/data", "part.bin"),
    ],
    readFileById: async (id) => {
      reads.push(id);
      return bytes("wrong model's buffer");
    },
  });
  const ref = reference("part.gltf");
  await resolver.resolvePart(ref);
  assert.equal(
    await resolver.resolveCompanion(ref, "data/part.bin"),
    null,
    "no board identity means the nested source is unresolvable",
  );
  assert.deepEqual(reads, []);
});

test("a sibling model's nested buffer uses the exact board owner and folder metadata", async () => {
  const reads: string[] = [];
  const resolver = createPcbModelResolver({
    fileId: "board",
    readSibling: async () => bytes("board-local model"),
    listFiles: async () => [
      file("board", "project", "board.edax"),
      file("model", "project", "part.gltf"),
      file("buffer", "project/data", "part.bin"),
      file("foreign-model", "other", "part.gltf"),
      file("foreign-buffer", "other/data", "part.bin"),
    ],
    readFileById: async (id) => {
      reads.push(id);
      return bytes(id);
    },
  });
  const ref = reference("part.gltf");
  await resolver.resolvePart(ref);
  assert.deepEqual(await resolver.resolveCompanion(ref, "data/part.bin"), bytes("buffer"));
  assert.deepEqual(reads, ["buffer"]);
});
