// THE PORTABLE JPEG DECODER, checked against an implementation that is not this one.
//
// The fixtures were encoded by macOS ImageIO (`sips`) from a KNOWN source image: four quadrants of
// pure red, green, blue and mid-grey. So both ends of the check are independent of this code — the
// colours come from the source, and the bitstream comes from Apple's encoder. A round trip through our
// own encoder (jpeg-encode.ts) would check the two against each other only, which is the same
// reason the PNG suite anchors its IDAT on `node:zlib`.
//
// The q90 fixture is 4:2:0 (sampling factors 0x22/0x11/0x11) with a restart interval of 4, so these
// two files exercise the two parts a naive decoder gets wrong: chroma upsampling and restart markers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { decodeJpeg, decodeJpegRaw, isJpeg } from "./jpeg.js";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

/** The source image the fixtures were encoded FROM — the values this decoder has to recover. */
const KNOWN: Array<{ x: number; y: number; rgb: [number, number, number]; what: string }> = [
  { x: 16, y: 16, rgb: [255, 0, 0], what: "top-left is pure red" },
  { x: 48, y: 16, rgb: [0, 255, 0], what: "top-right is pure green" },
  { x: 16, y: 48, rgb: [0, 0, 255], what: "bottom-left is pure blue" },
  { x: 48, y: 48, rgb: [128, 128, 128], what: "bottom-right is mid grey" },
];

test("decodes a 4:2:0 JPEG with restart markers, recovering the source colours", () => {
  const img = decodeJpegRaw(fixture("quadrants-q90.jpg"));
  assert.equal(img.width, 64);
  assert.equal(img.height, 64);
  assert.equal(img.components, 3);

  for (const { x, y, rgb, what } of KNOWN) {
    const i = (y * img.width + x) * 3;
    for (let c = 0; c < 3; c++) {
      // Well inside a quadrant, quality 90: the only error is quantisation, a couple of levels.
      assert.ok(
        Math.abs(img.data[i + c]! - rgb[c]!) <= 4,
        `${what}: channel ${c} decoded ${img.data[i + c]} for ${rgb[c]}`,
      );
    }
  }
});

test("a LOWER quality file still decodes to the same picture, only noisier", () => {
  // Quality 30 changes the quantisation tables completely. If the decoder were reading the tables
  // wrongly — or ignoring them — this would not merely be noisier, it would be a different image.
  const img = decodeJpegRaw(fixture("quadrants-q30.jpg"));
  for (const { x, y, rgb, what } of KNOWN) {
    const i = (y * img.width + x) * 3;
    for (let c = 0; c < 3; c++) {
      assert.ok(
        Math.abs(img.data[i + c]! - rgb[c]!) <= 12,
        `${what} at q30: channel ${c} decoded ${img.data[i + c]} for ${rgb[c]}`,
      );
    }
  }
});

test("chroma subsampling is upsampled, not dropped — the quadrant edges are where they should be", () => {
  // At 4:2:0 the chroma planes are 32x32 for a 64x64 image. A decoder that forgot to upsample would
  // put the colour boundary at x=16 instead of x=32, which is exactly the bug this catches.
  const img = decodeJpegRaw(fixture("quadrants-q90.jpg"));
  const at = (x: number, y: number): number[] => {
    const i = (y * img.width + x) * 3;
    return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!];
  };
  assert.ok(at(28, 16)[0]! > 200, "still red just left of the vertical boundary");
  assert.ok(at(36, 16)[1]! > 200, "already green just right of it");
  assert.ok(at(16, 28)[2]! < 60, "still red just above the horizontal boundary");
  assert.ok(at(16, 36)[2]! > 200, "already blue just below it");
});

test("decodeJpeg produces an opaque surface at the file's own extent", () => {
  const s = decodeJpeg(fixture("quadrants-q90.jpg"));
  assert.deepEqual([s.descriptor.extent.width, s.descriptor.extent.height], [64, 64]);
  // JPEG has no alpha channel. Inventing one from a colour key is a guess this codec does not make.
  for (let i = 3; i < s.data.length; i += 4) assert.equal(s.data[i], 1);
});

test("it refuses the variants it does not handle, BY NAME", () => {
  assert.equal(isJpeg(new Uint8Array([1, 2, 3, 4])), false);
  assert.throws(() => decodeJpegRaw(new Uint8Array([1, 2, 3, 4])), /not a JPEG/);

  // A progressive frame header (SOF2) on an otherwise valid file. A decoder that treated it as
  // baseline would produce a picture that is wrong in a way nobody can see until it is exported.
  const progressive = new Uint8Array(fixture("quadrants-q90.jpg"));
  const sof = findMarker(progressive, 0xc0);
  assert.ok(sof > 0, "the fixture has an SOF0 to corrupt");
  progressive[sof + 1] = 0xc2;
  assert.throws(() => decodeJpegRaw(progressive), /progressive/);

  // 12-bit precision.
  const deep = new Uint8Array(fixture("quadrants-q90.jpg"));
  deep[findMarker(deep, 0xc0) + 4] = 12;
  assert.throws(() => decodeJpegRaw(deep), /precision/);
});

function findMarker(bytes: Uint8Array, marker: number): number {
  for (let i = 2; i < bytes.length - 1; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === marker) return i;
  }
  return -1;
}
