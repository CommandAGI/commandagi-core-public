// The streamed ground, flown: a camera path 20 km from Mt Tamalpais always has ground under its view, the tile count
// stays bounded, hovering at a threshold changes nothing, and a robot that drives out of its frame is handed to the
// next one with its position unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { enuToGeodetic, geodeticToEnu, tangentPlaneTilt, type Enu } from "./geodesy.js";
import { tileExtentM, tileForGeodetic } from "./terrain.js";
import {
  PHYSICS_ZOOM,
  STREAM_DEFAULTS,
  drawableTiles,
  frameAt,
  frameHandoff,
  frustumGroundPoints,
  isWithin,
  reframe,
  regionFrameAt,
  selectTerrainTiles,
  tileFitsFrame,
  tileKey,
  tilesNear,
  uncoveredPoints,
  type StreamCamera,
  type TileSelection,
} from "./terrain-stream.js";

const TAMALPAIS = { latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 };

/** A camera at `p` (m) looking along `heading` (radians from east) and `pitch` below the horizon. */
function camera(p: Enu, heading: number, pitch: number): StreamCamera {
  return {
    position: p,
    forward: [Math.cos(heading) * Math.cos(pitch), Math.sin(heading) * Math.cos(pitch), -Math.sin(pitch)],
    fovRad: (45 * Math.PI) / 180,
    aspect: 16 / 9,
  };
}

/** The flight: 20 km from the anchor, out to the north-east and turning, at 1.5 km then down to 400 m, in 100 m steps. */
function flight(): StreamCamera[] {
  const out: StreamCamera[] = [];
  const steps = 200;
  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    const heading = 0.3 + 1.2 * s;
    const x = 20_000 * s * Math.cos(0.3 + 0.6 * s), y = 20_000 * s * Math.sin(0.3 + 0.6 * s);
    const z = 1500 - 1100 * s;
    out.push(camera([x, y, z], heading, 0.35 - 0.1 * s));
  }
  return out;
}

/** A loader that fetches `perStep` tiles each step in the selection's order and keeps what it fetched. */
function loader(perStep: number) {
  const loaded = new Set<string>();
  return {
    loaded,
    step(sel: TileSelection) {
      let n = 0;
      for (const t of sel.tiles) {
        // The coarse ancestors first: a fine tile drawn before its root would leave holes beside it.
        for (let a = { ...t }, chain = [] as string[]; ; ) {
          chain.unshift(tileKey(a));
          if (a.z === STREAM_DEFAULTS.minZoom) {
            for (const k of chain) if (!loaded.has(k) && n < perStep) (loaded.add(k), n++);
            break;
          }
          a = { z: a.z - 1, x: Math.floor(a.x / 2), y: Math.floor(a.y / 2) };
        }
        if (n >= perStep) break;
      }
    },
  };
}

test("a camera flown 20 km from Mt Tamalpais always has ground under its view, with a bounded tile count", () => {
  const path = flight();
  const ends = [path[0]!.position, path.at(-1)!.position];
  assert.ok(Math.hypot(ends[1]![0] - ends[0]![0], ends[1]![1] - ends[0]![1]) >= 19_999, "the path is 20 km long");
  const load = loader(12);
  let previous: TileSelection | null = null;
  let most = 0, finest = 0;
  // The first view waits for its roots, as the viewer does before it draws.
  previous = selectTerrainTiles(TAMALPAIS, [path[0]!], [], null);
  for (let i = 0; i < 8; i++) load.step(previous);
  for (const cam of path) {
    const sel: TileSelection = selectTerrainTiles(TAMALPAIS, [cam], [], previous);
    load.step(sel);
    most = Math.max(most, sel.tiles.length);
    finest = Math.max(finest, ...sel.tiles.map((t) => t.z));
    assert.ok(sel.tiles.length <= STREAM_DEFAULTS.maxTiles, `tiles held: ${sel.tiles.length}`);
    assert.ok(sel.tiles.every((t) => t.z >= 10 && t.z <= 15), "zooms 10 to 15 only");
    const drawn = drawableTiles(sel.tiles, (k) => load.loaded.has(k), load.loaded);
    const ground = frustumGroundPoints(cam, STREAM_DEFAULTS.rangeM, 11);
    assert.ok(ground.length > 0, "the camera looks at the ground");
    const holes = uncoveredPoints(TAMALPAIS, ground, drawn);
    assert.deepEqual(holes, [], `ground under the view at ${cam.position.map(Math.round)}`);
    // The drawn set never doubles a tile: no drawn tile lies inside another.
    for (const a of drawn) for (const b of drawn) if (a !== b) assert.ok(!isWithin(a, b), `${tileKey(a)} inside ${tileKey(b)}`);
    previous = sel;
  }
  assert.ok(most >= 30, `the selection refines (most tiles: ${most})`);
  assert.equal(finest, 15, "the ground under a low camera reaches zoom 15");
});

