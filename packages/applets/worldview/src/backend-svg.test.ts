/**
 * Backend tests — the `GeoRenderBackend` contract, and the promise that gives it its value:
 * **every degradation is reported**.
 *
 * `geo-core/render.ts` states the reason in one sentence: *"dropping 40,000 of 41,000 vessels to hit
 * a frame budget produces a picture of an empty ocean that looks exactly like an empty ocean."* So
 * each test here pairs a picture with the report that must accompany it, and every mechanism has a
 * control where the mechanism is absent and the report is correspondingly clean.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  GeoRangeError,
  planRender,
  renderWasFaithful,
  type LinearRing,
  type RenderFeature,
  type RenderGeometry,
  type RenderPolicy,
  type RenderRequest,
  type ViewState,
} from "@commandagi/geo-core";
import {
  SVG_BACKEND_CAPABILITIES,
  SVG_BACKEND_ID,
  SvgGeoRenderBackend,
  composeSvg,
  renderSvgFrame,
  type SvgBackendInput,
} from "./backend-svg.js";

const VIEWPORT = { width: 800, height: 600 };
const VIEW: ViewState = { center: { lat: 20, lon: 0 }, zoom: 2, bearingDeg: 0, pitchDeg: 0 };

const POLICY: RenderPolicy = {
  id: "test/points",
  lod: { minZoom: 0, maxZoom: 24, maxFeatures: 100, simplifyToleranceM: 0 },
  symbology: { mark: "symbol", valueAttribute: "v", rampId: "accent-mono", opacity: 1 },
  uncertainty: "ring",
  staleness: "badge",
  grade: "badge",
};

// A square of land, well inside the visible hemisphere from VIEW.
const LAND: LinearRing[] = [
  [
    { lat: 10, lon: -10 },
    { lat: 10, lon: 10 },
    { lat: 30, lon: 10 },
    { lat: 30, lon: -10 },
    { lat: 10, lon: -10 },
  ],
];

/** A point geometry, in the datum's own terms. */
function at(lat: number, lon: number): RenderGeometry {
  return { kind: "point", at: { lat, lon } };
}

/**
 * A feature that CARRIES ITS OWN POSITION.
 *
 * Before 2026-08-30 this helper had a sibling — `placement(id, lat, lon)` — because `RenderFeature`
 * had no geometry and the backend kept a side-table keyed by `featureId`. Its disappearance is the
 * change under test: there is now exactly one place a feature's position lives.
 */
function feature(id: string, over: Partial<RenderFeature> = {}): RenderFeature {
  return {
    featureId: id,
    entityId: id,
    geometry: at(20, 0),
    value: 1,
    grade: "observed",
    freshness: "fresh",
    uncertaintyM: 50_000,
    label: id,
    lineage: [`obs:${id}`],
    ...over,
  };
}

function request(features: RenderFeature[], policy = POLICY, attribution: string[] = ["© test"]): RenderRequest {
  return { policy, zoom: VIEW.zoom, viewportPx: VIEWPORT, features, attribution };
}

function input(over: Partial<SvgBackendInput> = {}): SvgBackendInput {
  return {
    projection: "equirectangular",
    view: VIEW,
    viewportPx: VIEWPORT,
    land: LAND,
    layerId: "test",
    ...over,
  };
}

test("the backend renders, and the frame is a single well-formed svg", () => {
  const req = request([feature("a", { geometry: at(20, 0) }), feature("b", { geometry: at(22, 3) })]);
  const { svg, report } = renderSvgFrame(input(), req, planRender(req));
  assert.equal(report.backend, SVG_BACKEND_ID);
  assert.equal(report.drawn, 2);
  assert.match(svg, /^<svg class="wv-svg"/);
  assert.equal(svg.split("<svg").length, 2);
  assert.match(svg, /<path class="wv-land"/);
  assert.match(svg, /data-layer="test"/);
});

