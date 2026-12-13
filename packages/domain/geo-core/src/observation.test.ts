import assert from "node:assert/strict";
import { test } from "node:test";
import { OTHER_VESSEL, PORT, SATELLITE, TERRESTRIAL, VESSEL, observation } from "./fixtures.js";
import {
  applyCorrelation,
  attributionOf,
  canonicalObservation,
  correlate,
  isMeasured,
  observationAttribution,
  observationSources,
  observationsFor,
  parseGeoObservation,
  publicObservation,
  type CorrelationPolicy,
} from "./observation.js";

const POLICY: CorrelationPolicy = {
  proximityToleranceM: 5_000,
  minConfidence: 0.1,
  decisiveMargin: 0.1,
};

test("an alias match beats a geometric one, and it names who asserted the alias", () => {
  const o = observation({
    id: "o1",
    source: TERRESTRIAL,
    externalId: "mmsi-244660000",
    at: 1_000,
    lat: 51.95,
    lon: 4.14, // inside the PORT footprint too
  });
  const c = correlate(o, [PORT, VESSEL], POLICY);
  assert.equal(c.kind, "matched");
  if (c.kind !== "matched") return;
  assert.equal(c.candidate.entity.id, "imo-9321483");
  const alias = c.candidate.evidence.find((e) => e.kind === "alias");
  assert.ok(alias, "the alias must be in the evidence");
  if (alias?.kind === "alias") assert.equal(alias.assertedBy, "operator:jf");
});

test("two indistinguishable candidates produce AMBIGUOUS, never a first-in-the-array winner", () => {
  // Two vessels the same distance from a positionless-alias observation: both match only by
  // proximity, at identical confidence. Nothing may break that tie.
  const twinA = { ...OTHER_VESSEL, ref: { kind: "vessel", id: "a" }, footprint: { kind: "point" as const, point: { lat: 51.9, lon: 4.0 } } };
  const twinB = { ...OTHER_VESSEL, ref: { kind: "vessel", id: "b" }, footprint: { kind: "point" as const, point: { lat: 51.9, lon: 4.0 } } };
  const o = observation({
    id: "o2",
    source: SATELLITE,
    externalId: "unknown-target",
    at: 2_000,
    lat: 51.9,
    lon: 4.0,
  });
  const c = correlate(o, [twinA, twinB], POLICY);
  assert.equal(c.kind, "ambiguous");
  if (c.kind !== "ambiguous") return;
  assert.equal(c.candidates.length, 2);
  assert.equal(c.candidates[0]?.confidence, c.candidates[1]?.confidence);
  // And the ambiguity cannot be quietly consumed downstream.
  assert.throws(() => applyCorrelation(o, c), /unresolved correlation must be carried as unresolved/);
});

test("correlate refuses a decisiveMargin of zero — that is the coin flip it exists to prevent", () => {
  const o = observation({ id: "o3", source: TERRESTRIAL, externalId: "x", at: 1, lat: 0, lon: 0 });
  assert.throws(() => correlate(o, [], { ...POLICY, decisiveMargin: 0 }), /coin flip/);
});

test("no evidence is UNMATCHED with a reason, not a silent nearest neighbour", () => {
  const o = observation({ id: "o4", source: TERRESTRIAL, externalId: "not-known", at: 1, lat: 0, lon: 0 });
  const c = correlate(o, [VESSEL, PORT], POLICY);
  assert.equal(c.kind, "unmatched");
  if (c.kind === "unmatched") assert.match(c.reason, /no candidate carries alias/);
});

test("applyCorrelation refuses to re-point an already-correlated observation", () => {
  const o = observation({
    id: "o5",
    source: TERRESTRIAL,
    externalId: "mmsi-244660000",
    at: 1,
    lat: 51.95,
    lon: 4.14,
    entity: OTHER_VESSEL.ref,
  });
  const c = correlate(o, [VESSEL], POLICY);
  assert.equal(c.kind, "matched");
  assert.throws(() => applyCorrelation(o, c), /already correlated/);
});

