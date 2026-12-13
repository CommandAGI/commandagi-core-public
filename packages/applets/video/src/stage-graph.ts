// VIDEO ⇄ THE STAGE GRAPH — a timeline as bundles, representations and taps.
//
// The stage graph (`@commandagi/document/stage`) is a substrate for saying: here are the THINGS,
// here is every DESCRIPTION of each of them, here is which description is live, and here is what leaves the
// document. A `.vid.tsx` is that shape — but only after one question is answered honestly, because the easy
// version of this bridge is a render pipeline wearing the substrate's costume.
//
// ── WHAT A TIMELINE ACTUALLY IS ON THIS SUBSTRATE, AND WHAT IT IS NOT ───────────────────────────────
//
//   project   → BUNDLE MEMBER at `composition`. One object whose quantities are totals: duration, output
//               size, frame rate, sample rate, background, the master bus.
//   asset     → BUNDLE MEMBER at `composition`, and at `composition` ONLY. An imported file is a FINISHED
//               WORK this document quotes, and its metadata is the same shape as the project's (duration,
//               size, has audio). It deliberately carries NO sampled description of its own: the pixels a
//               render produces are the ones its SHOTS ask for, and giving the file its own `frame` rung
//               would put the same bytes on the wire twice — counted twice by every budget, and demoted
//               independently of the clip that quotes them. The deferred ref lives on the shot.
//   track     → BUNDLE MEMBER at `sequence`. An ordered arrangement that composites as one; its gain,
//               mute and hide GOVERN what sits on it, and it has no samples of its own.
//   clip      → BUNDLE MEMBER at `shot`, with TWO descriptions of itself: its placement (trim, transform,
//               transition, effects — a `state`) and its content sampled (`frame`·`raster`, deferred).
//               That pair is the whole reason this is a stage graph and not a table: routing a clip
//               between them is a wire, and it is the difference between a timeline and a render.
//   precomp   → a `container` NODE. A nested composition is a subgraph with an explicit boundary, which is
//               what a container already is. There is no second nesting concept — see the fold note below.
//   viewport / export → `output` TAPS. What leaves the document.
//
// THREE MAPPINGS ARE REFUSED, and are recorded here rather than quietly approximated:
//
//   • **THERE IS NO SOLVER.** A `solver` stage names a dynamics family the runtime STEPS, carrying state
//     from one step to the next. A render is a pure function of the document, evaluated on demand, with no
//     state between frames. EDA declares a `circuit` stage with no registered factory because a circuit
//     solve genuinely IS a dynamics family somebody could step; a "render" solver would be a permanently
//     unrunnable stage in every media plan whose only effect is to mislabel evaluation as integration. So
//     a media {@link StagePlan} has ZERO stages, and that is the honest state rather than a gap.
//   • **THERE IS NO COUPLING**, because `couple` compiles to an exchange between two STAGES and there are
//     none. The one real candidate — a motion tracker's per-frame optical flow driving a clip's shot-rung
//     transform — is already SOLVED SAMPLES sitting in the document (`MotionTracker.samples`), i.e. data
//     on a member, not a live exchange between two running stages.
//   • **A TIMELINE IS NOT A FOLD.** A `container` with `maxSteps` re-evaluates its subgraph once per
//     iteration AT COMPILE TIME and contributes its count to its stages' RATE. Frames do not exist at
//     compile time any more than a Rapier world does, and the arithmetic settles it anyway: `MAX_LOOP_STEPS`
//     is 1024, so at 30 fps a fold over frames cannot express a timeline longer than 34 seconds, and
//     `MAX_LOOP_ITERATIONS` (4096, shared across every fold in one evaluation) caps a whole document at
//     just over two minutes of video. A
//     nested composition IS a container — an ordinary one-pass boundary, with no `maxSteps` — and this
//     module never emits a loop.
//
// ── WHAT TIME IS INSTEAD: EXTENT, AND THE TWO GATES ─────────────────────────────────────────────────
//
// Time enters as a member's EXTENT, not as a stage's loop. A clip's `frame`-rung raster costs
// `width × height × round(duration × fps)` samples, which is the honest size of the thing a render would
// have to produce — and the substrate already knows what to do with a number like that:
//
//   1. THE GATE ON WHAT RUNS — an ASK, and a well-definedness test on it. Which description a consumer
//      needs is not something arithmetic decides: a timeline UI wants the schedule (it draws boxes on a
//      track) and an exporter wants the samples, and neither is the cheap version of the other. So the
//      MODE is stated (`request`), and the one thing the document CAN decide about it is decided in the
//      open: a graph-scope `code` node derives the extent — the instants a render must produce, what
//      producing them costs, and HOW MANY SHOTS ARE SAMPLEABLE AT ALL — and a second one refuses to call
//      it a render when nothing in the document can be sampled. A `choose` node takes the resulting case
//      name, and the branch it passes over is GATED: the routing it did not take does not run, and the
//      decision (with the case that made it) is reported in `StagePlan.routing`.
//   2. THE GATE ON WHAT IS PRODUCED — an AFFORDABILITY, per member. Inside the render branch, the
//      `resolution` node carries the stated sample budget, so members route finest-first until it is spent
//      and the rest fall back one rung to their placement. A clip nobody can afford to decode reports as
//      its schedule, per member, which is exactly what a proxy is — and is why "half resolution" is a
//      budget here and not a rung. Absent a stated budget there is no ceiling, which is the substrate's
//      own default and the right one: a document that states no ceiling has none.
//
// Those are two DIFFERENT QUESTIONS — what is being asked for, and what fits — and they are the
// substrate's own two mechanisms, kept apart for the substrate's own reason: a router or a chooser decides
// WHICH NODES RUN, a resolution decides WHICH DESCRIPTION FLOWS. They can disagree in both directions, and
// the tests make them.
//
// PURE: parses nothing, decodes nothing, renders nothing. A `Project` in, an `OpGraph` out. The schedule
// carried on the members is `buildRenderPlan`'s OWN output — the same plan both renderers agree on — so
// nothing here re-derives a timeline the engine already computes.

