// THE LIBRARY'S LOAD-TIME GUARDS, ASSERTED FROM OUTSIDE THE LIBRARY.
//
// `model-library.ts` validates itself at module load: a provenance claim pointing at a parameter that
// is not there, a VTO outside its own published band, an fT anchor on a model with no transit time,
// and — the one W17 added — a capacitance or transit time set at `datasheet` confidence whose cited
// source does not quote it. Each of those THROWS on import.
//
// A throw on import cannot be scored from a test file that imports the library, because the file
// stops loading and a green run then means "not examined" rather than "passed". That is the exact
// blind spot `scripts/testing/mutate.mjs` reports as VACUOUS. So this file imports NOTHING from the engine and
// asks a child process instead: the assertion is that the shipped library loads, and the mutation
// record is what proves the guard fires when it should not.
//
// DETERMINISTIC: no Math.random, no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("the shipped model library imports — every self-check passes on the real data", () => {
  const target = fileURLToPath(new URL("./model-library.ts", import.meta.url));
  const run = spawnSync(process.execPath, ["--import", "tsx", target], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(
    run.status,
    0,
    `importing model-library.ts threw, so one of its self-checks rejected the shipped data:\n` +
      `${run.stderr}`,
  );
});
