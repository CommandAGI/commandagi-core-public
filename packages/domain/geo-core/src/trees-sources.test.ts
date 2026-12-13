// Where a tile's trees come from (docs/worlds-and-runs.md § trees outside 3DEP): the newest 3DEP survey that holds
// points over the tile, else Meta and WRI's canopy height (derived from a model's estimate), else OSM's woods (synthetic),
// else none. The edges are faked with our own bytes: the LiDAR's files, a canopy height GeoTIFF written with its real
// layout (BigTIFF, one deflate-compressed row a strip, horizontal differencing), and Overpass's answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { LidarUnavailable, lidarSurveysFor, surveyYear, treesForTile, type LidarIo } from "./canopy.js";
import { CHM_ZOOM, canopyHeightFallback, chmDateAt, chmDateGrid, chmDates, chmFetchIo, chmFileUrl, chmQuadkey, readChmLayout, type ChmIo } from "./canopy-height.js";
import { landCoverAreas, landCoverFallback, landCoverTrees, joinRings } from "./land-cover.js";
import { CANOPY_HEIGHT_SOURCE, OSM_LANDCOVER_SOURCE, groundUpstreamUrl, latToMerc, lonToMerc, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import { tileForGeodetic } from "./terrain.js";

// ── which survey ────────────────────────────────────────────────────────────────────────────────────────────────

test("a survey's year is the last year in its name, else its fiscal-year code, else none", () => {
  assert.equal(surveyYear("USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018"), 2018);
  assert.equal(surveyYear("ARRA-CA_GoldenGate_2010"), 2010);
  assert.equal(surveyYear("AZ_Mohave_1_D23"), 2023);
  assert.equal(surveyYear("CA_SanFrancisco_1_B23"), 2023);
  assert.equal(surveyYear("Some_Undated_Survey"), 0);
});

test("the surveys over a place are every 3DEP work unit that holds it, newest first; Europe and Japan have none", () => {
  const sausalito = lidarSurveysFor(37.8591, -122.4853).map((s) => s.name);
  assert.deepEqual(sausalito, ["USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018", "ARRA-CA_GoldenGate_2010"]);
  const sf = lidarSurveysFor(37.77, -122.42);
  assert.equal(sf[0]!.name, "CA_SanFrancisco_1_B23", "the 2023 survey of San Francisco is the newest there");
  assert.deepEqual(sf.map((s) => s.year), [...sf.map((s) => s.year)].sort((a, b) => b - a));
  assert.equal(lidarSurveysFor(45.52, -122.68)[0]!.name, "OR_OLCMetro_2019", "a survey that was never listed by hand");
  assert.deepEqual(lidarSurveysFor(48.1, 8.2), [], "the Black Forest");
  assert.deepEqual(lidarSurveysFor(36.75, 139.6), [], "Nikko");
});

/** A LiDAR bucket of our own bytes: a cube round the tile, one node, a 20 m tree at the tile's centre. */
function lidarOf(tile: { z: number; x: number; y: number }, behaviour: Record<string, "missing" | "empty" | "broken"> = {}) {
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const info = { bounds: [x0 - 2048, y0 - 2048, 0, x0 + 2048, y0 + 2048, 4096], span: 128, points: 1, dataType: "laszip" };
  const header = new Uint8Array(227);
  header.set([76, 65, 83, 70]);
  const hv = new DataView(header.buffer);
  header[104] = 6;
  hv.setUint16(105, 30, true);
  for (const o of [131, 139, 147]) hv.setFloat64(o, 0.01, true);
  const read: string[] = [];
  const io: LidarIo = {
    json: async (dataset, f) => {
      read.push(`${dataset}/${f}`);
      if (behaviour[dataset] === "missing") throw new LidarUnavailable(`${dataset}: HTTP 404`);
      if (behaviour[dataset] === "broken") throw new Error("HTTP 500");
      return f === "ept.json" ? info : { "0-0-0-0": 100 };
    },
    laz: async () => header,
    decode: (_laz, each) => {
      for (let dx = -12; dx <= 12; dx += 0.8)
        for (let dy = -12; dy <= 12; dy += 0.8) {
          const d = Math.hypot(dx, dy);
          for (const [z, cls] of [[50, 2], ...(d < 3 ? [[50 + 20 * (1 - (d / 3) ** 2 * 0.3), 1]] : [])] as Array<[number, number]>) {
            const r = new Uint8Array(30), v = new DataView(r.buffer);
            v.setInt32(0, Math.round((cx + dx) * 100), true);
            v.setInt32(4, Math.round((cy + dy) * 100), true);
            v.setInt32(8, Math.round(z * 100), true);
            r[14] = 0x11;
            r[16] = cls;
            each(r);
          }
        }
    },
  };
  // A survey that holds no points over the tile answers an empty node.
  const empty = new Set(Object.entries(behaviour).filter(([, b]) => b === "empty").map(([d]) => d));
  const inner = io.decode;
  let dataset = "";
  io.json = ((orig) => async (d: string, f: string) => ((dataset = d), orig(d, f)))(io.json);
  io.decode = (laz, each) => (empty.has(dataset) ? undefined : inner(laz, each));
  return { io, read };
}

const SAUSALITO = tileForGeodetic({ latDeg: 37.8591, lonDeg: -122.4853, heightM: 0 }, 16);

test("the newest survey with points gives the trees; one the bucket lacks or that holds none there is passed over; any other failure is thrown", async () => {
  const newest = "USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018", older = "ARRA-CA_GoldenGate_2010";
  const plain = lidarOf(SAUSALITO);
  const first = await treesForTile(plain.io, SAUSALITO, { spacingM: 8 });
  assert.deepEqual([first.dataset, first.treeSource, first.passedOver], [newest, "usgs-lidar", []]);
  assert.deepEqual([first.provenance?.kind, first.provenance?.date, first.provenance?.licence], ["derived", "2018", "public-domain"]);
  assert.equal(first.trees.length, 1);
  assert.ok(Math.abs(first.trees[0]![3] - 20) < 1);

  const missing = await treesForTile(lidarOf(SAUSALITO, { [newest]: "missing" }).io, SAUSALITO, { spacingM: 8 });
  assert.deepEqual([missing.dataset, missing.provenance?.date, missing.passedOver.map((p) => p.survey)], [older, "2010", [newest]]);
  assert.equal(missing.trees.length, 1);

  const none = await treesForTile(lidarOf(SAUSALITO, { [newest]: "empty" }).io, SAUSALITO, { spacingM: 8 });
  assert.deepEqual([none.dataset, none.passedOver[0]?.why], [older, "no points over the tile"]);

  await assert.rejects(treesForTile(lidarOf(SAUSALITO, { [newest]: "broken" }).io, SAUSALITO, { spacingM: 8 }), /HTTP 500/, "a failure is not 'no trees': nothing degraded is stored");

  const both = await treesForTile(lidarOf(SAUSALITO, { [newest]: "missing", [older]: "empty" }).io, SAUSALITO, { spacingM: 8 });
  assert.deepEqual([both.dataset, both.treeSource, both.provenance, both.trees], [null, null, null, []], "no survey and no fallback: no tree is made up");
});

// ── Meta and WRI's canopy height ────────────────────────────────────────────────────────────────────────────────

const MERC_HALF = 20037508.342789244;
const W = 65536;

/** A canopy height GeoTIFF with the dataset's layout, holding crowns [lat, lon, height m, radius px] and fill elsewhere 0, as `range` reads it. */
function chmFile(tile: { z: number; x: number; y: number }, crowns: Array<[number, number, number, number]>, opts: { compression?: number } = {}) {
  const width = (2 * MERC_HALF) / 2 ** CHM_ZOOM;
  const qx = Math.floor(tile.x / 2 ** (tile.z - CHM_ZOOM)), qy = Math.floor(tile.y / 2 ** (tile.z - CHM_ZOOM));
  const x0 = -MERC_HALF + qx * width, yTop = MERC_HALF - qy * width, px = width / W;
  const [bx0, by0, bx1, by1] = tileMercatorBounds(tile);
  const row0 = Math.floor((yTop - by1) / px) - 2, row1 = Math.ceil((yTop - by0) / px) + 2;
  const rows = new Map<number, Uint8Array>();
  for (let r = row0; r < row1; r++) rows.set(r, new Uint8Array(W));
  for (const [lat, lon, h, rad] of crowns) {
    const cc = (lonToMerc(lon) - x0) / px, cr = (yTop - latToMerc(lat)) / px;
    for (let dr = -rad; dr <= rad; dr++)
      for (let dc = -rad; dc <= rad; dc++) {
        const d = Math.hypot(dr, dc);
        if (d > rad) continue;
        rows.get(Math.round(cr) + dr)![Math.round(cc) + dc] = Math.round(h * (1 - 0.3 * (d / rad) ** 2));
      }
  }
  const IFD = 16, entries = 12;
  const countsAt = IFD + 8 + entries * 20 + 8, offsetsAt = countsAt + W * 8, data = offsetsAt + W * 8;
  const encoded = [...rows].map(([r, row]) => {
    const diff = new Uint8Array(W);
    for (let c = 0; c < W; c++) diff[c] = (row[c]! - (c ? row[c - 1]! : 0)) & 255;
    return [r, deflateSync(diff)] as const;
  });
  const file = new Uint8Array(data + encoded.reduce((s, [, e]) => s + e.length, 0));
  const dv = new DataView(file.buffer);
  file.set([0x49, 0x49, 43, 0, 8, 0, 0, 0]);
  dv.setBigUint64(8, BigInt(IFD), true);
  dv.setBigUint64(IFD, BigInt(entries), true);
  const entry = (i: number, tag: number, type: number, count: number, value: number) => {
    const at = IFD + 8 + i * 20;
    dv.setUint16(at, tag, true);
    dv.setUint16(at + 2, type, true);
    dv.setBigUint64(at + 4, BigInt(count), true);
    if (type === 3) dv.setUint16(at + 12, value, true);
    else dv.setBigUint64(at + 12, BigInt(value), true);
  };
  [[256, 4, 1, W], [257, 4, 1, W], [258, 3, 1, 8], [259, 3, 1, opts.compression ?? 8], [262, 3, 1, 1], [273, 16, W, offsetsAt], [277, 3, 1, 1], [278, 3, 1, 1], [279, 16, W, countsAt], [284, 3, 1, 1], [317, 3, 1, 2], [339, 3, 1, 1]].forEach(([tag, type, count, value], i) => entry(i, tag!, type!, count!, value!));
  let at = data;
  for (const [r, e] of encoded) {
    dv.setBigUint64(offsetsAt + r * 8, BigInt(at), true);
    dv.setBigUint64(countsAt + r * 8, BigInt(e.length), true);
    file.set(e, at);
    at += e.length;
  }
  return file;
}

function chmIo(files: Record<string, Uint8Array>, metadata: Record<string, unknown> = {}) {
  const asked: Array<[string, number, number]> = [];
  const io: ChmIo = {
    range: async (qk, start, length) => (asked.push([qk, start, length]), files[qk] ? files[qk]!.subarray(start, start + length) : null),
    metadata: async (qk) => (metadata[qk] ? new TextEncoder().encode(JSON.stringify(metadata[qk])) : null),
  };
  return { io, asked };
}

const NO_LIDAR: LidarIo = { json: async () => assert.fail("no survey covers this tile: the LiDAR is not asked"), laz: async () => assert.fail("x"), decode: () => {} };
const EUROPE = tileForGeodetic({ latDeg: 48.1, lonDeg: 8.2, heightM: 0 }, 16);
const JAPAN = tileForGeodetic({ latDeg: 36.75, lonDeg: 139.6, heightM: 0 }, 16);

test("a canopy height tile is named by its zoom-9 quadkey; the dataset's files are named as the bucket names them", () => {
  assert.deepEqual([EUROPE.x, EUROPE.y], [34260, 22754]);
  assert.equal(chmQuadkey(EUROPE), "120221013", "the Black Forest's file in the bucket, as listed 2026-11-03");
  assert.equal(chmQuadkey({ z: 9, x: 0, y: 0 }), "000000000");
  assert.throws(() => chmQuadkey({ z: 8, x: 0, y: 0 }));
  assert.equal(chmFileUrl("120221013"), "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/120221013.tif");
  assert.throws(() => chmFileUrl("../x"));
  assert.equal(groundUpstreamUrl(CANOPY_HEIGHT_SOURCE, "16/1/1"), null, "it is no door file: the door reads its rows by range");
  assert.equal(CANOPY_HEIGHT_SOURCE.licence, "CC-BY-4.0");
});

test("a tile of Europe and a tile of Japan get trees from the canopy height model: derived, CC BY 4.0, credited, with the imagery's date where the dataset has it", async () => {
  for (const [name, tile, qk] of [["Europe", EUROPE, chmQuadkey(EUROPE)], ["Japan", JAPAN, chmQuadkey(JAPAN)]] as const) {
    const [x0, y0, x1, y1] = tileMercatorBounds(tile);
    const at = (fx: number, fy: number): [number, number] => [mercToLat(y0 + fy * (y1 - y0)), mercToLon(x0 + fx * (x1 - x0))];
    const crowns: Array<[number, number, number, number]> = [[...at(0.3, 0.3), 24, 4], [...at(0.7, 0.3), 12, 3], [...at(0.5, 0.6), 18, 4], [...at(0.2, 0.8), 30, 5], [...at(0.8, 0.8), 9, 3]];
    // A crown on a building: the model sees roofs as canopy where its imagery is shaded; the footprint says it is not a tree.
    const roofAt = at(0.5, 0.15);
    const { io, asked } = chmIo({ [qk]: chmFile(tile, [...crowns, [...roofAt, 15, 3]]) }, { [qk]: { features: [{ properties: { acq_date: "2014-10-11" }, geometry: { type: "Polygon", coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]] } }] } });
    const got = await treesForTile(NO_LIDAR, tile, {
      excluded: (la, lo) => Math.abs(la - roofAt[0]) < 0.0003 && Math.abs(lo - roofAt[1]) < 0.0003,
      fallbacks: [canopyHeightFallback(io)],
    });
    assert.deepEqual([got.treeSource, got.dataset, got.provenance?.kind], ["canopy-height", null, "derived"], name);
    assert.deepEqual([got.provenance?.licence, got.provenance?.date], ["CC-BY-4.0", "2014-10-11"], name);
    assert.match(got.provenance!.attribution, /Meta and World Resources Institute \(WRI\), CC BY 4\.0/, name);
    assert.match(got.provenance!.method!, /ESTIMATE of canopy height.*not measured/, name);
    assert.equal(got.trees.length, 5, `${name}: ${JSON.stringify(got.trees)}`);
    for (const [lat, lon, , h] of crowns.map(([la, lo, hh]) => [la, lo, 0, hh] as const)) {
      const near = got.trees.find((t) => Math.abs(t[0] - lat) < 3e-5 && Math.abs(t[1] - lon) < 4e-5);
      assert.ok(near && Math.abs(near[3] - h) <= 1, `${name}: a tree of ${h} m at ${lat},${lon}: ${JSON.stringify(got.trees)}`);
    }
    assert.ok(asked.every(([q]) => q === qk) && asked.length === 4, `${name}: the directory, two strip tables and one range of rows: ${asked.length}`);
    const [, rowStart, rowLength] = asked[3]!;
    assert.ok(rowStart > 1_000_000 && rowLength < 2_000_000, `${name}: only the rows of the tile are read, not the file`);
  }
});