import {
  stage,
  stageGraph,
  type BundleMember,
  type GroupParams,
  type Representation,
} from "@commandagi/document/stage";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import type { Clip, MediaAsset, Project, Track } from "./types";
import { projectDuration } from "./project";
import {
  buildRenderPlan,
  type RenderPlan,
  type UnsupportedItem,
  type VideoSegment,
} from "./render-plan";

// ── The input ────────────────────────────────────────────────────────────────────────────────────────

/**
 * ONE composition, and the compositions it nests.
 *
 * Recursive on purpose: a precomp is another whole `.vid.tsx`, and the only honest way to put its contents
 * inside a `container` is to be handed them. A clip whose nested composition is NOT supplied stays what it
 * is — a shot with a placement and no sampled description — rather than being given an invented one.
 */
export interface VideoComposition {
  project: Project;
  /** The imported media, keyed by asset id. Absent = a project whose clips name assets nobody loaded. */
  assets?: Record<string, MediaAsset>;
  /** Nested compositions, keyed by the CLIP id whose source they are. Each becomes a `container`. */
  nested?: Record<string, VideoComposition>;
  /**
   * WHICH DESCRIPTION this document is being asked for. `"timeline"` (the default) is the schedule a
   * timeline UI draws; `"render"` is the samples an exporter writes. An ASK, not a quality: neither is the
   * cheap version of the other, and no arithmetic decides which one a consumer needs.
   */
  request?: VideoMode;
  /**
   * The sample ceiling this document affords, in SAMPLES (pixels + PCM). ABSENT = no ceiling, exactly as
   * the substrate's own `budget` is absent — a document that states no ceiling has none, and inventing one
   * would make every render silently partial. Only meaningful inside the render branch.
   */
  sampleBudget?: number;
}

