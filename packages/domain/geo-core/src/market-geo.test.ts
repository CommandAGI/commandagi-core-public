import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertGeoConstraint,
  assertGeoMarketDatum,
  assertGeoRef,
  canonicalGeoPayload,
  canonicalGeoTerm,
  constraintNeedsJurisdiction,
  constraintNeedsPoint,
  decodeGeoPayload,
  geoAdmits,
  GeoDatumError,
  GeoUndecidableError,
  marketAdmits,
  type GeoConstraint,
  type GeoMarketPayload,
  type GeoMarketRule,
  type GeoMarketTerm,
} from "./market-geo.js";

const ROTTERDAM = { lat: 51.95, lon: 4.14 };
const SINGAPORE = { lat: 1.29, lon: 103.85 };

const WITHIN_50KM: GeoConstraint = { kind: "withinDistance", of: ROTTERDAM, radiusM: 50_000 };

test("geoAdmits: distance, area and their combinations", () => {
  assert.equal(geoAdmits(WITHIN_50KM, { lat: 51.96, lon: 4.2 }), true);
  assert.equal(geoAdmits(WITHIN_50KM, SINGAPORE), false);

  const inPort: GeoConstraint = {
    kind: "within",
    area: { kind: "circle", center: ROTTERDAM, radiusM: 8_000 },
  };
  assert.equal(geoAdmits(inPort, { lat: 51.95, lon: 4.16 }), true);
  assert.equal(geoAdmits(inPort, { lat: 52.4, lon: 4.9 }), false);

  const outside: GeoConstraint = { kind: "outside", area: { kind: "circle", center: ROTTERDAM, radiusM: 8_000 } };
  assert.equal(geoAdmits(outside, { lat: 52.4, lon: 4.9 }), true);

  assert.equal(geoAdmits({ kind: "all", of: [WITHIN_50KM, inPort] }, { lat: 51.95, lon: 4.16 }), true);
  assert.equal(geoAdmits({ kind: "all", of: [WITHIN_50KM, inPort] }, { lat: 52.4, lon: 4.9 }), false);
  assert.equal(geoAdmits({ kind: "any", of: [inPort, WITHIN_50KM] }, { lat: 52.0, lon: 4.5 }), true);

  // The identities, stated so a term-builder producing an empty `all` means "unconstrained".
  assert.equal(geoAdmits({ kind: "all", of: [] }, SINGAPORE), true);
  assert.equal(geoAdmits({ kind: "any", of: [] }, ROTTERDAM), false);
});

test("an undecidable jurisdiction THROWS — it never quietly admits or rejects", () => {
  const euOnly: GeoConstraint = { kind: "jurisdictionIn", codes: ["NL", "BE", "DE"] };
  assert.throws(() => geoAdmits(euOnly, ROTTERDAM), GeoUndecidableError);
  assert.equal(geoAdmits(euOnly, ROTTERDAM, { jurisdiction: "NL" }), true);
  assert.equal(geoAdmits(euOnly, ROTTERDAM, { jurisdiction: "SG" }), false);

  const notSanctioned: GeoConstraint = { kind: "jurisdictionNotIn", codes: ["RU", "IR"] };
  assert.equal(geoAdmits(notSanctioned, ROTTERDAM, { jurisdiction: "NL" }), true);
  assert.equal(geoAdmits(notSanctioned, ROTTERDAM, { jurisdiction: "RU" }), false);
  assert.throws(() => geoAdmits(notSanctioned, ROTTERDAM), GeoUndecidableError);

  // A jurisdiction AREA inside a within/outside is undecidable the same way.
  const inNl: GeoConstraint = { kind: "within", area: { kind: "jurisdiction", code: "NL" } };
  assert.throws(() => geoAdmits(inNl, ROTTERDAM), GeoUndecidableError);
  assert.equal(geoAdmits(inNl, ROTTERDAM, { jurisdiction: "NL" }), true);
});

test("constraintNeedsJurisdiction lets a matcher ask before it matches", () => {
  assert.equal(constraintNeedsJurisdiction(WITHIN_50KM), false);
  assert.equal(constraintNeedsJurisdiction({ kind: "jurisdictionIn", codes: ["NL"] }), true);
  assert.equal(
    constraintNeedsJurisdiction({ kind: "all", of: [WITHIN_50KM, { kind: "jurisdictionIn", codes: ["NL"] }] }),
    true,
  );
  assert.equal(constraintNeedsJurisdiction({ kind: "within", area: { kind: "jurisdiction", code: "NL" } }), true);
  assert.equal(
    constraintNeedsJurisdiction({ kind: "within", area: { kind: "circle", center: ROTTERDAM, radiusM: 1 } }),
    false,
  );
});

