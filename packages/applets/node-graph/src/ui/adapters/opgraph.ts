// The GENERIC adapter — maps the UNIVERSAL op-graph (`@commandagi/document/graph`) into the shared
// node-editor view model (`../types`). This is the HEART: Draw, Music, and the demo are all thin wrappers
// over `makeOpGraphBinding`. The renderer never sees an `OpGraph`; it only ever speaks `NGGraph` +
// `NodeGraphBinding`. Every mutation here is a pure `OpGraph → OpGraph` edit routed through the caller's
// `mutate` (which owns undo/redo), and `preview` reads an evaluated port value and shapes it per port TYPE.

import {
  addNode as addNodeGraph,
  connect as connectGraph,
  disconnect as disconnectGraph,
  moveNode as moveNodeGraph,
  nextNodeId,
  removeNode as removeNodeGraph,
  setDisabled as setDisabledGraph,
  setOutput as setOutputGraph,
  setLiterals as setLiteralsGraph,
  isWire,
  literals,
  wireOf,
  wiresOf,
  CODE_OP,
  codeParamPorts,
  pruneCodeInputs,
  type CodeParam,
  type GraphNode,
  type OpGraph,
} from "@commandagi/document/graph";
// ORDERED VARIADIC PORTS — the model is `@commandagi/document/graph/variadic.ts`; this adapter is the
// only thing in the dock that knows it exists. Everything downstream (the node box, the count control)
// reads the domain-neutral `NGVariadicSet` this file derives.
import {
  appendChannel as appendWiredChannel,
  connectVariadic,
  disconnectVariadic,
  expandedInputs,
  moveVariadicBinding,
  parseVariadicPortId,
  removeVariadicPort,
  setVariadicCount,
  variadicCount,
  variadicDefaultInputs,
  variadicMax,
  variadicMin,
  variadicPortId,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import { defaultInputsOf, type OpDef, type OpRegistry } from "@commandagi/document/graph/registry";
import type { GraphProjection } from "../graphEditability";
import type {
  NGCarried,
  NGGraph,
  NGNode,
  NGNodeTypeDef,
  NGPreview,
  NGSocket,
  NGSocketRef,
  NGVariadicSet,
  NGWidget,
  NodeGraphBinding,
} from "../types";
import { prettify } from "../addMenuTree";
import { readCaseRows } from "../caseTable";
import { specFor, syncCaseTables, wiredInto, type NGCaseTableSpec } from "./caseSync";
import {
  graphAtPath,
  inferContainment,
  innerGraphOf,
  mutateAtPath,
  wrapSelection,
  type NGContainment,
} from "./containment";

// ─── The minimal store shape both editor stores satisfy ─────────────────────────────────────────────
// (Draw's `DrawStore` and Music's `{ graph, mutate }` surface both structurally match this — neither
// exposes a `subscribe`, so the hook wrappers bridge change notification via an effect on `graph`.)
export interface OpGraphStore {
  graph: OpGraph;
  mutate: (fn: (g: OpGraph) => OpGraph, opts?: { coalesce?: string }) => void;
}

/** An evaluated graph: per node, its outputs keyed by output-port id (the shape `evaluateGraph().outputs`
 *  returns). Passing it to {@link opGraphToView} surfaces per-node errors + lets previews read live values. */
export type EvalOutputs = Record<string, Record<string, unknown>>;

// ─── param → widget inference ───────────────────────────────────────────────────────────────────────

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** Infer an inline widget for a scalar param value (number/boolean/string); complex values get no widget. */
function inferWidget(
  key: string,
  value: unknown,
  options?: { value: string; label: string }[],
): NGWidget | null {
  // An ENUMERATED param is a dropdown, never a free-text field. The registry owns the option set, so the
  // widget cannot offer a value the node's `evaluate` would reject.
  if (options && options.length) {
    return { kind: "select", key, value: String(value ?? options[0]!.value), options, label: key };
  }
  if (typeof value === "number" && Number.isFinite(value))
    return { kind: "number", key, value, label: key };
  if (typeof value === "boolean") return { kind: "toggle", key, value, label: key };
  if (typeof value === "string") {
    if (HEX.test(value)) return { kind: "color", key, value, label: key };
    return { kind: "text", key, value, label: key };
  }
  return null; // objects / arrays (notes, subpaths, points, specs) are not scalar widgets
}

// ─── view-model projection ──────────────────────────────────────────────────────────────────────────

/** A stable, reversible edge id encoding both endpoints (node ids are `[a-z0-9_]`, so `::`/`->` are safe). */
function edgeId(fromNode: string, fromPort: string, toNode: string, toPort: string): string {
  return `${fromNode}::${fromPort}->${toNode}::${toPort}`;
}
function parseEdgeId(
  id: string,
): { from: { node: string; port: string }; to: { node: string; port: string } } | null {
  const [f, t] = id.split("->");
  if (!f || !t) return null;
  const [fn, fp] = f.split("::");
  const [tn, tp] = t.split("::");
  if (!fn || !fp || !tn || !tp) return null;
  return { from: { node: fn, port: fp }, to: { node: tn, port: tp } };
}

/**
 * Map an {@link OpGraph} + its domain {@link OpRegistry} into the editor's {@link NGGraph}. Sockets come from
 * the registry `OpDef`; edges from each node's input bindings; layout from `meta.x`/`meta.y` (0/0 → the
 * renderer auto-lays-out); `muted` from `disabled`; `isOutput` from `graph.outputs`. Params become inline
 * widgets (on the matching unconnected input socket when the key names an input port, else in the node body).
 * `evalResult` (optional) supplies per-node errors.
 */
/** Port types a GenNode can accept as an uploaded file, mapped to the file picker's `accept`. */
const GEN_MEDIA_TYPES = new Set(["raster2d", "vector2d", "frames", "audio", "mesh", "reality"]);
/**
 * Lift a domain's "what leaves this node" description out of node `meta` into {@link NGCarried}, so a
 * hovered wire out of it can say what it carries even when the domain has no renderer for the type.
 *
 * The keys are the ones `packages/applets/3d-design/src/ui/model/stage-projection.ts` already writes from its bundle
 * summary — `members` (count), `representations` (a `level·kind` histogram) and `governed` (how many
 * of them this node's own solver governs). Nothing else in the pipeline reads them, so this is a
 * read-only lift: a domain that doesn't set them simply gets no `carries`, and the preview falls
 * through to describing the value's shape instead.
 */
function carriedFromMeta(meta: Record<string, unknown>): NGCarried | undefined {
  if (typeof meta.members !== "number" || !Number.isFinite(meta.members)) return undefined;
  const breakdown: Record<string, number> = {};
  if (
    meta.representations &&
    typeof meta.representations === "object" &&
    !Array.isArray(meta.representations)
  ) {
    for (const [k, v] of Object.entries(meta.representations as Record<string, unknown>)) {
      if (typeof v === "number" && v > 0) breakdown[k] = v;
    }
  }
  const governed = typeof meta.governed === "number" && meta.governed > 0 ? meta.governed : 0;
  return {
    count: meta.members,
    unit: "member",
    ...(Object.keys(breakdown).length ? { breakdown } : {}),
    ...(governed ? { extra: [{ label: "governed here", value: governed }] } : {}),
  };
}

/**
 * This node's ORDERED INPUT SETS as the editor sees them — the domain's declaration plus this node's
 * counts. The counts come from `variadicCount`, which THROWS on a document that states a nonsense one;
 * that throw is the model's, it is deliberate ("a document claiming 2^31 ports must fail at the read"),
 * and the panel boundary above this dock is where it lands. Nothing here substitutes a number for it.
 */
function variadicSetsOf<TCtx>(def: OpDef<TCtx> | undefined, node: GraphNode): NGVariadicSet[] {
  if (!def?.variadic?.length) return [];
  return def.variadic.map((set) => {
    const count = variadicCount(node, set);
    const ports: string[] = [];
    for (let i = 1; i <= count; i++) ports.push(variadicPortId(set.id, i));
    return {
      id: set.id,
      name: set.name,
      type: set.type,
      count,
      min: variadicMin(set),
      max: variadicMax(set),
      ports,
    };
  });
}

const GEN_ACCEPT: Record<string, string> = {
  raster2d: "image/*",
  vector2d: "image/*",
  frames: "video/*",
  audio: "audio/*",
  mesh: ".glb,.gltf,.ply,.obj,.stl",
  reality: ".glb,.gltf,.ply,.obj,.stl",
};

export function opGraphToView<TCtx = unknown>(
  graph: OpGraph,
  registry: OpRegistry<TCtx>,
  evalResult?: EvalOutputs,
  runningIds?: Set<string>,
  view?: {
    caseTables?: readonly NGCaseTableSpec[];
    /** The parameters a code node's file declared (its last run): shown as typed ports on the block. */
    codeParams?: (node: GraphNode) => Record<string, CodeParam> | undefined;
    /** The parameters a code node's file stopped declaring: not ports, and not inputs it runs with. */
    codeDroppedParams?: (node: GraphNode) => readonly string[] | undefined;
  },
): NGGraph {
  const nodes: NGNode[] = [];
  const edges: NGEdgeAcc = [];
  const outputSet = new Set(graph.outputs ?? []);
  const caseTables = view?.caseTables ?? [];

  // Titles first: a case row names an upstream BRANCH, and naming it by raw node id would make the one
  // table a person has to read the least legible thing on the canvas.
  const titleOf = new Map<string, string>();
  for (const node of Object.values(graph.nodes)) {
    titleOf.set(node.id, node.label ?? prettify(registry.get(node.type)?.type ?? node.type));
  }

  for (const node of Object.values(graph.nodes)) {
    const def = registry.get(node.type);

    // Fixed ports, then each ORDERED SET expanded and numbered — `expandedInputs` is the model's own
    // answer to "which ports does this node have", so the dock lays out exactly what the document says.
    // A def with no `variadic` returns `def.inputs` unchanged and nothing below this line does anything.
    const variadicSets = variadicSetsOf(def, node);
    const setById = new Map(variadicSets.map((s) => [s.id, s]));
    const portList = def ? expandedInputs(def, node) : [];
    const inputs: NGSocket[] = portList.map((p) => {
      const parsed = parseVariadicPortId(p.id);
      const set = parsed ? setById.get(parsed.set) : undefined;
      return {
        id: p.id,
        // A numbered port is labelled by its SET, once, and its number is carried structurally in
        // `ordinal` — the renderer draws that as the row's index. `variadicPorts` names the port "Track
        // 2"; printing that beside a "2" chip would say the same thing twice in a 216px node.
        name: set && parsed ? set.name : p.name,
        type: p.type,
        direction: "in" as const,
        ...(set && parsed ? { ordinal: parsed.index, set: set.id } : {}),
      };
    });
    // Every SETTING is a port too: it holds a literal (edited in its row's widget) or one wire. A setting
    // is shown as a socket when it is scalar (it has a widget) or when a wire already drives it.
    const lit = literals(node);
    const settingKeys = new Set<string>([
      ...Object.keys(def?.inputSpec ?? {}),
      ...Object.keys(defaultInputsOf(def)),
      ...Object.keys(lit),
    ]);
    for (const { port } of wiresOf(node)) if (!parseVariadicPortId(port)) settingKeys.add(port);
    // A CODE BLOCK's ports are its file's declared parameters (typed, with the file's defaults): an unset one runs
    // with the default, a literal written on the node or a wire overrides it (docs/formats.md § code nodes).
    // (After `source`, which shares its row with the block's output: the file is also the block's title.)
    const declaredParams = node.type === CODE_OP ? view?.codeParams?.(node) : undefined;
    const paramPorts = codeParamPorts(declaredParams);
    for (const p of paramPorts) settingKeys.delete(p.id);
    // A parameter the file stopped declaring is not a port: the value left on the node is not shown, and
    // evaluation does not pass it to the file (`codeInputsOf`). It leaves the node on its next edit.
    const droppedParams = node.type === CODE_OP ? view?.codeDroppedParams?.(node) : undefined;
    for (const key of droppedParams ?? []) settingKeys.delete(key);
    const paramSockets = paramPorts.map((p) => ({ id: p.id, name: p.unit ? `${p.label ?? p.id} (${p.unit})` : (p.label ?? p.id), type: p.type, direction: "in" as const, setting: true }));
    for (const key of settingKeys) {
      if (inputs.some((s) => s.id === key) || key.startsWith("__")) continue;
      const wired = isWire(node.inputs[key]);
      const value = lit[key] ?? (def?.inputSpec?.[key] as { default?: unknown } | undefined)?.default;
      if (!wired && !inferWidget(key, value, def?.inputOptions?.[key])) continue;
      inputs.push({ id: key, name: key, type: "any", direction: "in" as const, setting: true });
    }
    inputs.push(...paramSockets);
    const outputs: NGSocket[] = (def?.outputs ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      direction: "out" as const,
    }));

    // Edges: every wire a port holds is an edge from upstream.out → this.port.
    const inputPortIds = new Set(inputs.map((s) => s.id));
    for (const { port, wire: b } of wiresOf(node)) {
      edges.push({
        id: edgeId(b.node, b.port, node.id, port),
        from: { node: b.node, socket: b.port },
        to: { node: node.id, socket: port },
      });
    }

    // Literals → widgets. A literal on an UNWIRED socket renders on that socket's row; a setting with no
    // socket (not scalar) renders nothing here; a wired port shows its wire instead.
    const widgets: NGWidget[] = [];
    const socketWidgets: Record<string, NGWidget> = {};
    for (const key of inputPortIds) {
      if (isWire(node.inputs[key])) continue;
      const value = lit[key] ?? (def?.inputSpec?.[key] as { default?: unknown } | undefined)?.default;
      const w = inferWidget(key, value, def?.inputOptions?.[key]);
      if (w) socketWidgets[key] = w;
    }
    for (const p of paramPorts) {
      if (isWire(node.inputs[p.id])) continue;
      const w = inferWidget(p.id, lit[p.id] ?? p.default);
      if (!w) continue;
      const label = p.unit ? `${p.label ?? p.id} (${p.unit})` : (p.label ?? p.id);
      socketWidgets[p.id] =
        w.kind === "number"
          ? { ...w, label, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.step !== undefined ? { step: p.step } : {}) }
          : { ...w, label };
    }

    // GenNode media inputs: an UNCONNECTED image/mesh/video/audio pin gets an inline file-upload widget so
    // a generator node is self-contained (upload a source right on the node); a CONNECTED pin uses the wire.
    if (node.type.startsWith("gen:")) {
      for (const s of inputs) {
        if (!GEN_MEDIA_TYPES.has(s.type)) continue;
        if (wireOf(node, s.id)) {
          delete socketWidgets[s.id];
        } else {
          const v = lit[s.id];
          socketWidgets[s.id] = {
            kind: "file",
            key: s.id,
            value: typeof v === "string" ? v : undefined,
            accept: GEN_ACCEPT[s.type],
          };
        }
      }
    }

    // A CASE TABLE replaces whatever widget the raw param would have inferred (a list of records
    // infers none, so this is the only thing that can render it as anything but invisible).
    const caseSpec = specFor(caseTables, node.type);
    if (caseSpec) {
      const wired = wiredInto(graph, node.id, caseSpec.sourcePort);
      const titles: Record<string, string> = {};
      for (const id of wired) titles[id] = titleOf.get(id) ?? id;
      const port = def?.inputs.find((p) => p.id === caseSpec.sourcePort);
      widgets.push({
        kind: "cases",
        key: caseSpec.param,
        rows: readCaseRows(lit[caseSpec.param], caseSpec.keys),
        sourcePort: caseSpec.sourcePort,
        ...(port ? { sourceName: port.name } : {}),
        titles,
        label: caseSpec.param,
      });
    }

    const meta = (node.meta ?? {}) as Record<string, unknown>;
    const x = typeof meta.x === "number" ? meta.x : 0;
    const y = typeof meta.y === "number" ? meta.y : 0;
    const carries = carriedFromMeta(meta);
    // Does this node HOLD a graph? Purely structural — see `./containment.ts`. It is what makes the
    // node offer an enter affordance; nothing here knows why a domain would want one.
    const held = innerGraphOf(node);

    nodes.push({
      id: node.id,
      type: node.type,
      title: node.label ?? (def ? prettify(def.type) : prettify(node.type)),
      category: def?.category,
      x,
      y,
      inputs,
      outputs,
      ...(variadicSets.length ? { variadic: variadicSets } : {}),
      ...(widgets.length ? { widgets } : {}),
      ...(Object.keys(socketWidgets).length ? { socketWidgets } : {}),
      ...(node.disabled ? { muted: true } : {}),
      ...(outputSet.has(node.id) ? { isOutput: true } : {}),
      ...(meta.isViewer ? { isViewer: true } : {}),
      ...(carries ? { carries } : {}),
      ...(held ? { inner: { nodes: Object.keys(held.graph.nodes).length } } : {}),
      ...(meta.pinned ? { pinned: true } : {}),
      ...(typeof meta.collapsed === "boolean" ? { collapsed: meta.collapsed } : {}),
      ...(node.error ? { error: node.error } : {}),
      ...(def?.runnable ? { runnable: true } : {}),
      ...(runningIds?.has(node.id) ? { running: true } : {}),
    });
  }

  return { nodes, edges, ...(graph.outputs ? { outputs: [...graph.outputs] } : {}) };
}
type NGEdgeAcc = NGGraph["edges"];

