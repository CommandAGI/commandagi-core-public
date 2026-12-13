// The creative-model registry CONTRACT — the shape an editor honors so the host can hand it the
// platform registry (`@commandagi/core` `GEN_MODELS`) as data. The DATA + full catalog live in core
// (worker + web + agents read it); editors depend only on this foundation, never on core. These shapes
// intentionally match core's `GenModel`/`GenInput` so `GEN_MODELS` passes straight through structurally.
// See docs/agents/GENERATIVE_MODELS.md.

export type GenInputType =
  | "prompt"
  | "image"
  | "meshRender"
  | "mesh"
  | "video"
  | "audio"
  | "enum"
  | "number"
  | "toggle"
  | "seed";

export interface GenInputSpec {
  key: string;
  label: string;
  type: GenInputType;
  required?: boolean;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  help?: string;
}

export interface GenModelSpec {
  id: string;
  label: string;
  short?: string;
  task: string;
  category: string;
  desc: string;
  inputs: GenInputSpec[];
  output: string;
  commercialOk: boolean;
  defaultForTask?: boolean;
}

/** Models serving a task, default(s) first. */
export function genModelsForTask(models: readonly GenModelSpec[], task: string): GenModelSpec[] {
  return models
    .filter((m) => m.task === task)
    .sort((a, b) => Number(!!b.defaultForTask) - Number(!!a.defaultForTask));
}

/** Whether any registered model serves a task (drives whether a menu item is enabled). */
export function hasModelForTask(
  models: readonly GenModelSpec[] | undefined,
  task: string,
): boolean {
  return !!models?.some((m) => m.task === task);
}

// ── GenNode: a generative model AS a live op-graph node ────────────────────────────────────────────
// A generative model projects into the universal op-graph as a runnable node: wireable input pins
// (image/mesh/video/audio), scalar params (prompt/enum/number), and one typed output. Running it is an
// async model call (outside the pure `evaluate`) that bakes the output ref into the node — see
// docs/agents/GENERATIVE_MODELS.md and the shared node editor's `runnable` affordance.

import type { OpDef, OpRegistry } from "./graph/registry.js";
import { literalOf, literals, wireOf, type GraphNode, type OpGraph, type Port } from "./graph/types.js";

/** `gen:<modelId>` — the op-graph node `type` for a generative model. */
export const GEN_NODE_PREFIX = "gen:";
export function genNodeType(modelId: string): string {
  return GEN_NODE_PREFIX + modelId;
}
export function genNodeModelId(type: string): string | null {
  return type.startsWith(GEN_NODE_PREFIX) ? type.slice(GEN_NODE_PREFIX.length) : null;
}
/**
 * Node param key holding the ONE record of a generated node's output: where the bytes landed and, when
 * the run supplied them, which model made them from which inputs.
 *
 * It lives in `params` and not `meta` deliberately. `meta` is documented as never affecting the
 * result; this record decides whether the pinned bytes still describe this node.
 */
export const GEN_NODE_PROVENANCE_KEY = "__genProvenance";

/**
 * What a document records about one generative run.
 *
 * Structurally identical to `GenerativeProvenance` in `@commandagi/2d-core/operators/generative`,
 * and declared here rather than imported for the same reason `GenModelSpec` restates core's
 * `GenModel`: this package is the editor-facing foundation and depends on neither, so the record
 * passes straight through. The substrate owns the RULE (when a model may run); this owns the SLOT.
 */
export interface GenProvenanceRecord {
  /** The SEMANTIC operator — `inpaint`, not a vendor's endpoint name. */
  operator: string;
  implementation: string;
  implementationVersion: string;
  /** Scheme-prefixed model identity: `replicate:owner/slug:hex`, `fal:owner/slug`. */
  artifactDigest: string;
  /** Whether that identity genuinely pins the artifact, or names something the vendor can change. */
  artifactImmutable: boolean;
  /** Digest of the input the model saw, so "the inputs moved" is decidable. */
  inputDigest: string;
  /** Digest of the authored params, seed included. */
  paramsDigest: string;
  output: { locator: string; digest: string };
  producedAt: string;
}

/**
 * The record a node holds: the output's locator always, the provenance fields when the run returned
 * them. A run that returned only a file still records where its bytes are, in the same slot.
 */
export type GenNodeRecord = Partial<Omit<GenProvenanceRecord, "output">> & {
  output: { locator: string; digest?: string };
};

/** The record for a run that returned a Drive file and no provenance. */
export function genOutputRecord(fileId: string): GenNodeRecord {
  return { output: { locator: `drive:${fileId}` } };
}

