// A video file's frame rate, read from its container: the shipped recordings (GStreamer's discoverer says 24/1 for
// each WebM; the MP4s are the same encodes), and built containers for what those files do not show — an NTSC rate,
// a fragmented MP4, a moov after the media read as a head and a tail, a WebM with no DefaultDuration, and the unknown.
//
// Run:  cd packages/applets/video && node --import tsx --test src/frameRate.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readFrameRate } from "./frameRate";

const repo = (p: string) => fileURLToPath(new URL(`../../../../${p}`, import.meta.url));
const read = (p: string) => new Uint8Array(readFileSync(repo(p)));

test("the shipped recordings are 24 fps, MP4 and WebM alike", () => {
  for (const p of ["tests/workbench/fixtures/drives/user-mock-ada/Videos/Balcony timelapse.webm", "tests/workbench/fixtures/video/workcell-loop.webm", "tests/workbench/fixtures/video/workcell-loop.mp4", "tests/workbench/fixtures/video/cnc-loop-1080.mp4"])
    assert.deepEqual(readFrameRate(read(p), p), { fps: 24, exact: [24, 1], source: "container" }, p);
});

// ── built ISO BMFF ──
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type: string, ...body: number[][]) => {
  const payload = body.flat();
  return [...u32(8 + payload.length), ...[...type].map((c) => c.charCodeAt(0)), ...payload];
};
const full = (v = 0, flags = 0) => [v, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255];
const hdlr = (kind: string) => box("hdlr", full(), u32(0), [...kind].map((c) => c.charCodeAt(0)), u32(0), u32(0), u32(0), [0]);
const mdhd = (timescale: number, duration: number) => box("mdhd", full(), u32(0), u32(0), u32(timescale), u32(duration), [0, 0, 0, 0]);
const stts = (...runs: [number, number][]) => box("stts", full(), u32(runs.length), ...runs.map(([c, d]) => [...u32(c), ...u32(d)]));
const trak = (kind: string, timescale: number, duration: number, table: number[], id = 1) =>
  box("trak", box("tkhd", full(), u32(0), u32(0), u32(id), u32(0), u32(duration)), box("mdia", mdhd(timescale, duration), hdlr(kind), box("minf", box("stbl", table))));
const mp4 = (...parts: number[][]) => new Uint8Array([...box("ftyp", [..."isom"].map((c) => c.charCodeAt(0)), u32(0)), ...parts.flat()]);

test("an MP4's video track: the dominant stts delta over the mdhd timescale; the sound track is passed over", () => {
  const ntsc = mp4(box("moov", trak("soun", 48000, 48000, stts([47, 1024])), trak("vide", 30000, 300300, stts([299, 1001], [1, 1000]))));
  assert.deepEqual(readFrameRate(ntsc, "a.mp4"), { fps: 30000 / 1001, exact: [30000, 1001], source: "container" });
  // A variable rate (no delta covers most frames) is its frames over its length: 25 frames in 0.95 s.
  const vfr = mp4(box("moov", trak("vide", 1000, 950, stts([10, 30], [10, 40], [5, 50]))));
  assert.deepEqual(readFrameRate(vfr, "v.mov"), { fps: 26.316, source: "container" });
});

test("a fragmented MP4 (empty stts): the trun's sample durations", () => {
  const trex = box("trex", full(), u32(1), u32(1), u32(0), u32(0), u32(0));
  const moof = box("moof", box("traf", box("tfhd", full(0, 0x20000), u32(1)), box("trun", full(0, 0x100), u32(3), u32(512), u32(512), u32(512))));
  const file = mp4(box("moov", trak("vide", 15360, 0, stts()), box("mvex", trex)), moof);
  assert.deepEqual(readFrameRate(file, "f.mp4"), { fps: 30, exact: [30, 1], source: "container" });
});

test("a moov after the media, read as the file's head and tail joined", () => {
  const head = mp4(box("mdat", new Array(64).fill(7))).slice(0, 40);
  const tail = new Uint8Array(box("moov", trak("vide", 24000, 240240, stts([240, 1001]))));
  const joined = new Uint8Array([...head, ...tail]);
  assert.deepEqual(readFrameRate(joined, "late.mp4"), { fps: 24000 / 1001, exact: [24000, 1001], source: "container" });
});

// ── built Matroska ──
const ebml = (id: number[], body: number[]) => {
  const n = body.length;
  return [...id, 0x01, 0, 0, 0, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body];
};
const uintEl = (id: number[], v: number) => ebml(id, u32(v));
const mkv = (entry: number[], clusters: number[][] = []) =>
  new Uint8Array([
    ...ebml([0x1a, 0x45, 0xdf, 0xa3], []),
    ...ebml([0x18, 0x53, 0x80, 0x67], [...ebml([0x16, 0x54, 0xae, 0x6b], ebml([0xae], entry)), ...clusters.flat()]),
  ]);
const video = [...uintEl([0xd7], 1), ...uintEl([0x83], 1)];
const cluster = (at: number, rel: number[]) => ebml([0x1f, 0x43, 0xb6, 0x75], [...uintEl([0xe7], at), ...rel.flatMap((r) => ebml([0xa3], [0x81, (r >> 8) & 255, r & 255, 0x80, 0]))]);

test("a WebM's DefaultDuration, else its block timestamps counted; no video track, or too few frames, is unknown", () => {
  assert.deepEqual(readFrameRate(mkv([...video, ...uintEl([0x23, 0xe3, 0x83], 41_708_333)]), "a.webm"), { fps: 24000 / 1001, exact: [24000, 1001], source: "container" });
  // Millisecond timestamps of 30 fps round to 33 and 34: the run's average is the rate.
  const ms = Array.from({ length: 30 }, (_, i) => Math.round((i * 1000) / 30));
  assert.deepEqual(readFrameRate(mkv(video, [cluster(0, ms.slice(0, 15)), cluster(500, ms.slice(15).map((t) => t - 500))]), "b.webm"), { fps: 30, exact: [30, 1], source: "container" });
  assert.equal(readFrameRate(mkv([...uintEl([0xd7], 1), ...uintEl([0x83], 2)]), "audio.webm"), null);
  assert.equal(readFrameRate(mkv(video, [cluster(0, [0, 40])]), "short.webm"), null);
  assert.equal(readFrameRate(new Uint8Array(64), "noise.mp4"), null);
});
