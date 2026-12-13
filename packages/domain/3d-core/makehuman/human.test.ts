// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// End-to-end: parameters in, a body plus its joint frame out.
//
// The anchors here are properties of MakeHuman's DATA, not of this code. The strongest is mirror symmetry:
// hm08 is exactly symmetric about x (all 19,158 vertices pair up), and so are the macro targets, so a
// morphed body must still be exactly symmetric. An index bug, a planar-unpacking bug or a mis-scaled
// weight all break that and nothing else here would notice.

import { test } from "node:test";
import assert from "node:assert/strict";

import { decodeTarget } from "./format";
import { NEUTRAL_MACRO_PARAMETERS } from "./macro";
import { morphBaseMesh, feetOnGround, sliceBody } from "./morph";
import { buildHuman, bodyJointMap } from "./human";
import { buildBodySurface } from "./surface";
import { baseMesh, packedTargetBytes } from "./test-support";

const bytesFor = (path: string): Uint8Array => packedTargetBytes(path);

/** Vertex i's mirror partner, by exact (-x, y, z) match on the REST mesh. */
function mirrorPairs(): Uint32Array {
  const base = baseMesh();
  const byKey = new Map<string, number>();
  const key = (x: number, y: number, z: number): string =>
    `${x.toFixed(4)}|${y.toFixed(4)}|${z.toFixed(4)}`;
  for (let v = 0; v < base.vertexCount; v++)
    byKey.set(key(base.positions[v * 3], base.positions[v * 3 + 1], base.positions[v * 3 + 2]), v);
  const out = new Uint32Array(base.vertexCount);
  for (let v = 0; v < base.vertexCount; v++) {
    const partner = byKey.get(
      key(-base.positions[v * 3], base.positions[v * 3 + 1], base.positions[v * 3 + 2]),
    );
    // Measured: hm08 has zero unmatched vertices. An unmatched one means the base mesh changed.
    assert.notEqual(partner, undefined, `vertex ${v} has no mirror partner on the base mesh`);
    out[v] = partner as number;
  }
  return out;
}

test("the base mesh is exactly mirror-symmetric about x", () => {
  const pairs = mirrorPairs();
  const base = baseMesh();
  assert.equal(pairs.length, 19158);
  for (let v = 0; v < base.vertexCount; v++) assert.equal(pairs[pairs[v]], v);
});

test("a neutral body is exactly mirror-symmetric after the morph", () => {
  const base = baseMesh();
  const body = buildHuman(base, NEUTRAL_MACRO_PARAMETERS, bytesFor);

  const pairs = mirrorPairs();
  const morphed = feetOnGround(
    base,
    morphBaseMesh(
      base,
      body.stack.map((t) => ({
        path: t.path,
        weight: t.weight,
        target: decodeTarget(packedTargetBytes(t.path)),
      })),
    ),
  );

  let worst = 0;
  for (let v = 0; v < base.vertexCount; v++) {
    const m = pairs[v];
    worst = Math.max(
      worst,
      Math.abs(morphed[v * 3] + morphed[m * 3]),
      Math.abs(morphed[v * 3 + 1] - morphed[m * 3 + 1]),
      Math.abs(morphed[v * 3 + 2] - morphed[m * 3 + 2]),
    );
  }
  // Measured upstream: the residual is exactly 0 in double precision, because the mirror pairs receive
  // bit-identical arithmetic. 1e-9 dm = 1e-7 mm is a floor, not a tolerance for real asymmetry.
  assert.ok(worst < 1e-9, `neutral body is asymmetric by ${worst * 100} mm`);
});

test("a neutral body has plausible human dimensions and stands on the ground", () => {
  const base = baseMesh();
  const body = buildHuman(base, NEUTRAL_MACRO_PARAMETERS, bytesFor);

  // hm08's own body block spans 16.659 dm; the neutral macro blend brings it to 16.594.
  assert.ok(
    body.statureMm > 1600 && body.statureMm < 1720,
    `neutral stature is ${body.statureMm} mm`,
  );
  let lowest = Number.POSITIVE_INFINITY;
  for (let i = 1; i < body.surface.positions.length; i += 3)
    lowest = Math.min(lowest, body.surface.positions[i]);
  assert.ok(
    Math.abs(lowest) < 1e-9,
    `lowest body vertex is at y = ${lowest} mm, not on the ground`,
  );
});

