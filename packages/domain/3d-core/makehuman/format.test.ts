// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// The int16 repack is claimed LOSSLESS, so it is checked against MakeHuman's own ASCII bytes rather than
// against anything this port produced: parse the upstream text, pack it, unpack it, and require exact
// equality. A fixture we generated ourselves would only prove the codec is self-consistent.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DM_TO_MM,
  TARGET_DELTA_STEP_DM,
  decodeTarget,
  encodeTarget,
  targetDeltas,
  type TargetDelta,
} from "./format";
import {
  asciiTarget,
  baseMesh,
  macroTargetIndex,
  packedTarget,
  packedTargetBytes,
} from "./test-support";

test("int16 repack of a real target is lossless — max error 0.0 mm", () => {
  const { deltas } = asciiTarget();
  // Published in the finding: caucasian-female-young carries a delta for every vertex of the 19,158-vertex
  // base mesh except the eight of the static ground marker.
  assert.equal(deltas.length, 19150);

  const round = targetDeltas(decodeTarget(encodeTarget(deltas)));
  assert.equal(round.length, deltas.length);

  let maxErrorMm = 0;
  for (let i = 0; i < deltas.length; i++) {
    assert.equal(round[i].index, deltas[i].index);
    maxErrorMm = Math.max(
      maxErrorMm,
      Math.abs(round[i].dx - deltas[i].dx) * DM_TO_MM,
      Math.abs(round[i].dy - deltas[i].dy) * DM_TO_MM,
      Math.abs(round[i].dz - deltas[i].dz) * DM_TO_MM,
    );
  }
  // Not "small": ZERO. The corpus carries at most 3 decimals in decimetres and the step is exactly 1e-3 dm,
  // so every value lands on a step. Anything above the float-comparison floor means the step changed.
  assert.ok(maxErrorMm < 1e-9, `max quantisation error ${maxErrorMm} mm, expected 0.0`);
});

test("the staged blob is byte-identical to encoding the upstream ASCII", () => {
  // Closes the loop between the committed .mht fixtures and the ASCII they came from, so every other test
  // in this directory is entitled to trust the packed fixtures.
  const { deltas } = asciiTarget();
  const staged = packedTargetBytes("macrodetails/caucasian-female-young.target");
  assert.deepEqual(Array.from(encodeTarget(deltas)), Array.from(staged));
});

test("first-order index differencing round-trips, including large gaps", () => {
  // The sparse breast targets are the ones with gaps; a differencing bug shows up here and nowhere else.
  const sparse = packedTarget(
    "breast/female-young-averagemuscle-averageweight-maxcup-maxfirmness.target",
  );
  assert.equal(sparse.indices.length, 704);
  assert.equal(sparse.indices[0], 1362);
  assert.equal(sparse.indices[sparse.indices.length - 1], 19053);
  for (let i = 1; i < sparse.indices.length; i++)
    assert.ok(sparse.indices[i] > sparse.indices[i - 1], `indices not ascending at ${i}`);
});

test("an empty target packs to a valid 8-byte blob", () => {
  // Eight of the 564 macro targets are the neutral `universal-…-averagemuscle-averageweight` references and
  // carry no deltas at all. They still have to decode, because the solver names them at neutral sliders.
  const empty = packedTarget(
    "macrodetails/universal-female-young-averagemuscle-averageweight.target",
  );
  assert.equal(empty.indices.length, 0);
  assert.equal(
    packedTargetBytes("macrodetails/universal-female-young-averagemuscle-averageweight.target")
      .byteLength,
    8,
  );
});

test("the encoder refuses what it cannot represent exactly", () => {
  const half: TargetDelta[] = [{ index: 0, dx: TARGET_DELTA_STEP_DM / 2, dy: 0, dz: 0 }];
  assert.throws(() => encodeTarget(half), /not a whole multiple/);

  const huge: TargetDelta[] = [{ index: 0, dx: 40, dy: 0, dz: 0 }];
  assert.throws(() => encodeTarget(huge), /overflows int16/);

  const unsorted: TargetDelta[] = [
    { index: 5, dx: 0, dy: 0, dz: 0 },
    { index: 3, dx: 0, dy: 0, dz: 0 },
  ];
  assert.throws(() => encodeTarget(unsorted), /strictly ascend/);
});

test("the decoder refuses a bad magic and a truncated blob", () => {
  const good = packedTargetBytes("macrodetails/caucasian-female-young.target");
  const wrongMagic = Uint8Array.from(good);
  wrongMagic[0] = 0x58;
  assert.throws(() => decodeTarget(wrongMagic), /magic/);
  assert.throws(() => decodeTarget(good.subarray(0, good.byteLength - 2)), /bytes/);
});

test("the base mesh decodes to hm08's published topology", () => {
  const base = baseMesh();
  // Every one of these is a measured property of makehumancommunity/makehuman@a8bc2d54's base.obj.
  assert.equal(base.vertexCount, 19158);
  assert.equal(base.uvCount, 21334);
  assert.equal(base.faceCount, 18486);
  assert.equal(base.bodyVertexCount, 13380);
  assert.equal(base.groups.length, 139);

  const joints = base.groups.filter((g) => g.name.startsWith("joint-"));
  const helpers = base.groups.filter((g) => g.name.startsWith("helper-"));
  assert.equal(joints.length, 125);
  assert.equal(helpers.length, 13);
  assert.equal(joints.length + helpers.length + 1, base.groups.length);

  // 125 joint cubes of eight vertices each.
  for (const j of joints) assert.equal(j.vertices.length, 8, `${j.name} is not an 8-vertex cube`);

  const body = base.groups.find((g) => g.name === "body");
  assert.ok(body);
  assert.equal(body.faces.length, 13378);
  assert.equal(body.vertices.length, 13380);
  assert.equal(body.vertices[0], 0);
  assert.equal(body.vertices[body.vertices.length - 1], 13379);
});

test("base mesh positions survive the int32 repack at 1e-4 dm", () => {
  const base = baseMesh();
  // base.obj carries four decimals; every decoded coordinate must land back on that grid exactly.
  let worst = 0;
  for (const value of base.positions) {
    const steps = value * 10_000;
    worst = Math.max(worst, Math.abs(steps - Math.round(steps)));
  }
  assert.ok(worst < 1e-6, `base mesh position off the 1e-4 dm grid by ${worst} steps`);
  // Sanity on the frame itself: hm08 is symmetric about x and roughly 16.9 dm tall.
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 1; i < base.positions.length; i += 3) {
    minY = Math.min(minY, base.positions[i]);
    maxY = Math.max(maxY, base.positions[i]);
  }
  assert.ok(maxY - minY > 15 && maxY - minY < 18, `base mesh spans ${maxY - minY} dm in y`);
});

test("the mirrored index is MakeHuman's 564-file macro corpus", () => {
  const index = macroTargetIndex();
  assert.equal(index.length, 564);
  assert.equal(new Set(index).size, 564);
  const counts = {
    macrodetails: index.filter((p) => /^macrodetails\/[^/]+$/.test(p)).length,
    height: index.filter((p) => p.startsWith("macrodetails/height/")).length,
    proportions: index.filter((p) => p.startsWith("macrodetails/proportions/")).length,
    breast: index.filter((p) => p.startsWith("breast/female-")).length,
  };
  // Counted from the upstream git tree: 96 + 144 + 108 + 216.
  assert.deepEqual(counts, { macrodetails: 96, height: 144, proportions: 108, breast: 216 });
});
