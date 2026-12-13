import assert from "node:assert/strict";
import { test } from "node:test";
import { PORT, VESSEL } from "./fixtures.js";
import {
  addEntityAlias,
  assertFootprint,
  entityAliasSources,
  entityHasAlias,
  footprintContains,
  formatGeoEntityRef,
  isKnownGeoEntityKind,
  parseGeoEntityRef,
  sameEntity,
  type GeoEntity,
} from "./entity.js";

test("a GeoEntity has NO position field — that is the whole design", () => {
  // Stated as a test so a future "just add lastKnownPosition, it's convenient" fails here first.
  for (const e of [VESSEL, PORT] as GeoEntity[]) {
    assert.equal((e as { position?: unknown }).position, undefined);
    assert.equal((e as { lat?: unknown }).lat, undefined);
    assert.equal((e as { lon?: unknown }).lon, undefined);
    assert.equal((e as { lastSeen?: unknown }).lastSeen, undefined);
  }
  // A PORT has a footprint — a property of the thing — and a vessel has none.
  assert.ok(PORT.footprint);
  assert.equal(VESSEL.footprint, undefined);
});

test("the ref round-trips, live and pinned, with colon-bearing ids", () => {
  const live = { kind: "vessel", id: "imo-9321483" };
  assert.equal(formatGeoEntityRef(live), "geo:vessel:imo-9321483");
  assert.deepEqual(parseGeoEntityRef("geo:vessel:imo-9321483"), live);

  const pinned = { kind: "port", id: "NLRTM", revision: { kind: "pinned" as const, digest: "abc123" } };
  assert.equal(formatGeoEntityRef(pinned), "geo:port:NLRTM@abc123");
  assert.deepEqual(parseGeoEntityRef("geo:port:NLRTM@abc123"), pinned);

  // Only the first two segments are structural; ids are opaque.
  assert.deepEqual(parseGeoEntityRef("geo:area:zone:a:b"), { kind: "area", id: "zone:a:b" });

  assert.equal(parseGeoEntityRef("res:world:x"), null);
  assert.equal(parseGeoEntityRef(""), null);
  assert.equal(parseGeoEntityRef(null), null);
});

test("sameEntity ignores revision, so a pinned ref still names the same thing", () => {
  assert.equal(
    sameEntity({ kind: "vessel", id: "x" }, { kind: "vessel", id: "x", revision: { kind: "pinned", digest: "d" } }),
    true,
  );
  assert.equal(sameEntity({ kind: "vessel", id: "x" }, { kind: "port", id: "x" }), false);
});

test("the kind vocabulary is OPEN, and unknown is inert rather than rejected", () => {
  assert.equal(isKnownGeoEntityKind("vessel"), true);
  assert.equal(isKnownGeoEntityKind("orbital-platform"), false);
  // …but it is still addressable.
  assert.deepEqual(parseGeoEntityRef("geo:orbital-platform:iss"), { kind: "orbital-platform", id: "iss" });
});

test("footprintContains for each variant, and assertFootprint refuses malformed ones", () => {
  assert.equal(footprintContains(PORT.footprint!, { lat: 51.95, lon: 4.16 }), true);
  assert.equal(footprintContains(PORT.footprint!, { lat: 52.4, lon: 4.9 }), false);

  const point = { kind: "point" as const, point: { lat: 1, lon: 2 } };
  assert.equal(footprintContains(point, { lat: 1, lon: 2 }), true);
  assert.equal(footprintContains(point, { lat: 1.0001, lon: 2 }), false, "a point contains only itself");

  const bbox = { kind: "bbox" as const, bbox: { west: 0, south: 0, east: 10, north: 10 } };
  assert.equal(footprintContains(bbox, { lat: 5, lon: 5 }), true);

  const poly = {
    kind: "polygon" as const,
    ring: [{ lat: 0, lon: 0 }, { lat: 0, lon: 4 }, { lat: 4, lon: 4 }, { lat: 4, lon: 0 }],
  };
  assert.equal(footprintContains(poly, { lat: 2, lon: 2 }), true);
  assert.equal(footprintContains(poly, { lat: 9, lon: 2 }), false);

  assert.throws(() => assertFootprint({ kind: "circle", center: { lat: 0, lon: 0 }, radiusM: 0 }), /radiusM/);
  assert.throws(() => assertFootprint({ kind: "point", point: { lat: 200, lon: 0 } }), /lat/);
});

test("aliases carry who asserted them, and a CONFLICTING alias is refused loudly", () => {
  assert.equal(entityHasAlias(VESSEL, "ais-terrestrial", "mmsi-244660000"), true);
  assert.equal(entityHasAlias(VESSEL, "ais-terrestrial", "mmsi-000000000"), false);
  assert.deepEqual(entityAliasSources(VESSEL), ["ais-terrestrial", "ais-satellite"]);
  for (const a of VESSEL.aliases) assert.ok(a.assertedBy.length > 0);

  // Re-adding the same alias is a no-op.
  const same = addEntityAlias(VESSEL, VESSEL.aliases[0]!);
  assert.equal(same, VESSEL);

  // A second, DIFFERENT id from the same source is a split-or-merge decision, not an append.
  assert.throws(
    () =>
      addEntityAlias(VESSEL, {
        sourceId: "ais-terrestrial",
        externalId: "mmsi-999999999",
        assertedBy: "matcher:auto",
        assertedAt: 2,
      }),
    /refusing to also accept/,
  );

  // A new source's alias is fine.
  const grown = addEntityAlias(VESSEL, {
    sourceId: "port-berths",
    externalId: "berth-14",
    assertedBy: "operator:jf",
    assertedAt: 3,
  });
  assert.equal(grown.aliases.length, 3);
  assert.equal(VESSEL.aliases.length, 2, "the input is not mutated");
});
