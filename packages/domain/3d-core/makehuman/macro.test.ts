// The tent bases are checked two ways: as a mathematical property (partition of unity, at the knots AND
// between them), and against MPFB2's `macro.json` — the CC0 file this port's axis declarations were read
// off. The second half is what stops the declaration drifting from the mirrored data; the divergence test
// records the places where we deliberately do NOT match MPFB2's arithmetic.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MACRO_AXES,
  NEUTRAL_MACRO_PARAMETERS,
  RACE_TOKENS,
  RESERVED_TOKENS,
  axisFactors,
  macroAxis,
  raceFactors,
  tentWeights,
} from "./macro";
import { macroJson, type MacroJsonPart } from "./test-support";

test("every tent basis is a partition of unity, at the knots and between them", () => {
  for (const axis of MACRO_AXES) {
    const samples: number[] = [];
    for (const knot of axis.knots) samples.push(knot.at);
    for (let i = 0; i < axis.knots.length - 1; i++) {
      const lo = axis.knots[i]!.at;
      const hi = axis.knots[i + 1]!.at;
      for (const t of [0.001, 0.25, 0.5, 0.75, 0.999]) samples.push(lo + (hi - lo) * t);
    }
    for (let i = 0; i <= 200; i++) samples.push(i / 200);

    for (const value of samples) {
      const weights = tentWeights(axis, value);
      const total = weights.reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(total - 1) < 1e-12, `${axis.id} at ${value} sums to ${total}, not 1`);
      for (const w of weights)
        assert.ok(w >= 0 && w <= 1, `${axis.id} at ${value} has weight ${w}`);
      // At most two knots are ever active — that is what makes it a TENT rather than any old basis.
      assert.ok(
        weights.filter((w) => w > 0).length <= 2,
        `${axis.id} at ${value} activates 3+ knots`,
      );
    }
  }
});

test("at a knot exactly one weight is 1", () => {
  for (const axis of MACRO_AXES)
    for (let k = 0; k < axis.knots.length; k++) {
      const weights = tentWeights(axis, axis.knots[k]!.at);
      assert.equal(weights[k], 1, `${axis.id} knot ${k} (${axis.knots[k]!.at}) is not 1`);
      assert.equal(weights.filter((w) => w !== 0).length, 1);
    }
});

test("the declared knots match macro.json's segment structure", () => {
  const json = macroJson();
  for (const axis of MACRO_AXES) {
    const declared = json.macrotargets[axis.id];
    // A plain throw rather than `assert.ok`: TypeScript's assertion-signature narrowing needs an explicit
    // type annotation on the callee, which `assert.ok` imported this way does not carry.
    if (!declared) throw new Error(`macro.json has no axis ${axis.id}`);
    assert.equal(declared.label, axis.label);
    // n segments <=> n+1 knots.
    assert.equal(
      axis.knots.length,
      declared.parts.length + 1,
      `${axis.id}: ${axis.knots.length} knots for ${declared.parts.length} macro.json segments`,
    );
    for (let i = 0; i < declared.parts.length; i++) {
      const part: MacroJsonPart = declared.parts[i]!;
      assert.equal(
        axis.knots[i]!.token,
        part.low === "" ? null : part.low,
        `${axis.id} segment ${i} low`,
      );
      assert.equal(
        axis.knots[i + 1]!.token,
        part.high === "" ? null : part.high,
        `${axis.id} segment ${i} high`,
      );
      // The declared knots are macro.json's boundaries with the padding removed. The widest gap is
      // `height`, whose segments stop at 0.49 and restart at 0.51 — a dead band MakeHuman does not have.
      assert.ok(
        Math.abs(axis.knots[i]!.at - Math.max(0, part.lowest)) <= 0.011,
        `${axis.id} knot ${i} at ${axis.knots[i]!.at} vs macro.json lowest ${part.lowest}`,
      );
      assert.ok(
        Math.abs(axis.knots[i + 1]!.at - Math.min(1, part.highest)) <= 0.011,
        `${axis.id} knot ${i + 1} at ${axis.knots[i + 1]!.at} vs macro.json highest ${part.highest}`,
      );
    }
    assert.equal(axis.knots[0]!.at, 0);
    assert.equal(axis.knots[axis.knots.length - 1]!.at, 1);
  }
});

