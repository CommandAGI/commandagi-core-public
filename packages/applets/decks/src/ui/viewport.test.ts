/**
 * The fixtures are worked out from the slide geometry, not from this module's output. A 1280x720
 * slide in a 1000x1000 wrapper with a 12px margin on each side fits at (1000 - 24) / 1280 = 0.7625 —
 * width-bound, since 976/720 is larger — and a 100-CSS-pixel drag at that scale is 100 / 0.7625
 * slide units. A minimum size of 20 means an element's dragged edge stops exactly 20 units from the
 * edge opposite it, whichever edge is being dragged.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_STAGE_ZOOM,
  MIN_STAGE_ZOOM,
  SLIDE_GAP,
  adjacentSlideFocus,
  clampStagePan,
  panStage,
  resizeBox,
  slideDelta,
  slideOrigin,
  stageScale,
  stageView,
  thumbnailScale,
  wheelPinchFactor,
  zoomStageAt,
} from "./viewport.js";

const SLIDE = { width: 1280, height: 720 };
const near = (a: number, b: number, why: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${why}: ${a} != ${b}`);

test("the fit is the tighter of the two axes, after both margins", () => {
  const view = stageView({ width: 1000, height: 1000 }, SLIDE, 12);
  assert.ok(view);
  near(view.state.zoom, (1000 - 24) / 1280, "width-bound fit");

  // Tall and narrow: the height is what binds.
  const tall = stageView({ width: 4000, height: 400 }, SLIDE, 12);
  assert.ok(tall);
  near(tall.state.zoom, (400 - 24) / 720, "height-bound fit");
});

test("an unmeasured wrapper has no camera, and stageScale then shows the slide 1:1", () => {
  assert.equal(stageView({ width: 0, height: 0 }, SLIDE, 12), null);
  assert.equal(stageView({ width: 800, height: 600 }, { width: 0, height: 720 }), null);
  assert.equal(stageScale(null), 1);
});

test("a degenerate slide size cannot scale the stage without bound", () => {
  // A 1x1 slide in a 1000px wrapper is a scale of 1000 unbounded — a DOM node a thousand times the
  // viewport. This is the guard the two hand-written fits did not have.
  const view = stageView({ width: 1000, height: 1000 }, { width: 1, height: 1 });
  assert.ok(view);
  assert.equal(view.state.zoom, MAX_STAGE_ZOOM);
});

test("a fixed-width thumbnail scales by width, and a slide with no width is not Infinity", () => {
  near(thumbnailScale(SLIDE, 200), 200 / 1280, "thumbnail scale");
  // The rail's own `THUMB_W / size.width` was `Infinity` here, which made the thumbnail height NaN.
  assert.equal(thumbnailScale({ width: 0, height: 720 }, 200), 1);
  assert.equal(thumbnailScale({ width: 1, height: 1 }, 200), MAX_STAGE_ZOOM);
});

test("a pointer delta becomes a slide-unit delta through the camera's inverse", () => {
  const view = stageView({ width: 1000, height: 1000 }, SLIDE, 12);
  assert.ok(view);
  const k = (1000 - 24) / 1280;
  const d = slideDelta(view, 100, -50);
  near(d.x, 100 / k, "dx in slide units");
  near(d.y, -50 / k, "dy in slide units");
  // A delta is a direction, not a position: the camera's translation must not enter it.
  const zero = slideDelta(view, 0, 0);
  near(zero.x, 0, "a zero drag moves nothing in x");
  near(zero.y, 0, "a zero drag moves nothing in y");
});

const BOX = { x: 100, y: 100, w: 200, h: 120 };

test("dragging an edge moves that edge and anchors the one opposite", () => {
  const east = resizeBox(BOX, "e", { x: 40, y: 0 }, 20);
  assert.deepEqual(east, { x: 100, y: 100, w: 240, h: 120 });

  const west = resizeBox(BOX, "w", { x: 40, y: 0 }, 20);
  assert.deepEqual(west, { x: 140, y: 100, w: 160, h: 120 });

  const north = resizeBox(BOX, "n", { x: 0, y: -30 }, 20);
  assert.deepEqual(north, { x: 100, y: 70, w: 200, h: 150 });

  const south = resizeBox(BOX, "s", { x: 0, y: -30 }, 20);
  assert.deepEqual(south, { x: 100, y: 100, w: 200, h: 90 });
});

test("an edge handle leaves the other axis exactly as it was", () => {
  assert.deepEqual(resizeBox(BOX, "n", { x: 999, y: 0 }, 20), BOX);
  assert.deepEqual(resizeBox(BOX, "e", { x: 0, y: 999 }, 20), BOX);
});

test("a corner handle moves both axes at once", () => {
  assert.deepEqual(resizeBox(BOX, "nw", { x: 50, y: 20 }, 20), {
    x: 150,
    y: 120,
    w: 150,
    h: 100,
  });
});

test("the minimum size stops the dragged edge and never flips the box", () => {
  // Every one of these drags is far past the opposite edge. The box must end 20 units wide (or tall)
  // with the anchored edge still where it started, never mirrored to the other side of it.
  const right = BOX.x + BOX.w;
  const bottom = BOX.y + BOX.h;
  assert.deepEqual(resizeBox(BOX, "e", { x: -5000, y: 0 }, 20), { x: 100, y: 100, w: 20, h: 120 });
  assert.deepEqual(resizeBox(BOX, "w", { x: 5000, y: 0 }, 20), {
    x: right - 20,
    y: 100,
    w: 20,
    h: 120,
  });
  assert.deepEqual(resizeBox(BOX, "s", { x: 0, y: -5000 }, 20), { x: 100, y: 100, w: 200, h: 20 });
  assert.deepEqual(resizeBox(BOX, "n", { x: 0, y: 5000 }, 20), {
    x: 100,
    y: bottom - 20,
    w: 200,
    h: 20,
  });
});

test("resizing round-trips: a drag and its opposite return the original box", () => {
  for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const) {
    const out = resizeBox(BOX, handle, { x: 30, y: 25 }, 20);
    const back = resizeBox(out, handle, { x: -30, y: -25 }, 20);
    assert.deepEqual(back, BOX, `${handle} round-trip`);
  }
});

test("two-finger pan moves opposite to wheel deltas and clamps so the slide never leaves the viewport", () => {
  const wrap = { width: 1000, height: 700 };
  const p1 = panStage(wrap, SLIDE, 0.5, { x: 0, y: 0 }, 40, -25);
  assert.deepEqual(p1, { x: -40, y: 25 });

  // Huge fling stays clamped with at least 96px of slide still inside the wrapper.
  const flung = clampStagePan(wrap, SLIDE, 0.5, { x: 99999, y: -99999 }, 96);
  const origin = slideOrigin(wrap, SLIDE, 0.5, flung);
  near(origin.left, wrap.width - 96, "right clamp keeps 96px visible");
  near(origin.top + SLIDE.height * 0.5, 96, "top clamp keeps 96px visible");
});

test("pinch-zoom keeps the slide point under the cursor fixed", () => {
  const wrap = { width: 1000, height: 700 };
  const cursor = { x: 740, y: 210 };
  const oldScale = 0.6;
  const oldPan = { x: 20, y: -15 };
  const before = slideOrigin(wrap, SLIDE, oldScale, oldPan);
  const docX = (cursor.x - before.left) / oldScale;
  const docY = (cursor.y - before.top) / oldScale;

  const { zoom, pan } = zoomStageAt(wrap, SLIDE, oldScale, oldPan, 2.0, cursor);
  near(zoom, 1.2, "zoom doubled");
  const after = slideOrigin(wrap, SLIDE, zoom, pan);
  near(after.left + docX * zoom, cursor.x, "cursor x stays pinned to same slide point");
  near(after.top + docY * zoom, cursor.y, "cursor y stays pinned to same slide point");

  // Clamps at floor and ceiling.
  assert.equal(zoomStageAt(wrap, SLIDE, oldScale, oldPan, 0.001, cursor).zoom, MIN_STAGE_ZOOM);
  assert.equal(zoomStageAt(wrap, SLIDE, oldScale, oldPan, 1000, cursor).zoom, MAX_STAGE_ZOOM);
});

test("wheelPinchFactor zooms in on negative deltaY and out on positive deltaY smoothly", () => {
  assert.ok(wheelPinchFactor(-10) > 1);
  assert.ok(wheelPinchFactor(10) < 1);
  near(wheelPinchFactor(0), 1, "zero delta is unity");
});

test("scrolling vertically into the next or previous slide switches focus once it occupies the majority of the workspace, with zero visual jump", () => {
  const wrap = { width: 1000, height: 640 };
  const scale = 0.75; // shownH = 540
  const shownH = SLIDE.height * scale;
  const stride = shownH + SLIDE_GAP; // 580

  // Scrolling down slightly stays on current slide.
  assert.equal(adjacentSlideFocus(wrap, SLIDE, scale, { x: 0, y: -200 }, { hasPrev: true, hasNext: true }), null);

  // Scrolling down until next slide occupies >50% of wrap.height (>320px):
  // activeTop = 50 + (-360) = -310, nextTop = -310 + 580 = 270 -> nextVis = 640 - 270 = 370 > 320.
  const down = adjacentSlideFocus(wrap, SLIDE, scale, { x: 0, y: -360 }, { hasPrev: true, hasNext: true });
  assert.ok(down);
  assert.equal(down.delta, 1);
  // Zero visual jump: next slide's top before switch === new active slide's top after switch.
  const nextTopBefore = slideOrigin(wrap, SLIDE, scale, { x: 0, y: -360 }).top + stride;
  const activeTopAfter = slideOrigin(wrap, SLIDE, scale, { x: 0, y: down.nextPanY }).top;
  near(activeTopAfter, nextTopBefore, "scrolling to next slide preserves exact screen position");

  // Scrolling up until prev slide occupies >50% of wrap.height:
  const up = adjacentSlideFocus(wrap, SLIDE, scale, { x: 0, y: 360 }, { hasPrev: true, hasNext: true });
  assert.ok(up);
  assert.equal(up.delta, -1);
  const prevTopBefore = slideOrigin(wrap, SLIDE, scale, { x: 0, y: 360 }).top - stride;
  const activeTopAfterUp = slideOrigin(wrap, SLIDE, scale, { x: 0, y: up.nextPanY }).top;
  near(activeTopAfterUp, prevTopBefore, "scrolling to prev slide preserves exact screen position");

  // No switch when there is no neighbor in that direction.
  assert.equal(adjacentSlideFocus(wrap, SLIDE, scale, { x: 0, y: 400 }, { hasPrev: false, hasNext: true }), null);
  assert.equal(adjacentSlideFocus(wrap, SLIDE, scale, { x: 0, y: -400 }, { hasPrev: true, hasNext: false }), null);
});
