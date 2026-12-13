// THE PAGE'S WORKERS SPLIT ONE DOCUMENT, MEASURED (docs/research/3d-performance.md § the page's workers split one
// document): the first observe of a document on a page of one worker against a page of N (page-kernel.js
// `splitObserve`), each worker a Node worker thread with the real kernel (./page-workers.ts). Two cases: a cold page
// (the workers start with the build, as a page's first open) and warm workers (started, their kernels loaded, nothing
// built). Wall clock to the whole answer, p50 of the runs, the two in turn.
//
//   npx tsx scripts/page-split-measure.ts [--runs 3] [--workers 4] [--out file.json] [PATH.3d.tsx …]
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { serializeDocument } from "@commandagi/3d-core/io";
import { readyGroups } from "@commandagi/app-3d-design/ui/model/ready-groups";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { percentiles } from "@commandagi/world/spans.js";
import { createPageKernel } from "../../../../appkit/workbench/page-kernel.js";
import { branches } from "./bench-docs.js";
import { threadScope } from "./page-workers.js";
import { readThreeD } from "./read-code.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 3);
const n = Number(arg("--workers") ?? 4);
const paths = args.filter((a, i) => a.endsWith(".3d.tsx") && !args[i - 1]?.startsWith("--"));
const repo = resolve(import.meta.dirname, "../../../../..");
const r1 = (x: number) => Math.round(x * 10) / 10;
const load = [loadavg()[0]!];

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

async function once(size: number, text: string, mode: "cold" | "warm" | "warmed", split: boolean | "always"): Promise<number> {
  const t = threadScope();
  try {
    const kernel = createPageKernel({ workerUrl: () => "worker.js", scope: t.scope as never, size, idleMs: 60000, split: split as never });
    if (mode !== "cold") await Promise.all(Array.from({ length: size }, () => kernel("/v1/health", null as never)));
    // Warmed: each worker built a small document of its own first, through the page's kernel (it knows them warm).
    if (mode === "warmed") await Promise.all(Array.from({ length: size }, (_, i) => kernel("/v1/observe", { inputs: { doc: docFile(serializeDocument(branches(1, { join: false, width0: 30 + i }))) }, params: {} })));
    const t0 = performance.now();
    const out = await kernel("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d", open: true } });
    if (out.status !== 200) throw new Error(JSON.stringify(out.body).slice(0, 300));
    return performance.now() - t0;
  } finally {
    await t.stop();
  }
}

const docs: { name: string; doc: ThreeDDocument }[] = [
  { name: "8 branches, not joined", doc: branches(8, { join: false }) },
  { name: "8 branches, joined", doc: branches(8, { join: true }) },
];
for (const p of paths.length ? paths : [resolve(repo, "working/home+user-commandagi+examples/pip-robot-dog/cad/pip.3d.tsx"), resolve(repo, "working/home+user-commandagi+global/devices/aerosonde-uav/Aerosonde.3d.tsx")])
  docs.push({ name: p.split("/").slice(-1)[0]!, doc: await readThreeD(p) });

const rows = [];
for (const { name, doc } of docs) {
  const text = serializeDocument(doc);
  const groups = readyGroups(doc);
  const row: Record<string, unknown> = { doc: name, features: Object.keys(doc.features).length, groups: groups.length, independent: groups.filter((g) => !g.reads.length).length };
  // Kernels: cold (start with the build), warm (loaded), warmed (each built a small document first). Pages: one worker;
  // N workers always split; N workers splitting where the estimate says (the default).
  for (const mode of ["cold", "warm", "warmed"] as const) {
    const one: number[] = [], many: number[] = [], chosen: number[] = [];
    for (let r = 0; r < runs; r++)
      for (const k of r % 2 ? [2, 1, 0] : [0, 1, 2]) [one, many, chosen][k]!.push(await once(k ? n : 1, text, mode, k === 1 ? "always" : true));
    const p = (xs: number[]) => r1(percentiles(xs).p50!);
    row[mode] = { one: p(one), [`w${n}`]: p(many), estimated: p(chosen), speedup: r1(p(one) / p(many)) };
  }
  rows.push(row);
  console.error(JSON.stringify(row));
}
load.push(loadavg()[0]!);
const result = { measured: new Date().toISOString(), node: process.version, load: load.map(r1), runs, workers: n, rows };
const file = arg("--out");
if (file) writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
