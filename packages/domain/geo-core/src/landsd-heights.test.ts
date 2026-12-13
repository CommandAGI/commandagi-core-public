// Hong Kong's heights from the Lands Department, on real data (fixtures/causeway-bay-landsd.json: our OSM extract and
// the Building dataset's answer over Causeway Bay, Soundwill Plaza to Hysan Place, fetched 2026-11-07; its `about`
// names the sources and licences): a part's height is its top over its stack's ground, a tag is replaced only by its
// own footprint, a tower on a podium stands as a part of its own, and the tile credits the Lands Department.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { osmBuildings, partFromTags, type BuildingPart, type OsmElement } from "./buildings.js";
import { DUPLICATE_SHARE, buildingsForTile, overlapShare } from "./building-fill.js";
import { facadeStyle } from "./facade-style.js";
import type { LidarIo } from "./canopy.js";
import {
  LANDSD_BLOCK,
  LANDSD_BUILDINGS_SOURCE,
  groundUpstreamUrl,
  landsdBlockOrigin,
  landsdBlockTiles,
  landsdBuildingsBlockUrl,
  landsdBuildingsBox,
  landsdBuildingsCover,
  landsdBuildingsUrl,
} from "./ground-sources.js";
import type { TileCoord } from "./terrain.js";
import { ONLY_COVERED, isLandsdAnswer, landsdBlocks, landsdHeights, splitLandsdBlock } from "./landsd-heights.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/causeway-bay-landsd.json", import.meta.url), "utf8")) as {
  osm: { elements: OsmElement[] };
  landsd: unknown;
};
const TILE = { z: 16, x: 53554, y: 28605 };
const blocks = landsdBlocks(fx.landsd);
const byId = (parts: BuildingPart[], id: string) => parts.find((p) => p.id === id)!;

test("the Building answer: blocks with both heights, and an error or a cut page refused", () => {
  assert.equal(blocks.blocks.length, 124);
  const tower = blocks.blocks.find((b) => b.id === 1810079778)!;
  assert.deepEqual([tower.type, tower.baseMpd, tower.topMpd, tower.storeys], ["Tower", 46.2, 199.4, 33], "Hysan Place's tower stands on its podium's top");
  assert.equal(isLandsdAnswer({ error: { code: 400, message: "Unable to complete operation." } }), false);
  assert.equal(isLandsdAnswer({ type: "FeatureCollection", features: [], exceededTransferLimit: true }), false);
  assert.throws(() => landsdBlocks({ error: { code: 400 } }));
});

test("the source covers the HKSAR to the Shenzhen River and asks one tile's padded box", () => {
  assert.ok(landsdBuildingsCover(TILE), "Causeway Bay");
  assert.ok(landsdBuildingsCover({ z: 16, x: 53543, y: 28561 }), "Sheung Shui, north of 22.5°");
  assert.ok(!landsdBuildingsCover({ z: 16, x: 53531, y: 28553 }), "Shenzhen, across the river");
  assert.ok(!landsdBuildingsCover({ z: 16, x: 10471, y: 25312 }), "Sausalito");
  const url = groundUpstreamUrl(LANDSD_BUILDINGS_SOURCE, "16/53554/28605")!;
  assert.match(url, /^https:\/\/portal\.csdi\.gov\.hk\/server\/rest\/services\/common\/landsd_rcd_1637211194312_35158\/FeatureServer\/0\/query\?geometry=114\.1802/);
  assert.match(url, /outFields=BuildingID,BuildingBlockType,BaseHeight,TopHeight,Storeys.*f=geojson/);
});

