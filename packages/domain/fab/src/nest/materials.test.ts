/**
 * The material model, tested on the two scalings a settings TABLE gets wrong and on the refusals.
 *
 * The reason this is a model and not a lookup is that a table is written for one machine and silently
 * misapplied to every other. So the load-bearing assertions here are proportionalities — double the
 * thickness, halve the feed; double the watts, double the feed — which are properties of the physics
 * and are not satisfiable by accident.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LASER_MATERIALS,
  LaserMaterialRefused,
  OPERATION_ORDER,
  beamFor,
  laserMaterial,
  nestKerfFor,
  recipeFor,
} from "./materials.js";

const CO2_40W = { powerW: 40, spotMm: 0.1, minFeedMmMin: 60, maxFeedMmMin: 12000 };

test("doubling the thickness halves the cutting feed", () => {
  // The line energy needed is proportional to thickness, so the feed is inversely proportional to it.
  // A lookup table has no reason to obey this and typically does not.
  const thin = beamFor("plywood", 3, "cut", CO2_40W).settings.feedMmMin;
  const thick = beamFor("plywood", 6, "cut", CO2_40W).settings.feedMmMin;
  assert.ok(Math.abs(thin / thick - 2) < 0.02, `3mm gave ${thin}, 6mm gave ${thick}`);
});

test("doubling the machine's power doubles the cutting feed", () => {
  const small = beamFor("plywood", 3, "cut", { ...CO2_40W, powerW: 40 }).settings.feedMmMin;
  const big = beamFor("plywood", 3, "cut", { ...CO2_40W, powerW: 80 }).settings.feedMmMin;
  assert.ok(Math.abs(big / small - 2) < 0.02, `40W gave ${small}, 80W gave ${big}`);
});

test("the feed follows the handbook relation exactly", () => {
  // Written out rather than pasted: plywood is 3.6 J/mm², a 40 W tube at the 85% duty ceiling delivers
  // 34 W, and 6 mm needs 3.6 * 6 = 21.6 J per mm of cut. So 60 * 34 / 21.6 = 94.4 mm/min.
  const feed = beamFor("plywood", 6, "cut", { powerW: 40 }).settings.feedMmMin;
  assert.equal(feed, Math.round((60 * (40 * 0.85)) / (3.6 * 6)));
  assert.equal(feed, 94);
});

test("a score and an engrave do NOT scale with thickness — they act on the surface", () => {
  // A fold line on 12mm ply is the same fold line as on 3mm. A model that scaled every operation with
  // thickness would have a score on thick stock crawl at cutting speed for no reason.
  const thin = beamFor("plywood", 3, "score", CO2_40W).settings.feedMmMin;
  const thick = beamFor("plywood", 12, "score", CO2_40W).settings.feedMmMin;
  assert.equal(thin, thick);

  // THE CONTROL: the cut on the same two thicknesses is not equal, so this is a property of the
  // OPERATION and not of the whole model being thickness-blind.
  assert.notEqual(
    beamFor("plywood", 3, "cut", CO2_40W).settings.feedMmMin,
    beamFor("plywood", 12, "cut", CO2_40W).settings.feedMmMin,
  );
});

test("a score is faster than an engrave, which is faster than a cut", () => {
  const at = (op: "cut" | "score" | "engrave") =>
    beamFor("acrylic", 3, op, CO2_40W).settings.feedMmMin;
  assert.ok(at("score") > at("engrave"), "a score removes less than an engrave");
  assert.ok(at("engrave") > at("cut"), "an engrave removes less than a cut");
});

test("too slow becomes MORE PASSES, not a slower pass", () => {
  // 12mm hardwood on a 40W tube wants a feed under the machine's usable minimum. A single crawling pass
  // chars the kerf and the char absorbs the next pass instead of the material, so the answer is to split
  // the energy across passes and keep the head moving.
  const r = beamFor("hardwood", 10, "cut", { ...CO2_40W, minFeedMmMin: 300 });
  assert.ok(r.settings.passes > 1, `expected several passes, got ${r.settings.passes}`);
  assert.ok(r.settings.feedMmMin >= 300, "each pass is at or above the machine's usable feed");
  assert.ok(
    r.notes.some((n) => /char/.test(n)),
    r.notes.join(" | "),
  );

  // THE CONTROL: the same cut on a machine with no stated minimum is one pass, so the split is caused by
  // the LIMIT and not by the thickness.
  assert.equal(beamFor("hardwood", 10, "cut", { powerW: 40 }).settings.passes, 1);
});

test("total energy is conserved across the pass split", () => {
  // Splitting into N passes at N times the feed delivers the same joules — that is what makes it a
  // scheduling change rather than a different cut.
  const one = beamFor("hardwood", 10, "cut", { powerW: 40 }).settings;
  const many = beamFor("hardwood", 10, "cut", { powerW: 40, minFeedMmMin: 300 }).settings;
  const energy = (s: { feedMmMin: number; passes: number }) => s.passes / s.feedMmMin;
  assert.ok(Math.abs(energy(one) / energy(many) - 1) < 0.02);
});

test("a feed the machine cannot reach is clamped AND reported", () => {
  // Card on a big tube wants a feed no gantry will do. Emitting it would produce G-code the controller
  // silently limits, and a cut that then over-burns for no visible reason.
  const r = beamFor("cardstock", 0.3, "cut", { powerW: 100, maxFeedMmMin: 6000 });
  assert.equal(r.settings.feedMmMin, 6000);
  assert.ok(
    r.notes.some((n) => /tops out/.test(n)),
    r.notes.join(" | "),
  );
});

test("kerf grows with thickness and is never below the spot size", () => {
  const thin = beamFor("acrylic", 3, "cut", CO2_40W).settings.kerfMm;
  const thick = beamFor("acrylic", 12, "cut", CO2_40W).settings.kerfMm;
  assert.ok(thick > thin, "a thicker sheet opens a wider slot as the beam diverges below focus");
  assert.ok(thin >= 0.1, "the focused spot is the floor");
  // A score removes no width worth nesting for.
  assert.equal(beamFor("acrylic", 3, "score", CO2_40W).settings.kerfMm, 0);
  assert.equal(nestKerfFor("acrylic", 3, CO2_40W), thin);
});

test("PVC is REFUSED, by name, with the reason", () => {
  // The most important assertion in this file. A returned object with a warning field is a field some
  // caller does not read; a thrown error is not.
  assert.throws(
    () => beamFor("pvc", 3, "cut", CO2_40W),
    (err: unknown) => {
      assert.ok(err instanceof LaserMaterialRefused);
      assert.equal(err.materialId, "pvc");
      assert.equal(err.hazard.kind, "corrosive-gas");
      assert.match(err.hazard.detail, /hydrochloric/);
      return true;
    },
  );
});

test("every hazardous material refuses, and every safe one cuts", () => {
  for (const m of LASER_MATERIALS) {
    if (m.hazard) {
      assert.throws(
        () => beamFor(m.id, 3, "cut", CO2_40W),
        LaserMaterialRefused,
        `${m.id} must refuse`,
      );
    } else {
      const r = beamFor(m.id, 3, "cut", CO2_40W);
      assert.ok(r.settings.feedMmMin > 0 && r.settings.powerPct > 0, `${m.id} produced no cut`);
    }
  }
  // The four that must never reach a laser are all present, so the app can NAME them rather than
  // leaving a user to wonder why their material is missing from the list.
  const refused = LASER_MATERIALS.filter((m) => m.hazard)
    .map((m) => m.id)
    .sort();
  assert.deepEqual(refused, ["abs", "fibreglass", "polycarbonate", "pvc"]);
});

test("an unknown material throws rather than falling back", () => {
  // Cutting plywood settings into acrylic is exactly the class of silent-wrong this codebase refuses.
  assert.throws(() => beamFor("unobtanium", 3, "cut", CO2_40W), /unknown material/);
});

test("over-thickness is a warning, not a refusal", () => {
  // A laser will attempt it and the result is poor rather than dangerous, so the honest answer is a
  // sentence rather than a locked control.
  const r = beamFor("acrylic", 25, "cut", CO2_40W);
  assert.ok(r.settings.feedMmMin > 0);
  assert.ok(
    r.notes.some((n) => /tapered edge|charring/.test(n)),
    r.notes.join(" | "),
  );
});

test("a recipe runs engrave, then score, then cut — whatever order it was asked in", () => {
  // Cutting frees the part; anything done to it afterwards lands somewhere else. The caller does not
  // get to choose this, which is the point.
  const r = recipeFor("plywood", 3, ["cut", "engrave", "score"], CO2_40W);
  assert.deepEqual(
    r.steps.map((s) => s.operation),
    ["engrave", "score", "cut"],
  );
  assert.deepEqual([...OPERATION_ORDER], ["engrave", "score", "cut"]);

  // Only the operations asked for appear.
  assert.deepEqual(
    recipeFor("plywood", 3, ["cut"], CO2_40W).steps.map((s) => s.operation),
    ["cut"],
  );
});

test("the duty ceiling is honoured, and a diode may be given all of it", () => {
  assert.equal(beamFor("plywood", 3, "cut", { powerW: 40 }).settings.powerPct, 85);
  assert.equal(beamFor("plywood", 3, "cut", { powerW: 5, maxDutyPct: 100 }).settings.powerPct, 100);
  // …and the delivered energy follows the ceiling, so a 100% diode is not just a relabelled 85%.
  const capped = beamFor("plywood", 3, "cut", { powerW: 40 }).settings.feedMmMin;
  const full = beamFor("plywood", 3, "cut", { powerW: 40, maxDutyPct: 100 }).settings.feedMmMin;
  assert.ok(Math.abs(full / capped - 100 / 85) < 0.02);
});

test("the material table is exhaustive enough to be usable", () => {
  assert.ok(laserMaterial("plywood"));
  assert.equal(laserMaterial("nope"), undefined);
  // Physical ordering that is not this code's output: MDF takes more energy than plywood, hardwood more
  // than MDF, and paper least of all.
  const e = (id: string) => laserMaterial(id)!.cutEnergyJPerMm2;
  assert.ok(e("cardstock") < e("acrylic"));
  assert.ok(e("plywood") < e("mdf"));
  assert.ok(e("mdf") < e("hardwood"));
});
