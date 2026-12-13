// ---------------------------------------------------------------------------
// The video NLE as an OP-GRAPH — the video NLE modelled on the universal op-graph substrate.
// ---------------------------------------------------------------------------
// The video editor's CANONICAL representation is an `OpGraph` (`../graph`): the
// timeline `Project` (tracks → clips → effects/transitions/composite → output)
// is a PROJECTION of it, and the Timeline / Preview / inspector UI keep reading
// and writing the SAME `Project` shape they always did — this module is the
// adapter behind that projection. Per graph/GRAPH.md the invariant is: the graph
// is the source of truth; the domain UI is a view over it.
//
// The mapping (see the GRAPH.md table row for Video):
//
//   source   — one node per imported MediaAsset (its metadata + a streaming ref
//              to the media bytes). Output port `media`, typed `"media"`: a
//              FINISHED WORK this document quotes, with an extent of its own and
//              no position in anything.
//   clip     — THE MEDIA→CLIP NODE. One node per Clip: it takes a `"media"` in
//              and emits a TIMED CLIP — the same work PLACED, carrying `start`,
//              `duration` and `inPoint` (a source in/out) in its params. Its
//              output port `frames` is therefore typed `"clip"`, not `"frames"`:
//              what travels the wire is a `ClipRender`, a placement, not pixels.
//   track    — one node per Track. Input port `clips` fans-in its clip nodes as
//              an UNORDERED set, because a clip knows when it is: the track op
//              sorts by (start, id) so the compiled result cannot depend on
//              binding order. Output ports `frames`/`audio`.
//   composite— the single terminal OUTPUT node (the program-out). Carries the
//              project-level settings/markers/master bus in params. Its tracks
//              arrive on an ORDERED VARIADIC SET (`tracks.1 … tracks.N`), because
//              a layer stack's order is NOT in the data — which track composites
//              over which is a bare decision, and a bare decision belongs on
//              numbered ports where a reader can see it. Output `frames`/`audio`.
//
// THE TWO COMBINERS ARE DIFFERENT ON PURPOSE, and the difference is the whole
// point of the `"clip"` port type: a timeline is order-agnostic because order is
// DERIVED FROM THE WIRE (each clip's start/end), while a layer stack is ordered
// because nothing on its wires can say what the order is. See
// `@commandagi/document/graph/variadic.ts`.
//
// Evaluation REUSES the existing render engine:
// the `composite` op's `evaluate` reconstructs the `Project` and delegates to
// `buildRenderPlan` (../video/render-plan) — we WRAP the compositor, we do not
// re-implement it. `projectToGraph` / `graphToProject` are exact inverses so the
// state layer can hold the graph as the source of truth while every existing
// mutation keeps operating on the `Project` view.
//
// Pure — no DOM, no WebGL/WebAudio, no Blob I/O (those stay in deployments/platform/cloudflare/web-app-worker).
// ---------------------------------------------------------------------------

import {
  literals,
  wire,
  wireOf,
  type GraphNode,
  type OpGraph,
  type PortBinding,
} from "@commandagi/document/graph/types";
import { createOpRegistry, type OpRegistry } from "@commandagi/document/graph/registry";
import { evaluateGraph, type EvalCache } from "@commandagi/document/graph/evaluate";
import {
  addNode,
  connect,
  disconnect,
  removeNode,
  setLiterals,
} from "@commandagi/document/graph/mutate";
import {
  appendChannel,
  channelValues,
  connectedBindings,
  orderedBindings,
  orderedValues,
  setVariadicBindings,
  settingsFrom,
  variadicInputs,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import {
  makeInstanceNode,
  evaluateInstance,
  instanceRef,
  instanceValues,
  bakeGraphInputs,
  type InstanceResolver,
  type PackageRef,
} from "@commandagi/document/graph";
import { NODE_ASSET_PARAM, type NodeAssetParam } from "@commandagi/document/package/nodes";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM, NO_TRANSITION } from "./types";
import type { Clip, MediaAsset, Marker, Project, ProjectSettings, Track, VideoArtboard } from "./types";
import type { AudioEffectInstance } from "./types";
import { createTrack, projectDuration, clipSourceTime } from "./project";
import { deepClone, uid } from "./utils";
import { projectTimebase, snapClipTimes } from "./timebase";
import { applyArtboard, normalizeOverrides } from "./artboards";
import type { Timebase } from "@commandagi/time";
import { buildRenderPlan, type RenderPlan, type RenderPlanOpts } from "./render-plan";

// ── Node type keys (the Video registry vocabulary) ──────────────────────────
export const VIDEO_OP = {
  source: "video.source",
  clip: "video.clip",
  track: "video.track",
  composite: "video.composite",
  /** A LIVE nested composition: references another `.vid.tsx` and renders its program-out frames. */
  instance: "video.instance",
} as const;

/** The stable id of the single terminal output (program-out) node. */
export const COMPOSITE_NODE_ID = "composite";

/**
 * The composite's LAYER STACK — an ORDERED variadic set, port 1 = front-most.
 *
 * A `.vid.tsx` composites its tracks top→bottom and nothing on those wires says which is which: a track is
 * a strand of clips, and being "above" another strand is a decision the author made and the document has
 * to carry. Numbering the ports is that decision, written down. A count picker on the node adds and
 * removes layers, and moving a wire between numbered ports is exactly what "bring this track forward" is.
 *
 * `min: 0` — a composition with no tracks is a legitimate empty document, and refusing to express it
 * would make "new project" a special case.
 */
/**
 * The port type of a composite's numbered layer slots: a strand of clips, positioned by DEPTH — the one
 * order here that is not in the data, so the channel number states it.
 */
export const PORT_LAYER = "layer";

export const TRACKS_PORTS: VariadicPortSet = {
  id: "tracks",
  name: "Track",
  // A LAYER, not a clip — and the difference is exactly what makes the numbering legitimate.
  //
  // What flows here is a whole STRAND (a `TrackRender`), and its position in the stack is DEPTH: which
  // strand composites over which. Depth is nowhere in the data, so numbering states it, which is right.
  // Labelling it `"clip"` would say the opposite — that these values know when they are.
  type: PORT_LAYER,
  min: 0,
  count: 0,
};

