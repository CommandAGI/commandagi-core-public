import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approximateViewBounds,
  assertViewState,
  decodeView,
  encodeView,
  metresPerPixel,
  type ViewState,
} from "./view.js";

const VIEW: ViewState = {
  center: { lat: 51.95, lon: 4.14 },
  zoom: 11.5,
  bearingDeg: 32.5,
  pitchDeg: 45,
};

test("a view round-trips through its share string", () => {
  const s = encodeView(VIEW);
  assert.equal(s, "@51.950000,4.140000,11.50z,32.5b,45.0p");
  const back = decodeView(s);
  assert.deepEqual(back, VIEW);
  assert.equal(encodeView(back!), s);
});

test("encoding is fixed-precision, so views a user cannot distinguish encode identically", () => {
  const a = encodeView(VIEW);
  const b = encodeView({ ...VIEW, center: { lat: 51.9500000001, lon: 4.14 } });
  assert.equal(a, b, "sub-millimetre differences must not fork the share link");
  const c = encodeView({ ...VIEW, center: { lat: 51.951, lon: 4.14 } });
  assert.notEqual(a, c);
});

test("a truncated or malformed link decodes to null, never to a partial view", () => {
  assert.equal(decodeView("@51.950000,4.140000,11.50z"), null);
  assert.equal(decodeView("51.95,4.14"), null);
  assert.equal(decodeView(""), null);
  assert.equal(decodeView(null), null);
  assert.equal(decodeView("@91.000000,4.140000,11.50z,0.0b,0.0p"), null, "out-of-range lat fails the assert");
  assert.equal(decodeView("@51.950000,4.140000,99.00z,0.0b,0.0p"), null, "zoom outside [0,24]");
});

test("assertViewState throws rather than clamping", () => {
  assert.throws(() => assertViewState({ ...VIEW, zoom: 25 }), /zoom/);
  assert.throws(() => assertViewState({ ...VIEW, bearingDeg: 360 }), /bearingDeg/);
  assert.throws(() => assertViewState({ ...VIEW, bearingDeg: -1 }), /bearingDeg/);
  assert.throws(() => assertViewState({ ...VIEW, pitchDeg: 90 }), /pitchDeg/);
  assert.throws(() => assertViewState({ ...VIEW, center: { lat: 0, lon: 400 } }), /lon/);
});

test("a view holds no matrix, no renderer and no viewport — it is domain state", () => {
  assert.deepEqual(Object.keys(VIEW).sort(), ["bearingDeg", "center", "pitchDeg", "zoom"]);
});

test("metresPerPixel matches the published web-Mercator resolution", () => {
  // The standard figure: 156543.03 m/px at zoom 0 on the equator; halving each zoom level.
  const equatorZ0 = metresPerPixel({ center: { lat: 0, lon: 0 }, zoom: 0, bearingDeg: 0, pitchDeg: 0 });
  assert.ok(Math.abs(equatorZ0 - 156543.03392804097) < 1e-6, `${equatorZ0}`);
  const equatorZ1 = metresPerPixel({ center: { lat: 0, lon: 0 }, zoom: 1, bearingDeg: 0, pitchDeg: 0 });
  assert.ok(Math.abs(equatorZ1 - equatorZ0 / 2) < 1e-9);
  // At 60° N the scale is halved by cos(60°) = 0.5.
  const at60 = metresPerPixel({ center: { lat: 60, lon: 0 }, zoom: 0, bearingDeg: 0, pitchDeg: 0 });
  assert.ok(Math.abs(at60 - equatorZ0 / 2) < 1e-6);
});

test("approximateViewBounds OVER-covers rather than missing, and pitch widens it", () => {
  const flat = approximateViewBounds({ ...VIEW, pitchDeg: 0 }, { width: 1024, height: 768 });
  const pitched = approximateViewBounds({ ...VIEW, pitchDeg: 60 }, { width: 1024, height: 768 });
  assert.ok(pitched.north > flat.north, "a pitched view sees further; over-cover rather than miss");
  assert.ok(pitched.south < flat.south);
  assert.ok(flat.north > VIEW.center.lat && flat.south < VIEW.center.lat);
  assert.throws(() => approximateViewBounds(VIEW, { width: 0, height: 10 }), /positive/);
});

// ─── A view wider than the globe (2026-08-30) ────────────────────────────────

test("a whole-world view covers every longitude instead of inverting", () => {
  // At zoom 1 the half-span is ~223°, so the two edges normalized independently to west +43.6 and
  // east −43.6 — an inverted interval excluding everything between them. The globe's opening view
  // selected NOTHING, and it was found by a renderer's controls rather than by reading this file.
  const b = approximateViewBounds(
    { center: { lat: 0, lon: 0 }, zoom: 1, bearingDeg: 0, pitchDeg: 0 },
    { width: 1024, height: 768 },
  );
  assert.equal(b.west, -180, "west must be the antimeridian, not a wrapped interior longitude");
  assert.equal(b.east, 180);
  assert.ok(b.west < b.east, "an interval whose west exceeds its east contains nothing");
});

test("a view that FITS still wraps per edge — the clamp is on the span, not on normalizeLon", () => {
  // The control that makes the one above mean something: if the clamp were unconditional, every
  // view would report the whole world and the bounds would stop selecting at all.
  const b = approximateViewBounds(
    { center: { lat: 51.5, lon: -0.12 }, zoom: 12, bearingDeg: 0, pitchDeg: 0 },
    { width: 1024, height: 768 },
  );
  assert.ok(b.east - b.west > 0 && b.east - b.west < 1, `a z12 view spans <1°, got ${b.east - b.west}`);
});
