// THE PAGE'S WORKERS SPLIT ONE DOCUMENT (packages/appkit/workbench/page-kernel.js `splitObserve`; docs/local-platform.md
// § the scheduler, split builds), on real kernels: each worker a Node worker thread running the page's engine
// (./page-workers.ts). A document's first build on a page of four workers runs its independent groups on several
// workers, and the join reads their steps from binary BRep: its bodies and meshes are a one-worker build's, byte for
// byte. Streamed through the page's kernel, each body reaches the caller before the answer, and the answer is whole.
// An edit whose reach covers several branches splits too (`splitEdit`): its answer is one worker's edit, to the byte. The
// page's warm-up documents build on the kernel with no error (`warmUp`).
//
//   cd packages/applets/3d-design/eval && npx tsx --test scripts/page-split.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createPageKernel, warmUpDocument, WARM_UP_BRANCHES } from "../../../../appkit/workbench/page-kernel.js";
import { editFocus } from "@commandagi/app-3d-design/ui/model/focus";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { branches } from "./bench-docs.js";
import { threadScope } from "./page-workers.js";

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
/** What a build is, not where or how fast it ran: its bodies, meshes, errors and status. */
const WHERE = new Set(["rebuildMs", "featureMs", "bodyMs", "meshMs", "ran", "reused", "cached"]);
const bytesOf = (a: unknown) => JSON.stringify(a, (k, v) => (WHERE.has(k) ? undefined : v));

async function observeOn(size: number, text: string, onBody?: (c: { kind: string }) => void) {
  const t = threadScope();
  try {
    const kernel = createPageKernel({ workerUrl: () => "worker.js", scope: t.scope as never, size, idleMs: 60000, split: "always" as never });
    const out = await kernel("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d" } }, onBody ? { onBody } : {});
    assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 300));
    return { result: (out.body as { result: unknown }).result, threads: t.threads.length };
  } finally {
    await t.stop();
  }
}

for (const join of [false, true])
  test(`8 branches${join ? " and their join" : ""}: four workers split the first build, and it is one worker's build to the byte`, { timeout: 300000 }, async () => {
    const text = serializeDocument(branches(8, { join }));
    const one = await observeOn(1, text);
    const four = await observeOn(4, text);
    assert.equal(one.threads, 1);
    assert.equal(four.threads, 4, "the groups ran on four workers");
    assert.equal(bytesOf(four.result), bytesOf(one.result));
    const reused = (four.result as { observation: { reused?: string[] } }).observation.reused ?? [];
    assert.ok(reused.length >= 6, `the join read the other workers' steps from their BRep: ${reused.length}`);
    const observedHere = Object.keys((four.result as { observation: { bodyMs?: object } }).observation.bodyMs ?? {});
    assert.deepEqual(observedHere, [], "the join observed no body: each was observed where its group was built");
  });

test("streamed through the page's kernel, each body reaches the caller before the answer, and the answer is whole", { timeout: 300000 }, async () => {
  const text = serializeDocument(branches(4, { join: false }));
  const got: string[] = [];
  let answered = false;
  const streamed = await observeOn(1, text, (c) => {
    assert.ok(!answered);
    if (c.kind === "body") got.push((c as unknown as { body: { id: string } }).body.id);
  });
  answered = true;
  const whole = await observeOn(1, text);
  assert.equal(got.length, 4, `four bodies streamed: ${got}`);
  assert.equal(bytesOf(streamed.result), bytesOf(whole.result));
});

/** `doc` with the hole of each of `branches` made `radius`: an edit that reaches those branches and nothing else. */
const holesOf = (doc: ThreeDDocument, branches: number[], radius: number): ThreeDDocument => ({
  ...doc,
  features: Object.fromEntries(Object.entries(doc.features).map(([id, f]) => [id, branches.some((b) => id === `h${b}`) ? { ...f, radius } : f])) as ThreeDDocument["features"],
});

/** An open of `before` and then the edit to `after` on `size` workers: the edit's answer, and how the kernel built it. */
async function editOn(size: number, before: ThreeDDocument, after: ThreeDDocument, focused: boolean) {
  const t = threadScope();
  try {
    const kernel = createPageKernel({ workerUrl: () => "worker.js", scope: t.scope as never, size, idleMs: 60000, split: "always" as never });
    const opened = await kernel("/v1/observe", { inputs: { doc: docFile(serializeDocument(before)) }, params: { digest: "d", open: true } });
    assert.equal(opened.status, 200);
    // The worker pushes the document's groups after its answer (`groupMap`): the page plans the edit from them.
    await new Promise((r) => setTimeout(r, 200));
    const focus = focused ? editFocus([before], after) : undefined;
    const out = await kernel("/v1/observe", { inputs: { doc: docFile(serializeDocument(after)) }, params: { digest: "e", revision: 2, ...(focus ? { focus: [...focus] } : {}) } });
    assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 300));
    return { result: (out.body as { result: unknown }).result, how: (kernel as unknown as { split(): { kind?: string; ran: string; dirty?: number } }).split() };
  } finally {
    await t.stop();
  }
}

for (const [join, focused] of [[false, false], [true, false], [false, true], [true, true]] as const)
  test(`an edit of 4 of 8 branches${join ? " and their join" : ""}${focused ? ", focused" : ""}: four workers split it, and it is one worker's edit to the byte`, { timeout: 300000 }, async () => {
    const before = branches(8, { join });
    const after = holesOf(before, [0, 1, 2, 3], 4.2);
    const one = await editOn(1, before, after, focused);
    const four = await editOn(4, before, after, focused);
    assert.equal(one.how?.ran ?? "whole", "whole");
    assert.deepEqual([four.how.kind, four.how.ran], ["edit", "split"], JSON.stringify(four.how));
    // With its reach or without (the page reads what the edit changed), only the edited branches and the join that reads
    // them are built again.
    assert.equal(four.how.dirty, join ? 5 : 4);
    assert.equal(bytesOf(four.result), bytesOf(one.result));
  });

test("the page's warm-up documents build on the kernel with no error, and its workers warm", { timeout: 300000 }, async () => {
  const t = threadScope();
  try {
    const kernel = createPageKernel({ workerUrl: () => "worker.js", scope: t.scope as never, size: 2, idleMs: 60000, warmUp: true, idle: (f: () => void) => setTimeout(f, 0) } as never) as unknown as { warm(): Promise<number>; scheduler: { measured(e: string, c: string): { msPerUnit: number } | null } };
    assert.equal(await kernel.warm(), 2, "both workers ran every warm-up build without an error");
    assert.ok(kernel.scheduler.measured("warm-up", "line")?.msPerUnit! > 0, "the warm-up's rate is measured");
    // The warm-up ends with a probe of both ways on the real kernels: a split and one worker, back to back.
    const probed = (kernel as unknown as { probed(): { factor: number; oneMs: number; splitMs: number } | null }).probed();
    assert.ok(probed && probed.factor > 0 && probed.oneMs > 0 && probed.splitMs > 0, `the probe measured both ways: ${JSON.stringify(probed)}`);
    for (const branches of new Set(WARM_UP_BRANCHES)) assert.ok(warmUpDocument(7, branches).length > 0);
  } finally {
    await t.stop();
  }
});
