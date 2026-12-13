// The track replay, end to end below the browser (docs/worlds-and-runs.md § the Matrix's live tracks): a recording beside
// the document is picked at a time through the operation an agent calls (`runTrackReplay`, which the shell's
// `world.replay_tracks` command reaches), the store holds it, and the viewer's own TrackLayer, fed as the viewport feeds
// it (`showReplay` on every change of the store's `trackReplay`), stands each vessel where the recorded rows put it at
// that instant. Where each vessel should stand is computed here from the CSV rows alone (the fix at the instant, or the
// straight line between the two fixes around it), not by the code under test.
//
// The recording is the real Golden Gate slice of NOAA's AIS archive for 2025-06-11, written to a channel by the archive
// import (scripts/workbench/matrix-ais-archive.mjs) as for a day's file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { useStore } from "./document";
import { TrackLayer } from "../ui/trackLayer";
import { runTrackReplay, type TrackSource } from "../model/trackReplayCommand";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const SLICE = path.join(root, "packages/applets/worldview/src/fixtures/marinecadastre-ais-2025-06-11-golden-gate.csv");
// The published day file's sha256 (ais-2025-06-11.csv.zst, read 2026-11-06).
const DAY_DIGEST = "sha256:2acf7db69afba25f53024e3eaaceeb76916273a7d06c0de96997a2cc559a5b05";
const ORIGIN = { latDeg: 37.82, lonDeg: -122.49, heightM: 0 };
const BRACKET_MS = 10 * 60_000; // the vessel motion policy's bracket (geo-core kinematics)
const T1910 = Date.UTC(2025, 5, 11, 19, 10, 0);
const T1905 = Date.UTC(2025, 5, 11, 19, 5, 0);

interface Row { mmsi: string; t: number; lat: number; lon: number }

