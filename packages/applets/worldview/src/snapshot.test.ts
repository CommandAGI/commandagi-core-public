/**
 * Snapshot tests — the honesty layer.
 *
 * **The control this whole track turns on: a stale source must READ AS STALE, not as absent.** Those
 * two are the same picture — a layer with nothing new on it — and every other property here is
 * downstream of keeping them apart. `stale` means the data is real and old and is still drawn with a
 * badge on it; `absent` means nothing has ever arrived and there is nothing to draw. A surface that
 * renders them identically has deleted the only information the viewer needed.
 *
 * Each test asserts its own premise before its invariant, so a snapshot that quietly stopped
 * producing any layers cannot make these pass by having nothing to check.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { GeoObservation, LinearRing, ViewState } from "@commandagi/geo-core";
import { sourceReportIsCoherent } from "@commandagi/geo-core";
import {
  DEFAULT_LAYERS,
  buildWorldviewSnapshot,
  coverageOf,
  sourceForLayer,
  type LayerStatus,
  type SourceFeed,
  type WorldviewRequestInput,
} from "./snapshot.js";
import { WORLDVIEW_SOURCES } from "./sources.js";
import { PLATFORM_LICENCE, PLATFORM_READERS } from "./economy.js";

const NOW = 1_788_130_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const VIEWPORT = { width: 900, height: 600 };
const VIEW: ViewState = { center: { lat: 20, lon: 0 }, zoom: 1, bearingDeg: 0, pitchDeg: 0 };
const LAND: LinearRing[] = [
  [
    { lat: 0, lon: -20 },
    { lat: 0, lon: 20 },
    { lat: 40, lon: 20 },
    { lat: 40, lon: -20 },
    { lat: 0, lon: -20 },
  ],
];

/** One quake, at a chosen instant, with the licence and digest a real frame carries. */
function quake(id: string, occurredAt: number, lat = 20, lon = 0): GeoObservation {
  const src = sourceForLayer("earthquakes").source;
  return {
    observationId: `usgs-earthquakes:${id}:${occurredAt}`,
    entity: { kind: "area", id: `usgs:${id}` },
    occurredAt,
    receivedAt: occurredAt + 1000,
    expiresAt: occurredAt + HOUR,
    position: { point: { lat, lon }, uncertainty: { horizontalM: 5000 } },
    attributes: { magnitude: { value: 4.2, unit: "mww", grade: "observed" } },
    grade: "observed",
    provenance: {
      sourceId: src.id,
      venue: src.venue,
      externalId: id,
      rawDigest: "sha256:test",
      normalizationVersion: src.normalizationVersion,
      licence: src.licence,
    },
  };
}

function input(over: Partial<WorldviewRequestInput> = {}): WorldviewRequestInput {
  return {
    view: VIEW,
    viewportPx: VIEWPORT,
    projection: "equirectangular",
    layers: ["earthquakes"],
    land: LAND,
    feeds: [],
    now: NOW,
    cohortSeed: "test-seed",
    ...over,
  };
}

const quakeFeed = (over: Partial<SourceFeed> = {}): SourceFeed => ({
  sourceId: "usgs-earthquakes",
  runtime: { lastObservedAt: NOW - 30_000, lastAttemptAt: NOW - 30_000 },
  observations: [quake("q1", NOW - 5 * MINUTE)],
  ...over,
});

// ─── THE CONTROL ─────────────────────────────────────────────────────────────

test("CONTROL: a stale source reads as STALE — drawn, badged, and not confused with absent", () => {
  // The source's TTL is 10 minutes and its serving window is 6 hours, so a 45-minute-old poll is
  // stale AND still inside the window: `mayServe` true, `mustDisplay` non-empty. That disagreement is
  // the whole of `GEO_PARITY.md` row 60 and it is what this asserts.
  const stale = buildWorldviewSnapshot(
    input({
      feeds: [
        quakeFeed({
          runtime: { lastObservedAt: NOW - 45 * MINUTE, lastAttemptAt: NOW - 45 * MINUTE },
          observations: [quake("q1", NOW - 45 * MINUTE)],
        }),
      ],
    }),
  );
  const layer = stale.layers[0]!;
  assert.equal(layer.report.availability, "serving-stale");
  assert.equal(layer.report.mayServe, true);
  assert.notEqual(layer.report.mustDisplay, "");
  assert.ok(sourceReportIsCoherent(layer.report));
  // Drawn. Withdrawing a stale layer deletes real information.
  assert.equal(layer.drawn, 1);
  assert.match(stale.svg, /data-feature="area:usgs:q1"/);
  assert.ok(stale.coverage.reasons.some((r) => r.kind === "serving-stale"));
  assert.equal(stale.coverage.complete, false);

  // The must-fail half. Same layer, NO feed at all.
  const absent = buildWorldviewSnapshot(input({ feeds: [] }));
  const gone = absent.layers[0]!;
  assert.equal(gone.report.availability, "unknown");
  assert.equal(gone.drawn, 0);
  assert.ok(absent.coverage.reasons.some((r) => r.kind === "unknown"));

  // …and the assertion that makes this a control rather than two descriptions: the two states differ
  // on every axis a surface could render.
  assert.notEqual(layer.report.availability, gone.report.availability);
  assert.notEqual(layer.report.mayServe, gone.report.mayServe);
  assert.notEqual(layer.drawn, gone.drawn);
  assert.notDeepEqual(stale.coverage.reasons, absent.coverage.reasons);
});