// ─── preview helpers ────────────────────────────────────────────────────────────────────────────────

interface PortInfo {
  type: string;
  direction: "in" | "out";
}
function portInfo<TCtx>(
  registry: OpRegistry<TCtx>,
  node: GraphNode,
  socket: string,
): PortInfo | null {
  const def = registry.get(node.type);
  const out = def?.outputs.find((p) => p.id === socket);
  if (out) return { type: out.type, direction: "out" };
  const inp = def?.inputs.find((p) => p.id === socket);
  if (inp) return { type: inp.type, direction: "in" };
  const set = parseVariadicPortId(socket)?.set;
  const channel = set ? def?.variadic?.find((v) => v.id === set) : undefined;
  if (channel) return { type: channel.type, direction: "in" };
  if (socket in node.inputs) return { type: "any", direction: "in" };
  return null;
}

/** Resolve the live value on a socket from an evaluated graph. Output sockets read their own node's output;
 *  input sockets follow the first upstream binding. */
function resolveSocketValue(
  graph: OpGraph,
  evalOut: EvalOutputs,
  ref: NGSocketRef,
  info: PortInfo,
): unknown {
  if (info.direction === "out") return evalOut[ref.node]?.[ref.socket];
  const node = graph.nodes[ref.node];
  const b = wireOf(node, ref.socket);
  return b ? evalOut[b.node]?.[b.port] : undefined;
}

