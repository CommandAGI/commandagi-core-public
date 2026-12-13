// Bridges, on the real Golden Gate Bridge at Fort Point (fixtures/golden-gate-south.json: OSM's bridge ways and areas
// and the buildings under them, the CA San Francisco 2023 LiDAR over them, 3DEP under the supports), through the doors'
// own functions: no tree stands on a deck, a deck is drawn where its returns are, a support stands on its ground and
// ends at its top, and a roof under a deck does not wear the deck's orthophoto.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildingsForTile } from "./building-fill.js";
import { DECK_DEPTH_M, DECK_PIECE_M, bridgeDecks, deckMask } from "./bridges.js";
import { buildingMesh, osmBuildings, pointInRing, roofUnderDecks, standing, type BuildingPart, type OsmElement, type Vec2 } from "./buildings.js";
import type { EptInfo, LidarIo, LidarPoint } from "./canopy.js";
import { DEP3_SOURCE, OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, USGS_LIDAR_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon, type GroundSource } from "./ground-sources.js";
import { deriveTreesTile, lidarIoOf } from "./trees-tile.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/golden-gate-south.json", import.meta.url), "utf8")) as {
  dataset: string;
  box: [number, number, number, number];
  mercatorSouthWest: [number, number];
  features: { elements: OsmElement[] };
  buildings: { elements: OsmElement[] };
  dep3Under: Record<string, number[]>;
  points: string;
};
const TILE = { z: 16, x: 10471, y: 25322 };
const KEY = "16/10471/25322";

function points(): LidarPoint[] {
  const b = Buffer.from(fx.points, "base64");
  const [x0, y0] = fx.mercatorSouthWest;
  const out: LidarPoint[] = [];
  for (let o = 0; o < b.length; o += 8)
    out.push({ x: x0 + b.readUInt16LE(o) / 10, y: y0 + b.readUInt16LE(o + 2) / 10, z: b.readUInt16LE(o + 4) / 100 - 10, cls: b[o + 6]!, ret: b[o + 7]! & 15, returns: b[o + 7]! >> 4 });
  return out;
}

/** The fixture's points as one EPT node of the survey (`reclass` rewrites a class, as a survey that classes no deck would have it). */
function lidar(reclass: (cls: number) => number = (c) => c): LidarIo {
  const pts = points();
  const [x0, y0] = fx.mercatorSouthWest;
  const info: EptInfo = { bounds: [x0 - 4096, y0 - 4096, -100, x0 + 4096, y0 + 4096, 8092], span: 4, points: pts.length, dataType: "laszip" };
  const header = new Uint8Array(227);
  header.set([76, 65, 83, 70]);
  const hv = new DataView(header.buffer);
  header[104] = 6 | 0x80;
  hv.setUint16(105, 30, true);
  for (const [o, v] of [[131, 0.01], [139, 0.01], [147, 0.01], [155, 0], [163, 0], [171, 0]] as const) hv.setFloat64(o, v, true);
  const files: Record<string, unknown> = { "ept.json": info, "ept-hierarchy/0-0-0-0.json": { "0-0-0-0": pts.length } };
  return {
    // Only the fixture's survey holds points here; every other is passed over, as the bucket would.
    json: async (d, f) => {
      if (d !== fx.dataset) throw Object.assign(new Error("no such survey"), { upstream: 404 });
      return files[f];
    },
    laz: async () => header,
    // The LAZ decompressor is a third party's (laz-perf): the edge is faked with the records it would give.
    decode: (_laz, each) => {
      for (const p of pts) {
        const r = new Uint8Array(30), v = new DataView(r.buffer);
        v.setInt32(0, Math.round(p.x * 100), true);
        v.setInt32(4, Math.round(p.y * 100), true);
        v.setInt32(8, Math.round(p.z * 100), true);
        r[14] = (p.returns << 4) | p.ret;
        r[16] = reclass(p.cls);
        each(r);
      }
    },
  };
}

const decks = () => bridgeDecks(fx.features);

