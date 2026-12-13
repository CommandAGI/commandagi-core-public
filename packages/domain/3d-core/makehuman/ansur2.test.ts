// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
//
// THE GIRTHS, CHECKED AGAINST 6,068 PEOPLE.
//
// Everything else in this suite checks a girth against the mesh, against the other girths, or against
// π. Those catch a measurement that is inconsistent. None of them can catch a measurement that is
// wrong in the SAME WAY EVERYWHERE — which is the failure mode that has actually bitten this code (a
// femur-only thigh reading 260 mm against a real ~581 mm, and reading perfectly well as a thigh).
//
// The anchor here is outside this repo entirely: ANSUR II's own published table, in
// `./ansur2-reference.ts`, baked by a tool that refuses to emit unless the survey's two per-subject
// CSVs reproduce every printed number.
//
// WHAT THIS SUITE DOES NOT DO. It does not assert that our bodies look like US soldiers. ANSUR II
// cannot support that claim (see `ANSUR2_COVERAGE_GAP`), and a test that made it would be baking
// military selection into an assertion. Every test below is about the MEASUREMENT.
//
// THE HARNESS FAILS ON THIS BODY, TODAY, AND THAT IS THE POINT. The female wrist reads 122.2 mm
// against a published survey minimum of 124.0 mm — smaller than every one of 1,986 women measured. A
// validator that passed everything on its first run would not have validated anything, so that
// failure is asserted here as a finding, against the PUBLISHED minimum. See the block comment on
// `the wrist is the one that fails` for what it does and does not mean.

import { test } from "node:test";
import assert from "node:assert/strict";

import { setMakeHumanCorpus } from "./corpus";
import {
  ANSUR2_COVERAGE_GAP,
  GIRTH_ANSUR_JOIN,
  ansur2Percentile,
  ansur2Stats,
  ansur2Variable,
  formatGirthScores,
  scoreGirths,
} from "./ansur2";
import { ANSUR2_PERCENTILE_LEVELS, ANSUR2_VARIABLES } from "./ansur2-reference";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanRig,
  makeHumanSkinWeights,
} from "./feature";
import { GIRTH_SITES, bodyGirths } from "./landmarks";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "./test-support";
import { normalizeSkinWeights } from "./weights";

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

/** A body's girths, and its stature — which is what separates a small body from a wrong measurement. */
function measure(params) {
  installFixtureCorpus();
  const body = buildMakeHumanFeature(createMakeHumanFeature({ params }));
  const rig = makeHumanRig(body);
  const skin = makeHumanSkinWeights(body, rig);
  const p = body.surface.positions;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 1; i < p.length; i += 3) {
    if (p[i] < lo) lo = p[i];
    if (p[i] > hi) hi = p[i];
  }
  return { girths: bodyGirths(rig, body.surface, skin), statureMm: hi - lo };
}

const byId = (scores) => new Map(scores.map((s) => [s.girth, s]));

// -------------------------------------------------------------------------------------------------
// The reference table
// -------------------------------------------------------------------------------------------------

test("the reference table is ANSUR II's own, and internally consistent", () => {
  assert.equal(ANSUR2_VARIABLES.length, 19, "18 published circumferences plus stature");
  assert.equal(ANSUR2_PERCENTILE_LEVELS.length, 25);

  for (const v of ANSUR2_VARIABLES) {
    for (const sex of ["female", "male"]) {
      const s = v[sex];
      // The survey's own participant counts. Baked from the report, so this is a transcription check
      // against a number stated in two places in the source document.
      assert.equal(s.n, sex === "male" ? 4082 : 1986, `${v.id}/${sex} n`);
      assert.equal(s.percentilesMm.length, 25, `${v.id}/${sex}`);
      // A percentile table is non-decreasing BY DEFINITION — a violation means the extraction
      // interleaved two columns, which is the way a PDF scrape fails and still looks plausible.
      for (let i = 1; i < s.percentilesMm.length; i++)
        assert.ok(
          s.percentilesMm[i] >= s.percentilesMm[i - 1],
          `${v.id}/${sex} percentiles not monotone at ${ANSUR2_PERCENTILE_LEVELS[i]}`,
        );
      assert.ok(s.minMm <= s.percentilesMm[0], `${v.id}/${sex} min above the 1st percentile`);
      assert.ok(s.maxMm >= s.percentilesMm[24], `${v.id}/${sex} max below the 99th percentile`);
      // The mean of a real body dimension sits between its 1st and 99th percentiles.
      assert.ok(s.meanMm > s.percentilesMm[0] && s.meanMm < s.percentilesMm[24], `${v.id}/${sex}`);
      assert.ok(s.sdMm > 0 && s.sdMm < s.meanMm, `${v.id}/${sex} sd`);
      assert.ok(v.protocol.length > 60, `${v.id} has no protocol text`);
    }
  }
});

