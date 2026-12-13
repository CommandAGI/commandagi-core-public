// Demo adapter — a SELF-CONTAINED, zero-editor-dependency node graph so the editor is demoable with no
// backend. It builds a believable Blender-style pipeline (two sources → a blur → a mix → a Viewer) on the
// universal op-graph substrate, owns a tiny in-memory store (graph + undo + listeners), registers a handful
// of node types for the add-menu, and returns rich FAKE previews that actually render (a procedurally drawn
// monochrome raster data URL, a synth waveform, a little melody, a number). Uses only `@commandagi/document`.

import {
  addNode,
  connect,
  createGraph,
  createOpRegistry,
  evaluateGraph,
  setOutput,
  setLiterals,
  type GraphNode,
  type OpGraph,
  type OpDef,
  type OpRegistry,
} from "@commandagi/document/graph";
import {
  genNodeOpDefs,
  genNodeOutputFileId,
  resolveGenNodeInputs,
  GEN_NODE_PROVENANCE_KEY,
  genOutputRecord,
  type GenModelSpec,
} from "@commandagi/document/genmodels";
import type { NodeGraphBinding } from "../types";
import { makeOpGraphBinding } from "./opgraph";

import {
  literals,
  appendChannel,
  channelValues,
  CODE_OP,
  codeKey,
  createCodeResolver,
  codeSource,
  hasCodeNodes,
  type CodeEntry,
  type CodeRun,
} from "@commandagi/document/graph";
/** Optional LIVE generative-model integration for the demo (injected by the page so the adapter stays
 *  backend-free): the creative-model registry + a real dispatch + a Drive-file reader/URL resolver. When
 *  present, every model appears in the add-menu as a runnable GenNode and Run actually generates. */
/**
 * The words the demo node registry puts on screen: each node's PORT names, and the sample graph's own
 * title. They are copy — a reader sees "Image" and "Out" on the nodes — so they come from the surface
 * that renders the editor rather than from this module, which is plain data and has no translator.
 */
export interface DemoGraphLabels {
  portImage: string;
  portIn: string;
  portOut: string;
  portLayers: string;
  portAudio: string;
  portMidi: string;
  portValue: string;
  /** The title of the synthesized sample graph. */
  demoPipeline: string;
}

export interface DemoGenOptions {
  /** The words the registry and the synthesized sample graph render. */
  labels: DemoGraphLabels;
  genModels: readonly GenModelSpec[];
  /** Run a model → resolves to the generated Drive fileId (the page's POST /platform/v1/generate). */
  generate: (modelId: string, inputs: Record<string, unknown>) => Promise<string | null>;
  /** Read a Drive file's bytes (to feed an upstream gen output into a downstream model as base64). */
  readFileBytes: (fileId: string) => Promise<ArrayBuffer | null>;
  /** A displayable URL for a generated Drive file (so a Viewer shows the real image). */
  fileUrl: (fileId: string) => string;
  /** Whether a baked output value names a generated file (default: a Drive file id). In the workbench an output
   *  is a project path, which the id pattern does not match. */
  isFile?: (value: string) => boolean;
  /**
   * A displayable URL for a baked output's bytes read on OPEN — the session that generated it is gone, so its
   * object URL is too, and without this the node showed the procedural raster until it was regenerated.
   * Default: a blob URL typed by the path's extension.
   */
  outputUrl?: (bytes: ArrayBuffer, path: string) => string;
  /**
   * Runs a code node's file (docs/wave-h.md §3): the host's sandbox, reading paths relative to the document
   * (`workerCodeRun(readSibling)` in the workbench). Absent: code nodes say they cannot run here.
   */
  runCode?: CodeRun;
}

/** Drive-backed standalone Node Graph options. The same real model/runtime registry powers the
 *  playground and saved documents; the difference is only which graph is the source of truth and
 *  whether mutations are handed back to the host for persistence. */
export interface NodeGraphDocumentOptions extends DemoGenOptions {
  initialGraph: OpGraph;
  id: string;
  title?: string;
  readOnly?: boolean;
  onChange?: (graph: OpGraph) => void;
  /**
   * Filled with `replace(graph)`: show a graph that came from elsewhere (the code file the graph is written in, run
   * again or changed by another author). It is not an edit: `onChange` is not called.
   */
  handle?: { replace?: (graph: OpGraph) => void };
}

// ─── the demo registry ──────────────────────────────────────────────────────────────────────────────