/**
 * A track's clip CHANNELS (`clips.1 … clips.N`). Read as a set: every clip carries its own start, so the
 * track orders them by time ({@link timelineOrder}), never by channel number.
 */
export const CLIPS_PORT = "clips";


/** The source-node id for a given media asset (deterministic ⇒ stable edges + round-trip). */
export function sourceNodeId(assetId: string): string {
  return `src_${assetId}`;
}

// ── Params carried on each node (opaque to the substrate; the ops read them) ──

/** `video.source` params: the imported media's serializable metadata (no live File/Blob). */
export interface SourceParams {
  asset: SerializableAsset;
  /** Where the media bytes live: a file by relative path, or a URL (never inside the document). */
  [NODE_ASSET_PARAM]?: NodeAssetParam;
}

/** Where a source node's media lives: its file on disk by relative path, else its URL. */
export function sourceAssetParam(asset: MediaAsset): NodeAssetParam {
  return asset.path
    ? { kind: "file", $file: asset.path }
    : { kind: "url", url: asset.url, streaming: true };
}

/** A MediaAsset minus the runtime-only `file` (Blob) — everything that persists. */
export type SerializableAsset = Omit<MediaAsset, "file">;

/** `video.composite` params: the project-level metadata that is NOT a per-track/clip node. */
export interface CompositeParams {
  id: string;
  name: string;
  settings: ProjectSettings;
  artboards?: VideoArtboard[];
  markers?: Marker[];
  masterEffects?: AudioEffectInstance[];
  createdAt: number;
  updatedAt: number;
}

/** `video.track` params: everything on a Track except its id + clips (those become nodes/edges). */
export type TrackParams = Omit<Track, "id" | "clips">;

/** `video.clip` params: everything on a Clip except its id + trackId (implicit in the graph shape). */
export type ClipParams = Omit<Clip, "id" | "trackId">;

// ── project → graph ─────────────────────────────────────────────────────────

/**
 * Project (+ its imported assets) → the canonical `OpGraph`. Exact inverse of {@link graphToProject}
 * for the project structure; assets become `source` nodes with a streaming ref to their media bytes.
 * The `assets` map is optional — passing `{}` yields a graph whose clips simply have no `source` edge
 * (their `assetId` still round-trips via clip params), so the project alone round-trips losslessly.
 */
export function projectToGraph(project: Project, assets: Record<string, MediaAsset> = {}): OpGraph {
  const nodes: Record<string, GraphNode> = {};
  // SNAP HERE TOO. This is the OTHER write path — a project becomes the graph its code declares through it — and
  // snapping only in the graph-native edit helpers left it open: a `Project` mutated by the store, or
  // imported from anywhere, was serialized exactly as handed over. A guard with a bypass is worse than
  // none, because the values that take the bypass are indistinguishable from the ones that did not.
  const tb = projectTimebase(project.settings);

  // source nodes — one per imported asset (media bin survives the round-trip).
  for (const asset of Object.values(assets)) {
    const { file: _file, ...serializable } = asset;
    const params: SourceParams = {
      asset: serializable,
      [NODE_ASSET_PARAM]: sourceAssetParam(asset),
    };
    nodes[sourceNodeId(asset.id)] = {
      id: sourceNodeId(asset.id),
      type: VIDEO_OP.source,
      label: asset.name,
      inputs: params as unknown as Record<string, unknown>,
    };
  }

  // track + clip nodes; the composite fans-in the tracks, each track fans-in its clips (order kept).
  const trackBindings: PortBinding[] = [];
  for (const track of project.tracks) {
    const { id: trackId, clips, ...trackRest } = track;
    const clipBindings: PortBinding[] = [];
    for (const rawClip of clips) {
      const clip = snapClipTimes(rawClip, tb);
      const { id: clipId, trackId: _t, ...clipRest } = clip;
      const hasSource = clip.assetId != null && nodes[sourceNodeId(clip.assetId)] != null;
      nodes[clipId] = {
        id: clipId,
        type: VIDEO_OP.clip,
        label: clip.name,
        inputs: {
          ...(clipRest as unknown as Record<string, unknown>),
          source: hasSource ? wire(sourceNodeId(clip.assetId!), "media") : null,
        },
      };
      clipBindings.push({ node: clipId, port: "frames" });
    }
    nodes[trackId] = {
      id: trackId,
      type: VIDEO_OP.track,
      label: track.name,
      inputs: {
        ...(trackRest as unknown as Record<string, unknown>),
        ...variadicInputs(CLIPS_PORT, clipBindings),
      },
    };
    trackBindings.push({ node: trackId, port: "frames" });
  }

  // composite (terminal output) — holds the project-level metadata.
  const compositeParams: CompositeParams = {
    id: project.id,
    name: project.name,
    settings: project.settings,
    ...(project.artboards?.length ? { artboards: project.artboards } : {}),
    ...(project.markers !== undefined ? { markers: project.markers } : {}),
    ...(project.masterEffects !== undefined ? { masterEffects: project.masterEffects } : {}),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  nodes[COMPOSITE_NODE_ID] = {
    id: COMPOSITE_NODE_ID,
    type: VIDEO_OP.composite,
    label: project.name,
    // The layer stack, as NUMBERED ports: `tracks.1` is the front-most track, and every slot is written
    // down (an empty one as an explicit `null`) so the composite's shape is readable off the node.
    inputs: {
      ...(compositeParams as unknown as Record<string, unknown>),
      ...variadicInputs(TRACKS_PORTS, trackBindings),
    },
  };

  return { id: project.id, nodes, outputs: [COMPOSITE_NODE_ID], meta: { kind: "video" } };
}

// ── graph → project ─────────────────────────────────────────────────────────

/**
 * The canonical `OpGraph` → the `Project` (+ reconstructed assets) the UI reads/writes. Exact inverse
 * of {@link projectToGraph} for the project structure. Assets are rebuilt from the `source` nodes
 * WITHOUT their live `file` (a Blob is re-hydrated from the container bytes / object URL on load), so
 * `graphToProject(projectToGraph(p))` gives back `p` (deep-equal) as its project.
 */
export function graphToProject(graph: OpGraph): {
  project: Project;
  assets: Record<string, MediaAsset>;
} {
  const composite = graph.nodes[COMPOSITE_NODE_ID] ?? findFirst(graph, VIDEO_OP.composite);
  if (!composite) throw new Error("video graph has no composite (output) node");
  const cp = literals(composite) as unknown as CompositeParams;

  const tracks: Track[] = [];
  // The layer stack, read off the NUMBERED ports in port order. An empty slot contributes no track —
  // the port stays, and the projection simply has one fewer layer, which is what an empty layer is.
  for (const tb of compositeTracks(composite)) {
    const trackNode = graph.nodes[tb.node];
    if (!trackNode || trackNode.type !== VIDEO_OP.track) continue;
    const tParams = literals(trackNode) as unknown as TrackParams;
    const clips: Clip[] = [];
    for (const cb of connectedBindings(trackNode, CLIPS_PORT)) {
      const clipNode = graph.nodes[cb.node];
      if (!clipNode || clipNode.type !== VIDEO_OP.clip) continue;
      const cParams = literals(clipNode) as unknown as ClipParams;
      clips.push({ id: clipNode.id, trackId: trackNode.id, ...cParams });
    }
    tracks.push({ id: trackNode.id, clips, ...tParams });
  }

  const project: Project = {
    id: cp.id,
    name: cp.name,
    settings: cp.settings,
    tracks,
    ...(cp.artboards?.length ? { artboards: cp.artboards } : {}),
    ...(cp.markers !== undefined ? { markers: cp.markers } : {}),
    ...(cp.masterEffects !== undefined ? { masterEffects: cp.masterEffects } : {}),
    createdAt: cp.createdAt,
    updatedAt: cp.updatedAt,
  };

  const assets: Record<string, MediaAsset> = {};
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.source) continue;
    const sp = literals(node) as unknown as SourceParams;
    if (sp.asset) assets[sp.asset.id] = normalizeAsset({ ...sp.asset });
  }

  return { project, assets };
}