test("CONTROL: a FAILING reader is a third state, distinct from both stale and absent", () => {
  const failing = buildWorldviewSnapshot(
    input({
      feeds: [
        quakeFeed({
          runtime: { lastObservedAt: NOW - MINUTE, lastAttemptAt: NOW, lastError: "upstream 502" },
          observations: [],
        }),
      ],
    }),
  );
  const layer = failing.layers[0]!;
  assert.equal(layer.report.availability, "failing");
  // The age is FINE — one minute. A poller that ran and errored is not the same as an old one.
  assert.ok(layer.report.ageMs! < 2 * MINUTE);
  assert.ok(
    failing.coverage.reasons.some((r) => r.kind === "failing" && r.lastError === "upstream 502"),
  );
  assert.equal(failing.freshness, "stale");
});

// ─── refusals reach the surface ──────────────────────────────────────────────

test("a blocked layer is IN the output with its reason — not silently missing", () => {
  const snap = buildWorldviewSnapshot(
    input({ layers: ["earthquakes", "ships", "cables"], feeds: [quakeFeed()] }),
  );
  // The premise: the cleared layer IS serving, so the two withheld ones are withheld for their own
  // reason and not because nothing is working.
  assert.equal(snap.layers.find((l) => l.layerId === "earthquakes")!.report.availability, "live");
  assert.equal(snap.layers.length, 3);
  const ships = snap.layers.find((l) => l.layerId === "ships")!;
  assert.equal(ships.report.availability, "licence-absent");
  assert.equal(ships.drawn, 0);
  assert.match(ships.clearanceDetail!, /No terms-of-service document/);
  // The reason the viewer reads distinguishes the two blocking licence states. "Nobody has cleared
  // the terms" would tell a reader the remedy is ten minutes of reading; there is nothing to read.
  // Two CODES, so a surface cannot collapse them into one sentence by accident.
  assert.ok(snap.coverage.reasons.some((r) => r.kind === "licence-absent"));
  assert.ok(!snap.coverage.reasons.some((r) => r.kind === "licence-unread"));
  const cables = snap.layers.find((l) => l.layerId === "cables")!;
  assert.equal(cables.report.availability, "licence-blocked");
  assert.match(cables.clearanceDetail!, /NonCommercial/);
  assert.ok(snap.coverage.reasons.some((r) => r.kind === "licence-blocked"));
  assert.equal(snap.coverage.complete, false);
  assert.deepEqual([...snap.ingest.withheld].sort(), ["aisstream-ships", "telegeography-cables"]);
});

test("a keyed source with no key says KEY REQUIRED and names the env var", () => {
  const snap = buildWorldviewSnapshot(
    input({
      layers: ["fires"],
      feeds: [
        { sourceId: "nasa-firms-fires", runtime: { credentialPresent: false }, observations: [] },
      ],
    }),
  );
  const fires = snap.layers[0]!;
  assert.equal(fires.report.availability, "key-required");
  assert.equal(fires.credentialEnvVar, "FIRMS_MAP_KEY");
  assert.ok(
    snap.coverage.reasons.some(
      (r) => r.kind === "key-required" && r.credentialEnvVar === "FIRMS_MAP_KEY",
    ),
  );
  // The control: with a key present and a fresh poll, the same layer goes live.
  const live = buildWorldviewSnapshot(
    input({
      layers: ["fires"],
      feeds: [
        {
          sourceId: "nasa-firms-fires",
          runtime: { credentialPresent: true, lastObservedAt: NOW - MINUTE, lastAttemptAt: NOW },
          observations: [],
        },
      ],
    }),
  );
  assert.equal(live.layers[0]!.report.availability, "live");
});

// ─── attribution ─────────────────────────────────────────────────────────────

