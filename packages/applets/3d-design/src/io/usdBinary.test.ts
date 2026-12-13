import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { Group, Mesh } from "three";
import { importUsdBinaryFile, parseUsdBinary } from "./usdBinary";

const fixture = (extension: "usdc" | "usdz") =>
  new Uint8Array(
    readFileSync(new URL(`./usd-fixtures/nested-material.${extension}`, import.meta.url)),
  );

function setEncryptedFlag(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let offset = 0; offset + 10 <= out.length; offset++) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x04034b50)
      view.setUint16(offset + 6, view.getUint16(offset + 6, true) | 1, true);
    if (signature === 0x02014b50)
      view.setUint16(offset + 8, view.getUint16(offset + 8, true) | 1, true);
  }
  return out;
}

function corruptFirstEntryData(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  const dataOffset = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  out[dataOffset + 20] = out[dataOffset + 20]! ^ 0xff;
  return out;
}

test("real USDC fixture composes hierarchy, xforms, units, axis, UVs, and PreviewSurface material", () => {
  const result = parseUsdBinary("nested-material.usdc", fixture("usdc"));

  assert.ok(result.scene instanceof Group);
  assert.deepEqual(result.stage, { format: "usdc", upAxis: "Y", metersPerUnit: 0.01 });
  assert.equal(result.features.length, 1);
  assert.equal(result.features[0]!.source?.fileName, "nested-material.usdc");
  assert.deepEqual(
    result.features[0]!.positions.slice(0, 9),
    [10, -30, 20, 30, -30, 20, 30, -30, 30],
  );
  assert.equal(result.features[0]!.indices.length, 6);
  assert.equal(result.features[0]!.uv?.length, 12);
  assert.deepEqual(
    result.hierarchy.map((node) => [node.path, node.parentPath]),
    [
      ["/", null],
      ["/Assembly", "/"],
      ["/Assembly/Looks", "/Assembly"],
      ["/Assembly/PanelMount", "/Assembly"],
      ["/Assembly/PanelMount/Panel", "/Assembly/PanelMount"],
    ],
  );
  const panel = result.hierarchy.at(-1)!;
  assert.ok(panel.featureId);
  assert.equal(panel.materialIds?.length, 1);
  assert.equal(result.materials.length, 1);
  assert.equal(result.materials[0]!.baseColor, "#cc1a0d");
  assert.equal(result.materials[0]!.metalness, 0.25);
  assert.ok(Math.abs(result.materials[0]!.roughness! - 0.4) < 1e-6);
});

test("real USDZ fixture selects its first root layer and retains the composed rich Three scene", () => {
  const result = parseUsdBinary("nested-material.usdz", fixture("usdz"));

  assert.deepEqual(result.stage, {
    format: "usdz",
    upAxis: "Y",
    metersPerUnit: 0.01,
    rootLayer: "nested-material.usdc",
  });
  assert.ok(result.scene.getObjectByName("Panel") instanceof Mesh);
  assert.equal(result.features.length, 1);
  assert.deepEqual(
    result.features[0]!.positions,
    parseUsdBinary("same.usdc", fixture("usdc")).features[0]!.positions,
  );
});

test("single-feature compatibility import merges a binary USD scene for the current 3D import pipeline", () => {
  const feature = importUsdBinaryFile("assembly.usdc", fixture("usdc"));
  assert.equal(feature?.type, "meshBody");
  assert.equal(feature?.source?.fileName, "assembly.usdc");
  assert.equal(importUsdBinaryFile("assembly.obj", fixture("usdc")), null);
});

test("USDZ rejects encrypted entries before decompression with the offending entry named", () => {
  assert.throws(
    () => parseUsdBinary("encrypted.usdz", setEncryptedFlag(fixture("usdz"))),
    /USDZ: invalid or unsupported archive \(encrypted entry "nested-material\.usdc" is not supported\)/,
  );
});

test("USDZ rejects corrupt/truncated archives and non-USD root entries precisely", () => {
  const archive = fixture("usdz");
  assert.throws(
    () => parseUsdBinary("crc.usdz", corruptFirstEntryData(archive)),
    /USDZ: corrupt archive \(CRC mismatch for entry "nested-material\.usdc"\)/,
  );
  assert.throws(
    () => parseUsdBinary("truncated.usdz", archive.subarray(0, archive.length - 12)),
    /USDZ: invalid or unsupported archive \(missing end-of-central-directory record\)/,
  );

  const wrongRoot = zipSync({ "readme.txt": strToU8("not a stage") }, { level: 0 });
  assert.throws(
    () => parseUsdBinary("wrong-root.usdz", wrongRoot),
    /first entry "readme\.txt" is not a USD root layer/,
  );
});

test("USDC rejects missing magic and truncated genuine crates as different failures", () => {
  assert.throws(
    () => parseUsdBinary("fake.usdc", strToU8("not a crate")),
    /USDC: invalid binary crate \(missing PXR-USDC magic\)/,
  );
  assert.throws(
    () => parseUsdBinary("truncated.usdc", fixture("usdc").subarray(0, 32)),
    /USDC: corrupt or unsupported OpenUSD data/,
  );
});