test("SPOT CHECK: values transcribed by hand out of NATICK/TR-15/007 match the baked table", () => {
  // Read off the printed report, NOT out of the generated file — the whole point of a spot check is
  // that it is an independent path to the same number. Report page for THIGH CIRCUMFERENCE (78) and
  // WRIST CIRCUMFERENCE (92).
  const thigh = ansur2Variable("thighcircumference");
  assert.equal(thigh.printedAs, "THIGH CIRCUMFERENCE");
  assert.equal(thigh.male.meanMm, 625.1); // 62.51 cm
  assert.equal(thigh.male.sdMm, 58.5); // 5.85 cm
  assert.equal(thigh.female.meanMm, 616.1); // 61.61 cm
  assert.equal(thigh.female.percentilesMm[12], 613.0); // 50th, 61.30 cm
  assert.equal(thigh.male.percentilesMm[0], 497.0); // 1st, 49.70 cm

  const wrist = ansur2Variable("wristcircumference");
  assert.equal(wrist.female.meanMm, 154.8);
  assert.equal(wrist.female.minMm, 124.0);
  assert.equal(wrist.male.minMm, 141.0);

  // …and the variable that must NOT be used for the thigh, so the distinction is pinned by a value.
  const lower = ansur2Variable("lowerthighcircumference");
  assert.equal(lower.printedAs, "LOWER THIGH CIRCUMFERENCE");
  assert.equal(lower.male.meanMm, 409.3);
  assert.ok(
    Math.abs(lower.male.meanMm - thigh.male.meanMm) > 200,
    "the two thigh variables differ by 216 mm — picking the wrong one is a 200 mm error, not a nuance",
  );
});

test("percentile lookup interpolates the PUBLISHED table and refuses to extrapolate", () => {
  const male = ansur2Stats("thighcircumference", "male");
  // A published level returns that level exactly.
  for (let i = 0; i < ANSUR2_PERCENTILE_LEVELS.length; i++) {
    const at = ansur2Percentile("thighcircumference", "male", male.percentilesMm[i]);
    assert.equal(
      at.percentile,
      ANSUR2_PERCENTILE_LEVELS[i],
      `level ${ANSUR2_PERCENTILE_LEVELS[i]}`,
    );
  }
  // Halfway between the 50th (624.0) and 55th (631.0) is the 52.5th.
  const mid = ansur2Percentile("thighcircumference", "male", (624 + 631) / 2);
  assert.ok(Math.abs(mid.percentile - 52.5) < 1e-9, `${mid.percentile}`);

  // Outside the table it reports which end, and does NOT invent a number. A normal approximation
  // would happily return 0.02 here, and would be confidently wrong — these are right-skewed.
  const low = ansur2Percentile("thighcircumference", "male", 300);
  assert.equal(low.percentile, null);
  assert.equal(low.beyond, "below-1st");
  const high = ansur2Percentile("thighcircumference", "male", 900);
  assert.equal(high.percentile, null);
  assert.equal(high.beyond, "above-99th");

  assert.throws(() => ansur2Variable("thighcircumfrence"), /no ANSUR II variable/);
});