test("a file in another compression is refused by name; a tile the model has no file for goes on to the land cover; a failed read is thrown, not taken for no trees", async () => {
  assert.throws(() => readChmLayout(chmFile(EUROPE, [], { compression: 5 }).subarray(0, 4096)), /compression 5 is not deflate/);
  const noFile = chmIo({}).io;
  const wood = {
    elements: [
      { type: "relation", id: 7, tags: { natural: "wood", type: "multipolygon" }, members: [{ type: "way", role: "outer", geometry: ring(JAPAN, 0.1, 0.1, 0.9, 0.5) }, { type: "way", role: "inner", geometry: ring(JAPAN, 0.4, 0.2, 0.6, 0.4) }] },
    ],
  };
  const [x0, y0, x1, y1] = tileMercatorBounds(JAPAN);
  const buildingLat = mercToLat(y0 + 0.7 * (y1 - y0)), buildingLon = mercToLon(x0 + 0.2 * (x1 - x0));
  const excluded = (la: number, lo: number) => Math.abs(la - buildingLat) < 0.0004 && Math.abs(lo - buildingLon) < 0.0004;
  const fallbacks = [canopyHeightFallback(noFile), landCoverFallback(async () => wood, "2026-11-03")];
  const got = await treesForTile(NO_LIDAR, JAPAN, { excluded, fallbacks });
  assert.deepEqual([got.treeSource, got.provenance?.kind, got.provenance?.licence, got.provenance?.date], ["land-cover", "synthetic", "ODbL-1.0", "2026-11-03"]);
  assert.equal(got.provenance?.attribution, OSM_LANDCOVER_SOURCE.attribution);
  assert.match(got.provenance!.method!, /made up/);
  assert.ok(got.trees.length > 500, `a wood of a third of a tile has hundreds of trees: ${got.trees.length}`);
  const inOuterNotHole = (la: number, lo: number) => {
    const fx = (lonToMerc(lo) - x0) / (x1 - x0), fy = (latToMerc(la) - y0) / (y1 - y0);
    return fx > 0.1 && fx < 0.9 && fy > 0.1 && fy < 0.5 && !(fx > 0.4 && fx < 0.6 && fy > 0.2 && fy < 0.4);
  };
  assert.ok(got.trees.every(([la, lo]) => inOuterNotHole(la, lo) && !excluded(la, lo)), "every tree stands in the wood, outside its clearing and the buildings");
  assert.ok(got.trees.every(([, , g, h]) => g === 0 && h >= 14 * 0.75 - 0.1 && h <= 14 * 1.25 + 0.1), "heights are the forest class's, about 14 m");
  const again = await treesForTile(NO_LIDAR, JAPAN, { excluded, fallbacks });
  assert.deepEqual(again.trees, got.trees, "the same tile always shows the same trees");

  const none = await treesForTile(NO_LIDAR, EUROPE, { fallbacks: [canopyHeightFallback(noFile), landCoverFallback(async () => ({ elements: [] }), "2026-11-03")] });
  assert.deepEqual([none.treeSource, none.provenance, none.trees], [null, null, []], "no wood mapped and no model: no tree is made up");

  const spent = chmFetchIo((async () => assert.fail("not asked")) as unknown as typeof fetch, () => false, "t");
  await assert.rejects(canopyHeightFallback(spent).trees(askOf(EUROPE)), /daily budget of canopy-height is spent/);
  const down = chmFetchIo((async () => new Response("x", { status: 503 })) as typeof fetch, () => true, "t");
  await assert.rejects(canopyHeightFallback(down).trees(askOf(EUROPE)), /upstream HTTP 503/);
  const absent = chmFetchIo((async () => new Response("<Error/>", { status: 404 })) as typeof fetch, () => true, "t");
  assert.equal(await canopyHeightFallback(absent).trees(askOf(EUROPE)), null, "a file the bucket lacks is no data, and the next source is asked");
});

