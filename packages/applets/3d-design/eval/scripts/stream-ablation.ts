// THE STREAMING ABLATION (docs/research/3d-performance.md § the whole edit path measured): one executor (the 3D service,
// src/main.ts, started here on 127.0.0.1 with its real kernel), one graph and its products, delivered four ways:
//
//   whole / full       one JSON answer, every body observed and meshed (what the editor asks today)
//   whole / focused    one JSON answer, only the focused bodies observed and meshed, the others their box and mass
//   chunks / full      lines of JSON (`delivery: "chunks"`): each body as the rebuild makes it final, then the end
//   chunks / focused   one body a line, the focused bodies first, then the end (from the whole answer)
//
// The focused bodies are the ones the edited feature made (`featureIds`). For each document (./bench-docs.ts) two
// cases: an OPEN (a fresh service, nothing cached: the first observe of the document) and an EDIT (the service warm, an
// edit never built before). Each is measured on the client (this process): first visible (the first body's triangles
// decoded), complete (every body read and decoded), the bytes on the wire, the client's heap high-water (sampled after
// each read, parse and decode; with --expose-gc, from a collected heap) and the triangle bytes it keeps; and on the
// service: its span (rebuild, observe and answer, ms) and its process tree's peak RSS (VmHWM, reset before each request).
//
//   npx tsx --expose-gc scripts/stream-ablation.ts [--runs 3] [--opens 1] [--office path] [--only name] [--out file.json]
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { getHeapStatistics } from "node:v8";
import { percentiles, type SpanRecord } from "@commandagi/world/spans.js";
import { serializeDocument } from "@commandagi/3d-core/io";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { processTreePeakRss, resetPeakRss } from "../src/process-memory.js";
import { benchDocuments, type BenchDoc } from "./bench-docs.js";
import { startService as startServiceAs } from "./service-child.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 3);
const opens = Number(arg("--opens") ?? 1);
const only = arg("--only");
const r1 = (x: number) => Math.round(x * 10) / 10;
const mb = (b: number | null) => (b == null ? null : Math.round((b / 1048576) * 10) / 10);
const gc = (globalThis as { gc?: () => void }).gc;
const load = [loadavg()[0]!];
const TOKEN = randomBytes(16).toString("hex");

const MODES = [
  { name: "whole/full", chunks: false, focused: false },
  { name: "whole/focused", chunks: false, focused: true },
  { name: "chunks/full", chunks: true, focused: false },
  { name: "chunks/focused", chunks: true, focused: true },
] as const;
type Mode = (typeof MODES)[number];

const startService = () => startServiceAs(TOKEN);

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
const heap = () => getHeapStatistics().used_heap_size;
const meshBytes = (m: ReturnType<typeof decodeMesh>) => m.positions.byteLength + m.normals.byteLength + m.indices.byteLength + (m.uv?.byteLength ?? 0);

interface Sample {
  firstVisible: number;
  complete: number;
  bytes: number;
  clientPeakMB: number | null;
  keptKB: number;
  serviceMs: number;
  servicePeakMB: number | null;
  meshed: number;
  bodies: number;
}

