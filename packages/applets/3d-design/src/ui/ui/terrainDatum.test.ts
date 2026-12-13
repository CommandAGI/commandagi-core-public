// The Matrix's heights at its anchor, against a survey mark: the world's home height and the ground the viewer draws
// there are one height on one datum (docs/worlds-and-runs.md § heights and datums).
//
// The mark is NGS datasheet HT3383, MOUNT TAMALPAIS 2 RESET (https://geodesy.noaa.gov/api/nde/radial?lat=37.9235&lon=-122.5965&radius=2),
// 5 m from the anchor: NAD 83 37.9234712778 N, 122.5965699083 W; NAVD 88 orthometric height 785.2 m (VERTCON3);
// ellipsoid height 751.000 m; GEOID18 undulation N = -32.230 m (h = H + N). The two heights it gives differ by 2 m
// (751.000 + 32.230 = 783.23), so the checks allow 4 m.
//
// The viewer's layer runs as the viewport runs it (its selection loop, its tiles, its mesh grid); only the tile fetch is
// swapped for the USGS 3DEP service's own answer, which production fetches through the platform's door. Needs the
// network; without it the test is skipped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { DEP_PX, dep3Heights, dep3TileUrl } from "@commandagi/geo-core/ground-sources";
import { tileForGeodetic, type TileCoord } from "@commandagi/geo-core/terrain";
import { readFloatTiff } from "@commandagi/geo-core/tiff";
import { homeInRegion } from "./runFlights";
import { TerrainLayer, type TileHeights } from "./terrainLayer";

const MARK = { latDeg: 37.9234712778, lonDeg: -122.5965699083, orthometricM: 785.2, ellipsoidalM: 751.0, geoidUndulationM: -32.23 };
const MATRIX: GeoReference = { datum: "WGS84", origin: { latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 }, frame: "ENU", heightDatum: "orthometric", extentM: 4560 };
const root = new URL("../../../../../../", import.meta.url);
const homeOf = (world: string) => {
  const m = /home:\s*\{\s*lat:\s*([\d.-]+),\s*lon:\s*([\d.-]+),\s*alt_m:\s*([\d.-]+)/.exec(readFileSync(new URL(`working/home+user-commandagi+global/simulations/${world}/${world}.3d.tsx`, root), "utf8"));
  assert.ok(m, `${world} declares a home`);
  return { lat: Number(m![1]), lon: Number(m![2]), alt_m: Number(m![3]) };
};

const online = await fetch(dep3TileUrl({ z: 17, x: 20899, y: 50593 }), { signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false);

test("the shipped worlds' home height is the survey mark's height on NAVD 88, and in ellipsoid terms its height by GEOID18", () => {
  for (const world of ["iris-at-the-anchor", "aerosonde-at-the-anchor"]) {
    const home = homeOf(world);
    assert.ok(Math.abs(home.alt_m - MARK.orthometricM) < 4, `${world}: home ${home.alt_m} m against the mark's NAVD 88 ${MARK.orthometricM} m`);
    assert.ok(Math.abs(home.alt_m + MARK.geoidUndulationM - MARK.ellipsoidalM) < 4, `${world}: home as an ellipsoid height ${home.alt_m + MARK.geoidUndulationM} m against ${MARK.ellipsoidalM} m`);
  }
});

test("the ground the viewer draws at the anchor is the mark's height, and an aircraft at the world's home stands on it", { skip: !online && "needs the network (USGS 3DEP)" }, async () => {
  const host = { dataset: {} } as unknown as HTMLElement;
  const markTiles = new Set<string>();
  for (let z = 10; z <= 17; z++) {
    const t = tileForGeodetic({ ...MARK, heightM: 0 }, z);
    markTiles.add(`${z}/${t.x}/${t.y}`);
  }
  const fetchTile = async (t: TileCoord): Promise<TileHeights> => {
    // The view's other 200 tiles are far from the mark and slow to come from the service: they fail at once here.
    if (!markTiles.has(`${t.z}/${t.x}/${t.y}`)) throw new Error("not the mark's");
    const res = await fetch(dep3TileUrl(t));
    if (!res.ok) throw new Error(`3DEP ${t.z}/${t.x}/${t.y}: HTTP ${res.status}`);
    const data = dep3Heights(readFloatTiff(await res.arrayBuffer()));
    if (Array.prototype.some.call(data, (v: number) => !Number.isFinite(v))) throw new Error("no data");
    return { data, px: DEP_PX, edge: true, source: "3dep" };
  };
  const layer = new TerrainLayer(MATRIX, host, fetchTile, null, null);
  try {
    const home = homeOf("iris-at-the-anchor");
    const at = homeInRegion(home, MATRIX).enu;
    // A wide view, as the journey's first shot: 600 m out and 300 m up. The aircraft stands at home, on the ground.
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 1, 100_000);
    camera.up.set(0, 0, 1);
    camera.position.set(-600_000, -300_000, (at[2] + 300) * 1000);
    camera.lookAt(at[0] * 1000, at[1] * 1000, at[2] * 1000);
    camera.updateMatrixWorld();
    const drawn = () => layer.heightAt(MARK.latDeg, MARK.lonDeg, 17);
    const until = Date.now() + 90_000;
    for (let now = 1000; drawn() === undefined && Date.now() < until; now += 250) {
      layer.update(camera, now, []);
      await new Promise((r) => setTimeout(r, 250));
    }
    const ground = drawn();    assert.ok(ground !== undefined, `the ground at the mark is drawn from a zoom-17 tile: ${JSON.stringify(host.dataset.terrain ?? "").slice(0, 600)}`);
    assert.ok(Math.abs(ground! - MARK.orthometricM) < 4, `the drawn ground at the mark ${ground} m against NAVD 88 ${MARK.orthometricM} m`);
    const homeAboveGround = at[2] - layer.heightAt(home.lat, home.lon, 17)!;
    assert.ok(Math.abs(homeAboveGround) < 4, `the world's zero plane is ${homeAboveGround} m from the drawn ground`);
  } finally {
    layer.dispose();
  }
});
