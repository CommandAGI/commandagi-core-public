import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredExplode, explodeCycle, explodeOffset, type Vec3 } from "./explode";

test("an exploded view moves each body along its declared line, a placed file's bodies with their placement", () => {
  // A drone: the canopy goes up, the board (a placed .pcb.tsx: its bodies are `board/<id>`) half as far, the battery
  // down; a motor says nothing and moves away from the middle.
  const meta: Record<string, { explode?: Vec3 }> = { canopy: { explode: [0, 0, 120] }, board: { explode: [0, 0, 60] }, battery: { explode: [0, 0, -80] }, motor: {} };
  const middle: Vec3 = [0, 0, 10];
  const at = (id: string, center: Vec3, percent: number) => explodeOffset(center, middle, declaredExplode(id, meta), percent);
  assert.deepEqual(at("canopy", [0, 0, 40], 100), [0, 0, 120]);
  assert.deepEqual(at("board/U1", [5, 3, 22], 50), [0, 0, 30], "a part of the placed board travels with the board");
  assert.deepEqual(at("board/J4/pin1", [5, 3, 22], 100), [0, 0, 60], "at any depth");
  assert.deepEqual(at("battery", [0, 0, -5], 25), [0, 0, -20]);
  assert.deepEqual(at("motor", [70, 70, 10], 100), [70, 70, 0], "undeclared: its own distance from the middle");
  for (const id of ["canopy", "board/U1", "battery", "motor"]) assert.deepEqual(at(id, [70, 70, 10], 0), [0, 0, 0], `${id} is in its place as built`);
  assert.equal(declaredExplode("boardX", meta), null, "a prefix of the id is not its placement");
});

test("a played exploded view starts and ends as built and holds open in the middle, without a jump", () => {
  assert.equal(explodeCycle(0), 0);
  assert.equal(explodeCycle(1), 0);
  assert.equal(explodeCycle(0.5), 100);
  let last = 0;
  for (let i = 1; i <= 1000; i++) {
    const p = explodeCycle(i / 1000);
    assert.ok(Math.abs(p - last) < 1, `a frame's step is under 1 % at ${i / 1000}`);
    last = p;
  }
});