test("detail follows distance and the centre of the view", () => {
  const cam = camera([0, 0, 600], 0, 0.3);
  const sel = selectTerrainTiles(TAMALPAIS, [cam], [], null);
  const under = tileForGeodetic(enuToGeodetic([0, 0, 0], TAMALPAIS), 15);
  const finestUnder = sel.tiles.find((t) => tileKey(tileForGeodetic(enuToGeodetic([0, 0, 0], TAMALPAIS), t.z)) === tileKey(t));
  assert.ok(finestUnder && finestUnder.z >= 14, `the ground under the camera is fine: ${finestUnder && tileKey(finestUnder)} (z15 is ${tileKey(under)})`);
  const zoomAt = (p: Enu) => sel.tiles.find((t) => tileKey(tileForGeodetic(enuToGeodetic(p, TAMALPAIS), t.z)) === tileKey(t))!.z;
  // 8 km ahead (in view) against 8 km behind (out of view): the same distance, more detail where the camera looks.
  assert.ok(zoomAt([8000, 0, 0]) > zoomAt([-8000, 0, 0]), `ahead ${zoomAt([8000, 0, 0])}, behind ${zoomAt([-8000, 0, 0])}`);
  assert.ok(zoomAt([30_000, 0, 0]) < zoomAt([3000, 0, 0]), "coarser far away");
});

test("a close-up camera gets zoom 16 and 17 near it within the default budget; a high, wide view still covers its range", () => {
  // The viewer's options: maxZoom 17 and the default 192 tiles over the default 40 km range. Spent level by level, the
  // budget went to zoom 15 round the whole range and the ground under a 150 m camera stayed at zoom 15.
  const options = { maxZoom: 17 };
  const near = camera([0, 0, 150], 0.5, (20 * Math.PI) / 180);
  const sel = selectTerrainTiles(TAMALPAIS, [near], [], null, options);
  assert.ok(sel.tiles.length <= STREAM_DEFAULTS.maxTiles, `tiles held: ${sel.tiles.length}`);
  const zoomAt = (s: TileSelection, p: Enu) => s.tiles.find((t) => tileKey(tileForGeodetic(enuToGeodetic(p, TAMALPAIS), t.z)) === tileKey(t))?.z;
  // Where the view's axis meets the ground (about 410 m ahead), and the ground under the camera.
  const ahead = 150 / Math.tan((20 * Math.PI) / 180);
  assert.equal(zoomAt(sel, [ahead * Math.cos(0.5), ahead * Math.sin(0.5), 0]), 17, "the ground the camera looks at is zoom 17");
  assert.equal(zoomAt(sel, [0, 0, 0]), 17, "the ground under the camera is zoom 17");
  // The far ground is still drawn, coarser: the budget is shared, not spent near alone.
  assert.ok((zoomAt(sel, [20_000, 0, 0]) ?? 99) <= 13, "far ground is coarse");
  for (const cam of [near, camera([0, 0, 3000], 0.5, 0.2), camera([0, 0, 8000], 0.5, 0.15)]) {
    const s = selectTerrainTiles(TAMALPAIS, [cam], [], null, options);
    assert.ok(s.tiles.length <= STREAM_DEFAULTS.maxTiles, `tiles held: ${s.tiles.length}`);
    const ground = frustumGroundPoints(cam, STREAM_DEFAULTS.rangeM, 15);
    assert.ok(ground.length > 0, "the camera looks at the ground");
    assert.deepEqual(uncoveredPoints(TAMALPAIS, ground, s.tiles), [], `the view from ${cam.position[2]} m has ground to its range`);
  }
});

test("hysteresis: a camera that hovers at a threshold does not change the tiles", () => {
  // Find an altitude where a small climb changes a fresh selection, then hover across it with the previous selection.
  const at = (z: number) => camera([0, 0, z], 0.5, 0.4);
  const keys = (s: TileSelection) => s.tiles.map(tileKey).sort().join(" ");
  let z0 = 0;
  for (let z = 300; z < 4000; z += 5)
    if (keys(selectTerrainTiles(TAMALPAIS, [at(z)], [], null)) !== keys(selectTerrainTiles(TAMALPAIS, [at(z + 5)], [], null))) {
      z0 = z;
      break;
    }
  assert.ok(z0 > 0, "some climb changes a fresh selection");
  let sel = selectTerrainTiles(TAMALPAIS, [at(z0)], [], null);
  const first = keys(sel);
  for (let i = 0; i < 20; i++) {
    sel = selectTerrainTiles(TAMALPAIS, [at(i % 2 ? z0 + 5 : z0)], [], sel);
    assert.equal(keys(sel), first, `hover ${i} changed the tiles`);
  }
  // A real climb still changes them.
  const high = selectTerrainTiles(TAMALPAIS, [at(z0 * 3)], [], sel);
  assert.notEqual(keys(high), first);
});

