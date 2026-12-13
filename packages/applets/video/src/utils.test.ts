import assert from "node:assert/strict";
import test from "node:test";

import { cssColorToRgb, formatTimecode } from "./utils";

// This function was `hexToRgb`, a bare `parseInt(hex, 16)`. Anything that was not hex produced `NaN` on
// all three channels, and the compositor wrote that straight into a `vec3` uniform for a transition tint
// or the render background — a wrong frame with nothing in the log. The cases below are the ones that
// used to be NaN, so they are what pins the fix: a colour is read, or the answer is an explicit `null`.
test("cssColorToRgb reads the colour forms the hex-only parser turned into NaN", () => {
  assert.deepEqual(cssColorToRgb("#000000"), [0, 0, 0]);
  assert.deepEqual(cssColorToRgb("#fff"), [1, 1, 1]);
  assert.deepEqual(cssColorToRgb("red"), [1, 0, 0]);
  assert.deepEqual(cssColorToRgb("rgb(255, 0, 0)"), [1, 0, 0]);
  assert.deepEqual(cssColorToRgb("rgb(255 0 0 / 50%)"), [1, 0, 0]);
  assert.deepEqual(cssColorToRgb("hsl(0, 100%, 50%)"), [1, 0, 0]);
});

test("cssColorToRgb returns null rather than a channel of NaN or a colour of its own", () => {
  for (const bad of ["", "not-a-color", "#12345", "url(#grad)", "linear-gradient(red, blue)"]) {
    assert.equal(cssColorToRgb(bad), null, bad);
  }
});

test("cssColorToRgb drops alpha, because every call site writes a vec3", () => {
  assert.deepEqual(cssColorToRgb("#00000000"), [0, 0, 0]);
  assert.deepEqual(cssColorToRgb("transparent"), [0, 0, 0]);
});

test("formatTimecode is HH:MM:SS:FF at the declared fps", () => {
  assert.equal(formatTimecode(0, 30), "00:00:00:00");
  assert.equal(formatTimecode(61.5, 30), "00:01:01:15");
  assert.equal(formatTimecode(-1, 25), "-00:00:01:00");
});