const R = "raster2d";
const A = "audio";
const M = "midi";
const N = "number";

function num(p: Record<string, unknown>, k: string, d: number): number {
  return typeof p[k] === "number" ? (p[k] as number) : d;
}

/** A believable little melody (C-major-ish), for the `sequence` node's midi preview. */
function demoMelody(): {
  notes: { id: string; pitch: number; start: number; dur: number; vel: number; at: number }[];
} {
  const pitches = [60, 64, 67, 72, 71, 67, 64, 60];
  return {
    notes: pitches.map((pitch, i) => ({
      id: `n${i}`,
      pitch,
      start: i * 0.5,
      dur: 0.45,
      vel: 0.8,
      at: i * 0.5,
    })),
  };
}

/** A synth-ish waveform (a couple of summed harmonics), for the `tone` node's audio preview. */
function demoWave(freq: number, shape: number): number[] {
  const len = 160;
  const out = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    const t = (i / len) * Math.PI * 2 * (freq / 55);
    out[i] = Math.sin(t) * 0.6 + Math.sin(t * 2 + shape) * 0.3 + Math.sin(t * 3) * 0.1;
  }
  return out;
}

function buildDemoRegistry(labels: DemoGraphLabels): OpRegistry {
  const reg = createOpRegistry();
  const def = (d: OpDef) => reg.register(d);

  def({
    type: "gradient",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: labels.portImage, type: R }],
    defaultInputs: () => ({ shadeA: 40, shadeB: 210, angle: 35 }),
    evaluate: (node, inputs) => ({
      out: {
        kind: "gradient",
        a: num(inputs, "shadeA", 40),
        b: num(inputs, "shadeB", 210),
        angle: num(inputs, "angle", 35),
      },
    }),
  });
  def({
    type: "noise",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: labels.portImage, type: R }],
    defaultInputs: () => ({ seed: 7, density: 0.5 }),
    evaluate: (node, inputs) => ({
      out: {
        kind: "noise",
        seed: num(inputs, "seed", 7),
        density: num(inputs, "density", 0.5),
      },
    }),
  });
  def({
    type: "blur",
    category: "filter",
    inputs: [{ id: "in", name: labels.portIn, type: R }],
    outputs: [{ id: "out", name: labels.portOut, type: R }],
    defaultInputs: () => ({ radius: 6 }),
    evaluate: (node, resolved) => ({
      out: { kind: "blur", radius: num(resolved, "radius", 6), src: resolved.in },
    }),
  });
  def({
    type: "mix",
    category: "composite",
    inputs: [],
    variadic: [{ id: "layers", name: labels.portLayers, type: R }],
    outputs: [{ id: "out", name: labels.portOut, type: R }],
    defaultInputs: () => ({ blend: "over", balance: 0.5 }),
    evaluate: (node, resolved) => ({
      out: { kind: "mix", balance: num(resolved, "balance", 0.5), layers: channelValues(node, "layers", resolved) },
    }),
  });
  def({
    type: "viewer",
    category: "output",
    inputs: [{ id: "in", name: labels.portIn, type: R }],
    outputs: [],
    defaultInputs: () => ({}),
    evaluate: (_node, resolved) => ({ in: resolved.in }),
  });
  def({
    type: "tone",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: labels.portAudio, type: A }],
    defaultInputs: () => ({ freq: 220, shape: 0.4 }),
    evaluate: (node, inputs) => ({
      out: demoWave(num(inputs, "freq", 220), num(inputs, "shape", 0.4)),
    }),
  });
  def({
    type: "sequence",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: labels.portMidi, type: M }],
    defaultInputs: () => ({ octave: 4 }),
    evaluate: () => ({ out: demoMelody() }),
  });
  def({
    type: "value",
    category: "source",
    inputs: [],
    outputs: [{ id: "out", name: labels.portValue, type: N }],
    defaultInputs: () => ({ value: 0.5 }),
    evaluate: (node, inputs) => ({ out: num(inputs, "value", 0.5) }),
  });
  return reg;
}

// ─── the sample pipeline ────────────────────────────────────────────────────────────────────────────

function mk(
  id: string,
  type: string,
  params: Record<string, unknown>,
  x: number,
  y: number,
  inputs: GraphNode["inputs"] = {},
): GraphNode {
  return { id, type, inputs: { ...params, ...inputs }, meta: { x, y } };
}