/** Coerce a value that carries `notes` (a music MidiSignal, or any note list) into an NGPreview midi payload. */
function toMidiPreview(value: unknown): NGPreview["midi"] | undefined {
  const notes = (value as { notes?: unknown } | null)?.notes;
  if (!Array.isArray(notes)) return undefined;
  let length = 0;
  const out = notes.map((n) => {
    const note = n as { pitch?: number; start?: number; at?: number; dur?: number };
    const start = typeof note.at === "number" ? note.at : (note.start ?? 0);
    const dur = note.dur ?? 0;
    length = Math.max(length, start + dur);
    return { pitch: note.pitch ?? 60, start, dur };
  });
  return { notes: out, length };
}

/**
 * Is this value a ROUTING DECISION — a statement about which nodes a decider switched on and off?
 *
 * Recognised by SHAPE, not by the port type it arrived on, so any domain that publishes the same fact
 * gets the same card. The alternative is a wire whose preview reads `fields 4 · keys node, on, off,
 * cases`, which is true and answers none of the question a person has while pointing at it.
 */
function asDecision(value: unknown): NGPreview["decision"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as { on?: unknown; off?: unknown; picked?: unknown; cases?: unknown };
  if (!Array.isArray(v.on) || !Array.isArray(v.off)) return undefined;
  const cases: { label: string; when: string; matched: boolean }[] = [];
  if (Array.isArray(v.cases)) {
    for (const raw of v.cases) {
      if (!raw || typeof raw !== "object") continue;
      const c = raw as { label?: unknown; when?: unknown; matched?: unknown };
      cases.push({
        label: typeof c.label === "string" ? c.label : String(c.when ?? ""),
        when: typeof c.when === "string" ? c.when : "",
        matched: c.matched === true,
      });
    }
  }
  return {
    ...(typeof v.picked === "string" ? { picked: v.picked } : {}),
    on: v.on.filter((x): x is string => typeof x === "string"),
    off: v.off.filter((x): x is string => typeof x === "string"),
    ...(cases.length ? { cases } : {}),
  };
}

