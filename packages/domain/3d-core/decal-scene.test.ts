/**
 * The decal content compiler, checked against what a decal AUTHOR stated — normalized plane
 * coordinates and millimetre stroke widths — rather than against its own output.
 *
 * The load-bearing case is the last one: a drawing decal must reach the scene as a REFERENCE. If it
 * ever arrives as pixels, the artboard has been flattened on insertion and every consumer of it has
 * silently gone stale, which is the exact failure `RenderableRef` exists to prevent.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { compileDecalScene, decalExtent } from "./decal-scene";
import type { Decal } from "./materials";
import { pathBounds } from "@commandagi/2d-core/2d/geometry";
import { walkScene } from "@commandagi/2d-core/2d/scene";

/** A 40 mm x 20 mm decal: 1024 px across, so 512 px down, and 25.6 texture px per millimetre. */
const BASE: Decal = {
  id: "d1",
  bodyId: "b1",
  kind: "vector",
  content: "",
  position: [0, 0, 0],
  normal: [0, 0, 1],
  up: [0, 1, 0],
  size: [40, 20],
};

const PX_PER_MM = 1024 / 40;

test("the texture keeps the decal's own aspect — 1024 across, its ratio down", () => {
  assert.deepEqual(decalExtent(BASE), { width: 1024, height: 512 });
  // A tall decal is taller than it is wide, and a degenerate one still gets a usable strip.
  assert.deepEqual(decalExtent({ ...BASE, size: [10, 40] }), { width: 1024, height: 4096 });
  assert.equal(decalExtent({ ...BASE, size: [40, 0] }).height, 64);
});

test("a stroke's points are normalized plane coords and its width is millimetres", () => {
  const { scene } = compileDecalScene({
    ...BASE,
    ops: [{ kind: "stroke", pts: [[0, 0], [1, 1]], color: "#ff0000", width: 2 }],
  });
  const node = scene.nodes[0]!;
  assert.equal(node.kind, "path");
  if (node.kind !== "path") return;
  // (0,0)..(1,1) spans the whole 1024 x 512 texture.
  assert.deepEqual(pathBounds(node.path), { x: 0, y: 0, width: 1024, height: 512 });
  // 2 mm at 25.6 px/mm.
  assert.equal(node.stroke?.width, 2 * PX_PER_MM);
  assert.deepEqual(node.stroke?.paint, { kind: "solid", color: [1, 0, 0, 1] });
});

test("an eraser stroke is an ERASE node, not a white one", () => {
  const { scene } = compileDecalScene({
    ...BASE,
    ops: [{ kind: "stroke", pts: [[0, 0], [1, 0]], color: "#000000", width: 1, erase: true }],
  });
  assert.equal(scene.nodes[0]!.erase, true);
});

test("a single-point stroke still draws — it is a dot, not nothing", () => {
  const { scene } = compileDecalScene({
    ...BASE,
    ops: [{ kind: "stroke", pts: [[0.5, 0.5]], color: "#000000", width: 1 }],
  });
  const node = scene.nodes[0]!;
  if (node.kind !== "path") throw new Error("expected a path");
  assert.equal(node.path.subpaths[0]!.segments.length, 1);
});

test("a filled shape fills and an unfilled one strokes — never both", () => {
  const box = { kind: "rect" as const, from: [0.25, 0.25] as [number, number], to: [0.75, 0.75] as [number, number], color: "#00ff00", width: 1 };
  const filled = compileDecalScene({ ...BASE, ops: [{ ...box, fill: true }] }).scene.nodes[0]!;
  const outline = compileDecalScene({ ...BASE, ops: [{ ...box, fill: false }] }).scene.nodes[0]!;
  if (filled.kind !== "path" || outline.kind !== "path") throw new Error("expected paths");
  assert.ok(filled.fill && !filled.stroke);
  assert.ok(!outline.fill && outline.stroke);
  // The box spans the middle half of the texture in both axes.
  assert.deepEqual(pathBounds(filled.path), { x: 256, y: 128, width: 512, height: 256 });
});

test("decal text goes through the shared layout engine, not a renderer's fillText", () => {
  const { scene } = compileDecalScene({ ...BASE, kind: "text", content: "LOT 42", color: "#123456" });
  const node = scene.nodes[0]!;
  assert.equal(node.kind, "text");
  if (node.kind !== "text") return;
  assert.equal(node.layout.shaper.id, "commandagi/graphics-text");
  assert.equal(node.layout.plainText, "LOT 42");
  // Half the texture height, as the sticker convention has always been.
  assert.equal(node.layout.block.runs[0]!.style.sizePx, 256);
});

test("a vector text op sizes its glyphs in millimetres", () => {
  const { scene } = compileDecalScene({
    ...BASE,
    ops: [{ kind: "text", at: [0.1, 0.2], text: "A", color: "#000000", size: 5 }],
  });
  const node = scene.nodes[0]!;
  if (node.kind !== "text") throw new Error("expected a text node");
  assert.equal(node.layout.block.runs[0]!.style.sizePx, 5 * PX_PER_MM);
  assert.deepEqual(node.origin, { x: 0.1 * 1024, y: 0.2 * 512 });
});

test("an image vector op is a NAMED gap, not a silent one", () => {
  const { scene, degradations } = compileDecalScene({
    ...BASE,
    ops: [{ kind: "image", at: [0, 0], size: [1, 1], src: "x" }],
  });
  assert.equal(scene.nodes.length, 0);
  assert.ok(degradations.some((d) => d.code === "vector-image-op-unsupported"));
});

// ── the reference ─────────────────────────────────────────────────────────────────────────────────

test("a drawing decal reaches the scene as a REFERENCE and is never flattened", () => {
  const { scene, degradations } = compileDecalScene({
    ...BASE,
    kind: "document",
    ref: { locator: "user-x:art/logo.draw.tsx", digest: "sha:abc", view: "page-2" },
  });
  assert.equal(degradations.length, 0);
  const node = scene.nodes[0]!;
  assert.equal(node.kind, "renderable");
  if (node.kind !== "renderable") return;
  assert.equal(node.ref.locator, "user-x:art/logo.draw.tsx");
  // The digest is what makes an edit to the artboard invalidate this decal.
  assert.equal(node.ref.digest, "sha:abc");
  assert.equal(node.ref.view, "page-2");
  assert.equal(node.ref.fileKind, "drawing");
  // Nothing in the scene holds pixels or geometry copied out of the source.
  for (const { node: n } of walkScene(scene.nodes))
    assert.ok(n.kind === "renderable", `a document decal must compile to a reference alone, got ${n.kind}`);
});

test("a document decal with no reference is REPORTED rather than drawn blank", () => {
  const { scene, degradations } = compileDecalScene({ ...BASE, kind: "document" });
  assert.equal(scene.nodes.length, 0);
  const d = degradations.find((x) => x.code === "renderable-missing-ref");
  assert.ok(d);
  assert.equal(d!.severity, "dropped");
});