test("attribution rides on the observation and survives a public projection", () => {
  const o = observation({ id: "o6", source: SATELLITE, externalId: "sat-77123", at: 1, lat: 0, lon: 0 });
  const withConn = { ...o, provenance: { ...o.provenance, connectionId: "conn-secret" } };
  assert.equal(attributionOf(withConn), "Satellite AIS © Orbital Data Ltd");

  const pub = publicObservation(withConn);
  assert.equal(pub.provenance.connectionId, undefined, "connectionId names infrastructure and is dropped");
  assert.equal(attributionOf(pub), "Satellite AIS © Orbital Data Ltd", "the licence is NOT dropped");
  assert.equal(pub.provenance.rawDigest, withConn.provenance.rawDigest);
  assert.equal(pub.provenance.normalizationVersion, withConn.provenance.normalizationVersion);
});

test("parseGeoObservation names the missing field rather than accepting a plausible object", () => {
  const good = observation({ id: "ok", source: TERRESTRIAL, externalId: "e", at: 1, lat: 1, lon: 2 });
  assert.equal(parseGeoObservation(JSON.parse(JSON.stringify(good))).observationId, "ok");

  const noDigest = JSON.parse(JSON.stringify(good));
  delete noDigest.provenance.rawDigest;
  assert.throws(() => parseGeoObservation(noDigest), /provenance\.rawDigest/);

  const noVersion = JSON.parse(JSON.stringify(good));
  delete noVersion.provenance.normalizationVersion;
  assert.throws(() => parseGeoObservation(noVersion), /normalizationVersion/);

  const noLicence = JSON.parse(JSON.stringify(good));
  delete noLicence.provenance.licence;
  assert.throws(() => parseGeoObservation(noLicence), /licence is required/);

  const noRequiresAttribution = JSON.parse(JSON.stringify(good));
  delete noRequiresAttribution.provenance.licence.requiresAttribution;
  assert.throws(() => parseGeoObservation(noRequiresAttribution), /there is no default/);

  const noUncertainty = JSON.parse(JSON.stringify(good));
  delete noUncertainty.position.uncertainty;
  assert.throws(() => parseGeoObservation(noUncertainty), /no exact position/);

  assert.throws(() => parseGeoObservation({ ...good, grade: "vibes" }), /not a ValueGrade/);
  assert.throws(() => parseGeoObservation(null), /expected an object/);
});

test("canonicalObservation is key-order independent, so two runs compare by string", () => {
  const o = observation({ id: "c1", source: TERRESTRIAL, externalId: "e", at: 5, lat: 1, lon: 2 });
  const shuffled = JSON.parse(JSON.stringify({ ...o })) as typeof o;
  const rebuilt = Object.fromEntries(Object.entries(shuffled).reverse()) as typeof o;
  assert.equal(canonicalObservation(o), canonicalObservation(rebuilt));
});

test("isMeasured splits read-from-the-world from produced-about-it", () => {
  assert.equal(isMeasured("observed"), true);
  assert.equal(isMeasured("estimated"), true);
  assert.equal(isMeasured("interpolated"), true);
  assert.equal(isMeasured("forecast"), false);
  assert.equal(isMeasured("simulated"), false);
  assert.equal(isMeasured("missing"), false);
});

test("observationsFor / observationSources / observationAttribution are stable and complete", () => {
  const a = observation({ id: "b", source: TERRESTRIAL, externalId: "e", at: 20, lat: 1, lon: 1, entity: VESSEL.ref });
  const b = observation({ id: "a", source: SATELLITE, externalId: "e", at: 10, lat: 1, lon: 1, entity: VESSEL.ref });
  const c = observation({ id: "c", source: TERRESTRIAL, externalId: "e", at: 15, lat: 1, lon: 1, entity: OTHER_VESSEL.ref });
  const forVessel = observationsFor(VESSEL.ref, [a, b, c]);
  assert.deepEqual(forVessel.map((o) => o.observationId), ["a", "b"]);
  assert.deepEqual(observationSources([a, b, c]), ["ais-terrestrial", "ais-satellite"]);
  assert.deepEqual(observationAttribution([a, b]), [
    "© Terrestrial AIS Cooperative, CC BY 4.0",
    "Satellite AIS © Orbital Data Ltd",
  ]);
});