// -------------------------------------------------------------------------------------------------
// The join
// -------------------------------------------------------------------------------------------------

test("the join is TOTAL over the 15 girth sites, and every matched variable exists", () => {
  assert.equal(GIRTH_ANSUR_JOIN.length, GIRTH_SITES.length);
  const sites = new Set(GIRTH_SITES.map((s) => s.id));
  const joined = new Set(GIRTH_ANSUR_JOIN.map((r) => r.girth));
  assert.deepEqual([...joined].sort(), [...sites].sort());

  let matched = 0;
  for (const row of GIRTH_ANSUR_JOIN) {
    assert.ok(row.because.length > 80, `${row.girth}: the reason is too thin to be a review`);
    if (row.variable === null) {
      // A refusal to match must still name what it is near and which way, or it is a place to hide.
      ansur2Variable(row.nearest.variable);
      assert.ok(["below", "above"].includes(row.nearest.expect));
      assert.ok(row.nearest.because.length > 40, row.girth);
    } else {
      matched++;
      ansur2Variable(row.variable);
      // Every matched row states how the protocols still differ. A match with no caveats would be
      // claiming two independently-designed protocols agree exactly, which none of them do.
      assert.ok(row.caveats.length >= 1, `${row.girth} claims a match with no caveats`);
    }
  }
  assert.equal(matched, 10, "10 of 15 girths have a defensible ANSUR II counterpart");

  // Sided sites join on both sides or neither — a one-sided join is not expressible.
  for (const row of GIRTH_ANSUR_JOIN) {
    if (!row.girth.endsWith(".L")) continue;
    const other = GIRTH_ANSUR_JOIN.find((r) => r.girth === `${row.girth.slice(0, -2)}.R`);
    assert.ok(other, row.girth);
    assert.equal(other.variable, row.variable);
  }
});

test("THE TRAP: the thigh joins to the gluteal-furrow variable, not the one at the knee", () => {
  // The named failure this whole exercise exists to avoid. Both variables are plausible for one site
  // and they measure places 216 mm apart.
  const thigh = GIRTH_ANSUR_JOIN.find((r) => r.girth === "thigh.L");
  assert.equal(thigh.variable, "thighcircumference");
  assert.ok(ansur2Variable("thighcircumference").protocol.includes("gluteal furrow"));
  assert.ok(ansur2Variable("lowerthighcircumference").protocol.includes("suprapatella"));

  // And the hip joins to BUTTOCK circumference — `hipbreadth` is a breadth, and the name is the trap.
  assert.equal(GIRTH_ANSUR_JOIN.find((r) => r.girth === "hip").variable, "buttockcircumference");
});

test("the FLEXED variables are refused as matches, in both directions", () => {
  for (const site of ["upper_arm.L", "forearm.R"]) {
    const row = GIRTH_ANSUR_JOIN.find((r) => r.girth === site);
    assert.equal(row.variable, null, `${site} must not claim a match to a flexed measurement`);
    assert.ok(ansur2Variable(row.nearest.variable).printedAs.includes("FLEXED"));
  }
  // No matched row may point at a flexed variable — the rule, not just these two instances.
  for (const row of GIRTH_ANSUR_JOIN)
    if (row.variable !== null)
      assert.ok(
        !ansur2Variable(row.variable).printedAs.includes("FLEXED"),
        `${row.girth} matched to a flexed protocol`,
      );
});

// -------------------------------------------------------------------------------------------------
// The harness itself
// -------------------------------------------------------------------------------------------------