/**
 * Re-hydrate an asset's runtime-typed fields after a persistence round-trip. `waveform` is a
 * `Float32Array` in the live model, but plain data (a node's literal) flattens it to a plain object
 * (`{"0":…,"1":…}`) with no `length`; restore the typed array so the projected `Project` deep-equals the
 * original. In the PURE in-memory path (no JSON), `waveform` is already a `Float32Array` — left untouched.
 */
function normalizeAsset(asset: MediaAsset): MediaAsset {
  const wf = asset.waveform as unknown;
  if (wf && !(wf instanceof Float32Array)) {
    asset.waveform = Float32Array.from(
      Array.isArray(wf) ? wf : Object.values(wf as Record<string, number>),
    );
  }
  return asset;
}

function findFirst(graph: OpGraph, type: string): GraphNode | undefined {
  for (const node of Object.values(graph.nodes)) if (node.type === type) return node;
  return undefined;
}

/** The composite's ordered track bindings, front-most first (its numbered channels, empties skipped). */
function compositeTracks(composite: GraphNode): PortBinding[] {
  return connectedBindings(composite, TRACKS_PORTS);
}

// ── Evaluation — the op registry that WRAPS the existing render engine ────────

/** The evaluation context threaded through the Video ops (render size/fps overrides for the plan). */
export interface VideoEvalCtx {
  opts?: RenderPlanOpts;
  /**
   * Synchronous resolver of LIVE nested compositions (the `video.instance` op reads this). Populated
   * async host-side by {@link prepareInstances} BEFORE eval; defaults to {@link EMPTY_INSTANCE_RESOLVER}
   * so pure/server eval and pre-load states don't crash (instance nodes render empty until loaded).
   */
  resolver?: InstanceResolver<VideoEvalCtx>;
  /**
   * The Video op registry itself — {@link evaluateInstance} evaluates a sub-video with the SAME
   * registry so nested precomps resolve. Defaults to the registry being evaluated when omitted.
   */
  registry?: OpRegistry<VideoEvalCtx>;
  /**
   * PREVIEW-ONLY: a sub-composition's hydrated media (live object URLs), keyed by asset id, carried on a
   * {@link ResolvedInstance}'s `ctx` so the browser preview can DRAW a nested comp's pixels. RenderPlan
   * eval is metadata-only and ignores this — it exists purely so the live compositor can resolve the sub's
   * media without re-fetching. Populated by the browser instance loader (see VideoEditor); absent headless.
   */
  subAssets?: Record<string, MediaAsset>;
  /** Which of the video's own artboards it is evaluated as (`<composition artboard>`, a render's `artboard`); absent:
   *  its own frame. */
  artboard?: string;
}

/** A resolver that never resolves anything — the safe default when no instances are pre-loaded. */
export const EMPTY_INSTANCE_RESOLVER: InstanceResolver<VideoEvalCtx> = { get: () => undefined };

/** A clip resolved by evaluation (its Clip data + the media descriptor pulled from its source edge). */
export interface ClipRender {
  clip: Clip;
  media?: SerializableAsset;
  /**
   * When the clip's `source` edge is a LIVE nested composition (a `video.instance` node), this holds the
   * sub's already-rendered {@link RenderPlan} (with the instance's overrides applied). The terminal
   * `composite` op threads it into {@link buildRenderPlan} so the nested comp composites into the parent
   * plan as a `precomp` segment at the clip's position/in-out. `undefined` for a plain asset-backed clip.
   */
  precomp?: RenderPlan;
}

/** Structural test: is a resolved `source` value a nested-composition {@link RenderPlan} (vs a media asset)? */
function isRenderPlan(v: unknown): v is RenderPlan {
  return (
    !!v &&
    typeof v === "object" &&
    Array.isArray((v as RenderPlan).segments) &&
    typeof (v as RenderPlan).durationMs === "number"
  );
}

/** A track resolved by evaluation (its Track data + the clip renders it composites, timeline order). */
export interface TrackRender {
  track: Track;
  clips: ClipRender[];
}

/**
 * Build the Video op registry. Each op's `evaluate` rebuilds the structural sub-result its downstream
 * needs; the terminal `video.composite` op reconstructs the `Project` and delegates to the pure
 * {@link buildRenderPlan} render engine — i.e. the graph's terminal output IS a `RenderPlan`, produced
 * by WRAPPING the existing compositor rather than duplicating it.
 */
