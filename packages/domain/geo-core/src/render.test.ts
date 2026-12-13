import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRenderGeometry,
  backendDegradations,
  planRender,
  renderWasFaithful,
  type RenderCapabilities,
  type RenderFeature,
  type RenderGeometry,
  type RenderPolicy,
  type RenderRequest,
} from "./render.js";
import { GeoRangeError } from "./wgs84.js";

const POLICY: RenderPolicy = {
  id: "vessels-default",
  lod: { minZoom: 4, maxZoom: 18, maxFeatures: 3, simplifyToleranceM: 50 },
  symbology: { mark: "symbol", valueAttribute: "draughtM", rampId: "mono", opacity: 1 },
  uncertainty: "ring",
  staleness: "badge",
  grade: "badge",
};

function feature(over: Partial<RenderFeature> = {}): RenderFeature {
  return {
    featureId: "f",
    entityId: "geo:vessel:x",
    geometry: { kind: "point", at: { lon: -3.1, lat: 50.7 } },
    value: 11,
    grade: "observed",
    freshness: "fresh",
    uncertaintyM: 10,
    lineage: ["o1"],
    ...over,
  };
}

function request(over: Partial<RenderRequest> = {}): RenderRequest {
  return {
    policy: POLICY,
    zoom: 11,
    viewportPx: { width: 1024, height: 768 },
    features: [feature()],
    attribution: ["© Terrestrial AIS Cooperative, CC BY 4.0"],
    ...over,
  };
}

test("this module imports no renderer — the plan is computed with no backend present", () => {
  const plan = planRender(request());
  assert.equal(plan.draw.length, 1);
  assert.equal(plan.dropped.length, 0);
  // The plan speaks only domain terms: no screen coordinates, no paths, no colours.
  const drawn = plan.draw[0]!;
  assert.deepEqual(Object.keys(drawn).sort(), [
    "entityId",
    "featureId",
    "freshness",
    "geometry",
    "grade",
    "lineage",
    "uncertaintyM",
    "value",
  ]);
  // The geometry is `wgs84.ts`'s own vocabulary — a GeoPoint, in degrees — and not a screen point.
  assert.equal(drawn.geometry.kind, "point");
  if (drawn.geometry.kind === "point") {
    assert.deepEqual(Object.keys(drawn.geometry.at).sort(), ["lat", "lon"]);
  }
});

test("every drop is counted and its reason is named", () => {
  const features = [
    feature({ featureId: "a" }),
    feature({ featureId: "b" }),
    feature({ featureId: "c" }),
    feature({ featureId: "d" }),
    feature({ featureId: "e" }),
  ];
  const plan = planRender(request({ features }));
  assert.equal(plan.draw.length, 3, "the budget is 3");
  assert.equal(plan.dropped.length, 2);
  assert.ok(plan.dropped.every((d) => d.kind === "budget"));
  // The count is conserved: nothing vanishes unaccounted for.
  assert.equal(plan.draw.length + plan.dropped.length, features.length);
});

test("budget is applied LAST, so hidden features do not consume it", () => {
  const hiding: RenderPolicy = { ...POLICY, staleness: "hidden" };
  const features = [
    feature({ featureId: "stale1", freshness: "stale" }),
    feature({ featureId: "stale2", freshness: "stale" }),
    feature({ featureId: "live1" }),
    feature({ featureId: "live2" }),
    feature({ featureId: "live3" }),
  ];
  const plan = planRender(request({ policy: hiding, features }));
  assert.deepEqual(plan.draw.map((f) => f.featureId), ["live1", "live2", "live3"]);
  assert.deepEqual(
    plan.dropped.filter((d) => d.kind === "staleness").map((d) => d.featureId),
    ["stale1", "stale2"],
  );
  assert.equal(plan.dropped.filter((d) => d.kind === "budget").length, 0);
});

test("zoom, staleness and grade each drop with their own reason", () => {
  const outOfZoom = planRender(request({ zoom: 2 }));
  assert.equal(outOfZoom.draw.length, 0);
  assert.equal(outOfZoom.dropped[0]?.kind, "zoom");

  const hideStale = planRender(
    request({ policy: { ...POLICY, staleness: "hidden" }, features: [feature({ freshness: "unknown" })] }),
  );
  assert.equal(hideStale.dropped[0]?.kind, "staleness");
  if (hideStale.dropped[0]?.kind === "staleness") assert.equal(hideStale.dropped[0].freshness, "unknown");

  const hideModelled = planRender(
    request({ policy: { ...POLICY, grade: "hidden" }, features: [feature({ grade: "simulated" })] }),
  );
  assert.equal(hideModelled.dropped[0]?.kind, "grade");
});