/** The record pinned on a node, or null when the node has never run (or holds no readable record). */
export function genNodeRecord(node: GraphNode): GenNodeRecord | null {
  const v = literals(node)[GEN_NODE_PROVENANCE_KEY] as { output?: { locator?: unknown } } | undefined;
  return v && typeof v === "object" && typeof v.output?.locator === "string"
    ? (v as GenNodeRecord)
    : null;
}

/** The full provenance pinned on a node, or null when its run did not supply one. */
export function genNodeProvenance(node: GraphNode): GenProvenanceRecord | null {
  const r = genNodeRecord(node);
  return r && typeof r.inputDigest === "string" && typeof r.paramsDigest === "string"
    ? (r as GenProvenanceRecord)
    : null;
}

/**
 * The baked output's Drive fileId. `drive:` is the only store a document-side reader resolves; a
 * locator naming another store is not stripped and handed to the Drive endpoint.
 */
export function genNodeOutputFileId(node: GraphNode): string | null {
  const locator = genNodeRecord(node)?.output.locator;
  return locator?.startsWith("drive:") && locator.length > "drive:".length
    ? locator.slice("drive:".length)
    : null;
}

/**
 * A graph read from a file: a gen node that holds its output as the bare `__genOut` fileId (the shape
 * before the record) holds it as the record instead, so the file's next save writes one shape.
 */
export function adoptGenOutputs(graph: OpGraph): void {
  for (const node of Object.values(graph.nodes)) {
    if (!node || !genNodeModelId(node.type) || !node.inputs) continue;
    const inputs = node.inputs as Record<string, unknown>;
    const bare = inputs.__genOut;
    if (bare === undefined) continue;
    delete inputs.__genOut;
    if (typeof bare === "string" && bare && !genNodeRecord(node))
      inputs[GEN_NODE_PROVENANCE_KEY] = genOutputRecord(bare);
  }
}

/**
 * Is the pinned result still a description of THIS node?
 *
 * The caller supplies the digests, because computing them means evaluating the node's inputs, which
 * only the domain can do. A node with no provenance is `"unpinned"` rather than stale: it may be
 * perfectly current, and there is simply no way to tell — which is a different thing to say to an
 * author than "this is out of date".
 */
export function genNodeFreshness(
  node: GraphNode,
  current: { inputDigest: string; paramsDigest: string },
): "current" | "stale" | "unpinned" {
  const p = genNodeProvenance(node);
  if (!p) return "unpinned";
  return p.inputDigest === current.inputDigest && p.paramsDigest === current.paramsDigest
    ? "current"
    : "stale";
}

/** Which declared input types become WIREABLE input pins (vs. scalar param widgets). */
const PIN_INPUT_TYPES = new Set<GenInputType>(["image", "mesh", "meshRender", "video", "audio"]);
const INPUT_PORT_TYPE: Record<string, string> = {
  image: "raster2d",
  meshRender: "raster2d",
  mesh: "mesh",
  video: "frames",
  audio: "audio",
};
/** GenModel `output` → op-graph output PortType (shape-encoded by the renderer). */
const OUTPUT_PORT_TYPE: Record<string, string> = {
  gaussianSplat: "reality",
  meshBody: "mesh",
  pointCloud: "reality",
  image: "raster2d",
  video: "frames",
  audio: "audio",
  map: "raster2d",
  text: "text",
};

/** A scalar input's seed value so a widget renders on the node (text/select→string, number→number, toggle→bool). */
function scalarDefault(i: GenInputSpec): string | number | boolean | undefined {
  if (i.default !== undefined) return i.default;
  switch (i.type) {
    case "prompt":
      return "";
    case "enum":
      return i.options?.[0]?.value ?? "";
    case "number":
      return i.min ?? 0;
    case "toggle":
      return false;
    default:
      return undefined; // seed → optional, no widget
  }
}

/**
 * Turn the creative-model registry into op-graph node defs — one runnable node per model. Wireable
 * inputs (image/mesh/video/audio) become input pins; scalars (prompt/enum/number/toggle) become params
 * (rendered as widgets); the output is one typed pin. `evaluate` is a pure passthrough of the baked
 * output ref (the async Run writes it). Merge these into any editor's `OpRegistry` to make every model a
 * node there; the domain supplies the async runner (see the shared node editor's `runNode`).
 */
