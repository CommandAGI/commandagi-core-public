import assert from "node:assert/strict";
import { test } from "node:test";
import { SATELLITE, TERRESTRIAL, UNDECLARED } from "./fixtures.js";
import type { LayerManifest } from "./layer.js";
import { sceneAttribution, sceneDrawOrder, sceneLiveExceptions, sceneStreamRefs, type GeoScene } from "./scene.js";

const SOURCES = {
  [TERRESTRIAL.id]: TERRESTRIAL,
  [SATELLITE.id]: SATELLITE,
  [UNDECLARED.id]: UNDECLARED,
};

const LAYERS: Record<string, LayerManifest> = {
  vessels: {
    id: "vessels",
    streams: [
      { sourceId: TERRESTRIAL.id, integral: TERRESTRIAL.streams.integral, tail: TERRESTRIAL.streams.tail },
      { sourceId: SATELLITE.id, integral: SATELLITE.streams.integral, tail: SATELLITE.streams.tail },
    ],
    transforms: [{ kind: "latestPerEntity" }],
    currency: "live",
    render: { policyId: "symbol" },
  },
  berths: {
    id: "berths",
    streams: [{ sourceId: UNDECLARED.id, integral: UNDECLARED.streams.integral }],
    transforms: [],
    currency: "historical",
    render: { policyId: "fill" },
  },
  hidden: {
    id: "hidden",
    streams: [{ sourceId: SATELLITE.id, integral: "sources/other/x.jsonl" }],
    transforms: [],
    currency: "live",
    render: { policyId: "fill" },
  },
};

function scene(over: Partial<GeoScene> = {}): GeoScene {
  return {
    id: "s1",
    label: "Rotterdam approaches",
    view: { center: { lat: 51.95, lon: 4.14 }, zoom: 10, bearingDeg: 0, pitchDeg: 0 },
    layers: [
      { layerId: "berths", enabled: true, opacity: 0.6, z: 0 },
      { layerId: "vessels", enabled: true, opacity: 1, z: 10 },
      { layerId: "hidden", enabled: false, opacity: 1, z: 20 },
    ],
    annotationIds: ["n1"],
    alertIds: ["a1"],
    time: { kind: "live", trailingMs: 3_600_000 },
    objective: "watch for STS transfers outside the port limits",
    createdBy: "acct:user:jf",
    createdAt: 1_000,
    ...over,
  };
}

test("a scene is a RECIPE — it names ids and holds no values", () => {
  const s = scene();
  assert.equal((s as { cells?: unknown }).cells, undefined);
  assert.equal((s as { observations?: unknown }).observations, undefined);
  assert.deepEqual(s.annotationIds, ["n1"]);
  assert.deepEqual(s.alertIds, ["a1"]);
  // A live scene declares HOW MUCH history it shows, so it can be reproduced.
  assert.equal(s.time.kind === "live" && s.time.trailingMs, 3_600_000);
});

test("draw order is by z, and a disabled layer is not drawn", () => {
  assert.deepEqual(sceneDrawOrder(scene()).map((l) => l.layerId), ["berths", "vessels"]);
});

test("sceneStreamRefs collects every stream the scene reads, deduplicated", () => {
  const refs = sceneStreamRefs(scene(), LAYERS);
  assert.deepEqual(
    refs.map((r) => r.integral).sort(),
    [
      "sources/ais-satellite/positions.jsonl",
      "sources/ais-terrestrial/positions.jsonl",
      "sources/port-berths/occupancy.jsonl",
    ],
  );
  // The disabled layer's stream is NOT read.
  assert.ok(!refs.some((r) => r.integral === "sources/other/x.jsonl"));
});

test("a missing layer THROWS — rendering without it would show less than the scene claims", () => {
  assert.throws(() => sceneStreamRefs(scene(), { vessels: LAYERS.vessels! }), /which was not supplied/);
});

test("sceneAttribution credits the whole composition, stably ordered", () => {
  assert.deepEqual(sceneAttribution(scene(), LAYERS, SOURCES), [
    "Satellite AIS © Orbital Data Ltd",
    "© Terrestrial AIS Cooperative, CC BY 4.0",
  ]);
  // port-berths is CC0 and requires none — absence here is a licence fact, not a bug.
  assert.equal(sceneAttribution(scene(), LAYERS, SOURCES).length, 2);
});

test("a source whose licence terms are unknown makes the scene uncreditable, loudly", () => {
  assert.throws(
    () => sceneAttribution(scene(), LAYERS, { [TERRESTRIAL.id]: TERRESTRIAL }),
    /its licence terms are unknown and the frame cannot be credited/,
  );
});

test("sceneLiveExceptions names the layers that break a live badge, not just that one does", () => {
  const failing = sceneLiveExceptions(scene(), LAYERS, { vessels: { ok: false }, berths: { ok: true } });
  assert.deepEqual(failing, ["vessels"]);
  // A historical layer is not part of the live claim in the first place.
  assert.ok(!failing.includes("berths"));

  const clean = sceneLiveExceptions(scene(), LAYERS, { vessels: { ok: true } });
  assert.deepEqual(clean, []);

  // A scene showing a fixed window makes no live claim at all.
  const windowed = sceneLiveExceptions(
    scene({ time: { kind: "window", fromMs: 0, toMs: 1 } }),
    LAYERS,
    { vessels: { ok: false } },
  );
  assert.deepEqual(windowed, []);
});
