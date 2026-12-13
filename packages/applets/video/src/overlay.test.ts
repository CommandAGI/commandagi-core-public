/**
 * The overlay compiler, checked against the SPEC it implements rather than against its own output.
 *
 * Every number asserted below is derived by hand from a stated rule — the 6% frame margin, the 1.2
 * line-height multiple, "the block is vertically centred in the frame", "a right-aligned line's right
 * edge sits on the margin box" — so a change that quietly moves text fails here instead of being
 * re-blessed. The one thing NOT asserted is a glyph advance: those come from the metrics provider and
 * are its business, not this module's.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { compileStickerClip, compileTextClip, revealText, stickerPath, textBlockOf } from "./overlay";
import type { StickerOptions, TextOptions } from "./types";

const TEXT: TextOptions = {
  text: "A\nB",
  fontFamily: "Helvetica",
  fontSize: 100,
  color: "#ffffff",
  bold: false,
  italic: false,
  align: "center",
  background: "transparent",
  strokeColor: "#000000",
  strokeWidth: 0,
};

const W = 1000;
const H = 1000;
const MARGIN = 60; // 6% of 1000
const LINE = 120; // 1.2 x 100

// ── the typewriter reveal ─────────────────────────────────────────────────────────────────────────

test("revealText spends its budget line by line and keeps every line slot", () => {
  // Rule: the budget counts NON-newline characters; a line that has not been reached yet is empty but
  // still present, so the lines below it never slide upward mid-type.
  assert.equal(revealText("abc\ndef", 1), "abc\ndef");
  // 6 characters total; 0.5 -> ceil(3) -> the whole first line, none of the second.
  assert.equal(revealText("abc\ndef", 0.5), "abc\n");
  // ceil(0.34 * 6) = 3 -> still exactly the first line.
  assert.equal(revealText("abc\ndef", 0.34), "abc\n");
  // ceil(0.7 * 6) = 5 -> the first line and two characters of the second.
  assert.equal(revealText("abc\ndef", 0.7), "abc\nde");
  assert.equal(revealText("abc\ndef", 0), "\n");
  // A budget larger than a line does not spill sideways: line 2 gets what line 1 did not use.
  assert.equal(revealText("a\nbbbb", 0.6), "a\nbb");
});

// ── the block ─────────────────────────────────────────────────────────────────────────────────────

test("a text clip lays out inside a 6% margin box the height of the frame", () => {
  const block = textBlockOf(TEXT, W, H);
  assert.equal(block.width, W - MARGIN * 2);
  assert.equal(block.height, H);
  assert.equal(block.verticalAlign, "middle");
  assert.equal(block.runs[0]!.style.lineHeight, 1.2);
  assert.equal(block.runs[0]!.style.sizePx, 100);
  assert.deepEqual(block.runs[0]!.style.color, [1, 1, 1, 1]);
});

test("bold and italic reach the face as weight and style, not as a font string", () => {
  const font = textBlockOf({ ...TEXT, bold: true, italic: true }, W, H).runs[0]!.style.font;
  assert.equal(font.weight, 700);
  assert.equal(font.style, "italic");
  assert.equal(font.family, "Helvetica");
});

// ── positions ─────────────────────────────────────────────────────────────────────────────────────

test("two lines are centred vertically in the frame at the stated line height", () => {
  const { scene } = compileTextClip(TEXT, W, H);
  const node = scene.nodes[0]!;
  assert.equal(node.kind, "text");
  if (node.kind !== "text") return;
  const lines = node.layout.lines;
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.height, LINE);
  // Block height 2 x 120 = 240, centred in 1000 -> slack 760, half 380.
  assert.equal(lines[0]!.y, 380);
  assert.equal(lines[1]!.y, 500);
  // The scene is exactly the frame, so it composites 1:1 with no scaling.
  assert.deepEqual(scene.bounds, { x: 0, y: 0, width: W, height: H });
  assert.deepEqual(node.origin, { x: MARGIN, y: 0 });
});

test("a right-aligned line ends on the margin box, a left-aligned one starts on it", () => {
  const right = compileTextClip({ ...TEXT, text: "A", align: "right" }, W, H).scene.nodes[0]!;
  const left = compileTextClip({ ...TEXT, text: "A", align: "left" }, W, H).scene.nodes[0]!;
  if (right.kind !== "text" || left.kind !== "text") throw new Error("expected text nodes");
  // Alignment is expressed inside the box; the node origin then places the box in the frame.
  assert.equal(right.origin.x + right.layout.lines[0]!.x + right.layout.lines[0]!.width, W - MARGIN);
  assert.equal(left.origin.x + left.layout.lines[0]!.x, MARGIN);
});

test("a long line wraps inside the margin box instead of running off the frame", () => {
  // The deleted algorithm never wrapped: a long title simply left the frame, silently. One layout
  // engine decides this now, and it decides to wrap.
  const long = "the quick brown fox jumps over the lazy dog and keeps going well past the frame";
  const { scene } = compileTextClip({ ...TEXT, text: long }, W, H);
  const node = scene.nodes[0]!;
  if (node.kind !== "text") throw new Error("expected a text node");
  assert.ok(node.layout.lines.length > 1, "expected the title to wrap");
  for (const line of node.layout.lines) assert.ok(line.width <= W - MARGIN * 2 + 1e-6);
});

// ── colour and reporting ──────────────────────────────────────────────────────────────────────────

test("an opaque background becomes the scene background; 'transparent' becomes none", () => {
  assert.equal(compileTextClip(TEXT, W, H).scene.background, undefined);
  const filled = compileTextClip({ ...TEXT, background: "#ff0000" }, W, H).scene;
  assert.deepEqual(filled.background, { kind: "solid", color: [1, 0, 0, 1] });
});

test("a colour the parser cannot read is a NAMED degradation, never a silent black", () => {
  const { degradations } = compileTextClip({ ...TEXT, color: "not-a-colour" }, W, H);
  const d = degradations.find((x) => x.code === "color-unparseable");
  assert.ok(d, "expected a color-unparseable degradation");
  assert.equal(d!.severity, "substitution");
});

test("a stroke width of zero produces no stroke; a positive one does", () => {
  const none = compileTextClip(TEXT, W, H).scene.nodes[0]!;
  const outlined = compileTextClip({ ...TEXT, strokeWidth: 8 }, W, H).scene.nodes[0]!;
  if (none.kind !== "text" || outlined.kind !== "text") throw new Error("expected text nodes");
  assert.equal(none.stroke, undefined);
  assert.equal(outlined.stroke?.width, 8);
  assert.equal(outlined.stroke?.join, "round");
});

// ── stickers ──────────────────────────────────────────────────────────────────────────────────────

const STICKER: StickerOptions = {
  kind: "rect",
  content: "",
  fill: "#112233",
  stroke: "#000000",
  strokeWidth: 0,
};

test("a sticker's geometry is a path at the stated half-extent, centred in the frame", () => {
  // size = min(w, h) * 0.7 = 700; r = size / 2 = 350. The rect is 2r wide and 1.4r tall.
  const path = stickerPath("rect", 350);
  const sp = path.subpaths[0]!;
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(sp.start.x, -350);
  near(sp.start.y, -245);
  assert.equal(sp.segments.length, 3);
  near(sp.segments[1]!.to.x, 350);
  near(sp.segments[1]!.to.y, 245);

  const { scene } = compileStickerClip(STICKER, W, H);
  const g = scene.nodes[0]!;
  assert.equal(g.kind, "group");
  // Centring is a transform on the group, not baked into every coordinate.
  assert.deepEqual(g.transform, [1, 0, 0, 1, W / 2, H / 2]);
});

test("a speech bubble is body plus tail, as two subpaths of one path", () => {
  assert.equal(stickerPath("speech", 100).subpaths.length, 2);
});

test("an emoji sticker goes through the SAME text layout as a title", () => {
  const { scene } = compileStickerClip({ ...STICKER, kind: "emoji", content: "A" }, W, H);
  const node = scene.nodes[0]!;
  assert.equal(node.kind, "text");
  if (node.kind !== "text") return;
  // min(1000, 1000) * 0.7
  assert.equal(node.layout.block.runs[0]!.style.sizePx, 700);
  assert.equal(node.layout.shaper.id, "commandagi/graphics-text");
});

test("an svg sticker declares that its content is drawn as a glyph", () => {
  const { degradations } = compileStickerClip({ ...STICKER, kind: "svg", content: "M0 0" }, W, H);
  assert.ok(degradations.some((d) => d.code === "sticker-svg-as-glyph"));
});
