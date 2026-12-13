// A FRAME WITHOUT A VIEW IS STILL DRAWN: a world that moved to a server place (`away`) gets the engine's frame from a
// host with no design module, and no view. The viewport draws what `take()` gives (its people and the robots it drives
// pose by the engine's frame): a frame taken as nothing left Factory C's people in their first pose in every clip.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/live-world-frame.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveWorld } from "./live-world";
import type { CompiledScene } from "./compile";
import type { SimFrame, SimSession } from "@commandagi/adapters/sim-session.js";

test("a frame with the engine's frame and no view is a frame to draw, at its time, the features as the last view left them", () => {
  const world = new LiveWorld({ bodies: [], scene: {} } as unknown as CompiledScene, {} as SimSession, () => {});
  const raw = new Float64Array([1, 2, 3]);
  world.receiveFrame({ type: "frame", t: 2.5, frame: raw, taken: 1250 } as unknown as SimFrame);
  const first = world.take();
  assert.ok(first, "the frame is taken: the people are posed by it");
  assert.equal(first.t, 2.5);
  assert.equal(world.raw, raw);
  const view = { rigid: { box: { q: [0, 0, 0, 1], dp: [1, 2, 3] } }, points: {}, pressure: {}, cloth: [], rods: {}, connectors: [], t: 3, sets: {}, clothSpeed: 0, limited: false, plant: {}, plantEvents: {} };
  world.receiveFrame({ type: "frame", t: 3, view, frame: raw, taken: 1500 } as unknown as SimFrame);
  assert.deepEqual(world.take()?.rigid, view.rigid);
  world.receiveFrame({ type: "frame", t: 3.5, frame: raw, taken: 1750 } as unknown as SimFrame);
  const kept = world.take();
  assert.equal(kept?.t, 3.5);
  assert.deepEqual(kept?.rigid, view.rigid, "the features stay where the last view drew them");
  assert.equal(world.take(), null, "a frame is drawn once");
});