test("each part's height is its top over its stack's ground, by the match rule", () => {
  const osm = osmBuildings(fx.osm);
  const { parts, towers, counts } = landsdHeights(osm, blocks.blocks);
  // Soundwill Plaza: OSM's 40 levels × 3 m (120 m) become the tower's top (152.6 mPD) over its podium's base (4.0
  // mPD), not the tower's own 134.5 m above the podium.
  const soundwill = byId(parts, "way/294351203");
  assert.equal(soundwill.wallHeightM, 148.6);
  assert.equal(soundwill.provenance.height, "observed");
  assert.match(soundwill.provenance.heightRule, /^Lands Department Building 1103127685 \(Tower, its footprint\): top 152\.6 mPD over the ground 4 mPD/);
  assert.equal(soundwill.levels, 40);
  // A tag is replaced by the block of its own footprint (Hysan Place's tower: 197 m tagged, 195.4 m surveyed) and kept
  // where no block is its footprint (the tagged 30 m part next to it).
  assert.equal(byId(parts, "way/171224612").wallHeightM, 195.4);
  assert.equal(byId(parts, "way/171224611").provenance.heightRule, "height tag");
  assert.equal(counts.tagKept, 1);
  // Three OSM parts of one tower block (Lockhart Road, 67.3 mPD, 22 storeys over 63.5 m), tagged 18, 20 and 14 levels (the last is the block's footprint):
  // a stepped tower, each part its levels × the block's storey of 2.886 m (before 2026-11-08 all three took 63.5 m).
  assert.deepEqual(["way/294351199", "way/294351223", "way/294351204"].map((id) => byId(parts, id).wallHeightM), [51.95, 57.73, 40.41]);
  assert.match(byId(parts, "way/294351199").provenance.heightRule, /the block it lies in.*a storey 2\.89 m \(63\.5 m over its 22 storeys\) × its building:levels 18$/);
  assert.equal(byId(parts, "way/294351199").provenance.height, "derived");
  // A block is one part's own footprint at most: the outline that is the block wins it, and the other keeps its levels.
  assert.equal(byId(parts, "way/294351224").wallHeightM, 63.8);
  assert.equal(byId(parts, "way/294351216").provenance.heightRule, "building:levels × 3 m");
  // A part that holds a podium and its towers stands at the podium's top; each tower is a part of its own.
  const podium = byId(parts, "way/294351180");
  assert.equal(podium.wallHeightM, 6.2);
  assert.match(podium.provenance.heightRule, /Podium, the largest block within it/);
  const over = towers.get("way/294351180")!;
  assert.deepEqual(over.map((t) => [t.id, t.minHeightM, t.wallHeightM]), [["landsd/1103127646", 0, 29.2], ["landsd/1103127667", 0.1, 29.2], ["landsd/1103127664", 6.2, 31.4]]);
  for (const t of over) {
    assert.equal(t.provenance.footprintCredit, LANDSD_BUILDINGS_SOURCE.attribution);
    assert.equal(t.use, podium.use);
  }
  // No tower is added twice, and none that another part draws.
  const drawn = new Set(parts.flatMap((p) => /Building (\d+)/.exec(p.provenance.heightRule)?.[1] ?? []));
  const added = [...towers.values()].flat().map((t) => t.id.slice("landsd/".length));
  assert.equal(new Set(added).size, added.length);
  for (const id of added) assert.ok(!drawn.has(id), `tower ${id} is some part's own block`);
  // The extract holds only the ways inside the box, so the blocks of its edge have no part: they stand as parts of their own.
  assert.deepEqual(counts, { blocks: 124, withoutHeights: 0, matched: { same: 21, piece: 7, union: 10 }, replaced: { levels: 36, tag: 2 }, tagKept: 1, towers: 4, stepped: 4, unmatched: 11, only: 59, covered: 26, notSolid: 0 });
});

