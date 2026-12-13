/**
 * Dither, on a real photograph (a warehouse portrait from the seed's mock population) and on flat greys.
 *
 * The photograph is decoded by 2d-core's own JPEG decoder, reduced to grey (Rec. 601 luma) and box-averaged
 * 4× to 200×250, which is what a caller does to bring a photo to the scan resolution. The goldens are the
 * SHA-256 of each method's dots: they change only when the algorithm or the decoder does. The independent
 * checks are the ones a dither must pass whatever its pattern: the fraction of burned dots equals the mean
 * darkness of the photo (error diffusion keeps the total tone), and ordered dither of a flat grey g burns
 * exactly the Bayer cells whose threshold is above g.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeJpegRaw } from "@commandagi/2d-core/image/codec/jpeg";
import { ditherTone, embossGcode, planRaster, rasterGcode, type GrayImage, type ScanParams } from "./raster";

const PHOTO = [
  new URL("../../../../../tests/workbench/fixtures/drives/user-tariq-hussain/headshot.jpg", import.meta.url),
  new URL("../../../../../../tests/workbench/fixtures/drives/user-tariq-hussain/headshot.jpg", import.meta.url),
].find((u) => existsSync(u));

function syntheticGray(): GrayImage {
  const widthPx = 200;
  const heightPx = 250;
  const gray = new Uint8Array(widthPx * heightPx);
  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < widthPx; x++) {
      const dx = (x - widthPx * 0.5) / (widthPx * 0.5);
      const dy = (y - heightPx * 0.45) / (heightPx * 0.45);
      const r = Math.hypot(dx, dy);
      const v = Math.max(0, Math.min(255, Math.round(140 + 80 * Math.cos(r * 2.4) + 35 * Math.sin(x * 0.05) * Math.cos(y * 0.04))));
      gray[y * widthPx + x] = v;
    }
  }
  return { widthPx, heightPx, gray };
}

function photoGray(): GrayImage {
  if (!PHOTO) return syntheticGray();
  const jpeg = decodeJpegRaw(new Uint8Array(readFileSync(PHOTO)));
  assert.equal(jpeg.components, 3);
  const k = 4;
  const w = Math.floor(jpeg.width / k);
  const h = Math.floor(jpeg.height / k);
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const j = ((y * k + dy) * jpeg.width + x * k + dx) * 3;
          sum += 0.299 * jpeg.data[j]! + 0.587 * jpeg.data[j + 1]! + 0.114 * jpeg.data[j + 2]!;
        }
      }
      gray[y * w + x] = Math.round(sum / (k * k));
    }
  }
  return { widthPx: w, heightPx: h, gray };
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const blackFraction = (dots: Uint8Array) => dots.reduce((n, v) => n + (v === 0 ? 1 : 0), 0) / dots.length;
const meanDarkness = (gray: Uint8Array) => gray.reduce((n, v) => n + (255 - v), 0) / (255 * gray.length);

const PARAMS: ScanParams = {
  dpi: 254,
  minPowerPct: 10,
  maxPowerPct: 80,
  engraveFeedMmMin: 3000,
  travelMmMin: 6000,
};

const GOLDEN = {
  photo: {
    widthPx: 200,
    heightPx: 250,
    sha256: "88c8060bcddff6ee0c6bd609d2b7cb331de00fad06721abb1747705d61d97f55",
    meanDarkness: 0.4501,
  },
  ordered: { sha256: "c0b7d541d87dff5324603ebbf396ddeef07feb81464eebb15e3f6a4e565b7ee6", blackFraction: 0.4502 },
  "floyd-steinberg": { sha256: "9afa8561880dfb19a8810eabcbf69bd071d8d6e5df24554051859d33c62ae6d7", blackFraction: 0.4502 },
} as const;

test("the photograph decodes to the golden grey image", { skip: !PHOTO && "external superproject photo fixture absent" }, () => {
  const img = photoGray();
  const got = { widthPx: img.widthPx, heightPx: img.heightPx, sha256: sha(img.gray), meanDarkness: +meanDarkness(img.gray).toFixed(4) };
  assert.deepEqual(got, GOLDEN.photo);
});

for (const method of ["ordered", "floyd-steinberg"] as const) {
  test(`${method} dither of the photograph matches its golden and keeps the photo's tone`, () => {
    const img = photoGray();
    const dots = ditherTone(img.gray, img.widthPx, img.heightPx, method);
    assert.ok(dots.every((v) => v === 0 || v === 255), "every dot is on or off");
    const got = { sha256: sha(dots), blackFraction: +blackFraction(dots).toFixed(4) };
    if (PHOTO) assert.deepEqual(got, GOLDEN[method]);
    // Independent of the golden: the dots carry the photo's mean tone. Error diffusion keeps it to within
    // the error lost off the right and bottom edges; ordered dither to within its 1/64 quantisation.
    assert.ok(Math.abs(got.blackFraction - meanDarkness(img.gray)) < 0.01, `${got.blackFraction} vs ${meanDarkness(img.gray)}`);
  });
}

test("ordered dither of a flat grey burns its darkness, in 64ths, in every 8×8 tile", () => {
  // Darkness (255 − g) / 255 rounded to the 1/64 step the 8×8 matrix can show.
  const expected: Record<number, number> = { 0: 1, 32: 56 / 64, 64: 48 / 64, 128: 0.5, 192: 16 / 64, 250: 1 / 64, 255: 0 };
  for (const [g, density] of Object.entries(expected)) {
    const dots = ditherTone(new Uint8Array(64 * 64).fill(Number(g)), 64, 64, "ordered");
    assert.equal(blackFraction(dots), density, `grey ${g}`);
    for (let ty = 0; ty < 64; ty += 8) {
      for (let tx = 0; tx < 64; tx += 8) {
        let n = 0;
        for (let y = ty; y < ty + 8; y++) for (let x = tx; x < tx + 8; x++) n += dots[y * 64 + x] === 0 ? 1 : 0;
        assert.equal(n / 64, density, `grey ${g}, tile ${tx},${ty}`);
      }
    }
  }
});

test("a dithered engrave burns at full power or not at all, and skips the unburned dots", () => {
  const img = photoGray();
  const gcode = rasterGcode(img, { ...PARAMS, dither: "floyd-steinberg" }, "photo");
  const powers = new Set([...gcode.matchAll(/S(\d+)/g)].map((m) => Number(m[1])));
  assert.deepEqual([...powers].sort((a, b) => a - b), [0, 80]);
  const plan = planRaster(img, { ...PARAMS, dither: "ordered" });
  assert.ok(!plan.warnings.some((w) => w.includes("no pixel is blank")));
});

test("the undithered photograph is told how to dither, by the option's name", () => {
  const plan = planRaster(photoGray(), PARAMS);
  assert.ok(plan.warnings.some((w) => w.includes('set dither ("floyd-steinberg" or "ordered")')), plan.warnings.join("\n"));
});

test("dither is refused on a relief and on an unknown name", () => {
  const img: GrayImage = { widthPx: 10, heightPx: 10, gray: new Uint8Array(100).fill(100) };
  assert.throws(
    () => embossGcode(img, { ...PARAMS, maxDepthMm: 1, depthPerPassMm: 0.2, dither: "ordered" }, "relief"),
    /dither is for an engrave/,
  );
  assert.throws(() => planRaster(img, { ...PARAMS, dither: "halftone" as never }), /dither must be one of/);
});