// ── Ids ──────────────────────────────────────────────────────────────────────────────────────────────

/** Member ids must be writable by every other node, so the producers' own character rule applies. */
const ID_SAFE = /[^A-Za-z0-9_.:/-]+/g;

function slug(raw: string, fallback: string): string {
  const s = raw.replace(ID_SAFE, "_").replace(/^[^A-Za-z0-9]+/, "");
  return s || fallback;
}

/**
 * Sanitize, then de-duplicate WITHIN A KIND — two clips whose names differ only in punctuation must not
 * become one member, and a track called "x" must not push a clip called "x" to "x_2" for no reason.
 */
function mintId(
  prefix: string,
  kind: string,
  raw: string,
  fallback: string,
  taken: Set<string>,
): string {
  const base = slug(raw, fallback);
  let out = base;
  for (let n = 2; taken.has(`${kind}:${out}`); n++) out = `${base}_${n}`;
  taken.add(`${kind}:${out}`);
  return `${prefix}${kind}:${out}`;
}

// ── The bundle ───────────────────────────────────────────────────────────────────────────────────────

/** The visibility groups this module puts members in — what a layers panel toggles. */
export const VIDEO_LAYERS = {
  composition: "media:composition",
  source: "media:source",
  track: "media:track",
  clip: "media:clip",
} as const;

/** The members a composition puts on the wire, plus what the bridge could and could not describe. */
export interface VideoBundle {
  members: BundleMember[];
  /** The composition member's id — the one thing every other member belongs to. */
  compositionId: string;
  /**
   * SHOT ids carrying a `frame`·`raster` description. Every one of them is DEFERRED (an `asset` key), and
   * only shots appear here — a source is a work this document quotes, not one it produces.
   */
  sampled: string[];
  /**
   * SHOT ids the document supports no sampled description for: a clip naming media nobody loaded, a file
   * stating no dimensions, a text or shape clip whose pixels only exist once something rasterizes it.
   * Recorded rather than papered over — a member with an invented resolution is worse than one with none.
   */
  unsampled: string[];
  /** The real {@link RenderPlan} the engine builds from this project — the schedule the members carry. */
  plan: RenderPlan;
}

const VISUAL_KINDS: ReadonlySet<string> = new Set(["video", "image"]);

/** Frames a source of `seconds` occupies at `fps`. A still is ONE instant, however long it is held. */
function frameCount(seconds: number, fps: number, still: boolean): number {
  if (still) return 1;
  return Math.max(1, Math.round(Math.max(0, seconds) * Math.max(1, fps)));
}

/** The unsupported entries the real render plan recorded against one id, as bare feature keys. */
function unsupportedFor(items: UnsupportedItem[], id: string): string[] {
  return [...new Set(items.filter((u) => u.id === id).map((u) => u.feature))].sort();
}

/**
 * Every member of a composition, with every description the document actually supports.
 *
 * A clip gets up to TWO descriptions of ONE thing: its placement (`shot`·`state`, carrying the render
 * plan's own `VideoSegment` when the plan has one for it) and its content sampled (`frame`·`raster`,
 * declared as the streaming ref the asset already holds and left unresolved). Each is present exactly when
 * the document carries it — a clip whose asset was never loaded gets NO sampled description rather than a
 * guessed resolution.
 */