export function createVideoOpRegistry(): OpRegistry<VideoEvalCtx> {
  const reg = createOpRegistry<VideoEvalCtx>();

  reg.register({
    type: VIDEO_OP.source,
    category: "source",
    inputs: [],
    // `"media"`, not `"frames"`: this emits a FINISHED WORK's descriptor — a name, an intrinsic duration,
    // dimensions and a streaming ref. It has an extent of its own and no position in anything, and calling
    // it frames was the label that made a timeline look like a render pipeline.
    outputs: [{ id: "media", name: "Media", type: "media" }],
    evaluate(node, inputs) {
      const sp = inputs as unknown as SourceParams;
      return { media: sp.asset };
    },
  });

  // THE MEDIA→CLIP NODE. Media in, a TIMED CLIP out: the node's params carry `start` (where on the
  // timeline), `duration` (how long) and `inPoint` (where in the source it begins) — the one
  // representation of trimming this domain has, and the reason no second one is introduced here. Because
  // that placement travels ON THE WIRE, everything downstream can recover the order from the values, which
  // is what makes the track's clip channels order-agnostic below.
  reg.register({
    type: VIDEO_OP.clip,
    category: "clip",
    inputs: [{ id: "source", name: "Source", type: "media" }],
    outputs: [
      { id: "frames", name: "Clip", type: "clip" },
      { id: "audio", name: "Audio", type: "clip" },
    ],
    evaluate(node, resolved) {
      // The `source` edge is EITHER a media descriptor (a `video.source` node) OR the program-out
      // RenderPlan of a live nested composition (a `video.instance` node). Route each to its own field so
      // the composite op can composite a nested comp as a `precomp` segment.
      const src = resolved.source;
      const render: ClipRender = isRenderPlan(src)
        ? { clip: nodeToClip(node, resolved), precomp: src }
        : { clip: nodeToClip(node, resolved), media: src as SerializableAsset | undefined };
      return { frames: render, audio: render };
    },
  });

  // THE ORDER-AGNOSTIC COMBINER. Its `clips` channels are read as a SET: every value arriving on them is a
  // timed clip, so the sequence is DERIVED — by `timelineOrder` below — from each clip's own start and end
  // rather than from which channel it sits on. Rewire the same clips in any order and the compiled result
  // is byte-identical, which is asserted directly in graph.test.ts.
  reg.register({
    type: VIDEO_OP.track,
    category: "composite",
    inputs: [],
    variadic: [{ id: CLIPS_PORT, name: "Clip", type: "clip" }],
    outputs: [
      { id: "frames", name: "Frames", type: "frames" },
      { id: "audio", name: "Audio", type: "audio" },
    ],
    evaluate(node, resolved) {
      const clipRenders = timelineOrder(
        channelValues(node, CLIPS_PORT, resolved).filter(
          (c): c is ClipRender => !!c && typeof c === "object" && "clip" in (c as object),
        ),
      );
      const track = nodeToTrack(
        node,
        resolved,
        clipRenders.map((c) => c.clip),
      );
      const render: TrackRender = { track, clips: clipRenders };
      return { frames: render, audio: render };
    },
  });

  // THE ORDERED COMBINER. Its tracks arrive on NUMBERED ports (`tracks.1` = front-most) because a layer
  // stack's order is the one thing here that is NOT on the wire: a track is a strand, and being above
  // another strand is a bare authorial decision. An empty port contributes nothing and keeps its number.
  reg.register({
    type: VIDEO_OP.composite,
    category: "output",
    inputs: [],
    variadic: [TRACKS_PORTS],
    outputs: [
      { id: "frames", name: "Program", type: "frames" },
      { id: "audio", name: "Master", type: "audio" },
    ],
    evaluate(node, resolved, ctx) {
      const trackRenders = orderedValues(node, TRACKS_PORTS, resolved).filter(
        (t): t is TrackRender => !!t && typeof t === "object" && "track" in (t as object),
      );
      // As the artboard it is evaluated as shows it (artboards.ts): its size, and each clip with that artboard's overrides.
      const project = applyArtboard(
        compositeToProject(
          resolved,
          trackRenders.map((t) => t.track),
        ),
        ctx?.artboard,
      );
      // Collect the recursively-rendered sub plan for every instance-sourced (nested-composition) clip so
      // the reduced plan can composite each as a `precomp` segment at its clip position. Keyed by clip id.
      const precomps: Record<string, RenderPlan> = {};
      for (const tr of trackRenders)
        for (const cr of tr.clips) if (cr.precomp) precomps[cr.clip.id] = cr.precomp;
      // WRAP the existing render engine: the program-out is the pure RenderPlan (nested comps included).
      const plan = buildRenderPlan(project, ctx?.opts ?? {}, precomps);
      return { frames: plan, audio: plan.audio, plan, project };
    },
  });

  // LIVE nested composition (the ExternalPartRef analog): no inputs; its `frames` output is the
  // referenced sub-video's program-out, evaluated from the sub's OWN loaded document (its media blobs
  // stay intact — nothing is copied into the host). The ref and the sub's input values are the node's ports;
  // `evaluateInstance` resolves the ref (sync), hands the sub those inputs, and evaluates it with
  // THIS registry. Renders empty (undefined frames) until the resolver has loaded the ref.
  reg.register({
    type: VIDEO_OP.instance,
    category: "source",
    inputs: [],
    outputs: [{ id: "frames", name: "Frames", type: "frames" }],
    evaluate(node, resolved, ctx) {
      const resolver = ctx?.resolver ?? EMPTY_INSTANCE_RESOLVER;
      const registry = ctx?.registry ?? reg;
      // The other video is evaluated as the artboard its ref names, else as its own frame: never as this one's.
      const artboard = instanceRef(node)?.artboard;
      const shown: InstanceResolver<VideoEvalCtx> = {
        get: (ref, values) => {
          const hit = resolver.get(ref, values);
          return hit && { ...hit, ctx: { ...(hit.ctx ?? ctx ?? {}), artboard } };
        },
      };
      return evaluateInstance(node, resolved, { resolver: shown, registry, ctx: { ...(ctx ?? {}), artboard }, outputPort: "frames" });
    },
  });

  return reg;
}

