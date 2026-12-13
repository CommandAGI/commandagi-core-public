/**
 * The parameter cascade, tested on the things that make it a cascade rather than a settings map: a
 * partial patch inherits what it does not say, a more specific scope wins, and a mark is not a hole.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { beamFor } from "./materials.js";
import {
  DEFAULT_ENGRAVE_DPI,
  defaultOperation,
  holeAddress,
  isNestableVoid,
  markAddress,
  pathKey,
  resolveBeam,
  validateBeamPatch,
  type BeamOverrides,
  type JobStock,
} from "./params.js";

const STOCK: JobStock = {
  materialId: "plywood",
  thicknessMm: 3,
  machine: { powerW: 40, spotMm: 0.1 },
};

test("with no overrides at all, a path gets the stock's own recipe", () => {
  // The common case, and the reason a person can pick "3mm plywood, 40W" and never type a feed.
  const r = resolveBeam(STOCK, {}, "part1", "outline");
  const stockCut = beamFor("plywood", 3, "cut", STOCK.machine).settings;
  assert.equal(r.settings.feedMmMin, stockCut.feedMmMin);
  assert.equal(r.settings.powerPct, stockCut.powerPct);
  assert.equal(r.settings.operation, "cut");
  assert.deepEqual(
    Object.values(r.from).filter((v) => v !== "stock"),
    [],
    "every field came from the stock",
  );
});

test("a PARTIAL patch inherits what it does not say", () => {
  // The whole reason this is a cascade. Overriding a layer's power must not reset its feed to a default,
  // which is what a full-object override at every level would do.
  const overrides: BeamOverrides = { layers: { "#ff0000": { powerPct: 60 } } };
  const r = resolveBeam(STOCK, overrides, "part1", "outline", "#ff0000");
  assert.equal(r.settings.powerPct, 60);
  assert.equal(r.from.powerPct, "layer");
  assert.equal(
    r.settings.feedMmMin,
    beamFor("plywood", 3, "cut", STOCK.machine).settings.feedMmMin,
    "the feed was NOT reset",
  );
  assert.equal(r.from.feedMmMin, "stock");
});

test("more specific wins, all four levels deep", () => {
  const overrides: BeamOverrides = {
    layers: { blue: { powerPct: 10, feedMmMin: 100, passes: 1 } },
    parts: { part1: { powerPct: 20, feedMmMin: 200 } },
    paths: { [pathKey("part1", "outline")]: { powerPct: 30 } },
  };
  const r = resolveBeam(STOCK, overrides, "part1", "outline", "blue");
  assert.equal(r.settings.powerPct, 30, "the path wins");
  assert.equal(r.from.powerPct, "path");
  assert.equal(r.settings.feedMmMin, 200, "the part wins where the path is silent");
  assert.equal(r.from.feedMmMin, "part");
  assert.equal(r.settings.passes, 1, "the layer wins where both are silent");
  assert.equal(r.from.passes, "layer");

  // THE CONTROL: a DIFFERENT part on the same layer gets the layer's numbers, so the part patch really
  // is scoped and not global.
  const other = resolveBeam(STOCK, overrides, "part2", "outline", "blue");
  assert.equal(other.settings.powerPct, 10);
  assert.equal(other.from.powerPct, "layer");
});

test("changing the operation recomputes the energy, it does not relabel the cut", () => {
  // The failure this prevents: computing the cut recipe first and then calling it an engrave would give
  // a decorative pass enough power to sever the part.
  const r = resolveBeam(STOCK, { layers: { g: { operation: "engrave" } } }, "p", "outline", "g");
  assert.equal(r.settings.operation, "engrave");
  assert.equal(
    r.settings.feedMmMin,
    beamFor("plywood", 3, "engrave", STOCK.machine).settings.feedMmMin,
  );
  assert.notEqual(
    r.settings.feedMmMin,
    beamFor("plywood", 3, "cut", STOCK.machine).settings.feedMmMin,
  );
});

test("a MARK defaults to score and an outline defaults to cut", () => {
  // A mark defaulted to `cut` would sever a fold line: a part in two pieces rather than a part that folds.
  assert.equal(defaultOperation("outline"), "cut");
  assert.equal(defaultOperation(holeAddress(0)), "cut");
  assert.equal(defaultOperation(markAddress(0)), "score");
  assert.equal(resolveBeam(STOCK, {}, "p", markAddress(2)).settings.operation, "score");
});

test("a mark is NOT a nestable void — only a hole is", () => {
  // The bug this prevents is invisible: nesting a part inside a fold line places two parts on top of
  // each other, and it "fits" only because the mark was mistaken for removed material.
  assert.equal(isNestableVoid(holeAddress(0)), true);
  assert.equal(isNestableVoid(markAddress(0)), false);
  assert.equal(isNestableVoid("outline"), false);
});

test("DPI reaches an engrave and is REPORTED as ignored on a cut", () => {
  const engraved = resolveBeam(
    STOCK,
    { layers: { logo: { operation: "engrave", dpi: 500 } } },
    "p",
    markAddress(0),
    "logo",
  );
  assert.equal(engraved.dpi, 500);
  assert.deepEqual(engraved.notes, []);

  // Set on something that cuts: not silently dropped, because somebody typed it and it will not be used.
  const cut = resolveBeam(STOCK, { parts: { p: { dpi: 500 } } }, "p", "outline");
  assert.equal(cut.dpi, undefined);
  assert.ok(
    cut.notes.some((n) => /ignored/.test(n)),
    cut.notes.join(" | "),
  );
});

test("an engrave with no stated DPI gets a resolution that is round in millimetres", () => {
  const r = resolveBeam(STOCK, { parts: { p: { operation: "engrave" } } }, "p", "outline");
  assert.equal(r.dpi, DEFAULT_ENGRAVE_DPI);
  // 254 DPI is 0.1mm per line — round in the units this engine works in, not in inches. Compared with a
  // tolerance because 25.4/254 is 0.09999999999999999 in binary floating point, which is a fact about
  // doubles and not about the resolution.
  assert.ok(Math.abs(25.4 / DEFAULT_ENGRAVE_DPI - 0.1) < 1e-12);
});

test("a hazardous material still refuses, through the cascade", () => {
  // The refusal must not be reachable-around by overriding numbers.
  assert.throws(
    () =>
      resolveBeam(
        { materialId: "pvc", thicknessMm: 3, machine: { powerW: 40 } },
        { paths: { [pathKey("p", "outline")]: { powerPct: 50, feedMmMin: 500 } } },
        "p",
        "outline",
      ),
    /must not be cut with a laser/,
  );
});

test("patches are bounds-checked, and an absent field is not checked", () => {
  assert.deepEqual(validateBeamPatch({}), [], "an empty patch is valid — that is what a patch is");
  assert.deepEqual(validateBeamPatch({ powerPct: 60, feedMmMin: 900 }), []);
  assert.equal(validateBeamPatch({ powerPct: 150 })[0]?.field, "powerPct");
  assert.equal(validateBeamPatch({ passes: 2.5 })[0]?.field, "passes");
  assert.equal(validateBeamPatch({ dpi: 5 })[0]?.field, "dpi");
  assert.equal(validateBeamPatch({ operation: "vaporise" as never })[0]?.field, "operation");
  // Every problem, not the first.
  assert.equal(validateBeamPatch({ powerPct: 150, dpi: 5, passes: 0 }).length, 3);
});

test("a label travels with the cascade so a layer reads as words, not a hex colour", () => {
  const r = resolveBeam(
    STOCK,
    { layers: { "#ff0000": { label: "Cut through", operation: "cut" } } },
    "p",
    "outline",
    "#ff0000",
  );
  assert.equal(r.label, "Cut through");
});
