// THE PORTABLE LOSSLESS WEBP CODEC, checked against an implementation that is not this one: libwebp.
//
// Decoder: the `.webp` fixtures were written by libwebp (through Python PIL 10.2, `lossless=True`), and each
// `<name>.rgba` beside one is the RGBA that PIL holds for the same picture. Nothing of this package made either file.
//   photo            method 6: predictor, cross-colour and subtract-green transforms, an entropy image
//   photo-fast       method 0, quality 0: what the fastest libwebp path writes
//   palette          12 colours: the colour indexing transform, two indexes to a pixel
//   palette-bundled  3 colours: four indexes to a pixel
//   alpha            alpha from 0 to 255, with colour kept under alpha 0 (`exact=True`)
//   pixel            1 x 1
//   extended         the VP8X container (an EXIF chunk after the VP8L chunk)
//   lossy, lossy-alpha, animated   what this codec refuses
//
// Encoder: a round trip through our own decoder checks the two against each other only. So libwebp also decodes
// what `encodeWebp` writes, in a test that needs python3 with PIL and says so when it is skipped.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { encodePng } from "./png.js";
import { decodeWebp, encodeWebp, isWebp } from "./webp.js";
import { createSurface, defaultDescriptor, wrapSurface, type Surface2D, type SurfaceDescriptor } from "../surface.js";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

const rgba8 = (width: number, height: number): SurfaceDescriptor => ({ ...defaultDescriptor(width, height), sampleFormat: "rgba8" });

/** The first pixel where two RGBA buffers differ, as a message; null when they are equal. */
function difference(got: ArrayLike<number>, want: ArrayLike<number>, width: number): string | null {
  if (got.length !== want.length) return `${got.length} samples for ${want.length}`;
  for (let i = 0; i < want.length; i++) {
    if (got[i] !== want[i]) {
      const p = i >> 2;
      const at = (b: ArrayLike<number>) => [b[p * 4], b[p * 4 + 1], b[p * 4 + 2], b[p * 4 + 3]].join(",");
      return `pixel (${p % width}, ${Math.floor(p / width)}) is ${at(got)} for ${at(want)}`;
    }
  }
  return null;
}

const GOLDEN: Array<{ name: string; width: number; height: number }> = [
  { name: "photo", width: 48, height: 40 },
  { name: "photo-fast", width: 37, height: 29 },
  { name: "palette", width: 45, height: 37 },
  { name: "palette-bundled", width: 33, height: 21 },
  { name: "alpha", width: 41, height: 35 },
  { name: "pixel", width: 1, height: 1 },
  { name: "extended", width: 30, height: 26 },
];

for (const { name, width, height } of GOLDEN) {
  test(`decodes libwebp's ${name}.webp to the pixels libwebp reads`, () => {
    const bytes = fixture(`${name}.webp`);
    assert.ok(isWebp(bytes));
    const decoded = decodeWebp(bytes, rgba8(0, 0));
    assert.deepEqual(decoded.descriptor.extent, { width, height });
    assert.equal(difference(decoded.data, fixture(`${name}.webp.rgba`), width), null);
  });
}

test("the extended container is read, and colour under alpha 0 is kept", () => {
  assert.equal(String.fromCharCode(...fixture("extended.webp").subarray(12, 16)), "VP8X");
  // `alpha.webp` was saved with exact=True: its fully transparent pixels still have a colour, and it must survive.
  const want = fixture("alpha.webp.rgba");
  let coloured = 0;
  for (let i = 0; i < want.length; i += 4) if (want[i + 3] === 0 && want[i]! + want[i + 1]! + want[i + 2]! > 0) coloured++;
  assert.ok(coloured > 50, "the fixture has no coloured transparent pixels");
});

test("a decode into the default float surface is the same picture", () => {
  const decoded = decodeWebp(fixture("alpha.webp"));
  assert.equal(decoded.descriptor.sampleFormat, "rgba32f");
  const bytes = Array.from(decoded.data, (v) => Math.round(v * 255));
  assert.equal(difference(bytes, fixture("alpha.webp.rgba"), 41), null);
});

test("lossy and animated WebP are refused by name", () => {
  assert.throws(() => decodeWebp(fixture("lossy.webp")), /lossy WebP \(VP8\) is not decoded here/);
  // Lossy with alpha is a VP8X file holding ALPH and VP8 chunks.
  assert.throws(() => decodeWebp(fixture("lossy-alpha.webp")), /lossy WebP \(VP8\) is not decoded here/);
  assert.throws(() => decodeWebp(fixture("animated.webp")), /animated WebP \(ANIM\/ANMF\) is not decoded here/);
  assert.throws(() => decodeWebp(new Uint8Array([1, 2, 3])), /not a WebP/);
  assert.equal(isWebp(fixture("quadrants-q90.jpg")), false);
});

