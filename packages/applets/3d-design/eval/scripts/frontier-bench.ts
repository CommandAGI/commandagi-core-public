// What the frontier (`ui/model/frontier.ts`) is worth to a page worker started again, and what it costs the worker that
// writes it. Kernel A builds the document with a feature cache and a frontier; kernel B (a second OCCT instance, as a
// worker started again loads) has an empty cache and rebuilds an edit, with the frontier and without. Reported: the
// features B ran, B's milliseconds with and without the frontier, A's cold build with and without queuing its steps for
// the frontier, the idle work that writes them (`Frontier.settle`), and the binary BRep kept. Medians of `--runs`. docs/research/3d-performance.md § the frontier holds a run.
//
//   npx tsx scripts/frontier-bench.ts [--runs 5] [--out file.json]
import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import { loadavg } from "node:os";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { Frontier } from "@commandagi/app-3d-design/ui/model/frontier";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { loadOcct } from "../src/occ.js";
import { bracket40 } from "./bracket40.js";
import { editAt, repo, seedDocuments, type Kernel } from "./rebuild-fingerprint.js";
import { readThreeD } from "./read-code.js";

const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 5;
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : undefined;
const a = await getKernel();
const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
const b = { occ: new OccApiImpl(occt), gcs } as unknown as Kernel;
const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
const r1 = (x: number) => Math.round(x * 10) / 10;
const load = [loadavg()[0]!];
const ms = (f: () => unknown) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

interface Sample { features: number; steps: number; kept: number; bytes: number; ranB: number; coldA: number; coldAWriting: number; settleA: number; restartB: number; restartBFrontier: number }
function sample(doc: ThreeDDocument, edited: ThreeDDocument): Sample {
  const coldA = ms(() => rebuild(doc, a as never, undefined, { cache: new FeatureCache<StepEntry>() }));
  const frontier = new Frontier();
  const cache = new FeatureCache<StepEntry>();
  const coldAWriting = ms(() => rebuild(doc, a as never, undefined, { cache, frontier }));
  // What the engine does once idle: write the queued steps' shapes.
  const settleA = ms(() => frontier.settle(a.occ as never, (k) => {
    const kept = cache.peek(k);
    return kept?.kind === "delta" ? kept : undefined;
  }));
  const blob = structuredClone(frontier.blob());
  const restartB = ms(() => rebuild(edited, b as never, undefined, { cache: new FeatureCache<StepEntry>() }));
  let ranB = 0;
  const restartBFrontier = ms(() => {
    const r = rebuild(edited, b as never, undefined, { cache: new FeatureCache<StepEntry>(), frontier: new Frontier(frontier.bounds, blob) });
    ranB = Object.keys(r.featureMs ?? {}).length;
  });
  const bytes = blob.entries.reduce((n, [, d]) => n + d.out.reduce((m, t) => m + ("brep" in t ? t.brep.byteLength : 0), 0), 0);
  return { features: Object.keys(edited.features).length, steps: frontier.size + frontier.unsettled, kept: frontier.size, bytes, ranB, coldA, coldAWriting, settleA, restartB, restartBFrontier };
}

interface Row { case: string; features: number; stepsKept: string; kB: number; ranB: number; restartMs: number; restartFrontierMs: number; coldMs: number; coldQueuingMs: number; idleSettleMs: number }
const rows: Row[] = [];
function measure(name: string, doc: () => ThreeDDocument, edited: () => ThreeDDocument): void {
  const s = Array.from({ length: runs }, () => sample(doc(), edited()));
  const m = (k: keyof Sample) => median(s.map((x) => x[k]));
  rows.push({ case: name, features: m("features"), stepsKept: `${m("kept")}/${m("steps")}`, kB: Math.round(m("bytes") / 1024), ranB: m("ranB"), restartMs: r1(m("restartB")), restartFrontierMs: r1(m("restartBFrontier")), coldMs: r1(m("coldA")), coldQueuingMs: r1(m("coldAWriting")), idleSettleMs: r1(m("settleA")) });
  load.push(loadavg()[0]!);
}

const bracket = (radius: number) => documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);
measure("bracket, last fillet", () => bracket(1), () => bracket(2));
const plate = () => {
  const d = bracket(1);
  d.features.plate = { ...d.features.plate!, size: [161, 100, 10] } as never;
  return d;
};
measure("bracket, first feature", () => bracket(1), plate);

// Every seed document, its middle editable feature changed by 5 %: one run each, summed.
const sum: Sample = { features: 0, steps: 0, kept: 0, bytes: 0, ranB: 0, coldA: 0, coldAWriting: 0, settleA: 0, restartB: 0, restartBFrontier: 0 };
const perDoc: (Sample & { doc: string })[] = [];
let docs = 0;
for (const path of seedDocuments()) {
  let doc: ThreeDDocument;
  try {
    doc = await readThreeD(path);
    rebuild(doc, a as never);
  } catch {
    continue;
  }
  const edited = editAt(doc, (ids) => ids[Math.floor(ids.length / 2)]);
  if (!edited) continue;
  const s = sample(doc, edited);
  for (const k of Object.keys(sum) as (keyof Sample)[]) sum[k] += s[k];
  perDoc.push({ doc: relative(repo, path), ...s });
  docs++;
}
rows.push({ case: `${docs} seed documents, middle feature (sums)`, features: sum.features, stepsKept: `${sum.kept}/${sum.steps}`, kB: Math.round(sum.bytes / 1024), ranB: sum.ranB, restartMs: r1(sum.restartB), restartFrontierMs: r1(sum.restartBFrontier), coldMs: r1(sum.coldA), coldQueuingMs: r1(sum.coldAWriting), idleSettleMs: r1(sum.settleA) });
load.push(loadavg()[0]!);

console.table(rows);
console.log(`load ${load.map((l) => l.toFixed(1)).join(" → ")}, runs ${runs}`);
if (outFile) writeFileSync(outFile, JSON.stringify({ rows, perDoc, load, runs }, null, 2));
