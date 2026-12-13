/**
 * ENGINE TESTS — and a note on what they are for.
 *
 * These are floor hygiene, not evidence that the editor is good (docs/architecture/knowledge/STRUCTURAL_MACHINE.md's bar).
 * What they CAN do is anchor the parts of this engine that have an answer outside this repo, and that
 * is what every assertion below is chosen to be:
 *
 * - the blend modes are checked against values computed by hand from the W3C compositing spec's own
 *   formulas, not against what this implementation happens to produce;
 * - exposure is checked against the physical claim it makes (+1 EV is twice the light, in LINEAR
 *   terms), which is a statement about photography rather than about this code;
 * - the sRGB transfer pair is checked at the published breakpoint (0.04045 / 0.0031308);
 * - the compositor is checked on the case a naive implementation gets wrong (a blend over transparency)
 *   rather than on the case every implementation gets right.
 *
 * A test that asserted "the output equals what it output yesterday" would lock in whatever is wrong
 * today, which is exactly the failure ENGINEERING_LESSONS.md names.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { blendRgb, linearToSrgb, srgbToLinear } from "@commandagi/2d-core/color";
import { compositeSample, fillSurface, surfaceFromBytes } from "@commandagi/2d-core/image";
import type { Surface2D } from "@commandagi/2d-core/image";
import { applyAdjustment, evalCurve, identityCurve } from "./adjust";
import { applyFilter, gaussianBlur } from "./filters";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { histogram, photoDescriptor, photoSurface } from "./surface";
import {
  addAdjustmentLayer,
  addFillLayer,
  addFilter,
  addRasterLayer,
  createDocument,
  cropDocument,
  rastersBox,
  straightenedCrop,
  moveLayer,
  removeLayer,
  stackLayers,
} from "./document";
import { compileDocument, renderDocument, renderDocumentWithReport, flattenForExport } from "./plan";
import { runCodeSource } from "@commandagi/document/code/runner";
import { emptyStack, writeBackStack } from "../code-source";

import { literals, wireOf } from "@commandagi/document/graph";
const close = (a: number, b: number, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) < eps, `${a} !== ${b} (±${eps})`);

/** A canvas-sized working surface filled with one straight-alpha colour. */
const filledBuffer = (
  w: number,
  h: number,
  c: [number, number, number, number],
): Surface2D => {
  const s = photoSurface(w, h);
  fillSurface(s, c);
  return s;
};
const createBuffer = photoSurface;

// ── sRGB, against the published constants ────────────────────────────────────────────────────────

test("sRGB transfer round-trips and matches the spec at its breakpoint", () => {
  close(srgbToLinear(0.04045), 0.04045 / 12.92);
  close(linearToSrgb(0.0031308), 0.0031308 * 12.92);
  for (const v of [0, 0.01, 0.2, 0.5, 0.9, 1]) close(linearToSrgb(srgbToLinear(v)), v);
  // The classic anchor: sRGB 0.5 is ~21.4% of the light, not 50%. That gap IS why exposure works in
  // linear light — a "brightness" slider on encoded values is not a stop.
  close(srgbToLinear(0.5), 0.214, 1e-3);
});

// ── Blend modes, against the W3C formulas ────────────────────────────────────────────────────────

test("separable blend modes match the compositing spec", () => {
  // multiply / screen — the two everyone knows, computed by hand.
  assert.deepEqual(
    blendRgb("multiply", [0.5, 0.5, 0.5], [0.4, 0.4, 0.4]).map((v) => +v.toFixed(4)),
    [0.2, 0.2, 0.2],
  );
  assert.deepEqual(
    blendRgb("screen", [0.5, 0.5, 0.5], [0.4, 0.4, 0.4]).map((v) => +v.toFixed(4)),
    [0.7, 0.7, 0.7],
  );
  // color-dodge's two guards: black backdrop stays black, white source goes white. Without them a dodge
  // layer blows the shadows out to white, which is the bug the guards exist for.
  close(blendRgb("color-dodge", [0, 0, 0], [0.5, 0.5, 0.5])[0], 0);
  close(blendRgb("color-dodge", [0.5, 0.5, 0.5], [1, 1, 1])[0], 1);
  close(blendRgb("color-burn", [1, 1, 1], [0.5, 0.5, 0.5])[0], 1);
  close(blendRgb("color-burn", [0.5, 0.5, 0.5], [0, 0, 0])[0], 0);
  // overlay is hard-light with the operands swapped — a spec identity, not an implementation detail.
  assert.deepEqual(
    blendRgb("overlay", [0.3, 0.6, 0.9], [0.7, 0.2, 0.4]),
    blendRgb("hard-light", [0.7, 0.2, 0.4], [0.3, 0.6, 0.9]),
  );
});

