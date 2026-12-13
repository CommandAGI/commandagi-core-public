// Where the time of one delete goes, on the page's own engine (./engine.ts, the code page-kernel.js runs in its
// workers) and the editor's own steps, in Node: the request, the worker's observe (its rebuild from the feature cache),
// the copy of the answer, the page's rebuild over the observation, and the write-back into the `.3d.tsx` with its run
// of the code again. Each run deletes one feature from the document as built, so the cache holds the document before
// the delete. docs/research/3d-performance.md § one delete holds the numbers.
//
//   npx tsx scripts/delete-latency.ts [--runs 5] file.3d.tsx#featureId …
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { serializeDocument } from "@commandagi/3d-core/io";
import { removeFeature } from "@commandagi/3d-core/document";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { writeThreeD } from "@commandagi/app-3d-design/ui/model/data-files";
import { rebuildFromObservation } from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const args = process.argv.slice(2);
const at = args.indexOf("--runs");
const runs = at >= 0 ? Number(args[at + 1]) : 5;
const cases = args.filter((a, i) => a.includes("#") && args[i - 1] !== "--runs");

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const r1 = (x: number) => Math.round(x * 10) / 10;
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
const sha = async (text: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");

const gcs = await createNodePlaneGcs();
const engine = createEngine({ occt: await loadOcct(), gcs, build: "bench" });
const out: Record<string, unknown>[] = [];
const load = [loadavg()[0]!];

for (const c of cases) {
  const [file, featureId] = c.split("#") as [string, string];
  const source = readFileSync(resolve(file), "utf8");
  const run = (text: string) => runCodeSource({ path: file.split("/").pop()!, source: text, inputs: {}, trace: true });
  const graph = run(source).graph;
  const base = documentOfGraph(graph);
  if (!base.features[featureId]) throw new Error(`${c}: no such feature`);
  const observeOf = async (text: string) => engine.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d" } });
  const t: Record<string, number[]> = {};
  const add = (k: string, ms: number) => (t[k] ??= []).push(ms);
  let reused = 0;
  for (let i = 0; i < runs; i++) {
    // The document as built, so the cache holds every step of it.
    const built = await observeOf(serializeDocument(base));
    if (built.status !== 200) throw new Error(`${c}: ${JSON.stringify(built.body).slice(0, 300)}`);
    const edited = removeFeature(base, featureId);
    let s = performance.now();
    const text = serializeDocument(edited);
    await sha(text);
    add("request", performance.now() - s);
    s = performance.now();
    const answer = await observeOf(text);
    add("observe", performance.now() - s);
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body).slice(0, 300));
    const result = (answer.body as { result: { observation: { rebuildMs: number; reused?: string[] } } }).result;
    add("kernelRebuild", result.observation.rebuildMs);
    reused = result.observation.reused?.length ?? reused;
    s = performance.now();
    const copied = structuredClone(answer.body) as { result: { observation: never; meshes: never[] } };
    add("copy", performance.now() - s);
    s = performance.now();
    rebuildFromObservation(edited, copied.result.observation, copied.result.meshes, gcs, new Map());
    add("pageRebuild", performance.now() - s);
    s = performance.now();
    const written = writeThreeD(source, graph, base, edited, "Part");
    add("writeBack", performance.now() - s);
    if (written.kind === "refused") throw new Error(written.reason);
    s = performance.now();
    run((written as { text: string }).text);
    add("codeRun", performance.now() - s);
  }
  const ms = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r1(median(v))]));
  out.push({ case: c, features: Object.keys(base.features).length, runs, reusedSteps: reused, medianMs: ms, deleteTotalMs: r1(["request", "observe", "copy", "pageRebuild", "writeBack", "codeRun"].reduce((a, k) => a + (ms[k] as number), 0)) });
}
load.push(loadavg()[0]!);
console.log(JSON.stringify({ load: load.map(r1), cases: out }, null, 1));