/** Where each vessel stands at `at` by the rows alone: the fix itself, or the line between the fixes around it. */
function expectedAt(rows: Row[], at: number): Map<string, { lat: number; lon: number }> {
  const out = new Map<string, { lat: number; lon: number }>();
  const byVessel = new Map<string, Row[]>();
  for (const r of rows) byVessel.set(r.mmsi, [...(byVessel.get(r.mmsi) ?? []), r]);
  for (const [mmsi, rs] of byVessel) {
    rs.sort((a, b) => a.t - b.t);
    const a = [...rs].reverse().find((r) => r.t <= at);
    const b = rs.find((r) => r.t > at);
    if (a && a.t === at) out.set(mmsi, a);
    else if (a && b && b.t - a.t <= BRACKET_MS) {
      const f = (at - a.t) / (b.t - a.t);
      out.set(mmsi, { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
    }
  }
  return out;
}

/** The viewer: a TrackLayer over a host element with no DOM behind it, fed from the store as the viewport feeds it. */
function viewer() {
  const created: Record<string, unknown>[] = [];
  const g = globalThis as Record<string, unknown>;
  const hadDocument = "document" in g;
  const previous = g.document;
  g.document = { createElement: () => { const el = { style: {}, className: "", textContent: "", remove: () => undefined }; created.push(el); return el; } };
  const host = { appendChild: () => undefined, dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const geo = { datum: "WGS84", origin: ORIGIN, axes: "ENU" } as unknown as GeoReference;
  // No live door: the replay is the only source of tracks.
  const layer = new TrackLayer(geo, host, () => 0, async () => ({ now: Date.now(), layers: [] }));
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.trackReplay !== prev.trackReplay) layer.showReplay(s.trackReplay);
  });
  const camera = new THREE.PerspectiveCamera(40, 1, 1_000, 1e9);
  camera.position.set(0, 0, 20e6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  let frame = 0;
  return {
    layer,
    /** One frame of the viewport's loop; → what the layer wrote on the host for the journeys. */
    draw: () => { layer.update(camera, (frame += 10_000)); return JSON.parse(host.dataset.tracks ?? "null"); },
    close: () => {
      unsubscribe();
      layer.dispose?.();
      if (hadDocument) g.document = previous;
      else delete g.document;
    },
  };
}

test("an agent's replay_tracks picks a recording and a time, and the viewer stands every vessel where the rows put it", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "commandagi-track-replay-"));
  const before = useStore.getState();
  const v = viewer();
  try {
    // The recording beside the document: the import writes the channel as it does for a day's file.
    const imp = spawnSync(process.execPath, ["--import", "tsx", "scripts/workbench/matrix-ais-archive.mjs", "--day", "2025-06-11",
      "--box", "37.78,-122.56,37.86,-122.42", "--from", "19:00", "--to", "19:20", "--out", path.join(dir, "noaa-ais-archive.jsonl"),
      "--file", SLICE, "--digest", DAY_DIGEST], { cwd: root, encoding: "utf8" });
    assert.equal(imp.status, 0, imp.stderr);
    // A file that is no track stream sits beside it; and the host reads only what is in the folder.
    await writeFile(path.join(dir, "notes.jsonl"), '{"hello":"world"}\n');
    const source: TrackSource = {
      tracks: async () => (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).map((id) => ({ id, label: id })),
      readTrack: async (id) => readFile(path.join(dir, id), "utf8").catch(() => null),
    };
    const rows: Row[] = (await readFile(SLICE, "utf8")).split(/\r?\n/).slice(1).filter(Boolean).map((l) => {
      const f = l.split(",");
      return { mmsi: f[0]!, t: Date.parse(`${f[1]!.replace(" ", "T")}Z`), lon: Number(f[2]), lat: Number(f[3]) };
    });

    // Pick the recording at 19:10 through the operation.
    const answer = await runTrackReplay(useStore, source, { recording: "noaa-ais-archive.jsonl", at: "2025-06-11T19:10:00Z" });
    assert.ok(answer.replaying);
    assert.equal(answer.replaying.kind, "vessel");
    assert.equal(answer.replaying.sourceId, "noaa-ais-archive");
    assert.equal(answer.replaying.tracks, 25);
    assert.equal(answer.replaying.at, "2025-06-11T19:10:00.000Z");
    assert.ok(answer.replaying.start >= "2025-06-11T19:00:00" && answer.replaying.end <= "2025-06-11T19:20:01", "the span is the recorded window");
    assert.equal(useStore.getState().trackReplay?.at, T1910);

    // The viewer shows that frame: every vessel with a fix on each side stands where the rows put it.
    const check = (at: number) => {
      const drawn = v.draw();
      assert.equal(drawn.clock, at, "the viewer's clock is the replay's instant");
      assert.equal(drawn.replay.sourceId, "noaa-ais-archive");
      const expected = expectedAt(rows, at);
      assert.ok(expected.size >= 15, `premise: most vessels have a fix on each side of the instant (${expected.size})`);
      // A vessel past its newest fix is dead-reckoned and drawn translucent (its own policy: 5 min full, gone by 15); the
      // vessels with a fix on each side are the observed and interpolated ones, and every one of them is drawn.
      assert.equal(drawn.marks.observed + drawn.marks.interpolated, expected.size, "each vessel with a fix on each side is drawn on its fixes");
      assert.equal(drawn.drawn, expected.size + drawn.marks.extrapolated, "the rest are extrapolations and say so");
      let worst = 0;
      const moved: Record<string, [number, number]> = {};
      for (const [mmsi, want] of expected) {
        const sub = ids(v.layer).flatMap((id) => v.layer.subject(id) ?? []).find((s) => s.id.endsWith(mmsi));
        assert.ok(sub, `vessel ${mmsi} is drawn`);
        const wantEnu = geodeticToEnu({ latDeg: want.lat, lonDeg: want.lon, heightM: 0 }, ORIGIN);
        const off = Math.hypot(sub.enu[0] - wantEnu[0], sub.enu[1] - wantEnu[1]);
        worst = Math.max(worst, off);
        moved[mmsi] = [sub.enu[0], sub.enu[1]];
      }
      assert.ok(worst < 10, `every vessel stands within 10 m of its recorded place (worst ${worst.toFixed(1)} m)`);
      return moved;
    };
    const at1910 = check(T1910);

    // Seek: the same recording at 19:05 draws the vessels where they stood then; a vessel that moved is elsewhere.
    await runTrackReplay(useStore, source, { at: "2025-06-11T19:05:00Z" });
    assert.equal(useStore.getState().trackReplay?.at, T1905);
    const at1905 = check(T1905);
    const shifted = Object.keys(at1905).filter((m) => at1910[m] && Math.hypot(at1910[m][0] - at1905[m]![0], at1910[m][1] - at1905[m]![1]) > 100);
    assert.ok(shifted.length >= 1, "a vessel that moved in five minutes is drawn in another place");

    // An instant outside the recording is held at its edge, never beyond.
    await runTrackReplay(useStore, source, { at: "2030-01-01T00:00:00Z" });
    assert.equal(useStore.getState().trackReplay?.at, useStore.getState().trackReplay?.end);

    // What is no recording is refused with a sentence, and the replay shown stays.
    await assert.rejects(runTrackReplay(useStore, source, { recording: "notes.jsonl" }), /notes\.jsonl: not a recorded source stream|notes\.jsonl: it holds no/);
    await assert.rejects(runTrackReplay(useStore, source, { recording: "gone.jsonl" }), /no recording gone\.jsonl beside the document \(files: noaa-ais-archive\.jsonl, notes\.jsonl\)/);
    await assert.rejects(runTrackReplay(useStore, source, { at: "yesterday" }), /not an instant/);
    assert.equal(useStore.getState().trackReplay?.path, "noaa-ais-archive.jsonl");

    // End: the tracks return to real time and nothing recorded is drawn.
    assert.deepEqual(await runTrackReplay(useStore, source, { end: true }), { replaying: null });
    const after = v.draw();
    assert.equal(after.replay, null);
    assert.equal(after.drawn, 0);
  } finally {
    v.close();
    useStore.setState(before, true);
    await rm(dir, { recursive: true, force: true });
  }
});

/** The ids of the tracks the layer holds, from the group's meshes. */
function ids(layer: TrackLayer): string[] {
  return layer.group.children.map((c) => String(c.userData.track));
}
