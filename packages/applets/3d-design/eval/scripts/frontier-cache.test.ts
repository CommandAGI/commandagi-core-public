// The frontier (`ui/model/frontier.ts`): a second kernel with an empty feature cache continues a document from the
// steps a first kernel kept as binary BRep, and its rebuild is its own full rebuild to the byte. Kernel B is a second
// OCCT instance with its own memory, as a page worker started again, or a second worker, loads. The frontier crosses
// between them through `structuredClone`, as IndexedDB copies it. Real kernel; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { relative } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache, keyText } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { Frontier } from "@commandagi/app-3d-design/ui/model/frontier";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { loadOcct } from "../src/occ.js";
import { bracket40 } from "./bracket40.js";
import { editAt, fingerprint, repo, seedDocuments, type Kernel } from "./rebuild-fingerprint.js";
import { readThreeD } from "./read-code.js";

async function secondKernel(): Promise<Kernel> {
  const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
  return { occ: new OccApiImpl(occt), gcs } as unknown as Kernel;
}

/** A rebuild in `k` that adds its steps to `frontier`, settled at once (an engine settles them when idle). */
function written(k: Kernel, doc: ThreeDDocument, frontier: Frontier) {
  const cache = new FeatureCache<StepEntry>();
  const r = rebuild(doc, k as never, undefined, { cache, frontier });
  frontier.settle(k.occ as never, (key) => {
    const kept = cache.peek(key);
    return kept?.kind === "delta" ? kept : undefined;
  });
  return r;
}

/** The frontier as a store hands it back: a structured clone of what was written. */
const carried = (f: Frontier) => new Frontier(f.bounds, structuredClone(f.blob()));

/** Kernel B's rebuild of `doc` from `frontier` and an empty cache, held to B's full rebuild; the features that ran. */
function resumed(b: Kernel, doc: ThreeDDocument, frontier: Frontier, label: string): string[] {
  const full = fingerprint(b, doc, rebuild(doc, b as never));
  const r = rebuild(doc, b as never, undefined, { cache: new FeatureCache<StepEntry>(), frontier });
  assert.deepEqual(fingerprint(b, doc, r), full, `${label}: the rebuild continued from the frontier differs from the full one`);
  return Object.keys(r.featureMs ?? {});
}

const bracket = (radius: number) => documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);

const branches = (a: number, b: number) => documentOfGraph(runCodeSource({ path: "Branches.3d.tsx", inputs: {}, source: `export default () => (
  <part name="branches">
    <box id="a1" center={[0, 0, 5]} size={[${a}, 20, 10]} operation="new" />
    <box id="a2" center={[0, 0, 10]} size={[6, 30, 6]} operation="cut" consumes={["a1"]} />
    <box id="b1" center={[60, 0, 5]} size={[30, 20, 10]} operation="new" />
    <box id="b2" center={[60, 0, 10]} size={[${b}, 30, 6]} operation="cut" consumes={["b1"]} />
    <box id="join" center={[30, 0, 2]} size={[40, 10, 4]} operation="add" consumes={["a1", "b1"]} />
  </part>
);` }).graph);

test("a second kernel continues a document from the frontier: only the edited branch and the join run", { timeout: 300_000 }, async () => {
  const a = await getKernel();
  const b = await secondKernel();
  const frontier = new Frontier();
  written(a, branches(30, 6), frontier);
  assert.equal(frontier.size, 5, `every step wrote settled text (${frontier.unsettled} did not)`);
  // The same document in B: nothing runs. An edit of branch B's cut: that cut and the join run, branch A is read.
  assert.deepEqual(resumed(b, branches(30, 6), carried(frontier), "branches again"), []);
  assert.deepEqual(resumed(b, branches(30, 8), carried(frontier), "branch B edited"), ["b2", "join"]);
});

test("a page worker started again edits the last fillet of a 40-feature bracket without its 39 steps", { timeout: 300_000 }, async () => {
  const a = await getKernel();
  const b = await secondKernel();
  const frontier = new Frontier();
  written(a, bracket(1), frontier);
  const ran = resumed(b, bracket(2), carried(frontier), "bracket, last fillet");
  // Every step's shapes read back as themselves, so all 40 are in the frontier and B runs the edited fillet alone.
  assert.equal(frontier.size, 40, `${frontier.unsettled} steps did not settle`);
  assert.deepEqual(ran, ["roots"]);
});

test("over the seed documents, an edit continued from the frontier in a second kernel is that kernel's full rebuild", { timeout: 1_800_000 }, async (t) => {
  const a = await getKernel();
  const b = await secondKernel();
  let compared = 0, steps = 0, kept = 0, unsettled = 0, ranB = 0, featuresB = 0;
  const unsteady: string[] = [];
  for (const path of seedDocuments()) {
    const name = relative(repo, path);
    let doc: ThreeDDocument;
    try {
      doc = await readThreeD(path);
      rebuild(doc, a as never);
    } catch {
      continue;
    }
    const edited = editAt(doc, (ids) => ids[Math.floor(ids.length / 2)]);
    if (!edited) continue;
    // A document whose full rebuild in B is not the same twice has no one result to hold the continuation to.
    if (keyText(fingerprint(b, edited, rebuild(edited, b as never))) !== keyText(fingerprint(b, edited, rebuild(edited, b as never)))) {
      unsteady.push(name);
      continue;
    }
    const frontier = new Frontier();
    written(a, doc, frontier);
    kept += frontier.size;
    unsettled += frontier.unsettled;
    steps += frontier.size + frontier.unsettled;
    const ran = resumed(b, edited, carried(frontier), name);
    ranB += ran.length;
    featuresB += Object.keys(edited.features).length;
    compared++;
  }
  t.diagnostic(`compared ${compared} documents; steps kept ${kept} of ${steps} delta steps (${unsettled} not settled); in B ran ${ranB} of ${featuresB} features; unsteady: ${unsteady.join(", ") || "none"}`);
  assert.ok(compared >= 40, `only ${compared} documents compared`);
  // Every delta step settles: binary BRep reads back exactly (docs/research/3d-performance.md § every step settles).
  assert.equal(unsettled, 0, `${unsettled} of ${steps} steps did not settle`);
  assert.ok(ranB < featuresB / 3, `B ran ${ranB} of ${featuresB} features`);
});