test("non-separable blend modes preserve the property that names them", () => {
  const backdrop: [number, number, number] = [0.2, 0.5, 0.8];
  const source: [number, number, number] = [0.9, 0.1, 0.3];
  const lumaOf = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  // "color" takes the source's colour at the BACKDROP's luminosity — so its luma must equal the
  // backdrop's. That is the definition, and it is what a per-channel implementation cannot do.
  close(lumaOf(blendRgb("color", backdrop, source)), lumaOf(backdrop), 1e-3);
  // "luminosity" is the mirror: the backdrop's colour at the SOURCE's luminosity.
  close(lumaOf(blendRgb("luminosity", backdrop, source)), lumaOf(source), 1e-3);
});

test("a blend over TRANSPARENCY shows the source, not the blend", () => {
  // The case a naive compositor gets wrong: with no backdrop there is nothing to multiply with, so a
  // multiply layer must show its own colour rather than going black.
  const { rgb, a } = compositeSample("multiply", [0, 0, 0], 0, [0.8, 0.2, 0.4], 1);
  close(rgb[0], 0.8);
  close(rgb[1], 0.2);
  close(a, 1);
});

// ── Adjustments, against the physics they claim ──────────────────────────────────────────────────

test("+1 EV is exactly twice the light, measured in linear terms", () => {
  const buf = filledBuffer(1, 1, [0.5, 0.5, 0.5, 1]);
  const before = srgbToLinear(buf.data[0]!);
  applyAdjustment(buf, { type: "exposure", ev: 1, offset: 0, gamma: 1 });
  close(srgbToLinear(buf.data[0]!), before * 2, 2e-3);
});

test("every adjustment's default is the identity", () => {
  for (const adj of [
    { type: "exposure", ev: 0, offset: 0, gamma: 1 },
    { type: "levels", channel: "rgb", inBlack: 0, inWhite: 1, gamma: 1, outBlack: 0, outWhite: 1 },
    { type: "curves", rgb: identityCurve() },
    { type: "hsl", hue: 0, saturation: 0, lightness: 0 },
    { type: "vibrance", vibrance: 0, saturation: 0 },
  ] as const) {
    const buf = filledBuffer(1, 1, [0.3, 0.6, 0.45, 1]);
    applyAdjustment(buf, adj as never);
    close(buf.data[0]!, 0.3, 2e-3);
    close(buf.data[1]!, 0.6, 2e-3);
    close(buf.data[2]!, 0.45, 2e-3);
  }
});

test("a tone curve is MONOTONE — a brighter input never gets darker", () => {
  // An S-curve with a natural cubic spline overshoots here; a monotone interpolant may not.
  const curve = {
    points: [
      [0, 0],
      [0.25, 0.15],
      [0.75, 0.85],
      [1, 1],
    ] as [number, number][],
  };
  let prev = -Infinity;
  for (let i = 0; i <= 200; i++) {
    const y = evalCurve(curve, i / 200);
    assert.ok(y >= prev - 1e-9, `curve decreased at x=${i / 200}`);
    prev = y;
  }
  // …and it passes through its control points.
  close(evalCurve(curve, 0.25), 0.15);
  close(evalCurve(curve, 0.75), 0.85);
});

test("invert is its own inverse; posterize lands on its levels", () => {
  const buf = filledBuffer(1, 1, [0.3, 0.6, 0.9, 1]);
  applyAdjustment(buf, { type: "invert" });
  close(buf.data[0]!, 0.7, 2e-3);
  applyAdjustment(buf, { type: "invert" });
  close(buf.data[0]!, 0.3, 2e-3);

  const p = filledBuffer(1, 1, [0.4, 0.4, 0.4, 1]);
  applyAdjustment(p, { type: "posterize", levels: 3 });
  // 3 levels → 0, 0.5, 1. 0.4 rounds to 0.5.
  close(p.data[0]!, 0.5, 2e-3);
});