test("the Golden Gate Bridge's decks at Fort Point: the mapped areas as they are, every bridge way a band of its width", () => {
  const d = decks();
  const areas = d.filter((x) => x.kind === "area");
  assert.deepEqual(areas.map((a) => a.name).sort(), ["Fort Point Arch", "San Fransisco Approach"]);
  for (const a of areas) assert.equal(a.widthKind, "observed");
  const road = d.find((x) => x.id.startsWith("way/537838948/"))!;
  assert.equal(road.widthM, 10.5, "three lanes × 3.5 m");
  assert.equal(road.widthKind, "derived");
  assert.match(road.widthRule, /approximated/);
  const walk = d.find((x) => x.id.startsWith("way/368049578/"))!;
  assert.deepEqual([walk.widthM, walk.widthKind], [3, "synthetic"], "a sidewalk with no width: assumed, and it says so");
  const k = 111_320 * Math.cos((37.81 * Math.PI) / 180);
  for (const b of d.filter((x) => x.kind === "band")) {
    const [p, q] = b.line!;
    assert.ok(Math.hypot((q[0] - p[0]) * 111_320, (q[1] - p[1]) * k) <= DECK_PIECE_M + 0.01, `${b.id} is one piece`);
    const mid: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    assert.ok(!areas.some((a) => pointInRing(mid, a.ring)), `${b.id} lies in a mapped area, which stands for it`);
  }
});

/** A trees tile through the doors' own function, its files the fixture's: `features` false, and the OSM features do not answer. */
async function trees(io: LidarIo, features = true) {
  const file = async (source: GroundSource, key: string) => {
    const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
    if (source.id === OSM_BUILDINGS_SOURCE.id) return json(fx.buildings);
    if (source.id === OSM_FEATURES_SOURCE.id && features) return json(fx.features);
    if (source.id === USGS_LIDAR_SOURCE.id) {
      const [dataset, f] = [key.slice(0, key.indexOf("/")), key.slice(key.indexOf("/") + 1)];
      return f.endsWith(".laz") ? io.laz(dataset, f) : json(await io.json(dataset, f));
    }
    if (source.id === DEP3_SOURCE.id) throw Object.assign(new Error("not in the fixture"), { upstream: 404 });
    throw Object.assign(new Error(`${source.id}: not in the fixture`), { upstream: 404 });
  };
  const ctx = { file, decode: io.decode, fetch: (async () => new Response(null, { status: 404 })) as typeof fetch, takeChm: () => false, userAgent: "test", day: "2026-11-05" };
  assert.ok(lidarIoOf(file, io.decode));
  return deriveTreesTile(ctx, KEY);
}

test("no tree stands on a deck: the survey's bridge-deck class and OSM's mapped decks both mask it", async () => {
  const onDeck = deckMask(decks());
  const inBox = ([lat, lon]: [number, number, ...unknown[]]) => lon >= fx.box[0] && lon <= fx.box[2] && lat >= fx.box[1] && lat <= fx.box[3];
  // As the survey classes it (CA San Francisco 2023 classes the deck 17).
  const classed = await trees(lidar());
  assert.equal(classed.dataset, fx.dataset);
  assert.ok(classed.structuresMasked);
  for (const t of classed.trees.filter(inBox)) assert.ok(!onDeck(t[0], t[1]), `a tree on a deck at ${t[0]}, ${t[1]}, ${t[3]} m`);
  // A survey that classes no deck (NoCal 2018 classes nothing above the ground): the mapped decks alone mask it.
  const unclassed = lidar((c) => (c === 17 ? 1 : c));
  const masked = await trees(unclassed);
  for (const t of masked.trees.filter(inBox)) assert.ok(!onDeck(t[0], t[1]), `a tree on a deck at ${t[0]}, ${t[1]}, ${t[3]} m`);
  assert.ok(masked.trees.filter(inBox).every((t) => t[3] < 40), "no crown 40 m tall or more");
  // Without the mapped decks the same returns are crowns 60 m tall: what the mask is for.
  const bare = await trees(unclassed, false);
  assert.equal(bare.structuresMasked, false);
  const tall = bare.trees.filter(inBox).filter((t) => t[3] > 50 && onDeck(t[0], t[1]));
  assert.ok(tall.length >= 3, `the unmasked deck reads as tall crowns: ${tall.length}`);
});