/**
 * THE DERIVATION THAT MAKES THE CLIP CHANNELS ORDER-AGNOSTIC: a strand of timed clips in TIME order.
 *
 * Sorted by `start`, then by `inPoint` (two clips beginning together are still two different quotes of
 * their sources), then by clip id. The last key is not decoration — a total order is what makes the
 * result independent of the order the bindings happened to arrive in, and a sort with ties left to the
 * input order would leave exactly the hidden dependence this port type exists to remove.
 */
export function timelineOrder(clips: readonly ClipRender[]): ClipRender[] {
  return [...clips].sort(
    (a, b) =>
      a.clip.start - b.clip.start ||
      (a.clip.inPoint ?? 0) - (b.clip.inPoint ?? 0) ||
      (a.clip.id < b.clip.id ? -1 : a.clip.id > b.clip.id ? 1 : 0),
  );
}

function nodeToClip(node: GraphNode, inputs: Record<string, unknown>): Clip {
  const cp = settingsFrom(inputs, ["source"]) as unknown as ClipParams;
  // trackId is filled by the track that owns this clip; evaluation only needs a well-formed Clip.
  return { id: node.id, trackId: "", ...cp };
}

function nodeToTrack(node: GraphNode, inputs: Record<string, unknown>, clips: Clip[]): Track {
  const tp = settingsFrom(inputs, [CLIPS_PORT]) as unknown as TrackParams;
  const track: Track = { id: node.id, clips, ...tp };
  for (const c of clips) c.trackId = node.id;
  return track;
}

function compositeToProject(inputs: Record<string, unknown>, tracks: Track[]): Project {
  const cp = settingsFrom(inputs, [TRACKS_PORTS.id]) as unknown as CompositeParams;
  return {
    id: cp.id,
    name: cp.name,
    settings: cp.settings,
    tracks,
    ...(cp.artboards?.length ? { artboards: cp.artboards } : {}),
    ...(cp.markers !== undefined ? { markers: cp.markers } : {}),
    ...(cp.masterEffects !== undefined ? { masterEffects: cp.masterEffects } : {}),
    createdAt: cp.createdAt,
    updatedAt: cp.updatedAt,
  };
}

/**
 * Evaluate a video op-graph to its terminal {@link RenderPlan} (the program-out). Runs the shared
 * incremental {@link evaluateGraph} over {@link createVideoOpRegistry} and returns the composite node's
 * plan — the same plan {@link buildRenderPlan} produces from the equivalent `Project`. Pass a `cache`
 * for incremental rebuilds (only edited nodes + descendants recompute).
 */
export function evaluateVideoGraph(
  graph: OpGraph,
  ctx: VideoEvalCtx = {},
  opts?: { cache?: EvalCache; registry?: OpRegistry<VideoEvalCtx> },
): RenderPlan {
  const registry = opts?.registry ?? createVideoOpRegistry();
  // Thread the registry + a resolver onto the ctx so `video.instance` nodes can evaluate their sub-graphs
  // (registry defaults to THIS one; resolver defaults to the empty resolver → instances render empty).
  const evalCtx: VideoEvalCtx = {
    ...ctx,
    registry,
    resolver: ctx.resolver ?? EMPTY_INSTANCE_RESOLVER,
  };
  const result = evaluateGraph(graph, registry, evalCtx, { cache: opts?.cache });
  const compositeId = graph.outputs?.[0] ?? COMPOSITE_NODE_ID;
  const out = result.outputs[compositeId];
  if (!out || !out.plan) {
    // Fall back to the direct render engine on an unevaluable graph (e.g. missing composite output).
    return buildRenderPlan(graphToProject(graph).project, ctx.opts ?? {});
  }
  return out.plan as RenderPlan;
}

// ─────────────────────────────────────────────────────────────────────────────
// Graph-native EDIT primitives — the store's timeline gestures mutate THE GRAPH
// through these (never a `Project` draft). Each is a pure `OpGraph → OpGraph`
// built on the substrate helpers (`setLiterals` / `connect` / `disconnect` /
// `addNode` / `removeNode`); a clip node's literals ARE its `Clip` (minus id +
// implicit trackId), a track node's literals ARE its `Track` (minus id + clips),
// and the composite node's literals carry the project-level metadata. See
// graph/GRAPH.md — "the graph is the source of truth; the UI is a projection".
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The project's frame timebase, read off the composite node this graph already keeps its settings on.
 *
 * A graph with no composite (mid-construction) has no declared rate, so there is nothing to snap to and
 * the caller gets `null` rather than an assumed 30 fps — an invented rate would quantize someone's clip
 * to a grid their document never named.
 */
export function graphTimebase(graph: OpGraph): Timebase | null {
  const composite = graph.nodes[COMPOSITE_NODE_ID];
  const settings = (literals(composite) as unknown as Partial<CompositeParams>).settings;
  return settings ? projectTimebase(settings) : null;
}

/** A clip's node params = the Clip minus its id + (implicit-from-graph) trackId. */
export function clipToParams(clip: Clip): Record<string, unknown> {
  const { id: _id, trackId: _tid, ...rest } = clip;
  return rest as unknown as Record<string, unknown>;
}

/** A track's node params = the Track minus its id + clips (those are clip nodes on its channels). */
export function trackToParams(track: Track): Record<string, unknown> {
  const { id: _id, clips: _clips, ...rest } = track;
  return rest as unknown as Record<string, unknown>;
}

/** The `video.source` node for an imported asset (its serializable metadata + a streaming ref). */
export function makeSourceNode(asset: MediaAsset): GraphNode {
  const { file: _file, ...serializable } = asset;
  const params: SourceParams = {
    asset: serializable,
    [NODE_ASSET_PARAM]: sourceAssetParam(asset),
  };
  return {
    id: sourceNodeId(asset.id),
    type: VIDEO_OP.source,
    label: asset.name,
    inputs: params as unknown as Record<string, unknown>,
  };
}

/** The `video.clip` node for a Clip; wires its `source` input when a source node exists. */
export function makeClipNode(clip: Clip, hasSource: boolean): GraphNode {
  return {
    id: clip.id,
    type: VIDEO_OP.clip,
    label: clip.name,
    inputs: {
      ...clipToParams(clip),
      source: hasSource && clip.assetId != null ? wire(sourceNodeId(clip.assetId), "media") : null,
    },
  };
}

