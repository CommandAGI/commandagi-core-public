import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "./document";
import {
  DEFAULT_ENVIRONMENT,
  environmentForDocument,
  georeferenceDocument,
  environmentFromAmbientInputs,
  normalizeEnvironment,
  setEnvironmentSpeciesFraction,
} from "./environment";
import { deserializeDocument, serializeDocument } from "./io";

test("environment defaults are finite SI boundary conditions with a normalized ambient gas mixture", () => {
  const environment = normalizeEnvironment(undefined);
  assert.equal(environment.dryBulbTemperatureK, 293.15);
  assert.equal(environment.absolutePressurePa, 101_325);
  assert.equal(environment.relativeHumidity, 0.5);
  assert.deepEqual(environment.gravityMps2, [0, 0, -9.80665]);
  assert.deepEqual(environment.bulkFlowMps, [0, 0, 0]);
  assert.equal(environment.provenance.validation, "estimated");
  assert.ok(environment.heatTransferCoefficientWPerM2K > 0);
  assert.ok(environment.massTransferCoefficientMPerS > 0);
  const total = Object.values(environment.species).reduce(
    (sum, species) => sum + (species.fraction ?? 0),
    0,
  );
  assert.ok(Math.abs(total - 1) < 1e-12);
  assert.equal(environment.species.O2?.molarMassKgPerMol, 0.0319988);
});

test("interactive composition edits preserve the requested constituent and close the mixture", () => {
  const environment = setEnvironmentSpeciesFraction(DEFAULT_ENVIRONMENT, "O2", 0.4);
  assert.equal(environment.species.O2?.fraction, 0.4);
  const total = Object.values(environment.species).reduce(
    (sum, species) => sum + (species.fraction ?? 0),
    0,
  );
  assert.ok(Math.abs(total - 1) < 1e-12);
  assert.ok((environment.species.N2?.fraction ?? 0) < 0.78078);
});

test("normalization clamps invalid values and proportionally normalizes over-full fractions", () => {
  const environment = normalizeEnvironment({
    dryBulbTemperatureK: -10,
    absolutePressurePa: Number.NaN,
    relativeHumidity: 4,
    gravityMps2: [Number.NaN, 2, -3],
    bulkFlowMps: [1, 2, Infinity],
    turbulenceIntensity: -1,
    turbulenceLengthScaleM: -2,
    radiativeTemperatureK: -5,
    heatTransferCoefficientWPerM2K: -10,
    massTransferCoefficientMPerS: -1,
    species: {
      A: { name: " A ", fraction: 0.8, molarMassKgPerMol: 0.01 },
      B: { name: "B", fraction: 0.8, concentrationMolPerM3: -4 },
    },
    provenance: { validation: "measured", source: " sensor " },
  });
  assert.equal(environment.dryBulbTemperatureK, 0);
  assert.equal(environment.absolutePressurePa, DEFAULT_ENVIRONMENT.absolutePressurePa);
  assert.equal(environment.relativeHumidity, 1);
  assert.deepEqual(environment.gravityMps2, [0, 2, -3]);
  assert.deepEqual(environment.bulkFlowMps, [1, 2, 0]);
  assert.equal(environment.turbulenceIntensity, 0);
  assert.equal(environment.radiativeTemperatureK, 0);
  assert.equal(environment.heatTransferCoefficientWPerM2K, 0);
  assert.equal(environment.massTransferCoefficientMPerS, 0);
  assert.equal(environment.species.A?.fraction, 0.5);
  assert.equal(environment.species.B?.fraction, 0.5);
  assert.equal(environment.species.B?.concentrationMolPerM3, 0);
  assert.equal(environment.provenance.source, "sensor");
});

test("ambient display-unit mapping is pure and store-independent", () => {
  const environment = environmentFromAmbientInputs({
    dryBulbC: 30,
    absolutePressureKPa: 90,
    relativeHumidityPercent: 70,
    bulkFlowMps: [2, 0, 0],
    provenance: { source: "scenario", validation: "unvalidated" },
  });
  assert.equal(environment.dryBulbTemperatureK, 303.15);
  assert.equal(environment.absolutePressurePa, 90_000);
  assert.equal(environment.relativeHumidity, 0.7);
  assert.deepEqual(environment.bulkFlowMps, [2, 0, 0]);
  assert.equal(environment.provenance.source, "scenario");
});