/**
 * THE CENTRAL CASE. A location-aware order's constraint is a declared market term, so it must go
 * onto the tape and come back BIT-IDENTICAL — otherwise the matcher and the audit disagree about
 * what was promised.
 */
test("a geo constraint round-trips through a market_event payload unchanged", () => {
  const term: GeoMarketTerm = {
    role: "delivery",
    constraint: {
      kind: "all",
      of: [
        WITHIN_50KM,
        { kind: "jurisdictionNotIn", codes: ["RU", "IR", "KP"] },
        { kind: "outside", area: { kind: "bbox", bbox: { west: 32, south: 29, east: 35, north: 33 } } },
      ],
    },
    declaredAt: 1_700_000_000_000,
  };
  const payload: GeoMarketPayload = {
    geo: [
      { role: "origin", point: SINGAPORE },
      { role: "destination", entity: { kind: "port", id: "NLRTM" } },
    ],
    geoTerms: [term],
  };

  // The trip an event actually takes: canonicalize → JSON on the tape → parse → decode.
  const onTheTape = JSON.stringify(payload);
  const back = decodeGeoPayload(JSON.parse(onTheTape));
  assert.equal(canonicalGeoPayload(back), canonicalGeoPayload(payload));
  assert.deepEqual(back.geoTerms?.[0], term);

  // The constraint still evaluates the same after the round trip — the point of preserving it.
  const decoded = back.geoTerms?.[0]?.constraint;
  assert.ok(decoded);
  assert.equal(geoAdmits(decoded, { lat: 51.96, lon: 4.2 }, { jurisdiction: "NL" }), true);
  assert.equal(geoAdmits(decoded, SINGAPORE, { jurisdiction: "SG" }), false);
});

test("the canonical form is key-order independent, so an identical term hashes identically", () => {
  const a: GeoMarketTerm = { role: "delivery", constraint: WITHIN_50KM, declaredAt: 5 };
  const b = { declaredAt: 5, constraint: { radiusM: 50_000, of: ROTTERDAM, kind: "withinDistance" }, role: "delivery" } as GeoMarketTerm;
  assert.equal(canonicalGeoTerm(a), canonicalGeoTerm(b));
  // …and a term that differs by one metre does NOT.
  const c: GeoMarketTerm = { ...a, constraint: { kind: "withinDistance", of: ROTTERDAM, radiusM: 50_001 } };
  assert.notEqual(canonicalGeoTerm(a), canonicalGeoTerm(c));
});

test("decodeGeoPayload rejects a malformed term rather than admitting an unenforceable one", () => {
  assert.throws(() => decodeGeoPayload(null), /expected an object/);
  assert.throws(() => decodeGeoPayload({ geoTerms: {} }), /must be an array/);
  assert.throws(() => decodeGeoPayload({ geoTerms: [{ role: "delivery", declaredAt: 1 }] }), /must be an object/);
  assert.throws(
    () => decodeGeoPayload({ geoTerms: [{ role: "delivery", declaredAt: 1, constraint: { kind: "nearby" } }] }),
    /unknown kind/,
  );
  assert.throws(
    () => decodeGeoPayload({ geoTerms: [{ role: "delivery", declaredAt: "now", constraint: WITHIN_50KM }] }),
    /declaredAt/,
  );
  assert.throws(() => assertGeoConstraint({ kind: "jurisdictionIn", codes: [] }), /non-empty/);
});

test("a GeoRef must bind exactly one thing — several is ambiguous about which one binds", () => {
  assert.doesNotThrow(() => assertGeoRef({ role: "origin", point: ROTTERDAM }));
  assert.doesNotThrow(() => assertGeoRef({ role: "destination", entity: { kind: "port", id: "NLRTM" } }));
  assert.throws(() => assertGeoRef({ role: "origin" }), /exactly one/);
  assert.throws(
    () => assertGeoRef({ role: "origin", point: ROTTERDAM, entity: { kind: "port", id: "NLRTM" } }),
    /exactly one/,
  );
});

