// THE PAGE'S SCHEDULER ON ITS EDGES, MEASURED (docs/research/3d-performance.md § the scheduler's edges): the page's
// kernel (packages/appkit/workbench/page-kernel.js) on real kernels, each of its workers a Node worker thread
// (./page-workers.ts), on 8 branches of 18 features (144), as the browser measurement's large branches.
//
//  - `open`: a document opened before the warm-up ends (the editor's prepare, the code's run of 300 ms, the open), on
//    a page whose warm-up starts at that prepare, against a page of one worker.
//  - `edits`: on warm workers, an edit of 4 branches at their first feature (split), then of the same 4 at a middle
//    feature (the leading features are held where each branch was built), then of 4 at their first feature sent with
//    no reach (a parameter's edit as the page sees one), each against one worker.
//  - `load`: edits of every branch while a load of busy worker threads comes and goes every few seconds: the
//    estimate of the way chosen against what it took (the probe follows the load).
//
// Milliseconds from the call to the whole answer; the 1-minute load with each case.
//
//   npx tsx scripts/scheduler-measure.ts [--runs 3] [--cases open,edits,load] [--out file.json]
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { editFocus } from "@commandagi/app-3d-design/ui/model/focus";
import { percentiles } from "@commandagi/world/spans.js";
import { createPageKernel, warmUpDocument } from "../../../../appkit/workbench/page-kernel.js";
import { threadScope } from "./page-workers.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 3);
const cases = (arg("--cases") ?? "open,edits,load").split(",");
const r1 = (x: number) => Math.round(x * 10) / 10;
const load = () => r1(loadavg()[0]!);
const p50 = (xs: number[]) => r1(percentiles(xs).p50!);

/** 8 branches of 18 features: a plate, its hole, fillet, slot, chamfer and tab, and 6 holes each chamfered. */
function source(salt: number): string {
  const lines: string[] = [];
  for (let i = 0; i < 8; i++) {
    const x = i * 50;
    lines.push(
      `<box id="p${i}" center={[${x}, 0, 5]} size={[${40 + salt}, 30, 10]} operation="new" />`,
      `<cylinder id="h${i}" center={[${x}, 0, -1]} axis={[0, 0, 1]} radius={5} height={12} operation="cut" consumes={["p${i}"]} />`,
      `<fillet id="f${i}" radius={1.5} consumes={["p${i}"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`,
      `<box id="s${i}" center={[${x}, 12, 10]} size={[30, 4, 6]} operation="cut" consumes={["p${i}"]} />`,
      `<chamfer id="c${i}" distance={0.5} consumes={["p${i}"]} edges={[{ kind: "edge", select: { parallel: [1, 0, 0], inBox: { min: [${x - 20}, 9, 6.9], max: [${x + 20}, 15, 7.1] } } }]} />`,
      `<box id="t${i}" center={[${x + 22}, 0, 5]} size={[8, 10, 4]} operation="add" consumes={["p${i}"]} />`,
    );
    for (let h = 0; h < 6; h++) {
      const hx = r1(x - 15 + (30 * (h + 0.5)) / 6);
      lines.push(
        `<cylinder id="q${i}_${h}" center={[${hx}, -9, -1]} axis={[0, 0, 1]} radius={1.2} height={12} operation="cut" consumes={["p${i}"]} />`,
        `<chamfer id="k${i}_${h}" distance={0.3} consumes={["p${i}"]} edges={[{ kind: "edge", select: { radius: { min: 1.19, max: 1.21 }, inBox: { min: [${r1(hx - 2)}, -11, 9.9], max: [${r1(hx + 2)}, -7, 10.1] } } }]} />`,
      );
    }
  }
  return `export default () => (\n  <part name="branches">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n`;
}
const docOf = (salt: number): ThreeDDocument => documentOfGraph(runCodeSource({ path: "Branches.3d.tsx", source: source(salt), inputs: {} }).graph);
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
/** `doc` with feature `id`'s number `field` moved by `by`. */
const nudged = (doc: ThreeDDocument, ids: string[], by: number): ThreeDDocument => ({
  ...doc,
  features: Object.fromEntries(Object.entries(doc.features).map(([id, f]) => {
    if (!ids.includes(id)) return [id, f];
    const g = f as unknown as Record<string, unknown>;
    if (Array.isArray(g.size)) return [id, { ...f, size: [(g.size as number[])[0]! + by, ...(g.size as number[]).slice(1)] }];
    return [id, { ...f, radius: (g.radius as number) + by / 10 }];
  })) as ThreeDDocument["features"],
});