export function genNodeOpDefs(models: readonly GenModelSpec[]): OpDef[] {
  return models.map((m) => {
    const inputs: Port[] = m.inputs
      .filter((i) => PIN_INPUT_TYPES.has(i.type))
      .map((i) => ({ id: i.key, name: i.label, type: INPUT_PORT_TYPE[i.type] ?? "any" }));
    const outputs: Port[] = [
      { id: "out", name: m.short ?? "Output", type: OUTPUT_PORT_TYPE[m.output] ?? "any" },
    ];
    const defaults: Record<string, unknown> = { modelId: m.id };
    for (const i of m.inputs) {
      if (PIN_INPUT_TYPES.has(i.type)) continue;
      const d = scalarDefault(i);
      if (d !== undefined) defaults[i.key] = d;
    }
    return {
      type: genNodeType(m.id),
      category: "Generate",
      inputs,
      outputs,
      runnable: true,
      defaultInputs: () => ({ ...defaults }),
      // Reopening returns the BAKED output and runs nothing — the rule the substrate enforces for
      // an operator, expressed here as the node's evaluation.
      evaluate: (node) => ({ out: genNodeOutputFileId(node) ?? undefined }),
    } satisfies OpDef;
  });
}

/** Base64 data-URI of an ArrayBuffer (default `image/png`) — how a generated Drive file is handed to a
 *  provider as a wired GenNode input. */
export function bytesToDataUri(buf: ArrayBuffer, mime = "image/png"): string {
  const u8 = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000)
    bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/**
 * Assemble the `runGenModel` inputs for a GenNode — the ONE input-resolution path every editor's `runNode`
 * shares. For each declared input:
 *   • scalar params (prompt/enum/number/seed) pass straight through (minus `modelId` / the baked-output key);
 *   • a WIRED media pin resolves its upstream output → a base64 data URI:
 *       – an upstream GEN node → read its baked Drive fileId (`readFileBytes`);
 *       – an upstream NATIVE editor node → `encodeNative(nodeId, port)` (the domain evaluates + encodes its
 *         value: a Draw raster → PNG, a Video clip → its media bytes, a 3D mesh → GLB);
 *   • an UNCONNECTED media pin uses the node's inline-uploaded file (a data URI stored in the pin param).
 * Only the LANDING of the result differs per domain; this resolution is uniform.
 */
export async function resolveGenNodeInputs(
  node: GraphNode,
  graph: OpGraph,
  registry: OpRegistry,
  readFileBytes: (fileId: string) => Promise<ArrayBuffer | null>,
  encodeNative?: (nodeId: string, port: string) => Promise<string | null>,
): Promise<Record<string, unknown>> {
  const inputs: Record<string, unknown> = {};
  const def = registry.get(node.type);
  const pinIds = new Set((def?.inputs ?? []).map((p) => p.id));
  // Scalar params (not the model id, the baked output, or a pin-keyed value — pins are handled below).
  for (const [k, v] of Object.entries(literals(node)))
    if (
      k !== "modelId" &&
      k !== GEN_NODE_PROVENANCE_KEY &&
      !pinIds.has(k)
    )
      inputs[k] = v;
  // Media input pins.
  for (const port of def?.inputs ?? []) {
    const up = wireOf(node, port.id);
    if (up) {
      const upNode = graph.nodes[up.node];
      const fid = upNode ? genNodeOutputFileId(upNode) : null;
      if (fid) {
        const bytes = await readFileBytes(fid);
        if (bytes) inputs[port.id] = bytesToDataUri(bytes);
      } else if (encodeNative) {
        const uri = await encodeNative(up.node, up.port);
        if (uri) inputs[port.id] = uri;
      }
    } else {
      // Unconnected → the inline-uploaded file (a data URI / URL stored in the pin param).
      const inline = literalOf(node, port.id);
      if (typeof inline === "string" && inline) inputs[port.id] = inline;
    }
  }
  return inputs;
}

/** The modelId a GenNode runs (from its params), or null if the node isn't a GenNode. */
export function genNodeModelIdOf(node: GraphNode): string | null {
  const id = literals(node).modelId;
  return typeof id === "string" ? id : genNodeModelId(node.type);
}

/** Models whose `output` is one of `kinds` — so each editor merges only the gen nodes it can LAND
 *  natively (Draw→image, Music→audio, Video→video/image, 3D→gaussianSplat/meshBody/pointCloud). */
export function genModelsForOutputs(
  models: readonly GenModelSpec[],
  kinds: readonly string[],
): GenModelSpec[] {
  const set = new Set(kinds);
  return models.filter((m) => set.has(m.output));
}

/** Merge the GenNodes for `models` (optionally filtered to `outputs`) into an editor's registry. Returns
 *  the same registry for chaining. Idempotent per type (register replaces). */
export function registerGenNodes(
  registry: OpRegistry,
  models: readonly GenModelSpec[],
  outputs?: readonly string[],
): OpRegistry {
  const chosen = outputs ? genModelsForOutputs(models, outputs) : models;
  for (const def of genNodeOpDefs(chosen)) registry.register(def as OpDef<never>);
  return registry;
}
