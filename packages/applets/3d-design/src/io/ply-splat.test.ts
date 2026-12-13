/**
 * A standard 3DGS `.ply` as a trainer writes it: a real file of 196 splats of Bridgeway in Sausalito, written by
 * gsplat 1.5.3's own exporter (./splat-fixtures/README.md). The 3D app's reader takes its header (the vertex count,
 * every property, the SH bands it carries) and its splats as a `<capture src>` of the Matrix draws them.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parsePlySplat } from "./scientific";

const FIXTURE = new URL("./splat-fixtures/bridgeway-2017-tile-1_-1-level3.ply", import.meta.url);

test("a 3DGS .ply's header gives its splats, their properties and their SH degree, and its splats read as they were trained", async () => {
  const bytes = await readFile(FIXTURE);
  const text = bytes.subarray(0, bytes.indexOf("end_header") + "end_header\n".length).toString("latin1");
  // The header as gsplat writes it: binary little-endian, one vertex element, every property a float.
  assert.match(text, /^ply\nformat binary_little_endian 1\.0\nelement vertex 196\n/);
  const props = [...text.matchAll(/^property float (\S+)$/gm)].map((m) => m[1]);
  const rest = Array.from({ length: 45 }, (_, i) => `f_rest_${i}`);
  assert.deepEqual(props, ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", ...rest, "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]);
  assert.equal(bytes.length - text.length, 196 * props.length * 4, "the body is 196 splats of those floats");

  const f = parsePlySplat(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "bridgeway.ply");
  assert.equal(f.count, 196);
  assert.equal(f.shDegree, 3, "45 rest coefficients: SH to degree 3");
  assert.equal(f.sh?.length, 196 * 15 * 3);
  assert.equal(f.source?.format, "ply-splat");
  // Each splat in the tile's box (capture.json: min [-46.3, -43.25, -15.2], max [19.22, 19.66, 38.49] m), a unit
  // rotation, a positive spread no wider than the box, a colour and an opacity in 0..1.
  for (let i = 0; i < f.count; i++) {
    const p = [f.positions[i * 3]!, f.positions[i * 3 + 1]!, f.positions[i * 3 + 2]!];
    assert.ok(p[0]! > -46.3 && p[0]! < 19.22 && p[1]! > -43.25 && p[1]! < 19.66 && p[2]! > -15.2 && p[2]! < 38.49, `splat ${i} at ${p}`);
    assert.ok(Math.abs(Math.hypot(f.rotations[i * 4]!, f.rotations[i * 4 + 1]!, f.rotations[i * 4 + 2]!, f.rotations[i * 4 + 3]!) - 1) < 1e-5);
    for (let k = 0; k < 3; k++) assert.ok(f.scales[i * 3 + k]! > 0 && f.scales[i * 3 + k]! < 60, `scale ${f.scales[i * 3 + k]}`);
    for (let k = 0; k < 4; k++) assert.ok(f.colors[i * 4 + k]! >= 0 && f.colors[i * 4 + k]! <= 1);
  }
  // A street at 18:30 UTC in March: grey road, walls and shade, not a blank or a saturated cloud.
  const mean = [0, 1, 2].map((k) => Array.from({ length: f.count }, (_, i) => f.colors[i * 4 + k]!).reduce((a, b) => a + b, 0) / f.count);
  mean.forEach((m) => assert.ok(m > 0.05 && m < 0.95, `mean colour ${mean}`));
  assert.ok(f.sh!.some((v) => Math.abs(v) > 1e-3), "the view-dependent colour is carried, not zeros");
});