test("MUST FAIL: the 260 mm femur-only thigh is caught, and the real one is not", () => {
  // The actual historical defect, replayed. A hull over a femur-only skin set left the section open
  // at the inner thigh and measured 260 mm — a number that reads perfectly well as a thigh, that
  // every self-consistency check in this package passed, and that is 152 mm below the smallest thigh
  // among 4,082 men. This is the control that says the harness can fail at all.
  const { girths } = measure({ gender: 1 });
  const real = girths.find((g) => g.id === "thigh.L").circumferenceMm;

  const broken = girths.map((g) => (g.id === "thigh.L" ? { ...g, circumferenceMm: 260 } : g));
  const score = byId(scoreGirths(broken, "male")).get("thigh.L");
  assert.equal(score.verdict, "outside-observed-range");
  assert.equal(score.percentile.beyond, "below-1st");
  assert.ok(score.measuredMm < ansur2Stats("thighcircumference", "male").minMm);

  // …and the real measurement is NOT flagged, so the control is discriminating rather than a
  // threshold that rejects everything.
  const ok = byId(scoreGirths(girths, "male")).get("thigh.L");
  assert.equal(ok.verdict, "in-range");
  assert.ok(real > 500 && real < 700, `thigh ${real} mm`);

  // An absurd value at the other end is caught too — a guard that only fires downward would pass the
  // 1.76 m forearm that hulling a raw section actually produced.
  const huge = girths.map((g) => (g.id === "forearm.L" ? { ...g, circumferenceMm: 1760 } : g));
  const wide = byId(scoreGirths(huge, "male")).get("forearm.L");
  assert.equal(wide.directional.held, false, "1.76 m must break the forearm's directional bound");
});

test("the harness refuses a body it has not been given whole", () => {
  const { girths } = measure({ gender: 1 });
  assert.throws(() => scoreGirths(girths.slice(1), "male"), /expected 15 girths/);
  assert.throws(
    () => scoreGirths([...girths.slice(1), { ...girths[0], id: "elbow.L" }], "male"),
    /no ANSUR II join row/,
  );
});

// -------------------------------------------------------------------------------------------------
// The measurement, scored
// -------------------------------------------------------------------------------------------------

test("REPORT: the neutral male and female bodies, scored against the published table", () => {
  for (const [sex, params] of [
    ["male", { gender: 1 }],
    ["female", { gender: 0 }],
  ]) {
    const { girths, statureMm } = measure(params);
    const scores = scoreGirths(girths, sex);
    const stature = ansur2Stats("stature", sex);
    console.log(
      `\n${formatGirthScores(scores, sex)}\n` +
        `${"stature".padEnd(13)}${statureMm.toFixed(1).padStart(8)}` +
        `${stature.meanMm.toFixed(1).padStart(12)}` +
        `${(statureMm - stature.meanMm).toFixed(1).padStart(8)}` +
        `${(((statureMm - stature.meanMm) / stature.meanMm) * 100).toFixed(1).padStart(8)}` +
        `${((statureMm - stature.meanMm) / stature.sdMm).toFixed(2).padStart(7)}` +
        `${(ansur2Percentile("stature", sex, statureMm).percentile ?? NaN).toFixed(1).padStart(8)}  (context)`,
    );

    // STATURE IS THE CONTROL, and it is what makes the girth numbers readable. Our bodies are close
    // to the ANSUR mean height — within 0.7 SD — so a girth sitting 1-4 SD low is NOT explained by
    // "the body is small". Without this, every girth deficit below could be shrugged off as scale.
    assert.ok(
      Math.abs((statureMm - stature.meanMm) / stature.sdMm) < 1,
      `${sex} stature ${statureMm} vs ANSUR ${stature.meanMm} — the scale control must hold for the ` +
        "girth residuals below to mean anything",
    );

    for (const s of scores) {
      if (s.variable === null) {
        // Every unmatched site's declared direction must hold — EXCEPT the one live defect, which
        // has its own test below and is excluded here by name rather than by widening the rule.
        // These checks are what survives a refusal to match, and they are real: `neck` reading ABOVE
        // ANSUR's lower, wider neck site would mean our site is not where it says it is.
        const knownDefect = sex === "male" && s.girth.startsWith("upper_arm");
        assert.equal(
          s.directional.held,
          !knownDefect,
          `${s.girth}: ${JSON.stringify(s.directional)}`,
        );
        continue;
      }
      // Nothing may be absurd. This is wide on purpose — it is a sanity floor, not a percentile
      // claim, and the informative output is the printed table above.
      assert.ok(
        s.measuredMm > s.reference.minMm * 0.5 && s.measuredMm < s.reference.maxMm * 1.5,
        `${s.girth} ${s.measuredMm} mm against a survey range of ` +
          `${s.reference.minMm}-${s.reference.maxMm} mm`,
      );
    }
  }
});

