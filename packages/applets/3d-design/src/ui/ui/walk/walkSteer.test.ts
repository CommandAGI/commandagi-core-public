// Run: cd packages/applets/3d-design && node --import tsx --test src/ui/ui/walk/walkSteer.test.ts
// What a hand may ask of the walker (docs/fpv-walker.md § the `steer` goal): every goal the page sends is one the
// session takes, a held command never outlives the hand, and the thumbpad walks eight ways.
import assert from "node:assert/strict";
import test from "node:test";
import { goalProblem } from "@commandagi/world/sim-humanoid.js";
import { NO_HANDS, SteerClock, keyHands, padHands, steerOf } from "./walkSteer";

const NECK = [-0.6, 0.8] as const;

test("every steer the hands can make is a goal the session takes, its pitch within the neck", () => {
  for (const forward of [-1, -0.5, 0, 0.5, 1])
    for (const side of [-1, 0, 1])
      for (const run of [false, true])
        for (const pitch of [-1.4, 0, 1.4]) {
          const g = steerOf({ forward, side, run, crouch: run }, { heading: 7, pitch }, NECK);
          assert.equal(goalProblem(g), null, JSON.stringify(g));
          assert.ok((g.pitch as number) >= NECK[0] && (g.pitch as number) <= NECK[1]);
        }
  assert.equal(steerOf({ forward: 1, side: 0, run: false, crouch: false }, { heading: 0, pitch: 0 }, NECK).forward, 0.7);
  assert.equal(steerOf({ forward: 1, side: 0, run: true, crouch: false }, { heading: 0, pitch: 0 }, NECK).forward, 1.6);
  assert.equal(steerOf({ forward: -1, side: 0, run: true, crouch: false }, { heading: 0, pitch: 0 }, NECK).forward, -0.5);
});

test("held, it steers 10 times a second; let go, once with no speed; then nothing", () => {
  const c = new SteerClock(), look = { heading: 0, pitch: 0 }, w = keyHands(new Set(["w"]), false);
  const sent: number[] = [];
  for (let t = 0; t <= 1000; t += 16) if (c.tick(t, w, look, NECK)) sent.push(t);
  assert.ok(sent.length >= 10 && sent.length <= 11, `${sent.length} sends in a second`);
  const stop = c.tick(1010, NO_HANDS, look, NECK);
  assert.equal(stop?.forward, 0);
  assert.equal(stop?.side, 0);
  for (let t = 1020; t < 2000; t += 16) assert.equal(c.tick(t, NO_HANDS, look, NECK), null);
  // A look that turns while no key is held turns the body: sent, at most 10 a second.
  assert.ok(c.tick(2000, NO_HANDS, { heading: 0.3, pitch: 0 }, NECK));
  assert.equal(c.tick(2050, NO_HANDS, { heading: 0.4, pitch: 0 }, NECK), null);
});

test("the thumbpad walks eight ways, runs at its edge forward, and stands at its centre", () => {
  const way = (x: number, y: number) => {
    const h = padHands(x, y, false);
    return [h.forward, h.side];
  };
  assert.deepEqual(way(0, 0.6), [1, 0]);
  assert.deepEqual(way(0, -0.6), [-1, 0]);
  assert.deepEqual(way(-0.6, 0), [0, 1]);
  assert.deepEqual(way(0.6, 0), [0, -1]);
  assert.deepEqual(way(0.5, 0.5), [1, -1]);
  assert.deepEqual(way(-0.5, -0.5), [-1, 1]);
  assert.deepEqual(way(0.1, 0.1), [0, 0]);
  assert.equal(padHands(0, 1, false).run, true);
  assert.equal(padHands(0, 0.6, false).run, false);
});
