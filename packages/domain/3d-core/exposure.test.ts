/**
 * A camera's exposure and white balance (exposure.ts), held to the standards' own statements: sunny 16
 * is EV100 14.6; an incident meter puts an 18 % card at the SOS reference (sRGB 118); the settings a
 * reflected meter chooses, given to the camera, give the meter's own scale; Bradford's adaptation of an
 * illuminant makes that illuminant white, and leaves D65 alone.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { D65_XYZ, REFLECTED_METER_K, applyMatrix, averageMeterScale, ev100, exposureScale, incidentMeterScale, whiteBalanceMatrix } from "./exposure";
import { srgbEncode } from "./spectrum";

test("sunny 16 is EV100 14.6, and an incident meter in 64 klx chooses it", () => {
  const sunny16 = { exposureTimeS: 1 / 100, fNumber: 16, iso: 100 };
  assert.ok(Math.abs(ev100(sunny16) - Math.log2(256 * 100)) < 1e-12);
  // N²/t = E·S/C: 256 × 100 = E × 100 / 250 at E = 64 000 lux.
  assert.ok(Math.abs(incidentMeterScale(64_000) / exposureScale(sunny16) - 1) < 1e-9);
});

test("an 18 % grey card under an incident meter's own light lands near the SOS reference, sRGB 118", () => {
  const E = 50_000;
  const card = (0.18 * E) / Math.PI; // a Lambert card's luminance, cd/m²
  const value = Math.round(255 * srgbEncode(card * incidentMeterScale(E)));
  // C = 250 is not π·K/0.18 = 218: ISO 2720 lets the two meters' constants differ, here by 0.2 stop (sRGB 114).
  assert.ok(Math.abs(value - 118) <= 12, `sRGB ${value}`);
});

test("the settings a reflected meter chooses give that meter's scale", () => {
  const L = 4_000, iso = 200, fNumber = 11;
  const t = (fNumber * fNumber * REFLECTED_METER_K) / (L * iso);
  assert.ok(Math.abs(exposureScale({ exposureTimeS: t, fNumber, iso }) / averageMeterScale(L) - 1) < 1e-12);
});

test("white balance makes its illuminant white and leaves D65 alone", () => {
  const id = whiteBalanceMatrix(D65_XYZ);
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(id[i]! - (i % 4 === 0 ? 1 : 0)) < 2e-4, `D65 → identity (${i}: ${id[i]})`);
  // CIE illuminant A (2856 K): x 0.44757, y 0.40745.
  const x = 0.44757, y = 0.40745;
  const A = [x / y, 1, (1 - x - y) / y];
  const toSrgb = (X: number, Y: number, Z: number) => [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z];
  const white = applyMatrix(whiteBalanceMatrix(A), toSrgb(A[0]!, A[1]!, A[2]!));
  assert.ok(Math.max(...white) - Math.min(...white) < 2e-3, `A's white becomes ${white.map((c) => c.toFixed(4))}`);
});