/** The track id whose `clips` channels hold `clipId` (null if the clip is unparented / absent). */
export function trackIdOfClip(graph: OpGraph, clipId: string): string | null {
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.track) continue;
    for (const b of connectedBindings(node, CLIPS_PORT)) if (b.node === clipId) return node.id;
  }
  return null;
}

/** The composite's ordered track ids, front-most first — read off its NUMBERED ports, empties skipped. */
export function trackOrder(graph: OpGraph): string[] {
  const composite = graph.nodes[COMPOSITE_NODE_ID];
  return composite ? compositeTracks(composite).map((b) => b.node) : [];
}

/**
 * The composite's layer stack as an index-aligned list, `null` where a port is empty — the projection a
 * layer panel needs, because "port 3 is empty" and "there are only two tracks" are different documents.
 */
export function trackSlots(graph: OpGraph): (string | null)[] {
  const composite = graph.nodes[COMPOSITE_NODE_ID];
  if (!composite) return [];
  return orderedBindings(composite, TRACKS_PORTS).map((b) => b?.node ?? null);
}

/**
 * Overwrite the composite's layer stack from an ordered id list (keeps only existing track nodes), sizing
 * the numbered port set to match. The bulk write behind "here is the stack now".
 */
export function setTrackOrder(graph: OpGraph, ids: string[]): OpGraph {
  const composite = graph.nodes[COMPOSITE_NODE_ID];
  if (!composite) return graph;
  const bindings: PortBinding[] = ids
    .filter((id) => graph.nodes[id]?.type === VIDEO_OP.track)
    .map((id) => ({ node: id, port: "frames" }));
  return setVariadicBindings(graph, COMPOSITE_NODE_ID, TRACKS_PORTS, bindings);
}

/** Add a `video.track` node and splice it into the composite's layer channels at `index`. */
export function insertTrackNode(graph: OpGraph, track: Track, index: number): OpGraph {
  const node: GraphNode = {
    id: track.id,
    type: VIDEO_OP.track,
    label: track.name,
    inputs: trackToParams(track),
  };
  const withNode = addNode(graph, node);
  const order = trackOrder(withNode).filter((id) => id !== track.id);
  const at = Math.max(0, Math.min(index, order.length));
  order.splice(at, 0, track.id);
  return setTrackOrder(withNode, order);
}

/** Remove a track node AND its clip nodes (its composite binding is pruned by {@link removeNode}). */
export function removeTrackNode(graph: OpGraph, trackId: string): OpGraph {
  const clipIds = connectedBindings(graph.nodes[trackId], CLIPS_PORT).map((b) => b.node);
  let g = removeNode(graph, trackId);
  for (const id of clipIds) g = removeNode(g, id);
  return g;
}

/** Ensure a `video.source` node exists for `asset` (no-op if absent or already present). */
export function ensureSourceNode(graph: OpGraph, asset: MediaAsset | undefined): OpGraph {
  if (!asset) return graph;
  if (graph.nodes[sourceNodeId(asset.id)]) return graph;
  return addNode(graph, makeSourceNode(asset));
}

/** Add a clip node under a track: ensure its source node, add the clip, give it a new track channel. */
export function addClipNode(graph: OpGraph, clip: Clip, asset?: MediaAsset): OpGraph {
  let g = ensureSourceNode(graph, asset);
  const hasSource = clip.assetId != null && g.nodes[sourceNodeId(clip.assetId)] != null;
  const tb = graphTimebase(g);
  g = addNode(g, makeClipNode(tb ? snapClipTimes(clip, tb) : clip, hasSource));
  g = appendChannel(g, clip.id, "frames", clip.trackId, CLIPS_PORT);
  return g;
}

/**
 * Make a clip show another media file of the same kind: the new file's source node, the clip's wire to it, and the
 * clip's `assetId`. The clip keeps its place, look and in-point; its length shortens to what the new file has left
 * after the in-point, and its name follows the file when it was the old file's name. Null when the clip is not a media
 * clip or the kinds differ (a picture does not become a sound).
 */
export function replaceClipMedia(graph: OpGraph, clipId: string, asset: MediaAsset, was?: MediaAsset): OpGraph | null {
  const node = graph.nodes[clipId];
  if (!node || node.type !== VIDEO_OP.clip) return null;
  const clip = { id: clipId, trackId: trackIdOfClip(graph, clipId) ?? "", ...(structuredClone(literals(node)) as unknown as Omit<Clip, "id" | "trackId">) } as Clip;
  if (!clip.assetId || clip.kind !== asset.kind) return null;
  let g = connect(ensureSourceNode(graph, asset), sourceNodeId(asset.id), "media", clipId, "source");
  if (clip.name === (was?.name ?? clip.name)) clip.name = asset.name;
  clip.assetId = asset.id;
  if (asset.kind !== "image" && asset.duration) {
    const room = Math.max(0, asset.duration - clip.inPoint) / (clip.speed || 1);
    if (room > 0 && clip.duration > room) clip.duration = room;
  }
  g = writeClip(g, clip);
  return g;
}

/** Remove a clip node (its track channel is emptied by {@link removeNode}). */
export function removeClipNode(graph: OpGraph, clipId: string): OpGraph {
  return removeNode(graph, clipId);
}

/** Re-wire a clip node from one track's `clips` channels to another's (a new channel at the end). */
export function moveClipNode(
  graph: OpGraph,
  clipId: string,
  fromTrackId: string,
  toTrackId: string,
): OpGraph {
  const from = graph.nodes[fromTrackId];
  const kept = connectedBindings(from, CLIPS_PORT).filter((b) => b.node !== clipId);
  const g = from ? setVariadicBindings(graph, fromTrackId, CLIPS_PORT, kept) : graph;
  return appendChannel(g, clipId, "frames", toTrackId, CLIPS_PORT);
}

/** Replace a clip node's literals from a full Clip (a pure single-node `setLiterals`). */
export function writeClip(graph: OpGraph, clip: Clip): OpGraph {
  // SNAP ON WRITE (./timebase.ts). Every graph-native clip edit funnels through here, so this is where
  // the document is kept exactly on its own frame grid rather than drifting a fraction of a frame
  // further off with each trim, nudge and ripple. It is also where an override that says the clip's own value goes
  // (artboards.ts normalizeOverrides): an agent's edit leaves none, as the inspector's does.
  const tb = graphTimebase(graph);
  const own = normalizeOverrides(clip);
  return setLiterals(graph, clip.id, clipToParams(tb ? snapClipTimes(own, tb) : own));
}

