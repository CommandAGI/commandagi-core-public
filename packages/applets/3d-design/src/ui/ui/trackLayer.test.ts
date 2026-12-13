// A paused replay keeps drawing each recorded track at the paused time (docs/next/matrix-ride.md). Two aircraft of
// adsb.lol's real Hong Kong recording of 2026-11-07, 14:08 to 14:11 UTC, are replayed while the live door answers for
// the same aircraft (an icao24 flies in the recording and in the live feed alike): the layer was polled before the replay
// was picked, and its pruning of live fixes older than ten minutes took the recorded fixes with it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { motionPolicy, tracksOfObservations, type KinematicFix } from "@commandagi/geo-core/kinematics";
import { decodeIntegral } from "@commandagi/geo-core/stream";
import { TrackLayer, type TracksAnswer } from "./trackLayer";

const RECORDING = readFileSync(
  fileURLToPath(new URL("../../../../worldview/src/fixtures/adsblol-hong-kong-2026-11-07-1408-1411.jsonl", import.meta.url)),
  "utf8",
);
const ORIGIN = { latDeg: 22.29, lonDeg: 114.17, heightM: 0 };
const geo = { datum: "WGS84", origin: ORIGIN, axes: "ENU" } as unknown as GeoReference;
const tracks = tracksOfObservations(decodeIntegral(RECORDING).flatMap((f) => f.observations));

function viewer(answer: () => TracksAnswer) {
  const g = globalThis as Record<string, unknown>;
  const had = "document" in g, previous = g.document;
  g.document = { createElement: () => ({ style: {}, className: "", textContent: "", remove: () => undefined }) };
  const host = { appendChild: () => undefined, dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const layer = new TrackLayer(geo, host, () => 0, async () => answer());
  const camera = new THREE.PerspectiveCamera(40, 1, 1_000, 1e9);
  camera.position.set(0, 0, 20e6);
  camera.updateMatrixWorld();
  let frame = 0;
  return {
    layer,
    draw: async () => {
      layer.update(camera, (frame += 10_000));
      await new Promise((r) => setTimeout(r, 20));
      layer.update(camera, (frame += 10_000));
    },
    close: () => {
      layer.dispose();
      if (had) g.document = previous;
      else delete g.document;
    },
  };
}

/** The newest fix of a live feed for the recorded aircraft: it flies today too. */
const liveAnswer = (): TracksAnswer => ({
  now: Date.now(),
  layers: [{
    layerId: "adsb", sourceId: "adsb-lol", kind: "aircraft", availability: "live", mayServe: true, mustDisplay: "", attribution: null,
    policy: motionPolicy("aircraft", 10_000),
    tracks: tracks.map((t) => ({
      id: t.id,
      fixes: [{ ...(t.fixes[0] as KinematicFix), at: Date.now() - 4_000, observationId: `live-${t.id}` }, { ...(t.fixes[0] as KinematicFix), at: Date.now() - 14 * 60_000, observationId: `old-${t.id}` }],
    })),
  }],
});

test("a paused replay draws each recorded aircraft at its interpolated place, though the same aircraft fly in the live feed", async () => {
  const v = viewer(liveAnswer);
  try {
    // The live feed is polled first, as a world open for a while has done.
    await v.draw();
    const at = Date.UTC(2026, 10, 7, 14, 9, 35);
    v.layer.showReplay({ integral: RECORDING, kind: "aircraft", at });
    // Frames pass with the replay paused, and a second live poll lands in between (the poll is every 5 s or more).
    for (let i = 0; i < 4; i++) await v.draw();
    (v.layer as unknown as { nextPollAt: number }).nextPollAt = 0;
    for (let i = 0; i < 4; i++) await v.draw();

    for (const t of tracks) {
      const sorted = [...t.fixes].sort((x, y) => x.at - y.at);
      const j = sorted.findIndex((f) => f.at > at);
      assert.ok(j > 0, `premise: ${t.id} has fixes on both sides of the paused time`);
      const a = sorted[j - 1]!, b = sorted[j]!;
      assert.ok(b.at - a.at <= 60_000, `premise: ${t.id}'s fixes round the instant are close (${b.at - a.at} ms)`);
      const sub = v.layer.subject(t.id);
      assert.ok(sub, `${t.id} is drawn at the paused time`);
      assert.equal(sub.timing, "recorded");
      const f = (at - a.at) / (b.at - a.at);
      const want = geodeticToEnu({ latDeg: a.latDeg + (b.latDeg - a.latDeg) * f, lonDeg: a.lonDeg + (b.lonDeg - a.lonDeg) * f, heightM: 0 }, ORIGIN);
      // Great-circle against straight-line interpolation differ by centimetres over a few hundred metres.
      assert.ok(Math.hypot(sub.enu[0] - want[0], sub.enu[1] - want[1]) < 5, `${t.id} stands within 5 m of its recorded line`);
    }
  } finally {
    v.close();
  }
});
