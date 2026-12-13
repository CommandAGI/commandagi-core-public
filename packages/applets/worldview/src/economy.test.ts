/**
 * The economic layers, tested at the engine.
 *
 * The controls here are about the G2.2 rule — *these layers READ existing streams; there is no
 * worldview-specific market database* — and they assert the READ PATH rather than the absence of a
 * store, because an empty search is not evidence of absence.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { assessSource, parseGeoObservation, type GeoObservation } from "@commandagi/geo-core";
import {
  ACTIVITY_PIN_UNCERTAINTY_M,
  COMPUTE_REGION_GAZETTEER,
  ORDER_PIN_UNCERTAINTY_M,
  PLATFORM_LICENCE,
  PLATFORM_READ_PATHS,
  PLATFORM_READERS,
  geoPointOfLatLng,
  noOpenReasonFor,
  openTargetsFor,
  platformReaderFor,
  type PlatformReadContext,
} from "./economy.js";
import { WORLDVIEW_SOURCES, worldviewSource } from "./sources.js";

const NOW = 1_788_130_000_000;
const REQ = { center: { lat: 51.5, lon: -0.12 }, radiusKm: 100 };
const AT = { receivedAt: NOW };

// ─── the read path, asserted ────────────────────────────────────────────────

test("every reader declares WHICH context function it calls, and calls exactly that one", async () => {
  const called: string[] = [];
  const ctx: PlatformReadContext = {
    accountId: "acct-1",
    activity: async () => {
      called.push("activity");
      return [];
    },
    demand: async () => {
      called.push("demand");
      return [];
    },
    fleet: async () => {
      called.push("fleet");
      return [];
    },
    computeRegions: async () => {
      called.push("computeRegions");
      return [];
    },
    supply: async () => {
      called.push("supply");
      return [];
    },
    suppliers: async () => {
      called.push("suppliers");
      return [];
    },
    fulfilment: async () => {
      called.push("fulfilment");
      return [];
    },
  };
  for (const reader of PLATFORM_READERS) {
    called.length = 0;
    await reader.read(ctx, REQ, AT);
    // THE READ PATH, asserted positively. A worldview-owned store would show up here as a reader that
    // declares a path and calls none of them — which "assert there is no table" could never catch.
    assert.deepEqual(called, [reader.reads], `${reader.id} did not read the path it declares`);
  }
  assert.equal(PLATFORM_READERS.length, PLATFORM_READ_PATHS.length);
});

test("every platform SOURCE names a reader that resolves, and every reader is named by a source", () => {
  const named = WORLDVIEW_SOURCES.flatMap((e) => (e.feed.kind === "platform" ? [e.feed.readerId] : []));
  assert.equal(named.length, PLATFORM_READERS.length);
  for (const id of named) assert.ok(platformReaderFor(id), `${id} is named by a source and resolves to nothing`);
  for (const r of PLATFORM_READERS) {
    assert.ok(named.includes(r.id), `${r.id} exists and no source names it — an orphan reader`);
  }
});

test("CONTROL: a reader whose read path was not supplied THROWS, naming it — it never returns an empty layer", async () => {
  for (const reader of PLATFORM_READERS) {
    await assert.rejects(
      () => reader.read({ accountId: "acct-1" }, REQ, AT),
      new RegExp(`supplies no ${reader.reads}\\(\\)`),
      `${reader.id} produced a value with no read path`,
    );
  }
});

// ─── what the projections claim, and what they refuse to claim ──────────────

test("an activity observation points AT the thread and copies nothing into an id space of its own", async () => {
  const out = await platformReaderFor("platform-activity")!.read(
    {
      activity: async () => [
        { threadId: "thr-1", label: "Lisbon", lat: 38.72, lng: -9.14, startedAt: NOW - 60_000, status: "running" },
        { threadId: "thr-2", label: "nowhere", lat: Number.NaN, lng: 0, startedAt: NOW, status: "paused" },
      ],
    },
    REQ,
    AT,
  );
  assert.equal(out.observations.length, 1);
  const o = parseGeoObservation(out.observations[0]);
  assert.equal(o.provenance.externalId, "thr-1");
  assert.equal(o.entity!.id, "thr-1");
  assert.equal(o.entity!.kind, "thread");
  assert.equal(o.position!.uncertainty.horizontalM, ACTIVITY_PIN_UNCERTAINTY_M);
  assert.equal(o.attributes!.status!.value, "running", "the platform's own word, not a collapsed one");
  // A row with no usable pin is NAMED rather than dropped silently.
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0]!, /thr-2/);
});

test("a demand observation carries the BUYER's declared radius, and a declared floor when there is none", async () => {
  const out = await platformReaderFor("platform-demand")!.read(
    {
      accountId: "a",
      demand: async () => [
        { orderId: "o1", marketId: "mkt-ground", label: "survey", lat: 51.5, lng: -0.12, radiusM: 25_000, instrument: "class:robot.ground", resourceClass: "robot.ground", postedAt: NOW, qty: "1" },
        { orderId: "o2", marketId: "mkt-ground", label: "survey", lat: 51.6, lng: -0.13, instrument: "class:robot.ground", resourceClass: "robot.ground", postedAt: NOW, qty: "1" },
      ],
    },
    REQ,
    AT,
  );
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, 25_000);
  assert.equal(out.observations[1]!.position!.uncertainty.horizontalM, ORDER_PIN_UNCERTAINTY_M);
  // Inventing a radius for `o2` would draw a fence the order does not have — a market term the tape
  // never carried (`geo-core/market-geo.ts`).
  assert.notEqual(ORDER_PIN_UNCERTAINTY_M, 25_000);
});

test("CONTROL: a fleet fix with no accuracy is refused and NAMED — the layer never invents one", async () => {
  const out = await platformReaderFor("platform-fleet")!.read(
    {
      accountId: "a",
      fleet: async () => [
        { embodimentId: "e1", label: "Rover", kind: "robot", lat: 51.5, lng: -0.12, accuracyM: 2.5, at: NOW },
        { embodimentId: "e2", label: "Phone", kind: "phone", lat: 51.6, lng: -0.13, at: NOW },
      ],
    },
    REQ,
    AT,
  );
  assert.equal(out.observations.length, 1);
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, 2.5);
  assert.match(out.warnings.join(" "), /e2.*no accuracy/);
});

test("a compute region is graded ESTIMATED, because a region is a metro area and not a surveyed point", async () => {
  const out = await platformReaderFor("platform-compute")!.read(
    { computeRegions: async () => [{ region: "us-west-2", label: "Oregon", active: 3 }, { region: "mars-north1", label: "Mars" }] },
    REQ,
    AT,
  );
  assert.equal(out.observations.length, 1);
  assert.equal(out.observations[0]!.grade, "estimated");
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, COMPUTE_REGION_GAZETTEER["us-west-2"]!.radiusM);
  assert.equal(out.observations[0]!.attributes!.active!.value, 3);
  // A region the gazetteer does not know is a WARNING, never a datacentre placed at a guessed centroid.
  assert.match(out.warnings.join(" "), /mars-north1/);
});

test("the gazetteer's extent is the CLAIM, not an error bar — every entry states a metro-scale radius", () => {
  const entries = Object.entries(COMPUTE_REGION_GAZETTEER);
  assert.equal(entries.length, 5, "premise: the platform declares five regions");
  for (const [region, g] of entries) {
    assert.ok(g.radiusM >= 10_000, `${region} claims a radius too small to be a metropolitan area`);
    assert.ok(Math.abs(g.point.lat) <= 90 && Math.abs(g.point.lon) <= 180, `${region} is off the earth`);
  }
});

// ─── the conversion, and the licence ────────────────────────────────────────

test("the {lat,lng} → {lat,lon} conversion is TOTAL and refuses a coordinate nobody can trace", () => {
  assert.deepEqual(geoPointOfLatLng({ lat: 51.5, lng: -0.12 }, "x"), { lat: 51.5, lon: -0.12 });
  assert.throws(() => geoPointOfLatLng({ lat: Number.NaN, lng: 0 }, "x"));
  // MUST-FAIL half: a clamp would put a vessel at the north pole instead of throwing — the archetypal
  // geo bug `wgs84.ts` names by hand, and the reason deployments/clients/expo-mobile-app's clamp is a defect.
  assert.throws(() => geoPointOfLatLng({ lat: 91, lng: 0 }, "x"));
});

test("first-party data credits nobody, and that is the ONLY exemption in the registry", () => {
  assert.equal(PLATFORM_LICENCE.requiresAttribution, false);
  const exempt = WORLDVIEW_SOURCES.filter((e) => !e.source.licence.requiresAttribution);
  assert.equal(exempt.length, PLATFORM_READERS.length);
  for (const e of exempt) assert.equal(e.source.licence.id, PLATFORM_LICENCE.id);
});

test("an account-scoped economic source declares its scope, and a public one does not", () => {
  for (const id of ["platform-demand", "platform-fleet"]) {
    const e = worldviewSource(id)!;
    assert.ok(e.readiness.accountScope, `${id} reads account data and declares no scope`);
    assert.equal(e.feed.kind === "platform" && e.feed.requiresAccount, true);
    // And the state a signed-out viewer reaches is the refusal, never an empty layer.
    const report = assessSource(e.source, e.readiness, { accountPresent: false }, NOW);
    assert.equal(report.availability, "account-required");
  }
  for (const id of ["platform-activity", "platform-compute"]) {
    const e = worldviewSource(id)!;
    assert.equal(e.readiness.accountScope, undefined, `${id} is public and must not demand an account`);
    assert.equal(e.feed.kind === "platform" && e.feed.requiresAccount, false);
  }
});

test("every economic source's `limits` says what it CANNOT tell you — an empty one is a red flag", () => {
  for (const e of WORLDVIEW_SOURCES.filter((x) => x.feed.kind === "platform")) {
    assert.ok(e.limits.length > 80, `${e.source.id} has a limits field too thin to be a real one`);
    assert.ok(e.cadenceReason.length > 40, `${e.source.id} states no reason for its cadence`);
  }
});

// ─── the SUPPLY side: the ask half of the same tape, and what it refuses to be ─

const SUPPLY_CTX: PlatformReadContext = {
  accountId: "acct-1",
  supply: async () => [
    {
      orderId: "ord-ask-1",
      marketId: "mkt-byo-robot-ew4",
      label: "Two robot-hours, Rotterdam",
      lat: 51.92,
      lng: 4.48,
      radiusM: 12_000,
      instrument: "class:byo.robot",
      resourceClass: "byo.robot",
      postedAt: NOW - 300_000,
      price: "42.00",
      currency: "credits",
      supplyKind: "machine",
      qty: "2",
    },
    {
      orderId: "ord-ask-2",
      marketId: "mkt-seat-macos",
      label: "Seat, no fence",
      lat: 51.5,
      lng: -0.12,
      instrument: "class:seat.macos",
      resourceClass: "seat.macos",
      postedAt: NOW - 60_000,
      qty: "1",
    },
  ],
};

test("a located ASK is drawn at the SELLER's own declared radius, and at the same floor as a bid when there is none", async () => {
  const out = await platformReaderFor("platform-supply")!.read(SUPPLY_CTX, REQ, AT);
  assert.equal(out.observations.length, 2);
  const [fenced, unfenced] = out.observations as [(typeof out.observations)[number], (typeof out.observations)[number]];
  // The seller's declared radius is a market TERM hashed into the tape, carried verbatim.
  assert.equal(fenced.position!.uncertainty.horizontalM, 12_000);
  // ONE floor for both sides of the tape, because it is one nullable column on one table. Two
  // spellings of it would drift on the first edit — which is why the constant is not called DEMAND_.
  assert.equal(unfenced.position!.uncertainty.horizontalM, ORDER_PIN_UNCERTAINTY_M);
  // It points AT the order and mints no id of its own.
  assert.deepEqual(fenced.entity, { kind: "order", id: "ord-ask-1" });
  assert.equal(fenced.provenance.externalId, "ord-ask-1");
  assert.equal(fenced.provenance.venue, "commandagi.market");
  // `supplyKind` is carried VERBATIM where the seller declared one, and is ABSENT — never "machine" —
  // where they did not. A default here would put a robot on the map that nobody said was one.
  assert.equal(fenced.attributes!.supplyKind!.value, "machine");
  assert.equal(unfenced.attributes!.supplyKind, undefined);
  for (const o of out.observations) parseGeoObservation(JSON.parse(JSON.stringify(o)));
});

test("CONTROL: an ask with a NaN pin is named in the warnings and not drawn at a plausible-looking pixel", async () => {
  const out = await platformReaderFor("platform-supply")!.read(
    {
      accountId: "a",
      supply: async () => [
        { orderId: "bad", marketId: "mkt-c", label: "x", lat: Number.NaN, lng: 4, instrument: "class:c", resourceClass: "c", postedAt: NOW, qty: "1" },
      ],
    },
    REQ,
    AT,
  );
  assert.equal(out.observations.length, 0);
  assert.match(out.warnings.join(" "), /ask bad carries no pin/);
});

// ─── the SUPPLIER side: availability, and three refusals ─────────────────────

const SUPPLIER = {
  supplierId: "usr-9",
  lat: 52.37,
  lng: 4.9,
  accuracyM: 18,
  serveRadiusM: 30_000,
  classes: ["seat.macos", "byo.robot"],
  updatedAt: NOW - 20_000,
};

test("a supplier pin draws its measured ACCURACY, and carries its declared serve radius as a separate claim", async () => {
  const out = await platformReaderFor("platform-suppliers")!.read(
    { accountId: "a", suppliers: async () => [SUPPLIER] },
    REQ,
    AT,
  );
  assert.equal(out.observations.length, 1);
  const o = out.observations[0]!;
  // THE RING IS THE ACCURACY. How far someone will travel and how well their phone knows where they
  // are are different claims; one circle cannot mean both. A mutant that swapped these two reads as
  // a supplier known to 30 km, which is a plausible-looking lie.
  assert.equal(o.position!.uncertainty.horizontalM, 18);
  assert.equal(o.attributes!.serveRadiusM!.value, 30_000);
  assert.equal(o.attributes!.serveRadiusM!.unit, "m");
  // Sorted, so two reads of one presence row are byte-identical however the DB returned the array.
  assert.equal(o.attributes!.classes!.value, "byo.robot,seat.macos");
  assert.deepEqual(o.entity, { kind: "supplier", id: "usr-9" });
  parseGeoObservation(JSON.parse(JSON.stringify(o)));
});

test("CONTROL: each of the three supplier refusals drops the row and NAMES it — none of them invents a value", async () => {
  const cases: readonly [Partial<typeof SUPPLIER>, RegExp][] = [
    [{ lat: Number.NaN }, /online with no pin/],
    [{ accuracyM: undefined }, /no accuracy and was not drawn/],
    [{ classes: [] }, /advertises no resource class/],
  ];
  for (const [patch, expected] of cases) {
    const out = await platformReaderFor("platform-suppliers")!.read(
      { accountId: "a", suppliers: async () => [{ ...SUPPLIER, ...patch }] },
      REQ,
      AT,
    );
    assert.equal(out.observations.length, 0, `${expected} was drawn anyway`);
    assert.match(out.warnings.join(" "), expected);
  }
  // The premise: the UNPATCHED row is drawn, so the three above fail for their own reason and not
  // because the fixture was broken to begin with.
  const ok = await platformReaderFor("platform-suppliers")!.read(
    { accountId: "a", suppliers: async () => [SUPPLIER] },
    REQ,
    AT,
  );
  assert.equal(ok.observations.length, 1);
});

// ─── fills: a position that is inherited, and says so ────────────────────────

test("a fill is graded ESTIMATED and says which side's pin it borrowed — `trades` holds no geography", async () => {
  const out = await platformReaderFor("platform-fulfilment")!.read(
    {
      accountId: "a",
      fulfilment: async () => [
        {
          tradeId: "trd-1",
          marketId: "mkt-byo-robot-ew4",
          instrument: "class:byo.robot:europe-west4",
          resourceClass: "byo.robot",
          lat: 51.92,
          lng: 4.48,
          pinFrom: "ask",
          radiusM: 12_000,
          qty: "2",
          price: "42.55",
          currency: "credits",
          filledAt: NOW - 120_000,
        },
      ],
    },
    REQ,
    AT,
  );
  const o = out.observations[0]!;
  // ESTIMATED is the whole content of this layer's honesty. `observed` would claim the platform knows
  // where a trade happened, and it does not — it knows where one of the two orders said it wanted it.
  assert.equal(o.grade, "estimated");
  assert.equal(o.attributes!.pinFrom!.value, "ask");
  assert.equal(o.position!.uncertainty.horizontalM, 12_000);
  // The price crosses EXACTLY, as the market's own decimal string, and never as a JSON number: a
  // fill at 42.55 on a hundredth-credit tick is precisely what the `priceMinor` integer this
  // replaced could not carry.
  assert.equal(o.attributes!.price!.value, "42.55");
  assert.equal(o.attributes!.price!.unit, "credits");
  assert.equal(o.attributes!.qty!.value, "2");
  assert.equal(o.attributes!.instrument!.value, "class:byo.robot:europe-west4");
  parseGeoObservation(JSON.parse(JSON.stringify(o)));
});

// ─── THE MAP OWNS NO ORDER ───────────────────────────────────────────────────

test("the ONLY door to the platform is a bag of READS, and every declared path is read by exactly one reader", () => {
  // Both directions. The compile-time half (`economy.ts`'s `UnlistedContextKey`) fails if the context
  // gains a member this list does not name; this half fails if a listed path has no reader. Together
  // they mean a WRITE cannot be added to the door without breaking one of them — which is what makes
  // "the map owns no order" a falsifiable claim rather than an assertion about an absence.
  const read = PLATFORM_READERS.map((r) => r.reads).sort();
  assert.deepEqual(read, [...PLATFORM_READ_PATHS].sort());
  assert.equal(new Set(read).size, read.length, "two readers claim one read path");
});

test("every ECONOMIC mark opens an ORDINARY platform surface, and the set of surfaces contains no map", async () => {
  const ctx: PlatformReadContext = {
    accountId: "a",
    activity: async () => [
      { threadId: "thr-1", label: "Lisbon", lat: 38.72, lng: -9.14, startedAt: NOW - 60_000, status: "running" },
    ],
    demand: async () => [
      { orderId: "ord-bid-1", marketId: "mkt-seat-macos", label: "b", lat: 51.5, lng: -0.12, instrument: "class:seat.macos", resourceClass: "seat.macos", postedAt: NOW, qty: "1" },
    ],
    fleet: async () => [
      { embodimentId: "emb-1", label: "r", kind: "robot", lat: 1, lng: 2, accuracyM: 4, at: NOW },
    ],
    computeRegions: async () => [{ region: "us-west-2", label: "us-west-2" }],
    supply: async () => [
      { orderId: "ord-ask-1", marketId: "mkt-seat-macos", label: "a", lat: 51.5, lng: -0.12, instrument: "class:seat.macos", resourceClass: "seat.macos", postedAt: NOW, qty: "1" },
    ],
    suppliers: async () => [SUPPLIER],
    fulfilment: async () => [
      {
        tradeId: "trd-1",
        marketId: "mkt-byo-robot-ew4",
        instrument: "class:byo.robot:europe-west4",
        resourceClass: "byo.robot",
        lat: 51.9,
        lng: 4.4,
        pinFrom: "bid",
        qty: "1",
        price: "10",
        currency: "credits",
        filledAt: NOW,
      },
    ],
  };
  const seen = new Set<string>();
  for (const reader of PLATFORM_READERS) {
    const out = await reader.read(ctx, REQ, AT);
    assert.ok(out.observations.length > 0, `${reader.id} produced nothing to click`);
    for (const o of out.observations) {
      const targets = openTargetsFor(o);
      const reason = noOpenReasonFor(o);
      if (reader.id === "platform-compute") {
        // THE ONE STATED ABSENCE, and it is asserted rather than tolerated. A compute region has no
        // platform page — `/app/computers` renders the viewer's OWN machines and reads no `region`
        // param — so the layer says so instead of linking to a page that discards the id. Anything
        // else reaching this branch is a second doorless layer arriving unannounced.
        assert.deepEqual(targets, []);
        assert.equal(reason, "compute-region-has-no-surface");
        continue;
      }
      assert.ok(targets.length > 0, `${reader.id} produced a mark that opens nowhere`);
      assert.equal(reason, undefined, `${reader.id} opens somewhere AND claims it cannot`);
      for (const t of targets) {
        seen.add(t.surface);
        assert.ok(t.id.length > 0, `${reader.id} produced an open target with no id`);
        // NOT a worldview id. Every target's id is the platform's own id for the object, which is what
        // makes the click land on the object's real home rather than on a map-private view.
        assert.doesNotMatch(t.id, /^(worldview|geo|wv):/);
      }
    }
  }
  // Every surface reached is one of the four, and none of the four is a map. Enumerated by NAME so a
  // fifth surface — especially a worldview-private one — has to be added here on purpose.
  assert.deepEqual([...seen].sort(), ["embodiment", "market", "resource-class", "thread"]);
});

/** An order or fill observation, built by hand so the marketId attribute can be WITHHELD. */
function economicMark(kind: "order" | "fill", attributes: Record<string, { value: string; grade: "observed" }>): GeoObservation {
  return {
    observationId: `${kind}:x`,
    entity: { kind, id: "x-1" },
    occurredAt: NOW,
    receivedAt: NOW,
    position: { point: { lat: 1, lon: 2 }, uncertainty: { horizontalM: 100 } },
    attributes,
    grade: "observed",
    provenance: {
      sourceId: "platform-demand",
      venue: "commandagi.market",
      externalId: "x-1",
      rawDigest: "d",
      normalizationVersion: "v/1",
      licence: PLATFORM_LICENCE,
    },
  };
}