// ── Filters ──────────────────────────────────────────────────────────────────────────────────────

test("a gaussian blur conserves total energy and clamps at the edges", () => {
  const buf = createBuffer(9, 9);
  // One bright opaque pixel in the middle.
  const mid = (4 * 9 + 4) * 4;
  buf.data[mid] = 1;
  buf.data[mid + 1] = 1;
  buf.data[mid + 2] = 1;
  buf.data[mid + 3] = 1;
  const out = gaussianBlur(buf, 3);
  let sumIn = 0;
  let sumOut = 0;
  for (let i = 3; i < buf.data.length; i += 4) sumIn += buf.data[i]!;
  for (let i = 3; i < out.data.length; i += 4) sumOut += out.data[i]!;
  // A normalised, energy-conserving kernel: the alpha spreads out but does not appear or vanish. (The
  // edge clamp can only add energy, never remove it, and the source is far from the edge here.)
  close(sumOut, sumIn, 1e-3);
  assert.ok(out.data[mid + 3]! < 1, "the centre's ALPHA should have spread");

  // The centre's COLOUR must still be white. This assertion used to read `out.data[mid] < 1` — the RED
  // channel — and it passed for the wrong reason: the blur did not premultiply, so it mixed the black
  // of the fully transparent surround into the visible pixel and dragged red below 1. That is a halo
  // bug, and the test was pinning it. Blurring premultiplied, a white dot on transparency stays white
  // wherever it is visible, however far it spreads.
  for (const ch of [0, 1, 2])
    close(out.data[mid + ch]!, 1, 1e-5);
});

test("unsharp mask leaves a flat field alone", () => {
  // The property that distinguishes it from a plain high-pass: no edges, no change — which is what the
  // threshold is for on a noisy photograph.
  const flat = filledBuffer(8, 8, [0.5, 0.5, 0.5, 1]);
  const out = applyFilter(flat, { type: "unsharpMask", radius: 2, amount: 1.5, threshold: 0 });
  for (let i = 0; i < out.data.length; i += 4) close(out.data[i]!, 0.5, 1e-5);
});

// ── The document + compositor ────────────────────────────────────────────────────────────────────

test("the stack is ordered bottom-to-top, and reordering keeps every layer", () => {
  let g = createDocument({ width: 4, height: 4 });
  const a = addFillLayer(g, [1, 0, 0, 1], { name: "red" });
  g = a.graph;
  const b = addFillLayer(g, [0, 1, 0, 1], { name: "green" });
  g = b.graph;
  assert.deepEqual(stackLayers(g), [a.id, b.id]);

  g = moveLayer(g, b.id, 0);
  assert.deepEqual(stackLayers(g), [b.id, a.id]);
  assert.ok(g.nodes[a.id] && g.nodes[b.id], "reorder must not drop nodes");

  g = removeLayer(g, b.id);
  assert.deepEqual(stackLayers(g), [a.id]);
  assert.equal(g.nodes[b.id], undefined, "a removed layer's node goes with it");
});

test("an ADJUSTMENT layer acts on what is beneath it, and only on that", () => {
  let g = createDocument({ width: 2, height: 2 });
  g = addFillLayer(g, [0.5, 0.5, 0.5, 1], { name: "grey" }).graph;
  const rendered = renderDocument(g, {});
  close(rendered.data[0]!, 0.5, 1e-6);

  // Invert above the fill. Deliberately an ASYMMETRIC value: mid-grey inverts to itself, so testing on
  // 0.5 would pass against an adjustment that did nothing at all. The fill node is unchanged after —
  // only the render differs, which is the whole claim of "non-destructive".
  const g2 = addFillLayer(createDocument({ width: 2, height: 2 }), [0.2, 0.2, 0.2, 1]).graph;
  const inv = renderDocument(addAdjustmentLayer(g2, "invert").graph, {});
  close(inv.data[0]!, 0.8, 2e-3);
  // The fill node still says 0.2 — the document was not rewritten.
  const fillId = stackLayers(g2)[0]!;
  assert.deepEqual((literals(g2.nodes[fillId]) as { color: number[] }).color, [0.2, 0.2, 0.2, 1]);
});

