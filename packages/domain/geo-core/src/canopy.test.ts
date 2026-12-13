// Trees from LiDAR: a field of measured crowns is found tree by tree at its heights, a roof is never a tree, and a tile
// reads only the EPT nodes that meet it, down to the depth its spacing needs.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canopyRaster,
  crownRadiusM,
  detectTrees,
  eptDepthFor,
  notATree,
  eptNodesFor,
  readLasPoint,
  treesForTile,
  eachLidarPoint,
  type EptInfo,
  type LasHeader,
  type LidarPoint,
} from "./canopy.js";
import { latToMerc, lonToMerc, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";

/** Points on a jittered 1 m grid: ground at `g(x, y)`, and crowns as paraboloids of their height and radius. */
function field(box: [number, number, number, number], crowns: Array<{ x: number; y: number; h: number }>, roof?: [number, number, number, number]): LidarPoint[] {
  const pts: LidarPoint[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const g = (x: number, y: number) => 100 + 0.05 * (x - box[0]) - 0.02 * (y - box[1]);
  for (let x = box[0]; x < box[2]; x += 1)
    for (let y = box[1]; y < box[3]; y += 1) {
      const px = x + rnd() * 0.9, py = y + rnd() * 0.9;
      let top = 0;
      for (const c of crowns) {
        const r = crownRadiusM(c.h), d = Math.hypot(px - c.x, py - c.y);
        if (d < r) top = Math.max(top, c.h * (1 - 0.35 * (d / r) ** 2));
      }
      const onRoof = roof && px >= roof[0] && px <= roof[2] && py >= roof[1] && py <= roof[3];
      if (onRoof) pts.push({ x: px, y: py, z: g(px, py) + 9, cls: 1, ret: 1, returns: 1 });
      else if (top > 0) pts.push({ x: px, y: py, z: g(px, py) + top, cls: 1, ret: 1, returns: 2 });
      // Ground returns under three in four points (a crown hides some).
      if (rnd() < 0.75) pts.push({ x: px, y: py, z: g(px, py), cls: 2, ret: 2, returns: 2 });
    }
  return pts;
}

test("each measured crown is one tree at its height; the excluded roof is none", () => {
  const box: [number, number, number, number] = [0, 0, 200, 200];
  const crowns = [
    { x: 30, y: 40, h: 25 },
    { x: 60, y: 45, h: 12 },
    { x: 120, y: 150, h: 55 },
    { x: 160, y: 60, h: 6 },
    { x: 90, y: 100, h: 35 },
  ];
  const roof: [number, number, number, number] = [140, 110, 180, 130];
  const pts = field(box, crowns, roof);
  const inRoof = (x: number, y: number) => x >= roof[0] - 1 && x <= roof[2] + 1 && y >= roof[1] - 1 && y <= roof[3] + 1;
  const trees = detectTrees(canopyRaster(pts, box, 200, inRoof));
  assert.equal(trees.length, crowns.length, `found ${trees.map((t) => `${t.x.toFixed(0)},${t.y.toFixed(0)},${t.heightM.toFixed(1)}`).join(" ")}`);
  for (const c of crowns) {
    const t = trees.find((t) => Math.hypot(t.x - c.x, t.y - c.y) < 2.5);
    assert.ok(t, `a tree at ${c.x}, ${c.y}`);
    assert.ok(Math.abs(t!.heightM - c.h) < 1, `height ${t!.heightM} for ${c.h}`);
    assert.ok(Math.abs(t!.groundZ - (100 + 0.05 * c.x - 0.02 * c.y)) < 0.5, "the ground under it");
  }
  // Without the footprint, the roof is a 9 m plateau the canopy model cannot tell from a crown.
  const unmasked = detectTrees(canopyRaster(pts, box, 200));
  assert.ok(unmasked.some((t) => t.x > roof[0] && t.x < roof[2] && t.y > roof[1] && t.y < roof[3]));
});

test("a mast and a cable span are tops the returns do not fill: not trees; a crown of any height is one", () => {
  const box: [number, number, number, number] = [0, 0, 200, 200];
  const crowns = [
    { x: 40, y: 40, h: 8 },
    { x: 100, y: 60, h: 30 },
    { x: 150, y: 150, h: 65 },
  ];
  const pts = field(box, crowns);
  // A 60 m mast: returns up its one cell. A cable 40 m up from (20, 120) to (180, 180): one return a metre along it.
  for (let z = 0; z <= 60; z += 0.5) pts.push({ x: 60.3, y: 160.4, z: 100 + 0.05 * 60 - 0.02 * 160 + z, cls: 1, ret: 1, returns: 1 });
  for (let s = 0; s <= 1; s += 1 / 170) {
    const x = 20 + 160 * s, y = 120 + 60 * s;
    pts.push({ x, y, z: 100 + 0.05 * x - 0.02 * y + 40 - 8 * Math.sin(Math.PI * s), cls: 1, ret: 1, returns: 1 });
  }
  const tops = detectTrees(canopyRaster(pts, box, 200));
  const kept = tops.filter((t) => notATree(t, 0, 0) === null);
  assert.equal(kept.length, crowns.length, `kept ${kept.map((t) => `${t.x.toFixed(0)},${t.y.toFixed(0)},${t.heightM.toFixed(0)} fill ${t.fill.toFixed(2)}`).join(" ")}`);
  for (const c of crowns) assert.ok(kept.some((t) => Math.hypot(t.x - c.x, t.y - c.y) < 2.5), `the crown at ${c.x}, ${c.y}`);
  const thin = tops.filter((t) => notATree(t, 0, 0) === "thin returns");
  assert.ok(thin.some((t) => Math.hypot(t.x - 60, t.y - 160) < 2 && t.heightM > 55), "the mast");
  assert.ok(thin.some((t) => t.y > 121 && t.y < 179 && Math.abs(t.y - (120 + (60 * (t.x - 20)) / 160)) < 2), "the cable");
  // A mapped cause is named first, whatever the returns say.
  assert.equal(notATree(kept[0]!, 0, 0, () => "water"), "water");
});

test("a LAS record reads in both families of point formats", () => {
  const h = (pointFormat: number): LasHeader => ({ pointFormat, recordLength: 30, count: 1, scale: [0.01, 0.01, 0.01], offset: [-13661317, 4588689, 864] });
  const rec = new Uint8Array(30);
  const dv = new DataView(rec.buffer);
  dv.setInt32(0, 12345, true);
  dv.setInt32(4, -500, true);
  dv.setInt32(8, 2000, true);
  rec[14] = (3 << 4) | 2; // format 6: return 2 of 3
  rec[16] = 2;
  assert.deepEqual(readLasPoint(h(6), rec), { x: -13661317 + 123.45, y: 4588689 - 5, z: 884, ret: 2, returns: 3, cls: 2 });
  rec[14] = (3 << 3) | 1; // format 1: return 1 of 3
  rec[15] = 5;
  const p = readLasPoint(h(1), rec);
  assert.deepEqual([p.ret, p.returns, p.cls], [1, 3, 5]);
});

test("a tile reads only the EPT nodes that meet it, to the depth its spacing needs, following hierarchy pages", async () => {
  // A small cube with the anchor inside, span 128: depth d has points (width / 128 / 2^d) apart.
  const tile = { z: 16, x: 10449, y: 25296 };
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const info: EptInfo = { bounds: [x0 - 2048, y0 - 2048, 0, x0 + 2048, y0 + 2048, 4096], span: 128, points: 1, dataType: "laszip" };
  assert.equal(eptDepthFor(info, 8), 2);
  const hier = new Map<string, number>([["0-0-0-0", 10], ["1-1-1-0", -1]]);
  const first = eptNodesFor(info, hier, [x0, y0, x1, y1], 3);
  assert.deepEqual(first, { nodes: ["0-0-0-0"], pages: ["1-1-1-0"] });
  // A LAZ "decoder" over our own records: the decompressor is a third party's, so the edge is faked here.
  const tree = { lat: mercToLat((y0 + y1) / 2), lon: mercToLon((x0 + x1) / 2) };
  const files: Record<string, unknown> = {
    "ept.json": info,
    "ept-hierarchy/0-0-0-0.json": { "0-0-0-0": 10, "1-1-1-0": -1 },
    "ept-hierarchy/1-1-1-0.json": { "1-1-1-0": 5, "2-2-2-0": 7, "2-3-3-0": 0 },
  };
  const read: string[] = [];
  const header = new Uint8Array(227);
  header.set([76, 65, 83, 70]);
  const hv = new DataView(header.buffer);
  header[104] = 6 | 0x80;
  hv.setUint16(105, 30, true);
  for (const [o, v] of [[131, 0.01], [139, 0.01], [147, 0.01], [155, 0], [163, 0], [171, 0]] as const) hv.setFloat64(o, v, true);
  const io = {
    json: async (_d: string, f: string) => files[f],
    laz: async (_d: string, f: string) => (read.push(f), header),
    decode: (_laz: Uint8Array, each: (r: Uint8Array) => void) => {
      const pts = field([lonToMerc(tree.lon) - 30, latToMerc(tree.lat) - 30, lonToMerc(tree.lon) + 30, latToMerc(tree.lat) + 30], [{ x: lonToMerc(tree.lon), y: latToMerc(tree.lat), h: 20 }]);
      for (const p of pts) {
        const r = new Uint8Array(30), v = new DataView(r.buffer);
        v.setInt32(0, Math.round(p.x * 100), true);
        v.setInt32(4, Math.round(p.y * 100), true);
        v.setInt32(8, Math.round(p.z * 100), true);
        r[14] = (p.returns << 4) | p.ret;
        r[16] = p.cls;
        each(r);
      }
    },
  };
  // The anchor tile has no dataset in this fake cube's place unless one is listed: use a tile the 2018 survey covers.
  const got = await treesForTile(io, tile, { spacingM: 8 });
  assert.equal(got.dataset, "USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018");
  assert.ok(read.includes("ept-data/0-0-0-0.laz") && read.every((f) => /^ept-data\/(0-0-0-0|1-1-1-0|2-2-2-0)\.laz$/.test(f)), `read ${read}`);
  assert.ok(!read.includes("ept-data/2-3-3-0.laz"), "a node with no points is not read");
  assert.equal(got.provenance?.kind, "derived");
  assert.equal(got.provenance?.date, "2018");
  const t = got.trees.find(([lat, lon]) => Math.abs(lat - tree.lat) < 3e-5 && Math.abs(lon - tree.lon) < 3e-5);
  assert.ok(t && Math.abs(t[3] - 20) < 1, `the tree at its height: ${JSON.stringify(got.trees.slice(0, 3))}`);
  const outside = await treesForTile(io, { z: 16, x: 0, y: 0 });
  assert.deepEqual([outside.dataset, outside.trees.length], [null, 0], "no dataset, no trees: none is made up");
});

test("a LiDAR file that fails while another is still awaited rejects the read, and leaves no rejection unhandled (laz-perf rethrows one: the host stopped, 2026-11-24)", async () => {
  const tile = { z: 16, x: 10449, y: 25296 };
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const info: EptInfo = { bounds: [x0 - 2048, y0 - 2048, 0, x0 + 2048, y0 + 2048, 4096], span: 128, points: 1, dataType: "laszip" };
  const files: Record<string, unknown> = {
    "ept.json": info,
    "ept-hierarchy/0-0-0-0.json": { "0-0-0-0": 10, "1-1-1-0": -1 },
    "ept-hierarchy/1-1-1-0.json": { "1-1-1-0": 5, "2-2-2-0": 7, "2-3-3-0": 0 },
  };
  const asked: string[] = [];
  const unhandled: unknown[] = [];
  const seen = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", seen);
  try {
    const io = {
      json: async (_d: string, f: string) => files[f],
      // The first file fails soon, the others later: they are in flight when the first's failure ends the read.
      laz: (_d: string, f: string) => new Promise<Uint8Array>((_, reject) => setTimeout(() => reject(new Error(`${f}: fetch failed`)), asked.push(f) === 1 ? 2 : 15)),
      decode: () => {},
    };
    await assert.rejects(eachLidarPoint(io, "survey", [x0, y0, x1, y1], 8, () => {}), /fetch failed/);
    assert.ok(asked.length >= 2, `several files were in flight (${asked.length})`);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", seen);
  }
});

// San Francisco's survey held about 10 million points under one downtown buildings tile at the depth of 1 m spacing, and
// that tile ran out of a Worker's memory and a minute of CPU at every ask (2026-11-26): a read over `maxPoints` goes a
// depth up, and one under it reads as deep as before.
test("a read over its points cap goes up a depth, and one under it reads the depth its spacing asks", async () => {
  const tile = { z: 16, x: 10449, y: 25296 };
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const info: EptInfo = { bounds: [x0 - 2048, y0 - 2048, 0, x0 + 2048, y0 + 2048, 4096], span: 128, points: 1, dataType: "laszip" };
  const files: Record<string, unknown> = { "ept.json": info, "ept-hierarchy/0-0-0-0.json": { "0-0-0-0": 100, "1-1-1-0": 400, "2-2-2-0": 1600 } };
  const read = async (maxPoints: number) => {
    const asked: string[] = [];
    const io = { json: async (_d: string, f: string) => files[f], laz: async (_d: string, f: string) => (asked.push(f), new Uint8Array()), decode: () => {} };
    // An empty file has no header: the read stops at the first file, after the plan was made and its files asked.
    const got = await eachLidarPoint(io, "survey", [x0, y0, x1, y1], 8, () => {}, maxPoints).catch(() => null);
    return { got, asked };
  };
  assert.deepEqual((await read(10_000)).asked.slice(0, 3).sort(), ["ept-data/0-0-0-0.laz", "ept-data/1-1-1-0.laz", "ept-data/2-2-2-0.laz"]);
  assert.deepEqual((await read(1_000)).asked.sort(), ["ept-data/0-0-0-0.laz", "ept-data/1-1-1-0.laz"]);
  assert.deepEqual((await read(100)).asked.sort(), ["ept-data/0-0-0-0.laz"]);
});
