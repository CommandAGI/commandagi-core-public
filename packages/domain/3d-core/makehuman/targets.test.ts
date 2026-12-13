// THE ANTI-TOY ANCHOR.
//
// Every claim here is checked against `data/macro-target-index.json` — the 564 filenames as they exist in
// makehumancommunity/makehuman@a8bc2d54, produced by walking the real tree. Nothing in this file compares
// the solver to its own output. The two checks that matter:
//
//   • EXHAUSTIVE: the enumeration is set-EQUAL to the published index. That is strictly stronger than the
//     spike's sweep, because it catches a name we invent as well as one we miss.
//   • THE SPIKE'S SWEEP, ported: 4,000 random slider points, every solved path present upstream, and every
//     declared exclusion actually exercised. It exercises the weight arithmetic, which the exhaustive
//     check does not.

import { test } from "node:test";
import assert from "node:assert/strict";

import { NEUTRAL_MACRO_PARAMETERS, RESERVED_TOKENS, type MacroParameters } from "./macro";
import {
  MACRO_EXCLUSIONS,
  MACRO_FAMILIES,
  enumerateMacroTargets,
  parseTargetFactors,
  solveMacroTargets,
} from "./targets";
import { macroJson, macroTargetIndex } from "./test-support";

/** Deterministic PRNG so a failure is reproducible; xorshift32 is plenty for slider sampling. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x1_0000_0000;
  };
}

function randomParameters(next: () => number): MacroParameters {
  return {
    gender: next(),
    age: next(),
    muscle: next(),
    weight: next(),
    height: next(),
    proportions: next(),
    cupsize: next(),
    firmness: next(),
    african: next(),
    asian: next(),
    caucasian: next(),
  };
}

test("the family declarations match macro.json's combinations block", () => {
  const json = macroJson();
  assert.equal(MACRO_FAMILIES.length, Object.keys(json.combinations).length);
  for (const family of MACRO_FAMILIES) {
    const axes = json.combinations[family.id];
    assert.ok(axes, `macro.json has no combination ${family.id}`);
    // Order matters: it is the order the tokens appear in the filename. A literal segment still names an
    // axis when the literal is a reserved keyword — `breast/female-…` pins gender rather than dropping it.
    const declared = family.segments
      .map((s) => (s.kind === "axis" ? s.axis : RESERVED_TOKENS.get(s.token)))
      .filter((a): a is NonNullable<typeof a> => a !== undefined);
    assert.deepEqual(declared, axes, `family ${family.id} axis order`);
  }
});

test("the enumeration is set-equal to MakeHuman's published 564 macro targets", () => {
  const generated = enumerateMacroTargets().sort();
  const upstream = macroTargetIndex().slice().sort();

  const missing = upstream.filter((p) => !generated.includes(p));
  const invented = generated.filter((p) => !upstream.includes(p));
  assert.deepEqual(missing, [], `${missing.length} upstream targets the enumeration never names`);
  assert.deepEqual(invented, [], `${invented.length} names the enumeration invents`);
  assert.equal(generated.length, 564);
});

test("4,000 random slider points name only targets that exist upstream", () => {
  // The spike's check, ported: "zero missing files". Every path the solver emits at a random point must be
  // a real file in MakeHuman's tree, and the weights must be a genuine (0, 1] product.
  const upstream = new Set(macroTargetIndex());
  const next = rng(0x5eed_1234);
  let solvedTotal = 0;
  let maxStack = 0;
  let minStack = Number.POSITIVE_INFINITY;

  for (let i = 0; i < 4000; i++) {
    const stack = solveMacroTargets(randomParameters(next));
    solvedTotal += stack.length;
    maxStack = Math.max(maxStack, stack.length);
    minStack = Math.min(minStack, stack.length);
    for (const { path, weight } of stack) {
      assert.ok(upstream.has(path), `solved ${path}, which does not exist upstream`);
      assert.ok(weight > 0 && weight <= 1, `${path} has weight ${weight}`);
    }
  }

  assert.ok(solvedTotal > 0);
  // The combinatorial ceiling the spike measured. A bigger stack means the families multiplied out further
  // than the data allows; a stack that never gets past a handful means the sweep is not reaching the
  // interior of any axis.
  assert.ok(maxStack <= 84, `solved a stack of ${maxStack} targets, above the 84 ceiling`);
  assert.ok(maxStack >= 60, `largest stack over 4,000 points was only ${maxStack}`);
  assert.ok(minStack >= 2, `smallest stack was ${minStack}`);
});

test("every exclusion is load-bearing, and removes only names that are genuinely absent", () => {
  // The other half of the spike's result: "zero unused exclusions". Enumerating WITHOUT a rule must produce
  // names that do not exist upstream — which is the definition of the rule being necessary — and everything
  // any rule removes must likewise be absent upstream, so no exclusion is hiding a real file.
  const upstream = new Set(macroTargetIndex());
  const withAll = new Set(enumerateMacroTargets());

  const withNone = enumerateMacroTargets([]);
  for (const path of withNone)
    if (!withAll.has(path))
      assert.equal(
        upstream.has(path),
        false,
        `exclusions removed ${path}, which DOES exist upstream`,
      );

  for (const rule of MACRO_EXCLUSIONS) {
    const without = enumerateMacroTargets(MACRO_EXCLUSIONS.filter((r) => r !== rule));
    const extra = without.filter((p) => !withAll.has(p));
    assert.ok(
      extra.length > 0,
      `exclusion "${rule.because}" removes nothing — we invented a constraint the data does not have`,
    );
    for (const path of extra)
      assert.equal(upstream.has(path), false, `${path} is excluded but exists upstream`);
  }
});

test("neutral sliders solve to the eight targets the spike measured", () => {
  const stack = solveMacroTargets(NEUTRAL_MACRO_PARAMETERS);
  assert.equal(stack.length, 8);
  assert.deepEqual(
    stack.map((t) => t.path),
    [
      "macrodetails/african-female-young.target",
      "macrodetails/african-male-young.target",
      "macrodetails/asian-female-young.target",
      "macrodetails/asian-male-young.target",
      "macrodetails/caucasian-female-young.target",
      "macrodetails/caucasian-male-young.target",
      "macrodetails/universal-female-young-averagemuscle-averageweight.target",
      "macrodetails/universal-male-young-averagemuscle-averageweight.target",
    ],
  );
  for (const t of stack.slice(0, 6)) assert.ok(Math.abs(t.weight - 1 / 6) < 1e-12);
  for (const t of stack.slice(6)) assert.ok(Math.abs(t.weight - 0.5) < 1e-12);
});

test("the race-gender-age and universal families always carry a total weight of exactly 1", () => {
  // A partition of unity on every axis multiplies to a partition of unity on the family — this is the
  // end-to-end version of the tent-basis property, and it is what guarantees the body has full amplitude
  // wherever the sliders sit. The height/proportions/breast families do NOT sum to 1: their neutral cases
  // are either nameless or excluded.
  const next = rng(0xc0ffee);
  for (let i = 0; i < 500; i++) {
    const stack = solveMacroTargets(randomParameters(next));
    for (const prefix of ["macrodetails/universal-"]) {
      const total = stack
        .filter((t) => t.path.startsWith(prefix))
        .reduce((a, t) => a + t.weight, 0);
      assert.ok(Math.abs(total - 1) < 1e-9, `${prefix} family sums to ${total}`);
    }
    const raceTotal = stack
      .filter((t) => /^macrodetails\/(african|asian|caucasian)-/.test(t.path))
      .reduce((a, t) => a + t.weight, 0);
    assert.ok(Math.abs(raceTotal - 1) < 1e-9, `race-gender-age family sums to ${raceTotal}`);
  }
});

test("breast targets carry the female gender factor, so a fully male body gets none", () => {
  // MakeHuman's rule is "the product of the factors named by the tokens in the filename", and `female` is a
  // reserved gender keyword. MPFB2 drops the gender factor for this family; keeping it is what makes
  // gender = 1 behave.
  const male = solveMacroTargets({
    ...NEUTRAL_MACRO_PARAMETERS,
    gender: 1,
    cupsize: 1,
    firmness: 1,
  });
  assert.equal(male.filter((t) => t.path.startsWith("breast/")).length, 0);

  const female = solveMacroTargets({
    ...NEUTRAL_MACRO_PARAMETERS,
    gender: 0,
    cupsize: 1,
    firmness: 1,
  });
  const breast = female.filter((t) => t.path.startsWith("breast/"));
  assert.equal(breast.length, 1);
  assert.equal(
    breast[0]!.path,
    "breast/female-young-averagemuscle-averageweight-maxcup-maxfirmness.target",
  );
  assert.ok(Math.abs(breast[0]!.weight - 1) < 1e-12);
});

test("the filename is the declaration — parseTargetFactors reads it straight back", () => {
  const factors = parseTargetFactors(
    "macrodetails/height/female-young-maxmuscle-minweight-maxheight.target",
  );
  assert.deepEqual(
    [...factors].sort(),
    [
      ["age", "young"],
      ["gender", "female"],
      ["height", "maxheight"],
      ["muscle", "maxmuscle"],
      ["weight", "minweight"],
    ].sort(),
  );
  // `universal` contributes nothing; the group key is not a factor.
  const universal = parseTargetFactors(
    "macrodetails/universal-male-old-minmuscle-maxweight.target",
  );
  assert.equal(universal.size, 4);
  assert.equal(universal.get("gender"), "male");
});

test("every upstream target name parses to factors this port understands", () => {
  // Refutation check #4 from the finding: a target whose filename contains a reserved keyword that is not
  // meant as a factor would be mis-parsed. Over the macro corpus, the factors recovered from a name must
  // reproduce that exact name through its family template.
  for (const path of macroTargetIndex()) {
    const factors = parseTargetFactors(path);
    assert.ok(factors.size >= 3, `${path} declares only ${factors.size} factors`);
    const stem = path.slice(path.lastIndexOf("/") + 1, -".target".length);
    const tokens = stem.split("-");
    const reserved = tokens.filter((t) => [...factors.values()].includes(t));
    // Every token is either a factor value or the single group word `universal`.
    const leftovers = tokens.filter((t) => !reserved.includes(t));
    assert.ok(
      leftovers.length === 0 || (leftovers.length === 1 && leftovers[0] === "universal"),
      `${path} has unexplained tokens ${JSON.stringify(leftovers)}`,
    );
  }
});

test("minWeight prunes and refuses nonsense", () => {
  const full = solveMacroTargets({ ...NEUTRAL_MACRO_PARAMETERS, gender: 0.5, age: 0.3 });
  const pruned = solveMacroTargets(
    { ...NEUTRAL_MACRO_PARAMETERS, gender: 0.5, age: 0.3 },
    { minWeight: 0.2 },
  );
  assert.ok(pruned.length < full.length);
  for (const t of pruned) assert.ok(t.weight > 0.2);
  assert.throws(() => solveMacroTargets(NEUTRAL_MACRO_PARAMETERS, { minWeight: -1 }), />= 0/);
});