/** Map a resolved port value to an {@link NGPreview}, keyed by the port TYPE. `imageTypes` are routed through
 *  `rasterPreview` (Draw treats both `raster2d` and `vector2d` as renderable images). */
function valueToPreview(
  type: string,
  value: unknown,
  opts: {
    imageTypes: Set<string>;
    rasterPreview?: (value: unknown) => string | undefined;
    audioToWaveform?: (value: unknown) => number[] | undefined;
  },
): NGPreview {
  // `evaluate` is SYNCHRONOUS, so an undefined port value is not "still loading" — it is a port that
  // produced nothing. Reporting it as loading spun a spinner forever; say it is absent instead.
  if (value === undefined) return { type, absent: true };
  if (opts.imageTypes.has(type)) return { type, raster: opts.rasterPreview?.(value) };
  switch (type) {
    case "audio": {
      const waveform =
        opts.audioToWaveform?.(value) ?? (Array.isArray(value) ? (value as number[]) : undefined);
      return waveform ? { type, waveform } : { type, json: value };
    }
    case "midi": {
      const midi = toMidiPreview(value);
      return midi ? { type, midi } : { type, json: value };
    }
    case "frames":
      return Array.isArray(value) ? { type, frames: value as string[] } : { type, json: value };
    case "number":
      return { type, number: typeof value === "number" ? value : Number(value) };
    default: {
      const decision = asDecision(value);
      return decision ? { type, decision } : { type, json: value };
    }
  }
}

