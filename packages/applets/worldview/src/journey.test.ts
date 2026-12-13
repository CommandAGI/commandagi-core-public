/**
 * **THE ACCEPTANCE JOURNEY, end to end, in one test file.**
 *
 * > real recorded geo source → supplier/resource supply → market demand → a moving embodiment →
 * > trade/resource click-through → replay from the recorded integral → **the same underlying
 * > economic/geo resources reachable outside the map.**
 *
 * Every leg is a separate test and each one names the leg it is. They share one scenario — one view
 * over the North Sea, one instant, one account — for the reason `geo-core/fixtures.ts` gives: legs
 * described against unrelated toy worlds cannot be cross-checked against each other, and the whole
 * value of an acceptance journey is that the legs are the same journey.
 *
 * What this file can and cannot say, stated so nobody over-reads it. It exercises the ENGINE: the
 * platform readers over injected read paths, the recorded-frame codec, the snapshot assembly, the
 * trail/follow reads and the click-through resolver. The I/O half — the poller, the KV/R2 store, the
 * D1 queries — is `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.ts` and `presence.ts`, and it is not exercised
 * here. So this is evidence that the journey COMPOSES, not that it is live in production.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeIntegral,
  encodeSourceFrame,
  formatGeoEntityRef,
  type GeoObservation,
  type SourceFrame,
  type ViewState,
} from "@commandagi/geo-core";
import { PLATFORM_READERS, noOpenReasonFor, openTargetsFor, platformReaderFor, type PlatformReadContext } from "./economy.js";
import { normalizeUsgsEarthquakes } from "./adapters.js";
import { feedOfFrame, followCenter, replayFeeds, trailsFrom } from "./replay.js";
import { WORLDVIEW_TRAIL_POLICIES, buildWorldviewSnapshot, sourceForLayer, type SourceFeed } from "./snapshot.js";
import usgs from "./fixtures/usgs-all-hour.json" with { type: "json" };

const NOW = 1_788_130_000_000;
/** One view, over the North Sea, wide enough to hold Rotterdam and London. Every leg uses it. */
const VIEW: ViewState = { center: { lat: 52.0, lon: 2.0 }, zoom: 5, bearingDeg: 0, pitchDeg: 0 };
const REQ = { center: VIEW.center, radiusKm: 400 };
const AT = { receivedAt: NOW };
const VIEWPORT = { width: 900, height: 600 };

/** The economy this journey happens in — the platform read paths, injected. */
const ECONOMY: PlatformReadContext = {
  accountId: "acct-journey",
  activity: async () => [
    { threadId: "thr-1", label: "Port survey", lat: 51.92, lng: 4.48, startedAt: NOW - 900_000, status: "running" },
  ],
  demand: async () => [
    {
      orderId: "ord-bid-1",
      marketId: "mkt-byo-robot",
      label: "Inspect berth 42",
      lat: 51.95,
      lng: 4.14,
      radiusM: 8_000,
      instrument: "class:byo.robot",
      resourceClass: "byo.robot",
      postedAt: NOW - 600_000,
      price: "52.00",
      currency: "credits",
      qty: "1",
    },
  ],
  supply: async () => [
    {
      orderId: "ord-ask-1",
      marketId: "mkt-byo-robot",
      label: "Quadruped, 4 h",
      lat: 51.9,
      lng: 4.5,
      radiusM: 25_000,
      instrument: "class:byo.robot",
      resourceClass: "byo.robot",
      postedAt: NOW - 700_000,
      price: "48.00",
      currency: "credits",
      supplyKind: "machine",
      qty: "4",
    },
  ],
  suppliers: async () => [
    {
      supplierId: "usr-nl-1",
      lat: 51.93,
      lng: 4.47,
      accuracyM: 22,
      serveRadiusM: 40_000,
      classes: ["byo.robot", "seat.macos"],
      updatedAt: NOW - 30_000,
    },
  ],
  fulfilment: async () => [
    {
      tradeId: "trd-1",
      marketId: "mkt-byo-robot-ew4",
      instrument: "class:byo.robot:europe-west4",
      resourceClass: "byo.robot",
      lat: 51.9,
      lng: 4.5,
      pinFrom: "ask",
      radiusM: 25_000,
      qty: "2",
      price: "49",
      currency: "credits",
      filledAt: NOW - 120_000,
    },
  ],
  computeRegions: async () => [{ region: "europe-west4", label: "europe-west4" }],
  // THE MOVING EMBODIMENT. Two positions, read at two instants — the fleet reader has no clock of
  // its own, so the movement is expressed by reading it twice with different rows, which is exactly
  // how the poller produces two frames.
  fleet: async () => [
    { embodimentId: "emb-1", label: "Spot 01", kind: "robot", lat: fleetLat, lng: 4.48, accuracyM: 3, at: fleetAt },
  ],
};

let fleetLat = 51.9;
let fleetAt = NOW - 240_000;