test("THE WRIST IS THE ONE THAT FAILS — and it is the mesh, not the site", () => {
  // ══ WHAT THIS ASSERTS AND WHY IT IS NOT "LOCKING IN CURRENT OUTPUT" ══════════════════════════
  //
  // The anchor is 124.0 mm — ANSUR II's PUBLISHED minimum female wrist circumference, the smallest
  // of 1,986 women. It is not a number this package produced. What is asserted is that our female
  // wrist falls below it, which is a statement about our mesh relative to a published value.
  //
  // WHAT IT MEANS. Either the measurement is wrong, or hm08's wrists are unusually slender for this
  // population. The evidence says the SECOND, and the discriminator is that the site sits on a FLAT
  // gradient: sweeping the measuring plane ±10 mm along the arm moves the girth by 1.6 mm (male) and
  // 1.1 mm (female), so the site is at a local minimum exactly where a wrist measurement belongs and
  // NO re-siting recovers the 28-33 mm deficit. Re-siting is therefore not the fix, and this test
  // deliberately does not become one.
  //
  // WHAT IT DOES NOT MEAN. Not "anatomically impossible". ANSUR II's minimum is the minimum of a
  // fitness-selected military sample, and a slender wrist is well within human variation — that is
  // question (2), which `ANSUR2_COVERAGE_GAP` says this dataset cannot answer.
  //
  // WHEN THIS TEST SHOULD CHANGE: when the MESH changes, deliberately, and the new number is
  // recorded here. It is a finding under test, not a tolerance.
  // ═════════════════════════════════════════════════════════════════════════════════════════════
  const female = byId(scoreGirths(measure({ gender: 0 }).girths, "female"));
  const wristF = female.get("wrist.L");
  const published = ansur2Stats("wristcircumference", "female");
  assert.equal(published.minMm, 124.0);
  assert.ok(
    wristF.measuredMm < published.minMm,
    `female wrist ${wristF.measuredMm} mm is no longer below the published minimum ${published.minMm} mm — ` +
      "if the mesh changed, update this finding rather than widening it",
  );
  assert.equal(wristF.verdict, "outside-observed-range");

  // The male wrist is inside the observed range but below the 1st percentile — same direction, and
  // it is what says the female failure is a property of the mesh's wrists rather than of one body.
  const male = byId(scoreGirths(measure({ gender: 1 }).girths, "male"));
  const wristM = male.get("wrist.L");
  assert.ok(wristM.measuredMm > ansur2Stats("wristcircumference", "male").minMm);
  assert.equal(wristM.percentile.beyond, "below-1st");

  // AND IT IS THE WORST OF THE TEN, by a margin. If the wrist were merely riding a general
  // lean-body offset it would sit with the others; it does not. This is the comparison that turns
  // "the wrist is low" into "the wrist is differently low".
  const matched = [...female.values()].filter((s) => s.variable !== null);
  const others = matched.filter((s) => !s.girth.startsWith("wrist"));
  assert.ok(
    wristF.z < Math.min(...others.map((s) => s.z)) - 1,
    `female wrist z=${wristF.z.toFixed(2)} vs the next-lowest ${Math.min(...others.map((s) => s.z)).toFixed(2)}`,
  );
  // Every matched girth reads BELOW the ANSUR mean — a systematic direction worth stating rather
  // than discovering twice. The default MakeHuman body is leaner than a 2012 US Army sample, which
  // is a fact about the body and not about the measurement.
  assert.ok(
    matched.every((s) => s.deltaMm < 0),
    "expected every matched girth below the ANSUR mean",
  );
});