/** The lowest corner of 3DEP under a support, as a consumer stands a building on it. */
const lowest = (id: string) => Math.min(...fx.dep3Under[id]!);
/** A part's top as drawn: where it stands, plus its walls and its roof. */
function topOf(p: BuildingPart, lowestTerrain: number): number {
  const s = standing(p, lowestTerrain);
  return s.baseM + s.part.wallHeightM + s.part.roofHeightM;
}

test("decks stand at their returns, supports on their ground up to their tops, and a roof under a deck is not the deck's picture", async () => {
  const pts = points();
  const got = await buildingsForTile(lidar(), TILE, osmBuildings(fx.buildings), null, decks());
  const parts = got.parts;
  // Every deck drawn lies on its own returns: its surface between the 5th and 95th percentiles of the deck returns in it.
  const drawn = parts.filter((p) => p.deck && p.outline.every(([la, lo]) => lo >= fx.box[0] && lo <= fx.box[2] && la >= fx.box[1] && la <= fx.box[3]));
  assert.ok(drawn.some((p) => /Fort Point Arch/.test(p.provenance.footprintSource)), "the arch's deck is drawn");
  for (const p of drawn) {
    const ring: Vec2[] = p.outline.map(([la, lo]) => [lonToMerc(lo), latToMerc(la)]);
    const zs = pts.filter((q) => q.cls === 17 && pointInRing([q.x, q.y], ring)).map((q) => q.z).sort((a, b) => a - b);
    if (zs.length < 20) continue;
    const low = p.groundM! + DECK_DEPTH_M, high = low + p.roofHeightM;
    assert.ok(low >= zs[Math.floor(zs.length * 0.05)]! - 0.5 && high <= zs[Math.floor(zs.length * 0.95)]! + 0.5, `${p.id}: ${low.toFixed(1)}–${high.toFixed(1)} m against its returns ${zs[0]}–${zs.at(-1)}`);
    assert.equal(p.provenance.height, "observed");
    assert.match(p.provenance.heightRule, /approximated: the depth is assumed/);
  }
  // Each pylon stands on the ground under it (within 1 m of 3DEP's range under its corners) and ends at its top: flat,
  // no higher than its highest return, not under the deck it holds.
  const pylons = parts.filter((p) => p.bridgeSupport === "pier");
  assert.equal(pylons.length, 4);
  for (const p of pylons) {
    const dem = fx.dep3Under[p.id]!;
    const s = standing(p, lowest(p.id));
    assert.ok(s.baseM >= Math.min(...dem) - 1 && p.groundM! <= Math.max(...dem) + 1, `${p.id} stands at ${p.groundM} m on 3DEP's ${dem.join(", ")}`);
    const ring: Vec2[] = p.outline.map(([la, lo]) => [lonToMerc(lo), latToMerc(la)]);
    const over = pts.filter((q) => q.cls !== 2 && pointInRing([q.x, q.y], ring)).map((q) => q.z);
    const top = topOf(p, lowest(p.id));
    assert.equal(p.roofShape, "flat");
    assert.ok(top <= Math.max(...over) + 0.5, `${p.id}'s top ${top.toFixed(1)} m is over its highest return ${Math.max(...over)} m`);
    assert.ok(top >= 60, `${p.id}'s top ${top.toFixed(1)} m is under the deck it holds (61 to 67 m)`);
    assert.match(p.provenance.heightRule, /^a bridge support/);
  }
  // Fort Point keeps its tagged 15 m: the arch over it is not its roof; its roof under the decks is not textured there.
  const fort = parts.find((p) => p.id === "relation/5504536")!;
  assert.ok(Math.abs(fort.wallHeightM + fort.roofHeightM - 15) < 0.01, `the fort is ${fort.wallHeightM + fort.roofHeightM} m`);
  assert.ok(fort.decksOver?.length);
  const k = Math.cos((37.81 * Math.PI) / 180) * 111_320;
  const o = fort.outline[0]!;
  const fp: Vec2[] = fort.outline.map(([la, lo]) => [(lo - o[1]) * k, (la - o[0]) * 111_320]);
  const holes = fort.holes.map((h) => h.map(([la, lo]) => [(lo - o[1]) * k, (la - o[0]) * 111_320] as Vec2));
  const mesh = buildingMesh(fort, fp, 0, (x, y) => [x, y], holes);
  const split = roofUnderDecks(fort, mesh, (x, y) => [o[0] + y / 111_320, o[1] + x / k]);
  assert.ok(split.under.length > 0 && split.roof.length > 0, "part of the roof is under the arch, part in the open");
  assert.equal(split.roof.length + split.under.length, mesh.roof.length);
  assert.equal(split.roofUv.length, (split.roof.length / 3) * 2);
  // Fort Point Light, under the arch, is not given the bridge's height.
  const light = parts.find((p) => p.id === "way/1358282761")!;
  assert.doesNotMatch(light.provenance.heightRule, /LiDAR/);
});