/** One observe of `text`, delivered as `mode`, read as the editor would read it. */
async function observeOnce(service: { child: ChildProcess; url: string }, text: string, mode: Mode, focus: string[]): Promise<Sample> {
  gc?.();
  const base = heap();
  let peak = base;
  const sample = () => void (peak = Math.max(peak, heap()));
  resetPeakRss(service.child.pid!);
  const params = { digest: "d", ...(mode.focused ? { focus } : {}), ...(mode.chunks ? { delivery: "chunks" } : {}) };
  const kept: ReturnType<typeof decodeMesh>[] = [];
  let firstVisible = 0, bytes = 0, bodies = 0;
  const t0 = performance.now();
  const res = await fetch(`${service.url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ inputs: { doc: docFile(text) }, params }) });
  if (res.status !== 200) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  const take = (m: BodyMeshTransfer) => {
    kept.push(decodeMesh(m));
    if (!firstVisible) firstVisible = performance.now() - t0;
    sample();
  };
  if (!mode.chunks) {
    const body = await res.text();
    bytes = Buffer.byteLength(body);
    sample();
    const answer = JSON.parse(body) as { result: { observation: { bodies: unknown[] }; meshes: BodyMeshTransfer[] } };
    sample();
    bodies = answer.result.observation.bodies.length;
    for (const m of answer.result.meshes) take(m);
  } else {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    const line = (l: string) => {
      if (!l) return;
      const chunk = JSON.parse(l) as { kind: string; mesh?: BodyMeshTransfer };
      sample();
      if (chunk.kind === "body") bodies++;
      if (chunk.mesh) take(chunk.mesh);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      rest += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = rest.indexOf("\n")) >= 0) {
        line(rest.slice(0, at));
        rest = rest.slice(at + 1);
      }
    }
    line(rest);
  }
  const complete = performance.now() - t0;
  sample();
  const servicePeak = processTreePeakRss(service.child.pid!);
  const spans = (await (await fetch(`${service.url}/v1/spans`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { records: SpanRecord[] };
  const span = spans.records.filter((r) => r.span === "service:observe").at(-1);
  return { firstVisible: r1(firstVisible || complete), complete: r1(complete), bytes, clientPeakMB: mb(peak - base), keptKB: r1(kept.reduce((s, m) => s + meshBytes(m), 0) / 1024), serviceMs: span?.ms ?? 0, servicePeakMB: mb(servicePeak), meshed: kept.length, bodies };
}

const summary = (xs: Sample[]) => {
  const p = (k: keyof Sample) => percentiles(xs.map((x) => x[k] as number)).p50;
  return { n: xs.length, firstVisible: p("firstVisible"), firstVisibleP95: percentiles(xs.map((x) => x.firstVisible)).p95, complete: p("complete"), completeP95: percentiles(xs.map((x) => x.complete)).p95, kB: r1(p("bytes")! / 1024), clientPeakMB: p("clientPeakMB"), keptKB: p("keptKB"), serviceMs: p("serviceMs"), servicePeakMB: p("servicePeakMB"), meshed: p("meshed"), bodies: p("bodies") };
};

async function ablate(b: BenchDoc) {
  const text = (doc: ThreeDDocument) => serializeDocument(doc);
  const edited = (i: number) => text({ ...b.doc, features: { ...b.doc.features, [b.feature]: { ...b.doc.features[b.feature]!, ...b.patch(i) } as never } });
  // The bodies the edited feature made: the focus.
  const probe = await startService();
  let focus: string[];
  try {
    const res = await fetch(`${probe.url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ inputs: { doc: docFile(text(b.doc)) }, params: { digest: "d", meshes: false } }) });
    const bodies = ((await res.json()) as { result: { observation: { bodies: { id: string; featureIds: string[] }[] } } }).result.observation.bodies;
    focus = bodies.filter((x) => x.featureIds.includes(b.feature)).map((x) => x.id);
    if (!focus.length) focus = bodies.slice(0, 1).map((x) => x.id);
  } finally {
    await probe.stop();
  }
  const open: Record<string, Sample[]> = {}, edit: Record<string, Sample[]> = {};
  // OPEN: a fresh service for each, nothing cached.
  for (let r = 0; r < opens; r++)
    for (const [k, mode] of MODES.entries()) {
      const m = MODES[(k + r) % MODES.length]!;
      void mode;
      const service = await startService();
      try {
        (open[m.name] ??= []).push(await observeOnce(service, text(b.doc), m, focus));
      } finally {
        await service.stop();
      }
    }
  // EDIT: one warm service; each request an edit never built, the modes in turn.
  const service = await startService();
  try {
    await observeOnce(service, text(b.doc), MODES[0], focus);
    let i = 0;
    for (let r = 0; r < runs; r++)
      for (let k = 0; k < MODES.length; k++) {
        const m = MODES[(k + r) % MODES.length]!;
        (edit[m.name] ??= []).push(await observeOnce(service, edited(i++), m, focus));
      }
  } finally {
    await service.stop();
  }
  return {
    doc: b.name,
    size: b.size,
    features: Object.keys(b.doc.features).length,
    edit: b.edit,
    focus: focus.length,
    open: Object.fromEntries(MODES.map((m) => [m.name, summary(open[m.name] ?? [])])),
    edits: Object.fromEntries(MODES.map((m) => [m.name, summary(edit[m.name] ?? [])])),
  };
}

const docs = (await benchDocuments({ office: arg("--office"), router: arg("--router") })).filter((d) => !only || d.name.includes(only));
const rows = [];
for (const b of docs) {
  const row = await ablate(b);
  rows.push(row);
  console.error(`${row.doc}: ${JSON.stringify(row.edits)}`);
}
load.push(loadavg()[0]!);
const out = { measured: new Date().toISOString(), node: process.version, gc: !!gc, load: load.map(r1), runs, opens, rows };
const outFile = arg("--out");
if (outFile) writeFileSync(outFile, `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
