// The feature cache's speed: an edit of the last fillet of the 40-feature bracket (`./bracket40.ts`), rebuilt cold (no
// cache) and warm (the cache holds the bracket before the edit). Each run edits the radius to a value not built before,
// so the last step is never found. Prints the median of each, the rebuild alone and with the service's observe (the
// meshes), and the load. docs/research/cad-kernels.md § 2026-11-03 holds the numbers.
//
//   npx tsx scripts/feature-cache-bench.ts [--runs 7]
import { loadavg } from "node:os";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { getKernel } from "../src/kernel.js";
import { observeRebuilt } from "../src/observe-core.js";
import { bracket40 } from "./bracket40.js";

const at = process.argv.indexOf("--runs");
const runs = at > 0 ? Number(process.argv[at + 1]) : 7;
const kernel = await getKernel();
const bracket = (radius: number) => documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const cache = new FeatureCache<StepEntry>();
rebuild(bracket(1), kernel as never, undefined, { cache }); // the bracket before the edits, and a warm kernel
rebuild(bracket(1), kernel as never);
const time = { cold: [] as number[], warm: [] as number[], coldObserve: [] as number[], warmObserve: [] as number[] };
const load = [loadavg()[0]!];
for (let i = 0; i < runs; i++) {
  const radius = 1.1 + i * 0.1;
  for (const warm of [false, true]) {
    const doc = bracket(warm ? radius + 0.05 : radius);
    const t0 = performance.now();
    const result = warm ? rebuild(doc, kernel as never, undefined, { cache }) : rebuild(doc, kernel as never);
    const t1 = performance.now();
    observeRebuilt(doc, result);
    const t2 = performance.now();
    if (Object.keys(result.errors).length) throw new Error(JSON.stringify(result.errors));
    if (warm && result.reused?.length !== 39) throw new Error(`reused ${result.reused?.length}`);
    time[warm ? "warm" : "cold"].push(t1 - t0);
    time[warm ? "warmObserve" : "coldObserve"].push(t2 - t0);
  }
}
load.push(loadavg()[0]!);
const ms = (xs: number[]) => Math.round(median(xs) * 10) / 10;
console.log(JSON.stringify({
  runs,
  rebuildMs: { cold: ms(time.cold), warm: ms(time.warm), speedup: Math.round((median(time.cold) / median(time.warm)) * 10) / 10 },
  observeMs: { cold: ms(time.coldObserve), warm: ms(time.warmObserve), speedup: Math.round((median(time.coldObserve) / median(time.warmObserve)) * 10) / 10 },
  all: Object.fromEntries(Object.entries(time).map(([k, v]) => [k, v.map((x) => Math.round(x))])),
  load: load.map((l) => Math.round(l * 10) / 10),
  cache: { entries: cache.size, bytes: cache.bytes },
}));