test("a file cut short throws instead of decoding to a picture", () => {
  const bytes = fixture("photo.webp");
  for (const keep of [0.3, 0.6, 0.9]) {
    const cut = bytes.slice(0, Math.floor(bytes.length * keep));
    assert.throws(() => decodeWebp(cut), /webp: /, `kept ${keep} of the file`);
  }
});

// ── the encoder ──────────────────────────────────────────────────────────────────────────────────

function picture(width: number, height: number, at: (x: number, y: number) => [number, number, number, number]): Surface2D {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 4);
  return wrapSurface(rgba8(width, height), data);
}

/** A fixed pseudo-random sequence, so the pictures are the same on every run. */
function random(seed: number): () => number {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
}

function pictures(): Record<string, Surface2D> {
  const r = random(7);
  const five: Array<[number, number, number, number]> = [[255, 255, 255, 255], [0, 0, 0, 255], [200, 30, 30, 255], [30, 30, 200, 128], [9, 200, 90, 0]];
  return {
    gradient: picture(64, 48, (x, y) => [x * 4, y * 5, (x + y) * 2, 255]),
    noise: picture(40, 30, () => [r(), r(), r(), r()]),
    "noisy-photo": picture(97, 61, (x, y) => [128 + 100 * Math.sin(x / 9) + (r() >> 5), 128 + 100 * Math.cos(y / 7) + (r() >> 5), (x * y) >> 4, 255]),
    flat: picture(50, 50, () => [12, 34, 56, 255]),
    "flat-translucent": picture(9, 9, () => [12, 34, 56, 78]),
    // Colour under alpha 0 differs from pixel to pixel, so an encoder that clears it does not round-trip.
    alpha: picture(33, 27, (x, y) => [x * 7, y * 9, x ^ y, (x + y) % 3 === 0 ? 0 : (x * 8) & 255]),
    "one-pixel": picture(1, 1, () => [1, 2, 3, 4]),
    "one-opaque-pixel": picture(1, 1, () => [250, 251, 252, 255]),
    wide: picture(257, 3, (x, y) => [x, x >> 1, y * 80, 255]),
    tall: picture(3, 257, (x, y) => [y, y >> 1, x * 80, 200]),
    "one-row-of-noise": picture(131, 1, () => [r(), r(), r(), 255]),
    "five-colours": picture(41, 23, (x, y) => five[((x >> 2) + y * 3) % 5]!),
    "two-colours": picture(19, 17, (x, y) => ((x + (y >> 1)) % 4 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    // More than 256 colours, yet long repeats: backward references over literal pixels.
    "repeated-tile": picture(120, 40, (x, y) => [(x % 24) * 10, (y % 8) * 30, ((x % 24) * (y % 8)) & 255, 255]),
    // Past the 4096-pixel limit of one backward reference, and a narrow picture for the distance map.
    "long-run": picture(300, 60, (x, y) => (y < 30 ? [7, 7, 7, 255] : [x, y, x + y, 255])),
    narrow: picture(2, 300, (x, y) => [(y % 7) * 30, x * 255, y & 255, 255]),
  };
}

test("encodeWebp round-trips through decodeWebp, every pixel exact", () => {
  for (const [name, source] of Object.entries(pictures())) {
    const { width, height } = source.descriptor.extent;
    const bytes = encodeWebp(source);
    assert.ok(isWebp(bytes), name);
    const decoded = decodeWebp(bytes, rgba8(0, 0));
    assert.deepEqual(decoded.descriptor.extent, { width, height }, name);
    assert.equal(difference(decoded.data, source.data, width), null, name);
  }
});

const PYTHON_DECODE = `
import sys, glob
from PIL import Image
for path in sorted(glob.glob(sys.argv[1] + "/*.webp")):
    im = Image.open(path)
    im.load()
    open(path + ".rgba", "wb").write(im.convert("RGBA").tobytes())
    print(path.split("/")[-1], im.size[0], im.size[1], im.mode)
`;

const libwebp = spawnSync("python3", ["-c", "from PIL import features; import sys; sys.exit(0 if features.check('webp') else 1)"]);

test(
  "libwebp decodes what encodeWebp writes to exactly the source pixels",
  { skip: libwebp.status === 0 ? false : "python3 with PIL and its WebP support is not on this machine" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "commandagi-webp-"));
    try {
      const sources = pictures();
      for (const [name, source] of Object.entries(sources)) writeFileSync(join(dir, `${name}.webp`), encodeWebp(source));
      const run = spawnSync("python3", ["-c", PYTHON_DECODE, dir], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      const seen = new Map(run.stdout.trim().split("\n").map((line) => {
        const [file, width, height, mode] = line.split(" ");
        return [file!.replace(/\.webp$/, ""), { width: Number(width), height: Number(height), mode }] as const;
      }));
      for (const [name, source] of Object.entries(sources)) {
        const { width, height } = source.descriptor.extent;
        const read = seen.get(name);
        assert.ok(read, `libwebp did not open ${name}`);
        assert.deepEqual([read.width, read.height], [width, height], name);
        assert.equal(difference(new Uint8Array(readFileSync(join(dir, `${name}.webp.rgba`))), source.data, width), null, name);
        // libwebp reports alpha from the header's alpha_is_used bit.
        let opaque = true;
        for (let i = 3; i < source.data.length; i += 4) if (source.data[i] !== 255) opaque = false;
        assert.equal(read.mode, opaque ? "RGB" : "RGBA", `${name}: alpha_is_used`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("the container is RIFF/WEBP/VP8L, even in length, with alpha_is_used set only for a picture with alpha", () => {
  for (const [name, source] of Object.entries(pictures())) {
    const bytes = encodeWebp(source);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(String.fromCharCode(...bytes.subarray(0, 4), ...bytes.subarray(8, 16)), "RIFFWEBPVP8L", name);
    assert.equal(bytes.length % 2, 0, name);
    assert.equal(view.getUint32(4, true), bytes.length - 8, name);
    const chunk = view.getUint32(16, true);
    assert.ok(chunk === bytes.length - 20 || chunk === bytes.length - 21, name);
    assert.equal(bytes[20], 0x2f, name);
    const header = view.getUint32(21, true);
    const { width, height } = source.descriptor.extent;
    assert.deepEqual([(header & 0x3fff) + 1, ((header >> 14) & 0x3fff) + 1, header >>> 29], [width, height, 0], name);
    let opaque = true;
    for (let i = 3; i < source.data.length; i += 4) if (source.data[i] !== 255) opaque = false;
    assert.equal((header >> 28) & 1, opaque ? 0 : 1, name);
  }
});

test("the encoder compresses: a flat picture is a few bytes, a gradient is far below its PNG", () => {
  const flat = encodeWebp(picture(256, 256, () => [10, 120, 230, 255]));
  assert.ok(flat.length < 200, `a flat 256 x 256 picture took ${flat.length} bytes`);

  // 65536 different colours, so nothing repeats: only prediction makes this small.
  const gradient = picture(256, 256, (x, y) => [x, y, (x + y) >> 1, 255]);
  const webp = encodeWebp(gradient);
  const png = encodePng(gradient);
  assert.ok(webp.length * 20 < png.length, `the gradient took ${webp.length} bytes; its PNG takes ${png.length}`);
  assert.ok(webp.length * 100 < gradient.data.length, `the gradient took ${webp.length} of ${gradient.data.length} raw bytes`);

  // A photograph has noise, which nothing compresses away; it still has to beat the raw samples clearly.
  const r = random(3);
  const photo = picture(256, 256, (x, y) => [128 + 90 * Math.sin(x / 30) + (r() >> 5), 128 + 90 * Math.cos(y / 40) + (r() >> 5), 128 + 60 * Math.sin((x + y) / 50) + (r() >> 5), 255]);
  const size = encodeWebp(photo).length;
  assert.ok(size * 2 < photo.data.length, `the photograph took ${size} of ${photo.data.length} raw bytes`);
});

test("a float surface is written at 8 bits a channel, as encodePng writes it", () => {
  const source = createSurface(defaultDescriptor(5, 4));
  for (let i = 0; i < source.data.length; i++) source.data[i] = ((i * 37) % 300) / 280 - 0.02; // some samples outside 0..1
  const decoded = decodeWebp(encodeWebp(source), rgba8(0, 0));
  const want = Array.from(source.data, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
  assert.equal(difference(decoded.data, want, 5), null);
});

test("a picture larger than a WebP can be is refused by name", () => {
  assert.throws(() => encodeWebp(createSurface(rgba8(16384, 1))), /a WebP is 1 to 16383 pixels on a side/);
  assert.throws(() => encodeWebp(createSurface(rgba8(0, 4))), /a WebP is 1 to 16383 pixels on a side/);
  // The largest side is written and read back.
  const widest = picture(16383, 1, (x) => [x & 255, x >> 8, 0, 255]);
  assert.equal(difference(decodeWebp(encodeWebp(widest), rgba8(0, 0)).data, widest.data, 16383), null);
});