// ─── the add-menu catalog ───────────────────────────────────────────────────────────────────────────

/**
 * The palette entries for a registry — the DEFAULT `NodeGraphBinding.nodeTypes()`.
 *
 * `category` is passed through EXACTLY as the domain declared it, including absent. It used to be
 * defaulted to `"other"`, which invented a grouping no domain asked for; `../addMenuTree.ts` needs the
 * truth instead, because a type with no declared category has an empty path and an empty path is the
 * root (see that file's header — an uncategorised type is a top-level row, not a bucket).
 *
 * Exported so a test can build a catalog from a REAL domain registry through the same path the editor
 * uses, rather than re-deriving one beside it and proving only that the test agrees with itself.
 */
export function registryCatalog<TCtx = unknown>(
  registry: OpRegistry<TCtx>,
  innerOnly: ReadonlySet<string> = new Set(),
): NGNodeTypeDef[] {
  return registry.list().map((def) => ({
    type: def.type,
    title: prettify(def.type),
    ...(def.category ? { category: def.category } : {}),
    ...(innerOnly.has(def.type) ? { scope: "inner" as const } : {}),
  }));
}

// ─── the binding factory (the heart) ────────────────────────────────────────────────────────────────

export interface MakeOpGraphBindingOptions<TCtx = unknown> {
  id: string;
  title?: string;
  /** Permission only — a document this viewer may not write. See {@link NodeGraphBinding.readOnly}. */
  readOnly?: boolean;
  /** Why it is read-only, in the domain's own words (the sentence the editor speaks on refusal). */
  readOnlyReason?: string;
  /** This graph is a projection of something else; what an edit costs. See `../graphEditability.ts`. */
  projection?: GraphProjection | null;
  getGraph(): OpGraph;
  registry: OpRegistry<TCtx>;
  /** The ONE write path — a pure `OpGraph → OpGraph` edit applied to the caller's store (which owns undo). */
  mutate(fn: (g: OpGraph) => OpGraph): void;
  /** Subscribe to store changes; the editor re-reads `getGraph()` on notify. Returns an unsubscribe. */
  subscribe(cb: () => void): () => void;
  /** Evaluate the graph for previews + per-node errors (the domain `evaluateGraph(...).outputs`). */
  evaluate?: (g: OpGraph) => EvalOutputs;
  /** Render a `raster2d`-family value to an image data URL (Draw's canvas render; the demo's procedural gen). */
  rasterPreview?: (value: unknown) => string | undefined;
  /** Port types (beyond `raster2d`) that should also be rendered as images via `rasterPreview` (Draw adds `vector2d`). */
  imageTypes?: string[];
  /** Summarize an `audio` value to a downsampled waveform (Music walks its render-tree; the demo returns samples). */
  audioToWaveform?: (value: unknown) => number[] | undefined;
  /** Node-type catalog for the add menu. Defaults to `registry.list()`. */
  nodeTypes?: () => NGNodeTypeDef[];
  /** Async runner for a `runnable` GenNode: the domain reads the node's model + inputs, calls its
   *  generative model, bakes the output ref into the node, and lands it (e.g. a 3D splat/mesh feature).
   *  The binding tracks a transient "running" flag around it (spinner + disabled Run). */
  runNode?: (node: GraphNode) => Promise<void>;
  /**
   * How this domain NESTS. Defaults to {@link inferContainment} over the registry — which derives it
   * from port topology and never from a type name, so a domain gets descent and wrapping for free by
   * declaring its boundary types honestly. Pass `null` to state that a domain does not nest even
   * though its registry looks like it might.
   */
  containment?: NGContainment | null;
  /** Params that are CASE TABLES (see `./caseSync.ts` — the one thing that cannot be inferred). */
  caseTables?: readonly NGCaseTableSpec[];
  /**
   * Per-node errors that are not in the graph (it is the document, and an error is not): a code node whose
   * file failed to run, or has not run yet. Shown on the node, never written.
   */
  nodeErrors?: () => Record<string, string>;
  /** The parameters a code node's file declared (its last run), shown as typed ports on its block. */
  codeParams?: (node: GraphNode) => Record<string, CodeParam> | undefined;
  /** The parameters a code node's file stopped declaring: not ports, and not inputs it runs with. */
  codeDroppedParams?: (node: GraphNode) => readonly string[] | undefined;
}

