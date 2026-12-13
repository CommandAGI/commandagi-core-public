// ONE LARGE SKETCH SOLVES. A corrugated sheet of 170 arcs in one sketch (bunker's container walls and roof, 2026-11-04)
// aborted the sketch solver with Aborted(OOM): PlaneGCS's heap was a fixed 16 MiB, and its dense solve of one sketch of
// about 100 arcs filled it (packages/kernels/gcs-core/wasm/build.mjs). Here the sheet's `.3d.tsx` is rebuilt as the
// service rebuilds it, and the extruded sheet is the volume its code declares.
import assert from "node:assert/strict";
import { test } from "node:test";
import { observeThreeD } from "../src/observe.js";
import { observeResult } from "../src/observe-core.js";
import { corrugatedSheetCode, corrugatedSheetDocText, corrugatedSheetVolume } from "./corrugated-sheet.js";

test("a corrugated sheet of 170 arcs in one sketch solves and extrudes to the volume its code declares", { timeout: 120_000 }, async () => {
  const waves = 85;
  const text = await corrugatedSheetDocText(corrugatedSheetCode({ waves }));
  const { observation } = observeResult(await observeThreeD(text, "corrugated-170")) as { observation: { errors: Record<string, string>; bodies: { mass: { volume: number } }[] } };
  assert.deepEqual(observation.errors, {});
  assert.equal(observation.bodies.length, 1);
  const volume = observation.bodies[0]!.mass.volume, expected = corrugatedSheetVolume({ waves });
  assert.ok(Math.abs(volume / expected - 1) < 1e-6, `volume ${volume}, expected ${expected}`);
});
