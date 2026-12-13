// The speed of a sketched plate with an N-hole field (`./many-holes.ts`): for each N and form, the code run, the
// rebuild (each feature's time and the kernel's booleans) and the observe with meshes and the GLB (what the editor
// asks). CPU seconds of this process beside the wall clock, and the load. docs/research/cad-kernels.md § 2026-11-08.
//
//   npx tsx scripts/many-holes-bench.ts [--n 100,1000,5000] [--forms sketch,pattern,hole]
import { loadavg } from "node:os";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { getKernel } from "../src/kernel.js";
import { observeRebuilt } from "../src/observe-core.js";
import { manyHoles, grid, type Form } from "./many-holes.js";

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return (at > 0 ? process.argv[at + 1]! : fallback).split(",");
};
const ns = arg("n", "100,1000,5000").map(Number);
const forms = arg("forms", "sketch,pattern,hole") as Form[];
const kernel = await getKernel();
const slots = kernel.occ as never as Record<string, (...a: unknown[]) => unknown>;
const calls: Record<string, number> = {};
for (const name of ["cut", "cutMultiple", "fuse", "fuseMultiple", "common"]) {
  const f = slots[name]!;
  slots[name] = (...a: unknown[]) => ((calls[name] = (calls[name] ?? 0) + 1), f.apply(kernel.occ, a));
}
const cpu = (since: NodeJS.CpuUsage) => {
  const u = process.cpuUsage(since);
  return Math.round((u.user + u.system) / 1000);
};

for (const n of ns)
  for (const form of forms) {
    const { cols, rows } = grid(n);
    const source = manyHoles(n, form);
    const c0 = process.cpuUsage();
    const t0 = performance.now();
    const doc = documentOfGraph(runCodeSource({ path: "Panel.3d.tsx", source, inputs: {} }).graph);
    const t1 = performance.now();
    for (const k of Object.keys(calls)) delete calls[k];
    const c1 = process.cpuUsage();
    const result = rebuild(doc, kernel as never);
    const t2 = performance.now();
    const rebuildCpu = cpu(c1);
    if (Object.keys(result.errors).length) throw new Error(`${form} ${n}: ${JSON.stringify(result.errors).slice(0, 400)}`);
    const booleans = { ...calls };
    const c2 = process.cpuUsage();
    const seen = observeRebuilt(doc, result);
    const t3 = performance.now();
    const observeCpu = cpu(c2);
    const volume = kernel.occ.getVolume(result.bodies[0]!.shape as never);
    const faces = seen.observation.bodies[0]?.faces?.length;
    console.log(
      JSON.stringify({
        n: cols * rows,
        form,
        codeMs: Math.round(t1 - t0),
        rebuildMs: Math.round(t2 - t1),
        rebuildCpuMs: rebuildCpu,
        featureMs: result.featureMs,
        booleans,
        observeMs: Math.round(t3 - t2),
        observeCpuMs: observeCpu,
        totalCpuMs: cpu(c0),
        volume: Math.round(volume * 1000) / 1000,
        faces,
        triangles: result.meshes.reduce((s, m) => s + m.mesh.indices.length / 3, 0),
        load: Math.round(loadavg()[0]! * 10) / 10,
      }),
    );
  }
