/**
 * The parameter guard is checked at the BOUNDARIES of the physical relation, and against the request
 * shape `POST /fab/slice` documents — not against whatever this module currently emits.
 *
 * The relation is the load-bearing part and it is stated as physics, so the test states it the same
 * way: a 0.4 mm nozzle can lay a layer of at most 0.32 mm (80% — thicker and it cannot be pressed into
 * the one below) and at least 0.10 mm (25% — thinner and the extruder fights its own back-pressure).
 * Those two numbers are arithmetic on the stated fractions, computed here, so a drift in either the
 * fraction or the comparison fails.
 *
 * The query half is checked against the names in the route's own parser (`layerHeight`, `infill`,
 * `nozzleTemp`, …) plus the two cases where "absent" and "falsy" must not be confused: an unheated bed
 * is `bedTemp=0`, and supports off is `supports=0`.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  MAX_LAYER_OF_NOZZLE,
  MIN_LAYER_OF_NOZZLE,
  SLICE_BOUNDS,
  problemsFor,
  sliceProblemsFrom,
  sliceRequestPath,
  validateSliceParams,
} from "./slice-params";

const codes = (p: ReturnType<typeof validateSliceParams>) => p.map((x) => `${x.field}:${x.code}`);

test("a fresh setup with no overrides has nothing to complain about", () => {
  assert.deepEqual(validateSliceParams({}), []);
});

test("the layer/nozzle relation holds exactly at 80% and 25% of the orifice", () => {
  const nozzleDiameterMm = 0.4;
  const thickest = nozzleDiameterMm * MAX_LAYER_OF_NOZZLE; // 0.32
  const thinnest = nozzleDiameterMm * MIN_LAYER_OF_NOZZLE; // 0.10

  assert.deepEqual(validateSliceParams({ nozzleDiameterMm, layerHeightMm: thickest }), []);
  assert.deepEqual(validateSliceParams({ nozzleDiameterMm, layerHeightMm: thinnest }), []);

  const tooThick = validateSliceParams({ nozzleDiameterMm, layerHeightMm: thickest + 0.01 });
  assert.deepEqual(codes(tooThick), ["layerHeightMm:layer-too-thick"]);

  const tooThin = validateSliceParams({ nozzleDiameterMm, layerHeightMm: thinnest - 0.01 });
  assert.deepEqual(codes(tooThin), ["layerHeightMm:layer-too-thin"]);
});

test("the relation names both numbers, so the message can explain rather than assert", () => {
  const [problem] = validateSliceParams({ nozzleDiameterMm: 0.4, layerHeightMm: 0.6 });
  assert.ok(problem && problem.code === "layer-too-thick");
  if (!problem || problem.code !== "layer-too-thick") return;
  assert.equal(problem.layerMm, 0.6);
  assert.equal(problem.nozzleMm, 0.4);
  assert.equal(problem.fraction, MAX_LAYER_OF_NOZZLE);
});

test("without a stated nozzle the relation is NOT checked — an unchecked rule beats an invented one", () => {
  // 0.6 mm is fine through a 0.8 mm nozzle and ruinous through a 0.4 mm one. With no nozzle stated,
  // saying either would be a guess.
  assert.deepEqual(validateSliceParams({ layerHeightMm: 0.6 }), []);
});

test("every numeric field reports its own bounds, and reports them all at once", () => {
  const problems = validateSliceParams({
    layerHeightMm: 5,
    infillPct: 140,
    nozzleTempC: 20,
    bedTempC: -1,
    perimeters: 0,
    solidLayers: 99,
    speedMmPerSec: 0,
    nozzleDiameterMm: 9,
  });
  assert.equal(problems.length, 8, `got ${JSON.stringify(problems)}`);
  for (const p of problems) assert.equal(p.code, "out-of-range");
  const layer = problemsFor(problems, "layerHeightMm")[0]!;
  assert.ok(layer.code === "out-of-range");
  if (layer.code !== "out-of-range") return;
  assert.deepEqual([layer.min, layer.max], [...SLICE_BOUNDS.layerHeightMm]);
});

test("shells and solid layers must be whole; a half shell is not a thing a machine can print", () => {
  assert.deepEqual(codes(validateSliceParams({ perimeters: 2.5 })), ["perimeters:not-an-integer"]);
  assert.deepEqual(codes(validateSliceParams({ solidLayers: 1.5 })), [
    "solidLayers:not-an-integer",
  ]);
  assert.deepEqual(validateSliceParams({ perimeters: 3, solidLayers: 4 }), []);
});

test("a half-typed field is NaN, and NaN is rejected rather than dropped", () => {
  assert.deepEqual(codes(validateSliceParams({ layerHeightMm: Number.NaN })), [
    "layerHeightMm:not-a-number",
  ]);
});

test("the request path carries the profile and only the parameters that were stated", () => {
  const path = sliceRequestPath("fdm_pla_0.20_draft", { layerHeightMm: 0.16, infillPct: 25 });
  const url = new URL(path, "https://example.test");
  assert.equal(url.pathname, "/platform/v1/fab/slice");
  assert.equal(url.searchParams.get("profile"), "fdm_pla_0.20_draft");
  assert.equal(url.searchParams.get("layerHeight"), "0.16");
  assert.equal(url.searchParams.get("infill"), "25");
  // Not stated ⇒ not sent, so the machine bundle's own value stands.
  assert.equal(url.searchParams.has("nozzleTemp"), false);
  assert.equal(url.searchParams.has("supports"), false);
});

test("zero and false are STATED values, not absences", () => {
  const url = new URL(
    sliceRequestPath("p", { bedTempC: 0, supports: false, brim: true }),
    "https://example.test",
  );
  // An unheated bed is a real configuration; dropping it would silently print PETG onto cold glass.
  assert.equal(url.searchParams.get("bedTemp"), "0");
  assert.equal(url.searchParams.get("supports"), "0");
  assert.equal(url.searchParams.get("brim"), "1");
});

test("a bad_slice_params body becomes per-field problems, and anything else becomes none", () => {
  const problems = sliceProblemsFrom({
    error: "bad_slice_params",
    problems: [{ field: "layerHeightMm", detail: "0.6mm is more than 80% of a 0.4mm nozzle" }],
  });
  assert.ok(problems);
  assert.equal(problems!.length, 1);
  assert.equal(problems![0]!.field, "layerHeightMm");
  assert.equal(problems![0]!.code, "from-server");

  // A different failure must NOT be re-labelled as a parameter mistake.
  assert.equal(sliceProblemsFrom({ status: "failed", reason: "the mesh is not manifold" }), null);
  assert.equal(sliceProblemsFrom({ error: "bad_slice_params" }), null);
  assert.equal(sliceProblemsFrom(null), null);
});
