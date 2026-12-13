// THE CODE RUN OF A .3d.tsx, IN THE BROWSER'S SANDBOX AND IN NODE'S (docs/research/3d-performance.md § the whole edit
// path measured). The page runs a code file in a warm QuickJS worker (`@commandagi/document/code/quickjs-worker.ts`: a
// memory image of the SDK, a new WebAssembly instance over wiped memory per run); Node, the local host and the eval
// scripts run it with `new Function` (`runCodeSource`). Both are timed here on the same files, in this process: QuickJS
// as the worker runs it (`quickJSImages(...).next()` then `runInQuickJS` with the page's bounds), without the worker's
// message copy. Each file runs --runs times after one run that is reported apart (`first`).
//
// The edit path (`edit`): a drag of one number the file writes as a literal (its last such attribute), --runs values in
// turn. Each is the edited text run by `new Function`, run by QuickJS, and said without a run from the graph in hand
// (`literalEditGraph`, docs/code-sandbox.md § an edit of one number), which the page answers with; the run that checks
// it is out of the edit's path. Then any number (`anyNumber`: the value trace of the file held open), and a whole number
// moved by one where that changes what the file makes (`shape`: declared from the run before, `declareStep`).
//
//   npx tsx scripts/code-run-gap.ts [--runs 15] [--office path] [--out file.json]
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { loadavg } from "node:os";
import { pathToFileURL } from "node:url";
import { percentiles } from "@commandagi/world/spans.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import { elementEditGraph, literalEditGraph, numbersAfter, shapeEditGraph } from "@commandagi/document/code/literal-edit";
import { fileNumbers } from "@commandagi/document/code/file-numbers";
import { keptLiteralText, literal } from "@commandagi/document/code/jsx-source";
import { canonical } from "@commandagi/document/graph";
import { bracket40 } from "./bracket40.js";
import { branchesSource } from "./bench-docs.js";

const repo = resolve(import.meta.dirname, "../../../../..");
const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 15);
const r1 = (x: number) => Math.round(x * 10) / 10;
const load = [loadavg()[0]!];

// The sandbox's modules are the document package's dependencies: they are loaded from there.
const documentDir = resolve(repo, "packages/domain/document");
const need = createRequire(resolve(documentDir, "package.json"));
const load_ = (spec: string) => import(pathToFileURL(need.resolve(spec)).href);
const { newQuickJSWASMModuleFromVariant, newVariant } = await load_("quickjs-emscripten-core");
const releaseSync = (await load_("@jitl/quickjs-wasmfile-release-sync")).default;
const esbuild = (await load_("esbuild")).default;
const { runInQuickJS, openQuickJSElements } = await import(pathToFileURL(resolve(documentDir, "code/quickjs.ts")).href);
const { quickJSImages } = await import(pathToFileURL(resolve(documentDir, "code/quickjs-image.ts")).href);
const { PAGE_QUICKJS_BOUNDS } = await import(pathToFileURL(resolve(documentDir, "code/warm.ts")).href);

let t = performance.now();
const context = (await esbuild.build({ entryPoints: [resolve(documentDir, "code/quickjs-context.ts")], bundle: true, write: false, format: "iife", platform: "neutral", target: "es2022", minify: true, charset: "ascii", logLevel: "warning" })).outputFiles[0].text as string;
const bundleMs = performance.now() - t;
t = performance.now();
const wasmModule = await WebAssembly.compile(readFileSync(need.resolve("@jitl/quickjs-wasmfile-release-sync/wasm")));
const images = await quickJSImages((wasmMemory: WebAssembly.Memory) => newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmModule, wasmMemory })), context);
const warmStartMs = performance.now() - t;

