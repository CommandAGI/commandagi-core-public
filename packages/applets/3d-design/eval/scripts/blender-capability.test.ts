import assert from "node:assert/strict";
import { test } from "node:test";
import { blenderCapability, blenderEdges, BlenderNotReady } from "../src/blender";

/**
 * A probe that did not finish — a launch that timed out or could not start on a loaded machine — says what this moment
 * could not do, not what this machine cannot do. Only a pass or the sandbox's own refusal is kept: a cached "no" from a
 * loaded minute cost the whole service its Blender, and every `.blend` picture of that process (2026-10-26,
 * browser_drive_previews). This file is one process of its own, so the verdict below starts with nothing kept.
 */
test("a probe that did not finish is not the machine's verdict: the next ask probes again", async () => {
  const launch = blenderEdges.launch;
  try {
    blenderEdges.launch = async () => {
      throw new BlenderNotReady("Blender import did not finish");
    };
    assert.deepEqual(await blenderCapability(), { available: false }, "this ask finds no Blender");
  } finally {
    blenderEdges.launch = launch;
  }
  assert.deepEqual(
    await blenderCapability(),
    { available: true, version: "4.0.2" },
    "the next ask runs the real probe, which passes: the failed one was not kept",
  );
  assert.deepEqual(await blenderCapability(), { available: true, version: "4.0.2" }, "and the pass is kept");
});
