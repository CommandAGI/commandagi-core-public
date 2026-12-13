// THE YIELDING REBUILD (`ui/model/rebuild.ts` `rebuildYielding`): the same steps as `rebuild`, with a turn of the event
// loop between them, so an isolate that answers in lines sends each body while the rebuild goes on. Over the seed
// documents, with every body told final and a pause after every step, its result is the rebuild's to the byte, cold
// and from the feature cache; the bodies it tells final are the ones the rebuild tells, in the same order; and the
// pauses come while the rebuild goes on (before its last step). Real kernel; nothing mocked.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/rebuild-yielding.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { relative } from "node:path";
import { rebuild, rebuildYielding, type RebuildOptions, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { FeatureCache, keyText } from "@commandagi/app-3d-design/ui/model/feature-cache";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { fingerprint, repo, seedDocuments } from "./rebuild-fingerprint.js";
import { readThreeD } from "./read-code.js";

test("the yielding rebuild is the rebuild, byte for byte, over the seed documents, and pauses while it builds", { timeout: 900_000 }, async (t) => {
  const kernel = await getKernel();
  let compared = 0, paused = 0, early = 0;
  const unsteady: string[] = [];
  for (const path of seedDocuments()) {
    const name = relative(repo, path);
    let doc: ThreeDDocument;
    try {
      doc = await readThreeD(path);
      rebuild(doc, kernel as never);
    } catch {
      continue; // a document this process cannot open (a Python or Rust part)
    }
    const told = (into: string[]): RebuildOptions["final"] => (b) => void into.push(b.id);
    const syncTold: string[] = [];
    const once = fingerprint(kernel, doc, rebuild(doc, kernel as never, undefined, { final: told(syncTold) }));
    if (keyText(fingerprint(kernel, doc, rebuild(doc, kernel as never))) !== keyText(once)) {
      unsteady.push(name);
      continue;
    }
    // Cold, a pause after every step: each pause records how many bodies were told by then.
    const yieldTold: string[] = [];
    const pauses: number[] = [];
    const cold = await rebuildYielding(doc, kernel as never, undefined, { final: told(yieldTold) }, { everyMs: 0, pause: async () => void pauses.push(yieldTold.length) });
    assert.deepEqual(fingerprint(kernel, doc, cold), once, `${name}: the yielding rebuild differs from the rebuild`);
    assert.deepEqual(yieldTold, syncTold, `${name}: the bodies told final, and their order`);
    // From the feature cache: the same again.
    const cache = new FeatureCache<StepEntry>();
    rebuild(doc, kernel as never, undefined, { cache });
    const warm = await rebuildYielding(doc, kernel as never, undefined, { cache }, { everyMs: 0, pause: async () => undefined });
    assert.deepEqual(fingerprint(kernel, doc, warm), once, `${name}: the yielding rebuild from the cache differs`);
    compared++;
    if (pauses.length) paused++;
    if (pauses.some((n) => n > 0 && n < syncTold.length)) early++;
  }
  t.diagnostic(`compared ${compared} documents; ${paused} paused between steps; ${early} told a body final at a pause before the last; not the same twice: ${unsteady.join(", ") || "none"}`);
  assert.ok(unsteady.length <= 2, `full rebuilds that differ from themselves: ${unsteady.join(", ")}`);
  assert.ok(compared >= 40, `only ${compared} seed documents were compared`);
  assert.ok(early >= 10, `only ${early} documents told a body final before the rebuild's end`);
});