test("MakeHuman semantics at the extremes, NOT MPFB2's padded axes", () => {
  // The right-hand column is what MPFB2 produces today and what the platform currently ships. This port is
  // deliberately different there — up to 2% of amplitude — and this test is where that choice is recorded
  // so nobody "fixes" it back.
  const cases: { axis: string; value: number; token: string; mpfb: number }[] = [
    { axis: "age", value: 0, token: "baby", mpfb: 0.9494 },
    { axis: "age", value: 1, token: "old", mpfb: 0.9804 },
    { axis: "gender", value: 0, token: "female", mpfb: 0.9902 },
    { axis: "muscle", value: 1, token: "maxmuscle", mpfb: 0.9804 },
    { axis: "height", value: 1, token: "maxheight", mpfb: 0.98 },
  ];
  for (const c of cases) {
    const factors = axisFactors(macroAxis(c.axis as never), c.value);
    assert.deepEqual(
      factors,
      [{ token: c.token, weight: 1 }],
      `${c.axis} at ${c.value} should be ${c.token} 1.0 (MPFB2 gives ${c.mpfb})`,
    );
    assert.ok(1 - c.mpfb > 0.001, `${c.axis} case does not actually differ from MPFB2`);
  }
});

test("age is the only non-uniform axis and its child knot is at 3/16", () => {
  // The four-knot age tent is the one place the slider is not linear in the underlying quantity.
  const age = macroAxis("age");
  assert.deepEqual(
    age.knots.map((k) => k.at),
    [0, 0.1875, 0.5, 1],
  );
  assert.deepEqual(
    age.knots.map((k) => k.token),
    ["baby", "child", "young", "old"],
  );
  // Halfway through the baby→child segment.
  assert.deepEqual(axisFactors(age, 0.09375), [
    { token: "baby", weight: 0.5 },
    { token: "child", weight: 0.5 },
  ]);
});

test("height and proportions have a nameless neutral that still takes its share of unity", () => {
  for (const id of ["height", "proportions"] as const) {
    const axis = macroAxis(id);
    assert.equal(axis.knots[1]!.token, null, `${id} middle knot should have no target`);
    // At the midpoint the whole of unity is on the nameless knot, so NO target of this family fires.
    assert.deepEqual(axisFactors(axis, 0.5), []);
    // A quarter of the way to the minimum, the factors sum to less than 1 — the missing half is the
    // neutral, which is carried by the `universal-…` family instead.
    const quarter = axisFactors(axis, 0.25);
    assert.equal(quarter.length, 1);
    assert.ok(Math.abs(quarter[0]!.weight - 0.5) < 1e-12);
  }
});

test("the ethnicity simplex renormalises and refuses an empty mix", () => {
  const uniform = raceFactors(NEUTRAL_MACRO_PARAMETERS);
  assert.equal(uniform.length, 3);
  assert.ok(Math.abs(uniform.reduce((a, f) => a + f.weight, 0) - 1) < 1e-12);

  const skew = raceFactors({ ...NEUTRAL_MACRO_PARAMETERS, african: 2, asian: 1, caucasian: 1 });
  assert.deepEqual(skew, [
    { token: "african", weight: 0.5 },
    { token: "asian", weight: 0.25 },
    { token: "caucasian", weight: 0.25 },
  ]);

  // No silent fallback to uniform: a body has to be somewhere on the simplex.
  assert.throws(
    () => raceFactors({ ...NEUTRAL_MACRO_PARAMETERS, african: 0, asian: 0, caucasian: 0 }),
    /all zero/,
  );
  assert.throws(() => raceFactors({ ...NEUTRAL_MACRO_PARAMETERS, african: -1 }), />= 0/);
});

test("out-of-range sliders throw rather than clamping", () => {
  const age = macroAxis("age");
  assert.throws(() => tentWeights(age, -0.01), /outside \[0, 1\]/);
  assert.throws(() => tentWeights(age, 1.01), /outside \[0, 1\]/);
  assert.throws(() => tentWeights(age, Number.NaN), /non-finite/);
});

test("every reserved keyword belongs to exactly one axis, and covers macro.json's vocabulary", () => {
  const json = macroJson();
  const fromJson = new Set<string>();
  for (const declared of Object.values(json.macrotargets))
    for (const part of declared.parts) {
      if (part.low !== "") fromJson.add(part.low);
      if (part.high !== "") fromJson.add(part.high);
    }
  for (const token of fromJson)
    assert.ok(RESERVED_TOKENS.has(token), `macro.json names ${token} but it is not reserved here`);
  for (const token of RACE_TOKENS) assert.equal(RESERVED_TOKENS.get(token), "race");
  // `universal` is a group-name token, not a factor — the thing the filename rule must NOT treat as one.
  assert.equal(RESERVED_TOKENS.has("universal"), false);
});
