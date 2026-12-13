// UNITS. The properties that matter: multiplying stores correctly, compound units compose by ordinary
// arithmetic (the entire reason for the numeric design), `to` is the exact inverse of multiplying, and
// the affine temperatures are deliberately NOT scale factors.
//
// Run:  cd packages/domain/units && node --import tsx --test src/index.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Ah,
  J,
  N,
  Pa,
  W,
  bar,
  cm,
  deg,
  format,
  fromCelsius,
  fromFahrenheit,
  ft,
  h,
  inch,
  kW,
  kg,
  km,
  lb,
  m,
  mAh,
  mm,
  rpm,
  s,
  to,
  toCelsius,
  tonne,
  turn,
} from "./index.js";

const close = (a: number, b: number, msg?: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, msg ?? `${a} ≈ ${b}`);

test("the SI base units are exactly 1 — multiplying by them is identity", () => {
  assert.equal(m, 1);
  assert.equal(kg, 1);
  assert.equal(s, 1);
  assert.equal(1.2 * m, 1.2);
});

test("length conversions are exact where the definition is exact", () => {
  assert.equal(1 * km, 1000);
  assert.equal(1 * cm, 0.01);
  assert.equal(1 * inch, 0.0254, "the international inch is exactly 25.4 mm");
  assert.equal(1 * ft, 0.3048);
  close(12 * inch, 1 * ft, "twelve inches is a foot");
  close(1000 * mm, 1 * m);
});

test("mass conversions are exact where the definition is exact", () => {
  assert.equal(1 * lb, 0.45359237, "the avoirdupois pound is exact by definition");
  assert.equal(1 * tonne, 1000);
});

// ── the whole reason for the numeric design ────────────────────────────────────────────────────────

test("COMPOUND UNITS compose by ordinary arithmetic — this is what objects cannot do", () => {
  // With unit OBJECTS `km / h` is NaN; with a Quantity class it has to become `km.per(h)`.
  close(5 * (km / h), 1.3888888888888888, "5 km/h in metres per second");
  close(to(5 * (km / h), km / h), 5, "and it reads back as 5");
  close(2.5 * N * m, 2.5, "newton-metres");
  close(1 * (m / s), 1);
  close(60 * rpm, turn, "60 rpm is one turn per second");
});

test("derived units are DEFINED as products of the bases, so the definition is the check", () => {
  close(N, (kg * m) / (s * s));
  close(Pa, N / (m * m));
  close(J, N * m);
  close(W, J / s);
  close(1 * kW, 1000);
  close(1 * bar, 100000 * Pa);
  close(1 * Ah, 3600, "an amp-hour is 3600 coulombs");
  close(1000 * mAh, 1 * Ah);
});

test("angles convert through radians", () => {
  close(180 * deg, Math.PI);
  close(1 * turn, 2 * Math.PI);
  close(to(Math.PI / 2, deg), 90);
});

// ── the inverse ────────────────────────────────────────────────────────────────────────────────────

test("`to` is the EXACT inverse of multiplying, for every unit", () => {
  for (const [v, u] of [
    [3, km],
    [7.5, inch],
    [2, lb],
    [45, deg],
    [12, kW],
  ] as const) {
    close(to(v * u, u), v, `${v} round-trips through its own unit`);
  }
});

test("format renders in the requested unit with a caller-supplied label", () => {
  assert.equal(format(1500, m, "m"), "1500 m");
  assert.equal(format(1500, km, "km"), "1.5 km");
  assert.equal(format(1 * bar, bar, "bar"), "1 bar");
});

// ── the must-fail control the design's honesty rests on ────────────────────────────────────────────

test("MUST-FAIL CONTROL: dimensions are NOT checked — this is the stated trade", () => {
  // If this ever starts throwing, the module changed design and the docs are lying. A length and a
  // mass are both `number` and nothing catches the confusion, at compile time OR at runtime.
  const nonsense = 5 * kg + 3 * m;
  assert.equal(nonsense, 8, "a mass plus a length is just arithmetic");
});

test("SCALE errors, the ones this design exists to prevent, cannot happen silently", () => {
  // There is one base, so a value is unambiguous the moment it is constructed. The mm/m confusion has
  // no way to arise: 5 mm and 5 m are different numbers immediately, not on some later read.
  assert.notEqual(5 * mm, 5 * m);
  close(5 * mm, 0.005);
});

// ── affine temperatures ────────────────────────────────────────────────────────────────────────────

test("Celsius and Fahrenheit are CONVERSIONS, never scale factors", () => {
  // The reason they are functions: 20 °C is not 20 × anything, so a `celsius` constant would be
  // silently wrong in exactly the way this module exists to prevent.
  close(fromCelsius(0), 273.15);
  close(fromCelsius(100), 373.15);
  close(toCelsius(fromCelsius(21.5)), 21.5);
  close(fromFahrenheit(32), 273.15);
  close(fromFahrenheit(212), 373.15);
  close(fromCelsius(37), fromFahrenheit(98.6));
});
