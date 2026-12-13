// The water worker's answer is the page's: a captured OSM answer (the Golden Gate's south end, fixtures/golden-gate-south.json)
// and a CUDEM file built the way NCEI's are, through the worker's messages (arrays cloned with transfer, as postMessage
// does) and through the function the page ran before (`wetTile`, with the features and the CUDEM files read directly).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CUDEM_BASE, cudemTileName } from "@commandagi/geo-core/cudem";
import { smallCudem } from "@commandagi/geo-core/cudem-fixture";
import { tileNorthWest, type TileCoord } from "@commandagi/geo-core/terrain";
import { osmFeatures, type MaskHeights } from "@commandagi/geo-core/water";
import { CudemBed } from "./waterSources";
import { WaterEngine, askTransfer, wetTile, type BedGrid, type WaterAsk, type WaterAnswer, type WaterRequest, type WetAsk } from "./waterJob";

const answer = JSON.parse(readFileSync(new URL("../../../../../domain/geo-core/src/fixtures/golden-gate-south.json", import.meta.url), "utf8")).features as Parameters<typeof osmFeatures>[0];
const T: TileCoord = { z: 16, x: 10471, y: 25322 };
const nw = tileNorthWest(T);
// 16 pixels of 0.0005° (a little over a tile and a half), the bed 1.5 m under the surface at the west and 3 m at the east
// (shallower than the 4 m cap, and than the terrain tiles' floor of −20 m).
const file = smallCudem((x) => -1.5 - x / 10, { west: nw.lonDeg - 0.001, north: nw.latDeg + 0.001, pixel: 0.0005 });
const name = `ncei19_${cudemTileName(nw.latDeg - 0.002, nw.lonDeg + 0.002)}_2022v1.tif`;

const fakeFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input), "https://page.example");
  if (url.searchParams.has("list")) return new Response(`${CUDEM_BASE}/${name}\n`);
  assert.equal(url.searchParams.get("file"), name);
  const start = Number(url.searchParams.get("start")), length = Number(url.searchParams.get("length"));
  return new Response(file.slice(start, start + length));
}) as typeof fetch;

const bytes = () => new TextEncoder().encode(JSON.stringify(answer)).buffer as ArrayBuffer;
const heights = (): MaskHeights => ({ data: Float32Array.from({ length: 64 * 64 }, (_, i) => -2 - (i % 64) / 16), px: 64, edge: false, source: "terrarium" });
const bed = (): BedGrid => ({ tile: { z: 12, x: 654, y: 1582 }, grid: new Float32Array(33 * 33).fill(-20) });
const wet = (over: Partial<WetAsk>): WetAsk => ({ t: T, levelM: 0, n: 128, featuresKey: "16/10471/25322", heights: heights(), bed: bed(), ...over });

/** What `postMessage` does to an ask: structured clone, the transfer list's buffers moved and left empty here. */
const sent = <A extends WaterRequest>(ask: A): A => structuredClone(ask, { transfer: askTransfer(ask) });

let id = 0;
async function through(engine: WaterEngine, ask: WaterRequest): Promise<WaterAnswer> {
  const { answer: a, transfer } = await engine.handle({ ...sent(ask), id: ++id } as WaterAsk);
  return structuredClone(a, { transfer });
}

test("the worker's mask and depth are the page's own, with CUDEM's bed and without", async () => {
  const features = osmFeatures(answer);
  const files = await new CudemBed(fakeFetch).load(nw.latDeg - 0.01, nw.lonDeg - 0.01, nw.latDeg + 0.01, nw.lonDeg + 0.01);
  assert.equal(files.length, 1, "the file that covers the tile is found through the index and read by range");

  const engine = new WaterEngine(fakeFetch);
  assert.deepEqual(await through(engine, { features: "16/10471/25322", bytes: bytes() }), { id, held: true });
  const read = await through(engine, { cudem: "16/10471/25322", box: [nw.latDeg - 0.01, nw.lonDeg - 0.01, nw.latDeg + 0.01, nw.lonDeg + 0.01] });
  assert.ok("files" in read && read.files === 1 && read.blocks > 0);

  for (const withCudem of [false, true]) {
    const expected = wetTile(wet({}), features, withCudem ? files : []);
    assert.ok(expected.mask && expected.mask.counts.water > 0, "the fixture holds water");
    const got = await through(engine, { wet: wet(withCudem ? { cudemKey: "16/10471/25322" } : {}) });
    assert.ok("mask" in got);
    assert.deepEqual(got.mask, expected.mask);
    assert.deepEqual(got.rg, expected.rg);
    assert.deepEqual(got.heights, heights().data, "the heights come back as they went");
    // The depth is read: some water is shallower than the cap, and CUDEM's bed (shallower than the terrain tiles' −20 m) shows.
    const greens = [...got.rg!].filter((_, i) => i % 2 === 1);
    assert.ok(greens.some((g) => g > 0), "some water has a depth");
    if (withCudem) assert.notDeepEqual(got.rg, wetTile(wet({}), features, []).rg, "CUDEM's bed changes the depth");
  }
});

test("a provisional mask goes through the worker as it is, and a lost features tile comes back with its heights", async () => {
  const engine = new WaterEngine(fakeFetch);
  const features = osmFeatures(answer);
  const mask = wetTile(wet({}), features, []).mask!;
  const given = wet({ featuresKey: undefined, heights: undefined, mask: structuredClone(mask), n: mask.n });
  const expected = wetTile({ ...given, mask: structuredClone(mask) }, null, []);
  const got = await through(engine, { wet: given });
  assert.ok("mask" in got);
  assert.deepEqual(got.mask, expected.mask);
  assert.deepEqual(got.rg, expected.rg);

  const lost = await through(engine, { wet: wet({}) });
  assert.ok("error" in lost && lost.error === "features not held");
  assert.deepEqual(lost.heights, heights().data);
});

test("the arrays go as transfers: the page's copies are left empty, not copied", () => {
  const h = heights();
  const ask = { wet: wet({ heights: h, mask: wetTile(wet({}), osmFeatures(answer), []).mask! }) };
  const buffers = askTransfer(ask);
  assert.equal(buffers.length, 2);
  structuredClone(ask, { transfer: buffers });
  assert.equal((h.data as Float32Array).buffer.byteLength, 0);
});