export function videoBundle(input: VideoComposition, prefix = ""): VideoBundle {
  const { project } = input;
  const assets = input.assets ?? {};
  const plan = buildRenderPlan(project);
  const fps = project.settings.fps || 30;
  const sampleRate = project.settings.sampleRate || 48_000;
  const segments = new Map<string, VideoSegment>(
    plan.segments.filter((s) => s.kind !== "gap").map((s) => [s.clipId, s]),
  );

  const members: BundleMember[] = [];
  const sampled: string[] = [];
  const unsampled: string[] = [];
  const taken = new Set<string>();
  const id = (kind: string, raw: string, fallback: string): string =>
    mintId(prefix, kind, raw, fallback, taken);

  // ── The composition itself ───────────────────────────────────────────────────────────────────────
  const compositionId = id("composition", project.id, "composition");
  members.push({
    id: compositionId,
    name: project.name,
    layer: VIDEO_LAYERS.composition,
    representations: [
      {
        level: "composition",
        kind: "state",
        source: "video",
        cost: 1,
        params: {
          width: plan.width,
          height: plan.height,
          fps: plan.fps,
          sampleRate,
          durationMs: plan.durationMs,
          background: plan.background,
          tracks: project.tracks.length,
          clips: project.tracks.reduce((n, t) => n + t.clips.length, 0),
          markers: project.markers?.length ?? 0,
          masterEffects: project.masterEffects?.length ?? 0,
          // The render engine's OWN honest list of everything a reduced render cannot express. Carried,
          // never re-derived: this is the same array the exporter would hand a renderer.
          unsupported: [...new Set(plan.unsupported.map((u) => u.feature))].sort(),
        },
      },
    ],
  });

  // ── Sources — an imported file is a finished work this document quotes ───────────────────────────
  for (const asset of Object.values(assets)) {
    const key = id("source", asset.id, "source");
    members.push({
      id: key,
      name: asset.name,
      layer: VIDEO_LAYERS.source,
      // ONE description, at `composition`, and no finer one — see the module header. The bytes are NAMED
      // here so a reader can find them, but the deferred ref that a `resolution` node actually resolves
      // lives on the shots, which are the things a render has to produce.
      representations: [
        {
          level: "composition",
          kind: "state",
          source: "asset",
          cost: 1,
          params: {
            assetId: asset.id,
            kind: asset.kind,
            name: asset.name,
            url: asset.url,
            duration: asset.duration,
            width: asset.width,
            height: asset.height,
            hasAudio: asset.hasAudio,
            ...(asset.hasAudio || asset.kind === "audio"
              ? { audioSamples: Math.round(Math.max(0, asset.duration) * sampleRate) }
              : {}),
            ...(VISUAL_KINDS.has(asset.kind) && asset.width > 0 && asset.height > 0
              ? { frames: frameCount(asset.duration, fps, asset.kind === "image") }
              : {}),
          },
        },
      ],
    });
  }

  // ── Tracks and clips ─────────────────────────────────────────────────────────────────────────────
  for (const track of project.tracks) {
    const trackId = id("track", track.id, "track");
    members.push({
      id: trackId,
      name: track.name,
      layer: VIDEO_LAYERS.track,
      representations: [
        {
          level: "sequence",
          kind: "state",
          source: "video",
          cost: Math.max(1, track.clips.length),
          params: {
            kind: track.kind,
            muted: track.muted,
            hidden: track.hidden,
            locked: track.locked,
            volume: track.volume,
            clips: track.clips.length,
            audioEffects: track.audioEffects?.length ?? 0,
          },
        },
      ],
    });

    for (const clip of track.clips) {
      const clipId = id("clip", clip.id, "clip");
      const state = shotState(clip, track, segments.get(clip.id), plan.unsupported);
      const asset = clip.assetId ? assets[clip.assetId] : undefined;
      const rep = clipRaster(clip, asset, plan, fps, sampleRate);
      if (rep) sampled.push(clipId);
      else unsampled.push(clipId);
      members.push({
        id: clipId,
        name: clip.name,
        layer: VIDEO_LAYERS.clip,
        representations: sampledFirst(rep, state),
      });
    }
  }

  return { members, compositionId, sampled, unsampled, plan };
}

/**
 * The SAMPLED description first, the placement second — the order the pre-routing bundle reads in.
 *
 * A member's active representation before any `resolution` node is simply the first declared one, so
 * putting the sampled one there makes an unrouted bundle report what PRODUCING this document would cost.
 * That is precisely the number the routing decision is made from, and having the `extent` node read it off
 * the wire is what keeps the derivation in the document instead of in this file. Declaration materializes
 * nothing: a representation is a description, and only a route makes one live.
 */
