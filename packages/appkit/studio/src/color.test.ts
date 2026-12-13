import { test } from "node:test";
import assert from "node:assert/strict";
import { contrastOn, tokenChannels, tokenChannels01 } from "./color";

// The widgets read colours through @commandagi/2d-core. These cases are what a `#rgb`/`#rrggbb` parser
// with a digit-scrape for everything else gets wrong.

const FALLBACK: [number, number, number] = [251, 251, 249];

test("tokenChannels reads a token into 0..255 channels", () => {
  assert.deepEqual(tokenChannels("#fbfbf9", FALLBACK), [251, 251, 249]);
  assert.deepEqual(tokenChannels("#3c3c39", FALLBACK), [60, 60, 57]);
  assert.deepEqual(tokenChannels("rgb(60 60 57)", FALLBACK), [60, 60, 57]);
});

test("tokenChannels returns the caller's fallback only for input the substrate cannot read", () => {
  // `color-mix()` on an unregistered custom property computes to its own token string; that is the
  // case the fallback exists for, and a colour that is simply not hex must not reach it.
  assert.deepEqual(tokenChannels("color-mix(in srgb, var(--a), var(--b))", FALLBACK), FALLBACK);
  assert.deepEqual(tokenChannels("", FALLBACK), FALLBACK);
  assert.deepEqual(tokenChannels("darkslategray", FALLBACK), [47, 79, 79]);
});

test("tokenChannels01 is the 0..1 twin for the float loops", () => {
  assert.deepEqual(tokenChannels01("#000000", [0.04, 0.04, 0.04]), [0, 0, 0]);
  assert.deepEqual(tokenChannels01("nope", [0.04, 0.04, 0.04]), [0.04, 0.04, 0.04]);
});

test("contrastOn picks near-black on light backgrounds and white on dark", () => {
  assert.equal(contrastOn("#ffffff"), "#0a0a09");
  assert.equal(contrastOn("#000000"), "#ffffff");
  assert.equal(contrastOn("#3c3c39"), "#ffffff");
});

test("contrastOn keeps the light foreground for unreadable input", () => {
  assert.equal(contrastOn(""), "#ffffff");
  assert.equal(contrastOn("not-a-color"), "#ffffff");
});