/** Read a clip node, apply an in-place recipe to a DEEP COPY, and write it back — pure, undo-safe. */
export function editClipNode(
  graph: OpGraph,
  clipId: string,
  recipe: (clip: Clip) => void,
): OpGraph {
  const node = graph.nodes[clipId];
  if (!node || node.type !== VIDEO_OP.clip) return graph;
  const trackId = trackIdOfClip(graph, clipId) ?? "";
  const clip: Clip = {
    id: clipId,
    trackId,
    ...(structuredClone(literals(node)) as unknown as ClipParams),
  };
  recipe(clip);
  return writeClip(graph, clip);
}

/** Read a track node (with its clips), apply a recipe to a DEEP COPY, and write its params back. */
export function editTrackNode(
  graph: OpGraph,
  trackId: string,
  recipe: (track: Track) => void,
): OpGraph {
  const node = graph.nodes[trackId];
  if (!node || node.type !== VIDEO_OP.track) return graph;
  const clips: Clip[] = [];
  for (const b of connectedBindings(node, CLIPS_PORT)) {
    const c = graph.nodes[b.node];
    if (c && c.type === VIDEO_OP.clip)
      clips.push({ id: c.id, trackId, ...(literals(c) as unknown as ClipParams) });
  }
  const track: Track = {
    id: trackId,
    clips,
    ...(structuredClone(literals(node)) as unknown as TrackParams),
  };
  recipe(track);
  return setLiterals(graph, trackId, trackToParams(track));
}

/** The project-level metadata that lives on the composite node (name / settings / markers / master bus). */
export interface ProjectMeta {
  name: string;
  settings: ProjectSettings;
  artboards?: VideoArtboard[];
  markers?: Marker[];
  masterEffects?: AudioEffectInstance[];
}

/** Edit the composite node's project-level metadata via a recipe over a DEEP COPY — pure, undo-safe. */
export function editComposite(graph: OpGraph, recipe: (meta: ProjectMeta) => void): OpGraph {
  const node = graph.nodes[COMPOSITE_NODE_ID];
  if (!node) return graph;
  const cp = structuredClone(literals(node)) as unknown as CompositeParams;
  const meta: ProjectMeta = {
    name: cp.name,
    settings: cp.settings,
    artboards: cp.artboards,
    markers: cp.markers,
    masterEffects: cp.masterEffects,
  };
  recipe(meta);
  return setLiterals(graph, COMPOSITE_NODE_ID, {
    name: meta.name,
    settings: meta.settings,
    artboards: meta.artboards?.length ? meta.artboards : undefined,
    markers: meta.markers,
    masterEffects: meta.masterEffects,
    updatedAt: Date.now(),
  });
}