// Blocks the Lands Department surveyed and no OSM or Overture part draws (fixtures/hk-osm-block-4x4.json: OSM's ways
// over the same 4 x 4 tiles as landsd-block-4x4.json, captured from Overpass; the upstreams are the only fakes: none).
test("a block no OSM part matches is drawn once, as a part of its own with its provenance and a façade", async () => {
  const rec = JSON.parse(readFileSync(new URL("./fixtures/landsd-block-4x4.json", import.meta.url), "utf8")) as { origin: TileCoord; size: number; block: unknown };
  const osm = osmBuildings(JSON.parse(readFileSync(new URL("./fixtures/hk-osm-block-4x4.json", import.meta.url), "utf8")).osm);
  const noLidar = { read: async () => assert.fail("no LiDAR over Hong Kong") } as unknown as LidarIo;
  const tiles = landsdBlockTiles(rec.origin, rec.size);
  const split = splitLandsdBlock(rec.block, tiles);
  const drawn: BuildingPart[] = [];
  let only = 0, covered = 0, blocksRead = 0;
  for (const t of tiles) {
    const answer = split.get(`${t.z}/${t.x}/${t.y}`)!;
    const read = landsdBlocks(answer);
    // OSM's parts as the tile's own read gives them: every part whose box meets the tile's padded box.
    const tile = await buildingsForTile(noLidar, t, osm, null, [], read);
    only += tile.landsd!.only;
    covered += tile.landsd!.covered;
    blocksRead += tile.landsd!.blocks;
    drawn.push(...tile.parts);
  }
  const own = drawn.filter((p) => p.provenance.footprintSource.endsWith("in no OSM or Overture part"));
  assert.equal(new Set(drawn.map((p) => p.id)).size, drawn.length, "no part is drawn twice, across the sixteen tiles");
  // The captured data's count: blocks drawn that OSM does not have, over the 16 tiles of the block.
  const byType: Record<string, number> = {};
  for (const p of own) {
    const type = /\(([^,)]+)[,)]/.exec(p.provenance.footprintSource)![1]!;
    byType[type] = (byType[type] ?? 0) + 1;
  }
  // 351 features in the answer (384 block reads: the tiles' padding meets neighbours' blocks), 86 drawn on their own, once each
  // (a block is drawn by the tile its first corner lies in); the canopies and temporary structures are left out.
  assert.deepEqual({ own: own.length, byType, blocksRead }, { own: 86, byType: { Tower: 83, Podium: 3 }, blocksRead: 384 });
  assert.ok(covered > 0 && own.length <= only, "blocks that parts cover are counted and not drawn");
  for (const p of own) {
    assert.match(p.id, /^landsd\/\d+(#\d+)?$/);
    assert.equal(p.provenance.footprintLicence, LANDSD_BUILDINGS_SOURCE.licence);
    assert.equal(p.provenance.footprintCredit, LANDSD_BUILDINGS_SOURCE.attribution);
    assert.equal(p.provenance.height, "observed");
    assert.match(p.provenance.heightRule, /^Lands Department Building \d+ /);
    const style = facadeStyle(p);
    assert.ok(style.family && style.provenance.wall === "synthetic" && style.provenance.rule, `${p.id} wears a synthetic façade family by facadeStyle`);
  }
  // Nothing twice: the OSM parts cover less than ONLY_COVERED of each block drawn on its own.
  for (const p of own) {
    const share = osm.filter((o) => !o.deck).reduce((a, o) => a + overlapShare(p.outline, o.outline), 0);
    assert.ok(share < ONLY_COVERED, `${p.id} is ${share} covered by OSM parts`);
  }
  assert.equal(ONLY_COVERED, DUPLICATE_SHARE);
});

test("a tile over the HKSAR is filled with the Lands Department's heights and its credit", async () => {
  const noLidar = { read: async () => assert.fail("no LiDAR over Hong Kong") } as unknown as LidarIo;
  const tile = await buildingsForTile(noLidar, TILE, osmBuildings(fx.osm), null, [], blocks);
  assert.ok(tile.landsd && tile.landsd.blocks === 124);
  assert.ok((tile.counts.heights.landsd ?? 0) > 30, JSON.stringify(tile.counts.heights));
  assert.equal(new Set(tile.parts.map((p) => p.id)).size, tile.parts.length);
  assert.ok(tile.parts.some((p) => p.id.startsWith("landsd/")));
  assert.equal(tile.counts.footprints[LANDSD_BUILDINGS_SOURCE.name], tile.parts.filter((p) => p.id.startsWith("landsd/")).length);
  const credit = tile.credits.find((c) => c.credit === "Building data © Lands Department, HKSAR Government, via CSDI Portal / DATA.GOV.HK")!;
  assert.equal(credit.parts, tile.parts.filter((p) => p.provenance.heightRule.startsWith("Lands Department")).length);
  assert.match(tile.provenance.source, /Hong Kong Lands Department Building/);
  // Without the blocks the same tile has the levels' heights, and says it was not read.
  const without = await buildingsForTile(noLidar, TILE, osmBuildings(fx.osm), null);
  assert.equal(without.landsd, null);
  assert.equal(without.counts.heights.landsd, undefined);
});

// One query for a block of tiles, split, is the sixteen queries of one tile each (fixtures/landsd-block-4x4.json: the
// service's own answers over Quarry Bay and Tai Koo, 351 blocks in the block's answer).
test("the answer to a block of 4 x 4 tiles, split, is the sixteen answers of one tile each: the same blocks in the same order", () => {
  const rec = JSON.parse(readFileSync(new URL("./fixtures/landsd-block-4x4.json", import.meta.url), "utf8")) as {
    origin: TileCoord;
    size: number;
    block: unknown;
    singles: Record<string, unknown>;
  };
  const split = splitLandsdBlock(rec.block, landsdBlockTiles(rec.origin, rec.size));
  assert.equal(split.size, 16);
  assert.equal(Object.keys(rec.singles).length, 16);
  for (const [k, single] of Object.entries(rec.singles)) assert.equal(JSON.stringify(split.get(k)), JSON.stringify(single), k);
  // The tiles overlap by their padding, so the tiles' blocks together are more than the block's.
  const total = [...split.values()].reduce((a, t) => a + t.features.length, 0);
  assert.ok(total > 351 && total < 351 * 2, String(total));
  // A cut page is not split: the caller asks for smaller blocks.
  assert.throws(() => splitLandsdBlock({ type: "FeatureCollection", features: [], exceededTransferLimit: true }, landsdBlockTiles(rec.origin, rec.size)));
});

test("a block's query is the union of its tiles' padded boxes, capped lower than a tile's, and blocks are aligned", () => {
  const origin = landsdBlockOrigin({ z: 16, x: 53562, y: 28611 }, LANDSD_BLOCK);
  assert.deepEqual(origin, { z: 16, x: 53560, y: 28608 });
  assert.equal(landsdBlockTiles(origin, LANDSD_BLOCK).length, 16);
  const box = /geometry=([-\d.,]+)&/.exec(landsdBuildingsBlockUrl(origin, LANDSD_BLOCK))![1]!.split(",").map(Number);
  for (const t of landsdBlockTiles(origin, LANDSD_BLOCK)) {
    const [w, s, e, n] = landsdBuildingsBox(t);
    assert.ok(box[0]! <= w + 1e-7 && box[1]! <= s + 1e-7 && box[2]! >= e - 1e-7 && box[3]! >= n - 1e-7, `${t.x},${t.y}`);
  }
  assert.match(landsdBuildingsBlockUrl(origin, LANDSD_BLOCK), /resultRecordCount=1500/);
  assert.match(landsdBuildingsUrl(origin), /resultRecordCount=3000/);
});

// A stepped tower mapped as three building:parts, each a piece of the one block the Lands Department surveys (made up):
// each takes its own share of the block's height, so its setbacks stay; the part at the block's storeys takes its top.
test("a stepped tower's parts that lie in one block keep their own tops: their levels × the block's storey", () => {
  const m = (x: number, y: number): [number, number] => [22.28 + y / 111_195, 114.18 + x / 102_892];
  const box = (x0: number, y0: number, x1: number, y1: number) => [m(x0, y0), m(x1, y0), m(x1, y1), m(x0, y1)];
  const block = { id: 9, type: "Tower", baseMpd: 4, topMpd: 136, storeys: 40, outline: box(-16, -16, 16, 16) };
  const strip = (i: number, tags: Record<string, string>) => partFromTags(`way/${i}`, box(-15 + 10 * i, -15, -5 + 10 * i, 15), [], { "building:part": "apartments", ...tags });
  const parts = [strip(0, { "building:levels": "40" }), strip(1, { "building:levels": "30" }), strip(2, { "building:levels": "20", "building:min_level": "10" })];
  const { parts: out, counts } = landsdHeights(parts, [block]);
  assert.deepEqual(counts.matched, { piece: 3 });
  assert.equal(counts.stepped, 2);
  // 132 m over 40 storeys: 3.3 m a storey.
  assert.deepEqual(out.map((p) => [p.minHeightM, p.wallHeightM, p.provenance.height]), [[0, 132, "observed"], [0, 99, "derived"], [33, 66, "derived"]]);
  assert.equal(
    out[1]!.provenance.heightRule,
    "Lands Department Building 9 (Tower, the block it lies in): top 136 mPD over the ground 4 mPD, a stepped tower's; a storey 3.30 m (132 m over its 40 storeys) × its building:levels 30",
  );
  assert.equal(out[2]!.provenance.baseRule, "its min level 10 × the block's storey 3.30 m");
  // Without Storeys, the tallest piece's levels count them.
  const bare = landsdHeights(parts, [{ ...block, storeys: null }]).parts;
  assert.deepEqual(bare.map((p) => p.wallHeightM), [132, 99, 66]);
  assert.match(bare[1]!.provenance.heightRule, /over the 40 levels of its tallest part/);
});