test("a canopy file's dates are read as its metadata streams: Polygons and MultiPolygons with holes, each cell the first feature that holds its centre, read once for all its tiles", async () => {
  const HK = { z: 16, x: 53560, y: 28598 };
  const qk = chmQuadkey(HK);
  assert.equal(qk, "132122232", "Hong Kong's file, whose metadata is 61 MB");
  const qx = HK.x >> 7, qy = HK.y >> 7;
  const z9 = tileLonLatBoundsOf({ z: 9, x: qx, y: qy });
  const lon = (f: number) => z9.w + f * (z9.e - z9.w), lat = (f: number) => z9.n - f * (z9.n - z9.s);
  const rect = (a: number, b: number, c: number, d: number) => [[lon(a), lat(b)], [lon(c), lat(b)], [lon(c), lat(d)], [lon(a), lat(d)], [lon(a), lat(b)]];
  const features = [
    // A MultiPolygon: a square with a hole, and a second square.
    { type: "Feature", properties: { acq_date: "2019-09-22" }, geometry: { type: "MultiPolygon", coordinates: [[rect(0.1, 0.1, 0.5, 0.5), rect(0.2, 0.2, 0.3, 0.3)], [rect(0.6, 0.6, 0.9, 0.9)]] } },
    // A Polygon over part of the first square: the first feature holds its cells, this one the rest.
    { type: "Feature", geometry: { type: "Polygon", coordinates: [rect(0.4, 0.0, 1.0, 0.3)] }, properties: { acq_date: "2020-01-05" } },
  ];
  const text = JSON.stringify({ type: "FeatureCollection", features });
  // Streamed in 7-byte pieces: a number, a key or a date cut across two chunks.
  const bytes = new TextEncoder().encode(text);
  async function* pieces() {
    for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7);
  }
  const grid = await chmDateGrid(qk, pieces());
  // The reference: each cell's centre tested against each feature's rings by even-odd, in the file's order.
  const inRings = (rings: number[][][], x: number, y: number) => {
    let inside = false;
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
        if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) inside = !inside;
      }
    return inside;
  };
  let dated = 0;
  for (let j = 0; j < grid.n; j++)
    for (let i = 0; i < grid.n; i++) {
      const t = { z: 16, x: (qx << 7) + i, y: (qy << 7) + j };
      const [x0, y0, x1, y1] = tileMercatorBounds(t);
      const cx = mercToLon((x0 + x1) / 2), cy = mercToLat((y0 + y1) / 2);
      const want = features.find((f) => (f.geometry.type === "Polygon" ? inRings(f.geometry.coordinates as number[][][], cx, cy) : (f.geometry.coordinates as number[][][][]).some((p) => inRings(p, cx, cy))))?.properties.acq_date ?? null;
      assert.equal(chmDateAt(grid, (x0 + x1) / 2, (y0 + y1) / 2), want, `cell ${i},${j}`);
      if (want) dated++;
    }
  assert.ok(dated > 3000 && grid.dates.length === 2, `${dated} cells dated`);

  // Through the fallback: the tile's date is its cell's; the file is read once for its tiles, then the store answers.
  let reads = 0;
  const kept = new Map<string, string>();
  const io: ChmIo = {
    range: async () => null,
    metadata: async () => (reads++, new TextEncoder().encode(text)),
    dates: { get: async (k) => kept.get(k) ?? null, put: async (k, t) => void kept.set(k, t) },
  };
  const a = await Promise.all([chmDates(io, qk), chmDates(io, qk)]);
  assert.deepEqual([reads, a[0] === a[1]], [1, true], "two tiles asked together wait for one read");
  assert.ok(kept.has(qk));
  assert.deepEqual(await chmDates({ ...io, dates: io.dates }, qk), grid);
  assert.equal(reads, 1, "the stored grid answers the next tile");
});