test("control: the same inputs produce byte-identical output — `deterministic: true` is a promise", () => {
  const build = (features: RenderFeature[]): string => {
    const req = request(features);
    return renderSvgFrame(input({ projection: "orthographic" }), req, planRender(req)).svg;
  };
  const three = [
    feature("m", { geometry: at(20, 2) }),
    feature("a", { geometry: at(21, 1) }),
    feature("z", { geometry: at(22, 3) }),
  ];
  assert.equal(build(three), build(three));
  assert.equal(SVG_BACKEND_CAPABILITIES.deterministic, true);
});

// ── Geometry ─────────────────────────────────────────────────────────────────────────────────────

test("a feature's position comes from the FEATURE, and there is no second place it could come from", () => {
  // The regression this replaces: the backend used to look each feature up in a `placements` array,
  // and a feature the array missed was reported as `{ kind: "budget", limit: 0 }` — a drop reason
  // that sends an operator to tune `maxFeatures` for a fault that has nothing to do with budget.
  // `SvgBackendInput` no longer HAS that array (tsc enforces it), so the case cannot arise.
  const req = request([feature("here", { geometry: at(20, 0) }), feature("there", { geometry: at(25, 5) })]);
  const { svg, report } = renderSvgFrame(input(), req, planRender(req));
  assert.equal(report.drawn, 2);
  assert.equal(renderWasFaithful(report), true);
  assert.ok(svg.includes('data-feature="here"'));
  assert.ok(svg.includes('data-feature="there"'));
  // And the two are at DIFFERENT screen positions — the geometry is read, not defaulted.
  const cx = [...svg.matchAll(/class="wv-mark" cx="([-\d.]+)"/g)].map((m) => m[1]);
  assert.equal(cx.length, 2);
  assert.notEqual(cx[0], cx[1]);
});

test("control: a geometry this backend has no primitive for is DROPPED and named, not reduced to a dot", () => {
  const region: RenderGeometry = {
    kind: "region",
    ring: [
      { lat: 15, lon: -5 },
      { lat: 15, lon: 5 },
      { lat: 25, lon: 5 },
    ],
  };
  const req = request([feature("point"), feature("area", { geometry: region })]);
  const { svg, report } = renderSvgFrame(input(), req, planRender(req));
  assert.equal(report.drawn, 1, "the region is not drawn");
  assert.ok(!svg.includes('data-feature="area"'));
  assert.ok(report.dropped.some((d) => d.kind === "geometry" && d.featureId === "area"));
  assert.ok(report.degradations.some((d) => d.code === "geometry-kind-undrawable"));
  // Declared BEFORE the frame too, from the capabilities alone.
  assert.ok(report.degradations.some((d) => d.code === "geometry-kind-unsupported"));
  assert.ok(!SVG_BACKEND_CAPABILITIES.geometry.includes("region"));
  // The control: the same feature as a point draws and the report is clean of both codes.
  const asPoint = request([feature("point"), feature("area", { geometry: at(18, 2) })]);
  const clean = renderSvgFrame(input(), asPoint, planRender(asPoint)).report;
  assert.equal(clean.drawn, 2);
  assert.ok(!clean.degradations.some((d) => d.code.startsWith("geometry-kind")));
  assert.ok(!clean.dropped.some((d) => d.kind === "geometry"));
});

test("control: a malformed coordinate THROWS at the backend boundary rather than vanishing", () => {
  // A latitude of 91 is a bug in whoever produced it — a transposed lon/lat pair, a degrees/radians
  // mix-up, a column read wrong. Projected without complaint it lands somewhere plausible-looking off
  // the top of the frame, and a mark that is absent because it was never valid looks exactly like a
  // mark that is absent because the thing is not there.
  //
  // The policy here hides uncertainty and the feature declares none, DELIBERATELY: with a ring to
  // draw, `bboxAround` would validate the point on its own and this test would pass with the
  // backend's own guard deleted. Asserted against WGS84's published latitude domain, not against
  // what this code currently emits.
  const noRings: RenderPolicy = { ...POLICY, uncertainty: "hidden" };
  const bare = feature("broken", { uncertaintyM: undefined });
  const bad = request([{ ...bare, geometry: { kind: "point", at: { lat: 91, lon: 0 } } }], noRings);
  assert.throws(() => renderSvgFrame(input(), bad, planRender(bad)), GeoRangeError);

  // And a geometry kind this backend cannot DRAW is still validated before it is dropped: a dropped
  // feature is a reported fact about the data, and reporting a fact about coordinates nobody checked
  // is the same lie one level up.
  const badRing = request(
    [
      {
        ...bare,
        geometry: { kind: "region", ring: [{ lat: 0, lon: 0 }, { lat: 5, lon: 5 }, { lat: 200, lon: 5 }] },
      },
    ],
    noRings,
  );
  assert.throws(() => renderSvgFrame(input(), badRing, planRender(badRing)), GeoRangeError);

  // The control: the same feature one degree inside the datum's range renders, ring or no ring.
  const ok = request([feature("broken", { geometry: at(89, 0) })], noRings);
  assert.equal(renderSvgFrame(input(), ok, planRender(ok)).report.drawn, 1);
});

