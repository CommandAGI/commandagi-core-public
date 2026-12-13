// The feature cache keys a step by what it reads (`stepKeyer` in `ui/model/rebuild.ts`): an edit of one branch of a
// part runs that branch and what joins it, and an independent branch is not run again. Each rebuild resumed from the
// cache is held to the full rebuild of the same document, byte for byte (BRep text of every body, the observation,
// the meshes). Real kernel; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type RebuildResult, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache, keyText, sha256Hex } from "@commandagi/app-3d-design/ui/model/feature-cache";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { observeRebuilt } from "../src/observe-core.js";

type Kernel = Awaited<ReturnType<typeof getKernel>>;

interface Branches {
  /** Chain A's first box, x size (mm). */
  a?: number;
  /** Chain B's last cut, its radius. */
  b?: number;
  /** The join's fillet radius. */
  join?: number;
  /** B's cut names no operand: it reads every body before it. */
  implicit?: boolean;
  /** A box inserted on A's chain before A's cut, a body of A. */
  inserted?: boolean;
  /** A's fillet suppressed. */
  suppressA?: boolean;
  /** The join names A alone. */
  removeOperand?: boolean;
}

/**
 * Two chains, each with a boolean and a fillet or chamfer of its own, then a union of the two and a fillet of the join.
 * A is a plate at x < 0, B a block at x > 0; they touch at x = 0.
 */
function branches(o: Branches = {}): ThreeDDocument {
  const a = o.a ?? 40;
  const lines = [
    `<box id="a1" center={[${-a / 2}, 0, 5]} size={[${a}, 30, 10]} operation="new" />`,
    o.inserted ? `<box id="a1x" center={[${-a / 2}, 0, 12]} size={[8, 8, 4]} operation="add" consumes={["a1"]} />` : "",
    `<cylinder id="a2" center={[${-a / 2}, 0, -1]} axis={[0, 0, 1]} radius={5} height={12} operation="cut" consumes={["a1"]} />`,
    `<fillet id="a3" radius={1.5} consumes={["a1"]}${o.suppressA ? " suppressed={true}" : ""} edges={[{ kind: "edge", select: { parallel: [0, 0, 1], inBox: { min: [${-a - 1}, -16, -1], max: [${-a + 1}, 16, 11] } } }]} />`,
    `<box id="b1" center={[15, 0, 10]} size={[30, 30, 20]} operation="new" />`,
    `<box id="b2" center={[15, 0, 20]} size={[10, 40, 8]} operation="cut" consumes={["b1"]} />`,
    `<cylinder id="b3" center={[22, 0, -1]} axis={[0, 0, 1]} radius={${o.b ?? 3}} height={30} operation="cut"${o.implicit ? "" : ` consumes={["b1"]}`} />`,
    `<chamfer id="b4" distance={1} consumes={["b1"]} edges={[{ kind: "edge", select: { parallel: [0, 1, 0], inBox: { min: [29, -21, 19], max: [31, 21, 21] } } }]} />`,
    `<combine id="join" operation="union" consumes={${o.removeOperand ? `["a1"]` : `["a1", "b1"]`}} />`,
    `<fillet id="joinRound" radius={${o.join ?? 2}} consumes={["join"]} edges={[{ kind: "edge", select: { parallel: [0, 1, 0], inBox: { min: [-1, -16, 9], max: [1, 16, 11] } } }]} />`,
  ].filter(Boolean);
  const source = `export default () => (\n  <part name="branches">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n`;
  return documentOfGraph(runCodeSource({ path: "Branches.3d.tsx", source, inputs: {} }).graph);
}

function fingerprint(kernel: Kernel, doc: ThreeDDocument, result: RebuildResult): Record<string, string> {
  const { observation, meshes } = observeRebuilt(doc, result);
  const { rebuildMs: _r, featureMs: _f, bodyMs: _b, meshMs: _m, reused: _u, ...stated } = observation as typeof observation & Record<string, unknown>;
  const brepOf = (kernel.occ as unknown as { brepAlone(h: unknown): string }).brepAlone.bind(kernel.occ);
  const parts: Record<string, unknown> = {
    observation: stated,
    meshes,
    bodies: result.bodies.map((b) => [b.id, b.featureIds, brepOf(b.shape)]),
    errors: result.errors,
    sketches: [...result.sketches].map(([id, s]) => [id, s.regions, s.primary, s.sketch]),
    results: [...result.results].map(([id, r]) => [id, r.operation, r.tool === null, r.bodiesAfter.length]),
    snapshots: [...(result.snapshots ?? new Map())].map(([id, s]) => [id, s.before.length, s.after.length]),
    threads: result.threads,
    holes: result.holes,
  };
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, sha256Hex(keyText(v))]));
}

/** The cached rebuild, held to the full one; returns the features that ran. */
function ran(kernel: Kernel, cache: FeatureCache<StepEntry>, label: string, doc: ThreeDDocument): string[] {
  const full = rebuild(doc, kernel as never);
  const cached = rebuild(doc, kernel as never, undefined, { cache });
  assert.deepEqual(fingerprint(kernel, doc, cached), fingerprint(kernel, doc, full), `${label}: the cached rebuild differs from the full one`);
  return Object.keys(cached.featureMs ?? {}).sort();
}

test("an edit of an early feature of one branch runs that branch and the join, and no feature of the other", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  const cold = branches();
  assert.deepEqual(rebuild(cold, kernel as never).errors, {}, "the part builds");
  assert.deepEqual(ran(kernel, cache, "cold", cold), ["a1", "a2", "a3", "b1", "b2", "b3", "b4", "join", "joinRound"]);
  assert.deepEqual(ran(kernel, cache, "A's first box wider", branches({ a: 44 })), ["a1", "a2", "a3", "join", "joinRound"]);
  assert.deepEqual(ran(kernel, cache, "B's last cut wider", branches({ a: 44, b: 4 })), ["b3", "b4", "join", "joinRound"]);
  assert.deepEqual(ran(kernel, cache, "the join's fillet", branches({ a: 44, b: 4, join: 3 })), ["joinRound"]);
  assert.deepEqual(ran(kernel, cache, "back to the first", branches()), [], "every step is found");
});

test("a read the cut does not name, a body inserted, a suppressed feature and an operand removed each run what reads them", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  ran(kernel, cache, "cold", branches({ implicit: true }));
  // B's cut names no operand: it reads every body before it in the order (A's too), so A's edit runs it and what follows.
  const implicit = ran(kernel, cache, "A edited, B's cut implicit", branches({ implicit: true, a: 44 }));
  for (const id of ["a1", "a2", "a3", "b3", "b4", "join", "joinRound"]) assert.ok(implicit.includes(id), `${id} ran: ${implicit}`);
  assert.ok(!implicit.includes("b1") && !implicit.includes("b2"), `B's steps before the cut are kept: ${implicit}`);

  ran(kernel, cache, "cold", branches());
  // A box added on A before its cut: A's cut and fillet read the body it changed, though their own fields are the same.
  assert.deepEqual(ran(kernel, cache, "a box inserted on A", branches({ inserted: true })), ["a1x", "a2", "a3", "join", "joinRound"]);
  assert.deepEqual(ran(kernel, cache, "A's fillet suppressed", branches({ suppressA: true })), ["join", "joinRound"]);
  assert.deepEqual(ran(kernel, cache, "A's fillet back", branches()), []);
  // The join names A alone: B stands apart, and the join's fillet reads the join's body.
  const removed = ran(kernel, cache, "the join names A alone", branches({ removeOperand: true }));
  assert.deepEqual(removed, ["join", "joinRound"]);
});
