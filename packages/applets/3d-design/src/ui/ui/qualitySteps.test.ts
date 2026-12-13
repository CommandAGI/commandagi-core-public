// The Matrix's quality steps (./qualitySteps): slow frames step the cost down, fast ones back up, and never in a loop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { QUALITY_STEPS, QualityGovernor } from "./qualitySteps";

/** Runs frames of `ms` for `seconds`; the steps taken. */
function run(g: QualityGovernor, clock: { now: number }, ms: number, seconds: number): number[] {
  const steps: number[] = [];
  for (const end = clock.now + seconds * 1000; clock.now < end; ) {
    clock.now += ms;
    if (g.frame(ms, clock.now)) steps.push(g.level);
  }
  return steps;
}

test("each step costs no more than the one before it, and the last marches no clouds", () => {
  for (let i = 1; i < QUALITY_STEPS.length; i++) {
    const a = QUALITY_STEPS[i - 1]!, b = QUALITY_STEPS[i]!;
    assert.ok(b.cloudScale >= a.cloudScale && b.cloudSteps <= a.cloudSteps && b.lampFieldPx <= a.lampFieldPx && b.treeShare <= a.treeShare && b.pixelScale <= a.pixelScale && b.buildingsReach <= a.buildingsReach, `step ${i}`);
  }
  assert.equal(QUALITY_STEPS[QUALITY_STEPS.length - 1]!.clouds, false);
});

test("a device that holds 60 a second stays at its step", () => {
  const g = new QualityGovernor(0), clock = { now: 0 };
  assert.deepEqual(run(g, clock, 16.7, 60), []);
  assert.equal(g.level, 0);
});

test("slow frames step down within seconds, as far as the frames stay slow, and no further than the last step", () => {
  const g = new QualityGovernor(0), clock = { now: 0 };
  // 80 ms a frame whatever the step: every step is taken, one at a time.
  const steps = run(g, clock, 80, 30);
  assert.deepEqual(steps, [1, 2, 3]);
  assert.ok(clock.now > 0 && g.level === 3);
  assert.deepEqual(run(g, clock, 80, 30), [], "there is no step under the last");
});

test("a device that is fast one step down is asked once to go back up, and is not asked again when that fails", () => {
  const g = new QualityGovernor(0), clock = { now: 0 };
  assert.deepEqual(run(g, clock, 60, 4), [1], "slow at step 0");
  // Fast at step 1: after the long window it tries step 0 again.
  assert.deepEqual(run(g, clock, 18, 16), [0]);
  // Step 0 is slow again: back down, and step 0 is not tried again in ten minutes of fast frames.
  assert.deepEqual(run(g, clock, 60, 4), [1]);
  assert.deepEqual(run(g, clock, 18, 600), []);
  assert.equal(g.level, 1);
});

test("a small device starts at step 2 and never goes over it; a stall is not a slow frame", () => {
  const g = new QualityGovernor(2), clock = { now: 0 };
  assert.deepEqual(run(g, clock, 10, 120), []);
  assert.equal(g.level, 2);
  const h = new QualityGovernor(0);
  // A hidden tab now and then: one frame a second late among fast ones.
  const clock2 = { now: 0 };
  for (let k = 0; k < 30; k++) {
    clock2.now += 1000;
    assert.equal(h.frame(1000, clock2.now), false);
    assert.deepEqual(run(h, clock2, 16.7, 2), []);
  }
  assert.equal(h.level, 0);
});

test("a device whose every frame takes over a second steps down to the last step", () => {
  const g = new QualityGovernor(2), clock = { now: 0 };
  assert.deepEqual(run(g, clock, 1500, 30), [3]);
});