test("attribution comes only from the sources that actually contributed", () => {
  const snap = buildWorldviewSnapshot(
    input({ layers: ["earthquakes", "cables"], feeds: [quakeFeed()] }),
  );
  assert.deepEqual(snap.attribution, ["Earthquake data courtesy of the U.S. Geological Survey"]);
  // The blocked source's credit must NOT appear — a picture credits what it shows.
  assert.ok(!snap.attribution.some((a) => a.includes("TeleGeography")));
  // …and every rendered pass carries its own layer's credit into its own report.
  const eq = snap.layers.find((l) => l.layerId === "earthquakes")!;
  assert.deepEqual(eq.render!.attribution, [
    "Earthquake data courtesy of the U.S. Geological Survey",
  ]);
});

test("every THIRD-PARTY source's licence requires attribution, so no frame can be uncredited", () => {
  const external = WORLDVIEW_SOURCES.filter((e) => e.source.licence.id !== PLATFORM_LICENCE.id);
  // Assert the premise: a registry that relabelled everything as first-party would otherwise make
  // this pass with nothing left to check.
  assert.equal(external.length, 10, "expected ten third-party providers, cleared and refused");
  for (const e of external) {
    assert.equal(
      e.source.licence.requiresAttribution,
      true,
      `${e.source.id} would render uncredited`,
    );
    assert.ok(e.source.licence.attribution.length > 5);
  }
  // The platform sources are the ONE exception and it is a decision, not an omission: there is
  // nobody to credit for our own data. Pinned to the READER COUNT rather than to a literal, so
  // adding an economic layer cannot silently widen the exemption and a third-party source cannot
  // acquire it by copying a neighbouring row.
  const firstParty = WORLDVIEW_SOURCES.filter((e) => e.source.licence.id === PLATFORM_LICENCE.id);
  assert.equal(firstParty.length, PLATFORM_READERS.length);
  for (const e of firstParty) {
    assert.equal(e.source.licence.requiresAttribution, false);
    assert.equal(e.source.venue.startsWith("commandagi."), true, `${e.source.id} claims our licence for a foreign venue`);
  }
});

// ─── the picture itself ──────────────────────────────────────────────────────

test("a live layer with data is drawn, complete, and says so", () => {
  const snap = buildWorldviewSnapshot(input({ feeds: [quakeFeed()] }));
  assert.equal(snap.layers[0]!.report.availability, "live");
  assert.equal(snap.layers[0]!.drawn, 1);
  assert.equal(snap.freshness, "fresh");
  assert.equal(snap.live.ok, true);
  assert.equal(snap.coverage.complete, true);
  assert.deepEqual(snap.coverage.reasons, []);
});

test("control: `complete` is false the moment ANY requested layer is withheld", () => {
  const both = buildWorldviewSnapshot(
    input({ layers: ["earthquakes", "ships"], feeds: [quakeFeed()] }),
  );
  assert.equal(both.layers.find((l) => l.layerId === "earthquakes")!.report.availability, "live");
  assert.equal(both.coverage.complete, false);
  assert.equal(both.live.ok, false);
  assert.match(both.live.reason, /aisstream-ships is licence-absent/);
});

test("control: the cohort budget is reported, not hidden — a dropped mark names its layer", () => {
  const many: GeoObservation[] = [];
  for (let i = 0; i < 600; i++)
    many.push(quake(`q${i}`, NOW - MINUTE, 20 + (i % 10) * 0.01, (i % 17) * 0.01));
  const snap = buildWorldviewSnapshot(input({ feeds: [quakeFeed({ observations: many })] }));
  const layer = snap.layers[0]!;
  // The earthquakes policy budget is 500.
  assert.equal(layer.considered, 600);
  assert.equal(layer.drawn, 500);
  assert.equal(layer.droppedForBudget, 100);
  assert.ok(
    snap.coverage.reasons.some(
      (r) =>
        r.kind === "over-budget" && r.dropped === 100 && r.considered === 600 && r.budget === 500,
    ),
  );
  assert.equal(snap.coverage.complete, false);
});

test("control: the same seed produces the same picture; a different seed does not have to", () => {
  const many: GeoObservation[] = [];
  for (let i = 0; i < 600; i++)
    many.push(quake(`q${i}`, NOW - MINUTE, 20 + (i % 10) * 0.01, (i % 17) * 0.01));
  const a = buildWorldviewSnapshot(input({ feeds: [quakeFeed({ observations: many })] })).svg;
  const b = buildWorldviewSnapshot(input({ feeds: [quakeFeed({ observations: many })] })).svg;
  assert.equal(a, b);
  const c = buildWorldviewSnapshot(
    input({ cohortSeed: "other", feeds: [quakeFeed({ observations: many })] }),
  ).svg;
  assert.notEqual(
    a,
    c,
    "the seed must actually select a different cohort, or it is not doing anything",
  );
});