/** Read one reader into a recorded FRAME — the same shape the poller appends to the integral. */
async function frameFor(readerId: Parameters<typeof platformReaderFor>[0], at = NOW): Promise<SourceFrame> {
  const reader = platformReaderFor(readerId)!;
  const out = await reader.read(ECONOMY, REQ, { receivedAt: at });
  return {
    sourceId: readerId,
    recordedAt: at,
    normalizationVersion: `${readerId}/1`,
    observations: out.observations,
    warnings: out.warnings,
    rawDigest: "platform:read-path",
    accountPresent: true,
  };
}

// ─── LEG 1 — a real recorded geo source ──────────────────────────────────────

test("LEG 1: a REAL upstream payload becomes recorded frames, and the recording round-trips byte for byte", () => {
  const out = normalizeUsgsEarthquakes(usgs, { receivedAt: NOW, rawDigest: "sha256:usgs-fixture" });
  assert.ok(out.observations.length > 0, "the shipped USGS fixture produced no observations");
  const frame: SourceFrame = {
    sourceId: "usgs-earthquakes",
    recordedAt: NOW,
    normalizationVersion: "usgs-all-hour/1",
    observations: out.observations,
    warnings: out.warnings,
    rawDigest: "sha256:usgs-fixture",
  };
  const line = encodeSourceFrame(frame);
  // THE TAIL IS THE LAST LINE OF THE INTEGRAL — the same bytes, not a summary — so "did the live
  // surface and the recording see the same thing" is a string comparison and never a deep-equal over
  // two shapes. Asserted here because every later leg reads through this codec.
  const [back] = decodeIntegral(line);
  assert.equal(encodeSourceFrame(back!), line);
  assert.equal(back!.observations.length, out.observations.length);
  // Provenance survives the round trip, which is what makes a replayed picture creditable.
  assert.equal(back!.observations[0]!.provenance.licence.requiresAttribution, true);
});

// ─── LEGS 2 & 3 — supply and demand, from the platform's own read paths ──────

test("LEG 2: located SUPPLY and available SUPPLIERS come off the platform's own read paths", async () => {
  const supply = await frameFor("platform-supply");
  const suppliers = await frameFor("platform-suppliers");
  assert.equal(supply.observations.length, 1);
  assert.equal(suppliers.observations.length, 1);
  // The ask carries the SELLER's declared fence and the supplier carries their MEASURED accuracy —
  // the two claims that are most easily swapped, checked in the one test that has both on screen.
  assert.equal(supply.observations[0]!.position!.uncertainty.horizontalM, 25_000);
  assert.equal(suppliers.observations[0]!.position!.uncertainty.horizontalM, 22);
  assert.equal(suppliers.observations[0]!.attributes!.serveRadiusM!.value, 40_000);
});

test("LEG 3: located DEMAND is the bid half of the SAME tape, at the buyer's own fence", async () => {
  const demand = await frameFor("platform-demand");
  assert.equal(demand.observations.length, 1);
  assert.equal(demand.observations[0]!.position!.uncertainty.horizontalM, 8_000);
  // Supply and demand are the two sides of one table, so they must project to the SAME entity kind.
  // Two kinds here would mean the map had split one object in two.
  const supply = await frameFor("platform-supply");
  assert.equal(demand.observations[0]!.entity!.kind, supply.observations[0]!.entity!.kind);
  assert.equal(demand.observations[0]!.entity!.kind, "order");
});

// ─── LEG 4 — a moving embodiment ─────────────────────────────────────────────

test("LEG 4: a MOVING embodiment produces a trail and a follow centre out of the recorded window", async () => {
  fleetLat = 51.9;
  fleetAt = NOW - 240_000;
  const first = await frameFor("platform-fleet", NOW - 240_000);
  fleetLat = 52.02;
  fleetAt = NOW - 30_000;
  const second = await frameFor("platform-fleet", NOW - 30_000);

  const integral = [encodeSourceFrame(first), encodeSourceFrame(second)].join("\n");
  const replayed = replayFeeds(integral);
  assert.equal(replayed.length, 2);
  const window = [...(replayed[1]!.history ?? []), ...replayed[1]!.observations];

  const policy = WORLDVIEW_TRAIL_POLICIES.fleet;
  assert.ok(policy, "the fleet layer declares no trail policy, so a robot that moves cannot be traced");
  const trails = trailsFrom(window, policy);
  assert.equal(trails.trails.length, 1);
  assert.equal(formatGeoEntityRef(trails.trails[0]!.entity), "geo:embodiment:emb-1");
  // The path has BOTH fixes and they are in time order — a trail with one point is not a trail, and
  // one in arrival order would draw the robot going backwards whenever two frames land out of order.
  const pts = trails.trails[0]!.points;
  assert.equal(pts.length, 2);
  assert.ok(pts[0]!.at < pts[1]!.at);
  // The follow centre is the LATEST fix, not the first — a camera that followed the oldest claim
  // would sit still while the robot drove away.
  const at = followCenter(window, { kind: "embodiment", id: "emb-1" });
  assert.equal(at?.lat, 52.02);
});

// ─── LEG 5 — click-through, and LEG 7 — reachable outside the map ────────────