test("layer opacity and blend reach the composite", () => {
  let g = createDocument({ width: 1, height: 1, background: [0, 0, 0, 1] });
  g = addFillLayer(g, [1, 1, 1, 1]).graph;
  const half = stackLayers(g)[0]!;
  g = {
    ...g,
    nodes: {
      ...g.nodes,
      [half]: { ...g.nodes[half]!, inputs: { ...g.nodes[half]?.inputs, opacity: 0.5 } },
    },
  };
  const out = renderDocument(g, {});
  close(out.data[0]!, 0.5, 1e-3);
});

test("flattening for export puts an opaque matte behind a transparent document", () => {
  const g = createDocument({ width: 1, height: 1 });
  const flat = flattenForExport(g, {}, [1, 1, 1]);
  close(flat.data[0]!, 1);
  close(flat.data[3]!, 1);
});

test("the histogram counts opaque pixels only", () => {
  const buf = createBuffer(2, 1);
  buf.data[0] = 1;
  buf.data[3] = 1; // one opaque white pixel; the second is fully transparent
  const h = histogram(buf);
  assert.equal(h.count, 1, "a transparent pixel is not a black pixel");
  assert.equal(h.r[255], 1);
});

// ── Persistence ──────────────────────────────────────────────────────────────────────────────────

test("a document round-trips through its code", () => {
  let g = createDocument({ name: "Round trip", width: 640, height: 480 });
  g = addFillLayer(g, [0.1, 0.2, 0.3, 1], { name: "base" }).graph;
  const adj = addAdjustmentLayer(g, "exposure", { name: "lift" });
  g = adj.graph;

  const written = writeBackStack("", "photo", emptyStack("photo", "Round trip"), g, "Round trip");
  if (written.kind !== "ok") assert.fail(written.reason);
  const loaded = runCodeSource({ path: "Round trip.img.tsx", source: written.text, inputs: {} }).graph;
  assert.equal(stackLayers(loaded).length, stackLayers(g).length);
  assert.equal(Object.keys(loaded.nodes).length, Object.keys(g.nodes).length);
  // The renders agree, which is the assertion that actually matters: the code round-trips the PICTURE, not
  // merely the node count.
  const a = renderDocument(g, {});
  const b = renderDocument(loaded, {});
  for (let i = 0; i < 16; i++) close(a.data[i]!, b.data[i]!, 1e-6);
});

test("pixels decode from 8-bit bytes without drift", () => {
  const buf = surfaceFromBytes(new Uint8ClampedArray([0, 128, 255, 255]), 1, 1, photoDescriptor(1, 1));
  close(buf.data[0]!, 0);
  close(buf.data[1]!, 128 / 255);
  close(buf.data[2]!, 1);
});

// ── The composition plan ─────────────────────────────────────────────────────────────────────────

test("an adjustment layer compiles to an effect over the BACKDROP, not over a wire", () => {
  // The structural claim the deleted stack walker used to make in prose: a photo adjustment's input is
  // a POSITION in an order. Now it is a node in the plan, and a test can see it.
  let g = createDocument({ width: 2, height: 2 });
  g = addFillLayer(g, [0.2, 0.2, 0.2, 1]).graph;
  g = addAdjustmentLayer(g, "invert").graph;
  const plan = compileDocument(g, {});
  assert.equal(plan.root.kind, "stack");
  const top = plan.root.kind === "stack" ? plan.root.layers[1]! : null;
  assert.ok(top);
  assert.equal(top!.content.kind, "effect");
  const input = top!.content.kind === "effect" ? top!.content.input : null;
  assert.equal(input?.kind, "backdrop");
});

test("a render reports which operator implementation actually ran", () => {
  let g = createDocument({ width: 2, height: 2 });
  g = addFillLayer(g, [0.2, 0.2, 0.2, 1]).graph;
  g = addAdjustmentLayer(g, "invert").graph;
  const { report } = renderDocumentWithReport(g, {});
  assert.ok(report.operators.includes("photo.adjust@photo/adjust-cpu"), report.operators.join(","));
  assert.equal(report.deterministic, true);
});