function buildDemoGraph(
  labels: DemoGraphLabels,
  reg: OpRegistry,
  into: OpGraph = createGraph("demo", { name: labels.demoPipeline }),
): OpGraph {
  const p = (t: string) => reg.get(t)?.defaultInputs?.() ?? {};
  let g = into;
  g = addNode(g, mk("grad", "gradient", { ...p("gradient") }, 40, 60, {}));
  g = addNode(g, mk("noise", "noise", { ...p("noise") }, 40, 260, {}));
  g = addNode(g, mk("blur", "blur", { ...p("blur") }, 320, 60, { in: null }));
  g = addNode(g, mk("mix", "mix", { ...p("mix") }, 600, 150, {}));
  g = addNode(g, {
    ...mk("view", "viewer", {}, 880, 150, { in: null }),
    meta: { x: 880, y: 150, isViewer: true, pinned: true },
  });
  g = addNode(g, mk("seq", "sequence", { ...p("sequence") }, 40, 460, {}));
  g = addNode(g, mk("tone", "tone", { ...p("tone") }, 320, 460, {}));

  g = connect(g, "grad", "out", "blur", "in");
  g = appendChannel(g, "blur", "out", "mix", "layers");
  g = appendChannel(g, "noise", "out", "mix", "layers");
  g = connect(g, "mix", "out", "view", "in");
  g = setOutput(g, "view", true);
  return g;
}

/** A real, empty standalone node-graph document. Consumers add the operations/models they need rather
 *  than inheriting the sample gradient pipeline used by Storybook/the historical playground. */
export function createNodeGraphDocument(name: string): OpGraph {
  return createGraph("nodegraph", { name, domain: "nodegraph" });
}

/**
 * The PUBLISHED demo graph — a deep, wide, fully wired pipeline, not the playground's four-node sample.
 *
 * It exists to be looked at. `commandagi drive push <env> Demos --to cloud://home/org-commandagi/Demos` publishes it as a public
 * `<name>.opgraph.tsx`, and the marketing surface both photographs it as a tile and runs footage of it being
 * worked on behind marketing copy. In both places the reader takes it in at a glance and never studies
 * it, so what has to survive that glance is DEPTH and FAN-IN: a lot of nodes, in stages, converging.
 * The playground's `gradient → blur → mix → viewer` is a correct teaching example and reads, honestly,
 * as a diagram of nothing much.
 *
 * Two constraints keep it honest rather than impressive:
 *
 *   1. **Only registered node types.** Every node here is one {@link buildDemoRegistry} defines, so the
 *      graph a visitor opens EVALUATES — the viewer resolves, every preview renders. A graph that looked
 *      dense and arrived full of unknown nodes would be a picture of a broken editor.
 *   2. **Every raster path terminates at the viewer.** No orphan branches on the image chain. The
 *      utility cluster (tone / sequence / value) is deliberately parked and unconnected, because that
 *      is what a real working file looks like — but a dangling *raster* node would just be debris.
 *
 * Layout is staged left-to-right with deterministic jitter, so it reads as something a person arranged
 * rather than a grid a script emitted, and stays byte-identical across re-seeds.
 */
