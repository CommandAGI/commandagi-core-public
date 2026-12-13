import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createLocalCompanionReader,
  localFilePath,
  localFilesFromDrop,
  localImportPrimaries,
  type LocalImportFile,
} from "./localImportFiles";

function fixture(name: string, path = "", contents = name): LocalImportFile {
  return {
    name,
    webkitRelativePath: path,
    async arrayBuffer() {
      return new TextEncoder().encode(contents).buffer as ArrayBuffer;
    },
  };
}

async function text(bytes: ArrayBuffer | null): Promise<string> {
  assert.ok(bytes);
  return new TextDecoder().decode(bytes);
}

test("nested and encoded companion paths resolve relative to the primary model", async () => {
  const primary = fixture("robot.gltf", "package/models/robot.gltf");
  const bin = fixture("body mesh.bin", "package/buffers/body mesh.bin", "geometry");
  const texture = fixture("albedo.png", "package/textures/albedo.png", "pixels");
  const reader = createLocalCompanionReader(primary, [primary, bin, texture]);

  assert.equal(await text(await reader("../buffers/body%20mesh.bin?rev=2")), "geometry");
  assert.equal(await text(await reader("../textures/albedo.png#image")), "pixels");
});

test("ordinary flat multi-select can resolve a unique nested-resource basename", async () => {
  const primary = fixture("robot.gltf");
  const texture = fixture("albedo.png", "", "pixels");
  const reader = createLocalCompanionReader(primary, [primary, texture]);
  assert.equal(await text(await reader("textures/albedo.png")), "pixels");
});

test("ambiguous flattened basenames are rejected with folder-selection guidance", async () => {
  const primary = fixture("robot.gltf");
  const first = fixture("albedo.png", "red/albedo.png");
  const second = fixture("albedo.png", "blue/albedo.png");
  const reader = createLocalCompanionReader(primary, [primary, first, second]);
  await assert.rejects(reader("textures/albedo.png"), /ambiguous.*containing folder/i);
});

test("missing and non-local companions fail with actionable messages", async () => {
  const primary = fixture("robot.gltf");
  const reader = createLocalCompanionReader(primary, [primary]);
  await assert.rejects(reader("mesh.bin"), /Missing companion.*select or drop.*together/i);
  await assert.rejects(reader("https://example.com/mesh.bin"), /not a relative local file/i);
});

test("primary detection preserves multi-model imports while excluding resources", () => {
  const files = [
    fixture("assembly.gltf"),
    fixture("mesh.bin"),
    fixture("material.mtl"),
    fixture("second.stl"),
    fixture("scan.nii.gz"),
    fixture("albedo.png"),
  ];
  assert.deepEqual(
    localImportPrimaries(files, ["gltf", "stl", "nii"]).map((file) => file.name),
    ["assembly.gltf", "second.stl", "scan.nii.gz"],
  );
  assert.equal(localFilePath(fixture("x.bin", "folder\\nested\\x.bin")), "folder/nested/x.bin");
});

test("folder drops retain nested paths and exhaust batched directory readers", async () => {
  interface FixtureEntry {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    file(success: (file: File) => void): void;
    createReader(): {
      readEntries(success: (entries: FixtureEntry[]) => void): void;
    };
  }
  const asEntry = (name: string, children?: FixtureEntry[], contents = name): FixtureEntry => ({
    name,
    isFile: !children,
    isDirectory: !!children,
    file(success) {
      success(new File([contents], name));
    },
    createReader() {
      let read = false;
      return {
        readEntries(success) {
          success(read ? [] : ((read = true), children ?? []));
        },
      };
    },
  });
  const root = asEntry("robot", [
    asEntry("scene.gltf"),
    asEntry("textures", [asEntry("albedo.png", undefined, "pixels")]),
  ]);
  const files = await localFilesFromDrop({
    items: [{ getAsFile: () => null, webkitGetAsEntry: () => root }],
    files: { length: 0, item: () => null },
  });
  assert.deepEqual(files.map(localFilePath), ["robot/scene.gltf", "robot/textures/albedo.png"]);
  const primary = files[0]!;
  assert.equal(
    await text(await createLocalCompanionReader(primary, files)("textures/albedo.png")),
    "pixels",
  );
});
