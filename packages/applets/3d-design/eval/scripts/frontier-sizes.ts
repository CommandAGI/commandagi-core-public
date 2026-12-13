// How large every document's frontier is, against the bounds that keep it (docs/research/3d-performance.md § the
// frontier over every document), and what it is worth to a kernel started again (the 3D service after a restart, a page
// worker after its idle stop). Each 3D document of the shipped trees, the examples, the hardware products and the demos
// (`seedDocuments`) is built once in kernel A with a frontier, which writes its steps (`Frontier.settle`); its bytes are
// counted as the browser's store counts them (`frontierBlobBytes`). Kernel B, a second OCCT instance, builds the same
// document as a kernel started again would: without the frontier, and with it after a write to disk and a read back
// (`v8.serialize`, what the service's disk store writes). Real kernels; nothing mocked.
//
// `--dir <folder>`: every 3D document under that folder instead (a copy of documents read elsewhere: production's).
//
//   npx tsx scripts/frontier-sizes.ts [--dir <folder>] [--seconds 700] [--out file.json]
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadavg } from "node:os";
import { deserialize, serialize } from "node:v8";
import { rebuild, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { Frontier } from "@commandagi/app-3d-design/ui/model/frontier";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { loadOcct } from "../src/occ.js";
import { frontierBlobBytes, FRONTIER_DOCUMENT_MAX } from "../src/frontier-store.js";
import { repo, seedDocuments, type Kernel } from "./rebuild-fingerprint.js";
import { readThreeD } from "./read-code.js";

const args = process.argv.slice(2);
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : undefined;
// `--seconds`: stop reading documents after this long (the documents read until then are counted, the rest named).
const seconds = args.includes("--seconds") ? Number(args[args.indexOf("--seconds") + 1]) : Infinity;
const dir = args.includes("--dir") ? resolve(args[args.indexOf("--dir") + 1]!) : undefined;
/** Every 3D document under `root`, sorted. */
const documentsUnder = (root: string): string[] =>
  readdirSync(root)
    .flatMap((name) => {
      const path = join(root, name);
      return statSync(path).isDirectory() ? documentsUnder(path) : /\.3d\.(tsx|py)$/.test(name) ? [path] : [];
    })
    .sort();
const began = performance.now();
const a = await getKernel();
const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
const b = { occ: new OccApiImpl(occt), gcs } as unknown as Kernel;
const ms = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
};
const BOUNDS = { maxEntries: 4096, maxBytes: 1024 * 1024 * 1024 };

interface Row { doc: string; features: number; steps: number; kept: number; bytes: number; diskBytes: number; coldMs: number; restartMs: number; restartFrontierMs: number; ranFrontier: number; diskMs: number }
const rows: Row[] = [];
const skipped: { doc: string; why: string }[] = [];
const load = [loadavg()[0]!];
for (const path of dir ? documentsUnder(dir) : seedDocuments()) {
  const doc = relative(dir ?? repo, path);
  if ((performance.now() - began) / 1000 > seconds) {
    skipped.push({ doc, why: "not reached in the time given" });
    continue;
  }
  let d: ThreeDDocument;
  try {
    d = await readThreeD(path);
  } catch (e) {
    skipped.push({ doc, why: `read: ${(e as Error).message.split("\n")[0]}` });
    continue;
  }
  if (!Object.keys(d.features ?? {}).length) {
    skipped.push({ doc, why: "no features" });
    continue;
  }
  const [ma, mb] = [a.occ.checkpoint(), b.occ.checkpoint()];
  try {
    const frontier = new Frontier(BOUNDS);
    const cache = new FeatureCache<StepEntry>({ maxEntries: 8192, maxBytes: 2 * 1024 * 1024 * 1024 });
    const [, coldMs] = ms(() => rebuild(d, a as never, undefined, { cache, frontier }));
    frontier.settle(a.occ as never, (k) => {
      const kept = cache.peek(k);
      return kept?.kind === "delta" ? kept : undefined;
    });
    const blob = frontier.blob();
    const [read, diskMs] = ms(() => {
      const bytes = serialize(blob);
      return [deserialize(bytes) as typeof blob, bytes.byteLength] as const;
    });
    const [, restartMs] = ms(() => rebuild(d, b as never, undefined, { cache: new FeatureCache<StepEntry>() }));
    const [r, restartFrontierMs] = ms(() => rebuild(d, b as never, undefined, { cache: new FeatureCache<StepEntry>(), frontier: new Frontier(BOUNDS, read[0]) }));
    rows.push({ doc, features: Object.keys(d.features).length, steps: frontier.size + frontier.unsettled, kept: frontier.size, bytes: frontierBlobBytes(blob), diskBytes: read[1], coldMs, restartMs, restartFrontierMs, ranFrontier: Object.keys(r.featureMs ?? {}).length, diskMs });
  } catch (e) {
    skipped.push({ doc, why: `build: ${(e as Error).message.split("\n")[0]}` });
  } finally {
    a.occ.releaseRange(ma, a.occ.checkpoint());
    b.occ.releaseRange(mb, b.occ.checkpoint());
  }
}
load.push(loadavg()[0]!);

const sorted = rows.map((r) => r.bytes).sort((x, y) => x - y);
const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
const MiB = 1024 * 1024;
const over = (n: number) => rows.filter((r) => r.bytes > n).length;
const sum = (k: keyof Row) => rows.reduce((n, r) => n + (r[k] as number), 0);
const summary = {
  documents: rows.length,
  skipped: skipped.length,
  bytes: { p50: at(0.5), p90: at(0.9), p99: at(0.99), max: sorted.at(-1) ?? 0, total: sum("bytes") },
  // One document's share: 16 MiB on a computer or a phone whose quota passes 1.28 GB; a quarter of 5 % of a smaller quota.
  overPerDocument: { "16 MiB": over(FRONTIER_DOCUMENT_MAX), "4 MiB": over(4 * MiB), "1 MiB": over(MiB), "256 KiB": over(256 * 1024) },
  restartMs: sum("restartMs"),
  restartFrontierMs: sum("restartFrontierMs"),
  coldMs: sum("coldMs"),
  diskMs: sum("diskMs"),
  largest: [...rows].sort((x, y) => y.bytes - x.bytes).slice(0, 8).map((r) => ({ doc: r.doc, kB: Math.round(r.bytes / 1024), features: r.features, restartMs: Math.round(r.restartMs), restartFrontierMs: Math.round(r.restartFrontierMs) })),
  load,
};
console.log(JSON.stringify(summary, null, 2));
if (outFile) writeFileSync(outFile, JSON.stringify({ summary, rows, skipped }, null, 2));