test("a robot gets the finest ground where it stands, and a camera far away does not starve it", () => {
  const robot: Enu = [2000, -1000, 400];
  const cam = camera([-15_000, 0, 3000], Math.PI, 0.3);
  const sel = selectTerrainTiles(TAMALPAIS, [cam], [robot], null);
  const under = sel.tiles.find((t) => tileKey(tileForGeodetic(enuToGeodetic(robot, TAMALPAIS), t.z)) === tileKey(t));
  assert.equal(under?.z, 15, `the robot stands on a zoom-15 tile: ${under && tileKey(under)}`);
});

test("physics tiles are zoom 15 where the robot stands, each inside its frame's 1 mrad tolerance", () => {
  const frame = regionFrameAt(TAMALPAIS);
  assert.ok(tangentPlaneTilt(frame.geo.origin, frame.geo.extentM) <= 1e-3, "the region frame is inside 1 mrad");
  // A world placed here claims the widest extent the tolerance allows, and no more.
  const placed = frameAt(TAMALPAIS);
  assert.ok(tangentPlaneTilt(TAMALPAIS, placed.extentM) <= 1e-3 && tangentPlaneTilt(TAMALPAIS, placed.extentM + 10) > 1e-3, `${placed.extentM} m`);
  const tiles = tilesNear(TAMALPAIS, PHYSICS_ZOOM, 100);
  assert.ok(tiles.length >= 1 && tiles.length <= 4, `one tile, or up to four at a corner: ${tiles.length}`);
  assert.ok(tiles.some((t) => tileKey(t) === tileKey(tileForGeodetic(TAMALPAIS, PHYSICS_ZOOM))), "the tile under the robot");
  for (const t of tiles) assert.ok(tileFitsFrame(frame.geo, t), `${tileKey(t)} fits the region's frame`);
  // A zoom-12 tile is the coarsest one frame holds here; a zoom-11 one does not fit any 1 mrad frame.
  const z11 = tileForGeodetic(TAMALPAIS, 11);
  assert.equal(tileFitsFrame({ ...frame.geo, origin: TAMALPAIS, extentM: 1e9 }, z11), false, `z11 reaches ${tileExtentM(z11)} m`);
});

test("frame handoff: a robot that drives out of its region changes frame once, at the same place", () => {
  let frame = frameHandoff(null, TAMALPAIS).frame;
  const start = frame.key;
  const changes: string[] = [];
  // Drive 15 km east in 50 m steps, then 200 m back: one handoff per region crossed, none on the way back.
  const along = (x: number) => enuToGeodetic([x, 0, 0], TAMALPAIS);
  const xs = [...Array.from({ length: 301 }, (_, i) => i * 50), ...Array.from({ length: 5 }, (_, i) => 15_000 - i * 50)];
  let lastGeo = along(0);
  for (const x of xs) {
    const p = along(x);
    const next = frameHandoff(frame, p);
    if (next.changed) {
      // The robot's position, carried from the frame it leaves to the frame it enters, is the same place.
      const inOld = geodeticToEnu(p, frame.geo.origin);
      const inNew = reframe(inOld, frame.geo.origin, next.frame.geo.origin);
      const direct = geodeticToEnu(p, next.frame.geo.origin);
      assert.ok(Math.hypot(inNew[0] - direct[0], inNew[1] - direct[1], inNew[2] - direct[2]) < 1e-6, "reframe is exact");
      changes.push(next.frame.key);
    }
    frame = next.frame;
    for (const t of tilesNear(p, PHYSICS_ZOOM, 100)) assert.ok(tileFitsFrame(frame.geo, t), `the robot's ground fits its frame at x=${x}`);
    lastGeo = p;
  }
  assert.ok(changes.length >= 2, `15 km crosses regions: ${changes.join(", ")}`);
  assert.equal(new Set(changes).size, changes.length, "no region is entered twice (no ping-pong)");
  assert.notEqual(frame.key, start);
  void lastGeo;
});

test("a camera or a robot over a summit is near its ground: a tile's distance counts the terrain's height over the datum", () => {
  // Heights are orthometric (NAVD88 for 3DEP, docs/worlds-and-runs.md § heights and datums): the frame stands at 0 on
  // that datum, and Mt Tamalpais' East Peak is 783 m up. A camera 25 m over the summit is 25 m from its ground. Counted
  // from the datum it was 808 m away, and no tile under it was split below zoom 15.
  const SUMMIT_M = 783;
  const options = { maxZoom: 17 };
  const zoomAt = (s: TileSelection, p: Enu) => s.tiles.find((t) => tileKey(tileForGeodetic(enuToGeodetic(p, TAMALPAIS), t.z)) === tileKey(t))?.z;
  const cam = camera([0, 0, SUMMIT_M + 25], 0.5, (20 * Math.PI) / 180);
  const there = selectTerrainTiles(TAMALPAIS, [cam], [], null, options, () => SUMMIT_M);
  assert.equal(zoomAt(there, [0, 0, SUMMIT_M]), 17, "the ground under a camera 25 m over it is zoom 17");
  const unaware = selectTerrainTiles(TAMALPAIS, [cam], [], null, options);
  assert.ok((zoomAt(unaware, [0, 0, SUMMIT_M]) ?? 99) < 17, "without the ground's height the same camera is 808 m away");
});
