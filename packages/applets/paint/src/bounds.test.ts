/**
 * THE STROKE'S DECLARED FOOTPRINT, CHECKED AGAINST THE PIXELS IT ACTUALLY WRITES.
 *
 * `paint/stroke-cpu.bounds` is what lets the tile cache drop a stroke out of a tile's key, so an
 * under-statement of one pixel is a tile that keeps stale content forever, with no symptom and no
 * expiry. A test that restated the same arithmetic would prove only that the arithmetic was copied.
 *
 * So the anchor is the BRUSH ENGINE: render each stroke onto a known backdrop, diff every sample, and
 * demand that every pixel which changed lies inside the declared rect. That is the operator contract
 * ("outside the returned rect, output equals input") evaluated literally, and it shares no code with
 * the declaration.
 *
 * The sweep covers every brush kind, both mirror axes, jitter at its maximum (which is what moves a
 * stamp OFF the path) and pressure at both ends (which is what sizes it).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { getSample, setSample, type Sample } from "@commandagi/2d-core/image";
import { isEmptyRect, type PixelRect } from "@commandagi/2d-core/image";
import { BRUSH_KINDS, renderStroke, type BrushSnapshot, type StrokeParams } from "./brush";
import { strokeBounds } from "./operators";
import { paintSurface } from "./surface";

const W = 160;
const H = 160;

function backdrop(): ReturnType<typeof paintSurface> {
  const s = paintSurface(W, H);
  // A NON-CONSTANT backdrop. `smudge` drags existing pixels, so on a flat field it can move paint and
  // change nothing measurable — which would let a wrong bound pass.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      setSample(s, x, y, [((x * 7) % 251) / 251, ((y * 13) % 241) / 241, ((x + y) % 199) / 199, 1]);
  return s;
}

/** Every pixel where the two surfaces differ, as a bounding rect. */
function changedRect(a: ReturnType<typeof paintSurface>, b: ReturnType<typeof paintSurface>): PixelRect {
  const p: Sample = [0, 0, 0, 0];
  const q: Sample = [0, 0, 0, 0];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      getSample(a, x, y, p);
      getSample(b, x, y, q);
      let differs = false;
      for (let c = 0; c < 4; c++) if (Math.abs(p[c]! - q[c]!) > 1e-9) differs = true;
      if (!differs) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  return x0 === Infinity ? { x0: 0, y0: 0, x1: 0, y1: 0 } : { x0, y0, x1, y1 };
}

const contains = (outer: PixelRect, inner: PixelRect): boolean =>
  isEmptyRect(inner) ||
  (outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1);

function brushOf(kind: BrushSnapshot["kind"], jitter: number, size = 22): BrushSnapshot {
  return { kind, size, opacity: 1, flow: 1, spacing: 0.15, jitter };
}

test("every pixel a stroke changes lies inside its DECLARED bounds, for every brush kind", () => {
  let exercised = 0;
  for (const kind of BRUSH_KINDS)
    for (const jitter of [0, 1])
      for (const pressure of [0.05, 1]) {
        const stroke: StrokeParams = {
          points: [
            { x: 60, y: 62, pressure, t: 0 },
            { x: 88, y: 74, pressure, t: 16 },
            { x: 96, y: 96, pressure, t: 32 },
          ],
          brush: brushOf(kind, jitter),
          color: [1, 0, 0, 1],
        };
        const before = backdrop();
        const after = renderStroke(before, stroke);
        const changed = changedRect(before, after);
        // PREMISE: the stroke must have DONE something, or "inside the bounds" is vacuous. Every kind
        // deposits or drags on this non-constant backdrop.
        assert.ok(!isEmptyRect(changed), `PREMISE: ${kind} jitter=${jitter} p=${pressure} changed nothing`);
        exercised++;
        const declared = strokeBounds(stroke);
        assert.ok(
          contains(declared, changed),
          `${kind} jitter=${jitter} pressure=${pressure} wrote ${JSON.stringify(changed)} outside its declared ${JSON.stringify(declared)}`,
        );
      }
  assert.equal(exercised, BRUSH_KINDS.length * 4, "PREMISE: the whole sweep must have run");
});

test("a MIRRORED stroke declares both halves", () => {
  // The reflected stamps are generated at evaluate time and never appear in `points`, so a footprint
  // taken from the points alone would leave the mirror image stale — a defect that looks deliberate.
  for (const axis of ["x", "y"] as const) {
    const stroke: StrokeParams = {
      points: [
        { x: 30, y: 30, pressure: 1, t: 0 },
        { x: 50, y: 48, pressure: 1, t: 16 },
      ],
      brush: brushOf("round", 0),
      color: [0, 1, 0, 1],
      mirror: { axis, center: 80 },
    };
    const before = backdrop();
    const after = renderStroke(before, stroke);
    const changed = changedRect(before, after);
    const declared = strokeBounds(stroke);

    // PREMISE: the mirror really did put ink on the far side of the axis, so this is testing the
    // reflection and not just the original half.
    const far = axis === "x" ? changed.x1 > 80 : changed.y1 > 80;
    assert.ok(far, `PREMISE: mirror ${axis} must draw past the axis, changed ${JSON.stringify(changed)}`);
    assert.ok(
      contains(declared, changed),
      `mirror ${axis}: wrote ${JSON.stringify(changed)} outside declared ${JSON.stringify(declared)}`,
    );
  }
});

test("an empty stroke declares an empty footprint, and a one-point stroke does not", () => {
  const brush = brushOf("round", 0);
  assert.ok(isEmptyRect(strokeBounds({ points: [], brush, color: [1, 1, 1, 1] })));
  const dot: StrokeParams = { points: [{ x: 40, y: 40, pressure: 1, t: 0 }], brush, color: [1, 1, 1, 1] };
  const before = backdrop();
  const changed = changedRect(before, renderStroke(before, dot));
  assert.ok(!isEmptyRect(changed), "PREMISE: a tap must deposit a stamp");
  assert.ok(contains(strokeBounds(dot), changed));
});