type Kernel = ((path: string, request: unknown, opts?: unknown) => Promise<{ status: number; body: unknown }>) & { split(): Record<string, unknown> | null; warm(): Promise<number>; probe(): Promise<unknown>; probed(): unknown };
const make = (scope: unknown, options: Record<string, unknown>) => createPageKernel({ workerUrl: () => "worker.js", scope: scope as never, idleMs: 600000, ...options }) as unknown as Kernel;
async function timed(kernel: Kernel, doc: ThreeDDocument, params: Record<string, unknown>) {
  const t0 = performance.now();
  const out = await kernel("/v1/observe", { inputs: { doc: docFile(serializeDocument(doc)) }, params: { digest: "d", ...params } });
  const ms = performance.now() - t0;
  if (out.status !== 200) throw new Error(JSON.stringify(out.body).slice(0, 300));
  const s = kernel.split() ?? {};
  return { ms: r1(ms), ran: s.ran ?? "whole", kind: s.kind ?? "open", why: s.why, oneMs: s.oneMs, splitMs: s.splitMs, dirty: s.dirty };
}

const result: Record<string, unknown> = { measured: new Date().toISOString(), node: process.version, runs };

if (cases.includes("open")) {
  const rows: Record<string, unknown>[] = [];
  const at = load();
  for (let r = 0; r < runs; r++)
    for (const [tag, options] of [["one", { size: 1, split: false }], ["warming", { size: 4, warmUp: true }]] as const) {
      const t = threadScope();
      try {
        const kernel = make(t.scope, options);
        const t0 = performance.now();
        void kernel("/v1/prepare", { params: {} }).catch(() => {});
        await new Promise((res) => setTimeout(res, 300));
        const out = await timed(kernel, docOf(0.001 * (r + 1)), { open: true });
        rows.push({ tag, run: r, ...out, fromPrepare: r1(performance.now() - t0), threads: t.threads.length });
      } finally {
        await t.stop();
      }
    }
  const of = (tag: string) => rows.filter((x) => x.tag === tag);
  result.open = { load: [at, load()], one: p50(of("one").map((x) => x.ms as number)), warming: p50(of("warming").map((x) => x.ms as number)), ran: of("warming").map((x) => x.ran), rows };
  console.error("open", JSON.stringify(result.open, (k, v) => (k === "rows" ? undefined : v)));
}