function sampledFirst(sampled: Representation | null, placement: Representation): Representation[] {
  return sampled ? [sampled, placement] : [placement];
}

/** A clip's placement, carrying the render plan's OWN segment for it when the plan produced one. */
function shotState(
  clip: Clip,
  track: Track,
  segment: VideoSegment | undefined,
  unsupported: UnsupportedItem[],
): Representation {
  const flagged = unsupportedFor(unsupported, clip.id);
  return {
    level: "shot",
    kind: "state",
    source: "video",
    cost: 1,
    params: {
      kind: clip.kind,
      track: track.id,
      trackKind: track.kind,
      start: clip.start,
      duration: clip.duration,
      inPoint: clip.inPoint,
      speed: clip.speed,
      opacity: clip.opacity,
      volume: clip.volume,
      blendMode: clip.blendMode ?? "normal",
      transform: { ...clip.transform },
      transition: { ...clip.transitionIn },
      effects: clip.effects.length,
      keyframes: clip.keyframes?.length ?? 0,
      trackers: clip.trackers.length,
      ...(clip.animIn ? { animIn: clip.animIn.preset } : {}),
      ...(clip.animOut ? { animOut: clip.animOut.preset } : {}),
      ...(clip.assetId ? { assetId: clip.assetId } : {}),
      // The engine's own segment for this clip, when it has one. A clip on an overlay track has none —
      // the reduced plan says so in `unsupported`, and that absence is carried rather than papered over.
      ...(segment ? { segment } : {}),
      ...(flagged.length ? { unsupported: flagged } : {}),
    },
  };
}

/** A clip's sampled description — its own trimmed extent, at the composition's rate. Null without media. */
function clipRaster(
  clip: Clip,
  asset: MediaAsset | undefined,
  plan: RenderPlan,
  fps: number,
  sampleRate: number,
): Representation | null {
  if (!asset) return null;
  const seconds = Math.max(0, clip.duration);
  if (VISUAL_KINDS.has(clip.kind)) {
    if (!(asset.width > 0) || !(asset.height > 0)) return null;
    const frames = frameCount(seconds, fps, false);
    return {
      level: "frame",
      kind: "raster",
      asset: asset.url,
      source: "media",
      // The composition's OUTPUT lattice, not the source's: a clip contributes the frames the timeline
      // asks of it, which is the number a render actually has to produce.
      cost: plan.width * plan.height * frames,
      params: {
        lattice: "pixels",
        width: plan.width,
        height: plan.height,
        frames,
        fps,
        srcInMs: Math.round(clip.inPoint * 1000),
        srcOutMs: Math.round((clip.inPoint + seconds) * 1000),
      },
    };
  }
  if (clip.kind !== "audio" || !(seconds > 0)) return null;
  return {
    level: "frame",
    kind: "raster",
    asset: asset.url,
    source: "media",
    cost: Math.round(seconds * sampleRate),
    params: { lattice: "pcm", sampleRate, seconds },
  };
}

// ── The graph ────────────────────────────────────────────────────────────────────────────────────────

/** Stable node ids. Fixed rather than generated, so a saved reference to a view survives a rebuild. */
export const VIDEO_NODES = {
  members: "video_members",
  nested: "video_nested",
  all: "video_all",
  extent: "video_extent",
  mode: "video_mode",
  timeline: "video_timeline",
  render: "video_render",
  pick: "video_pick",
  viewport: "video_viewport",
  export: "video_export",
} as const;

/** The names the two `code` nodes publish under, and the two case names the chooser accepts. */
export const VIDEO_SIGNALS = { extent: "extent", mode: "mode" } as const;
export const VIDEO_MODE = { timeline: "timeline", render: "render" } as const;
export type VideoMode = (typeof VIDEO_MODE)[keyof typeof VIDEO_MODE];