// ── tiled rendering ───────────────────────────────────────────────────────────────────────────────

/**
 * A TILED RENDER MUST EQUAL A WHOLE ONE, EXACTLY.
 *
 * The anchor is not a golden image and not this code's earlier output: it is the SAME document rendered
 * through `executePlan` in one piece, which shares none of the tiling, cache or halo logic. Two
 * independent paths through the substrate must agree bit for bit, and the assertion is exact rather
 * than tolerant on purpose — an epsilon would have passed the seam this test was written to catch.
 *
 * The document is chosen to be the hard case rather than the easy one: a Gaussian blur (a neighbourhood
 * operation, so tiles must be rendered with a halo and cropped) over noise (position-keyed, so tiles
 * must know where they sit), with an adjustment on top.
 */
test("a tiled render is identical to a whole one, blur and noise included", () => {
  const doc = createDocument({ width: 160, height: 96 });
  const withLayer = addRasterLayer(doc, { name: "base", width: 160, height: 96 });
  const blurred = addFilter(withLayer.graph, withLayer.id, { type: "gaussianBlur", radius: 9 });
  const noised = addFilter(blurred.graph, blurred.id, {
    type: "noise",
    amount: 0.2,
    monochrome: false,
    seed: 7,
  });

  // A hard edge and a bright block, so a blur has something to smear ACROSS tile boundaries at x=64
  // and x=128. A flat fill would blur to itself and prove nothing.
  const base = photoSurface(160, 96);
  for (let y = 0; y < 96; y++)
    for (let x = 0; x < 160; x++) {
      const on = x < 64 || (x > 120 && y > 40);
      base.data[(y * 160 + x) * 4] = on ? 1 : 0;
      base.data[(y * 160 + x) * 4 + 1] = on ? 1 : 0.2;
      base.data[(y * 160 + x) * 4 + 2] = on ? 1 : 0.6;
      base.data[(y * 160 + x) * 4 + 3] = 1;
    }
  const rasters = { [withLayer.id]: base };

  const whole = renderDocument(noised.graph, rasters);
  const tiled = renderDocument(noised.graph, rasters, {
    tiles: { cache: new DocumentRenderCache({ tileSize: 64 }) },
  });
  assert.deepEqual(tiled.descriptor.extent, whole.descriptor.extent);
  let worst = 0;
  for (let i = 0; i < whole.data.length; i++)
    worst = Math.max(worst, Math.abs(whole.data[i]! - tiled.data[i]!));
  assert.equal(worst, 0, `tiled and whole must be identical; worst channel difference ${worst}`);
});

/**
 * A SECOND FILTER NAMES THE PHOTOGRAPH ITSELF. `photo_add_<filter>` takes the layer a person picked — the raster's
 * own id — and a raster that already has a filter is no longer the stack's slot: the new filter has to chain onto
 * what stands in the slot, so the edit is in the stack and in the code the tool writes back. Before 2026-10-25 the
 * second filter was made on the raster and left unwired, so nothing showed it.
 */