function tileLonLatBoundsOf(t: { z: number; x: number; y: number }) {
  const [x0, y0, x1, y1] = tileMercatorBounds(t);
  return { w: mercToLon(x0), s: mercToLat(y0), e: mercToLon(x1), n: mercToLat(y1) };
}

function askOf(tile: { z: number; x: number; y: number }) {
  return { tile, box: tileMercatorBounds(tile), mercatorScale: 1.5, excluded: () => false };
}

/** A rectangle of the tile (fractions west, south, east, north) as a closed [lat, lon] way, in Overpass's `geometry` form, in two ways joined end to start. */
function ring(tile: { z: number; x: number; y: number }, fw: number, fs: number, fe: number, fn: number) {
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const p = (fx: number, fy: number) => ({ lat: mercToLat(y0 + fy * (y1 - y0)), lon: mercToLon(x0 + fx * (x1 - x0)) });
  return [p(fw, fs), p(fe, fs), p(fe, fn), p(fw, fn), p(fw, fs)];
}

test("a multipolygon's ways join into rings whatever order and direction they come in, and a class sets the trees' spacing", () => {
  const a = [[0, 0], [0, 1], [1, 1]] as Array<[number, number]>, b = [[0, 0], [1, 0], [1, 1]] as Array<[number, number]>;
  const rings = joinRings([a, b]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0]!.length, 5, "two open ways make one closed ring");
  assert.equal(joinRings([a]).length, 0, "an open way is no ring");
  const areas = landCoverAreas({ elements: [{ type: "way", id: 1, tags: { landuse: "orchard" }, geometry: ring(EUROPE, 0.2, 0.2, 0.4, 0.4) }, { type: "way", id: 2, tags: { building: "yes" }, geometry: ring(EUROPE, 0.2, 0.2, 0.4, 0.4) }] });
  assert.deepEqual(areas.map((x) => x.class), ["orchard"], "only land cover is read");
  const orchard = landCoverTrees(areas, askOf(EUROPE));
  assert.ok(orchard.every((t) => t.heightM < 6), "an orchard's trees are low");
  assert.ok(orchard.length > 200, `0.2 × 0.2 of a tile at 5 ground metres: ${orchard.length}`);
});
