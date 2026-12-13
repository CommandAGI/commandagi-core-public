// What an edit runs again from the feature cache, and how long the rebuild takes: on a part of K independent branches
// joined at the end (an edit of branch 0's first feature), on the 40-feature bracket (its last and its first feature),
// and on every seed document (its middle feature). Run on two builds to compare them: the numbers are features run,
// kernel milliseconds of the cached rebuild, and the full rebuild's for scale. docs/research/3d-performance.md
// § the cache keyed by what a step reads holds a run.
//
//   npx tsx scripts/branch-edit-bench.ts [--runs 5] [--out file.json]
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadavg } from "node:os";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";
import { bracket40 } from "./bracket40.js";
import { branches } from "./bench-docs.js";

const repo = resolve(import.meta.dirname, "../../../../..");
const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 5;
const outFile = args.includes("--out") ? args[args.indexOf("--out") + 1] : undefined;
const kernel = await getKernel();
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const r1 = (x: number) => Math.round(x * 10) / 10;
const load = [loadavg()[0]!];

const bracket = (radius: number, plateX = 160) => {
  const doc = documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);
  if (plateX !== 160) doc.features.plate = { ...doc.features.plate!, size: [plateX, 100, 10] } as never;
  return doc;
};

interface Row { case: string; features: number; ran: number; cachedMs: number; fullMs: number; errors: number }
const rows: Row[] = [];
/** The edit `after` once `before` is in the cache, `runs` times on a fresh cache each: median ms. */
function measure(name: string, before: () => ThreeDDocument, after: () => ThreeDDocument): void {
  const cachedMs: number[] = [];
  const fullMs: number[] = [];
  let ran = 0, errors = 0, features = 0;
  for (let i = 0; i < runs; i++) {
    const cache = new FeatureCache<StepEntry>();
    rebuild(before(), kernel as never, undefined, { cache });
    const doc = after();
    features = Object.keys(doc.features).length;
    let t = performance.now();
    const r = rebuild(doc, kernel as never, undefined, { cache });
    cachedMs.push(performance.now() - t);
    ran = Object.keys(r.featureMs ?? {}).length;
    errors = Object.keys(r.errors).length;
    t = performance.now();
    rebuild(doc, kernel as never);
    fullMs.push(performance.now() - t);
  }
  rows.push({ case: name, features, ran, cachedMs: r1(median(cachedMs)), fullMs: r1(median(fullMs)), errors });
  load.push(loadavg()[0]!);
}

for (const k of [2, 4, 8]) measure(`${k} branches, branch 0's first box`, () => branches(k), () => branches(k, { width0: 44 }));
measure("bracket, last fillet", () => bracket(1), () => bracket(2));
measure("bracket, first feature", () => bracket(1), () => bracket(1, 161));

// Every seed document, its middle editable feature changed by 5 %: features run again, summed.
const EDITABLE = ["radius", "distance", "depth", "thickness", "height", "angle", "diameter", "offset", "size"] as const;
function middleEdit(doc: ThreeDDocument): ThreeDDocument | null {
  const ids = Object.keys(doc.features).filter((fid) => {
    const f = doc.features[fid] as unknown as Record<string, unknown>;
    return !f.suppressed && EDITABLE.some((k) => typeof f[k] === "number" && f[k] !== 0);
  });
  const id = ids[Math.floor(ids.length / 2)];
  if (!id) return null;
  const f = { ...doc.features[id] } as unknown as Record<string, number>;
  const field = EDITABLE.find((k) => typeof f[k] === "number" && f[k] !== 0)!;
  f[field] = f[field]! * 1.05;
  return { ...doc, features: { ...doc.features, [id]: f as never } };
}
const seeds: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "assets" && !name.endsWith(".assets") && name !== "node_modules") walk(path);
    } else if (name.endsWith(".3d.tsx")) seeds.push(path);
  }
};
for (const top of ["working/home+user-commandagi+global", "working/home+user-commandagi+examples", "working/home+org-commandagi+hardware", "working/home+user-commandagi+templates", "working/home+org-commandagi+Demos"]) walk(join(repo, top));
let docs = 0, features = 0, ranTotal = 0, cachedTotal = 0, fullTotal = 0;
const perDoc: { doc: string; features: number; ran: number }[] = [];
for (const path of seeds.sort()) {
  let doc: ThreeDDocument;
  try {
    doc = await readThreeD(path);
  } catch {
    continue;
  }
  const edited = middleEdit(doc);
  if (!edited) continue;
  const cache = new FeatureCache<StepEntry>();
  try {
    rebuild(doc, kernel as never, undefined, { cache });
    let t = performance.now();
    const r = rebuild(edited, kernel as never, undefined, { cache });
    cachedTotal += performance.now() - t;
    t = performance.now();
    rebuild(edited, kernel as never);
    fullTotal += performance.now() - t;
    const ran = Object.keys(r.featureMs ?? {}).length;
    docs++;
    features += Object.keys(edited.features).length;
    ranTotal += ran;
    perDoc.push({ doc: relative(repo, path), features: Object.keys(edited.features).length, ran });
  } catch {
    continue;
  }
}
rows.push({ case: `${docs} seed documents, middle feature (sums)`, features, ran: ranTotal, cachedMs: r1(cachedTotal), fullMs: r1(fullTotal), errors: 0 });
load.push(loadavg()[0]!);

console.table(rows);
console.log(`load ${load.map((l) => l.toFixed(1)).join(" → ")}, runs ${runs}`);
if (outFile) writeFileSync(outFile, JSON.stringify({ rows, perDoc, load, runs }, null, 1));