test("environment serializes in JSON and in the graph", () => {
  const source = newDocument("Boundary conditions");
  const environment = normalizeEnvironment({
    ...source.environment,
    dryBulbTemperatureK: 310,
    species: {
      O2: {
        name: "Oxygen",
        fraction: 0.4,
        concentrationMolPerM3: 12,
        molarMassKgPerMol: 0.0319988,
      },
    },
    provenance: {
      source: "test chamber",
      method: "calibrated sensors",
      validation: "measured",
    },
  });
  const doc = { ...source, environment };
  assert.deepEqual(deserializeDocument(serializeDocument(doc)).environment, environment);
  assert.deepEqual(deserializeDocument(serializeDocument(doc)).environment, environment);
});

test("a georeferenced document derives its gravity instead of carrying a constant", () => {
  const environment = normalizeEnvironment({
    georeference: {
      datum: "WGS84",
      origin: { latDeg: 37.7749, lonDeg: -122.4194, heightM: 16 },
      frame: "ENU",
      heightDatum: "orthometric",
      extentM: 5_000,
    },
  });
  // San Francisco: 9.79965 m/s², from the WGS84 standard's own normal-gravity model. Measurably
  // distinct from both 9.81 and the 9.80665 standard-gravity default this replaces — which is the
  // point, since a difference too small to see would not be worth deriving.
  assert.ok(
    Math.abs(environment.gravityMps2[2] + 9.79965) < 1e-4,
    `expected -9.79965 m/s², got ${environment.gravityMps2[2]}`,
  );
  assert.ok(
    Math.abs(environment.gravityMps2[2] + 9.80665) > 1e-3,
    "the derived value must differ from the default it replaces",
  );
  // Straight down in the local frame, by the definition of normal gravity.
  assert.ok(Math.abs(environment.gravityMps2[0]) < 1e-9);
  assert.ok(Math.abs(environment.gravityMps2[1]) < 1e-9);
  // And the derivation is on the record, not implicit.
  assert.match(environment.provenance.notes ?? "", /derived from the WGS84 georeference/);
  assert.match(environment.provenance.notes ?? "", /anomalies/i);
});

test("latitude actually changes the gravity — the control for the derivation", () => {
  const at = (latDeg: number) =>
    normalizeEnvironment({
      georeference: {
        datum: "WGS84",
        origin: { latDeg, lonDeg: 0, heightM: 0 },
        frame: "ENU",
        heightDatum: "ellipsoidal",
        extentM: 1_000,
      },
    }).gravityMps2[2];
  // If the georeference were being ignored and a constant substituted, these would be equal. The
  // equator-to-pole span is 0.0519 m/s², which is 0.5 % — far above any solver noise.
  assert.ok(Math.abs(at(0) - at(90)) > 0.05, `equator ${at(0)} vs pole ${at(90)} must differ`);
  assert.ok(at(90) < at(0), "gravity is STRONGER at the pole (more negative in ENU z)");
});

test("a georeference overrides an authored gravity, and says that it did", () => {
  // Two claims about one fact. The location is the checkable one, so it wins — but never silently: a
  // world that ignored what its author typed without saying so would be worse than one that refused.
  const environment = normalizeEnvironment({
    gravityMps2: [0, 0, -1.62], // lunar, authored
    georeference: {
      datum: "WGS84",
      origin: { latDeg: 0, lonDeg: 0, heightM: 0 },
      frame: "ENU",
      heightDatum: "ellipsoidal",
      extentM: 1_000,
    },
  });
  assert.ok(
    Math.abs(environment.gravityMps2[2] + 9.7803) < 1e-3,
    `the georeference must win, got ${environment.gravityMps2[2]}`,
  );
  assert.match(environment.provenance.notes ?? "", /was overridden by the georeference/);
  assert.match(environment.provenance.notes ?? "", /differs by 8\.16/);
});

test("an impossible georeference is REJECTED and the rejection is recorded", () => {
  // A patch far larger than a tangent plane can carry. The sanitizer must not throw — it takes
  // untrusted document data — but the world must not silently sit at the default looking authored.
  const environment = normalizeEnvironment({
    georeference: {
      datum: "WGS84",
      origin: { latDeg: 40, lonDeg: -75, heightM: 0 },
      frame: "ENU",
      heightDatum: "ellipsoidal",
      extentM: 2_000_000, // a continent
    },
  });
  assert.equal(environment.georeference, undefined, "a rejected georeference must not be kept");
  assert.deepEqual(environment.gravityMps2, DEFAULT_ENVIRONMENT.gravityMps2);
  assert.match(environment.provenance.notes ?? "", /georeference REJECTED/);
  assert.match(environment.provenance.notes ?? "", /plumb line/);
});