test("SECOND FINDING: the upper_arm site is NOT at the mid-humerus, and ANSUR II is what caught it", () => {
  // ══ THE DEFECT ═══════════════════════════════════════════════════════════════════════════════
  //
  // `GIRTH_SITES` declares the upper-arm site as "the mid-humerus, the standard biceps girth site",
  // at 0.5 along the bone named `upper_arm`. But MakeHuman's default rig splits each limb into a
  // SHORT PROXIMAL STUB and a long distal bone, and `upper_arm` is the stub:
  //
  //     upper_arm    64.0 mm      upper_arm.2   188.2 mm      (humerus = 252.2 mm total)
  //     thigh        84.3 mm      thigh.2       337.5 mm      (femur   = 421.8 mm total)
  //
  // So 0.5 along `upper_arm` is 32 mm below the glenohumeral joint — **13% of the way down the
  // humerus, in the deltoid**, not at the mid-humerus. The declaration and the arithmetic disagree.
  //
  // HOW IT SURVIVED. 372.5 mm reads perfectly well as an upper arm. Every self-consistency check in
  // this package passes: it encircles, it mirrors to 1e-6, and it orders correctly against the
  // forearm and the wrist. This is the exact failure mode ANSUR II was brought in for — a number
  // that is wrong in the same way every time, and plausible.
  //
  // WHAT MAKES IT UNARGUABLE. The reference is ANSUR's MAXIMALLY FLEXED biceps: elbow at 90°, fist
  // clenched, maximum voluntary contraction. That is an upper bound on any relaxed arm. Our relaxed
  // male arm exceeds its population MEAN — while every other matched girth on the same body sits at
  // the 6th-26th percentile. A body that lean cannot have an arm that large; the section is
  // catching deltoid.
  //
  // NOT FIXED HERE, DELIBERATELY. Re-siting changes the girths this exercise exists to report, and
  // the brief is to report the number rather than tune it to match. Recorded, with the arithmetic
  // that proves it, so the fix is a decision someone makes on purpose.
  // ═════════════════════════════════════════════════════════════════════════════════════════════
  const male = byId(scoreGirths(measure({ gender: 1 }).girths, "male"));
  const arm = male.get("upper_arm.L");
  const flexed = ansur2Stats("bicepscircumferenceflexed", "male");

  assert.equal(arm.directional.held, false);
  assert.ok(
    arm.measuredMm > flexed.meanMm,
    `relaxed male upper arm ${arm.measuredMm} mm vs the MAXIMALLY FLEXED population mean ` +
      `${flexed.meanMm} mm — if this is no longer exceeded, the site was re-sited and this finding ` +
      "should be closed rather than widened",
  );

  // The rest of the body is lean, which is what turns "the arm is big" into "the arm is wrong".
  const matched = [...male.values()].filter((s) => s.variable !== null);
  assert.ok(
    matched.every((s) => s.z < -0.5),
    "every matched girth on this body is at least half an SD below the ANSUR mean",
  );

  // The female arm does NOT trip the bound, which is why this needs the male body to show up: the
  // gender macro is what puts enough mass on the deltoid to push the section past a flexed arm.
  const female = byId(scoreGirths(measure({ gender: 0 }).girths, "female"));
  assert.equal(female.get("upper_arm.L").directional.held, true);
});

test("the coverage gap is declared, and names what it cannot answer", () => {
  // The gap belongs in the artefact, not in a commit message. Assert it is actually there, because a
  // caveat nobody can find is the same as no caveat.
  assert.ok(ANSUR2_COVERAGE_GAP.validates.length >= 3);
  const cannot = ANSUR2_COVERAGE_GAP.saysNothingAbout.join(" ").toLowerCase();
  for (const missing of ["children", "elderly", "disabled"])
    assert.ok(cannot.includes(missing), `the coverage gap must name ${missing}`);
  assert.ok(ANSUR2_COVERAGE_GAP.wouldNeed.length >= 2, "name what WOULD answer it");
});