test("an economic mark with NO market id THROWS — the one thing it must never do is return an empty list", () => {
  // THE WHOLE POINT OF THE THROW. `marketId` is required on `DemandRow`, `SupplyRow` and
  // `FulfilmentRow`, so a mark arriving here without one is a reader that lost it — a WIRING fault.
  // Returning `[]` would render it as "this trade has nowhere to go", which is the exact sentence
  // this function was rewritten to delete, and it would be indistinguishable from the defect.
  for (const kind of ["order", "fill"] as const) {
    assert.throws(
      () => openTargetsFor(economicMark(kind, {})),
      /carries no marketId attribute/,
      `a ${kind} with no market id did not throw`,
    );
    // MUST-FAIL HALF: an EMPTY string is the other way a fallback spells "I could not answer", and a
    // target with an empty id routes to `/app/marketplace/markets/`, which is the market LIST.
    assert.throws(() => openTargetsFor(economicMark(kind, { marketId: { value: "", grade: "observed" } })));
    // And the positive control, so the throw above is about the ABSENCE and not about the fixture.
    assert.deepEqual(openTargetsFor(economicMark(kind, { marketId: { value: "mkt-9", grade: "observed" } })), [
      { surface: "market", id: "mkt-9" },
    ]);
  }
});

test("a supplier who advertises NO class opens nothing — never a market, which a presence row does not have", () => {
  // The reader refuses to draw a class-less supplier at all, so this branch is not reachable through
  // `platform-suppliers` and is asserted directly. `supplier_presence` records availability; it holds
  // no market id and inventing one would send a viewer to a book that does not exist.
  const bare: GeoObservation = { ...economicMark("order", {}), entity: { kind: "supplier", id: "usr-1" } };
  assert.deepEqual(openTargetsFor(bare), []);
  assert.deepEqual(openTargetsFor({ ...bare, attributes: { classes: { value: "", grade: "observed" } } }), []);
  // And it does NOT throw, unlike an order or a fill: a supplier legitimately has no market.
  assert.equal(noOpenReasonFor(bare), undefined);
});

