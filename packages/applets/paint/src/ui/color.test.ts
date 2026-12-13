import assert from "node:assert/strict";
import test from "node:test";
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv, wrapHue } from "./color";

test("hsv/rgb round-trip for primary and secondary hues", () => {
  const cases: Array<{ h: number; s: number; v: number; hex: string }> = [
    { h: 0, s: 1, v: 1, hex: "#FF0000" },
    { h: 120, s: 1, v: 1, hex: "#00FF00" },
    { h: 240, s: 1, v: 1, hex: "#0000FF" },
    { h: 60, s: 1, v: 1, hex: "#FFFF00" },
  ];
  for (const c of cases) {
    const rgb = hsvToRgb(c);
    assert.equal(rgbToHex(rgb), c.hex, `hsv(${c.h},${c.s},${c.v}) -> ${c.hex}`);
    const back = rgbToHsv(rgb);
    assert.equal(Math.round(back.h), c.h);
    assert.ok(Math.abs(back.s - c.s) < 1e-6);
    assert.ok(Math.abs(back.v - c.v) < 1e-6);
  }
});

test("s=0 is achromatic regardless of hue", () => {
  assert.equal(rgbToHex(hsvToRgb({ h: 0, s: 0, v: 1 })), "#FFFFFF");
  assert.equal(rgbToHex(hsvToRgb({ h: 273, s: 0, v: 0.5 })), rgbToHex(hsvToRgb({ h: 10, s: 0, v: 0.5 })));
});

test("hexToRgb parses 3- and 6-digit forms and rejects garbage", () => {
  assert.deepEqual(hexToRgb("#fff")!.map((n) => Math.round(n * 255)), [255, 255, 255]);
  assert.deepEqual(hexToRgb("c2704a")!.map((n) => Math.round(n * 255)), [0xc2, 0x70, 0x4a]);
  assert.equal(hexToRgb("not-a-color"), null);
  assert.equal(hexToRgb("#12345"), null);
});

// The field reads through @commandagi/2d-core now, so it understands everything the substrate does.
// Pasting `rgb(...)` or `crimson` used to be rejected; alpha is still dropped, because Rgb is opaque.
test("hexToRgb also reads the wider CSS colour forms the substrate understands", () => {
  const bytes = (v: string) => hexToRgb(v)!.map((n) => Math.round(n * 255));
  assert.deepEqual(bytes("rgb(194, 112, 74)"), [0xc2, 0x70, 0x4a]);
  assert.deepEqual(bytes("rgb(194 112 74 / 50%)"), [0xc2, 0x70, 0x4a]);
  assert.deepEqual(bytes("crimson"), [220, 20, 60]);
  assert.equal(rgbToHex(hexToRgb("hsl(0, 100%, 50%)")!), "#FF0000");
});

test("hexToRgb -> rgbToHex is stable for a real swatch", () => {
  const rgb = hexToRgb("#C2704A")!;
  assert.equal(rgbToHex(rgb), "#C2704A");
});

test("wrapHue normalizes negative and >360 values into [0, 360)", () => {
  assert.equal(wrapHue(-10), 350);
  assert.equal(wrapHue(370), 10);
  assert.equal(wrapHue(360), 0);
  assert.equal(wrapHue(0), 0);
});
