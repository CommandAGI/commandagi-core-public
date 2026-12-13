// A captured place's tile, written by the capture pipeline (geo-core encodeSpz, gzipped), reads back in the app's one
// `.spz` reader as the viewer reads it: every column in Niantic's order, to the bytes' precision.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { emptyCloud, encodeSpz, shRest } from "@commandagi/geo-core/splats";
import { parseSpz, parseSpzRaw } from "./splatCompressed";

test("a capture tile written by the pipeline reads back in the 3D app's .spz reader", () => {
  const n = 3, degree = 3, rest = shRest(degree);
  const c = emptyCloud(n, degree);
  c.positions.set([1.5, -2.25, 30.125, -300, 7, 0, 0.001, 1999, -5]);
  c.scales.set([0.05, 0.2, 0.01, 1, 1, 1, 0.003, 0.5, 8]);
  // w x y z; the second with w < 0 (the file keeps w ≥ 0: the same rotation).
  const s = Math.SQRT1_2;
  c.rotations.set([1, 0, 0, 0, -0.5, 0.5, 0.5, 0.5, s, 0, s, 0]);
  c.colors.set([0.2, 0.4, 0.6, 0.8, 1, 0, 0, 1, 0.5, 0.5, 0.5, 0.1]);
  for (let k = 0; k < c.sh.length; k++) c.sh[k] = Math.sin(k) * 0.9;
  const file = gzipSync(encodeSpz(c));
  assert.throws(() => parseSpz(new Uint8Array(file).buffer), /caller must inflate/);
  const raw = gunzipSync(file);
  const f = parseSpzRaw(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), "tile");
  assert.equal(f.count, n);
  assert.equal(f.shDegree, degree);
  for (let i = 0; i < n * 3; i++) {
    assert.ok(Math.abs(f.positions[i]! - c.positions[i]!) <= 0.5 / 4096 + 1e-9, `position ${i}: ${f.positions[i]} vs ${c.positions[i]}`);
    // A log byte is a sixteenth of e: within 3.2 % either way.
    assert.ok(Math.abs(Math.log(f.scales[i]! / c.scales[i]!)) <= 1 / 32 + 1e-9, `scale ${i}: ${f.scales[i]} vs ${c.scales[i]}`);
  }
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(f.colors[i * 4 + k]! - Math.min(1, c.colors[i * 4 + k]!)) <= 0.013, `colour ${i}.${k}: ${f.colors[i * 4 + k]}`);
    assert.ok(Math.abs(f.colors[i * 4 + 3]! - c.colors[i * 4 + 3]!) <= 1 / 255, `alpha ${i}`);
    // The reader's rotations are x y z w; the same rotation as the cloud's (w x y z), up to sign.
    const q = [c.rotations[i * 4 + 1]!, c.rotations[i * 4 + 2]!, c.rotations[i * 4 + 3]!, c.rotations[i * 4]!];
    const r = f.rotations.slice(i * 4, i * 4 + 4);
    const dot = Math.abs(q.reduce((a, v, k) => a + v * r[k]!, 0));
    assert.ok(dot > 0.999, `rotation ${i}: ${r} vs ${q}`);
  }
  for (let k = 0; k < n * rest * 3; k++) assert.ok(Math.abs(f.sh![k]! - c.sh[k]!) <= 0.5 / 128 + 1e-9, `sh ${k}: ${f.sh![k]} vs ${c.sh[k]}`);
});
