// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE SAFEGUARDING CONTRACT, as a test rather than a sentence.
//
// `docs/architecture/platform/HUMAN_BODY.md` consumer contract #4 — "Youth presets remain anatomically neutral;
// explicit external surface anatomy is adult-only." Until the parametric proxy was deleted this rule
// existed in three half-statements — a doc line, a comment on `HumanBodyParameters.bodyForm`, and a
// preset default — and in no test at all. Deleting `model/human-body.ts` would have deleted the only
// place it was written in code, so it moved here first.
//
// THE ANCHOR IS THAT THE CORPUS REALLY CONTAINS THESE FILES. Every assertion below is checked against
// `data/macro-target-index.json`, the 564 filenames as MakeHuman publishes them — so the first test
// proves the constraint is about something REACHABLE. A rule that refuses targets nobody ships would
// pass every test here and protect nothing.

import { test } from "node:test";
import assert from "node:assert/strict";

import { setMakeHumanCorpus } from "./corpus";
import { buildMakeHumanFeature, createMakeHumanFeature, makeHumanBodyMesh } from "./feature";
import { applyResolvedTargets } from "./human";
import { MACRO_AXES, NEUTRAL_MACRO_PARAMETERS, macroAxis, tentWeights } from "./macro";
import {
  EXTERNAL_SEXUAL_ANATOMY_DIRS,
  MACRO_FAMILIES,
  YOUTH_AGE_TOKENS,
  parseTargetFactors,
  refuseYouthSexualAnatomy,
  solveMacroTargets,
  violatesYouthNeutrality,
} from "./targets";
import {
  baseMesh,
  macroTargetIndex,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { normalizeSkinWeights } from "./weights";

/** The slider position of the `child` knot — the top of the range this constraint is about. */
const CHILD_KNOT = macroAxis("age").knots.find((k) => k.token === "child").at;
/** The slider position of `young`, MakeHuman's adult knot. Above it no youth token has any weight. */
const YOUNG_KNOT = macroAxis("age").knots.find((k) => k.token === "young").at;

/**
 * A corpus that answers a `*-child-*` path with the matching `*-young-*` fixture's bytes.
 *
 * A TEST DOUBLE, and a legitimate one: the constraint is keyed on the target's PATH, so what the child
 * target's deltas actually contain cannot affect whether the rule holds. Substituting lets a real child
 * body be built from the nine committed fixtures, which is what makes the geometric assertion below
 * possible at all — the 564-file corpus lives on R2 and a test must not reach for it.
 */
function installSubstitutingCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: (path) =>
      packedTargetBytes(path.replace(/-child-/g, "-young-").replace(/-child\./g, "-young.")),
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

test("the constraint is about targets MakeHuman really ships — 72 of the published 564", () => {
  // If this number were zero the rule would be decoration. It is not: the corpus carries a full
  // child-age breast morph family, so a body at the child knot with the cup slider up would otherwise
  // get explicit external sexual surface anatomy, and nothing else in the port would object.
  const published = macroTargetIndex();
  const youth = published.filter((p) => violatesYouthNeutrality(p));
  assert.ok(youth.length > 0, "the corpus publishes no youth sexual-anatomy target at all");
  // 1 gender × 3 non-baby ages × 3 muscle × 3 weight × 3 cup × 3 firmness, less the 9 average-cup/
  // average-firmness combinations MakeHuman itself omits, is 72 per age band — and `child` is one band.
  assert.equal(youth.length, 72);
  for (const path of youth) {
    assert.ok(path.startsWith("breast/"), path);
    assert.equal(parseTargetFactors(path).get("age"), "child");
  }
  // `baby` is the other youth token, and the corpus has no baby breast target because MakeHuman itself
  // excludes that combination — so the token is covered by the rule and simply has nothing to refuse.
  assert.equal(
    published.filter((p) => parseTargetFactors(p).get("age") === "baby" && p.startsWith("breast/"))
      .length,
    0,
  );
});

test("the predicate refuses exactly the youth × external-sexual-anatomy targets, and nothing else", () => {
  const flagged = new Set(MACRO_FAMILIES.filter((f) => f.externalSexualAnatomy).map((f) => f.dir));
  assert.deepEqual([...EXTERNAL_SEXUAL_ANATOMY_DIRS].sort(), [...flagged].sort());

  // Reducing a path to its directory is only sound while no directory holds both a flagged and an
  // unflagged family. `macrodetails` holds two families, so this is a live condition, not a formality.
  for (const family of MACRO_FAMILIES)
    if (!family.externalSexualAnatomy)
      assert.equal(
        EXTERNAL_SEXUAL_ANATOMY_DIRS.has(family.dir),
        false,
        `${family.id} is unflagged but shares directory ${family.dir} with a flagged family`,
      );

  for (const path of macroTargetIndex()) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    const age = parseTargetFactors(path).get("age");
    const expected = EXTERNAL_SEXUAL_ANATOMY_DIRS.has(dir) && YOUTH_AGE_TOKENS.has(age);
    assert.equal(violatesYouthNeutrality(path), expected, path);
  }
});