const files: { name: string; path: string; source: string }[] = [
  { name: "plate (seed)", path: "Plate.3d.tsx", source: readFileSync(resolve(repo, "working/home+user-commandagi+examples/change-control/cad/Plate.3d.tsx"), "utf8") },
  { name: "bracket40", path: "Bracket.3d.tsx", source: bracket40(1) },
  { name: "8 branches", path: "Branches.3d.tsx", source: branchesSource(8, { join: false }) },
];
const office = arg("--office") ?? resolve(repo, "working/home+user-commandagi/simulations/offices/office-1970s/office-1970s.3d.tsx");
if (existsSync(office)) files.push({ name: "office-1970s", path: "office-1970s.3d.tsx", source: readFileSync(office, "utf8") });
const router = resolve(repo, "working/home+org-commandagi+hardware/CommandAGI-Router-001/cad/Router.3d.tsx");
if (existsSync(router)) files.push({ name: "Router-001", path: "Router.3d.tsx", source: readFileSync(router, "utf8") });

const rows = [];
for (const f of files) {
  const input = { path: f.path, source: f.source, inputs: {} };
  const timed = (run: () => unknown) => {
    const s = performance.now();
    run();
    return performance.now() - s;
  };
  const v8First = timed(() => runCodeSource(input));
  const v8: number[] = [];
  for (let i = 0; i < runs; i++) v8.push(timed(() => runCodeSource(input)));
  const quick = async () => {
    const s = performance.now();
    runInQuickJS(await images.next(), input, PAGE_QUICKJS_BOUNDS);
    return performance.now() - s;
  };
  const qjsFirst = await quick();
  const qjs: number[] = [];
  for (let i = 0; i < runs; i++) qjs.push(await quick());
  const a = percentiles(v8), b = percentiles(qjs);
  const nodes = Object.keys(runCodeSource(input).graph.nodes).length;
  // The edit path: the file's last literal attribute holding a number that an edit of one number can be said in
  // (`literalEditGraph`), its last number moved to a new value each time.
  const graph = runCodeSource(input).graph;
  type Src = { evaluations?: number; props?: Record<string, { start: number; end: number; literal?: boolean; value?: unknown }> };
  const sites: { start: number; end: number; rank: number }[] = [];
  const hasNumber = (v: unknown): boolean => typeof v === "number" || (!!v && typeof v === "object" && Object.values(v).some(hasNumber));
  for (const n of Object.values(graph.nodes)) {
    const meta = n.meta as { source?: Src; sources?: Record<string, Src> } | undefined;
    for (const src of [meta?.source, ...Object.values(meta?.sources ?? {})])
      for (const p of Object.values(src?.evaluations === 1 ? (src.props ?? {}) : {})) if (p.literal && hasNumber(p.value)) sites.push({ start: p.start, end: p.end, rank: typeof p.value === "number" ? 2 : Array.isArray(p.value) ? 1 : 0 });
  }
  // A feature's own number first (a distance, a radius), then a list (a position), the last one written.
  sites.sort((x, y) => y.rank - x.rank || y.start - x.start);
  /** The text with the site's last number moved by `by`. */
  const editAt = (site: { start: number; end: number }, by: number): string | null => {
    const raw = f.source.slice(site.start, site.end);
    const inner = raw.startsWith("{") ? raw.slice(1, -1) : raw;
    const read = literal(inner);
    if (!read.ok) return null;
    let last: number | null = null;
    const move = (v: unknown, k: { n: number }): unknown => (typeof v === "number" ? (k.n-- === 0 ? Math.round((v + by) * 1000) / 1000 : v) : Array.isArray(v) ? v.map((x) => move(x, k)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([key, x]) => [key, move(x, k)])) : v);
    const count = (v: unknown): number => (typeof v === "number" ? 1 : v && typeof v === "object" ? Object.values(v).reduce((t: number, x) => t + count(x), 0) : 0);
    last = count(read.value) - 1;
    const written = keptLiteralText(inner, move(read.value, { n: last }));
    return written === null ? null : `${f.source.slice(0, site.start)}{${written}}${f.source.slice(site.end)}`;
  };
  const site = sites.find((x) => { const t = editAt(x, 0.37); return t !== null && literalEditGraph(f.path, f.source, graph, t) !== null; });
  let edit = null;
  if (site) {
    const texts = Array.from({ length: runs }, (_, i) => editAt(site, (i + 1) * 0.37)!);
    const nf: number[] = [], qj: number[] = [], said: number[] = [];
    let agreed = 0;
    for (const text of texts) {
      const at = { ...input, source: text };
      nf.push(timed(() => runCodeSource(at)));
      const s0 = performance.now();
      const ran = runInQuickJS(await images.next(), at, PAGE_QUICKJS_BOUNDS);
      qj.push(performance.now() - s0);
      let made = null;
      said.push(timed(() => (made = literalEditGraph(f.path, f.source, graph, text))));
      if (made && canonical(made) === canonical(ran.graph)) agreed++;
    }
    const [x, y, z] = [percentiles(nf), percentiles(qj), percentiles(said)];
    edit = { literal: f.source.slice(site.start, site.end).slice(0, 60), newFunction: r1(x.p50!), quickjs: r1(y.p50!), said: Math.round(z.p50! * 100) / 100, saidP95: Math.round(z.p95! * 100) / 100, agreed: `${agreed}/${runs}`, saidOverNewFunction: Math.round((z.p50! / x.p50!) * 100) / 100 };
  }
  // Any number of the file (`fileNumbers`, --runs of them spread over the file), as the page says an edit: by its
  // attribute, else by the value trace of the file held open in QuickJS (its own sandbox, opened once as the page does:
  // `openQuickJSElements`), stepped from the text before's numbers to the edit's.
  const numbers = fileNumbers(f.source);
  const t0 = performance.now();
  const session = openQuickJSElements(await images.own(), input, PAGE_QUICKJS_BOUNDS);
  const openMs = performance.now() - t0;
  const held = session?.numbers ?? [];
  const anyNf: number[] = [], anyQj: number[] = [], anySaid: number[] = [];
  let anySaidN = 0, anyAgreed = 0, anyEdits = 0;
  const refused: Record<string, number> = {};
  for (let i = 0; i < numbers.length && anyEdits < runs; i += Math.max(1, Math.floor(numbers.length / runs))) {
    const n = numbers[i]!;
    const text = f.source.slice(0, n.start) + String(n.value === 0 ? 1.5 : Math.round(n.value * 1.37 * 1000) / 1000 + 0.25) + f.source.slice(n.end);
    const at = { ...input, source: text };
    let ran;
    try {
      const s0 = performance.now();
      ran = runInQuickJS(await images.next(), at, PAGE_QUICKJS_BOUNDS);
      anyQj.push(performance.now() - s0);
    } catch {
      continue;
    }
    anyEdits++;
    anyNf.push(timed(() => runCodeSource(at)));
    const s0 = performance.now();
    let made: unknown = literalEditGraph(f.path, f.source, graph, text);
    if (!made) {
      const moved = session && numbersAfter(held, f.source, text);
      const step = moved ? session!.step(held.map((x) => x.value), moved.map((x) => x.value)) : null;
      made = !session ? "no session" : !moved ? "not its number" : step ? elementEditGraph(f.path, f.source, graph, text, step) : "no session";
    }
    const ms = performance.now() - s0;
    if (typeof made === "string") {
      refused[made] = (refused[made] ?? 0) + 1;
      continue;
    }
    anySaid.push(ms);
    anySaidN++;
    if (canonical(made) === canonical(ran.graph)) anyAgreed++;
  }
  const [an, aq, as] = [percentiles(anyNf), percentiles(anyQj), percentiles(anySaid)];
  session?.close();
  // An edit that changes the shape (docs/code-sandbox.md § an edit that changes the shape): each whole number of the file
  // held open moved by one, stepped in a session opened ahead (`prime`: the opened run's graph read once) and declared
  // from the run before (`declareStep`), then placed in the text (`shapeEditGraph`); against the run the page did before.
  const p0 = performance.now();
  const primed = openQuickJSElements(await images.own(), input, PAGE_QUICKJS_BOUNDS, true);
  const primedMs = performance.now() - p0;
  const pheld = primed?.numbers ?? [];
  const shapeQj: number[] = [], shapeNf: number[] = [], shapeSaid: number[] = [], shapeStep: number[] = [];
  let shapeEdits = 0, shapeAgreed = 0, shapeWhole = 0, shapeTried = 0;
  for (let i = 0; i < pheld.length && shapeEdits < runs && shapeTried < 400; i++) {
    const n = pheld[i]!;
    if (!Number.isInteger(n.value) || Math.abs(n.value) > 1000) continue;
    shapeTried++;
    const text = f.source.slice(0, n.start) + String(n.value + 1) + f.source.slice(n.end);
    const moved = numbersAfter(pheld, f.source, text);
    if (!moved || !primed) continue;
    const s0 = performance.now();
    const step = primed.step(pheld.map((x) => x.value), moved.map((x) => x.value));
    const stepMs = performance.now() - s0;
    if (!step || step.changes) continue;
    const made = shapeEditGraph(f.path, text, step, false, graph);
    const ms = performance.now() - s0;
    if (typeof made === "string") continue;
    const at = { ...input, source: text };
    let ran;
    try {
      const q0 = performance.now();
      ran = runInQuickJS(await images.next(), at, PAGE_QUICKJS_BOUNDS);
      shapeQj.push(performance.now() - q0);
    } catch {
      continue;
    }
    shapeNf.push(timed(() => runCodeSource(at)));
    shapeEdits++;
    shapeSaid.push(ms);
    shapeStep.push(stepMs);
    if (step.declared?.whole) shapeWhole++;
    if (canonical(made) === canonical(ran.graph)) shapeAgreed++;
  }
  primed?.close();
  const [sn, sq, ss, st] = [percentiles(shapeNf), percentiles(shapeQj), percentiles(shapeSaid), percentiles(shapeStep)];
  const shape = shapeEdits ? { primedOpenMs: r1(primedMs), edits: shapeEdits, agreed: shapeAgreed, whole: shapeWhole, newFunction: r1(sn.p50!), quickjs: r1(sq.p50!), saidP50: r1(ss.p50!), saidP95: r1(ss.p95!), stepP50: r1(st.p50!), saidOverNewFunction: Math.round((ss.p50! / sn.p50!) * 100) / 100 } : { primedOpenMs: r1(primedMs), edits: 0 };
  const anyNumber = { openMs: r1(openMs), edits: anyEdits, said: anySaidN, agreed: anyAgreed, refused, newFunction: r1(an.p50!), quickjs: r1(aq.p50!), saidP50: as.p50 === null ? null : r1(as.p50), saidP95: as.p95 === null ? null : r1(as.p95), saidOverNewFunction: as.p50 === null ? null : Math.round((as.p50 / an.p50!) * 100) / 100 };
  rows.push({ file: f.name, anyNumber, shape, bytes: f.source.length, nodes, newFunction: { first: r1(v8First), p50: r1(a.p50!), p95: r1(a.p95!) }, quickjs: { first: r1(qjsFirst), p50: r1(b.p50!), p95: r1(b.p95!) }, ratioP50: r1(b.p50! / a.p50!), edit });
  console.error(`${f.name}: new Function p50 ${r1(a.p50!)} ms, QuickJS p50 ${r1(b.p50!)} ms, edit ${JSON.stringify(edit)}, any number ${JSON.stringify(anyNumber)}, shape ${JSON.stringify(shape)}`);
}
load.push(loadavg()[0]!);
const out = { measured: new Date().toISOString(), node: process.version, load: load.map(r1), runs, quickjsStart: { contextBundleMs: r1(bundleMs), imageMs: r1(warmStartMs) }, rows };
const outFile = arg("--out");
if (outFile) writeFileSync(outFile, `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