test("control: a pass with features and no layerId THROWS — an anonymous layer cannot be filtered", () => {
  const req = request([feature("a")]);
  assert.throws(
    () => renderSvgFrame(input({ layerId: undefined }), req, planRender(req)),
    /declared no layerId/,
  );
  // The control: a basemap-only pass needs no layerId and is fine without one.
  const empty = request([]);
  assert.equal(renderSvgFrame(input({ layerId: undefined }), empty, planRender(empty)).report.drawn, 0);
});

test("control: a feature on the far side of the globe is REPORTED off-projection, not clamped", () => {
  const req = request([feature("far", { geometry: at(-20, 180) })]);
  const { report } = renderSvgFrame(input({ projection: "orthographic" }), req, planRender(req));
  assert.equal(report.drawn, 0);
  assert.ok(report.degradations.some((d) => d.code === "feature-off-projection"));
  // The drop names the PROJECTION, not the zoom. It used to report `kind: "zoom"`, which sends a
  // reader to `LodPolicy` for a fact that is not there: the policy's zoom band is satisfied.
  assert.ok(report.dropped.some((d) => d.kind === "projection" && d.featureId === "far"));
  assert.ok(!report.dropped.some((d) => d.kind === "zoom"));
  // Equirectangular has no far side, so the same feature draws there — the degradation is a property
  // of the projection and not of the feature.
  const flat = renderSvgFrame(input(), req, planRender(req));
  assert.equal(flat.report.drawn, 1);
});

test("control: a policy the backend cannot honour is reported BEFORE the frame", () => {
  const hatch: RenderPolicy = { ...POLICY, grade: "hatch" };
  assert.ok(!SVG_BACKEND_CAPABILITIES.grade.includes("hatch"));
  const req = request([feature("a")], hatch);
  const { report } = renderSvgFrame(input(), req, planRender(req));
  assert.ok(report.degradations.some((d) => d.code === "grade-treatment-unsupported"));
  // The control: the supported treatment produces no such degradation.
  const ok = request([feature("a")], { ...POLICY, grade: "badge" });
  const okReport = renderSvgFrame(input(), ok, planRender(ok)).report;
  assert.ok(!okReport.degradations.some((d) => d.code === "grade-treatment-unsupported"));
});

test("control: no basemap means the frame SAYS it is a graticule and not a map", () => {
  const req = request([]);
  const { report } = renderSvgFrame(input({ land: [] }), req, planRender(req));
  assert.ok(report.degradations.some((d) => d.code === "no-basemap-supplied"));
  const withLand = renderSvgFrame(input(), req, planRender(req)).report;
  assert.ok(!withLand.degradations.some((d) => d.code === "no-basemap-supplied"));
});

test("control: the policy budget drops the surplus and every drop names its limit", () => {
  const tight: RenderPolicy = { ...POLICY, lod: { ...POLICY.lod, maxFeatures: 2 } };
  const features = ["a", "b", "c", "d"].map((id, i) => feature(id, { geometry: at(20 + i, 0) }));
  const req = request(features, tight);
  const { report } = renderSvgFrame(input(), req, planRender(req));
  assert.equal(report.drawn, 2);
  assert.equal(report.dropped.filter((d) => d.kind === "budget").length, 2);
  for (const d of report.dropped) if (d.kind === "budget") assert.equal(d.limit, 2);
});

