import assert from "node:assert/strict";
import { test } from "node:test";
import { PORT, SATELLITE, TERRESTRIAL, UNDECLARED, VESSEL, observation } from "./fixtures.js";
import {
  layerAdmitsLive,
  projectLayer,
  projectionIsMeasured,
  projectionSources,
  type LayerInput,
  type LayerManifest,
} from "./layer.js";
import { sourceHealth } from "./source.js";

const NOW = 1_700_000_000_000;

const SOURCES = {
  [TERRESTRIAL.id]: TERRESTRIAL,
  [SATELLITE.id]: SATELLITE,
  [UNDECLARED.id]: UNDECLARED,
};

function manifest(over: Partial<LayerManifest> = {}): LayerManifest {
  return {
    id: "vessel-draught",
    streams: [
      { sourceId: TERRESTRIAL.id, integral: TERRESTRIAL.streams.integral, tail: TERRESTRIAL.streams.tail },
      { sourceId: SATELLITE.id, integral: SATELLITE.streams.integral, tail: SATELLITE.streams.tail },
    ],
    transforms: [{ kind: "attribute", name: "draughtM" }, { kind: "latestPerEntity" }],
    currency: "live",
    render: { policyId: "symbol-default" },
    ...over,
  };
}

function withDraught(id: string, source: typeof TERRESTRIAL, at: number, v: number, entity = VESSEL.ref) {
  return observation({
    id,
    source,
    externalId: "e",
    at,
    lat: 51.95,
    lon: 4.14,
    entity,
    attributes: { draughtM: { value: v, unit: "m", grade: "observed" } },
  });
}

function input(observations: ReturnType<typeof withDraught>[], now = NOW): LayerInput {
  return { observations, sources: SOURCES, now };
}

test("a layer is REPRODUCIBLE from its streams alone — same manifest + same streams, same projection", () => {
  const obs = [
    withDraught("a", TERRESTRIAL, NOW - 30_000, 11.2),
    withDraught("b", SATELLITE, NOW - 20_000, 11.4),
    withDraught("c", TERRESTRIAL, NOW - 10_000, 11.6),
  ];
  const m = manifest();
  const first = projectLayer(m, input(obs));
  // Same inputs in a DIFFERENT array order — a projection that depended on arrival order would
  // differ here, and a layer that cannot be replayed cannot be audited.
  const second = projectLayer(m, input([obs[2]!, obs[0]!, obs[1]!]));
  assert.equal(JSON.stringify(first), JSON.stringify(second));

  // And the manifest carries no values of its own: nothing on it changed.
  assert.deepEqual(m.transforms, manifest().transforms);
  assert.equal((m as { cells?: unknown }).cells, undefined);
});

test("a layer cell holds no coordinates — geometry belongs to the entity, not the layer", () => {
  const p = projectLayer(manifest(), input([withDraught("a", TERRESTRIAL, NOW - 1_000, 11.2)]));
  const cell = p.cells[0];
  assert.ok(cell);
  assert.equal((cell as { point?: unknown }).point, undefined);
  assert.equal((cell as { lat?: unknown }).lat, undefined);
  assert.equal((cell as { lon?: unknown }).lon, undefined);
  assert.equal(cell.entityId, "geo:vessel:imo-9321483");
});

test("ATTRIBUTION survives every transform, and reflects the data actually shown", () => {
  const obs = [
    withDraught("a", TERRESTRIAL, NOW - 30_000, 11.2),
    withDraught("b", SATELLITE, NOW - 20_000, 11.4, PORT.ref),
  ];
  // A transform chain that filters, windows, aggregates and thresholds.
  const m = manifest({
    transforms: [
      { kind: "attribute", name: "draughtM" },
      { kind: "window", fromMs: NOW - 60_000, toMs: NOW },
      { kind: "selectGrades", grades: ["observed"] },
      { kind: "aggregate", op: "max" },
      { kind: "threshold", min: 1 },
    ],
  });
  const p = projectLayer(m, input(obs));
  assert.deepEqual([...p.attribution].sort(), [
    "Satellite AIS © Orbital Data Ltd",
    "© Terrestrial AIS Cooperative, CC BY 4.0",
  ]);
  // Filter one source OUT and its credit goes with it: a layer credits what it shows.
  const onlyPort = projectLayer(
    manifest({ transforms: [...m.transforms, { kind: "selectEntityKinds", kinds: ["port"] }] }),
    input(obs),
  );
  assert.deepEqual(onlyPort.attribution, ["Satellite AIS © Orbital Data Ltd"]);
  // And every cell still names the exact frame it came from.
  for (const c of onlyPort.cells) {
    assert.ok(c.lineage.length > 0);
    for (const l of c.lineage) {
      assert.ok(l.rawDigest.startsWith("sha256:"));
      assert.equal(l.normalizationVersion, SATELLITE.normalizationVersion);
    }
  }
});