if (cases.includes("edits")) {
  const at = load();
  const out: Record<string, { one: number[]; estimate: number[]; ran: unknown[]; dirty: unknown[]; est: unknown[] }> = {};
  for (let r = 0; r < runs; r++) {
    const t = threadScope();
    try {
      const kernels = { one: make(t.scope, { size: 1, split: false, warmUp: true }), estimate: make(t.scope, { size: 4, warmUp: true }) };
      for (const k of Object.values(kernels)) await k.warm();
      const docs = { one: docOf(0.01 + r * 0.1), estimate: docOf(0.02 + r * 0.1) };
      for (const [tag, k] of Object.entries(kernels)) await timed(k, docs[tag as "one"], { open: true });
      await new Promise((res) => setTimeout(res, 300));
      const four = [0, 1, 2, 3];
      const steps: [string, string[], boolean][] = [
        ["many", four.map((i) => `p${i}`), true],
        ["many", four.map((i) => `p${i}`), true],
        ["mid", four.map((i) => `q${i}_3`), true],
        ["mid", four.map((i) => `q${i}_4`), true],
        ["mid", four.map((i) => `q${i}_2`), true],
        ["noreach", [4, 5, 6, 7].map((i) => `p${i}`), false],
        ["noreach", [4, 5, 6, 7].map((i) => `p${i}`), false],
      ];
      let rev = 2;
      for (const [kind, ids, focused] of steps) {
        const row = (out[kind] ??= { one: [], estimate: [], ran: [], dirty: [], est: [] });
        for (const [tag, k] of Object.entries(kernels)) {
          const before = docs[tag as "one"];
          const after = (docs[tag as "one"] = nudged(before, ids, 0.5));
          const focus = focused ? editFocus([before], after) : undefined;
          const got = await timed(k, after, { revision: rev, ...(focus ? { focus: [...focus] } : {}) });
          row[tag as "one"].push(got.ms);
          if (tag === "estimate") {
            row.ran.push(got.ran);
            row.dirty.push(got.dirty);
            row.est.push({ oneMs: got.oneMs, splitMs: got.splitMs });
          }
        }
        rev++;
        await new Promise((res) => setTimeout(res, 200));
      }
    } finally {
      await t.stop();
    }
  }
  result.edits = { load: [at, load()], ...Object.fromEntries(Object.entries(out).map(([kind, x]) => [kind, { one: p50(x.one), estimate: p50(x.estimate), ran: x.ran, dirty: x.dirty, est: x.est, all: x }])) };
  console.error("edits", JSON.stringify(result.edits, (k, v) => (k === "all" ? undefined : v)));
}

if (cases.includes("load")) {
  const at = load();
  const t = threadScope();
  const hogScope = threadScope();
  try {
    const kernel = make(t.scope, { size: 4, warmUp: true });
    await kernel.warm();
    let doc = docOf(0.03);
    await timed(kernel, doc, { open: true });
    await new Promise((res) => setTimeout(res, 300));
    // The load: 8 threads building the warm-up's document of 8 branches over and over, on for 6 s and off for 6 s.
    const hog = make(hogScope.scope, { size: 8, split: false });
    let on = false, stop = false, salt = 5000;
    const hogs = Array.from({ length: 8 }, async () => {
      while (!stop) {
        if (!on) { await new Promise((res) => setTimeout(res, 50)); continue; }
        const text = warmUpDocument(salt++, 8);
        await hog("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "w", warm: true } }).catch(() => null);
      }
    });
    const edits: Record<string, unknown>[] = [];
    const started = performance.now();
    const all = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `p${i}`);
    for (let i = 0; performance.now() - started < 48000; i++) {
      on = Math.floor((performance.now() - started) / 6000) % 2 === 1;
      const before = doc;
      doc = nudged(before, all, 0.25);
      const focus = editFocus([before], doc);
      const got = await timed(kernel, doc, { revision: i + 2, focus: [...focus!] });
      const estimated = got.ran === "split" ? got.splitMs : got.oneMs;
      edits.push({ at: r1((performance.now() - started) / 1000), load: on, ms: got.ms, ran: got.ran, estimated, error: typeof estimated === "number" ? r1(Math.abs(got.ms - estimated) / got.ms) : null });
      await new Promise((res) => setTimeout(res, 400));
    }
    stop = true;
    await Promise.all(hogs);
    const errors = edits.map((e) => e.error).filter((e): e is number => typeof e === "number");
    result.load = { load: [at, load()], edits: edits.length, errorP50: p50(errors), errorP95: r1(percentiles(errors).p95!), probes: (kernel.probed() as { factor?: number } | null)?.factor ?? null, rows: edits };
    console.error("load", JSON.stringify(result.load, (k, v) => (k === "rows" ? undefined : v)));
  } finally {
    await t.stop();
    await hogScope.stop();
  }
}

const file = arg("--out");
if (file) writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, (k, v) => (k === "rows" || k === "all" ? undefined : v), 1));
