// The planar mesher against OpenCascade's mesher on one plate of many holes: the 1200 x 600 breadboard of
// `hole-field-mesh.test.ts` (1152 M6 tapped holes, chamfered edge), meshed at the editor's deflection (0.1 mm, 0.2 rad).
// "ours" is `OccApiImpl.mesh` (OpenCascade's mesher on every face but the planar faces of more than 32 edges, which
// `planar-mesh.ts` triangulates); "occt" is OpenCascade's mesher on the whole body, as `mesh` called it before. Each
// run meshes a fresh copy, so no triangulation is kept between runs. Prints one JSON line per run and a summary:
// wall ms, this process's CPU ms, vertices, triangles, the load. docs/research/cad-kernels.md § the triangles of a
// planar face with many holes.
//
//   npx tsx scripts/plate-mesh-bench.ts [--runs 10] [--which ours,occt]
import { loadavg } from "node:os";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuildDocument } from "../src/rebuilds.js";

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1]! : fallback;
};
const runs = Number(arg("runs", "10"));
const which = arg("which", "ours,occt").split(",");

const positions: number[][] = [];
for (let x = -587.5; x <= 587.5; x += 25) for (let y = -287.5; y <= 287.5; y += 25) positions.push([x, y, 6]);
const SOURCE = `export default () => (
  <part name="breadboard">
    <box id="plate" center={[0, 0, 3]} size={[1200, 600, 6]} operation="new" />
    <chamfer id="edgebreak" edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1], farthest: [0, 0, 1] } } }]} distance={0.5} />
    <hole id="grid" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={${JSON.stringify(positions)}} size="M6 tap" through={true} />
  </part>
);
`;

const graph = JSON.stringify(runCodeSource({ path: "breadboard.3d.tsx", source: SOURCE, inputs: {} }).graph);
const { result } = await rebuildDocument(graph);
if (Object.keys(result.errors).length) throw Error(`the plate did not build: ${JSON.stringify(result.errors)}`);
const occ = result.occ as never as {
  mesh(shape: unknown, d: number, a: number): { positions: Float32Array; indices: Uint32Array };
  k: { copy(h: unknown): unknown };
  h(s: unknown): unknown;
  tessellated(h: unknown, d: number, a: number): { mesh: { positions: Float32Array; indices: Uint32Array } };
  scratch<T>(f: () => T): T;
};
const shape = result.bodies[0]!.shape;

const meshers: Record<string, () => { positions: Float32Array; indices: Uint32Array }> = {
  ours: () => occ.mesh(shape, 0.1, 0.2),
  occt: () => occ.scratch(() => occ.tessellated(occ.k.copy(occ.h(shape)), 0.1, 0.2).mesh),
};

const times: Record<string, number[]> = {};
for (let run = 0; run < runs; run++)
  for (const name of which) {
    const load = loadavg()[0]!;
    const c0 = process.cpuUsage();
    const t0 = performance.now();
    const m = meshers[name]!();
    const wall = performance.now() - t0;
    const c = process.cpuUsage(c0);
    (times[name] ??= []).push(wall);
    console.log(JSON.stringify({ run, mesher: name, wallMs: Math.round(wall), cpuMs: Math.round((c.user + c.system) / 1000), vertices: m.positions.length / 3, triangles: m.indices.length / 3, load: Number(load.toFixed(1)) }));
  }

for (const [name, t] of Object.entries(times)) {
  const s = [...t].sort((a, b) => a - b);
  const median = s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  console.log(JSON.stringify({ summary: name, runs: s.length, medianMs: Math.round(median), minMs: Math.round(s[0]!), maxMs: Math.round(s.at(-1)!) }));
}