/**
 * The program that derives this timeline's EXTENT — read off the WIRE, not handed over as a constant.
 *
 * `samples` sums what every shot's finest description would cost to produce, which is exactly the total a
 * render has to write; the sum is over the CLIPS because a source and the clip that quotes it are the same
 * pixels counted twice. `frames` is the instant count the composition's own rate implies — `ceil` and not
 * `round`, because a work that runs a third of a frame past its last full one still has to produce it.
 * `sampled` is how many shots have a `frame`-rung description AT ALL, which is the one fact about a render
 * request that the document rather than the caller can settle.
 *
 * In the document rather than baked into a number this module computed, for the same reason EDA's
 * cross-section is a producer program: add a clip or change the frame rate and this changes, here, where
 * a reader can see why.
 */
const EXTENT_PROGRAM = [
  "# The timeline's own extent. Time enters this graph as a SIZE, not as a loop: `frames` is how many",
  "# instants a render must produce, `samples` is what producing all of them costs, and `sampled` is how",
  "# many shots can be sampled at all.",
  "let shots = filter(members, m -> m.layer == params.clipLayer);",
  "{",
  "  frames: ceil(params.seconds * params.fps),",
  "  samples: sum(map(shots, m -> m.cost)),",
  "  sampled: count(filter(shots, m -> contains(m.levels, params.frameRung)))",
  "}",
].join("\n");

/**
 * The program that turns the ASK into a case name.
 *
 * The mode is a request — which description a consumer needs is not something arithmetic decides. The one
 * thing the DOCUMENT can decide about it is whether the request is well defined, and that is decided here,
 * in the open: a "render" of a composition in which nothing can be sampled is not a cheaper render, it is
 * a render of nothing, and calling it one would put an output tap's name on an empty claim. The refusal is
 * visible — the chooser's decision, and the case that made it, land in `StagePlan.routing`.
 *
 * The result is a CASE NAME, because a chooser is told which alternative to take and a number would select
 * by position (see the substrate's `readCaseSignal`).
 */
const MODE_PROGRAM = [
  "# Which description this document is being asked for — and a refusal to call it a render when there is",
  "# nothing in it that can be sampled.",
  `params.request == "${VIDEO_MODE.render}" && signals.${VIDEO_SIGNALS.extent}.sampled > 0`,
  `  ? "${VIDEO_MODE.render}"`,
  `  : "${VIDEO_MODE.timeline}"`,
].join("\n");

/** What the bridge described, what it deferred, and what it refused to invent. */
export interface VideoStageReport {
  /** Members on the wire, by the visibility group they were put in. */
  counts: Record<string, number>;
  /** Representation kinds actually present, `level·kind` → count. The honest inventory of the document. */
  representations: Record<string, number>;
  /** Member ids whose sampled description is a DECLARED ref, unresolved until something routes to it. */
  deferred: string[];
  /** Member ids the document supports no sampled description for — and none was invented for them. */
  unsampled: string[];
  /** Instants a full render must produce, and what producing them costs in samples. */
  frames: number;
  samples: number;
  /** How many shots have a `frame`-rung description at all — the one fact the document settles about a request. */
  sampled: number;
  /** The ceiling the document states, if it states one. ABSENT = no ceiling, never an invented one. */
  sampleBudget?: number;
  /** What was ASKED for, and what the graph's chooser actually took. They differ exactly when a render
   *  was asked of a document in which nothing can be sampled. */
  request: VideoMode;
  mode: VideoMode;
  /** Container node ids — one per nested composition. NEVER a fold; see the module header. */
  containers: string[];
  /** The render engine's own account of what a reduced render cannot express. */
  unsupported: string[];
}

interface Built {
  nodes: GraphNode[];
  bundle: VideoBundle;
  report: VideoStageReport;
}