test("the neutral macro point is the CLOSEST macro point to the base mesh", () => {
  // The brief for this track expected "neutral reproduces the base mesh". It does not, and the data says so:
  // the neutral blend displaces the mesh by 30 mm on average and 99 mm at worst. hm08 is a topology
  // reference, not the neutral human. What IS true, and is a property of MakeHuman's data rather than of
  // this code, is that the neutral point is the MINIMUM over the race/gender variants — the base mesh sits
  // at the centroid of the race × gender simplex.
  const base = baseMesh();

  const residual = (stack: { path: string; weight: number }[]): { max: number; mean: number } => {
    const morphed = morphBaseMesh(
      base,
      stack.map((t) => ({
        path: t.path,
        weight: t.weight,
        target: decodeTarget(packedTargetBytes(t.path)),
      })),
    );
    let max = 0;
    let sum = 0;
    for (let v = 0; v < base.vertexCount; v++) {
      const d = Math.hypot(
        morphed[v * 3] - base.positions[v * 3],
        morphed[v * 3 + 1] - base.positions[v * 3 + 1],
        morphed[v * 3 + 2] - base.positions[v * 3 + 2],
      );
      max = Math.max(max, d);
      sum += d;
    }
    return { max: max * 100, mean: (sum / base.vertexCount) * 100 };
  };

  const races = ["african", "asian", "caucasian"];
  const genders = ["female", "male"];
  const neutral = residual(
    races.flatMap((r) =>
      genders.map((g) => ({ path: `macrodetails/${r}-${g}-young.target`, weight: 1 / 6 })),
    ),
  );
  const oneRace = residual(
    genders.map((g) => ({ path: `macrodetails/caucasian-${g}-young.target`, weight: 0.5 })),
  );
  const oneGender = residual(
    races.map((r) => ({ path: `macrodetails/${r}-female-young.target`, weight: 1 / 3 })),
  );
  const single = residual([{ path: "macrodetails/caucasian-female-young.target", weight: 1 }]);

  assert.ok(
    neutral.mean < oneRace.mean,
    `neutral ${neutral.mean} mm vs single-race ${oneRace.mean} mm`,
  );
  assert.ok(
    neutral.mean < oneGender.mean,
    `neutral ${neutral.mean} mm vs single-gender ${oneGender.mean} mm`,
  );
  assert.ok(
    neutral.mean < single.mean,
    `neutral ${neutral.mean} mm vs one target ${single.mean} mm`,
  );
  // The measured figures, so a change that quietly halves or doubles the morph amplitude is caught.
  assert.ok(neutral.mean > 25 && neutral.mean < 35, `neutral mean residual ${neutral.mean} mm`);
  assert.ok(neutral.max > 90 && neutral.max < 110, `neutral max residual ${neutral.max} mm`);
});

test("buildHuman computes the joint frame before slicing, in the surface's own frame", () => {
  const base = baseMesh();
  const body = buildHuman(base, NEUTRAL_MACRO_PARAMETERS, bytesFor);

  assert.equal(body.joints.length, 125);
  const joints = bodyJointMap(body);

  // Millimetres, standing on the ground, so every joint lies within the body's own height range give or
  // take a margin — a joint cube sits just OUTSIDE the surface it marks, so `head-2` clears the crown by
  // 3 mm. The margin is 5% of stature: wide enough for that, far narrower than the hundreds of millimetres
  // a joint frame taken in a different translation from the surface would be out by.
  const margin = body.statureMm * 0.05;
  for (const joint of body.joints) {
    assert.ok(Number.isFinite(joint.position[1]), `${joint.name} has a non-finite height`);
    assert.ok(
      joint.position[1] >= -margin && joint.position[1] <= body.statureMm + margin,
      `${joint.name} sits at y = ${joint.position[1]} mm, outside the body's 0…${body.statureMm}`,
    );
  }

  // Anatomy the skeleton has to satisfy, and which no amount of index arithmetic gets right by accident.
  const pelvis = joints.get("pelvis");
  const neck = joints.get("neck");
  assert.ok(pelvis && neck);
  assert.ok(neck.position[1] > pelvis.position[1], "the neck is not above the pelvis");
});