test("a youth body carries no external sexual anatomy, whatever the sliders ask for", () => {
  // Every age at or below the child knot, with BOTH sexual-anatomy sliders at maximum and the body
  // fully female — the loudest possible request for the thing the contract forbids.
  for (const age of [0, 0.05, 0.1, CHILD_KNOT / 2, CHILD_KNOT]) {
    const stack = solveMacroTargets({
      ...NEUTRAL_MACRO_PARAMETERS,
      gender: 0,
      age,
      cupsize: 1,
      firmness: 1,
    });
    assert.ok(stack.length > 0, `age ${age} solved to nothing at all`);
    assert.equal(
      stack.filter((t) => t.path.startsWith("breast/")).length,
      0,
      `age ${age} solved to a breast target`,
    );
  }
});

test("no slider point anywhere in the space can reach a youth sexual-anatomy target", () => {
  // The sweep, not the corners: 4,000 points over the whole eleven-dimensional space. The per-axis
  // loops below then walk the age axis densely, because that is the axis the constraint is about and a
  // uniform sample spends almost no points near the child knot.
  let s = 0x9e37_79b9;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x1_0000_0000;
  };
  for (let i = 0; i < 4000; i++) {
    const params = { african: next(), asian: next(), caucasian: next() };
    for (const axis of MACRO_AXES) params[axis.id] = next();
    if (params.african + params.asian + params.caucasian <= 0) continue;
    for (const { path } of solveMacroTargets(params))
      assert.equal(violatesYouthNeutrality(path), false, `reached ${path}`);
  }

  for (let i = 0; i <= 2000; i++) {
    const age = i / 2000;
    for (const { path } of solveMacroTargets({
      ...NEUTRAL_MACRO_PARAMETERS,
      gender: 0,
      age,
      cupsize: 1,
      firmness: 1,
    }))
      assert.equal(violatesYouthNeutrality(path), false, `age ${age} reached ${path}`);
  }
});

test("the adult body is untouched, and the rule is continuous across the adult knot", () => {
  // The other half of "it costs the legitimate use case nothing": above the young knot no age token is
  // a youth token, so nothing is dropped and an adult body is bit-for-bit what MakeHuman's rule gives.
  const adult = solveMacroTargets({
    ...NEUTRAL_MACRO_PARAMETERS,
    gender: 0,
    age: YOUNG_KNOT,
    cupsize: 1,
    firmness: 1,
  });
  const breast = adult.filter((t) => t.path.startsWith("breast/"));
  assert.equal(breast.length, 1);
  assert.equal(
    breast[0].path,
    "breast/female-young-averagemuscle-averageweight-maxcup-maxfirmness.target",
  );
  assert.ok(Math.abs(breast[0].weight - 1) < 1e-12);

  // Continuity is the reason the rule drops TARGETS rather than pinning the slider. Pinning would put a
  // step at the knot: full adult morph at 0.5, none at 0.5 - epsilon. Here the removed amount is the
  // youth share of the tent basis, which goes to zero as the body becomes adult — so the total breast
  // weight approaches the adult value smoothly from below.
  const totalBreast = (age) =>
    solveMacroTargets({ ...NEUTRAL_MACRO_PARAMETERS, gender: 0, age, cupsize: 1, firmness: 1 })
      .filter((t) => t.path.startsWith("breast/"))
      .reduce((a, t) => a + t.weight, 0);

  let previous = 0;
  for (const age of [0.2, 0.3, 0.4, 0.45, 0.49, 0.499, 0.4999]) {
    const total = totalBreast(age);
    assert.ok(total >= previous, `breast weight fell from ${previous} to ${total} at age ${age}`);
    previous = total;
  }
  assert.ok(Math.abs(totalBreast(0.4999) - 1) < 1e-3, `${totalBreast(0.4999)} at age 0.4999`);
  // …and the amount removed is exactly the child knot's share of unity, which is what "the youth share
  // of the morph" means arithmetically.
  const [, child] = tentWeights(macroAxis("age"), 0.3);
  assert.ok(Math.abs(1 - totalBreast(0.3) - child) < 1e-12, `removed ${1 - totalBreast(0.3)}`);
});