export function createDemoNodeGraphDocument(name: string, labels: DemoGraphLabels): OpGraph {
  const reg = buildDemoRegistry(labels);
  const p = (t: string) => reg.get(t)?.defaultInputs?.() ?? {};
  let g: OpGraph = createGraph("nodegraph", { name, domain: "nodegraph" });

  /** Deterministic offset so the columns breathe without a random seed. */
  const jitter = (i: number, amp: number) => Math.round(Math.sin(i * 2.399963) * amp);

  const COL = [40, 330, 640, 950, 1240, 1520];
  const ROW = 118;

  // ── stage 0: twelve sources, alternating a shaped gradient and a seeded noise field ────────────
  const sources: string[] = [];
  for (let i = 0; i < 12; i++) {
    const id = `src${i}`;
    const isGrad = i % 2 === 0;
    g = addNode(
      g,
      mk(
        id,
        isGrad ? "gradient" : "noise",
        isGrad
          ? { ...p("gradient"), shadeA: 26 + i * 9, shadeB: 150 + i * 7, angle: 12 + i * 27 }
          : { ...p("noise"), seed: 3 + i * 11, density: 0.28 + (i % 5) * 0.11 },
        COL[0]!,
        60 + i * ROW + jitter(i, 14),
        {},
      ),
    );
    sources.push(id);
  }

  // ── stage 1: one blur per source, radius climbing across the stack ─────────────────────────────
  const blurred: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const id = `blur${i}`;
    g = addNode(
      g,
      mk(
        id,
        "blur",
        { ...p("blur"), radius: 2 + (i % 6) * 3 },
        COL[1]!,
        60 + i * ROW + jitter(i + 7, 20),
        { in: null },
      ),
    );
    g = connect(g, sources[i]!, "out", id, "in");
    blurred.push(id);
  }

  // ── stage 2: pairs converge into six composites ────────────────────────────────────────────────
  const mixed: string[] = [];
  for (let i = 0; i < blurred.length; i += 2) {
    const id = `mix${i / 2}`;
    g = addNode(
      g,
      mk(
        id,
        "mix",
        { ...p("mix"), balance: 0.35 + (i / 2) * 0.09 },
        COL[2]!,
        120 + (i / 2) * ROW * 2 + jitter(i, 26),
        {},
      ),
    );
    g = appendChannel(g, blurred[i]!, "out", id, "layers");
    g = appendChannel(g, blurred[i + 1]!, "out", id, "layers");
    mixed.push(id);
  }

  // ── stage 3: a softening pass on every other composite, so the graph is not a clean binary tree ─
  const stage3: string[] = [];
  mixed.forEach((src, i) => {
    if (i % 2 === 1) {
      stage3.push(src);
      return;
    }
    const id = `soft${i}`;
    g = addNode(
      g,
      mk(
        id,
        "blur",
        { ...p("blur"), radius: 9 + i * 2 },
        COL[3]!,
        150 + i * ROW * 2 + jitter(i + 3, 22),
        { in: null },
      ),
    );
    g = connect(g, src, "out", id, "in");
    stage3.push(id);
  });

  // ── stage 4: three composites, then one ────────────────────────────────────────────────────────
  const stage4: string[] = [];
  for (let i = 0; i < stage3.length; i += 2) {
    const id = `comp${i / 2}`;
    g = addNode(
      g,
      mk(
        id,
        "mix",
        { ...p("mix"), balance: 0.5 + (i / 2) * 0.12 },
        COL[4]!,
        220 + (i / 2) * ROW * 3.4 + jitter(i + 5, 30),
        {},
      ),
    );
    g = appendChannel(g, stage3[i]!, "out", id, "layers");
    if (stage3[i + 1]) g = appendChannel(g, stage3[i + 1]!, "out", id, "layers");
    stage4.push(id);
  }

  g = addNode(g, mk("master", "mix", { ...p("mix"), balance: 0.5 }, COL[5]!, 420, {}));
  for (const id of stage4) g = appendChannel(g, id, "out", "master", "layers");

  g = addNode(g, {
    ...mk("view", "viewer", {}, COL[5]! + 250, 420, { in: null }),
    meta: { x: COL[5]! + 250, y: 420, isViewer: true, pinned: true },
  });
  g = connect(g, "master", "out", "view", "in");
  g = setOutput(g, "view", true);

  // ── the parked utility cluster. Unconnected on purpose: a real working file has a couple of nodes
  //    the author is still deciding about, and the audio/midi/number types cannot feed a raster port.
  g = addNode(g, mk("tone_a", "tone", { ...p("tone"), freq: 110, shape: 0.2 }, COL[0]!, 1560, {}));
  g = addNode(g, mk("tone_b", "tone", { ...p("tone"), freq: 330, shape: 0.7 }, COL[0]!, 1690, {}));
  g = addNode(g, mk("seq_a", "sequence", { ...p("sequence"), octave: 4 }, COL[1]!, 1560, {}));
  g = addNode(g, mk("seq_b", "sequence", { ...p("sequence"), octave: 5 }, COL[1]!, 1690, {}));
  g = addNode(g, mk("val_a", "value", { ...p("value"), value: 0.35 }, COL[2]!, 1560, {}));
  g = addNode(g, mk("val_b", "value", { ...p("value"), value: 0.82 }, COL[2]!, 1690, {}));

  return g;
}