/** Build a {@link NodeGraphBinding} over the universal op-graph. Every method is implemented with the pure
 *  `mutate` helpers; `preview` evaluates + shapes the value by port type. Draw / Music / demo all wrap this. */
export function makeOpGraphBinding<TCtx = unknown>(
  opts: MakeOpGraphBindingOptions<TCtx>,
): NodeGraphBinding {
  const imageTypes = new Set(["raster2d", ...(opts.imageTypes ?? [])]);
  const caseTables = opts.caseTables ?? [];
  const containment =
    opts.containment === undefined ? inferContainment(opts.registry) : opts.containment;
  // Node types that only mean something inside a holder. Derived from the containment descriptor, so
  // "which types are boundaries" is stated once and the add menu inherits it.
  const innerOnly = new Set(containment ? [containment.entryType, containment.exitType] : []);

  // Transient run state for GenNodes — UI-local (not in the domain store's undo history). A local
  // listener set is fanned into `subscribe` so the editor re-reads `getGraph()` when a run starts/ends.
  const runningIds = new Set<string>();
  const runListeners = new Set<() => void>();
  const notifyRun = () => runListeners.forEach((cb) => cb());

  const defaultNodeTypes = (): NGNodeTypeDef[] => registryCatalog(opts.registry, innerOnly);

  const EMPTY: OpGraph = { id: "", nodes: {} };

  /**
   * THE BINDING AT A DEPTH. `path` is the chain of holding nodes from the document's own graph down to
   * the one being edited; `[]` is the document.
   *
   * Every level is built by this same function, so an inner graph is not a special mode — it is the
   * same binding over a different graph. The one thing that makes it safe is `mutateAtPath`: a
   * mutation at depth is rewritten into an ordinary mutation of the OUTER graph before it ever reaches
   * `opts.mutate`, so the host's store stays the single source of truth and its undo history sees one
   * stack of edits rather than one per level.
   */
  const bindingAt = (path: readonly string[]): NodeGraphBinding => {
    const readGraph = (): OpGraph => graphAtPath(opts.getGraph(), path) ?? EMPTY;
    // Every edit drops the inputs a code node's file no longer declares (`pruneCodeInputs`), so a value
    // the file dropped leaves the document at the first edit instead of staying on the node forever.
    const pruneCode = (g: OpGraph): OpGraph => {
      if (!opts.codeDroppedParams) return g;
      let changed = false;
      const nodes: Record<string, GraphNode> = { ...g.nodes };
      for (const [id, n] of Object.entries(nodes)) {
        if (n.type !== CODE_OP) continue;
        const pruned = pruneCodeInputs(n, opts.codeDroppedParams(n));
        if (pruned !== n) {
          nodes[id] = pruned;
          changed = true;
        }
      }
      return changed ? { ...g, nodes } : g;
    };
    const mutate = (fn: (g: OpGraph) => OpGraph) => opts.mutate((g) => pruneCode(mutateAtPath(g, path, fn)));
    const atRoot = path.length === 0;

    /**
     * The DEF's declaration of an ordered set on a node — the authority for every resize below.
     *
     * Named rather than inferred from the port id: a set the def does not declare is not a set, and
     * asking to resize one is a bug in the caller, not a shape to accommodate. So it throws, and the
     * editor speaks the sentence.
     */
    const setOrThrow = (nodeId: string, setId: string): VariadicPortSet => {
      const node = readGraph().nodes[nodeId];
      const set = node
        ? opts.registry.get(node.type)?.variadic?.find((s) => s.id === setId)
        : undefined;
      if (!set) throw new Error(`node "${nodeId}" has no ordered input set "${setId}"`);
      return set;
    };
    /** The set a concrete input port belongs to, or `null` when the port is an ordinary one. */
    const setOfPort = (
      nodeId: string,
      portId: string,
    ): { set: VariadicPortSet; index: number } | null => {
      const parsed = parseVariadicPortId(portId);
      if (!parsed) return null;
      const node = readGraph().nodes[nodeId];
      const set = node
        ? opts.registry.get(node.type)?.variadic?.find((s) => s.id === parsed.set)
        : undefined;
      return set ? { set, index: parsed.index } : null;
    };

    return {
      // Scoped so React keys and preview caches never confuse a node at one depth with the same id at
      // another (the same id CAN legitimately appear in a sibling subgraph).
      id: path.length ? `${opts.id}/${path.join("/")}` : opts.id,
      title: opts.title,
      readOnly: opts.readOnly,
      readOnlyReason: opts.readOnlyReason,
      projection: opts.projection,

      getGraph() {
        const g = readGraph();
        const errs = atRoot ? opts.nodeErrors?.() : undefined;
        const shown = errs && Object.keys(errs).length
          ? { ...g, nodes: Object.fromEntries(Object.entries(g.nodes).map(([id, n]) => [id, errs[id] ? { ...n, error: errs[id] } : n])) }
          : g;
        return opGraphToView(shown, opts.registry, undefined, runningIds, {
          caseTables,
          codeParams: opts.codeParams,
          codeDroppedParams: opts.codeDroppedParams,
        });
      },
      subscribe(cb) {
        const un = opts.subscribe(cb);
        runListeners.add(cb);
        return () => {
          un();
          runListeners.delete(cb);
        };
      },

      moveNodes(moves) {
        const all = [...moves];
        if (!all.length) return;
        mutate((g) => all.reduce((acc, [id, p]) => moveNodeGraph(acc, id, p.x, p.y), g));
      },
      connect(from, to) {
        // A NUMBERED port takes the model's own connect, which refuses an index the node does not have.
        // The generic one would happily write `tracks.9` onto a node with three ports — a binding no
        // reader of the document could account for, since the count says the port is not there.
        const numbered = setOfPort(to.node, to.socket);
        if (numbered) {
          mutate((g) =>
            syncCaseTables(
              connectVariadic(g, from.node, from.socket, to.node, numbered.set, numbered.index),
              caseTables,
            ),
          );
          return;
        }
        // A port holds ONE wire: a drop onto a wired port replaces it. The case table is reconciled in
        // the SAME mutation as the wire: one undo step, and never a frame in which the table and the
        // wires disagree (which the domain would refuse).
        mutate((g) =>
          syncCaseTables(connectGraph(g, from.node, from.socket, to.node, to.socket), caseTables),
        );
      },
      disconnect(id) {
        const parsed = parseEdgeId(id);
        if (!parsed) return;
        // Clearing a numbered port LEAVES THE PORT — its number is another port's meaning, so an unplug
        // must never renumber the stack. (`disconnectVariadic` writes an explicit empty; the generic
        // path would too, but only by accident of it writing `null` rather than deleting the key.)
        const numbered = setOfPort(parsed.to.node, parsed.to.port);
        if (numbered) {
          mutate((g) =>
            syncCaseTables(
              disconnectVariadic(g, parsed.to.node, numbered.set, numbered.index),
              caseTables,
            ),
          );
          return;
        }
        mutate((g) =>
          syncCaseTables(
            disconnectGraph(g, parsed.to.node, parsed.to.port, parsed.from),
            caseTables,
          ),
        );
      },
      setPortCount(nodeId, setId, count, opts2) {
        const set = setOrThrow(nodeId, setId);
        // No `catch`. A shrink over a wired port throws BY DESIGN, and the editor asked the question
        // (`../variadicPorts.ts`) before it got here — so a throw at this point means the UI and the
        // model disagreed, which the person must hear rather than have silently absorbed.
        mutate((g) => setVariadicCount(g, nodeId, set, count, opts2));
      },
      removePort(nodeId, setId, index, opts2) {
        const set = setOrThrow(nodeId, setId);
        mutate((g) => removeVariadicPort(g, nodeId, set, index, opts2));
      },
      movePortBinding(nodeId, setId, from, to) {
        const set = setOrThrow(nodeId, setId);
        mutate((g) => moveVariadicBinding(g, nodeId, set, from, to));
      },
      appendChannel(from, nodeId, setId) {
        const set = setOrThrow(nodeId, setId);
        // Grow and wire in ONE mutation, so undo takes back the gesture, not half of it.
        mutate((g) => syncCaseTables(appendWiredChannel(g, from.node, from.socket, nodeId, set), caseTables));
      },
      setParam(nodeId, key, value) {
        mutate((g) => setLiteralsGraph(g, nodeId, { [key]: value }));
      },
      addNode(type, x, y) {
        const def = opts.registry.get(type);
        // A node is born with its settings at their defaults, its data ports empty, and each channel set at
        // the count its DEF declares, every channel written down as an explicit empty.
        const inputs: GraphNode["inputs"] = defaultInputsOf(def);
        for (const p of def?.inputs ?? []) inputs[p.id] = null;
        Object.assign(inputs, variadicDefaultInputs(def?.variadic));
        // A readable id (`gradient_1`), because a graph in code writes it into the file as the node's key.
        const node: GraphNode = { id: nextNodeId(readGraph(), type), type, inputs, meta: { x, y } };
        mutate((g) => addNodeGraph(g, node));
      },
      removeNode(id) {
        // Removing a branch removes its wire, which removes its case row — same mutation, same undo.
        mutate((g) => syncCaseTables(removeNodeGraph(g, id), caseTables));
      },
      setMuted(id, muted) {
        mutate((g) => setDisabledGraph(g, id, muted));
      },
      setOutput(id, isOutput) {
        mutate((g) => setOutputGraph(g, id, isOutput));
      },

      nodeTypes() {
        const all = (opts.nodeTypes ?? defaultNodeTypes)();
        // Boundary types are offered only where they can mean anything. The domain still refuses one
        // placed illegally — this only keeps the palette from proposing it.
        return atRoot ? all.filter((t) => t.scope !== "inner") : all;
      },

      ...(containment
        ? {
            enter(nodeId: string) {
              return innerGraphOf(readGraph().nodes[nodeId]) ? bindingAt([...path, nodeId]) : null;
            },
            wrapNodes(ids: string[]) {
              // Computed BEFORE the store is touched, so a refusal leaves the document exactly as it
              // was and the editor has a sentence to show instead of a half-applied edit.
              const current = readGraph();
              // The holder and its boundaries get readable ids too: they are nodes of a graph that is code.
              const wrapped = wrapSelection(current, ids, {
                containment,
                registry: opts.registry,
                newId: (type) => nextNodeId(current, type),
              });
              mutate(() => wrapped);
            },
          }
        : {}),

      async runNode(id) {
        if (!opts.runNode || runningIds.has(id)) return;
        const node = readGraph().nodes[id];
        if (!node) return;
        runningIds.add(id);
        notifyRun();
        try {
          await opts.runNode(node);
        } catch (err) {
          console.error("[nodegraph] runNode failed", id, err);
        } finally {
          runningIds.delete(id);
          notifyRun();
        }
      },

      preview(ref) {
        const graph = readGraph();
        const node = graph.nodes[ref.node];
        if (!node) return { type: "any", error: "no node" };
        const info = portInfo(opts.registry, node, ref.socket);
        if (!info) return { type: "any", error: "no port" };
        // No evaluator means this domain never produces a value HERE — 3D is the case: it publishes its
        // graph for editing, not for evaluation, so its wires carry bundles the dock cannot compute.
        // Returning `loading: true` spun a spinner that could never resolve; an EMPTY payload lets
        // `wirePreview` fall through to the node's `carries` facts, which is the real answer.
        //
        // Inside a holder the same honesty is required for a different reason: a nested graph's values
        // only exist DURING its holder's evaluation (its boundary node reads what arrived at the
        // boundary, which nothing has supplied out of band). Evaluating it standalone would report the
        // boundary as broken — an error about the editor's own curiosity, not about the document.
        if (!opts.evaluate || !atRoot) return { type: info.type };
        let evalOut: EvalOutputs;
        try {
          evalOut = opts.evaluate(graph);
        } catch (err) {
          return { type: info.type, error: err instanceof Error ? err.message : String(err) };
        }
        const value = resolveSocketValue(graph, evalOut, ref, info);
        return valueToPreview(info.type, value, {
          imageTypes,
          rasterPreview: opts.rasterPreview,
          audioToWaveform: opts.audioToWaveform,
        });
      },
    };
  };

  return bindingAt([]);
}