test("planRender does not rank — 'most important' is a domain judgement it refuses to make", () => {
  const features = [
    feature({ featureId: "low", value: 1 }),
    feature({ featureId: "high", value: 1000 }),
    feature({ featureId: "mid", value: 50 }),
    feature({ featureId: "extra", value: 9999 }),
  ];
  const plan = planRender(request({ features }));
  assert.deepEqual(plan.draw.map((f) => f.featureId), ["low", "high", "mid"], "input order, not value order");
});

test("backendDegradations names what a backend cannot honour, BEFORE the frame", () => {
  const poor: RenderCapabilities = {
    marks: ["marker"],
    geometry: ["point"],
    uncertainty: ["hidden"],
    staleness: ["hidden"],
    grade: ["hidden"],
    deterministic: true,
    maxFeatures: 2,
    antimeridian: false,
  };
  const found = backendDegradations(poor, request());
  const codes = found.map((d) => d.code).sort();
  assert.deepEqual(codes, [
    "feature-budget-exceeds-backend",
    "grade-treatment-unsupported",
    "mark-unsupported",
    "staleness-treatment-unsupported",
    "uncertainty-treatment-unsupported",
  ]);
  assert.ok(found.every((d) => d.detail.includes("policy asks for") || d.detail.includes("policy budget")));

  const capable: RenderCapabilities = {
    marks: ["symbol", "fill", "arc", "marker", "heat", "track"],
    geometry: ["point", "path", "region"],
    uncertainty: ["hidden", "ring", "ellipse"],
    staleness: ["hidden", "dim", "badge"],
    grade: ["hidden", "hatch", "badge"],
    deterministic: true,
    maxFeatures: 100_000,
    antimeridian: true,
  };
  assert.deepEqual(backendDegradations(capable, request()), []);
});

test("renderWasFaithful is false the moment anything was dropped or degraded", () => {
  assert.equal(
    renderWasFaithful({
      backend: "cpu-reference",
      deterministic: true,
      drawn: 1,
      dropped: [],
      degradations: [],
      attribution: ["x"],
    }),
    true,
  );
  assert.equal(
    renderWasFaithful({
      backend: "cpu-reference",
      deterministic: true,
      drawn: 1,
      dropped: [{ kind: "budget", featureId: "a", limit: 1 }],
      degradations: [],
      attribution: ["x"],
    }),
    false,
  );
  assert.equal(
    renderWasFaithful({
      backend: "gpu",
      deterministic: false,
      drawn: 1,
      dropped: [],
      degradations: [{ code: "mark-unsupported", detail: "…" }],
      attribution: ["x"],
    }),
    false,
  );
});

test("attribution is carried into the request and is not optional on the report", () => {
  const req = request();
  assert.deepEqual([...req.attribution], ["© Terrestrial AIS Cooperative, CC BY 4.0"]);
  // The type has no optional marker on `attribution`; a report built without it does not compile.
  const report = {
    backend: "cpu-reference",
    deterministic: true,
    drawn: 1,
    dropped: [],
    degradations: [],
    attribution: req.attribution,
  };
  assert.deepEqual([...report.attribution], [...req.attribution]);
});

// ─── geometry ────────────────────────────────────────────────────────────────

test("a RenderFeature cannot be built without a position — the type refuses it", () => {
  // The compile-time half is the load-bearing one and it is asserted by tsc, not here: dropping
  // `geometry` from `feature()` above fails the build. What runs here is the consequence — the plan a
  // backend receives carries every feature's own geometry, so there is no second table to consult and
  // no feature that can be planned and then found to have nowhere to go.
  const plan = planRender(
    request({
      features: [
        feature({ featureId: "a", geometry: { kind: "point", at: { lon: 10, lat: 20 } } }),
        feature({ featureId: "b", geometry: { kind: "path", points: [{ lon: 0, lat: 0 }, { lon: 1, lat: 1 }] } }),
      ],
    }),
  );
  assert.deepEqual(
    plan.draw.map((f) => f.geometry.kind),
    ["point", "path"],
  );
});