test("a malformed georeference is rejected by kind, not coerced", () => {
  for (const bad of [
    {
      datum: "NAD27",
      origin: { latDeg: 0, lonDeg: 0, heightM: 0 },
      frame: "ENU",
      heightDatum: "ellipsoidal",
      extentM: 100,
    },
    {
      datum: "WGS84",
      origin: { latDeg: 0, lonDeg: 0, heightM: 0 },
      frame: "NED",
      heightDatum: "ellipsoidal",
      extentM: 100,
    },
    {
      datum: "WGS84",
      origin: { latDeg: 200, lonDeg: 0, heightM: 0 },
      frame: "ENU",
      heightDatum: "ellipsoidal",
      extentM: 100,
    },
    {
      datum: "WGS84",
      origin: { latDeg: 0, lonDeg: 999, heightM: 0 },
      frame: "ENU",
      heightDatum: "ellipsoidal",
      extentM: 100,
    },
  ] as never[]) {
    const environment = normalizeEnvironment({ georeference: bad });
    assert.equal(environment.georeference, undefined);
    assert.match(environment.provenance.notes ?? "", /georeference REJECTED/);
  }
});

test("most documents have NO georeference, and nothing changes for them", () => {
  // A bracket is a thing, not a place: no georeference means the authored gravity, else the default.
  const plain = normalizeEnvironment(undefined);
  assert.equal(plain.georeference, undefined);
  assert.deepEqual(plain.gravityMps2, DEFAULT_ENVIRONMENT.gravityMps2);
  // No georeference note is appended — the provenance is exactly as bare as it was before this field
  // existed. (`normalizeEnvironment` has never copied the DEFAULT's own note; it only carries an
  // author's, so `undefined` here is the unchanged behaviour, not a regression.)
  assert.equal(plain.provenance.notes, undefined);

  const lunar = environmentForDocument({ environment: { gravityMps2: [0, 0, -1.62] } });
  assert.deepEqual(lunar.gravityMps2, [0, 0, -1.62]);
  assert.equal(lunar.georeference, undefined);
});

test("the georeference outranks a gravity the file states", () => {
  const doc = JSON.parse(serializeDocument(newDocument("Gravity and a place")));
  doc.nodes.environment = {
    id: "environment",
    type: "3d.environment",
    inputs: {
      gravityMps2: [0, 0, -3.71],
      georeference: {
        datum: "WGS84",
        origin: { latDeg: 51.4779, lonDeg: -0.0015, heightM: 46 },
        frame: "ENU",
        heightDatum: "orthometric",
        extentM: 2_000,
      },
    },
  };
  const read = deserializeDocument(JSON.stringify(doc));
  // Greenwich: ~9.8119 m/s².
  const g = environmentForDocument(read).gravityMps2[2];
  assert.ok(Math.abs(g + 9.8119) < 1e-3, `the georeference must win, got ${g}`);
});

test("georeferenceDocument attaches a place and throws on an impossible one", () => {
  const environment = georeferenceDocument(
    { dryBulbTemperatureK: 300, gravityMps2: [0, 0, -1.62] },
    { origin: { latDeg: -33.8688, lonDeg: 151.2093, heightM: 58 }, heightDatum: "orthometric" },
  );
  // The authored gravity is dropped rather than overridden-and-noted: on the AUTHORING path the two
  // can never end up on one document disagreeing in the first place.
  assert.equal(environment.dryBulbTemperatureK, 300);
  assert.ok(environment.georeference);
  assert.ok(
    Math.abs(environment.gravityMps2[2] + 9.7968) < 1e-3,
    `Sydney's gravity should be ~9.7968, got ${environment.gravityMps2[2]}`,
  );
  assert.doesNotMatch(environment.provenance.notes ?? "", /was overridden/);

  // An author who names an impossible place is told immediately, not left to discover the document
  // does not carry a georeference.
  assert.throws(
    () =>
      georeferenceDocument(null, {
        origin: { latDeg: 0, lonDeg: 0, heightM: 0 },
        heightDatum: "ellipsoidal",
        extentM: 5_000_000,
      }),
    /plumb line/,
  );
});