test("a filter named by the raster's own id after it already has one chains onto it, and the stack shows both", async () => {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(
    new URL("../../../../../tests/workbench/fixtures/drives/user-mock-ada/Photos/Harbour at dusk.img.tsx", import.meta.url),
    "utf8",
  );
  const g = runCodeSource({ path: "Harbour at dusk.img.tsx", source: text, inputs: {} }).graph;
  const raster = stackLayers(g)[0]!;
  const first = addFilter(g, raster, { type: "gaussianBlur", radius: 2 });
  const second = addFilter(first.graph, raster, { type: "sharpen", amount: 1 });
  assert.equal(stackLayers(second.graph)[0], second.id, "the photograph's slot in the stack is the filter just added");
  assert.equal(stackLayers(g).indexOf(raster), 0, "the photograph is the stack's first layer, as the file writes it");
  assert.equal(wireOf(second.graph.nodes[second.id]!, "src")?.node, first.id, "the second filter reads the first");
  assert.equal(wireOf(first.graph.nodes[first.id]!, "src")?.node, raster, "the first filter reads the photograph");

  // The code the tool writes carries both, on the photograph's own element.
  const written = writeBackStack(text, "photo", g, second.graph, "Harbour at dusk");
  if (written.kind !== "ok") assert.fail(written.reason);
  const round = runCodeSource({ path: "Harbour at dusk.img.tsx", source: written.text, inputs: {} }).graph;
  const slot = round.nodes[stackLayers(round)[0]!]!;
  assert.equal(slot.type, "photo.filter", "the code's first layer is the filter just added");
  assert.equal(round.nodes[wireOf(slot, "src")!.node]!.type, "photo.filter", "the code keeps both filters on the photograph");

  // The picture changes: the sharpen acts on the blurred pixels, so the two documents do not render alike.
  const base = photoSurface(64, 64);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      base.data[i] = x < 32 ? 1 : 0;
      base.data[i + 1] = x < 32 ? 1 : 0;
      base.data[i + 2] = x < 32 ? 1 : 0;
      base.data[i + 3] = 1;
    }
  const rasters = { [raster]: base };
  const one = renderDocument(first.graph, rasters);
  const two = renderDocument(second.graph, rasters);
  let worst = 0;
  for (let i = 0; i < one.data.length; i++) worst = Math.max(worst, Math.abs(one.data[i]! - two.data[i]!));
  assert.ok(worst > 0.01, `the second filter changed no pixel (worst channel difference ${worst})`);

  assert.throws(
    () => addFilter(g, "nothing", { type: "sharpen", amount: 1 }),
    /no layer nothing in the photo/,
    "an id the document does not have is refused by name, not given a filter no stack shows",
  );
});

test("a second render of an unchanged document is served entirely from cache", () => {
  const doc = createDocument({ width: 128, height: 128 });
  const withLayer = addRasterLayer(doc, { name: "base", width: 128, height: 128 });
  const base = photoSurface(128, 128);
  fillSurface(base, [0.3, 0.6, 0.9, 1]);
  const rasters = { [withLayer.id]: base };
  const cache = new DocumentRenderCache({ tileSize: 64 });

  const cold = renderDocumentWithReport(withLayer.graph, rasters, { tiles: { cache } });
  assert.equal(cold.report.cache.hits, 0);
  assert.ok(cold.report.cache.misses > 0);

  const warm = renderDocumentWithReport(withLayer.graph, rasters, { tiles: { cache } });
  assert.equal(warm.report.cache.misses, 0, "an unchanged document must not recompute a single tile");
  assert.equal(warm.report.cache.hits, cold.report.cache.misses);
});

/**
 * NOISE IS KEYED BY DOCUMENT POSITION, NOT BY BUFFER INDEX.
 *
 * It used to hash the sample's offset in whatever Float32Array held it, which meant the grain restarted
 * at the top-left of every tile — a regular stipple on a 64px grid, and a tiled render that disagreed
 * with a whole one. The test above would catch that too; this one states the property directly, because
 * "the same grain in two different places" is the observable symptom and it deserves its own name.
 */
test("noise differs between two positions that share a buffer index", () => {
  const a = photoSurface(8, 8);
  const b = photoSurface(8, 8);
  fillSurface(a, [0.5, 0.5, 0.5, 1]);
  fillSurface(b, [0.5, 0.5, 0.5, 1]);
  const filter = { type: "noise", amount: 0.4, monochrome: true, seed: 3 } as const;
  const atOrigin = applyFilter(a, filter, { x: 0, y: 0 });
  const elsewhere = applyFilter(b, filter, { x: 64, y: 0 });
  let differing = 0;
  for (let i = 0; i < atOrigin.data.length; i += 4)
    if (atOrigin.data[i] !== elsewhere.data[i]) differing++;
  assert.ok(differing > 60, `the same window at two positions must get different grain (${differing}/64)`);
});