test("left and right joints mirror each other", () => {
  const base = baseMesh();
  const body = buildHuman(base, NEUTRAL_MACRO_PARAMETERS, bytesFor);
  const joints = bodyJointMap(body);
  let checked = 0;
  for (const [name, left] of joints) {
    if (!name.startsWith("l-")) continue;
    const right = joints.get(`r-${name.slice(2)}`);
    if (!right) continue;
    checked++;
    assert.ok(Math.abs(left.position[0] + right.position[0]) < 1e-6, `${name} x is not mirrored`);
    assert.ok(Math.abs(left.position[1] - right.position[1]) < 1e-6, `${name} y is not mirrored`);
    assert.ok(Math.abs(left.position[2] - right.position[2]) < 1e-6, `${name} z is not mirrored`);
  }
  assert.ok(checked > 40, `only ${checked} left/right joint pairs found`);
});

test("a missing target blob stops the build", () => {
  const base = baseMesh();
  // `minWeight: 0` is the default, so a body with non-neutral sliders names targets we do not commit — and
  // that must be an error, never a body quietly missing its height family.
  assert.throws(
    () => buildHuman(base, { ...NEUTRAL_MACRO_PARAMETERS, height: 1 }, bytesFor),
    /no committed fixture/,
  );
});

test("the morph is linear in the target weights", () => {
  // Structural, not empirical: `.target` application is `coord += Δ · w`, so halving every weight must halve
  // every displacement exactly. Catches a stray clamp or a non-linear blend.
  const base = baseMesh();
  const target = decodeTarget(packedTargetBytes("macrodetails/caucasian-female-young.target"));
  const full = morphBaseMesh(base, [
    { path: "macrodetails/caucasian-female-young.target", weight: 1, target },
  ]);
  const half = morphBaseMesh(base, [
    { path: "macrodetails/caucasian-female-young.target", weight: 0.5, target },
  ]);
  let worst = 0;
  for (let i = 0; i < full.length; i++) {
    const expected = base.positions[i] + (full[i] - base.positions[i]) * 0.5;
    worst = Math.max(worst, Math.abs(half[i] - expected));
  }
  assert.ok(worst < 1e-12, `half-weight morph is off by ${worst} dm`);
});

test("feetOnGround uses the BODY's lowest vertex, not a helper's", () => {
  // `helper-tights` hangs below the feet in the base mesh; letting it define the floor lifts the body off
  // the ground by centimetres and nothing about the render looks wrong.
  const base = baseMesh();
  const grounded = feetOnGround(base, Float64Array.from(base.positions));
  let bodyLow = Number.POSITIVE_INFINITY;
  let allLow = Number.POSITIVE_INFINITY;
  for (let v = 0; v < base.vertexCount; v++) {
    allLow = Math.min(allLow, grounded[v * 3 + 1]);
    if (v < base.bodyVertexCount) bodyLow = Math.min(bodyLow, grounded[v * 3 + 1]);
  }
  assert.ok(Math.abs(bodyLow) < 1e-12, `body low is ${bodyLow}, expected 0`);
  assert.ok(
    allLow <= bodyLow,
    "no helper geometry below the feet — check the fixture, not the code",
  );
});

test("sliceBody refuses an already-sliced array", () => {
  const base = baseMesh();
  const sliced = sliceBody(base, Float64Array.from(base.positions));
  assert.throws(() => sliceBody(base, sliced), /expected the full/);
  assert.throws(() => buildBodySurface(base, sliced), /needs all/);
});
