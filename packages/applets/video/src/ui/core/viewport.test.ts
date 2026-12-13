/**
 * The monitor camera's fixtures are worked out from the LAYOUT, not from this module's output: a
 * 1920x1080 frame shown in a 640x360 canvas that sits 20px in and 40px down inside a 680x440 wrapper
 * has a scale of exactly 1/3, so the frame's top-left corner is at wrapper (20, 40) and its
 * bottom-right at (660, 400). Those numbers come from the CSS box model; a test that asserted
 * whatever `monitorFor` happens to return would pass just as happily with the axes swapped.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  bare,
  frameAt,
  framePoint,
  monitorFor,
  offsetOf,
  pointOfOffset,
  uvPoint,
  uvToWrap,
  wrapAt,
  wrapToUv,
  type Monitor,
} from "./viewport.js";
import { apply } from "@commandagi/2d-core/2d/view";
import type { Vec2 } from "@commandagi/2d-core/2d/geometry";

const FRAME = { width: 1920, height: 1080 };

/** The wrapper at page (100, 200); the canvas inset 20/40 within it, at a third scale. */
function layout() {
  return {
    wrap: { left: 100, top: 200, width: 680, height: 440 },
    canvas: { left: 120, top: 240, width: 640, height: 360 },
  };
}

const monitor = (): Monitor => {
  const m = monitorFor(layout(), FRAME);
  assert.ok(m, "the fixture layout is measurable");
  return m;
};

const near = (a: number, b: number, why: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${why}: ${a} != ${b}`);

test("the frame's corners land on the canvas box's corners", () => {
  const m = monitor();
  const tl = wrapAt(m, framePoint(0, 0));
  near(tl.x, 20, "frame origin x");
  near(tl.y, 40, "frame origin y");
  const br = wrapAt(m, framePoint(FRAME.width, FRAME.height));
  near(br.x, 660, "frame corner x");
  near(br.y, 400, "frame corner y");
});

test("a pointer event round-trips through the camera and back", () => {
  const m = monitor();
  // A page-client point 300px right and 150px down from the wrapper's origin.
  const ev = { clientX: 400, clientY: 350 };
  const f = frameAt(m, ev);
  near(f.x, (300 - 20) * 3, "frame x");
  near(f.y, (150 - 40) * 3, "frame y");
  const back = wrapAt(m, f);
  near(back.x + m.page.left, ev.clientX, "client x round-trip");
  near(back.y + m.page.top, ev.clientY, "client y round-trip");
});

test("the frame-centre convention is its own inverse", () => {
  const p = framePoint(123, 456);
  const back = pointOfOffset(offsetOf(p, FRAME), FRAME);
  near(back.x, p.x, "offset round-trip x");
  near(back.y, p.y, "offset round-trip y");
  // A point at the frame's centre is offset zero — the value a freshly added clip carries.
  const zero = offsetOf(framePoint(FRAME.width / 2, FRAME.height / 2), FRAME);
  near(zero.x, 0, "centre offset x");
  near(zero.y, 0, "centre offset y");
});

test("an unmeasured monitor is null, never a scale of 1", () => {
  assert.equal(
    monitorFor({ ...layout(), canvas: { left: 0, top: 0, width: 0, height: 0 } }, FRAME),
    null,
  );
  assert.equal(monitorFor(layout(), { width: 0, height: 1080 }), null);
});

test("a clip's content UV round-trips through its on-screen quad", () => {
  // A quad rotated a quarter turn: TL, TR, BR, BL of a 100x50 box turned 90 degrees about (200, 200).
  const corners: [Vec2, Vec2, Vec2, Vec2] = [
    { x: 200, y: 200 },
    { x: 200, y: 300 },
    { x: 150, y: 300 },
    { x: 150, y: 200 },
  ];
  const toWrap = uvToWrap(corners);
  const toUv = wrapToUv(corners);
  assert.ok(toUv, "a non-degenerate quad has an inverse");

  // The four unit-square corners must reach the four quad corners, in order.
  for (const [uv, want] of [
    [[0, 0], corners[0]],
    [[1, 0], corners[1]],
    [[1, 1], corners[2]],
    [[0, 1], corners[3]],
  ] as const) {
    const got = bare(apply(toWrap, uvPoint(uv[0], uv[1])));
    near(got.x, want.x, `uv ${uv} -> x`);
    near(got.y, want.y, `uv ${uv} -> y`);
  }

  const mid = bare(apply(toUv, apply(toWrap, uvPoint(0.3, 0.7))));
  near(mid.x, 0.3, "uv round-trip u");
  near(mid.y, 0.7, "uv round-trip v");
});

test("a quad collapsed onto a line has no inverse, rather than a substituted one", () => {
  // A clip scaled to nothing on one axis: TR == TL, so the edge vectors are parallel. The deleted
  // hand-written solve divided by `det || 1` here and reported finite nonsense.
  const flat: [Vec2, Vec2, Vec2, Vec2] = [
    { x: 10, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 60 },
    { x: 10, y: 60 },
  ];
  assert.equal(wrapToUv(flat), null);
});