test("the shipped Harbour at dusk.img.tsx draws its raster layer under its adjustments", async () => {
  const { readFileSync } = await import("node:fs");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const text = readFileSync(
    new URL("../../../../../tests/workbench/fixtures/drives/user-mock-ada/Photos/Harbour at dusk.img.tsx", import.meta.url),
    "utf8",
  );
  const g = runCodeSource({ path: "Harbour at dusk.img.tsx", source: text, inputs: {} }).graph;
  const [raster] = stackLayers(g);
  assert.equal(g.nodes[raster!]!.type, "photo.raster");
  // The layer's pixels stand in for the decoded PNG: a mid grey, opaque, over the whole canvas.
  // As the editor renders it: at full size, through the tile cache, with a raster digest.
  const out = renderDocument(g, { [raster!]: filledBuffer(1280, 720, [0.5, 0.5, 0.5, 1]) }, {
    scale: 1,
    rasterDigests: { [raster!]: `${raster}@1@1` },
    tiles: { cache: new DocumentRenderCache() },
  });
  let opaque = 0;
  for (let i = 3; i < out.data.length; i += 4) if (out.data[i]! > 0.99) opaque++;
  assert.equal(opaque, out.data.length / 4, "every pixel is covered by the raster layer");
});

// ── Develop, straighten ─────────────────────────────────────────────────────────────────────────

/** A develop's vignette and grain depend on position: a tiled render (and one at preview scale) must agree with a
 *  whole one, and the vignette must darken the corners and leave the centre. */
test("develop: +1 exposure doubles the light; the vignette darkens the corners; tiles agree with a whole render", () => {
  const doc = createDocument({ width: 160, height: 96 });
  const base = addRasterLayer(doc, { name: "base", width: 160, height: 96 });
  const develop = addAdjustmentLayer(base.graph, "develop", {
    adjustment: { type: "develop", exposure: 1, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, vibrance: 0, saturation: 0, dehaze: 0, vignette: -80, grain: 30, monochrome: false, curve: identityCurve() },
  });
  const grey = linearToSrgb(0.1);
  const rasters = { [base.id]: filledBuffer(160, 96, [grey, grey, grey, 1]) };
  const whole = renderDocument(develop.graph, rasters);
  const tiled = renderDocument(develop.graph, rasters, { tiles: { cache: new DocumentRenderCache({ tileSize: 64 }) } });
  let worst = 0;
  for (let i = 0; i < whole.data.length; i++) worst = Math.max(worst, Math.abs(whole.data[i]! - tiled.data[i]!));
  assert.equal(worst, 0, `tiled and whole agree; worst ${worst}`);
  const at = (s: Surface2D, x: number, y: number) => s.data[(y * s.descriptor.extent.width + x) * 4]!;
  // The centre: twice the light, give or take the grain (±0.045 at 30).
  close(srgbToLinear(at(whole, 80, 48)), 0.2, 0.03);
  assert.ok(at(whole, 0, 0) < at(whole, 80, 48) - 0.1, "the corner is darker");
});

test("develop at preview scale puts the vignette where the whole render does", () => {
  const doc = createDocument({ width: 200, height: 100 });
  const base = addRasterLayer(doc, { name: "base", width: 200, height: 100 });
  const develop = addAdjustmentLayer(base.graph, "develop", { adjustment: { ...(applyDefaults()), vignette: -100 } });
  const rasters = { [base.id]: filledBuffer(200, 100, [0.8, 0.8, 0.8, 1]) };
  // The runtime scales a raster to the render itself: the store holds the layer's own pixels.
  const small = renderDocument(develop.graph, rasters, { scale: 0.5 });
  const whole = renderDocument(develop.graph, rasters);
  close(small.data[(25 * 100 + 50) * 4]!, whole.data[(50 * 200 + 100) * 4]!, 0.01);
  close(small.data[0]!, whole.data[0]!, 0.06);
});
function applyDefaults() {
  return { type: "develop" as const, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, vibrance: 0, saturation: 0, dehaze: 0, vignette: 0, grain: 0, monochrome: false, curve: identityCurve() };
}

