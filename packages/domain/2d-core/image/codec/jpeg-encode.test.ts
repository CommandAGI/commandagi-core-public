// THE JPEG ENCODER, checked by the decoder beside it. That decoder is held to files Apple's encoder wrote
// (jpeg.test.ts), so reading back what this encoder writes checks the encoder against an implementation that is not
// its own: the tables it declares, its entropy coding, its colour transform and its byte stuffing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createSurface, defaultDescriptor, setSample } from "../surface.js";
import { decodeJpegRaw, isJpeg } from "./jpeg.js";
import { encodeJpeg } from "./jpeg-encode.js";

const W = 37, H = 29; // not multiples of 8: the edge blocks are padded

/** A picture with flat areas, a gradient and noise, so short and long runs and large coefficients all occur. */
function picture(alpha = 1) {
  const s = createSurface(defaultDescriptor(W, H));
  let seed = 7;
  const noise = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c: [number, number, number] = x < 12 ? [1, 0, 0] : x < 24 ? [x / W, y / H, 0.5] : [noise(), noise(), noise()];
      setSample(s, x, y, [c[0], c[1], c[2], alpha]);
    }
  return s;
}

function meanError(a: Uint8ClampedArray, of: (x: number, y: number) => [number, number, number]) {
  let sum = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const want = of(x, y);
      for (let c = 0; c < 3; c++) sum += Math.abs(a[(y * W + x) * 3 + c]! - want[c]!);
    }
  return sum / (W * H * 3);
}

test("what it encodes decodes to the picture: exact size, small error at quality 1, larger and smaller file at 0.3", () => {
  const src = picture();
  const want = (x: number, y: number): [number, number, number] => {
    const o = (y * W + x) * 4;
    return [src.data[o]! * 255, src.data[o + 1]! * 255, src.data[o + 2]! * 255];
  };
  const best = encodeJpeg(src, { quality: 1 });
  assert.ok(isJpeg(best));
  const img = decodeJpegRaw(best);
  assert.deepEqual([img.width, img.height, img.components], [W, H, 3]);
  const e1 = meanError(img.data, want);
  assert.ok(e1 < 1.5, `quality 1 is within rounding of the source (mean error ${e1})`);

  const low = encodeJpeg(src, { quality: 0.3 });
  const e3 = meanError(decodeJpegRaw(low).data, want);
  assert.ok(low.length < best.length, "a lower quality is a smaller file");
  assert.ok(e3 > e1 && e3 < 30, `quality 0.3 loses more, and is still the picture (mean error ${e3})`);
});

test("the flat red area stays red: the colour transform and the DC prediction are right", () => {
  const img = decodeJpegRaw(encodeJpeg(picture(), { quality: 0.92 }));
  const i = (10 * W + 4) * 3;
  assert.ok(img.data[i]! > 245 && img.data[i + 1]! < 10 && img.data[i + 2]! < 10, `${[...img.data.subarray(i, i + 3)]}`);
});

test("a pixel that is not opaque is placed over the matte: white unless given", () => {
  const clear = picture(0);
  const white = decodeJpegRaw(encodeJpeg(clear)).data;
  assert.ok(white.every((v) => v > 250));
  const black = decodeJpegRaw(encodeJpeg(clear, { matte: [0, 0, 0] })).data;
  assert.ok(black.every((v) => v < 5));
});

test("the standard tables it declares code every symbol a block needs, at any quality", () => {
  // Noise uses long runs and the largest categories. A symbol without a code would be written as nothing, and the
  // file would not decode to its size.
  const s = createSurface(defaultDescriptor(64, 64));
  let seed = 3;
  const bit = () => ((seed = (seed * 16807) % 2147483647) >> 4) & 1;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) setSample(s, x, y, [bit(), bit(), bit(), 1]);
  for (const quality of [1, 0.5, 0.05]) {
    const img = decodeJpegRaw(encodeJpeg(s, { quality }));
    assert.equal(img.data.length, 64 * 64 * 3);
    let sum = 0;
    for (let i = 0; i < img.data.length; i++) sum += Math.abs(img.data[i]! - s.data[(i / 3 | 0) * 4 + (i % 3)]! * 255);
    assert.ok(sum / img.data.length < (quality === 1 ? 3 : 128), `quality ${quality}`);
  }
});
