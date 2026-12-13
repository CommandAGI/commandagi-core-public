import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importCadBuffer } from "./importFile";

function fixture(extension: "usda" | "usdc" | "usdz"): ArrayBuffer {
  const bytes = readFileSync(
    fileURLToPath(new URL(`../../io/usd-fixtures/nested-material.${extension}`, import.meta.url)),
  );
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test("a dragged-in stage composes its sibling layers and carries their PNG textures", async () => {
  // The Drive host's reader, over the asset folder the file came from. Reading a sibling is exactly
  // what `resolveCompanion` does in the editor; the fixtures stand in for the Drive's files.
  const root = new URL("../../io/usd-fixtures/simready/", import.meta.url);
  const readCompanion = async (uri: string): Promise<ArrayBuffer | null> => {
    try {
      const bytes = readFileSync(fileURLToPath(new URL(uri, root)));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    } catch {
      return null;
    }
  };
  const bytes = await readCompanion("root.usda");
  assert.ok(bytes);
  const imported = await importCadBuffer(bytes, "root.usda", { readCompanion });
  assert.equal(imported.kind, "feature");
  if (imported.kind !== "feature" || imported.feature.type !== "meshBody") return;
  assert.equal(imported.feature.name, "root");
  assert.ok(imported.feature.positions.length >= 9);
  assert.deepEqual(imported.warnings, []);
  const textures = imported.feature.sourceMaterials?.[0]?.textures;
  assert.equal(textures?.map?.kind, "image");
  assert.equal(textures?.normalMap?.kind, "image");
  assert.equal(textures?.roughnessMap?.channel, 1);
});

test("the shared 3D import route accepts USDA, ambiguous binary .usd, USDC, and USDZ", async () => {
  for (const [name, bytes] of [
    ["stage.usda", fixture("usda")],
    ["stage.usd", fixture("usdc")],
    ["stage.usdc", fixture("usdc")],
    ["stage.usdz", fixture("usdz")],
  ] as const) {
    const imported = await importCadBuffer(bytes, name);
    assert.equal(imported.kind, "feature", `${name} should route into a mesh-body feature`);
    if (imported.kind !== "feature") continue;
    assert.equal(imported.feature.type, "meshBody");
    assert.ok(
      imported.feature.type === "meshBody" && imported.feature.positions.length >= 9,
      `${name} should retain renderable geometry`,
    );
    if (name !== "stage.usda" && imported.feature.type === "meshBody") {
      assert.equal(
        imported.feature.sourceMaterials?.[0]?.color,
        "#cc1a0d",
        `${name} should retain its authored PreviewSurface material`,
      );
      assert.ok(imported.feature.sourceUv?.length, `${name} should retain authored texture UVs`);
    }
  }
});