/** A nested import's result: the new graph + the ids it created. */
export interface NestedImportResult {
  graph: OpGraph;
  /** The new nested-composition clip node id. */
  clipId: string;
  /** The track the clip was placed on (created if none was supplied). */
  trackId: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// LIVE INSTANCE IMPORT — bring another `.vid.tsx` in as a LIVE precomp reference.
//
// A single `video.instance` node points at the sub's package ref (Drive file / asset
// path / inline) and holds the sub's input values as its own ports. At eval the
// instance op loads the sub FROM ITS OWN package and evaluates it, so the sub's
// media stay intact and nothing is copied into the host: a video in code holds only
// the other file's path (`<composition src>`), so this is the one way to nest. Its
// program-out `frames` becomes the SOURCE of one new "precomp" clip on a track.
// Pure — the caller may pass the already-parsed sub `OpGraph` (loaded from the
// `.vid.tsx`) so the clip picks up the composition's natural length + name.
// ─────────────────────────────────────────────────────────────────────────────

/** The result of {@link instanceNestedComposition}: the new graph + the ids it created. */
export interface InstanceImportResult extends NestedImportResult {
  /** The new `video.instance` node id (holds the ref + the sub's input values). */
  instanceId: string;
}

/**
 * Import a sub-video as a LIVE precomp: add a `video.instance` node referencing `ref` (with `overrides`),
 * and wire its `frames` output as the `source` of a new `video.clip` on `opts.trackId` (an existing video
 * track) or a freshly-inserted one. Pass `opts.sub` (the parsed sub-graph) to derive the clip's natural
 * length + name. Returns the new host graph plus the created instance/clip/track ids. Pure.
 */
export function instanceNestedComposition(
  host: OpGraph,
  ref: PackageRef,
  opts: {
    overrides?: Record<string, number>;
    trackId?: string;
    start?: number;
    name?: string;
    /** The parsed sub op-graph, used only to derive the clip's natural duration + name (never merged). */
    sub?: OpGraph;
  } = {},
): InstanceImportResult {
  let duration = 5;
  let subName = ref.name ?? "Composition";
  if (opts.sub) {
    try {
      const { project: subProject } = graphToProject(opts.sub);
      duration = Math.max(0.05, projectDuration(subProject) || 5);
      subName = subProject.name || subName;
    } catch {
      /* a malformed sub still imports; fall back to defaults */
    }
  }
  const name = opts.name ?? subName;

  // A LIVE reference node — its ports hold the ref + the sub's input values; it evaluates the sub at eval time.
  const instanceNode = makeInstanceNode(VIDEO_OP.instance, { ...ref, name }, opts.overrides);
  const g = addNode(host, instanceNode);
  const source: PortBinding = { node: instanceNode.id, port: "frames" };
  const placed = placeNestedClip(g, source, {
    name,
    duration,
    start: opts.start,
    trackId: opts.trackId,
  });
  return { ...placed, instanceId: instanceNode.id };
}

/**
 * Shared placement for a nested-composition clip: resolve the target video track (a supplied one, else a
 * freshly-inserted track above the audio tracks), create a "precomp" `video.clip` whose `source` binds the
 * given `source` port, and give it a new channel on the track. Pure. Used by both the merge and instance paths.
 */
function placeNestedClip(
  host: OpGraph,
  source: PortBinding | null,
  opts: { name: string; duration: number; start?: number; trackId?: string },
): NestedImportResult {
  let g = host;
  let trackId = opts.trackId && g.nodes[opts.trackId]?.type === VIDEO_OP.track ? opts.trackId : "";
  if (!trackId) {
    const order = trackOrder(g);
    const videoCount = order.filter(
      (id) => (literals(g.nodes[id]) as unknown as Partial<TrackParams>).kind === "video",
    ).length;
    const track = createTrack("video", `V${videoCount + 1}`);
    const firstAudio = order.findIndex(
      (id) => (literals(g.nodes[id]) as unknown as Partial<TrackParams>).kind === "audio",
    );
    g = insertTrackNode(g, track, firstAudio === -1 ? order.length : firstAudio);
    trackId = track.id;
  }

  const clip: Clip = {
    id: uid("clip"),
    trackId,
    kind: "video",
    name: opts.name,
    start: Math.max(0, opts.start ?? 0),
    duration: opts.duration,
    inPoint: 0,
    speed: 1,
    opacity: 1,
    volume: 1,
    blendMode: "normal",
    transform: deepClone(DEFAULT_TRANSFORM),
    color: deepClone(DEFAULT_COLOR),
    effects: [],
    transitionIn: deepClone(NO_TRANSITION),
    trackers: [],
  };
  // A nested-comp clip has no media asset — its `source` binds the given frames port directly.
  const clipNode: GraphNode = {
    id: clip.id,
    type: VIDEO_OP.clip,
    label: opts.name,
    inputs: { ...clipToParams(clip), source: source ? wire(source.node, source.port) : null },
  };
  g = addNode(g, clipNode);
  g = appendChannel(g, clip.id, "frames", trackId, CLIPS_PORT);
  return { graph: g, clipId: clip.id, trackId };
}

// ─────────────────────────────────────────────────────────────────────────────
// PREVIEW SUPPORT — the browser compositor renders off the `Project` projection,
// which (by design) drops the instance linkage. These PURE helpers hand the
// preview back what the projection loses: which clips are LIVE precomps (and the
// ref + overrides that drive each), and how to derive a sub-composition's own
// `Project` from a resolved sub-graph with the instance's overrides applied. The
// live compositor (playbackEngine) reads a clip's precomp entry, resolves the
// sub via the shared resolver, and renders it recursively as that clip's source.
// ─────────────────────────────────────────────────────────────────────────────

/** A clip whose `source` edge is a live nested composition — the ref + overrides driving its sub. */
export interface PrecompClipRef {
  /** The `video.instance` node id feeding this clip's `source`. */
  instanceId: string;
  /** The nested-package reference (resolve it through the shared {@link InstanceResolver}). */
  ref: PackageRef;
  /** The input values this instance gives the sub before rendering (its ports other than the ref). */
  overrides: Record<string, unknown>;
}

/**
 * Map every instance-sourced (nested-composition) clip in `graph` to the ref + overrides driving it. A
 * clip is a precomp when its `source` input binds a `video.instance` node. The browser preview uses this
 * to know which clips need recursive sub-rendering (the flat `Project` projection can't carry the link).
 * Pure.
 */
export function precompClipMap(graph: OpGraph): Record<string, PrecompClipRef> {
  const out: Record<string, PrecompClipRef> = {};
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.clip) continue;
    const src = wireOf(node, "source");
    if (!src) continue;
    const srcNode = graph.nodes[src.node];
    if (!srcNode || srcNode.type !== VIDEO_OP.instance) continue;
    const ref = instanceRef(srcNode);
    if (!ref) continue;
    out[node.id] = { instanceId: srcNode.id, ref, overrides: instanceValues(srcNode) };
  }
  return out;
}

/**
 * Derive a nested composition's own `Project` (+ its media metadata) from a resolved sub-graph, with the
 * instance's input values applied to the sub FIRST (so the preview renders the reshaped sub) — the
 * projection the sub would show if opened standalone with those inputs — as its artboard `artboard` shows it
 * (`<composition artboard>`; none, or one it does not declare: its own frame). Pure.
 */
export function subCompositionProject(
  sub: OpGraph,
  overrides?: Record<string, unknown>,
  artboard?: string,
): { project: Project; assets: Record<string, MediaAsset> } {
  const r = graphToProject(bakeGraphInputs(sub, overrides));
  return { ...r, project: applyArtboard(r.project, artboard) };
}

/** Everything a compositor needs to render ONE frame of a nested (precomp) clip's sub-composition. */
export interface PrecompFrame {
  /** The sub-composition's own `Project` (the instance's overrides already applied). */
  project: Project;
  /** The sub's OWN hydrated media (object URLs when the resolver prepared them; metadata otherwise). */
  assets: Record<string, MediaAsset>;
  /** The resolved sub-graph — carried so the sub's OWN precomp clips recurse (depth-guarded). */
  graph: OpGraph;
  /** Clip-local → sub-composition time (trim in-point + speed), clamped ≥ 0. */
  subTime: number;
}

/**
 * Resolve a precomp clip's sub-composition frame spec at timeline `time`: the sub's `Project` (with the
 * instance's overrides applied), its hydrated media, the sub-graph (for deeper recursion), and the
 * clip-local sub-time to sample. Returns `null` when the sub isn't loaded yet (no resolver / unresolved
 * ref → the clip renders empty until the resolver populates). Pure — the SHARED derivation both the live
 * preview (`playbackEngine`) and the offline exporter feed into their recursive sub-renderer, so a precomp
 * clip's frame source is identical in preview and export.
 */
export function resolvePrecompFrame(
  resolver: InstanceResolver<VideoEvalCtx> | undefined,
  precomp: PrecompClipRef,
  clip: Clip,
  time: number,
): PrecompFrame | null {
  const resolved = resolver?.get(precomp.ref);
  if (!resolved) return null;
  const { project, assets: metaAssets } = subCompositionProject(resolved.graph, precomp.overrides, precomp.ref.artboard);
  const assets = resolved.ctx?.subAssets ?? metaAssets;
  const subTime = Math.max(0, clipSourceTime(clip, time));
  return { project, assets, graph: resolved.graph, subTime };
}
