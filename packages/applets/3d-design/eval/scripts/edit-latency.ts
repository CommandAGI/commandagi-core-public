// Where the time of one extrude edit goes, on the page's own engine (./engine.ts, the code page-kernel.js runs in its
// workers) and the editor's own steps, in Node: the request the page makes, the worker's rebuild (from the feature cache)
// and observe, the copy of the answer to the page, the page's rebuild over the observation, the design checks the
// document declares, and the write-back into the `.3d.tsx` with its run of the code again. Then the live preview
// (`/v1/preview`): the edited feature built from the cached state before it, and only its changed bodies meshed.
// docs/research/3d-performance.md § one extrude edit holds the numbers.
//
//   npx tsx scripts/edit-latency.ts [--runs 9] [file.3d.tsx#extrudeId …]
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { writeThreeD } from "@commandagi/app-3d-design/ui/model/data-files";
import { rebuildFromObservation } from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const repo = resolve(import.meta.dirname, "../../../../..");
const args = process.argv.slice(2);
const at = args.indexOf("--runs");
const runs = at >= 0 ? Number(args[at + 1]) : 9;
const named = args.filter((a, i) => a.includes("#") && args[i - 1] !== "--runs");
const cases = named.length ? named : ["working/home+user-commandagi+examples/change-control/cad/Plate.3d.tsx#extrude1", "working/home+user-commandagi+examples/arm-design/devices/so101-reach/Gripper.3d.tsx#housing"];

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
  const source = readFileSync(resolve(repo, file), "utf8");
  const run = (text: string) => runCodeSource({ path: file.split("/").pop()!, source: text, inputs: {}, trace: true });
  const graph = run(source).graph;
  const base = documentOfGraph(graph);
  const feature = base.features[featureId] as { distance?: number } | undefined;
  if (typeof feature?.distance !== "number") throw new Error(`${c}: no extrude with a distance`);
  // A distance bound to a parameter is edited where the editor writes it: the parameter's value.
  const bound = Object.entries(base.parameters ?? {}).find(([, p]) => p.bindings?.some((b) => b.target === featureId && b.field === "distance"))?.[0];
  const withDistance = (d: number): ThreeDDocument =>
    bound
      ? { ...base, parameters: { ...base.parameters, [bound]: { ...base.parameters[bound]!, value: d } } }
      : { ...base, features: { ...base.features, [featureId]: { ...base.features[featureId]!, distance: d } as never } };
  const volume = (body: unknown) => (body as { result: { observation: { bodies: { mass: { volume: number } }[] } } }).result.observation.bodies.reduce((s, b) => s + b.mass.volume, 0);
  const observeOf = async (doc: ThreeDDocument) => engine.handle("/v1/observe", { inputs: { doc: docFile(serializeDocument(doc)) }, params: { digest: "d" } });
  const first = await observeOf(base);
  if (first.status !== 200) throw new Error(`${c}: ${JSON.stringify(first.body).slice(0, 300)}`);
  const t: Record<string, number[]> = {};
  const add = (k: string, ms: number) => (t[k] ??= []).push(ms);
  for (let i = 0; i < runs; i++) {
    // A value never built before, so no cache answers the edited step.
    const edited = withDistance(feature.distance + 0.5 + i * 0.37);
    // THE EDIT AS THE EDITOR MAKES IT NOW (store/document.ts rebuildNow → host.observe → the page's kernel).
    let s = performance.now();
    const text = serializeDocument(edited);
    await sha(text);
    const request = { inputs: { doc: docFile(text) }, params: { digest: "d" } };
    add("request", performance.now() - s);
    s = performance.now();
    const answer = await engine.handle("/v1/observe", request);
    add("observe", performance.now() - s);
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body).slice(0, 300));
    if (Math.abs(volume(answer.body) - volume(first.body)) < 1e-6) throw new Error(`${c}: the edit did not change the volume`);
    s = performance.now();
    const copied = structuredClone(answer.body) as { result: { observation: never; meshes: never[] } };
    add("copy", performance.now() - s);
    s = performance.now();
    rebuildFromObservation(edited, copied.result.observation, copied.result.meshes, gcs, new Map());
    add("pageRebuild", performance.now() - s);
    s = performance.now();
    if (edited.checks?.length) await engine.handle("/v1/check", request);
    add("check", performance.now() - s);
    // The write-back: the edit written into the code, and the file run again (ThreeDEditor's `evaluate`).
    s = performance.now();
    const written = writeThreeD(source, graph, base, edited, "Part");
    add("writeBack", performance.now() - s);
    if (written.kind === "refused") throw new Error(written.reason);
    s = performance.now();
    run((written as { text: string }).text);
    add("codeRun", performance.now() - s);
    // THE LIVE PREVIEW (`/v1/preview`), from the committed document's cached state; the document stays `base`.
    await observeOf(base);
    s = performance.now();
    const previewText = serializeDocument(withDistance(feature.distance + 0.25 + i * 0.37));
    const preview = await engine.handle("/v1/preview", { inputs: { doc: docFile(previewText) }, params: {} });
    if (preview.status === 200) structuredClone(preview.body);
    add("preview", performance.now() - s);
  }
  const ms = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r1(median(v))]));
  out.push({ case: c, features: Object.keys(base.features).length, runs, medianMs: ms, editTotalMs: r1(["request", "observe", "copy", "pageRebuild", "check", "writeBack", "codeRun"].reduce((a, k) => a + (ms[k] as number), 0)) });
}
load.push(loadavg()[0]!);
console.log(JSON.stringify({ load: load.map(r1), cases: out }, null, 1));
