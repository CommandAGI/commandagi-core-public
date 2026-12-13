// The Matrix's status bar says what the viewer holds, at the site's East Peak camera (300 m over the summit, heading
// 125°, pitch −24°): the viewer's own terrain layer streams a known ground (a cone of 784 m at the summit, falling 12 m
// in 100) dressed with dated photos, and the bar's place, ground height, camera height, scale, imagery date and credits
// are checked against that ground and against the layer's own record (`data-terrain`), then read off the drawn bar.
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import * as THREE from "three";
import { enuToGeodetic, geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { imageryProvenance, imagerySourceForTile, tileLonLatBounds } from "@commandagi/geo-core/ground-sources";
import type { TileCoord } from "@commandagi/geo-core/terrain";
import "../../messages";
import { TerrainLayer, type TileHeights } from "./terrainLayer";
import { heightLabel, matrixStatus, roundScale, type MatrixStatus } from "./matrixStatus";
const FMT = { locale: "en", timeZone: "UTC" };

(globalThis as { React?: typeof React }).React = React;
// jsdom stands in for the page the bar is drawn in; react-dom reads `document` when it loads.
const dom = new JSDOM(`<!doctype html><body></body>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
const { createRoot } = await import("react-dom/client");
const { MatrixStatusBar } = await import("./MatrixStatusBar");

const SUMMIT = { latDeg: 37.92907, lonDeg: -122.577769, heightM: 0 };
const EAST_PEAK: GeoReference = { datum: "WGS84", origin: SUMMIT, frame: "ENU", heightDatum: "orthometric", extentM: 6359 };
const PEAK_M = 784, FALL = 0.12;
/** The known ground: a cone on the summit. */
const cone = (latDeg: number, lonDeg: number) => {
  const [e, n] = geodeticToEnu({ latDeg, lonDeg, heightM: 0 }, SUMMIT);
  return Math.max(0, PEAK_M - FALL * Math.hypot(e, n));
};
/** Two flights: a photo of an even column is of 2022, of an odd one of 2020, so the view mixes dates. */
const dateOf = (t: TileCoord) => (t.x % 2 ? "2020-06-03" : "2022-05-19");

const PX = 65;
async function fetchTile(t: TileCoord): Promise<TileHeights> {
  const [w, s, e, n] = tileLonLatBounds(t);
  const data = new Float32Array(PX * PX);
  for (let j = 0; j < PX; j++) for (let i = 0; i < PX; i++) data[j * PX + i] = cone(n + ((s - n) * j) / (PX - 1), w + ((e - w) * i) / (PX - 1));
  return { data, px: PX, edge: true, source: "terrarium" };
}
async function fetchImagery(t: TileCoord): Promise<THREE.Texture> {
  const texture = new THREE.Texture();
  texture.userData.provenance = imageryProvenance(imagerySourceForTile(t), { date: dateOf(t) });
  return texture;
}

test("at East Peak the status bar's values are the viewer's own: the ground under the view's centre, the camera, the scale, the photo's date and every credit", async () => {
  const host = { dataset: {} as Record<string, string>, clientHeight: 800 } as unknown as HTMLElement;
  const layer = new TerrainLayer(EAST_PEAK, host, fetchTile, fetchImagery, null, { heights: 16, photos: 14 });
  try {
    const eyeM = PEAK_M + 300;
    const camera = new THREE.PerspectiveCamera(45, 1280 / 800, 1, 1e9);
    camera.up.set(0, 0, 1);
    camera.position.set(0, 0, eyeM * 1000);
    const h = (125 * Math.PI) / 180, p = (-24 * Math.PI) / 180;
    const ray = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), Math.sin(p)] as const;
    camera.lookAt(ray[0] * 1e6, ray[1] * 1e6, eyeM * 1000 + ray[2] * 1e6);
    camera.updateMatrixWorld();
    let stats: { covered: boolean; loading: number; imagery: { bare: number; pending: number; draped: number; by: { source: string; licence: string; attribution: string; date?: string }[]; dates: { mixed: boolean } } } | null = null;
    for (let now = 1000; now < 120_000; now += 50) {
      await new Promise((r) => setImmediate(r));
      layer.update(camera, now);
      stats = JSON.parse(host.dataset.terrain ?? "null");
      if (stats && stats.covered && stats.loading === 0 && stats.imagery.bare === 0 && stats.imagery.pending === 0) break;
    }
    assert.ok(stats && stats.covered && stats.imagery.pending === 0, `the view settled: ${host.dataset.terrain?.slice(0, 300)}`);

    const imagery = layer.imageryCredits();
    const status = matrixStatus({
      geo: EAST_PEAK,
      eye: [0, 0, eyeM],
      ray,
      at: "centre",
      vfovRad: (45 * Math.PI) / 180,
      viewPx: 800,
      heightAt: (lat, lon) => layer.heightAt(lat, lon),
      imageryAt: (lat, lon) => layer.imageryAt(lat, lon),
      imageryMixed: imagery.mixed,
      credits: imagery.by.map((r) => ({ layer: "imagery", source: r.source, licence: r.licence, attribution: r.attribution, ...(r.date ? { date: r.date } : {}) })),
      logos: imagery.logos,
      reality: "live",
    });

    // The point is on the known ground, where the centre ray meets it: 300 m over the cone's slope at 24° down, 923 m out.
    assert.ok(status.point, "the centre ray meets the ground");
    const { latDeg, lonDeg, groundM } = status.point!;
    assert.ok(Math.abs(groundM - cone(latDeg, lonDeg)) < 0.5, `ground ${groundM} m against the cone's ${cone(latDeg, lonDeg)} m`);
    assert.ok(Math.abs(groundM - layer.heightAt(latDeg, lonDeg)!) < 1e-6, "the ground is the layer's own heightAt");
    const at = geodeticToEnu({ latDeg, lonDeg, heightM: groundM }, SUMMIT);
    const d = Math.hypot(at[0], at[1], at[2] - eyeM);
    const expected = 300 / (Math.tan(-p) - FALL) / Math.cos(p);
    assert.ok(Math.abs(d - expected) < 5, `the point is ${d.toFixed(1)} m along the ray (the cone's geometry says ${expected.toFixed(1)} m)`);
    const bearing = ((Math.atan2(at[0], at[1]) * 180) / Math.PI + 360) % 360;
    assert.ok(Math.abs(bearing - 125) < 0.5, `the point bears ${bearing.toFixed(2)}° from the camera`);

    // The camera's height is the eye's, over the same datum as the ground.
    assert.ok(Math.abs(status.cameraM - enuToGeodetic([0, 0, eyeM], SUMMIT).heightM) < 1e-6);
    assert.ok(Math.abs(status.cameraM - eyeM) < 0.01, `camera ${status.cameraM} m`);

    // The scale bar is a round length at the point's metres per pixel.
    const mpp = (d * 2 * Math.tan((45 * Math.PI) / 360)) / 800;
    assert.deepEqual(status.scale, roundScale(mpp));
    assert.ok(Math.abs(status.scale.metres / status.scale.px - mpp) / mpp < 0.02, `the bar is ${status.scale.px} px for ${status.scale.metres} m at ${mpp.toFixed(3)} m/px`);

    // The photo drawn at the point: its date is one the layer's record names, and the record's mix is the bar's.
    const worn = layer.imageryAt(latDeg, lonDeg);
    assert.ok(worn?.date && status.imagery?.date === worn.date, `the bar's date ${status.imagery?.date}, the worn photo's ${worn?.date}`);
    assert.ok(stats!.imagery.by.some((r) => r.date === status.imagery!.date && r.source === status.imagery!.source), "the date is in the layer's data-terrain");
    assert.equal(status.imageryMixed, stats!.imagery.dates.mixed);
    assert.equal(status.imageryMixed, true, "two flights are drawn");
    // Every credit is the record's, each source and date once.
    assert.deepEqual(
      status.credits.map((c) => [c.source, c.licence, c.attribution, c.date]),
      stats!.imagery.by.map((r) => [r.source, r.licence, r.attribution, r.date]),
    );

    // The drawn bar shows those values, and holds them as data-status.
    const shown = drawBar(status);
    assert.equal(shown.querySelector(".viewport-status-reality")!.textContent, "Live");
    assert.equal(shown.querySelector(".viewport-status-ground")!.textContent, `Ground ${heightLabel(groundM, FMT)}`);
    assert.equal(shown.querySelector(".viewport-status-camera")!.textContent, `Camera ${heightLabel(status.cameraM, FMT)}`);
    assert.equal(shown.querySelector(".viewport-status-imagery")!.textContent, `Imagery ${status.imagery!.date}`);
    assert.match(shown.querySelector(".viewport-status-place")!.textContent!, /^37\.\d{5}° N, 122\.\d{5}° W$/);
    for (const c of stats!.imagery.by) assert.ok(shown.querySelector(".viewport-status-credit")!.textContent!.includes(c.attribution), `the credit names ${c.source}`);
    assert.deepEqual(JSON.parse(shown.dataset.status!), JSON.parse(JSON.stringify(status)));
  } finally {
    layer.dispose();
  }
});

/** The bar drawn in a 1280 px view, and a copy of it kept after it unmounts (its timer stops). */
function drawBar(status: MatrixStatus): HTMLElement {
  const view = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(view);
  const root = createRoot(view);
  flushSync(() => root.render(createElement(MatrixStatusBar, { read: () => status })));
  const bar = view.querySelector<HTMLElement>(".viewport-status-bar")!.cloneNode(true) as HTMLElement;
  root.unmount();
  return bar;
}