function buildComposition(
  input: VideoComposition,
  opts: { terminal: boolean; prefix: string },
): Built {
  const bundle = videoBundle(input, opts.prefix);
  const { plan } = bundle;
  const nodes: GraphNode[] = [];

  // Everything the DOCUMENT describes, declared outright. This is the substrate's atlas path: a domain
  // whose members are not 3D features declares them with their representations and needs no document to
  // look them up in.
  nodes.push(
    stage.group(
      { members: bundle.members } satisfies GroupParams,
      [],
      "Timeline members",
      VIDEO_NODES.members,
    ),
  );
  const upstream: string[] = [VIDEO_NODES.members];
  const containers: string[] = [];

  // Nested compositions → containers. A precomp IS a subgraph with a boundary, and the substrate has
  // exactly one of those; adding a second nesting concept is how two of them start to disagree. NO
  // `maxSteps` is passed, so this is an ordinary one-pass boundary and the plan records no loop.
  Object.entries(input.nested ?? {}).forEach(([clipId, sub], i) => {
    const nodeId = `${VIDEO_NODES.nested}_${i}`;
    // The nested composition's members are ITS things, not this document's, so they are namespaced by the
    // container. Two compositions can legitimately hold clips with the same id, and merging them at a
    // `group` fan-in would silently make one of them disappear into the de-dup.
    const inner = buildComposition(sub, { terminal: false, prefix: `${nodeId}/` });
    const inside: GraphNode[] = [
      stage.inlet("Composition boundary", `${nodeId}_inlet`),
      ...inner.nodes,
      stage.outlet(
        [inner.nodes[inner.nodes.length - 1]!.id],
        "Composition out",
        `${nodeId}_outlet`,
      ),
    ];
    nodes.push(stage.container(inside, [], {}, sub.project.name || `Precomp ${i + 1}`, nodeId));
    upstream.push(nodeId);
    containers.push(nodeId);
  });

  const all = stage.group({}, upstream, "All", VIDEO_NODES.all);
  nodes.push(all);

  const seconds = projectDuration(input.project);
  // The SAME arithmetic the `extent` node performs in the document, and the test asserts they agree — a
  // second derivation that could drift is worth having only because a test makes drifting impossible.
  const shots = bundle.members.filter((m) => m.layer === VIDEO_LAYERS.clip);
  const frames = Math.ceil(Math.max(0, seconds) * plan.fps);
  const samples = shots.reduce((n, m) => n + (m.representations[0]?.cost ?? 0), 0);
  const sampledShots = shots.filter((m) =>
    m.representations.some((r) => r.level === "frame"),
  ).length;
  // A timeline, by default: an open document is a schedule, and a render is a thing somebody asks for.
  const request = input.request ?? VIDEO_MODE.timeline;
  const mode =
    request === VIDEO_MODE.render && sampledShots > 0 ? VIDEO_MODE.render : VIDEO_MODE.timeline;
  const extra = {
    frames,
    samples,
    sampled: sampledShots,
    ...(input.sampleBudget !== undefined ? { sampleBudget: input.sampleBudget } : {}),
    request,
    mode,
    containers,
  };

  if (!opts.terminal) return { nodes, bundle, report: reportOf(bundle, extra) };

  nodes.push(
    stage.expr(
      {
        scope: "graph",
        name: VIDEO_SIGNALS.extent,
        code: EXTENT_PROGRAM,
        constants: { seconds, fps: plan.fps, clipLayer: VIDEO_LAYERS.clip, frameRung: "frame" },
      },
      [all.id],
      {},
      "Extent (frames × samples)",
      VIDEO_NODES.extent,
    ),
  );
  nodes.push(
    stage.expr(
      {
        scope: "graph",
        name: VIDEO_SIGNALS.mode,
        code: MODE_PROGRAM,
        constants: { request },
      },
      [VIDEO_NODES.extent],
      { signals: [VIDEO_NODES.extent] },
      "Mode (the ask, checked)",
      VIDEO_NODES.mode,
    ),
  );

  // ── The two alternatives: ONE scene, routed two ways ─────────────────────────────────────────────
  //
  // `at-most` and not `exact`, because these nodes route the WHOLE bundle and a track has no description
  // at `frame` — "the finest description no finer than this" is exactly the right answer for it, and it is
  // a declared selection whose result is reported per member rather than a silent fallback.
  nodes.push(
    stage.resolution(
      { level: "shot", policy: "at-most" },
      [VIDEO_NODES.mode],
      "Timeline (schedule)",
      VIDEO_NODES.timeline,
    ),
  );
  nodes.push(
    stage.resolution(
      // The SECOND gate: within the branch that runs, the stated budget decides which members are actually
      // worth sampling. What does not fit falls back one rung to its placement — which is what a proxy is.
      // No budget stated means no ceiling, exactly as the substrate's own `budget` is optional.
      {
        level: "frame",
        policy: "at-most",
        ...(input.sampleBudget !== undefined ? { budget: input.sampleBudget } : {}),
      },
      [VIDEO_NODES.mode],
      "Render (samples)",
      VIDEO_NODES.render,
    ),
  );
  nodes.push(
    stage.choose(
      {
        cases: [
          {
            name: VIDEO_MODE.timeline,
            node: VIDEO_NODES.timeline,
            label: "Timeline — the schedule",
          },
          { name: VIDEO_MODE.render, node: VIDEO_NODES.render, label: "Render — the samples" },
        ],
        signal: VIDEO_SIGNALS.mode,
      },
      { signal: [VIDEO_NODES.mode] },
      "Mode",
      VIDEO_NODES.pick,
    ),
  );

  nodes.push(
    stage.output({ role: "viewport" }, [VIDEO_NODES.pick], "Viewport", VIDEO_NODES.viewport),
  );
  // What LEAVES the document. Both taps read the CHOOSER rather than the render branch directly: a tap
  // wired straight to the expensive routing would keep it alive through every gating decision, and the
  // chooser would then be a node that decides nothing.
  nodes.push(stage.output({ role: "export" }, [VIDEO_NODES.pick], "Export", VIDEO_NODES.export));

  return { nodes, bundle, report: reportOf(bundle, extra) };
}