test("a mixed-grade cell takes the WEAKEST grade — a simulated row does not become observed", () => {
  const measured = withDraught("m", TERRESTRIAL, NOW - 30_000, 11.2);
  const modelled = { ...withDraught("s", TERRESTRIAL, NOW - 10_000, 11.9), grade: "simulated" as const };
  const p = projectLayer(
    manifest({ transforms: [{ kind: "attribute", name: "draughtM" }, { kind: "aggregate", op: "mean" }] }),
    input([measured, modelled]),
  );
  assert.equal(p.cells[0]?.grade, "simulated");
  assert.equal(projectionIsMeasured(p), false);
});

test("a STALE source is reported stale and cannot back a layer that claims to be live", () => {
  // TERRESTRIAL's TTL is 60 s. This observation is ten minutes old.
  const stale = withDraught("old", TERRESTRIAL, NOW - 600_000, 11.2);
  const p = projectLayer(manifest({ streams: [manifest().streams[0]!] }), input([stale]));
  assert.equal(p.freshness, "stale");
  assert.equal(p.cells[0]?.freshness, "stale");

  const verdict = layerAdmitsLive(manifest({ streams: [manifest().streams[0]!] }), [
    sourceHealth(TERRESTRIAL, { lastObservedAt: NOW - 600_000 }, NOW),
  ]);
  assert.equal(verdict.ok, false);
  if (verdict.ok) return;
  assert.match(verdict.reason, /claims to be live but ais-terrestrial is stale/);
  assert.deepEqual(verdict.offending.map((h) => h.sourceId), ["ais-terrestrial"]);
});

test("UNKNOWN freshness is a third answer, and it also fails the live claim", () => {
  const m = manifest({
    streams: [{ sourceId: UNDECLARED.id, integral: UNDECLARED.streams.integral, tail: UNDECLARED.streams.tail }],
  });
  // A brand-new observation from a source that declared no TTL: not stale, and not fresh either.
  const p = projectLayer(m, input([withDraught("u", UNDECLARED, NOW - 100, 3.3)]));
  assert.equal(p.freshness, "unknown");
  assert.equal(p.cells[0]?.freshness, "unknown");

  const verdict = layerAdmitsLive(m, [sourceHealth(UNDECLARED, { lastObservedAt: NOW - 100 }, NOW)]);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.reason, /port-berths is unknown/);
});

test("a source with no health record is unknown, not assumed healthy", () => {
  const verdict = layerAdmitsLive(manifest(), []);
  assert.equal(verdict.ok, false);
  if (verdict.ok) return;
  assert.deepEqual(verdict.offending.map((h) => h.freshness), ["unknown", "unknown"]);
});

test("a historical layer makes no live claim and is told so, rather than passing by omission", () => {
  const verdict = layerAdmitsLive(manifest({ currency: "historical" }), []);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.reason, /makes no live claim/);
});

test("a live layer whose every source is fresh is admitted", () => {
  const verdict = layerAdmitsLive(manifest(), [
    sourceHealth(TERRESTRIAL, { lastObservedAt: NOW - 5_000 }, NOW),
    sourceHealth(SATELLITE, { lastObservedAt: NOW - 5_000 }, NOW),
  ]);
  assert.equal(verdict.ok, true);
});

test("degradations name what the projection could not do, rather than dropping quietly", () => {
  const undeclared = withDraught("x", UNDECLARED, NOW - 1_000, 4.0);
  const noAttr = observation({
    id: "y",
    source: TERRESTRIAL,
    externalId: "e",
    at: NOW - 1_000,
    lat: 51.95,
    lon: 4.14,
    entity: VESSEL.ref,
  });
  const p = projectLayer(manifest(), input([undeclared, noAttr]));
  const codes = p.degradations.map((d) => d.code);
  assert.ok(codes.includes("observation-from-undeclared-source"), codes.join(","));
  assert.ok(codes.includes("attribute-absent"), codes.join(","));
  assert.ok(p.degradations.every((d) => d.detail.length > 0));
});

test("an uncorrelated observation contributes nothing, and the projection says so", () => {
  const orphan = observation({
    id: "orphan",
    source: TERRESTRIAL,
    externalId: "e",
    at: NOW - 1_000,
    lat: 51.95,
    lon: 4.14,
    attributes: { draughtM: { value: 9, unit: "m", grade: "observed" } },
  });
  const p = projectLayer(manifest(), input([orphan]));
  assert.equal(p.cells.length, 0);
  assert.ok(p.degradations.some((d) => d.code === "uncorrelated-observations-excluded"));
});

test("projectionSources reports every source that contributed a cell", () => {
  const p = projectLayer(
    manifest({ transforms: [{ kind: "attribute", name: "draughtM" }, { kind: "aggregate", op: "count" }] }),
    input([
      withDraught("a", TERRESTRIAL, NOW - 30_000, 11.2),
      withDraught("b", SATELLITE, NOW - 20_000, 11.4),
    ]),
  );
  assert.deepEqual(projectionSources(p), ["ais-satellite", "ais-terrestrial"]);
  assert.equal(p.cells[0]?.value, 2);
});