test("a market's own rule and an order's term CONJOIN — an order can only narrow", () => {
  const rule: GeoMarketRule = {
    marketId: "eu-bunker-fuel",
    role: "delivery",
    constraint: { kind: "jurisdictionIn", codes: ["NL", "BE", "DE"] },
  };
  const narrow: GeoMarketTerm = { role: "delivery", constraint: WITHIN_50KM, declaredAt: 1 };
  const ctxNl = { jurisdiction: "NL" };

  assert.equal(marketAdmits(rule, narrow, { lat: 51.96, lon: 4.2 }, ctxNl), true);
  // Inside the order's radius but outside the market's rule → refused by the venue.
  assert.equal(marketAdmits(rule, narrow, { lat: 51.96, lon: 4.2 }, { jurisdiction: "SG" }), false);
  // Inside the market's rule but outside the order's radius → refused by the order.
  assert.equal(marketAdmits(rule, narrow, { lat: 52.5, lon: 13.4 }, ctxNl), false);

  // A term that tries to WIDEN cannot: the rule still applies.
  const wide: GeoMarketTerm = { role: "delivery", constraint: { kind: "any", of: [] }, declaredAt: 1 };
  assert.equal(marketAdmits(rule, wide, ROTTERDAM, ctxNl), false, "an empty `any` is false, and the rule still holds");
  const unconstrained: GeoMarketTerm = { role: "delivery", constraint: { kind: "all", of: [] }, declaredAt: 1 };
  assert.equal(marketAdmits(rule, unconstrained, ROTTERDAM, { jurisdiction: "SG" }), false);

  // No rule and no term admits everything — the venue that constrains nothing.
  assert.equal(marketAdmits(undefined, undefined, SINGAPORE), true);
});

// ─── An absent location, and a datum this substrate does not implement ───────
//
// Both were added on 2026-08-30 for `packages/domain/core/src/market-geo-order.ts`, and both are the same
// rule as the jurisdiction case above: the answer is not derivable, so it is not answered.

test("an absent POINT is undecidable, exactly like an absent jurisdiction — it is not 'anywhere'", () => {
  const within: GeoConstraint = { kind: "withinDistance", of: { lon: 0, lat: 0 }, radiusM: 1_000 };
  assert.throws(() => geoAdmits(within, undefined), GeoUndecidableError);
  assert.throws(() => geoAdmits({ kind: "within", area: { kind: "circle", center: { lon: 0, lat: 0 }, radiusM: 10 } }, undefined), GeoUndecidableError);
  assert.throws(() => geoAdmits({ kind: "outside", area: { kind: "bbox", bbox: { west: -1, south: -1, east: 1, north: 1 } } }, undefined), GeoUndecidableError);

  // CONTROL: the same constraints DO answer when the point is there, so the throw is the absence and
  // not a constraint that never decides anything.
  assert.equal(geoAdmits(within, { lon: 0, lat: 0 }), true);
  assert.equal(geoAdmits(within, { lon: 1, lat: 0 }), false);

  // And a PURELY jurisdictional term needs no point at all — the two questions are independent.
  assert.equal(geoAdmits({ kind: "jurisdictionIn", codes: ["DE"] }, undefined, { jurisdiction: "DE" }), true);
});

test("constraintNeedsPoint is the DUAL of constraintNeedsJurisdiction, not its complement", () => {
  const cases: [GeoConstraint, boolean, boolean][] = [
    // constraint, needsPoint, needsJurisdiction
    [{ kind: "withinDistance", of: { lon: 0, lat: 0 }, radiusM: 10 }, true, false],
    [{ kind: "within", area: { kind: "circle", center: { lon: 0, lat: 0 }, radiusM: 10 } }, true, false],
    // spelled like a shape, decided like a law
    [{ kind: "within", area: { kind: "jurisdiction", code: "DE" } }, false, true],
    [{ kind: "jurisdictionIn", codes: ["DE"] }, false, true],
    [
      {
        kind: "all",
        of: [
          { kind: "jurisdictionIn", codes: ["DE"] },
          { kind: "withinDistance", of: { lon: 0, lat: 0 }, radiusM: 10 },
        ],
      },
      true,
      true,
    ],
    [{ kind: "all", of: [] }, false, false],
  ];
  for (const [c, point, juris] of cases) {
    assert.equal(constraintNeedsPoint(c), point, `needsPoint(${c.kind})`);
    assert.equal(constraintNeedsJurisdiction(c), juris, `needsJurisdiction(${c.kind})`);
  }
});

test("A DATUM THIS SUBSTRATE DOES NOT IMPLEMENT IS REFUSED, never read as WGS84", () => {
  assert.doesNotThrow(() => assertGeoMarketDatum({}), "absent means WGS84 — a declaration, not a gap");
  assert.doesNotThrow(() => assertGeoMarketDatum({ datum: "WGS84" }));
  assert.throws(() => assertGeoMarketDatum({ datum: "NAD27" }), GeoDatumError);
  assert.throws(() => decodeGeoPayload({ datum: "ETRS89" }), GeoDatumError);

  // The datum is part of the canonical form, so two payloads that differ only in it do not hash the
  // same — a reprojected term is a different term.
  assert.notEqual(canonicalGeoPayload({ datum: "WGS84" }), canonicalGeoPayload({}));
});