function reportOf(
  bundle: VideoBundle,
  extra: Pick<
    VideoStageReport,
    "frames" | "samples" | "sampled" | "sampleBudget" | "request" | "mode" | "containers"
  >,
): VideoStageReport {
  const counts: Record<string, number> = {};
  const representations: Record<string, number> = {};
  for (const m of bundle.members) {
    const layer = m.layer ?? "(none)";
    counts[layer] = (counts[layer] ?? 0) + 1;
    for (const r of m.representations) {
      const key = `${r.level}·${r.kind}`;
      representations[key] = (representations[key] ?? 0) + 1;
    }
  }
  return {
    counts,
    representations,
    deferred: [...bundle.sampled],
    unsampled: [...bundle.unsampled],
    unsupported: [...new Set(bundle.plan.unsupported.map((u) => u.feature))].sort(),
    ...extra,
  };
}

/** The stage graph a video composition IS. */
export function videoStageGraph(input: VideoComposition): OpGraph {
  return videoStage(input).graph;
}

/** The graph AND the account of what it described — the two things a caller usually wants together. */
export function videoStage(input: VideoComposition): {
  graph: OpGraph;
  report: VideoStageReport;
  bundle: VideoBundle;
} {
  const built = buildComposition(input, { terminal: true, prefix: "" });
  return {
    graph: stageGraph(`stage:video:${input.project.id}`, built.nodes, {
      media: {
        ladder: "media",
        frames: built.report.frames,
        samples: built.report.samples,
        ...(built.report.sampleBudget !== undefined
          ? { sampleBudget: built.report.sampleBudget }
          : {}),
        request: built.report.request,
        mode: built.report.mode,
      },
    }),
    report: built.report,
    bundle: built.bundle,
  };
}