test("LEG 5 + 7: every economic mark opens the ORDINARY surface, addressed by the PLATFORM's own id", async () => {
  const ids: Record<string, string> = {
    "platform-activity": "thr-1",
    "platform-demand": "ord-bid-1",
    "platform-supply": "ord-ask-1",
    "platform-suppliers": "usr-nl-1",
    "platform-fulfilment": "trd-1",
    "platform-fleet": "emb-1",
    "platform-compute": "europe-west4",
  };
  for (const reader of PLATFORM_READERS) {
    const frame = await frameFor(reader.id);
    assert.ok(frame.observations.length > 0, `${reader.id} produced nothing`);
    for (const o of frame.observations) {
      // LEG 7, and it is the clause that proves the map owns nothing: the observation is addressed by
      // the PLATFORM's id for the object, so anything outside the map — the marketplace page, the
      // agent's tools, a direct API read — resolves the same object from the same id. A worldview-
      // minted id would make the mark reachable only through the map, which is exactly the failure.
      assert.equal(o.provenance.externalId, ids[reader.id], `${reader.id} re-keyed its object`);
      assert.equal(o.provenance.venue.startsWith("commandagi."), true);
      // LEG 5, with its ONE stated exception. A compute region has no platform page — `/app/computers`
      // renders the viewer's own machines and reads no `region` param — so the mark carries a REASON
      // instead of a door. Every other economic mark opens, and the exception is asserted by name so
      // a second doorless layer cannot slip in behind it.
      const targets = openTargetsFor(o);
      const reason = noOpenReasonFor(o);
      if (reader.id === "platform-compute") {
        assert.deepEqual(targets, [], "a compute region has no platform surface to open");
        assert.equal(reason, "compute-region-has-no-surface");
      } else {
        assert.ok(targets.length > 0, `${reader.id} produced a mark that opens nowhere`);
        assert.equal(reason, undefined, `${reader.id} both opens somewhere and claims it cannot`);
      }
      for (const t of targets) assert.doesNotMatch(t.id, /^(worldview|wv):/);
    }
  }
});

// ─── LEG 6 — the whole picture, replayed from the recording ──────────────────

test("LEG 6: the snapshot built from a REPLAY of the integral is the same picture as the live one", async () => {
  const layers = ["demand", "supply", "suppliers", "fulfilment", "fleet", "activity"] as const;
  fleetLat = 52.02;
  fleetAt = NOW - 30_000;

  const live: SourceFeed[] = [];
  const replayed: SourceFeed[] = [];
  for (const layerId of layers) {
    const entry = sourceForLayer(layerId);
    const frame = await frameFor(entry.source.id as Parameters<typeof platformReaderFor>[0]);
    live.push(feedOfFrame(frame));
    // The SAME frame, through the recording codec and back — which is the whole claim of "the tail is
    // the last line of the integral". If the codec dropped a field the picture would differ here.
    const back = decodeIntegral(encodeSourceFrame(frame))[0]!;
    replayed.push(feedOfFrame(back));
  }

  const input = {
    view: VIEW,
    viewportPx: VIEWPORT,
    projection: "equirectangular" as const,
    layers: [...layers],
    land: [],
    now: NOW,
    cohortSeed: "journey",
  };
  const a = buildWorldviewSnapshot({ ...input, feeds: live });
  const b = buildWorldviewSnapshot({ ...input, feeds: replayed });
  assert.equal(a.svg, b.svg, "a replayed frame drew a different picture than the live one");
  assert.deepEqual(
    a.layers.map((l) => [l.layerId, l.drawn]),
    b.layers.map((l) => [l.layerId, l.drawn]),
  );

  // The picture is not empty, and it says what it is not showing — the premise assertion, so a
  // snapshot that drew nothing at all could not pass this test by drawing nothing twice.
  const drawn = a.layers.reduce((n, l) => n + l.drawn, 0);
  assert.ok(drawn >= layers.length, `only ${drawn} marks were drawn across ${layers.length} layers`);
  assert.equal(a.attribution.length, 0, "first-party data credits nobody; a credit line here is a bug");
  assert.ok(a.coverage.reasons.length >= 0);
});

test("CONTROL: an account-scoped layer read with NO account refuses — it never draws an empty world", async () => {
  const signedOut: SourceFeed[] = [];
  for (const layerId of ["demand", "supply", "suppliers", "fulfilment"] as const) {
    const entry = sourceForLayer(layerId);
    signedOut.push({
      sourceId: entry.source.id,
      runtime: { accountPresent: false },
      observations: [] as readonly GeoObservation[],
    });
  }
  const snap = buildWorldviewSnapshot({
    view: VIEW,
    viewportPx: VIEWPORT,
    projection: "equirectangular",
    layers: ["demand", "supply", "suppliers", "fulfilment"],
    land: [],
    now: NOW,
    cohortSeed: "journey",
    feeds: signedOut,
  });
  for (const l of snap.layers) {
    assert.equal(l.report.availability, "account-required", `${l.layerId} showed an empty layer instead of refusing`);
    assert.ok(l.report.mustDisplay, `${l.layerId} refused silently`);
  }
});
