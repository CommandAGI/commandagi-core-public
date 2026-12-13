// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE ANCHOR. hm08 and its macro targets are EXACTLY mirror-symmetric: all 19,158 vertices pair, every
// one of them unambiguously, and the residual is **0 in double precision** — not "within a tolerance",
// zero. That is a property of MakeHuman's published data, not of this port, which is what makes it
// usable as an external check.
//
// It matters because it is the ONE property that catches the failures nothing else in this suite sees.
// An off-by-one in the target index differencing, a planar unpack that reads the Y plane where it meant
// X, a weight scaled by the wrong power of ten — every one of those produces a mesh with the right
// vertex count, the right triangle count, plausible bounds, and a body that is subtly wrong everywhere.
// Symmetry breaks on all of them. The final test here proves that by breaking it deliberately.

import { test } from "node:test";
import assert from "node:assert/strict";

import { decodeTarget, encodeTarget, targetDeltas } from "./format";
import { morphBaseMesh, feetOnGround } from "./morph";
import {
  baseMesh,
  fixturePaths,
  mirrorPairs,
  packedTarget,
  packedTargetBytes,
} from "./test-support";

/** The largest |Δ| between a vertex and the reflection of its mirror partner. Should be exactly 0. */
function symmetryResidual(positions: Float64Array, pairs: Int32Array): number {
  let worst = 0;
  for (let v = 0; v < pairs.length; v++) {
    const m = pairs[v];
    worst = Math.max(
      worst,
      Math.abs(positions[v * 3] + positions[m * 3]),
      Math.abs(positions[v * 3 + 1] - positions[m * 3 + 1]),
      Math.abs(positions[v * 3 + 2] - positions[m * 3 + 2]),
    );
  }
  return worst;
}

test("every one of the 19,158 base vertices has exactly one mirror partner, residual 0", () => {
  const base = baseMesh();
  const pairs = mirrorPairs();

  assert.equal(pairs.length, 19158);
  // The pairing is an involution: mirroring twice is the identity. A many-to-one map would still pass a
  // naive "every vertex has a partner" check while silently collapsing the two halves of the body.
  for (let v = 0; v < pairs.length; v++) assert.equal(pairs[pairs[v]], v);
  assert.equal(symmetryResidual(base.positions, pairs), 0);

  // 354 vertices lie on the midline and are their own partner. Stated so a future change that quietly
  // re-meshes the midline seam has to come back here.
  let self = 0;
  for (let v = 0; v < pairs.length; v++) if (pairs[v] === v) self++;
  assert.equal(self, 354);
});

test("every committed macro target is mirror-symmetric to the last bit", () => {
  const base = baseMesh();
  const pairs = mirrorPairs();

  for (const path of fixturePaths()) {
    const target = packedTarget(path);
    const dx = new Float64Array(base.vertexCount);
    const dy = new Float64Array(base.vertexCount);
    const dz = new Float64Array(base.vertexCount);
    for (let i = 0; i < target.indices.length; i++) {
      const v = target.indices[i];
      dx[v] = target.dx[i];
      dy[v] = target.dy[i];
      dz[v] = target.dz[i];
    }
    let worst = 0;
    for (let v = 0; v < base.vertexCount; v++) {
      const m = pairs[v];
      // A displacement mirrors like a vector: x negates, y and z carry across unchanged.
      worst = Math.max(
        worst,
        Math.abs(dx[v] + dx[m]),
        Math.abs(dy[v] - dy[m]),
        Math.abs(dz[v] - dz[m]),
      );
    }
    assert.equal(worst, 0, `${path} is not mirror-symmetric (residual ${worst})`);
  }
});

test("a morphed body is still exactly symmetric — the whole pipeline preserves it", () => {
  const base = baseMesh();
  const pairs = mirrorPairs();
  const applied = fixturePaths().map((path) => ({
    path,
    // Deliberately uneven, non-round weights: an implementation that only survives symmetric round
    // numbers has an arithmetic bug this would otherwise miss.
    weight: 0.3 + (path.length % 7) / 11,
    target: packedTarget(path),
  }));

  const morphed = feetOnGround(base, morphBaseMesh(base, applied));
  assert.equal(morphed.length, base.vertexCount * 3);
  assert.equal(symmetryResidual(morphed, pairs), 0);
});

test("MUST FAIL CONTROL: one quantisation step of corruption breaks the symmetry", () => {
  const base = baseMesh();
  const pairs = mirrorPairs();
  const path = "macrodetails/caucasian-female-young.target";

  // Re-encode the real target with a single delta nudged by ONE step — 0.001 dm, i.e. 0.1 mm, the
  // smallest error the format can even represent. If the anchor cannot see that, it is decoration.
  const rows = targetDeltas(decodeTarget(packedTargetBytes(path)));
  const victim = rows.findIndex((row) => base.positions[row.index * 3] !== 0);
  assert.ok(victim >= 0, "no off-midline delta to corrupt");
  rows[victim] = { ...rows[victim], dx: rows[victim].dx + 0.001 };

  const corrupted = decodeTarget(encodeTarget(rows));
  const dx = new Float64Array(base.vertexCount);
  for (let i = 0; i < corrupted.indices.length; i++) dx[corrupted.indices[i]] = corrupted.dx[i];
  let worst = 0;
  for (let v = 0; v < base.vertexCount; v++) worst = Math.max(worst, Math.abs(dx[v] + dx[pairs[v]]));
  assert.ok(worst > 0, "a one-step corruption slipped past the symmetry check");
});