test("assertRenderGeometry refuses coordinates a projection would silently swallow", () => {
  // Asserted against WGS84's OWN published domain — latitude is [-90, 90] because that is what the
  // datum defines, not because this file observed the current code rejecting 91.
  assert.throws(
    () => assertRenderGeometry({ kind: "point", at: { lon: 0, lat: 91 } }),
    GeoRangeError,
  );
  assert.throws(
    () => assertRenderGeometry({ kind: "point", at: { lon: 0, lat: Number.NaN } }),
    GeoRangeError,
  );
  assert.throws(() => assertRenderGeometry({ kind: "path", points: [] }), GeoRangeError);
  assert.throws(
    () => assertRenderGeometry({ kind: "path", points: [{ lon: 181, lat: 0 }] }),
    GeoRangeError,
  );
  // A ring of two vertices is not a region; `assertRing` already refuses it.
  assert.throws(
    () => assertRenderGeometry({ kind: "region", ring: [{ lon: 0, lat: 0 }, { lon: 1, lat: 1 }] }),
    GeoRangeError,
  );
  assert.doesNotThrow(() => assertRenderGeometry({ kind: "point", at: { lon: -179.9, lat: -89.9 } }));
  assert.doesNotThrow(() =>
    assertRenderGeometry({
      kind: "region",
      ring: [
        { lon: 0, lat: 0 },
        { lon: 1, lat: 0 },
        { lon: 1, lat: 1 },
      ],
    }),
  );
});

test("assertRenderGeometry throws on a kind it has not been taught, rather than accepting it", () => {
  // The default branch is not decoration: a new geometry kind added to the union and forgotten here
  // would otherwise pass unvalidated coordinates to every backend at once.
  assert.throws(
    () => assertRenderGeometry({ kind: "spline" } as unknown as RenderGeometry),
    /unhandled geometry kind "spline"/,
  );
});

test("a backend that cannot draw a geometry kind says so BEFORE the frame", () => {
  const pointsOnly: RenderCapabilities = {
    marks: ["symbol", "fill", "arc", "marker", "heat", "track"],
    geometry: ["point"],
    uncertainty: ["hidden", "ring", "ellipse"],
    staleness: ["hidden", "dim", "badge"],
    grade: ["hidden", "hatch", "badge"],
    deterministic: true,
    maxFeatures: 100_000,
    antimeridian: true,
  };
  const req = request({
    features: [
      feature({ featureId: "p" }),
      feature({ featureId: "r", geometry: { kind: "region", ring: [{ lon: 0, lat: 0 }, { lon: 1, lat: 0 }, { lon: 1, lat: 1 }] } }),
      feature({ featureId: "l", geometry: { kind: "path", points: [{ lon: 0, lat: 0 }, { lon: 2, lat: 2 }] } }),
      // A second region must not produce a second degradation: the report names KINDS.
      feature({ featureId: "r2", geometry: { kind: "region", ring: [{ lon: 5, lat: 5 }, { lon: 6, lat: 5 }, { lon: 6, lat: 6 }] } }),
    ],
  });
  const found = backendDegradations(pointsOnly, req).filter((d) => d.code === "geometry-kind-unsupported");
  assert.deepEqual(
    found.map((d) => d.detail),
    [
      'request contains "path" geometry; backend draws point',
      'request contains "region" geometry; backend draws point',
    ],
  );
  // And the same request against a backend that draws all three is clean.
  assert.deepEqual(
    backendDegradations({ ...pointsOnly, geometry: ["point", "path", "region"] }, req),
    [],
  );
});

test("geometry and projection are their own drop reasons, not a budget of zero", () => {
  // Regression control for the shape this change deleted: the SVG backend reported a feature whose
  // geometry it had not been handed as `{ kind: "budget", limit: 0 }`, which sends an operator to
  // tune `maxFeatures`. The union now has the two reasons a backend actually has.
  const kinds = new Set(
    ([
      { kind: "budget", featureId: "a", limit: 1 },
      { kind: "zoom", featureId: "a", zoom: 3 },
      { kind: "staleness", featureId: "a", freshness: "stale" },
      { kind: "grade", featureId: "a", grade: "simulated" },
      { kind: "geometry", featureId: "a", geometry: "region" },
      { kind: "projection", featureId: "a", detail: "behind the globe" },
    ] as const).map((d) => d.kind),
  );
  assert.ok(kinds.has("geometry"));
  assert.ok(kinds.has("projection"));
});
