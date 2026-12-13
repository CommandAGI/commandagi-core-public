import assert from "node:assert/strict";
import test from "node:test";
import { deriveBoardBounds, deriveBoardLayerStack, derivePadRenderProfile } from "./board3d-render";
import type { PadView } from "./types";

test("board layer stack keeps copper and mask outside the dielectric", () => {
  const stack = deriveBoardLayerStack(1.6);
  assert.equal(stack.thickness, 1.6);
  assert.ok(stack.bottomMaskZ < stack.bottomCopperZ);
  assert.ok(stack.topCopperZ > stack.thickness);
  assert.ok(stack.topMaskZ > stack.topCopperZ);
  assert.equal(deriveBoardLayerStack(0).thickness, 1.6);
});

test("pad profiles resolve wildcard copper, plated drills, and roundrect radius", () => {
  const pad = {
    at: { x: 4, y: 9 },
    local: { x: 0, y: 0 },
    rot: 90,
    size: { w: 2, h: 1 },
    shape: "roundrect",
    roundrectRatio: 0.4,
    layers: ["*.Cu", "*.Mask"],
    padType: "thru_hole",
    drill: { w: 0.6, h: 0.8, oval: true },
  } as PadView;
  const profile = derivePadRenderProfile(pad);
  assert.equal(profile.top, true);
  assert.equal(profile.bottom, true);
  assert.equal(profile.plated, true);
  assert.equal(profile.cy, -9);
  assert.equal(profile.rotation, -Math.PI / 2);
  assert.equal(profile.cornerRadius, 0.2);
  assert.equal(profile.drillWidth, 0.6);
  assert.equal(profile.drillHeight, 0.8);
});

test("board bounds provide a stable minimum camera span", () => {
  assert.deepEqual(deriveBoardBounds({ minX: 2, minY: 4, maxX: 6, maxY: 7 }), {
    centerX: 4,
    centerY: -5.5,
    spanX: 4,
    spanY: 3,
    span: 10,
  });
});
