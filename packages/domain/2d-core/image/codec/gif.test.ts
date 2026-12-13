// THE PORTABLE GIF DECODER, checked against implementations that are not this one: PIL and ImageMagick.
//
// Each `<name>.gif.rgba` is the RGBA that Python PIL 10.2 holds for the first frame of `<name>.gif`.
//   plain               GIF87a, a global table of 64 colours, written by PIL; the code size grows several times
//   interlaced          interlaced, 29 rows (the four passes have different lengths), written by PIL
//   interlaced-magick   interlaced, written by ImageMagick 6
//   transparent         GIF89a, a graphic control extension with a transparent index, written by PIL
//   animated            three frames, written by PIL; the first one is expected
//   local-table-offset  PIL's `plain.gif` with its container fields edited by the fixture script: no global table,
//                       a local one, a 52 x 41 screen, the frame at (7, 5). No tool here writes that layout for a
//                       first frame. The LZW data is PIL's, and PIL reads the frame of the edited file as the source.
//   deferred-clear      an LZW stream that fills the code table and sends 1202 more codes without a clear code. PIL
//                       and ImageMagick both clear, so the fixture script wrote this stream; PIL and ImageMagick both
//                       read it back as the source pixels, and those are the expected pixels (kept deflated).
//
// One rule here is ours and not the tools': a transparent pixel, and a pixel the frame does not cover, is transparent
// BLACK. PIL keeps the palette colour under a transparent index. So where the expected alpha is 0, only that is
// compared, and our colour there must be zero.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { test } from "node:test";

import { decodeGif, isGif } from "./gif.js";
import { defaultDescriptor, type SurfaceDescriptor } from "../surface.js";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

const rgba8: SurfaceDescriptor = { ...defaultDescriptor(0, 0), sampleFormat: "rgba8" };

interface Golden {
  name: string;
  width: number;
  height: number;
  version: "GIF87a" | "GIF89a";
  /** How many pixels the tool reads as transparent; the test fails when a fixture stops exercising its case. */
  transparent: number;
  expected?: () => Uint8Array;
}

const GOLDEN: Golden[] = [
  { name: "plain", width: 40, height: 30, version: "GIF87a", transparent: 0 },
  { name: "interlaced", width: 34, height: 29, version: "GIF87a", transparent: 0 },
  { name: "interlaced-magick", width: 31, height: 27, version: "GIF89a", transparent: 0 },
  { name: "transparent", width: 26, height: 22, version: "GIF89a", transparent: 70 },
  { name: "animated", width: 20, height: 16, version: "GIF89a", transparent: 0 },
  { name: "local-table-offset", width: 52, height: 41, version: "GIF87a", transparent: 52 * 41 - 40 * 30 },
  {
    name: "deferred-clear",
    width: 80,
    height: 72,
    version: "GIF87a",
    transparent: 0,
    expected: () => new Uint8Array(inflateSync(fixture("deferred-clear.gif.rgba.zz"))),
  },
];

for (const golden of GOLDEN) {
  test(`decodes the first frame of ${golden.name}.gif to the pixels its writer reads`, () => {
    const bytes = fixture(`${golden.name}.gif`);
    assert.ok(isGif(bytes));
    assert.equal(String.fromCharCode(...bytes.subarray(0, 6)), golden.version);
    const decoded = decodeGif(bytes, rgba8);
    assert.deepEqual(decoded.descriptor.extent, { width: golden.width, height: golden.height });
    const want = golden.expected ? golden.expected() : fixture(`${golden.name}.gif.rgba`);
    assert.equal(decoded.data.length, want.length);
    let transparent = 0;
    for (let i = 0; i < want.length; i += 4) {
      const where = `pixel (${(i >> 2) % golden.width}, ${Math.floor((i >> 2) / golden.width)})`;
      const got = [decoded.data[i], decoded.data[i + 1], decoded.data[i + 2], decoded.data[i + 3]];
      if (want[i + 3] === 0) {
        transparent++;
        assert.deepEqual(got, [0, 0, 0, 0], `${where} is transparent`);
      } else assert.deepEqual(got, [want[i], want[i + 1], want[i + 2], want[i + 3]], where);
    }
    assert.equal(transparent, golden.transparent);
  });
}

test("the fixtures are the variants their names say", () => {
  const flags = (name: string): { global: boolean; local: boolean; interlaced: boolean } => {
    const bytes = fixture(`${name}.gif`);
    const global = (bytes[10]! & 0x80) !== 0;
    let at = 13 + (global ? 3 << ((bytes[10]! & 7) + 1) : 0);
    // Step over extensions to the first image descriptor.
    while (bytes[at] === 0x21) {
      at += 2;
      while (bytes[at]) at += bytes[at]! + 1;
      at++;
    }
    assert.equal(bytes[at], 0x2c, name);
    return { global, local: (bytes[at + 9]! & 0x80) !== 0, interlaced: (bytes[at + 9]! & 0x40) !== 0 };
  };
  assert.deepEqual(flags("plain"), { global: true, local: false, interlaced: false });
  assert.equal(flags("interlaced").interlaced, true);
  assert.equal(flags("interlaced-magick").interlaced, true);
  assert.deepEqual(flags("local-table-offset"), { global: false, local: true, interlaced: false });
  // More than one image descriptor's worth of frames.
  assert.ok(fixture("animated.gif").filter((b) => b === 0x2c).length >= 3);
});

test("a decode into the default float surface is the same picture", () => {
  const decoded = decodeGif(fixture("plain.gif"));
  assert.equal(decoded.descriptor.sampleFormat, "rgba32f");
  assert.deepEqual(Array.from(decoded.data, (v) => Math.round(v * 255)), Array.from(fixture("plain.gif.rgba")));
});

test("what is not a GIF, or not a whole one, throws by name", () => {
  assert.throws(() => decodeGif(new Uint8Array([1, 2, 3])), /not a GIF/);
  assert.equal(isGif(fixture("quadrants-q90.jpg")), false);
  const bytes = fixture("plain.gif");
  // Cut inside the image data: fewer pixels than the frame declares.
  assert.throws(() => decodeGif(bytes.slice(0, bytes.length - 300)), /gif: the image data (is truncated|ends after \d+ of 1200 pixels)/);
  // Cut before any image.
  assert.throws(() => decodeGif(bytes.slice(0, 13 + 3 * 64)), /gif: the file has no image/);
});