// ─── procedural (fake, but real) previews ─────────────────────────────────────────────────────────────

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// @raw-canvas-ok: a stand-in preview bitmap encoded to a data URL, not a renderer of any document.
/** Deterministically draw a monochrome raster from any value — a gray gradient + a few blobs seeded by a hash. */
function proceduralRaster(value: unknown): string | undefined {
  if (typeof document === "undefined") return undefined;
  const w = 256;
  const h = 160;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const seed = hashStr(JSON.stringify(value) ?? "demo");
  const g1 = 24 + (seed % 110);
  const g2 = 150 + ((seed >> 8) % 95);
  const ang = ((seed >> 4) % 360) * (Math.PI / 180);
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  const grad = ctx.createLinearGradient(
    w / 2 - (dx * w) / 2,
    h / 2 - (dy * h) / 2,
    w / 2 + (dx * w) / 2,
    h / 2 + (dy * h) / 2,
  );
  grad.addColorStop(0, `rgb(${g1},${g1},${g1})`);
  grad.addColorStop(1, `rgb(${g2},${g2},${g2})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  let s = seed;
  const rnd = () => (s = Math.imul(s ^ (s >>> 15), 2246822519) >>> 0) / 0xffffffff;
  for (let i = 0; i < 5; i++) {
    const r = 12 + rnd() * 48;
    const shade = Math.round(rnd() * 255);
    ctx.beginPath();
    ctx.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${shade},${shade},${shade},0.28)`;
    ctx.fill();
  }
  return canvas.toDataURL("image/png");
}

// ─── the binding ──────────────────────────────────────────────────────────────────────────────────────

/** Every baked gen output the graph names by path, once each, in node order. A surface that opens the graph
 *  reads these again so its nodes show the real picture, not the stand-in raster, in a new session. */
export function bakedOutputPaths(graph: OpGraph): string[] {
  const seen = new Set<string>();
  for (const node of Object.values(graph.nodes)) {
    if (!node) continue;
    const path = genNodeOutputFileId(node);
    if (path) seen.add(path);
  }
  return [...seen];
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
};
const mimeOf = (path: string) =>
  MIME_BY_EXT[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** A fully self-contained {@link NodeGraphBinding}. With no `gen` option it's backend-free (demos +
 *  storybook); pass {@link DemoGenOptions} to turn it into a LIVE generative-model node playground —
 *  every model becomes a runnable GenNode whose Run actually generates. */