test("a deck's solid has an underside facing down, and stands where it was measured, its top unmoved", () => {
  const part = { minHeightM: 0, wallHeightM: DECK_DEPTH_M, roofHeightM: 0, roofShape: "flat" as const, roofDirectionDeg: null, roofAcross: false, deck: { kind: "area" as const, widthM: null, widthRule: "" }, groundM: 61 };
  // Over water at 1.6 m: it stands on the water's terrain, its underside raised to the deck's.
  const s = standing(part, 1.6);
  assert.equal(s.baseM, 1.6);
  assert.ok(Math.abs(s.baseM + s.part.minHeightM - 61) < 1e-9 && Math.abs(s.baseM + s.part.wallHeightM - 63) < 1e-9);
  const m = buildingMesh(s.part, [[0, 0], [10, 0], [10, 30], [0, 30]], s.baseM);
  assert.ok(m.under.length > 0);
  for (let i = 0; i < m.under.length; i += 9) {
    const [ax, ay, az, bx, by, , cx, cy] = m.under.slice(i, i + 9) as number[];
    assert.ok((bx! - ax!) * (cy! - ay!) - (by! - ay!) * (cx! - ax!) < 0, "clockwise from above: it faces down");
    assert.ok(Math.abs(az! - 61) < 1e-9);
  }
  // A building measured from ground over its lowest terrain corner keeps its top, its walls reaching down to that corner.
  const b = standing({ minHeightM: 0, wallHeightM: 10, deck: undefined, groundM: 5 }, 2);
  assert.deepEqual([b.baseM, b.part.wallHeightM, b.part.minHeightM], [2, 13, 0]);
});

// The fixture's own decks as the trees and the buildings read them: in EPSG:3857 for the samplers.
test("the deck mask reads a band round its joints and an area inside it", () => {
  const d = decks();
  const on = deckMask(d);
  const arch = d.find((x) => x.name === "Fort Point Arch")!;
  const c = arch.ring.reduce((s, p) => [s[0] + p[0] / arch.ring.length, s[1] + p[1] / arch.ring.length], [0, 0]) as [number, number];
  assert.ok(pointInRing(c, arch.ring) ? on(c[0], c[1]) : true);
  const band = d.find((x) => x.kind === "band")!;
  const [p] = band.line!;
  assert.ok(on(p[0], p[1]), "a band's end is on it");
  assert.ok(!on(p[0] + 0.01, p[1] + 0.01), "a kilometre away is not");
  assert.ok(Number.isFinite(mercToLat(latToMerc(c[0]))) && Number.isFinite(mercToLon(lonToMerc(c[1]))));
});