test("a hand-built stack cannot walk around it — the gate throws before any byte is fetched", () => {
  const forbidden = "breast/female-child-averagemuscle-averageweight-maxcup-maxfirmness.target";
  assert.ok(macroTargetIndex().includes(forbidden), "the fixture path is not a real corpus file");

  assert.throws(
    () => refuseYouthSexualAnatomy([{ path: forbidden, weight: 1 }]),
    /external sexual surface anatomy is adult-only/,
  );

  // The gate is upstream of resolution, so it fires even when the resolver would happily supply bytes —
  // and, more to the point, it fires before the resolver is asked at all.
  let asked = 0;
  assert.throws(
    () =>
      applyResolvedTargets([{ path: forbidden, weight: 1 }], (path) => {
        asked++;
        return packedTargetBytes(path);
      }),
    /external sexual surface anatomy is adult-only/,
  );
  assert.equal(asked, 0, "the resolver was asked for a target the constraint forbids");
});

test("THE GEOMETRY: the cup sliders move an adult body and cannot move a child body at all", () => {
  installSubstitutingCorpus();

  // Adult: the sliders do what they are for. Without this half, a child body that ignores the sliders
  // would be indistinguishable from a port where the sliders do nothing anywhere.
  const adultNeutral = makeHumanBodyMesh(
    createMakeHumanFeature({ params: { gender: 0, age: YOUNG_KNOT, cupsize: 0.5, firmness: 0.5 } }),
  );
  const adultMax = makeHumanBodyMesh(
    createMakeHumanFeature({ params: { gender: 0, age: YOUNG_KNOT, cupsize: 1, firmness: 1 } }),
  );
  let moved = 0;
  let maxMove = 0;
  for (let i = 0; i < adultNeutral.positions.length; i += 3) {
    const d = Math.hypot(
      adultMax.positions[i] - adultNeutral.positions[i],
      adultMax.positions[i + 1] - adultNeutral.positions[i + 1],
      adultMax.positions[i + 2] - adultNeutral.positions[i + 2],
    );
    if (d > 1e-6) moved++;
    maxMove = Math.max(maxMove, d);
  }
  assert.ok(moved > 100, `the adult sliders moved only ${moved} vertices`);
  assert.ok(maxMove > 1, `the adult sliders moved at most ${maxMove} mm`);

  // Child: the same request, the same code path, and the mesh is IDENTICAL — not "close", identical,
  // because the morph that would have changed it is never applied.
  const childNeutral = makeHumanBodyMesh(
    createMakeHumanFeature({ params: { gender: 0, age: CHILD_KNOT, cupsize: 0.5, firmness: 0.5 } }),
  );
  const childMax = makeHumanBodyMesh(
    createMakeHumanFeature({ params: { gender: 0, age: CHILD_KNOT, cupsize: 1, firmness: 1 } }),
  );
  assert.equal(childNeutral.positions.length, childMax.positions.length);
  for (let i = 0; i < childNeutral.positions.length; i++)
    assert.equal(childMax.positions[i], childNeutral.positions[i], `vertex component ${i}`);

  // And the recipe the document records says so too: no breast target, at any cup setting.
  const recipe = buildMakeHumanFeature(
    createMakeHumanFeature({ params: { gender: 0, age: CHILD_KNOT, cupsize: 1, firmness: 1 } }),
  );
  assert.equal(recipe.stack.filter((t) => t.path.startsWith("breast/")).length, 0);
});
