// The kernel over the corpus: every `.3d.tsx` in working/ (outside asset folders), or the files named, rebuilt in this
// process one after another (as a warm host sees them). One JSON line per document: the rebuild's and the STEP
// export's CPU time, the bodies with their volume, faces, edges and vertices, the failures (and why), and the
// engine's WebAssembly memory after it. The numbers a kernel change is compared by (docs/research/cad-kernels.md).
//
//   npx tsx scripts/corpus.ts [--engine occt|smlib|smlib-fork|smlib-upstream] [--out FILE.jsonl] [--fresh] [PATH.3d.tsx …]
//
// --engine builds through that engine behind the Geometry boundary (default occt, the service's OCCT 8); the SMLib
// engines are the conformance suite's (`../conformance`, its own `npm ci`; the fork's builds from
// packages/kernels/smlib-fork/build.mjs). The first line is the engine: its name, build and cold start.
// --fresh rebuilds each document in a process of its own, so its memory is that document's peak alone.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { serializeDocument } from "@commandagi/3d-core/io";
import { deserializeDocument } from "@commandagi/3d-core/io";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { renderMeshes } from "@commandagi/app-3d-design/ui/model/render-meshes";
import { isRefusal, occFromRead, type Geometry } from "@commandagi/app-3d-design/ui/model/geometry";
import { OccGeometry } from "@commandagi/app-3d-design/ui/model/geometry-occ";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

function corpus(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "assets" && !name.endsWith(".assets") && name !== "node_modules") walk(path);
      } else if (name.endsWith(".3d.tsx")) out.push(path);
    }
  };
  // The shipped trees and the folders of CommandAGI's Drives this repository tracks (.gitignore).
  for (const top of ["working/home+user-commandagi+global", "working/home+user-commandagi+examples", "working/home+org-commandagi+hardware", "working/home+user-commandagi+templates", "working/home+org-commandagi+Demos"]) walk(join(repo, top));
  return out.sort();
}

interface Engine {
  geometry: Geometry;
  kernel: object;
  memoryBytes(): number;
  startMs: number;
}

let enginePromise: Promise<Engine> | null = null;

/** The engine named by --engine, loaded once; `startMs` is its cold start (wall time to a usable kernel). */
function engine(name: string): Promise<Engine> {
  return (enginePromise ??= (async () => {
    const t0 = performance.now();
    if (name === "occt") {
      const k = await getKernel();
      const geometry = new OccGeometry(k.occ);
      return { geometry, kernel: { ...k, geometry }, memoryBytes: () => k.occ.memoryBytes(), startMs: performance.now() - t0 };
    }
    const fork = name === "smlib" ? undefined : join(repo, "packages/kernels/smlib-fork/build", name.replace(/^smlib-/, ""));
    const { smlibEngine } = await import("../../conformance/src/engines/smlib.js");
    // One after the other: the engine finds its memory as its module is instantiated, and PlaneGCS's is another.
    const geometry = await smlibEngine(name, fork);
    const startMs = performance.now() - t0; // (OCCT's includes PlaneGCS's start, which runs beside it)
    const gcs = await createNodePlaneGcs();
    return { geometry, kernel: { gcs, geometry, occ: occFromRead(geometry) }, memoryBytes: () => geometry.memoryBytes(), startMs };
  })());
}

async function measure(path: string, name: string) {
  const e = await engine(name);
  const read = e.geometry.read;
  const docText = serializeDocument(await readThreeD(path));
  let t = cpu();
  const result = rebuild(deserializeDocument(docText), e.kernel as never);
  const rebuildMs = cpu() - t;
  t = cpu();
  const meshes = renderMeshes(result);
  const meshMs = cpu() - t;
  const bodies = result.bodies.map((b: { shape: number }) => ({
    volume: read.getVolume(b.shape),
    faces: read.getFaces(b.shape).length,
    edges: read.getEdges(b.shape).length,
    vertices: read.getVertices(b.shape).length,
  }));
  t = cpu();
  const step = bodies.length ? e.geometry.exportStep(result.bodies.map((b: { shape: number }) => ({ engine: e.geometry.engine, handle: b.shape }))) : null;
  const stepMs = cpu() - t;
  return {
    document: relative(repo, path),
    failures: Object.keys(result.errors ?? {}).length,
    errors: result.errors ?? {},
    bodies,
    triangles: meshes.reduce((n: number, m: { mesh: { indices: ArrayLike<number> } }) => n + m.mesh.indices.length / 3, 0),
    rebuildMs: Math.round(rebuildMs),
    meshMs: Math.round(meshMs),
    stepMs: Math.round(stepMs),
    stepBytes: step && !isRefusal(step) ? step.length : 0,
    memoryMiB: Math.round((e.memoryBytes() / 2 ** 20) * 10) / 10,
  };
}

const args = process.argv.slice(2);
const option = (flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const out = option("--out");
const name = option("--engine") ?? "occt";
const fresh = args.includes("--fresh");
const paths = args.filter((a, i) => a.endsWith(".3d.tsx") && args[i - 1] !== "--out");
const list = paths.length ? paths : corpus();
if (out) writeFileSync(out, "");
const emit = (line: string) => {
  console.log(line);
  if (out) appendFileSync(out, line + "\n");
};
if (!(fresh && list.length > 1)) {
  const e = await engine(name);
  emit(JSON.stringify({ engine: name, build: e.geometry.build, startMs: Math.round(e.startMs) }));
}
for (const path of list) {
  let line: string;
  if (fresh && list.length > 1) {
    line = execFileSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--engine", name, path], { encoding: "utf8" }).trim().split("\n").pop()!;
  } else {
    try {
      line = JSON.stringify(await measure(path, name));
    } catch (error) {
      line = JSON.stringify({ document: relative(repo, path), error: String((error as Error).message ?? error) });
    }
  }
  emit(line);
}