test("a raster's angle turns it about its own centre", () => {
  const doc = createDocument({ width: 64, height: 64 });
  const r = addRasterLayer(doc, { name: "bar", width: 64, height: 64 });
  // A horizontal bar across the middle: turned 90°, it is a vertical one.
  const bar = photoSurface(64, 64);
  for (let x = 0; x < 64; x++)
    for (let y = 28; y < 36; y++) bar.data.set([1, 1, 1, 1], (y * 64 + x) * 4);
  const turned = renderDocument(
    { ...r.graph, nodes: { ...r.graph.nodes, [r.id]: { ...r.graph.nodes[r.id]!, inputs: { ...r.graph.nodes[r.id]!.inputs, angle: 90 } } } },
    { [r.id]: bar },
  );
  const alpha = (x: number, y: number) => turned.data[(y * 64 + x) * 4 + 3]!;
  assert.ok(alpha(32, 4) > 0.9 && alpha(32, 60) > 0.9, "the bar now runs top to bottom");
  assert.ok(alpha(4, 32) < 0.1 && alpha(60, 32) < 0.1, "and no longer left to right");
});

test("a straightened photo cropped to its straightenedCrop has no empty corner, the part outside the canvas turned in", () => {
  const base = addRasterLayer(createDocument({ width: 320, height: 180 }), { name: "p", width: 320, height: 180, angle: 3 } as never);
  const r = straightenedCrop({ x: 0, y: 0, width: 320, height: 180 }, 3);
  const g = cropDocument(base.graph, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  const out = renderDocument(g, { [base.id]: filledBuffer(320, 180, [1, 1, 1, 1]) });
  const { width: w, height: h } = out.descriptor.extent;
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]] as const)
    assert.ok(out.data[(y * w + x) * 4 + 3]! > 0.99, `corner ${x},${y} is covered`);
});

/** Texture and Clarity read a neighbourhood: a tiled render inflates by their declared reach, so it is the whole one;
 *  Clarity raises the contrast across an edge; a section switched off is not applied (its sliders kept). */
test("develop: Texture and Clarity tile without seams and sharpen an edge; a section switched off is not applied", () => {
  const doc = createDocument({ width: 192, height: 128 });
  const base = addRasterLayer(doc, { name: "base", width: 192, height: 128 });
  const edge = photoSurface(192, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 192; x++) {
    const v = x < 96 ? 0.35 : 0.65;
    edge.data.set([v, v, v, 1], (y * 192 + x) * 4);
  }
  const rasters = { [base.id]: edge };
  const develop = (patch: Record<string, unknown>) => addAdjustmentLayer(base.graph, "develop", { adjustment: { ...applyDefaults(), ...patch } as never }).graph;
  const g = develop({ texture: 60, clarity: 80 });
  const whole = renderDocument(g, rasters);
  const tiled = renderDocument(g, rasters, { tiles: { cache: new DocumentRenderCache({ tileSize: 32 }) } });
  let worst = 0;
  for (let i = 0; i < whole.data.length; i++) worst = Math.max(worst, Math.abs(whole.data[i]! - tiled.data[i]!));
  assert.ok(worst < 1e-5, `tiled and whole agree; worst ${worst}`);
  const at = (s: Surface2D, x: number) => s.data[(64 * 192 + x) * 4]!;
  assert.ok(at(whole, 93) < 0.35 - 0.01 && at(whole, 98) > 0.65 + 0.01, `the edge gained contrast: ${at(whole, 93)} | ${at(whole, 98)}`);
  close(at(whole, 10), 0.35, 0.01);
  const off = renderDocument(develop({ clarity: 80, exposure: 1, off: ["effects", "light"] }), rasters);
  close(at(off, 93), 0.35, 1e-6);
  close(at(off, 98), 0.65, 1e-6);
});

test("a quarter turn is exact: the photo's size swaps and every pixel lands on a pixel", () => {
  const r = addRasterLayer(createDocument({ width: 6, height: 4 }), { name: "p", width: 6, height: 4, angle: 90 } as never);
  const px = photoSurface(6, 4);
  for (let i = 0; i < 24; i++) px.data.set([i / 24, 0, 0, 1], i * 4);
  const box = rastersBox(r.graph)!;
  assert.deepEqual([box.width, box.height], [4, 6]);
  const g = cropDocument(r.graph, box);
  const out = renderDocument(g, { [r.id]: px });
  assert.deepEqual([out.descriptor.extent.width, out.descriptor.extent.height], [4, 6]);
  // Clockwise: the source's bottom-left pixel (0, 3) is the turned top-left.
  close(out.data[0]!, 18 / 24, 1e-6);
  for (let i = 3; i < out.data.length; i += 4) close(out.data[i]!, 1, 1e-6);
});
