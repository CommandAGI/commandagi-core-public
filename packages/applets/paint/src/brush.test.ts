/**
 * BRUSH ENGINE TESTS — floor hygiene, not evidence the brushes feel good (docs/architecture/knowledge/STRUCTURAL_MACHINE.md's
 * bar). Every assertion anchors a STRUCTURAL claim the module doc makes, not "what this code happens to
 * output today" — see `app-photo/src/engine.test.ts`'s own note on the same failure mode.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { fillSurface, type Surface2D } from "@commandagi/2d-core/image";
import { paintSurface } from "./surface";

const createBuffer = paintSurface;
const filledBuffer = (
  w: number,
  h: number,
  c: [number, number, number, number],
): Surface2D => {
  const s = paintSurface(w, h);
  fillSurface(s, c);
  return s;
};
import { renderStroke, type BrushSnapshot, type StrokeParams } from "./brush";

const W = 40;
const H = 40;

function alphaAt(buf: Surface2D, x: number, y: number): number {
  return buf.data[(y * buf.descriptor.extent.width + x) * 4 + 3]!;
}

function brush(overrides: Partial<BrushSnapshot>): BrushSnapshot {
  return { kind: "round", size: 20, opacity: 1, flow: 1, spacing: 0.15, jitter: 0, ...overrides };
}

// ── round: deposits inside its radius, nothing past the soft edge ──────────────────────────────────

test("a round stroke deposits colour inside its radius and nothing outside", () => {
  const backdrop = createBuffer(W, H);
  const stroke: StrokeParams = {
    points: [{ x: 20, y: 20, pressure: 1, t: 0 }],
    brush: brush({ kind: "round", size: 20, opacity: 1, flow: 1 }),
    color: [1, 0, 0, 1],
  };
  const out = renderStroke(backdrop, stroke);
  // Centre of the stamp: fully covered.
  assert.ok(alphaAt(out, 20, 20) > 0.9, `centre alpha too low: ${alphaAt(out, 20, 20)}`);
  // r = max(1, 10 * (0.25 + 0.75*1)) = 10, so a pixel 20px away (twice the radius) must be untouched.
  assert.equal(alphaAt(out, 0, 0), 0);
  assert.equal(alphaAt(out, 39, 0), 0);
});

// ── opacity/flow bound the total deposited alpha, even under heavy self-overlap ───────────────────

test("opacity and flow together bound a stroke's total deposited alpha, however much it self-overlaps", () => {
  const backdrop = createBuffer(W, H);
  const opacity = 0.6;
  const flow = 0.5;
  // A path that runs back and forth over the SAME line many times — every pixel under it gets stamped
  // by dozens of overlapping stamps.
  const points: StrokeParams["points"] = [];
  for (let pass = 0; pass < 6; pass++) {
    const y = 20;
    for (let x = 5; x <= 35; x += 1) {
      points.push({ x: pass % 2 === 0 ? x : 40 - x, y, pressure: 1, t: pass * 100 + x });
    }
  }
  const stroke: StrokeParams = {
    points,
    brush: brush({ kind: "soft", size: 14, opacity, flow, spacing: 0.1 }),
    color: [0, 1, 0, 1],
  };
  const out = renderStroke(backdrop, stroke);
  let maxAlpha = 0;
  for (let i = 3; i < out.data.length; i += 4) maxAlpha = Math.max(maxAlpha, out.data[i]!);
  assert.ok(
    maxAlpha <= opacity + 1e-6,
    `self-overlapping stroke exceeded its opacity ceiling: ${maxAlpha} > ${opacity}`,
  );
  // And it actually painted something — a bound of "never exceeds" is meaningless if nothing deposited.
  assert.ok(maxAlpha > 0, "the stroke deposited nothing at all");
});

// ── eraser only ever reduces alpha ──────────────────────────────────────────────────────────────────

test("an eraser stroke only ever reduces alpha, never increases it or touches colour", () => {
  const backdrop = filledBuffer(W, H, [0.8, 0.2, 0.4, 1]);
  const stroke: StrokeParams = {
    points: [{ x: 20, y: 20, pressure: 1, t: 0 }],
    brush: brush({ kind: "eraser", size: 20, opacity: 0.5, flow: 1 }),
    color: [0, 0, 0, 1], // ignored by the eraser
  };
  const out = renderStroke(backdrop, stroke);
  for (let i = 0; i < out.data.length; i += 4) {
    assert.ok(out.data[i + 3]! <= backdrop.data[i + 3]! + 1e-9, "eraser increased alpha somewhere");
    // Colour channels are untouched everywhere, including where alpha dropped.
    assert.equal(out.data[i]!, backdrop.data[i]!);
    assert.equal(out.data[i + 1]!, backdrop.data[i + 1]!);
    assert.equal(out.data[i + 2]!, backdrop.data[i + 2]!);
  }
  // And it must have erased SOMETHING under the stamp, or the "reduces" claim is vacuous.
  assert.ok(alphaAt(out, 20, 20) < alphaAt(backdrop, 20, 20));
});

// ── mirror doubles the stamp set at evaluate time ───────────────────────────────────────────────────

test("a mirrored stroke produces non-zero coverage on both sides of the mirror line", () => {
  const backdrop = createBuffer(W, H);
  const stroke: StrokeParams = {
    points: [{ x: 8, y: 20, pressure: 1, t: 0 }],
    brush: brush({ kind: "round", size: 10, opacity: 1, flow: 1 }),
    color: [0, 0, 1, 1],
    mirror: { axis: "x", center: 20 }, // vertical mirror line at x=20; 8 reflects to 32
  };
  const out = renderStroke(backdrop, stroke);
  assert.ok(alphaAt(out, 8, 20) > 0, "original side has no coverage");
  assert.ok(alphaAt(out, 32, 20) > 0, "mirrored side has no coverage");
  // Roughly symmetric, not just both non-zero.
  assert.ok(Math.abs(alphaAt(out, 8, 20) - alphaAt(out, 32, 20)) < 0.05);
});

// ── smudge only ever moves existing colour, never invents a new one ────────────────────────────────

test("a smudge stroke never introduces a colour absent from its own neighbourhood", () => {
  // Every pixel in this backdrop has G=0 (a red/blue-only picture, split down the middle). If smudging
  // ever produced a non-zero G, it invented a colour that was not there.
  const backdrop = createBuffer(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const isLeft = x < W / 2;
      backdrop.data[i] = isLeft ? 1 : 0; // R
      backdrop.data[i + 1] = 0; // G — must stay zero
      backdrop.data[i + 2] = isLeft ? 0 : 1; // B
      backdrop.data[i + 3] = 1;
    }
  }
  const points: StrokeParams["points"] = [];
  for (let i = 0; i <= 20; i++) {
    points.push({ x: 12 + i, y: 20, pressure: 1, t: i * 10 });
  }
  const stroke: StrokeParams = {
    points,
    brush: brush({ kind: "smudge", size: 12, opacity: 1, flow: 0.6, spacing: 0.2 }),
    color: [0, 1, 0, 1], // deliberately green — smudge must ignore `color` entirely
  };
  const out = renderStroke(backdrop, stroke);
  for (let i = 1; i < out.data.length; i += 4) {
    assert.ok(Math.abs(out.data[i]!) < 1e-6, `smudge introduced a new colour: G=${out.data[i]}`);
  }
  // And every channel stays in the original [0,1] range — an average can't overshoot its inputs.
  for (let i = 0; i < out.data.length; i++) {
    assert.ok(out.data[i]! >= -1e-6 && out.data[i]! <= 1 + 1e-6, `channel out of range: ${out.data[i]}`);
  }
});
