// THE PORTABLE PNG CODEC, checked against an implementation that is not this one.
//
// Moved here with the codec itself (it used to live in app-photo, then in @commandagi/document). A PNG
// bitstream is neither photo-specific nor document-specific; it is an image codec and belongs with the
// image layer it produces.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync as nodeDeflate, inflateSync as nodeInflate } from "node:zlib";
import { test } from "node:test";

import { decodePng, encodePng } from "./png.js";
import { createSurface, defaultDescriptor } from "../surface.js";
import { fillSurface } from "../ops.js";
import type { Surface2D } from "../surface.js";

const close = (a: number, b: number, eps = 1e-4): void =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (+/-${eps})`);

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

const blank = (w: number, h: number): Surface2D => createSurface(defaultDescriptor(w, h));
const filled = (w: number, h: number, c: [number, number, number, number]): Surface2D => {
  const s = blank(w, h);
  fillSurface(s, c);
  return s;
};

test("PNG round-trips through the portable codec", () => {
  // Not a flat fill: a flat image round-trips through almost any broken filter/stride handling. This
  // has a different value in every channel of every pixel, so a row-filter or stride bug shows up.
  const src = blank(5, 3);
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 5; x++) {
      const i = (y * 5 + x) * 4;
      src.data[i] = ((x * 37) % 256) / 255;
      src.data[i + 1] = ((y * 91) % 256) / 255;
      src.data[i + 2] = ((x * y * 13) % 256) / 255;
      src.data[i + 3] = ((x + y) % 2 ? 255 : 128) / 255;
    }
  }
  const decoded = decodePng(encodePng(src));
  assert.equal(decoded.descriptor.extent.width, 5);
  assert.equal(decoded.descriptor.extent.height, 3);
  // 8-bit is the wire format, so the tolerance is one quantisation step and no more.
  for (let i = 0; i < src.data.length; i++) close(decoded.data[i]!, src.data[i]!, 1 / 255 + 1e-6);
});

/**
 * PNG's IDAT is a ZLIB stream, checked against an implementation that is not this one.
 *
 * The round-trip test above cannot see this and never could: it encodes and decodes with the same two
 * functions, so a codec that wrapped IDAT in nothing at all — which this one did until 2026-08-17 —
 * round-trips perfectly and cannot open or be opened by anything else in the world. The anchor here is
 * `node:zlib`, a separate implementation of RFC 1950, on both sides:
 *
 *   - a PNG whose IDAT `node:zlib` compressed must DECODE, which no raw-deflate reader can do;
 *   - the IDAT this codec WRITES must inflate under `node:zlib`, which a raw-deflate writer cannot.
 *
 * Either half alone would have caught the bug. Both are here because the two halves failed
 * independently and a fix to one would have left the other silently wrong.
 */
test("IDAT is a zlib stream, both directions, against node:zlib", () => {
  const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i]!;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)), false);
    return out;
  };

  // A 2x1 RGBA image — one opaque red pixel, one half-transparent green — built by hand and compressed
  // by node:zlib, so nothing in this package touched the bytes on the way in.
  const rows = new Uint8Array([0, 255, 0, 0, 255, 0, 255, 0, 128]);
  const ihdr = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(nodeDeflate(Buffer.from(rows)))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const foreign = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    foreign.set(p, o);
    o += p.length;
  }
  const decoded = decodePng(foreign);
  assert.equal(decoded.descriptor.extent.width, 2);
  assert.equal(decoded.descriptor.extent.height, 1);
  close(decoded.data[0]!, 1, 1 / 255 + 1e-6);
  close(decoded.data[3]!, 1, 1 / 255 + 1e-6);
  close(decoded.data[5]!, 1, 1 / 255 + 1e-6);
  close(decoded.data[7]!, 128 / 255, 1 / 255 + 1e-6);

  // And the other direction: pull this codec's own IDAT out and inflate it with node:zlib.
  const mine = encodePng(filled(3, 2, [1, 0, 0, 1]));
  const view = new DataView(mine.buffer, mine.byteOffset, mine.byteLength);
  let at = 8;
  let idat: Uint8Array | null = null;
  while (at < mine.length) {
    const len = view.getUint32(at, false);
    const type = String.fromCharCode(mine[at + 4]!, mine[at + 5]!, mine[at + 6]!, mine[at + 7]!);
    if (type === "IDAT") idat = mine.subarray(at + 8, at + 8 + len);
    if (type === "IEND") break;
    at += 12 + len;
  }
  assert.ok(idat, "encodePng wrote no IDAT");
  // 0x78 is the zlib CMF for a 32K-window deflate stream — the byte a raw-deflate writer never emits.
  assert.equal(idat![0], 0x78);
  assert.equal(nodeInflate(Buffer.from(idat!)).length, (3 * 4 + 1) * 2);
});

test("the codec refuses a header outside the specification's table, by name", () => {
  assert.throws(() => decodePng(new Uint8Array([1, 2, 3])), /not a PNG/);
  // The message must name the reason, because a decoder that guesses here produces a picture that is wrong in a way
  // nobody can see. Truecolour with alpha exists at 8 and 16 bits only.
  const png = encodePng(filled(1, 1, [1, 0, 0, 1]));
  png[24] = 4; // IHDR bit depth
  assert.throws(() => decodePng(png), /unsupported PNG bit depth 4 for color type 6/);
  png[24] = 8;
  png[25] = 5; // IHDR colour type
  assert.throws(() => decodePng(png), /unsupported PNG color type 5/);
  png[25] = 6;
  png[28] = 2; // IHDR interlace method: 0 is sequential, 1 is Adam7
  assert.throws(() => decodePng(png), /unsupported PNG interlace method 2/);
});

/**
 * Every colour type, bit depth and interlace the decoder reads, against the tool that wrote the file.
 *
 * `<name>.png.rgba` is 8-bit RGBA and `<name>.png.rgba16` is 16-bit big-endian RGBA, as the writing tool reads its
 * own file back: ImageMagick 6 (`convert -interlace PNG`, then `convert … rgba:`) for the Adam7 files and the 16-bit
 * ones, Python PIL 10.2 for the rest. PIL does not write Adam7.
 *   adam7-rgba8    13 x 11, so the late passes have odd sizes
 *   adam7-3x2      smaller than one 8 x 8 Adam7 block: most passes are empty and have no filter byte
 *   adam7-grey1    one bit a pixel: pass rows that do not end on a byte
 *   adam7-rgba16, grey16   samples whose low byte is not a copy of the high byte
 *   palette-2bit-trns      four indexes to a byte, one index transparent through tRNS
 */
const GOLDEN: Array<{ name: string; width: number; height: number; depth: number; colorType: number; interlace: number }> = [
  { name: "adam7-rgba8", width: 13, height: 11, depth: 8, colorType: 6, interlace: 1 },
  { name: "adam7-rgba16", width: 25, height: 20, depth: 16, colorType: 6, interlace: 1 },
  { name: "adam7-grey8", width: 21, height: 17, depth: 8, colorType: 0, interlace: 1 },
  { name: "adam7-grey1", width: 21, height: 17, depth: 1, colorType: 0, interlace: 1 },
  { name: "adam7-palette", width: 23, height: 19, depth: 8, colorType: 3, interlace: 1 },
  { name: "adam7-3x2", width: 3, height: 2, depth: 8, colorType: 6, interlace: 1 },
  { name: "palette-2bit-trns", width: 17, height: 13, depth: 2, colorType: 3, interlace: 0 },
  { name: "grey-alpha8", width: 15, height: 12, depth: 8, colorType: 4, interlace: 0 },
  { name: "rgb8", width: 16, height: 9, depth: 8, colorType: 2, interlace: 0 },
  { name: "grey16", width: 9, height: 14, depth: 16, colorType: 0, interlace: 0 },
];

for (const golden of GOLDEN) {
  const kind = `${golden.interlace ? "Adam7" : "sequential"}, colour type ${golden.colorType}, ${golden.depth}-bit`;
  test(`decodes ${golden.name}.png (${kind}) to the pixels its writer reads`, () => {
    const bytes = fixture(`${golden.name}.png`);
    // The header is what the test's name says, so a regenerated fixture cannot quietly stop covering its case.
    assert.deepEqual(
      { depth: bytes[24], colorType: bytes[25], interlace: bytes[28] },
      { depth: golden.depth, colorType: golden.colorType, interlace: golden.interlace },
    );
    const wide = golden.depth === 16;
    // 16-bit samples need the float surface; 8 bits and fewer are exact in bytes.
    const decoded = decodePng(bytes, wide ? undefined : { ...defaultDescriptor(0, 0), sampleFormat: "rgba8" });
    assert.deepEqual(decoded.descriptor.extent, { width: golden.width, height: golden.height });
    const file = fixture(`${golden.name}.png.rgba${wide ? "16" : ""}`);
    const want = wide ? Array.from({ length: file.length / 2 }, (_, i) => (file[i * 2]! << 8) | file[i * 2 + 1]!) : Array.from(file);
    const got = Array.from(decoded.data, (v) => (wide ? Math.round(v * 65535) : v));
    assert.equal(got.length, want.length);
    for (let i = 0; i < want.length; i += 4) {
      const where = `pixel (${(i >> 2) % golden.width}, ${Math.floor((i >> 2) / golden.width)})`;
      assert.deepEqual(got.slice(i, i + 4), want.slice(i, i + 4), where);
    }
  });
}

test("the PNG fixtures hold what their cases need", () => {
  const has = (name: string, chunk: string): boolean => Buffer.from(fixture(`${name}.png`)).includes(chunk, 0, "latin1");
  assert.ok(has("palette-2bit-trns", "tRNS"));
  assert.ok(has("adam7-palette", "PLTE"));
  // Real 16-bit data: a decoder that reads only the high byte of a sample fails on these files.
  for (const name of ["adam7-rgba16", "grey16"]) {
    const file = fixture(`${name}.png.rgba16`);
    let uneven = 0;
    for (let i = 0; i < file.length; i += 2) if (file[i] !== file[i + 1]) uneven++;
    assert.ok(uneven > file.length / 8, `${name}: ${uneven} of ${file.length / 2} samples use their low byte`);
  }
  const transparent = fixture("palette-2bit-trns.png.rgba").filter((v, i) => i % 4 === 3 && v === 0).length;
  assert.ok(transparent > 20, `${transparent} transparent pixels`);
});

test("a raster shorter than IHDR declares THROWS, rather than decoding to black", () => {
  // The silent version of this is the worst outcome available: `raw.slice()` past the end yields a
  // short row, `row[si]` is `undefined`, `undefined / 255` is `NaN`, and `setSample` writes `NaN * 255`
  // into a Uint8ClampedArray — which clamps to 0. The image comes back wrong and looks deliberate.
  //
  // The IHDR here says 2x2 and the IDAT carries ONE scanline, compressed by node:zlib so the stream is
  // well formed and only the pixel count disagrees. A truncated DOWNLOAD would break the zlib stream
  // instead and `unzlibSync` would throw on its own; this is the case that used to reach the pixels.
  const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i]!;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)), false);
    return out;
  };

  // 2x2 RGBA declared; one filter byte + two RGBA pixels supplied — half the raster.
  const oneRow = new Uint8Array([0, 255, 0, 0, 255, 0, 255, 0, 255]);
  const ihdr = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", new Uint8Array(nodeDeflate(Buffer.from(oneRow)))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const part of parts) {
    bytes.set(part, o);
    o += part.length;
  }
  assert.throws(() => decodePng(bytes), /truncated/);
});