test("control: staleness `hidden` DELETES a stale feature from the picture, and the report says so", () => {
  const hide: RenderPolicy = { ...POLICY, staleness: "hidden" };
  const pair = (): RenderFeature[] => [
    feature("fresh", { geometry: at(20, 0) }),
    feature("old", { geometry: at(21, 1), freshness: "stale" }),
  ];
  const req = request(pair(), hide);
  const { svg, report } = renderSvgFrame(input(), req, planRender(req));
  assert.equal(report.drawn, 1);
  assert.ok(report.dropped.some((d) => d.kind === "staleness" && d.featureId === "old"));
  assert.ok(!svg.includes('data-feature="old"'));
  // The control, and the reason the worldview policies use `badge`/`dim` instead: with `badge` the
  // stale feature is DRAWN and carries a marker, so the viewer learns it is stale rather than
  // learning nothing.
  const badge = request(pair(), { ...POLICY, staleness: "badge" });
  const shown = renderSvgFrame(input(), badge, planRender(badge));
  assert.equal(shown.report.drawn, 2);
  assert.match(shown.svg, /data-feature="old" data-entity="old" data-freshness="stale"/);
  assert.match(shown.svg, /wv-badge-stale/);
});

test("attribution is carried into the report UNCHANGED", () => {
  const credits = ["© OpenStreetMap contributors", "Weather observations: NOAA National Weather Service, Aviation Weather Center (public domain)"];
  const req = request([feature("a")], POLICY, credits);
  const { report } = renderSvgFrame(input(), req, planRender(req));
  assert.deepEqual(report.attribution, credits);
});

test("control: the backend emits NO colour — the surface owns the palette", () => {
  const req = request([feature("a")]);
  const { svg } = renderSvgFrame(input(), req, planRender(req));
  assert.ok(!/fill="/.test(svg), "a fill attribute would be a second design system");
  assert.ok(!/stroke="/.test(svg));
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(svg));
});

test("a multi-pass frame draws the basemap once, and each pass is its own layer", () => {
  const reqA = request([feature("a", { geometry: at(20, 0) })]);
  const first = new SvgGeoRenderBackend(input({ layerId: "quakes" }));
  first.render(reqA, planRender(reqA));
  const reqB = request([feature("b", { geometry: at(21, 1) })]);
  const second = new SvgGeoRenderBackend(input({ layerId: "fires", drawBasemap: false }));
  const secondReport = second.render(reqB, planRender(reqB));
  const svg = composeSvg(VIEWPORT, "equirectangular", [first.innerMarkup(), second.innerMarkup()]);
  assert.equal(svg.split('class="wv-basemap"').length, 2);
  assert.equal(svg.split('class="wv-layer"').length, 3);
  // The layer id is the PASS's, so it cannot disagree with the policy the features were planned
  // under — which a per-feature layerId could, with nothing to notice.
  assert.ok(svg.includes('data-layer="quakes"'));
  assert.ok(svg.includes('data-layer="fires"'));
  // A pass that draws no basemap must not claim a missing one either.
  assert.ok(!secondReport.degradations.some((d) => d.code === "no-basemap-supplied"));
});

test("labels are escaped, so a callsign cannot inject markup", () => {
  const req = request([feature("a", { label: "</title><script>x</script>" })]);
  const { svg } = renderSvgFrame(input(), req, planRender(req));
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;script&gt;"));
});

test("a feature with no label gets no <title> — a backend does not invent one", () => {
  const req = request([feature("a", { label: undefined })]);
  const { svg } = renderSvgFrame(input(), req, planRender(req));
  assert.ok(!svg.includes("<title>"));
  const withLabel = request([feature("a", { label: "SPEEDBIRD 1" })]);
  assert.match(renderSvgFrame(input(), withLabel, planRender(withLabel)).svg, /<title>SPEEDBIRD 1<\/title>/);
});