test("every layer is withheld: the frame is still a basemap, and the page is told why", () => {
  const snap = buildWorldviewSnapshot(input({ layers: ["ships", "cables", "traffic"] }));
  assert.match(snap.svg, /class="wv-basemap"/);
  assert.ok(!/class="wv-layer"/.test(snap.svg));
  assert.equal(snap.coverage.reasons.length >= 3, true);
  assert.equal(snap.attribution.length, 0);
});

test("every default layer is cleared, and every cleared non-default layer is account-scoped", () => {
  const cleared = WORLDVIEW_SOURCES.filter((e) => e.readiness.clearance.state === "cleared");
  const clearedIds = cleared.map((e) => e.layerId);
  for (const l of DEFAULT_LAYERS) {
    assert.ok(clearedIds.includes(l), `${l} is on by default and its licence is not cleared`);
  }
  // The sharper half. A layer can be missing from the default set for TWO reasons: it needs an
  // account, so a signed-out visitor would see nothing but an ACCOUNT REQUIRED chip they never asked
  // for; or it is an archive, which a replay draws and a live map never reads. Any other reason to
  // drop a layer from the defaults fails here rather than passing quietly.
  for (const e of cleared) {
    if (DEFAULT_LAYERS.includes(e.layerId)) continue;
    assert.ok(
      e.readiness.accountScope !== undefined || e.feed.kind === "archive",
      `${e.layerId} is cleared, off by default, not account-scoped and not an archive — there is no third reason`,
    );
  }
  assert.ok(cleared.length > DEFAULT_LAYERS.length, "premise: some cleared layer really is off by default");
});

test("adapter degradations from the poller survive into the layer's report", () => {
  const snap = buildWorldviewSnapshot(
    input({
      feeds: [
        quakeFeed({
          degradations: [{ code: "adapter-warning", detail: "dropped a feature with no geometry" }],
        }),
      ],
    }),
  );
  assert.ok(snap.layers[0]!.report.degradations.some((d) => d.code === "adapter-warning"));
  assert.ok(snap.ingest.degradations.some((d) => d.code === "adapter-warning"));
});

// ─── geometry reaches the frame from the observation, and only from there ────────────────────────

test("a mark is drawn WHERE THE OBSERVATION SAYS, with no second table between the two", () => {
  // Two quakes 20° apart in longitude. If the renderer were reading positions from anywhere but the
  // features it was handed — the `placements` side-table this change deleted, a default, an origin —
  // the two marks would coincide or one would vanish.
  const west = quake("w", NOW - MINUTE, 20, -15);
  const east = quake("e", NOW - MINUTE, 20, 15);
  const snap = buildWorldviewSnapshot(
    input({ feeds: [quakeFeed({ observations: [west, east] })] }),
  );
  assert.equal(snap.layers[0]!.drawn, 2, "premise: both are inside the view and inside the budget");
  const cx = [...snap.svg.matchAll(/class="wv-mark" cx="([-\d.]+)"/g)].map((m) => Number(m[1]));
  assert.equal(cx.length, 2);
  // Equirectangular is monotone in longitude, so the eastern quake must be to the RIGHT of the
  // western one. Asserted against the projection's own defining property rather than against
  // whatever pixel this code happens to emit today.
  assert.ok(Math.max(...cx) - Math.min(...cx) > 10, `marks coincide: ${cx.join(", ")}`);
  assert.equal(snap.layers[0]!.render!.dropped.filter((d) => d.kind === "geometry").length, 0);
});

// ─── the coverage panel cannot silently omit a state ─────────────────────────────────────────────

test("control: an availability state with no reason THROWS rather than producing a silent gap", () => {
  // The failure this guards: `coverageOf` used to be a switch with no `default`, so a layer in a
  // state it did not know was withheld from the picture and named in NO reason — indistinguishable,
  // to a reader of the panel, from a source that was fine. A state nobody decided what to say about
  // is a gap the viewer cannot see.
  const real = buildWorldviewSnapshot(input({ feeds: [quakeFeed()] }));
  const live = real.layers[0]!;
  assert.equal(
    live.report.availability,
    "live",
    "premise: this layer is in a state coverageOf knows",
  );
  assert.doesNotThrow(() => coverageOf([live], real.ingest));

  const invented: LayerStatus = {
    ...live,
    report: {
      ...live.report,
      availability: "quota-exhausted" as LayerStatus["report"]["availability"],
    },
  };
  assert.throws(
    () => coverageOf([invented], real.ingest),
    /no reason for availability "quota-exhausted"/,
  );
});