function createBinding(
  labels: DemoGraphLabels,
  gen: DemoGenOptions | undefined,
  document?: Pick<
    NodeGraphDocumentOptions,
    "initialGraph" | "id" | "title" | "readOnly" | "onChange" | "handle"
  >,
): NodeGraphBinding {
  const registry = buildDemoRegistry(labels);
  // Merge the creative-model registry in as runnable GenNodes (Generate category in the add-menu).
  if (gen) for (const def of genNodeOpDefs(gen.genModels)) registry.register(def);

  let graph = document?.initialGraph ?? buildDemoGraph(labels, registry);
  const past: OpGraph[] = [];
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const cb of listeners) cb();
  };

  // CODE NODES: each is one block naming its file. Evaluation asks for the runs it lacks; they run in the
  // host's sandbox (off the evaluation path), land in the resolver, and the editor re-reads. A code node's
  // error (a failed run, a run still pending) is shown on the node, never written into the document.
  const resolver = createCodeResolver();
  const inflight = new Set<string>();
  let codeErrors: Record<string, string> = {};
  const evaluate = (g: OpGraph) => {
    const r = evaluateGraph(g, registry, {}, { code: resolver });
    const errs: Record<string, string> = {};
    for (const [id, e] of Object.entries(r.errors)) if (g.nodes[id]?.type === CODE_OP) errs[id] = e;
    codeErrors = errs;
    const run = gen?.runCode;
    for (const req of r.codeRequests) {
      if (!run) {
        codeErrors[req.node] = `${req.source}: code nodes run in the workbench's sandbox, which this surface does not have`;
        continue;
      }
      const key = codeKey(req.source, req.inputs);
      if (inflight.has(key)) continue;
      inflight.add(key);
      void run(req.source, req.inputs)
        .catch((e): CodeEntry => ({ hash: "", error: e instanceof Error ? e.message : String(e) }))
        .then((entry) => {
          resolver.set(req.source, req.inputs, entry);
          inflight.delete(key);
          evaluate(graph);
          notify();
        });
    }
    return r.outputs;
  };

  const mutate = (fn: (g: OpGraph) => OpGraph) => {
    const next = fn(graph);
    if (next === graph) return;
    past.push(graph);
    if (past.length > 80) past.shift();
    graph = next;
    document?.onChange?.(graph);
    if (hasCodeNodes(graph)) evaluate(graph);
    notify();
  };
  if (hasCodeNodes(graph)) evaluate(graph);
  if (document?.handle)
    document.handle.replace = (next: OpGraph) => {
      if (next === graph) return;
      graph = next;
      if (hasCodeNodes(graph)) evaluate(graph);
      notify();
      // A file run again may name outputs this session has never read.
      void readBakedOutputs();
    };

  // The async GenNode runner: gather scalar params + resolve wired input pins to the upstream node's baked
  // output (a Drive fileId → base64), call the dispatch, bake the resulting fileId into the node.
  const runNode = gen
    ? async (node: GraphNode): Promise<void> => {
        const modelId = literals(node).modelId;
        if (typeof modelId !== "string") return;
        // Native upstream (a demo source node) → its rendered raster as a data URL, so a gradient/blur can
        // feed a gen image input in the playground.
        const encodeNative = async (nid: string, port: string): Promise<string | null> =>
          proceduralRaster(evaluateGraph(graph, registry, {}, { code: resolver }).outputs[nid]?.[port]) ?? null;
        const inputs = await resolveGenNodeInputs(
          node,
          graph,
          registry,
          gen.readFileBytes,
          encodeNative,
        );
        const fileId = await gen.generate(modelId, inputs);
        if (fileId) mutate((g) => setLiterals(g, node.id, { [GEN_NODE_PROVENANCE_KEY]: genOutputRecord(fileId) }));
      }
    : undefined;

  // Outputs re-read on open (a new session has no object URL from the run that made them). Filled once from
  // the files the graph names, then a preview names the real picture instead of the procedural raster.
  const reopened = new Map<string, string>();
  const reading = new Set<string>();
  const readBakedOutputs = async () => {
    if (!gen) return;
    const makeUrl =
      gen.outputUrl ?? ((bytes: ArrayBuffer, path: string) => URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) })));
    let changed = false;
    await Promise.all(
      bakedOutputPaths(graph).map(async (path) => {
        if (reopened.has(path) || reading.has(path)) return;
        reading.add(path);
        try {
          const bytes = await gen.readFileBytes(path).catch(() => null);
          if (bytes) {
            reopened.set(path, makeUrl(bytes, path));
            changed = true;
          }
        } finally {
          reading.delete(path);
        }
      }),
    );
    if (changed) notify();
  };
  void readBakedOutputs();

  // A gen node's baked output is a Drive fileId string — show the real asset; otherwise the fake raster.
  const rasterPreview = (value: unknown): string | undefined => {
    if (typeof value === "string") {
      const opened = reopened.get(value);
      if (opened) return opened;
      if (gen && (gen.isFile ? gen.isFile(value) : /^[0-9a-f-]{16,}$/i.test(value))) return gen.fileUrl(value);
      // The graph names this output, and neither this session nor a read has its bytes: the stand-in would
      // show a picture the node never made, so the node shows nothing.
      if (bakedOutputPaths(graph).includes(value)) return undefined;
    }
    return proceduralRaster(value);
  };

  return makeOpGraphBinding({
    id: document?.id ?? "demo",
    title: document?.title ?? (gen ? "Model Graph" : "Demo Pipeline"),
    readOnly: document?.readOnly,
    getGraph: () => graph,
    registry,
    mutate,
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    evaluate,
    nodeErrors: () => codeErrors,
    // A code block shows its file's declared parameters as ports (from its last run).
    codeParams: (node) => {
      const source = codeSource(node);
      return source ? resolver.paramsOf?.(source) : undefined;
    },
    // A parameter the file stopped declaring is not a port, and its value is not an input.
    codeDroppedParams: (node) => {
      const source = codeSource(node);
      return source ? resolver.droppedParamsOf?.(source) : undefined;
    },
    rasterPreview,
    audioToWaveform: (v) => (Array.isArray(v) ? (v as number[]) : undefined),
    runNode,
  });
}

/** Historical self-contained sample, retained for stories/tests. It is deliberately not used by the
 *  consumer route anymore; `/app/node-graph/<node…>` opens a Drive-backed document via the function
 *  below — the app home never renders an editor over a synthesized graph. */
export function createDemoBinding(labels: DemoGraphLabels, gen?: DemoGenOptions): NodeGraphBinding {
  return createBinding(labels, gen);
}

/** A live binding over a saved standalone graph. Mutations notify `onChange`, allowing the route to
 *  autosave the exact universal OpGraph envelope back to its Drive file. */
export function createNodeGraphBinding(options: NodeGraphDocumentOptions): NodeGraphBinding {
  return createBinding(options.labels, options, options);
}
