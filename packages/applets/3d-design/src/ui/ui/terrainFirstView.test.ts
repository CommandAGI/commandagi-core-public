// How fast the Matrix's first view is covered: the viewer's own layer (its selection, its slots, its loop) on a virtual
// clock, with each height tile taking as long as production's door takes from the PoP (docs/research/
// matrix-performance.md). A perf budget: it fails when a change to the slots or the loop makes the first view slower.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import type { TileCoord } from "@commandagi/geo-core/terrain";
import { MULTIPLEXED_CONNECTIONS, TOTAL_CONNECTIONS } from "./groundConnections";
import { TerrainLayer, type TileHeights } from "./terrainLayer";

const EAST_PEAK: GeoReference = { datum: "WGS84", origin: { latDeg: 37.92907, lonDeg: -122.577769, heightM: 0 }, frame: "ENU", heightDatum: "orthometric", extentM: 6359 };
const FLAT = new Float32Array(65 * 65).fill(700);

/** Virtual ms until the view's ground is all drawn from its own tiles, every tile answered after `latencyMs`. */
async function firstView(latencyMs: number, heights: number): Promise<{ ms: number; fetched: number; selectMs: number }> {
  const host = { dataset: {} as Record<string, string>, clientHeight: 800 } as unknown as HTMLElement;
  let now = 1000;
  const due: { at: number; resolve: () => void }[] = [];
  const fetchTile = (_t: TileCoord) =>
    new Promise<TileHeights>((resolve) => due.push({ at: now + latencyMs, resolve: () => resolve({ data: FLAT, px: 65, edge: true, source: "terrarium" }) }));
  const layer = new TerrainLayer(EAST_PEAK, host, fetchTile, null, null, { heights, photos: heights });
  try {
    // The site's East Peak view: 300 m up, heading 125°, pitch −24°, in a 1280 × 800 canvas.
    const camera = new THREE.PerspectiveCamera(45, 1280 / 800, 1, 1e9);
    camera.up.set(0, 0, 1);
    camera.position.set(0, 0, 1000 * 1000);
    const h = (125 * Math.PI) / 180, p = (-24 * Math.PI) / 180;
    camera.lookAt(Math.sin(h) * Math.cos(p) * 1e6, Math.cos(h) * Math.cos(p) * 1e6, 1000 * 1000 + Math.sin(p) * 1e6);
    camera.updateMatrixWorld();
    let selectMs = 0;
    for (const start = now; now - start < 120_000; now += 16) {
      for (let i = due.length - 1; i >= 0; i--) if (due[i]!.at <= now) due.splice(i, 1)[0]!.resolve();
      await new Promise((r) => setImmediate(r));
      const t0 = performance.now();
      layer.update(camera, now);
      selectMs = Math.max(selectMs, performance.now() - t0);
      const s = JSON.parse(host.dataset.terrain ?? "null");
      if (s && s.covered && s.loading === 0 && s.drawn > 0 && s.loaded >= s.selected) return { ms: now - start, fetched: s.fetched, selectMs };
    }
    throw new Error(`not covered in 120 s: ${host.dataset.terrain?.slice(0, 300)}`);
  } finally {
    layer.dispose();
  }
}

// Before 2026-11-13 (six at a time, a selection every 200 ms) this view took 10.2 s of the clock; after, 1.2 s.
test("the first view is covered within its budget from the PoP (60 ms a tile) over HTTP/2, and faster than on six connections", async () => {
  const multiplexed = await firstView(60, MULTIPLEXED_CONNECTIONS);
  const six = await firstView(60, TOTAL_CONNECTIONS + 1);
  assert.ok(multiplexed.fetched > 200, `the view asked ${multiplexed.fetched} tiles`);
  assert.ok(multiplexed.ms <= 2_000, `over HTTP/2 the first view took ${multiplexed.ms} ms of the clock (budget 2 s)`);
  console.log(`first view: HTTP/2 ${multiplexed.ms} ms, six ${six.ms} ms of the clock; the longest update ${multiplexed.selectMs.toFixed(1)} ms of this machine`);
  assert.ok(multiplexed.ms < six.ms * 0.6, `HTTP/2 ${multiplexed.ms} ms against six connections ${six.ms} ms`);
});