test("CONTROL: a NON-economic observation opens NOTHING — an aircraft is not a thing you can buy", () => {
  const aircraft: GeoObservation = {
    observationId: "a1",
    entity: { kind: "aircraft", id: "abc123" },
    occurredAt: NOW,
    receivedAt: NOW,
    position: { point: { lat: 1, lon: 2 }, uncertainty: { horizontalM: 100 } },
    grade: "observed",
    provenance: {
      sourceId: "adsb-lol-aircraft",
      venue: "adsb.lol",
      externalId: "abc123",
      rawDigest: "d",
      normalizationVersion: "v/1",
      licence: PLATFORM_LICENCE,
    },
  };
  assert.deepEqual(openTargetsFor(aircraft), []);
  // And an observation with no entity at all — the honest answer is still zero, not a guess.
  assert.deepEqual(openTargetsFor({ ...aircraft, entity: undefined }), []);
});

test("a supplier opens the CLASS MARKETS they advertise, and never the person", async () => {
  const out = await platformReaderFor("platform-suppliers")!.read(
    { accountId: "a", suppliers: async () => [SUPPLIER] },
    REQ,
    AT,
  );
  const targets = openTargetsFor(out.observations[0]!);
  assert.deepEqual(targets, [
    { surface: "resource-class", id: "byo.robot" },
    { surface: "resource-class", id: "seat.macos" },
  ]);
  // MUST-FAIL half: no target anywhere names the supplier's account id. A `supplier_presence` row is a
  // live human location and a link to the person is a different product with a different consent story.
  assert.equal(
    targets.some((t) => t.id === SUPPLIER.supplierId),
    false,
  );
});
