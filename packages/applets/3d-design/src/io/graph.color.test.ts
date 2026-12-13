// NODE COLOURS, which now come from the graphics substrate's CSS parser rather than a local hex reader.
//
// The expected channel values below are the published sRGB byte values for each notation, divided by
// 255 — not what the parser happens to return — so this test fails if the substrate's parser is ever
// swapped for one that scales, clamps or orders differently. Named colours and functional notations
// are the capability the local hex reader did not have; the hash-less `rrggbb` and the numeric array
// are the two things it DID have that the CSS parser does not, and are the reason any code remains.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNodeLinkJson } from "./graph";

/** The colours of a chain of nodes, one per entry, as [r,g,b] triples. */
function nodeColorsOf(colors: unknown[]): Array<[number, number, number]> {
  const nodes = colors.map((color, i) => ({ id: `n${i}`, color }));
  const links = colors.slice(1).map((_, i) => ({ source: `n${i}`, target: `n${i + 1}` }));
  const graph = parseNodeLinkJson(JSON.stringify({ nodes, links }));
  const flat = graph.nodeColors;
  assert.ok(flat, "the graph must carry node colours at all");
  return colors.map((_, i) => [flat[i * 3]!, flat[i * 3 + 1]!, flat[i * 3 + 2]!]);
}

const B = (v: number): number => v / 255;

test("node colours accept every CSS notation, plus the hash-less hex graph files write", () => {
  const [hash6, hash3, bare6, bare3, named, fn, hsl] = nodeColorsOf([
    "#ff8000",
    "#f80",
    "ff8000",
    "f80",
    "cornflowerblue", // 0x6495ed — the exact colour a 23-entry table used to render as black
    "rgb(255, 128, 0)",
    "hsl(120, 100%, 50%)",
  ]);

  assert.deepEqual(hash6, [1, B(128), 0]);
  assert.deepEqual(hash3, [1, B(136), 0]);
  assert.deepEqual(bare6, hash6, "a leading # is optional — exported graph files omit it");
  assert.deepEqual(bare3, hash3);
  assert.deepEqual(named, [B(0x64), B(0x95), B(0xed)]);
  assert.deepEqual(fn, [1, B(128), 0]);
  // HSL goes through the substrate's float conversion, so compare to a tolerance rather than pretend
  // the hue arithmetic lands on exact zero.
  for (const [i, want] of [0, 1, 0].entries()) {
    assert.ok(Math.abs(hsl![i]! - want) < 1e-9, `hsl(120,100%,50%) channel ${i} is ${want}`);
  }
});

test("the numeric-array form keeps its 0..255 / 0..1 detection", () => {
  const [bytes, unit, clamped] = nodeColorsOf([
    [255, 128, 0],
    [1, 0.5, 0],
    [300, -5, 0.5],
  ]);
  assert.deepEqual(bytes, [1, B(128), 0]);
  assert.deepEqual(unit, [1, 0.5, 0]);
  assert.deepEqual(
    clamped,
    [1, 0, B(0.5)],
    "a value above 1 puts the whole triple on the 0..255 scale",
  );
});

test("an alpha channel is dropped rather than folded into RGB, and a non-colour is not invented", () => {
  const [withAlpha] = nodeColorsOf(["#ff800080"]);
  assert.deepEqual(withAlpha, [1, B(128), 0], "a node has no alpha channel to put it in");

  // 0.6 grey is `buildColorArray`'s "this node said nothing" default, so an unreadable colour must
  // land there rather than becoming some other colour.
  const [garbage] = nodeColorsOf(["not-a-colour", "#fff"]);
  assert.deepEqual(garbage, [0.6, 0.6, 0.6]);
});
