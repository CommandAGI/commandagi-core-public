import assert from "node:assert/strict";
import { test } from "node:test";
import { DEP3_SOURCE, OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, OSM_LANDCOVER_SOURCE, tileLonLatBounds, type GroundSource } from "./ground-sources.js";
import { deriveTreesTile } from "./trees-tile.js";

/** The zoom-16 tile over a place. */
function tileAt(latDeg: number, lonDeg: number, z = 16) {
  const n = 2 ** z, lat = (latDeg * Math.PI) / 180;
  return { z, x: Math.floor(((lonDeg + 180) / 360) * n), y: Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n) };
}

/** A 257 × 257 float32 TIFF of zeros: what 3DEP answers for a tile it has no data for (outside the United States). */
function zerosTiff(): Uint8Array {
  const n = 257, data = n * n * 4, entries = 8, ifd = 8, out = new Uint8Array(ifd + 2 + entries * 12 + 4 + data);
  const v = new DataView(out.buffer);
  out.set([0x49, 0x49]);
  v.setUint16(2, 42, true);
  v.setUint32(4, ifd, true);
  v.setUint16(ifd, entries, true);
  const at = ifd + 2 + entries * 12 + 4;
  const tags: [number, number, number, number][] = [[256, 3, 1, n], [257, 3, 1, n], [258, 3, 1, 32], [259, 3, 1, 1], [273, 4, 1, at], [277, 3, 1, 1], [279, 4, 1, data], [339, 3, 1, 3]];
  tags.forEach(([tag, type, count, value], i) => {
    const o = ifd + 2 + i * 12;
    v.setUint16(o, tag, true);
    v.setUint16(o + 2, type, true);
    v.setUint32(o + 4, count, true);
    if (type === 3) v.setUint16(o + 8, value, true);
    else v.setUint32(o + 8, value, true);
  });
  return out;
}

test("outside 3DEP a trees tile is not drowned by its zeros: a wood at Le Mose, Piacenza keeps its trees (TalOS's warehouse, 2026-11-07)", async () => {
  const t = tileAt(45.0327, 9.735);
  const key = `${t.z}/${t.x}/${t.y}`;
  const [w, s, e, n] = tileLonLatBounds(t);
  const wood = { elements: [{ type: "way", id: 1, tags: { natural: "wood" }, geometry: [[s, w], [s, e], [n, e], [n, w], [s, w]].map(([lat, lon]) => ({ lat: lat!, lon: lon! })) }] };
  const read: string[] = [];
  const file = async (source: GroundSource, k: string): Promise<Uint8Array> => {
    read.push(source.id);
    if (source.id === DEP3_SOURCE.id) return zerosTiff();
    const json = source.id === OSM_LANDCOVER_SOURCE.id ? wood : { elements: [] };
    if ([OSM_BUILDINGS_SOURCE.id, OSM_FEATURES_SOURCE.id, OSM_LANDCOVER_SOURCE.id].includes(source.id) && k === key) return new TextEncoder().encode(JSON.stringify(json));
    throw Object.assign(new Error(`no ${source.id} ${k}`), { upstream: 404 });
  };
  const ctx = { file, decode: async () => [], fetch: (async () => new Response(null, { status: 404 })) as typeof fetch, takeChm: () => true, userAgent: "test", day: "2026-11-07" };
  const tile = await deriveTreesTile(ctx as never, key);
  assert.ok(tile.trees.length > 0, `the wood's trees stand (${JSON.stringify(tile.dropped)})`);
  assert.equal(tile.dropped?.water ?? 0, 0, "none read as water");
  assert.ok(!read.includes(DEP3_SOURCE.id), "3DEP is not read where it has no data");
});
