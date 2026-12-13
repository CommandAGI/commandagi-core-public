// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
//
// GRAPH-NATIVE STORE — the video editor's runtime SOURCE OF TRUTH is the universal op-graph
// (`@commandagi/app-video/graph`), exactly like Draw (`packages/applets/draw/src/ui/store.ts`) and Music. The
// store holds a single `graph: OpGraph`; every timeline gesture is a PURE op-graph mutation (setLiterals
// for a clip in/out or a track prop, connect/disconnect + fan-in on `composite` for wiring, addNode /
// removeNode for structure) committed through `mutate((g)=>g, {coalesce})` with a graph-history undo
// stack. The `project: Project` field is a PROJECTION derived from the graph on every commit — the
// Timeline / Preview / inspector keep reading it, but it is a view, never the source. `assets` stays a
// companion runtime map (it carries live `File` blobs + derived filmstrip/waveform that can't live in
// the pure graph); a clip's `source` edge binds to its asset's `video.source` node. See graph/GRAPH.md.
import { create, type StateCreator } from "zustand";
import { createContext, createElement, useContext, useEffect, type ReactNode } from "react";
import {
  placeOverlay,
  sizeFromFirstClip,
  rippleTrimPatch,
  rollDelta,
  rollNeighbour,
  shuttleRate,
  slipInPoint,
  type EditTool,
} from "./editing";
export type { EditTool } from "./editing";
import {
  Clip,
  ColorAdjust,
  MediaAsset,
  Project,
  TextOptions,
  Track,
  TrackKind,
  Transform,
} from "../../types";
import {
  clipAt,
  clipFitsTrack,
  clipFromAsset,
  homeTrack,
  createAdjustmentClip,
  createMidiClip,
  createRenderableClip,
  createProject,
  createShapeClip,
  createTextClip,
  createTrack,
  findClip,
  linksOf,
  overlaps,
  partnersOf,
  projectDuration,
  rearrange,
  resolvePlacement,
  unusedLink,
  withLinked,
} from "../../project";
import { EasingKind } from "../../types";
import {
  effectiveValue,
  getTrack,
  keyframeAt,
  removeKeyframe,
  setStaticValue,
  upsertKeyframe,
  deleteKeyframeById,
  editKeyframeById,
} from "../../keyframes";
import { clamp, deepClone, uid } from "../../utils";
import { matchFrame as matchFrameOf, threePointEdit, type ThreePointMode } from "../../threePoint";
import { applyClipPatch, removeClip, updateClip } from "../../clip-edit";
import {
  projectToGraph,
  graphToProject,
  precompClipMap,
  addClipNode,
  removeClipNode,
  moveClipNode,
  editClipNode as editOwnClipNode,
  replaceClipMedia,
  editTrackNode,
  editComposite,
  insertTrackNode,
  removeTrackNode,
  writeClip,
  ensureSourceNode,
  trackOrder,
  sourceNodeId,
  instanceNestedComposition,
  EMPTY_INSTANCE_RESOLVER,
} from "@commandagi/app-video/graph";
import type { VideoEvalCtx } from "@commandagi/app-video/graph";
import { NO_RENDERABLE_RESOLVER } from "@commandagi/app-video/renderableClip";
import type { RenderableResolver } from "@commandagi/app-video/renderableClip";
import type { PackageRef, InstanceResolver } from "@commandagi/document/graph";
import { removeNode, setLiterals } from "@commandagi/document/graph/mutate";
import { INSTANCE_REF_KEY, setGraphInputValue } from "@commandagi/document/graph";
import type { OpGraph } from "@commandagi/document/graph";
import { applyArtboard, artboardOf, dropArtboard, editOnArtboard, renameArtboard, resetOverride, routeToArtboard } from "../../artboards";

const HISTORY_LIMIT = 100;

/** The artboard the running action edits on (set by the store's `set`); null: the clips' own values. */
let editingOn: string | null = null;

/**
 * A clip edit as the store makes it: on the chosen artboard the recipe runs on what that artboard shows, and each value
 * it changed that an artboard holds lands in that artboard's override (`editOnArtboard`); else on the clip itself.
 */
function editClipNode(graph: OpGraph, clipId: string, recipe: (clip: Clip) => void): OpGraph {
  const name = editingOn;
  if (!name) return editOwnClipNode(graph, clipId, recipe);
  return editOwnClipNode(graph, clipId, (c) => {
    const next = editOnArtboard(c, name, recipe);
    Object.assign(c, next, { overrides: next.overrides });
  });
}

/** The clip with its own values, not the chosen artboard's: what a copy, a duplicate or a cut part starts from. */
function ownClip(s: { graph: OpGraph; activeArtboard: string | null }, clip: Clip): Clip {
  if (!s.activeArtboard) return clip;
  return findClip(graphToProject(s.graph).project, clip.id)?.clip ?? clip;
}

export interface ExportState {
  active: boolean;
  progress: number; // 0..1
  phase: string;
  error?: string;
}

export type ViewerMode = "program" | "audio" | "midiPiano" | "midiNotation" | "curves";
/** Which representation the MIDI editor shows — the three are interchangeable views of the same notes. */
export type MidiView = "piano" | "sheet" | "tab";

// ── Graph → project PROJECTION ───────────────────────────────────────────────
/**
 * Derive the `Project` view the UI reads from the canonical graph. When any track is soloed the derived
 * project mutes every other track, MIDI ones included (their instrument's sound is heard too) — a
 * TRANSIENT overlay applied only to the projection (the engine and the exporter read `track.muted`), never
 * written back to the graph, so the graph always carries the user's explicit mute intent (and
 * `projectForSave` / `getGraph` are solo-free).
 */
function deriveProject(graph: OpGraph, soloTrackIds: string[], artboard: string | null = null): Project {
  const { project } = graphToProject(graph);
  if (soloTrackIds && soloTrackIds.length) {
    for (const t of project.tracks) t.muted = !soloTrackIds.includes(t.id);
  }
  // The video as the chosen artboard shows it: its size, and each clip with that artboard's overrides (artboards.ts).
  return applyArtboard(project, artboard);
}

interface EditorState {
  /** THE source of truth: the universal op-graph (source→clip→track→composite nodes). */
  graph: OpGraph;
  /** Projection of {@link graph} the UI reads (recomputed on every commit; solo overlay applied). */
  project: Project;
  assets: Record<string, MediaAsset>;

  // Transport
  currentTime: number;
  playing: boolean;
  loop: boolean;
  /** Work-area / export range (timeline seconds), or null when unset. */
  rangeIn: number | null;
  rangeOut: number | null;

  // Selection
  selectedClipIds: string[];
  selectedTrackId: string | null;

  // View
  pixelsPerSecond: number;
  scrollX: number;
  snapping: boolean;

  // Panels & main viewer
  rightTab: string;
  viewerMode: ViewerMode;
  midiView: MidiView;
  soloTrackIds: string[];
  focusedClipId: string | null;

  // History (graph snapshots) + dirty tracking, mirroring the Draw store.
  past: OpGraph[];
  future: OpGraph[];
  /** The last coalesce key committed (so a run of same-key edits collapses into one undo step). */
  _coalesce: string | null;
  dirty: boolean;

  exportState: ExportState;

  // ── LIVE nested-composition resolution (shared by the dock, the preview, and thumbnails) ────────────
  /**
   * The synchronous resolver of live nested compositions (`video.instance` refs → their loaded sub-graph
   * + hydrated media). Populated async off the eval path by {@link prepareInstances} (see VideoEditor)
   * whenever the graph changes; defaults to {@link EMPTY_INSTANCE_RESOLVER} so pre-load / server states
   * render empty rather than crash. EVERY display-eval surface reads THIS one resolver.
   */
  instanceResolver: InstanceResolver<VideoEvalCtx>;
  /** Bumped each time {@link setInstanceResolver} installs a fresh resolver — a stable token the preview
   *  (and any memoized eval) folds into its deps so a newly-loaded sub triggers a re-render/re-eval. */
  resolverVersion: number;
  /** Install a freshly-prepared resolver + bump {@link resolverVersion} (the post-load refresh trigger). */
  setInstanceResolver: (resolver: InstanceResolver<VideoEvalCtx>) => void;

  // ── LIVE cross-document references (a `renderable` clip instancing a drawing artboard) ─────────────
  /**
   * Resolves a renderable clip's {@link RenderableRef} to the SOURCE document's scene, so the artboard
   * draws inline and stays editable — it is never flattened into this project.
   *
   * Injected exactly as {@link instanceResolver} is, and for the same reason: video names no address
   * and reads no drawing. The shell that knows how to fetch from Drive installs one built with
   * `drawingRenderableResolver`; until it does, {@link NO_RENDERABLE_RESOLVER} answers null and every
   * frame containing such a clip reports `renderable-unresolved`.
   */
  renderableResolver: RenderableResolver;
  /** Install a resolver for live document references. */
  setRenderableResolver: (resolver: RenderableResolver) => void;

  // ── Draw-mirroring op-graph surface ────────────────────────────────────────
  /** Commit a pure graph edit; pushes the previous graph onto the undo stack (coalescing by key). */
  mutate: (fn: (g: OpGraph) => OpGraph, opts?: { coalesce?: string }) => void;
  /** Replace the whole graph (e.g. after a load) without history. */
  reset: (g: OpGraph) => void;
  /** Clear the dirty flag after a successful save. */
  markSaved: () => void;

  // --- Asset actions ---
  addAssets: (assets: MediaAsset[]) => void;
  /** Merge a patch into an existing asset (e.g. lazily-generated filmstrip/waveform). Not undoable. */
  mergeAsset: (assetId: string, patch: Partial<MediaAsset>) => void;
  removeAsset: (assetId: string) => void;

  // --- Transport ---
  setCurrentTime: (t: number) => void;
  setPlaying: (p: boolean) => void;
  togglePlay: () => void;
  /** Wall-clock rate of the running playhead: 1 is normal, 2/4/8 shuttle forward, negative runs backward. */
  playRate: number;
  /** J / L: start (or speed up, 1 → 2 → 4 → 8) playing backward / forward. Pressing the other way slows it down. */
  shuttle: (dir: -1 | 1) => void;
  /** K: stop. */
  stopShuttle: () => void;
  setLoop: (l: boolean) => void;
  setRangeIn: (t?: number) => void;
  setRangeOut: (t?: number) => void;
  clearRange: () => void;

  // --- Selection ---
  selectClip: (clipId: string | null, additive?: boolean) => void;
  selectTrack: (trackId: string | null) => void;
  clearSelection: () => void;

  // --- View ---
  setZoom: (pps: number) => void;
  zoomBy: (factor: number) => void;
  /** The timeline lane's width in px (set by the timeline as it is laid out), for zoom-to-fit. */
  viewWidth: number;
  setViewWidth: (w: number) => void;
  /** Counts zoom-to-fit requests: the timeline scrolls back to the start when it changes. */
  fitCount: number;
  /** Zoom so the whole sequence fills the timeline. */
  zoomToFit: () => void;
  setScrollX: (x: number) => void;
  toggleSnapping: () => void;
  setRightTab: (tab: string) => void;
  /** Show the selected clip's effect controls in the right dock. */
  showControls: () => void;
  setViewerMode: (mode: ViewerMode) => void;
  setMidiView: (view: MidiView) => void;
  toggleSolo: (trackId: string) => void;
  setTrackMuted: (trackId: string, muted: boolean) => void;
  focusClip: (clipId: string | null, mode?: Exclude<ViewerMode, "program">) => void;

  // --- Generic clip editing (history-tracked, pure single-node edits) ---
  editClip: (clipId: string, recipe: (clip: Clip) => void) => void;
  /** Make a media clip show another asset of its kind (one undo step); false when the kinds differ. */
  replaceClipMedia: (clipId: string, assetId: string) => boolean;
  /** An artboard clip's crop, the part of its drawing's page to show in the page's own units; null shows the whole page. */
  setArtboardCrop: (clipId: string, crop: import("@commandagi/2d-core/2d/geometry").Rect | null, coalesce?: string) => void;
  /** Give one parameter of an artboard's drawing a value on this artboard only (its `inputs`); undefined: the drawing's own. */
  setArtboardInput: (clipId: string, name: string, value: number | string | boolean | undefined, coalesce?: string) => void;

  // --- The video's own artboards (artboards.ts) ---
  /** The artboard the monitor shows and the edits land on; null: the video's own frame (edits change the clips). */
  activeArtboard: string | null;
  setActiveArtboard: (name: string | null) => void;
  /** Another frame of the video (`<artboard name width height>`); it becomes the chosen one. False: the name is taken. */
  addArtboard: (artboard: import("../../types").VideoArtboard) => boolean;
  /** Remove an artboard and every override that names it. */
  removeArtboard: (name: string) => void;
  /** Name the artboard `from` `to`, and every override that names it. False: no artboard `from`, or `to` is taken. */
  renameArtboard: (from: string, to: string) => boolean;
  /** Which of the nested video's artboards a composition shows (`<composition artboard>`); null: its own frame. */
  setCompositionArtboard: (clipId: string, artboard: string | null) => void;
  /** Take the chosen artboard's override of `paths` (all of them when absent) off a clip: it shows its own values again. */
  resetClipOverride: (clipId: string, paths?: readonly string[]) => void;

  // --- Keyframe animation ---
  kfEasing: EasingKind;
  setKfEasing: (e: EasingKind) => void;
  setAnimatable: (clipId: string, property: string, value: number) => void;
  toggleKeyframe: (clipId: string, property: string) => void;
  clearKeyframes: (clipId: string, property: string) => void;
  setKeyframeEasing: (clipId: string, property: string, easing: EasingKind) => void;
  addKeyframeAt: (clipId: string, property: string, time: number, value: number) => void;
  removeKeyframeById: (clipId: string, property: string, keyId: string) => void;
  liveEditKeyframe: (
    clipId: string,
    property: string,
    keyId: string,
    patch: { time?: number; value?: number },
  ) => void;
  motionPathEdit: boolean;
  setMotionPathEdit: (b: boolean) => void;
  showGizmo: boolean;
  setShowGizmo: (b: boolean) => void;
  snapshotHistory: () => void;
  liveSetTransform: (clipId: string, patch: Partial<import("../../types").Transform>) => void;
  liveSetEffectParams: (clipId: string, effectId: string, patch: Record<string, number>) => void;
  setMotionKeyframe: (clipId: string, localTime: number, x: number, y: number) => void;

  // --- Audio effect racks (composite / track buses; pure param edits) ---
  editMasterEffects: (
    recipe: (
      fx: import("../../types").AudioEffectInstance[],
    ) => import("../../types").AudioEffectInstance[],
  ) => void;
  editTrackEffects: (
    trackId: string,
    recipe: (
      fx: import("../../types").AudioEffectInstance[],
    ) => import("../../types").AudioEffectInstance[],
  ) => void;
  /** Add a follow-tracker annotation sticker on a NEW video track (structural — one undo step). */
  addAnnotationSticker: (sourceClip: Clip, tracker: import("../../types").MotionTracker) => void;

  // --- Markers ---
  addMarker: (time?: number) => void;
  removeMarker: (id: string) => void;
  updateMarker: (id: string, patch: Partial<import("../../types").Marker>) => void;
  seekMarker: (dir: -1 | 1) => void;

  // --- Library drops ---
  addShapeClip: (
    trackId: string,
    start: number,
    sticker: Partial<import("../../types").StickerOptions>,
  ) => string | null;
  addAdjustmentClip: (trackId: string, start: number) => string | null;
  /** An artboard: a drawing's page (a `renderable` clip), drawn live, at `start` on a video track. → the clip id. */
  addArtboardClip: (
    trackId: string,
    start: number,
    renderable: Partial<import("../../types").RenderableOptions>,
    name?: string,
  ) => string | null;
  addMidiTrackAndClip: (start: number) => string | null;
  addMidiClip: (trackId: string, start: number) => string | null;

  // --- Parametric nested import (another .vid.tsx as a nested composition) ---
  /**
   * Import a `.vid.tsx` as a LIVE precomp reference: a `video.instance` node (ref + overrides) whose frames
   * feed one new clip. The sub renders from its OWN package at eval (media blobs intact). The DEFAULT
   * precomp path. `opts.sub` (the parsed sub-graph) seeds the clip's natural length/name. Returns clip id.
   */
  importInstanceComposition: (
    ref: PackageRef,
    opts?: { overrides?: Record<string, number>; sub?: OpGraph },
  ) => string | null;
  /** Set a document parameter's value by name (drives its bound node fields on the next rebuild). */
  setParameter: (name: string, value: number) => void;

  // --- Clip mutations (history-tracked) ---
  addClipFromAsset: (assetId: string, trackId: string, start: number) => string | null;
  addTextClip: (trackId: string, start: number) => string | null;
  moveClip: (clipId: string, newTrackId: string, newStart: number) => void;
  /** Ctrl+drag: the clip goes in at the cut nearest `time` on the track, and the gap it left closes (project.ts `rearrange`). */
  rearrangeClip: (clipId: string, trackId: string, time: number) => void;
  trimClip: (clipId: string, edge: "start" | "end", deltaSeconds: number) => void;
  /** A rolling edit (N): the cut at `edge` of the clip moves by `deltaSeconds`, the clip beside it gives or takes the
   *  same time, so nothing else moves. With no clip beside it, the edge trims. */
  rollEdit: (clipId: string, edge: "start" | "end", deltaSeconds: number) => void;
  splitAt: (time: number) => void;
  /** Which edit a drag on the timeline makes: move/trim, ripple trim (later clips follow), or slip (the picture moves
   *  inside the clip, which stays where it is). */
  editTool: EditTool;
  setEditTool: (tool: EditTool) => void;
  /** Slide what a clip shows: `delta` seconds of SOURCE time (positive shows later footage). Position and length stay. */
  slipClip: (clipId: string, delta: number) => void;
  /** Trim an edge and pull every later clip on the track with it (trim start or end, by `deltaSeconds`). */
  rippleTrimClip: (clipId: string, edge: "start" | "end", deltaSeconds: number) => void;
  /** Q / W: trim the selected clips' start (or end) to the playhead, closing the gap it leaves. */
  rippleTrimToPlayhead: (edge: "start" | "end") => void;
  /**
   * Unlink a video clip's soundtrack: a sound clip on an audio track plays it at the same place, and the picture's own
   * sound is silenced. Returns the sound clip's id; null when the clip has no sound (or its track is locked).
   */
  detachAudio: (clipId: string) => string | null;
  deleteSelected: () => void;
  rippleDeleteSelected: () => void;
  /** Break the links of the selected clips: each clip of a pair moves, trims and cuts on its own from then on. */
  unlinkSelected: () => void;
  /** Link the selected picture clip and sound clip as one pair (a new `link` name). */
  linkSelected: () => void;
  duplicateSelected: () => void;
  clipboard: Clip[];
  copySelected: () => void;
  cutSelected: () => void;
  paste: () => void;
  setClipTransform: (clipId: string, patch: Partial<Transform>) => void;
  setClipColor: (clipId: string, patch: Partial<ColorAdjust>) => void;
  setClipText: (clipId: string, patch: Partial<TextOptions>) => void;
  setClipProp: (
    clipId: string,
    patch: Partial<Pick<Clip, "opacity" | "volume" | "speed" | "name" | "transitionIn">>,
  ) => void;

  // --- Track ops ---
  addTrack: (kind: TrackKind) => void;
  removeTrack: (trackId: string) => void;
  setTrackProp: (
    trackId: string,
    patch: Partial<Pick<Track, "muted" | "hidden" | "locked" | "volume" | "name" | "height">>,
  ) => void;

  // --- Project ops ---
  renameProject: (name: string) => void;
  setProjectSettings: (patch: Partial<Project["settings"]>) => void;
  newProject: () => void;
  loadProject: (project: Project, assets: Record<string, MediaAsset>) => void;

  // --- History ---
  undo: () => void;
  redo: () => void;

  setExportState: (patch: Partial<ExportState>) => void;

  /**
   * The `Project` safe to PERSIST: the graph → project projection with NO solo overlay (the graph
   * already carries only the user's explicit mute intent). An exact `graphToProject` of the source.
   */
  projectForSave: () => Project;

  /** The canonical op-graph (THE source of truth) — persist / transport this directly. */
  getGraph: () => OpGraph;
  /** Replace the working document from a graph (reprojects the project + assets, resets history). */
  loadFromGraph: (graph: OpGraph) => void;
  /**
   * Load a document GRAPH together with an explicit live-asset map (File + object URLs). Unlike
   * {@link loadFromGraph} (which reprojects asset metadata off the graph with no live bytes), this keeps
   * the graph as the source of truth (parameters + nested-composition nodes intact) AND installs the
   * rebuilt runtime assets — how a video's declared graph is opened.
   */
  loadGraphWithAssets: (graph: OpGraph, assets: Record<string, MediaAsset>) => void;
  /**
   * Show `graph` as the document is now without an edit of its own (a video in code ran again): no history step.
   * `clear` drops the history, for another author's change (an undo would otherwise take that change back too).
   */
  adoptGraph: (graph: OpGraph, opts?: { clear?: boolean }) => void;

  // ── The source monitor and three-point editing (Premiere's Source monitor, insert and overwrite) ──
  /** The media open in the source monitor: its playhead and its in and out, in source seconds. Not the document's. */
  source: SourceView | null;
  /** Which monitor the monitor area shows, and which one I and O mark. */
  monitor: "program" | "source";
  /** The tracks a source edit goes to (source patching), by kind; null: the lowest unlocked one (V1, A1). */
  targets: { video: string | null; audio: string | null };
  /** Which halves of a video with sound a source edit takes: its picture (with its sound in the clip, when alone), its
   *  sound alone, or both as two linked clips. A sound or a still goes to its one kind whatever this says. */
  patched: { video: boolean; audio: boolean };
  openSource: (assetId: string, view?: Partial<Omit<SourceView, "assetId">>) => void;
  closeSource: () => void;
  setSourceTime: (t: number) => void;
  markSourceIn: (t?: number) => void;
  markSourceOut: (t?: number) => void;
  setMonitor: (m: "program" | "source") => void;
  /** The source monitor plays its media on its own (Space while it is the shown monitor). */
  sourcePlaying: boolean;
  /** The source playhead's rate while it plays: 1 is normal, 2/4/8 shuttle forward, negative runs backward. */
  sourceRate: number;
  setSourcePlaying: (p: boolean) => void;
  /** J / L in the source monitor: the program's shuttle ladder, on the source's own playhead. */
  shuttleSource: (dir: -1 | 1) => void;
  /** Patch `kind` to `trackId` (the cell at the left of its header) and turn that half of a video on. */
  setTarget: (kind: "video" | "audio", trackId: string | null) => void;
  /** Turn one half of a video with sound on or off; the last half on stays on. */
  togglePatch: (kind: "video" | "audio") => void;
  /** Insert (,) or overwrite (.) the source's in–out at the program's in point or playhead; false when refused.
   *  "fit" (fit to fill) is an overwrite of the program range at the rate the marked source needs. */
  editSource: (mode: ThreePointMode) => boolean;
  /** Match frame (F): open the media of the clip under the playhead in the source monitor at the same frame. */
  matchFrame: () => boolean;

  // ── Keyframes picked in the effect controls' lanes ──
  selectedKeyIds: string[];
  selectKeys: (ids: string[], mode?: "set" | "toggle") => void;
  /** Move keys of `clipId` by `delta` seconds from `base` (the clip's keyframes when the drag began), no history step. */
  liveMoveKeys: (clipId: string, base: import("../../types").KeyframeTrack[], ids: string[], delta: number) => void;
  /** Pick the keys of `props` on `clipId` whose time lies in [from, to] (a marquee in the key lane); `add` keeps the picked keys. */
  marqueeKeys: (clipId: string, props: string[], from: number, to: number, add?: boolean) => void;
  /** Drag one handle of a key's Bezier (0: leaving the key, 1: arriving at the next), as fractions of the segment; no history step. */
  liveSetBezierHandle: (clipId: string, property: string, keyId: string, handle: 0 | 1, x: number, y: number) => void;
  deleteSelectedKeys: () => boolean;
  keyClipboard: { property: string; time: number; value: number; easing: EasingKind; bezier?: number[] }[];
  copySelectedKeys: () => boolean;
  /** Paste the copied keys into the selected clip, the first one at the playhead. */
  pasteKeys: () => boolean;
  setKeysEasing: (easing: EasingKind, bezier?: [number, number, number, number]) => void;
}

export interface SourceView {
  assetId: string;
  time: number;
  in: number | null;
  out: number | null;
}

/** The track a source edit of `kind` goes to: the targeted one, else the lowest unlocked one of that kind. */
export function effectiveTarget(s: Pick<EditorState, "project" | "targets">, kind: "video" | "audio"): string | null {
  const id = s.targets[kind];
  if (id && s.project.tracks.some((t) => t.id === id && t.kind === kind)) return id;
  return homeTrack(s.project.tracks, kind)?.id ?? null;
}

// ── Commit helpers ───────────────────────────────────────────────────────────
/**
 * Commit a new graph as a HISTORY step: push the prior graph onto `past` (unless coalescing a run of
 * same-key edits), recompute the derived project, and mark dirty. Returns a partial state for `set`.
 */
function commitGraph(s: EditorState, nextGraph: OpGraph, coalesce?: string): Partial<EditorState> {
  if (nextGraph === s.graph) return {};
  // An edit made while an artboard is chosen lands on that artboard's overrides (artboards.ts).
  nextGraph = routeToArtboard(s.graph, nextGraph, s.activeArtboard);
  const keep = coalesce && s._coalesce === coalesce;
  const past = keep ? s.past : [...s.past, s.graph].slice(-HISTORY_LIMIT);
  return {
    graph: nextGraph,
    project: deriveProject(nextGraph, s.soloTrackIds, s.activeArtboard),
    past,
    future: [],
    _coalesce: coalesce ?? null,
    dirty: true,
  };
}

/** Commit a new graph WITHOUT a history step (interactive live drags) — reprojects, marks dirty. */
function liveGraph(s: EditorState, nextGraph: OpGraph): Partial<EditorState> {
  if (nextGraph === s.graph) return {};
  // An edit made while an artboard is chosen lands on that artboard's overrides (artboards.ts).
  nextGraph = routeToArtboard(s.graph, nextGraph, s.activeArtboard);
  return {
    graph: nextGraph,
    project: deriveProject(nextGraph, s.soloTrackIds, s.activeArtboard),
    dirty: true,
    _coalesce: null,
  };
}

/**
 * Where a key made at the playhead goes in the clip: on the sequence's frame grid, so the code says `time={1}`, not the
 * sum of a run of frame steps (0.9999999999999999).
 */
function keyTime(s: { currentTime: number; project: Project }, clip: Clip): number {
  const fps = s.project.settings.fps || 30;
  return clamp(Math.round((s.currentTime - clip.start) * fps) / fps, 0, clip.duration);
}

/** How long the source of a clip runs, in source seconds (a still or a title: without end). */
function sourceLength(s: Pick<EditorState, "assets">, clip: Clip): number {
  const asset = clip.assetId ? s.assets[clip.assetId] : undefined;
  return asset && asset.kind !== "image" ? asset.duration : Infinity;
}

const MIN_DUR = 0.05;

/**
 * A trim of one edge of `clip` toward `delta` timeline seconds, held to the clip's minimum length, its source and the
 * timeline's start: the clip's new fields and the delta it took. null: a clip beside it is in the way.
 */
function trimOne(track: Track, clip: Clip, edge: "start" | "end", delta: number, sourceDuration: number): { patch: Partial<Clip>; applied: number } | null {
  if (edge === "start") {
    let newStart = clip.start + delta;
    let newInPoint = clip.inPoint + delta * clip.speed;
    if (newInPoint < 0) {
      newStart += -newInPoint / clip.speed;
      newInPoint = 0;
    }
    newStart = clamp(newStart, 0, clip.start + clip.duration - MIN_DUR);
    newInPoint = clip.inPoint + (newStart - clip.start) * clip.speed;
    const newDuration = clip.start + clip.duration - newStart;
    if (overlaps(track, { ...clip, start: newStart, duration: newDuration }, clip.id)) return null;
    return { patch: { inPoint: newInPoint, start: newStart, duration: newDuration }, applied: newStart - clip.start };
  }
  let newDuration = Math.max(MIN_DUR, clip.duration + delta);
  if (Number.isFinite(sourceDuration) && clip.inPoint + newDuration * clip.speed > sourceDuration) newDuration = (sourceDuration - clip.inPoint) / clip.speed;
  if (overlaps(track, { ...clip, duration: newDuration }, clip.id)) return null;
  return { patch: { duration: newDuration }, applied: newDuration - clip.duration };
}

/**
 * The delta every clip of a linked edit can take: each `limit` says how far its clip goes toward a delta; the edit
 * takes the shortest, so a pair stays in sync. null: one of them cannot take the edit at all.
 */
function commonDelta(delta: number, limits: ((d: number) => number | null)[]): number | null {
  let d = delta;
  for (let pass = 0; pass < 2; pass++)
    for (const limit of limits) {
      const got = limit(d);
      if (got === null) return null;
      if (Math.abs(got) < Math.abs(d) - 1e-12) d = Math.sign(d) === Math.sign(got) ? got : 0;
    }
  return d;
}

/** Whether clips of these kinds can be linked: one picture (a video or a still) and one sound. */
export function linkablePair(kinds: string[]): boolean {
  return kinds.length === 2 && kinds.includes("audio") && kinds.some((k) => k === "video" || k === "image");
}

/** The members of `clipId`'s edit: the clip and the other clips of its link, each with its track. */
function membersOf(project: Project, clipId: string): { track: Track; clip: Clip }[] {
  const found = findClip(project, clipId);
  return found ? [found, ...partnersOf(project, clipId)] : [];
}

/**
 * New link names for copies of clips: the copies of one pair are a pair of their own. `from` is each copy's source
 * start where copies may land apart (a duplicate or a paste placed where there is room): a copy whose partners were
 * not copied, or did not move as far as it did, is a clip on its own.
 */
function renameLinks(project: Project, clips: Clip[], from?: Map<Clip, number>): void {
  for (const c of clips) {
    if (!c.link) continue;
    const pair = clips.filter((x) => x.link === c.link);
    const moved = (x: Clip) => x.start - (from?.get(x) ?? x.start);
    if (pair.length < 2 || pair.some((x) => Math.abs(moved(x) - moved(pair[0]!)) > 1e-6)) for (const x of pair) x.link = undefined;
  }
  const used = linksOf(project);
  const fresh = new Map<string, string>();
  for (const c of clips) {
    if (!c.link) continue;
    let name = fresh.get(c.link);
    if (!name) fresh.set(c.link, (name = unusedLink(used)));
    c.link = name;
  }
}

const INITIAL_GRAPH = projectToGraph(createProject(), {});

const editorState: StateCreator<EditorState> = (rawSet, get) => {
  // Each action runs with the chosen artboard in reach of `editClipNode` (below), so its clip edits are made on what
  // that artboard shows. A store action is synchronous, so the artboard is the one of the state it runs on.
  const set: typeof rawSet = ((partial: unknown, replace?: boolean) =>
    rawSet((s: EditorState) => {
      const outer = editingOn;
      editingOn = s.activeArtboard;
      try {
        return typeof partial === "function" ? (partial as (s: EditorState) => Partial<EditorState>)(s) : (partial as Partial<EditorState>);
      } finally {
        editingOn = outer;
      }
    }, replace as false)) as typeof rawSet;
  return {
  graph: INITIAL_GRAPH,
  project: deriveProject(INITIAL_GRAPH, []),
  assets: {},
  currentTime: 0,
  playing: false,
  playRate: 1,
  editTool: "select",
  loop: false,
  rangeIn: null,
  rangeOut: null,
  selectedClipIds: [],
  selectedTrackId: null,
  clipboard: [],
  pixelsPerSecond: 80,
  viewWidth: 0,
  fitCount: 0,
  scrollX: 0,
  snapping: true,
  rightTab: "controls",
  viewerMode: "program",
  midiView: "piano",
  soloTrackIds: [],
  focusedClipId: null,
  motionPathEdit: false,
  showGizmo: true,
  past: [],
  future: [],
  _coalesce: null,
  dirty: false,
  exportState: { active: false, progress: 0, phase: "" },
  source: null,
  monitor: "program",
  sourcePlaying: false,
  sourceRate: 1,
  targets: { video: null, audio: null },
  // A video with sound brings both halves by default, as Premiere's and Resolve's patching does.
  patched: { video: true, audio: true },
  selectedKeyIds: [],
  keyClipboard: [],
  instanceResolver: EMPTY_INSTANCE_RESOLVER,
  resolverVersion: 0,
  setInstanceResolver: (resolver) =>
    set((s) => ({ instanceResolver: resolver, resolverVersion: s.resolverVersion + 1 })),

  renderableResolver: NO_RENDERABLE_RESOLVER,
  setRenderableResolver: (resolver) =>
    set((s) => ({ renderableResolver: resolver, resolverVersion: s.resolverVersion + 1 })),

  mutate: (fn, opts) => set((s) => commitGraph(s, fn(s.graph), opts?.coalesce)),
  reset: (graph) =>
    set({
      graph,
      project: deriveProject(graph, []),
      activeArtboard: null,
      past: [],
      future: [],
      _coalesce: null,
      dirty: false,
    }),
  markSaved: () => set({ dirty: false }),

  addAssets: (assets) =>
    set((s) => {
      const next = { ...s.assets };
      for (const a of assets) next[a.id] = a;
      return { assets: next };
    }),

  mergeAsset: (assetId, patch) =>
    set((s) => {
      const cur = s.assets[assetId];
      if (!cur) return {};
      return { assets: { ...s.assets, [assetId]: { ...cur, ...patch } } };
    }),

  removeAsset: (assetId) =>
    set((s) => {
      const next = { ...s.assets };
      delete next[assetId];
      // Remove clip nodes referencing it, then its source node (edges prune automatically).
      let g = s.graph;
      for (const t of s.project.tracks)
        for (const c of t.clips) if (c.assetId === assetId) g = removeClipNode(g, c.id);
      g = removeNode(g, sourceNodeId(assetId));
      return { assets: next, ...commitGraph(s, g) };
    }),

  setCurrentTime: (t) => set({ currentTime: Math.max(0, t) }),
  // Any way of stopping or starting from rest returns the rate to 1×: Space always means "play normally".
  setPlaying: (p) => set((s) => (p ? { playing: true } : { playing: false, playRate: 1 })),
  togglePlay: () => set((s) => (s.playing ? { playing: false, playRate: 1 } : { playing: true, playRate: 1 })),
  shuttle: (dir) =>
    set((s) => {
      const rate = shuttleRate(s.playing ? s.playRate : 0, dir);
      return rate === 0 ? { playing: false, playRate: 1 } : { playing: true, playRate: rate };
    }),
  stopShuttle: () => set({ playing: false, playRate: 1 }),
  setLoop: (l) => set({ loop: l }),
  setRangeIn: (t) =>
    set((s) => {
      const v = Math.max(0, t ?? s.currentTime);
      return { rangeIn: v, rangeOut: s.rangeOut != null && s.rangeOut > v ? s.rangeOut : null };
    }),
  setRangeOut: (t) =>
    set((s) => {
      const v = Math.max(0, t ?? s.currentTime);
      return { rangeOut: v, rangeIn: s.rangeIn != null && s.rangeIn < v ? s.rangeIn : null };
    }),
  clearRange: () => set({ rangeIn: null, rangeOut: null }),

  selectClip: (clipId, additive = false) =>
    set((s) => {
      if (clipId === null) return { selectedClipIds: [], selectedKeyIds: [] };
      // A linked picture and sound are picked together, and leave a selection together.
      const group = withLinked(s.project, [clipId]);
      if (additive) {
        const has = s.selectedClipIds.includes(clipId);
        return {
          selectedKeyIds: [],
          selectedClipIds: has
            ? s.selectedClipIds.filter((id) => !group.includes(id))
            : [...s.selectedClipIds, ...group.filter((id) => !s.selectedClipIds.includes(id))],
        };
      }
      // A clip picked while the dock shows the media or the mixer brings its effect controls forward; the colour and
      // effects panels stay, since one works through clips there.
      // A clip picked in the sequence brings the program monitor back (the source shares its place).
      return { selectedClipIds: group, monitor: "program", ...(s.selectedClipIds[0] === clipId ? {} : { selectedKeyIds: [] }), ...(s.rightTab === "project" || s.rightTab === "audio" ? { rightTab: "controls" } : {}) };
    }),
  selectTrack: (trackId) => set({ selectedTrackId: trackId }),
  clearSelection: () => set({ selectedClipIds: [] }),

  setZoom: (pps) => set({ pixelsPerSecond: clamp(pps, 4, 600) }),
  zoomBy: (factor) => set((s) => ({ pixelsPerSecond: clamp(s.pixelsPerSecond * factor, 4, 600) })),
  setViewWidth: (w) => set((s) => (Math.abs(s.viewWidth - w) < 1 ? {} : { viewWidth: w })),
  zoomToFit: () =>
    set((s) => {
      const dur = projectDuration(s.project);
      if (dur <= 0 || s.viewWidth <= 0) return {};
      return {
        pixelsPerSecond: clamp((s.viewWidth - 32) / dur, 4, 600),
        scrollX: 0,
        fitCount: s.fitCount + 1,
      };
    }),
  setScrollX: (x) => set({ scrollX: Math.max(0, x) }),
  toggleSnapping: () => set((s) => ({ snapping: !s.snapping })),
  setRightTab: (tab) => set({ rightTab: tab }),
  showControls: () => set({ rightTab: "controls" }),
  setViewerMode: (mode) => set({ viewerMode: mode }),
  setMidiView: (view) => set({ midiView: view }),
  toggleSolo: (trackId) =>
    set((s) => {
      const has = s.soloTrackIds.includes(trackId);
      const next = has
        ? s.soloTrackIds.filter((id) => id !== trackId)
        : [...s.soloTrackIds, trackId];
      // Solo is a transient projection overlay — re-derive the project, never touch the graph.
      return { soloTrackIds: next, project: deriveProject(s.graph, next, s.activeArtboard) };
    }),
  setTrackMuted: (trackId, muted) =>
    // Write the user's explicit intent to the graph; the solo overlay (if any) still masks it in the view.
    set((s) =>
      commitGraph(
        s,
        editTrackNode(s.graph, trackId, (t) => {
          t.muted = muted;
        }),
      ),
    ),
  focusClip: (clipId, mode) =>
    set(() => {
      if (clipId === null) return { focusedClipId: null, viewerMode: "program" };
      return { focusedClipId: clipId, viewerMode: mode ?? "program" };
    }),

  editClip: (clipId, recipe) => set((s) => commitGraph(s, editClipNode(s.graph, clipId, recipe))),

  replaceClipMedia: (clipId, assetId) => {
    const s = get();
    const asset = s.assets[assetId];
    const clip = findClip(s.project, clipId)?.clip;
    if (!asset || !clip) return false;
    if (s.activeArtboard) {
      // On an artboard the clip shows another file there only: its length, name and other artboards stay.
      if (!clip.assetId || clip.kind !== asset.kind) return false;
      const name = s.activeArtboard;
      const g = editClipNode(ensureSourceNode(s.graph, asset), clipId, (c) => {
        const o = { ...(c.overrides?.[name] ?? {}) };
        if (asset.id === c.assetId) delete o.assetId;
        else o.assetId = asset.id;
        const rest = { ...(c.overrides ?? {}) };
        delete rest[name];
        const overrides = Object.keys(o).length ? { ...rest, [name]: o } : rest;
        c.overrides = Object.keys(overrides).length ? overrides : undefined;
      });
      set(commitGraph(s, g));
      return true;
    }
    const next = replaceClipMedia(s.graph, clipId, asset, clip.assetId ? s.assets[clip.assetId] : undefined);
    if (!next) return false;
    set(commitGraph(s, next));
    return true;
  },

  setArtboardCrop: (clipId, crop, coalesce) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          if (c.kind !== "renderable" || !c.renderable) return;
          const { crop: _was, ...rest } = c.renderable;
          c.renderable = crop ? { ...rest, crop: { x: crop.x, y: crop.y, width: crop.width, height: crop.height } } : rest;
        }),
        coalesce,
      ),
    ),

  setArtboardInput: (clipId, name, value, coalesce) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          if (c.kind !== "renderable" || !c.renderable) return;
          const { [name]: _was, ...rest } = c.renderable.ref.overrides ?? {};
          const overrides = value === undefined ? rest : { ...rest, [name]: value };
          const { overrides: _old, ...ref } = c.renderable.ref;
          c.renderable = { ...c.renderable, ref: Object.keys(overrides).length ? { ...ref, overrides } : ref };
        }),
        coalesce,
      ),
    ),

  activeArtboard: null,
  setActiveArtboard: (name) =>
    set((s) => {
      const active = artboardOf(graphToProject(s.graph).project, name)?.name ?? null;
      return { activeArtboard: active, project: deriveProject(s.graph, s.soloTrackIds, active), _coalesce: null };
    }),
  addArtboard: (artboard) => {
    const s = get();
    if (!artboard.name || artboardOf(graphToProject(s.graph).project, artboard.name)) return false;
    // Made on the video itself: an artboard is not a clip's override.
    const g = editComposite(s.graph, (m) => void (m.artboards = [...(m.artboards ?? []), { name: artboard.name, width: artboard.width, height: artboard.height }]));
    set({ ...commitGraph({ ...s, activeArtboard: null }, g), activeArtboard: artboard.name, project: deriveProject(g, s.soloTrackIds, artboard.name) });
    return true;
  },
  renameArtboard: (from, to) => {
    const s = get();
    // Made on the video and its clips' overrides as they are: not an edit on the chosen artboard.
    const g = renameArtboard(s.graph, from, to);
    if (!g) return false;
    const active = s.activeArtboard === from ? to : s.activeArtboard;
    set({ ...commitGraph({ ...s, activeArtboard: null }, g), activeArtboard: active, project: deriveProject(g, s.soloTrackIds, active) });
    return true;
  },
  removeArtboard: (name) =>
    set((s) => {
      let g = editComposite(s.graph, (m) => void (m.artboards = (m.artboards ?? []).filter((a) => a.name !== name)));
      for (const t of graphToProject(g).project.tracks)
        for (const c of t.clips)
          if (c.overrides?.[name] || c.effects?.some((e) => e.overrides?.[name])) g = editClipNode(g, c.id, (x) => void Object.assign(x, dropArtboard(x, name), { overrides: dropArtboard(x, name).overrides }));
      const active = s.activeArtboard === name ? null : s.activeArtboard;
      return { ...commitGraph({ ...s, activeArtboard: null }, g), activeArtboard: active, project: deriveProject(g, s.soloTrackIds, active) };
    }),
  setCompositionArtboard: (clipId, artboard) =>
    set((s) => {
      const precomp = precompClipMap(s.graph)[clipId];
      if (!precomp || (precomp.ref.artboard ?? null) === artboard) return s;
      const { artboard: _was, ...ref } = precomp.ref;
      return commitGraph(s, setLiterals(s.graph, precomp.instanceId, { [INSTANCE_REF_KEY]: artboard ? { ...ref, artboard } : ref }));
    }),
  resetClipOverride: (clipId, paths) =>
    set((s) => {
      const name = s.activeArtboard;
      if (!name) return {};
      return commitGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          const next = resetOverride(c, name, paths);
          Object.assign(c, next, { overrides: next.overrides });
        }),
      );
    }),

  addMarker: (time) =>
    set((s) => {
      const at = Math.max(0, time ?? s.currentTime);
      const colors = ["#f5d76e", "#6d5efc", "#19a974", "#ec4899", "#ef4444", "#14b8a6"];
      return commitGraph(
        s,
        editComposite(s.graph, (m) => {
          const markers = m.markers ? [...m.markers] : [];
          markers.push({
            id: uid("mk"),
            time: at,
            name: `Marker ${markers.length + 1}`,
            color: colors[markers.length % colors.length],
          });
          markers.sort((a, b) => a.time - b.time);
          m.markers = markers;
        }),
      );
    }),
  removeMarker: (id) =>
    set((s) =>
      commitGraph(
        s,
        editComposite(s.graph, (m) => {
          if (m.markers) m.markers = m.markers.filter((x) => x.id !== id);
        }),
      ),
    ),
  updateMarker: (id, patch) =>
    set((s) =>
      commitGraph(
        s,
        editComposite(s.graph, (m) => {
          const mk = m.markers?.find((x) => x.id === id);
          if (mk) {
            Object.assign(mk, patch);
            m.markers!.sort((a, b) => a.time - b.time);
          }
        }),
      ),
    ),
  seekMarker: (dir) =>
    set((s) => {
      const markers = (s.project.markers ?? []).slice().sort((a, b) => a.time - b.time);
      if (!markers.length) return {};
      const eps = 1e-3;
      const target =
        dir > 0
          ? markers.find((m) => m.time > s.currentTime + eps)
          : [...markers].reverse().find((m) => m.time < s.currentTime - eps);
      if (target) return { currentTime: target.time, playing: false };
      return {};
    }),

  kfEasing: "easeInOut",
  setKfEasing: (e) => set({ kfEasing: e }),
  setMotionPathEdit: (b) => set({ motionPathEdit: b }),
  setShowGizmo: (b) => set({ showGizmo: b }),
  snapshotHistory: () =>
    set((s) => ({ past: [...s.past, s.graph].slice(-HISTORY_LIMIT), future: [], _coalesce: null })),
  liveSetTransform: (clipId, patch) =>
    set((s) =>
      liveGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          Object.assign(c.transform, patch);
        }),
      ),
    ),
  liveSetEffectParams: (clipId, effectId, patch) =>
    set((s) =>
      liveGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          const fx = c.effects.find((e) => e.id === effectId);
          if (fx) Object.assign(fx.params, patch);
        }),
      ),
    ),
  setAnimatable: (clipId, property, value) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const animated = !!getTrack(clip, property)?.keys.length;
          if (animated) {
            const local = keyTime(s, clip);
            upsertKeyframe(clip, property, local, value, s.kfEasing);
          } else {
            setStaticValue(clip, property, value);
          }
        }),
      ),
    ),
  toggleKeyframe: (clipId, property) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const local = keyTime(s, clip);
          if (keyframeAt(clip, property, local)) removeKeyframe(clip, property, local);
          else
            upsertKeyframe(
              clip,
              property,
              local,
              effectiveValue(clip, property, local),
              s.kfEasing,
            );
        }),
      ),
    ),
  clearKeyframes: (clipId, property) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          if (clip.keyframes)
            clip.keyframes = clip.keyframes.filter((t) => t.property !== property);
        }),
      ),
    ),
  setKeyframeEasing: (clipId, property, easing) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const track = getTrack(clip, property);
          if (track) for (const k of track.keys) k.easing = easing;
        }),
      ),
    ),
  addKeyframeAt: (clipId, property, time, value) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) =>
          upsertKeyframe(clip, property, time, value, s.kfEasing),
        ),
      ),
    ),
  removeKeyframeById: (clipId, property, keyId) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => deleteKeyframeById(clip, property, keyId)),
      ),
    ),
  liveEditKeyframe: (clipId, property, keyId, patch) =>
    set((s) =>
      liveGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => editKeyframeById(clip, property, keyId, patch)),
      ),
    ),
  setMotionKeyframe: (clipId, localTime, x, y) =>
    set((s) =>
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const t = clamp(localTime, 0, clip.duration);
          upsertKeyframe(clip, "transform.x", t, x, s.kfEasing);
          upsertKeyframe(clip, "transform.y", t, y, s.kfEasing);
        }),
      ),
    ),

  editMasterEffects: (recipe) =>
    set((s) =>
      commitGraph(
        s,
        editComposite(s.graph, (m) => {
          m.masterEffects = recipe(m.masterEffects ?? []);
        }),
      ),
    ),
  editTrackEffects: (trackId, recipe) =>
    set((s) =>
      commitGraph(
        s,
        editTrackNode(s.graph, trackId, (t) => {
          t.audioEffects = recipe(t.audioEffects ?? []);
        }),
      ),
    ),
  addAnnotationSticker: (sourceClip, tracker) =>
    set((s) => {
      const count = s.project.tracks.filter((t) => t.name.startsWith("Anno")).length + 1;
      const track = createTrack("video", `Anno ${count}`);
      const firstAudio = s.project.tracks.findIndex((t) => t.kind === "audio");
      const index = firstAudio === -1 ? s.project.tracks.length : firstAudio;
      const sticker = createShapeClip(
        track.id,
        sourceClip.start,
        { kind: "arrow", fill: tracker.color },
        sourceClip.duration,
      );
      sticker.followTrackerId = tracker.id;
      sticker.transform.scaleX = 0.25;
      sticker.transform.scaleY = 0.25;
      sticker.name = `→ ${tracker.name}`;
      let g = insertTrackNode(s.graph, track, index);
      g = addClipNode(g, sticker);
      return commitGraph(s, g);
    }),

  addShapeClip: (trackId, start, sticker) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === trackId && t.kind === "video");
    if (!track) return null;
    const clip = createShapeClip(trackId, Math.max(0, start), sticker);
    const g = placeOverlay(s, track, clip);
    set(commitGraph(s, addClipNode(g, clip)));
    set({ selectedClipIds: [clip.id] });
    return clip.id;
  },

  addAdjustmentClip: (trackId, start) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === trackId && t.kind === "video");
    if (!track) return null;
    const clip = createAdjustmentClip(trackId, Math.max(0, start));
    const g = placeOverlay(s, track, clip);
    set(commitGraph(s, addClipNode(g, clip)));
    set({ selectedClipIds: [clip.id], rightTab: "controls" });
    return clip.id;
  },

  addArtboardClip: (trackId, start, renderable, name) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === trackId && t.kind === "video");
    if (!track) return null;
    const clip = createRenderableClip(trackId, Math.max(0, start), renderable);
    if (name) clip.name = name;
    const g = placeOverlay(s, track, clip);
    set(commitGraph(s, addClipNode(g, clip)));
    set({ selectedClipIds: [clip.id], rightTab: "controls" });
    return clip.id;
  },

  addMidiClip: (trackId, start) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === trackId && t.kind === "midi");
    if (!track) return null;
    const clip = createMidiClip(trackId, Math.max(0, start));
    clip.start = resolvePlacement(track, clip);
    set(commitGraph(s, addClipNode(s.graph, clip)));
    set({ selectedClipIds: [clip.id] });
    return clip.id;
  },

  addMidiTrackAndClip: (start) => {
    const s = get();
    const count = s.project.tracks.filter((t) => t.kind === "midi").length + 1;
    const track = createTrack("midi", `M${count}`);
    const clip = createMidiClip(track.id, Math.max(0, start));
    let g = insertTrackNode(s.graph, track, s.project.tracks.length);
    g = addClipNode(g, clip);
    set(commitGraph(s, g));
    set({ selectedClipIds: [clip.id] });
    return track.id;
  },

  importInstanceComposition: (ref, opts) => {
    const s = get();
    // Prefer the selected track when it is a video track; otherwise a fresh video track is created.
    const active =
      s.selectedTrackId &&
      s.project.tracks.find((t) => t.id === s.selectedTrackId && t.kind === "video")
        ? s.selectedTrackId
        : undefined;
    const { graph, clipId } = instanceNestedComposition(s.graph, ref, {
      overrides: opts?.overrides,
      sub: opts?.sub,
      trackId: active,
      start: s.currentTime,
    });
    set(commitGraph(s, graph));
    set({ selectedClipIds: [clipId] });
    return clipId;
  },

  setParameter: (name, value) =>
    set((s) => commitGraph(s, setGraphInputValue(s.graph, name, value), `param:${name}`)),

  addClipFromAsset: (assetId, trackId, start) => {
    const s = get();
    const asset = s.assets[assetId];
    const track = s.project.tracks.find((t) => t.id === trackId);
    if (!asset || !track) return null;
    // Audio assets only go on audio tracks; visual on video tracks.
    const wantsAudioTrack = asset.kind === "audio";
    if (wantsAudioTrack !== (track.kind === "audio")) return null;

    const clip = clipFromAsset(asset, trackId, Math.max(0, start));
    clip.start = resolvePlacement(track, clip);
    let g = addClipNode(s.graph, clip, asset);
    // The first picture in an untouched sequence sets its frame size (one undo step with the clip).
    const size = s.project.tracks.some((t) => t.clips.length)
      ? null
      : sizeFromFirstClip(s.project.settings, asset);
    if (size)
      g = editComposite(g, (m) => {
        m.settings = { ...m.settings, ...size };
      });
    set(commitGraph(s, g));
    set({ selectedClipIds: [clip.id] });
    return clip.id;
  },

  addTextClip: (trackId, start) => {
    const s = get();
    const track = s.project.tracks.find((t) => t.id === trackId);
    if (!track || track.kind !== "video") return null;
    const clip = createTextClip(trackId, Math.max(0, start));
    // The default size is a 1080-line frame's: a title in another frame is the same part of its height.
    const height = s.project.settings.height;
    if (clip.text && height && height !== 1080) clip.text.fontSize = Math.max(8, Math.round((clip.text.fontSize * height) / 1080));
    const g = placeOverlay(s, track, clip);
    set(commitGraph(s, addClipNode(g, clip)));
    set({ selectedClipIds: [clip.id] });
    return clip.id;
  },

  moveClip: (clipId, newTrackId, newStart) =>
    set((s) => {
      const found = findClip(s.project, clipId);
      if (!found) return {};
      const targetTrack = s.project.tracks.find((t) => t.id === newTrackId);
      if (!targetTrack) return {};
      // Disallow moving across incompatible track kinds.
      if (!clipFitsTrack(targetTrack.kind, found.clip.kind)) return {};
      if (targetTrack.locked || found.track.locked) return {};

      // The clip's own values: a clip is written whole, and on an artboard s.project shows that artboard's.
      const moved = deepClone(ownClip(s, found.clip));
      moved.start = Math.max(0, newStart);
      moved.trackId = newTrackId;
      moved.start = resolvePlacement(targetTrack, moved, clipId);
      // The other clips of its link move by as much on their own tracks; none goes before the start, and a move that
      // would lay one over another clip does not happen (the pair stays in sync).
      const partners = partnersOf(s.project, clipId);
      if (partners.some((p) => p.track.locked)) return {};
      const delta = Math.max(moved.start - found.clip.start, ...partners.map((p) => -p.clip.start));
      moved.start = found.clip.start + delta;
      if (partners.length && overlaps(targetTrack, moved, clipId)) return {};
      if (partners.some((p) => overlaps(p.track, { ...p.clip, start: p.clip.start + delta }, p.clip.id))) return {};
      let g = s.graph;
      if (found.track.id !== newTrackId) g = moveClipNode(g, clipId, found.track.id, newTrackId);
      g = writeClip(g, moved);
      if (Math.abs(delta) > 1e-9)
        for (const p of partners)
          g = editClipNode(g, p.clip.id, (c) => {
            c.start = p.clip.start + delta;
          });
      return commitGraph(s, g);
    }),

  rearrangeClip: (clipId, trackId, time) =>
    set((s) => {
      const found = findClip(s.project, clipId);
      const target = s.project.tracks.find((t) => t.id === trackId);
      if (!found || !target || !clipFitsTrack(target.kind, found.clip.kind) || target.locked || found.track.locked) return {};
      const starts = rearrange(s.project.tracks, clipId, trackId, time);
      if (!starts) return {};
      // The other clips of its link go in at the same time on their own tracks, where that time is a cut or a gap too
      // (a time inside a clip there would split the pair); else nothing moves.
      const at = starts.get(clipId)!;
      for (const p of partnersOf(s.project, clipId)) {
        if (p.track.locked) return {};
        const own = at + (p.clip.start - found.clip.start);
        const theirs = rearrange(s.project.tracks, p.clip.id, p.track.id, own);
        if (!theirs || Math.abs(theirs.get(p.clip.id)! - own) > 1e-6) return {};
        for (const [id, start] of theirs) starts.set(id, start);
      }
      let g = s.graph;
      if (found.track.id !== trackId) g = moveClipNode(g, clipId, found.track.id, trackId);
      for (const [id, start] of starts)
        if (Math.abs((findClip(s.project, id)?.clip.start ?? -1) - start) > 1e-9)
          g = editClipNode(g, id, (c) => {
            c.start = Math.max(0, start);
          });
      return commitGraph(s, g);
    }),

  trimClip: (clipId, edge, deltaSeconds) =>
    set((s) => {
      // The clip and the other clips of its link trim the same edge by the same time.
      const members = membersOf(s.project, clipId);
      if (!members.length || members.some((m) => m.track.locked)) return {};
      const d = commonDelta(deltaSeconds, members.map((m) => (x) => trimOne(m.track, m.clip, edge, x, sourceLength(s, m.clip))?.applied ?? null));
      if (d === null || Math.abs(d) < 1e-9) return {};
      let g = s.graph;
      for (const m of members) {
        const r = trimOne(m.track, m.clip, edge, d, sourceLength(s, m.clip));
        if (!r) return {};
        g = editClipNode(g, m.clip.id, (c) => void Object.assign(c, r.patch));
      }
      return commitGraph(s, g);
    }),

  rollEdit: (clipId, edge, deltaSeconds) =>
    set((s) => {
      // Each clip of the link rolls its own cut on its own track by the same time; a clip with no clip beside it at
      // that edge trims it.
      const members = membersOf(s.project, clipId);
      if (!members.length || members.some((m) => m.track.locked)) return {};
      const cuts = members.map((m) => {
        const other = rollNeighbour(m.track.clips, m.clip, edge);
        return { ...m, left: other ? (edge === "end" ? m.clip : other) : null, right: other ? (edge === "end" ? other : m.clip) : null };
      });
      const d = commonDelta(
        deltaSeconds,
        cuts.map((c) => (x) => (c.left && c.right ? rollDelta(c.left, c.right, x, sourceLength(s, c.left)) : (trimOne(c.track, c.clip, edge, x, sourceLength(s, c.clip))?.applied ?? null))),
      );
      if (d === null || Math.abs(d) < 1e-9) return {};
      let g = s.graph;
      for (const c of cuts) {
        if (c.left && c.right) {
          const { left, right } = c;
          g = editClipNode(g, left.id, (x) => {
            x.duration = left.duration + d;
          });
          g = editClipNode(g, right.id, (x) => {
            x.start = right.start + d;
            x.duration = right.duration - d;
            x.inPoint = right.inPoint + d * right.speed;
          });
        } else {
          const r = trimOne(c.track, c.clip, edge, d, sourceLength(s, c.clip));
          if (!r) return {};
          g = editClipNode(g, c.clip.id, (x) => void Object.assign(x, r.patch));
        }
      }
      return commitGraph(s, g);
    }),

  splitAt: (time) =>
    set((s) => {
      // A cut of a linked clip cuts every clip of its link.
      const ids = withLinked(s.project, s.selectedClipIds);
      let g = s.graph;
      const rights: Clip[] = [];
      for (const track of s.project.tracks) {
        if (track.locked) continue;
        for (const clip of track.clips) {
          const within = time > clip.start + 1e-4 && time < clip.start + clip.duration - 1e-4;
          const eligible = ids.length === 0 || ids.includes(clip.id);
          if (!within || !eligible) continue;
          const leftDur = time - clip.start;
          const right: Clip = deepClone(ownClip(s, clip));
          right.id = uid("clip");
          right.trackId = track.id;
          right.start = time;
          right.duration = clip.duration - leftDur;
          right.inPoint = clip.inPoint + leftDur * clip.speed;
          right.transitionIn = { kind: "none", duration: 0 };
          g = editClipNode(g, clip.id, (c) => {
            c.duration = leftDur;
          });
          rights.push(right);
        }
      }
      if (!rights.length) return {};
      // The left parts keep the pair's name; the right parts are a pair of their own, under a new name. A right part
      // whose partner was not cut (a pair out of sync) is a clip on its own.
      renameLinks(s.project, rights);
      for (const right of rights) g = addClipNode(g, right, right.assetId ? s.assets[right.assetId] : undefined);
      return commitGraph(s, g);
    }),

  // The type tool places a title on the program monitor: it brings that monitor back.
  setEditTool: (tool) => set(tool === "type" ? { editTool: tool, monitor: "program" } : { editTool: tool }),

  slipClip: (clipId, delta) =>
    set((s) => {
      const found = findClip(s.project, clipId);
      if (!found || found.track.locked) return {};
      const clip = found.clip;
      if (clip.kind !== "video" && clip.kind !== "audio") return {};
      const asset = clip.assetId ? s.assets[clip.assetId] : undefined;
      const sourceDuration = asset ? asset.duration : Infinity;
      const inPoint = slipInPoint(clip, delta, sourceDuration);
      if (Math.abs(inPoint - clip.inPoint) < 1e-6) return {};
      // One drag is one undo step: coalesce the run of slips of this clip.
      return commitGraph(
        s,
        editClipNode(s.graph, clipId, (c) => {
          c.inPoint = inPoint;
        }),
        `slip:${clipId}`,
      );
    }),

  rippleTrimClip: (clipId, edge, deltaSeconds) =>
    set((s) => {
      // The clip and the other clips of its link trim by the same time, and each track closes up behind its own.
      const members = membersOf(s.project, clipId);
      if (!members.length || members.some((m) => m.track.locked)) return {};
      const patchOf = (m: { clip: Clip }, x: number) => rippleTrimPatch(m.clip, edge, x, sourceLength(s, m.clip));
      const d = commonDelta(
        deltaSeconds,
        members.map((m) => (x) => {
          const p = patchOf(m, x);
          return p ? (edge === "start" ? -p.shift : p.shift) : 0;
        }),
      );
      if (d === null || Math.abs(d) < 1e-9) return {};
      const ids = new Set(members.map((m) => m.clip.id));
      let g = s.graph;
      for (const m of members) {
        const patch = patchOf(m, d);
        if (!patch) continue;
        const clip = m.clip;
        g = editClipNode(g, clip.id, (c) => Object.assign(c, patch.clip));
        // Everything after the clip on its track moves by the change in the clip's end (a start trim keeps the head
        // where it was, so the clip's end moves by `-delta` exactly as much as its length).
        if (Math.abs(patch.shift) > 1e-9)
          for (const other of m.track.clips) {
            if (ids.has(other.id) || other.start < clip.start + clip.duration - 1e-6) continue;
            g = editClipNode(g, other.id, (c) => {
              c.start = Math.max(0, c.start + patch.shift);
            });
          }
      }
      return commitGraph(s, g);
    }),

  rippleTrimToPlayhead: (edge) => {
    const s = get();
    const t = s.currentTime;
    const ids = s.selectedClipIds.length
      ? s.selectedClipIds
      : s.project.tracks.flatMap((tr) =>
          tr.clips.filter((c) => t > c.start + 1e-4 && t < c.start + c.duration - 1e-4).map((c) => c.id),
        );
    // A linked pair trims once, through whichever of its clips comes first.
    const done = new Set<string>();
    for (const id of ids) {
      if (done.has(id)) continue;
      const found = findClip(get().project, id);
      if (!found) continue;
      for (const m of withLinked(get().project, [id])) done.add(m);
      const c = found.clip;
      if (t <= c.start + 1e-4 || t >= c.start + c.duration - 1e-4) continue;
      get().rippleTrimClip(id, edge, edge === "start" ? t - c.start : t - (c.start + c.duration));
    }
  },

  detachAudio: (clipId) => {
    const s = get();
    const found = findClip(s.project, clipId);
    if (!found || found.track.locked) return null;
    const { clip } = found;
    // A linked picture's sound is a clip already.
    if (clip.kind !== "video" || !clip.assetId || clip.link) return null;
    const asset = s.assets[clip.assetId];
    if (!asset?.hasAudio) return null;
    // A sound clip at the same place: the first audio track with room, else a new track at the bottom. The sound keeps
    // its level, its envelope and its audio effects; the picture keeps the frames.
    const sound = clipFromAsset(asset, "", clip.start);
    sound.kind = "audio";
    sound.name = clip.name;
    sound.start = clip.start;
    sound.duration = clip.duration;
    sound.inPoint = clip.inPoint;
    sound.speed = clip.speed;
    sound.volume = clip.volume;
    sound.audioEffects = clip.audioEffects ? deepClone(clip.audioEffects) : undefined;
    sound.keyframes = (clip.keyframes ?? []).filter((k) => k.property === "volume").map((k) => deepClone(k));
    let audioTrack = s.project.tracks.find((t) => t.kind === "audio" && !t.locked && !overlaps(t, sound));
    let g = s.graph;
    if (!audioTrack) {
      const name = `A${s.project.tracks.filter((t) => t.kind === "audio").length + 1}`;
      audioTrack = createTrack("audio", name);
      g = insertTrackNode(g, audioTrack, trackOrder(g).length);
    }
    sound.trackId = audioTrack.id;
    // The picture keeps no sound: level 0, and no volume envelope left to raise it again.
    g = editClipNode(g, clipId, (c) => {
      c.volume = 0;
      c.keyframes = (c.keyframes ?? []).filter((k) => k.property !== "volume");
    });
    g = addClipNode(g, sound, asset);
    set(commitGraph(s, g));
    set({ selectedClipIds: [sound.id] });
    return sound.id;
  },

  deleteSelected: () =>
    set((s) => {
      const ids = withLinked(s.project, s.selectedClipIds);
      if (!ids.length) return {};
      let g = s.graph;
      for (const id of ids) if (findClip(s.project, id)) g = removeClip(g, { clipId: id });
      return { selectedClipIds: [], ...commitGraph(s, g) };
    }),

  rippleDeleteSelected: () =>
    set((s) => {
      const idset = new Set(withLinked(s.project, s.selectedClipIds));
      if (!idset.size) return {};
      let g = s.graph;
      let changed = false;
      for (const t of s.project.tracks) {
        const removed = t.clips.filter((c) => idset.has(c.id));
        if (!removed.length) continue;
        changed = true;
        const survivors = t.clips
          .filter((c) => !idset.has(c.id))
          .map((c) => ({ id: c.id, start: c.start }));
        for (const r of removed) g = removeClipNode(g, r.id);
        // Shift each survivor left by every removed gap that preceded it.
        for (const r of removed)
          for (const c of survivors)
            if (c.start >= r.start) c.start = Math.max(0, c.start - r.duration);
        for (const c of survivors)
          g = editClipNode(g, c.id, (cc) => {
            cc.start = c.start;
          });
      }
      return changed ? { selectedClipIds: [], ...commitGraph(s, g) } : {};
    }),

  unlinkSelected: () =>
    set((s) => {
      const ids = withLinked(s.project, s.selectedClipIds).filter((id) => findClip(s.project, id)?.clip.link);
      if (!ids.length) return {};
      let g = s.graph;
      for (const id of ids)
        g = editClipNode(g, id, (c) => {
          // undefined, not a deleted key: a clip node's inputs take the patch key by key.
          c.link = undefined;
        });
      return commitGraph(s, g);
    }),

  linkSelected: () =>
    set((s) => {
      const picked = withLinked(s.project, s.selectedClipIds).map((id) => findClip(s.project, id)?.clip);
      // One picture and one sound, neither of a pair yet (a pair's clip brings its partner into the selection).
      if (picked.length !== 2 || picked.some((c) => !c || c.link)) return {};
      if (!linkablePair(picked.map((c) => c!.kind))) return {};
      const link = unusedLink(linksOf(s.project));
      let g = s.graph;
      for (const c of picked)
        g = editClipNode(g, c!.id, (x) => {
          x.link = link;
        });
      return commitGraph(s, g);
    }),

  duplicateSelected: () =>
    set((s) => {
      const idset = new Set(withLinked(s.project, s.selectedClipIds));
      if (!idset.size) return {};
      let g = s.graph;
      const dups: Clip[] = [];
      const from = new Map<Clip, number>();
      for (const t of s.project.tracks) {
        // Track siblings as we add duplicates so successive placements don't collide.
        const siblings = t.clips.map((c) => ({ ...c }));
        for (const c of t.clips) {
          if (!idset.has(c.id)) continue;
          const dup = deepClone(ownClip(s, c));
          dup.id = uid("clip");
          dup.trackId = t.id;
          dup.start = c.start + c.duration;
          dup.start = resolvePlacement({ ...t, clips: siblings }, dup);
          siblings.push(dup);
          dups.push(dup);
          from.set(dup, c.start);
        }
      }
      if (!dups.length) return {};
      renameLinks(s.project, dups, from);
      for (const dup of dups) g = addClipNode(g, dup, dup.assetId ? s.assets[dup.assetId] : undefined);
      return { selectedClipIds: dups.map((d) => d.id), ...commitGraph(s, g) };
    }),

  copySelected: () =>
    set((s) => {
      const idset = new Set(withLinked(s.project, s.selectedClipIds));
      if (!idset.size) return {};
      const clips: Clip[] = [];
      for (const t of s.project.tracks)
        for (const c of t.clips) if (idset.has(c.id)) clips.push(deepClone(ownClip(s, c)));
      return { clipboard: clips };
    }),

  cutSelected: () => {
    get().copySelected();
    get().deleteSelected();
  },

  paste: () =>
    set((s) => {
      const cb = s.clipboard;
      if (!cb.length) return {};
      const T = s.currentTime;
      const refStart = Math.min(...cb.map((c) => c.start));
      let g = s.graph;
      const pasted: Clip[] = [];
      const from = new Map<Clip, number>();
      for (const src of cb) {
        let track = s.project.tracks.find(
          (t) => t.id === src.trackId && clipFitsTrack(t.kind, src.kind),
        );
        if (!track) track = s.project.tracks.find((t) => clipFitsTrack(t.kind, src.kind));
        if (!track) continue;
        const clip = deepClone(src);
        clip.id = uid("clip");
        clip.trackId = track.id;
        clip.start = Math.max(0, T + (src.start - refStart));
        // Where the paste lands untouched: a copy pushed on past a clip has moved apart from its partner.
        from.set(clip, clip.start);
        clip.start = resolvePlacement(track, clip);
        pasted.push(clip);
      }
      if (!pasted.length) return {};
      renameLinks(s.project, pasted, from);
      for (const clip of pasted) g = addClipNode(g, clip, clip.assetId ? s.assets[clip.assetId] : undefined);
      return { selectedClipIds: pasted.map((c) => c.id), ...commitGraph(s, g) };
    }),

  // The inspectors' edits of one clip are the `updateClip` operation's patch (clip-edit.ts), as an agent's are; on an
  // artboard they are made on what it shows.
  setClipTransform: (clipId, patch) => set((s) => (findClip(s.project, clipId) ? commitGraph(s, editClipNode(s.graph, clipId, (c) => applyClipPatch(c, { transform: patch }))) : {})),
  setClipColor: (clipId, patch) => set((s) => (findClip(s.project, clipId) ? commitGraph(s, editClipNode(s.graph, clipId, (c) => applyClipPatch(c, { color: patch }))) : {})),
  setClipText: (clipId, patch) => set((s) => (findClip(s.project, clipId)?.clip.text ? commitGraph(s, editClipNode(s.graph, clipId, (c) => applyClipPatch(c, { text: patch }))) : {})),
  setClipProp: (clipId, patch) =>
    set((s) => {
      const found = findClip(s.project, clipId);
      if (!found) return {};
      const { transitionIn, ...fields } = patch;
      // A speed change re-times the clip (applyClipPatch): its undo step joins the other steps of the same drag.
      const retime = fields.speed !== undefined && fields.speed > 0 && fields.speed !== found.clip.speed && (found.clip.kind === "video" || found.clip.kind === "audio");
      let g = s.graph;
      if (Object.values(fields).some((v) => v !== undefined)) g = updateClip(g, s.project, { clipId, patch: fields });
      if (transitionIn)
        g = editClipNode(g, clipId, (c) => {
          c.transitionIn = transitionIn;
        });
      return commitGraph(s, g, retime ? `speed:${clipId}` : undefined);
    }),

  addTrack: (kind) =>
    set((s) => {
      const count = s.project.tracks.filter((t) => t.kind === kind).length + 1;
      const name = `${kind === "video" ? "V" : "A"}${count}`;
      const track = createTrack(kind, name);
      // The first track draws in front: a new video track goes on top (V3 above V2, as it is named), a new audio
      // track at the bottom.
      const index = kind === "video" ? 0 : s.project.tracks.length;
      return commitGraph(s, insertTrackNode(s.graph, track, index));
    }),

  removeTrack: (trackId) =>
    set((s) => {
      let g = removeTrackNode(s.graph, trackId);
      if (trackOrder(g).length === 0) g = insertTrackNode(g, createTrack("video", "V1"), 0);
      return commitGraph(s, g);
    }),

  setTrackProp: (trackId, patch) =>
    set((s) =>
      commitGraph(
        s,
        editTrackNode(s.graph, trackId, (t) => {
          Object.assign(t, patch);
        }),
      ),
    ),

  renameProject: (name) =>
    set((s) =>
      commitGraph(
        s,
        editComposite(s.graph, (m) => {
          m.name = name;
        }),
      ),
    ),
  setProjectSettings: (patch) =>
    set((s) =>
      commitGraph(
        s,
        editComposite(s.graph, (m) => {
          // On an artboard its size is the artboard's; the rest of the settings are the video's.
          const { width, height, ...rest } = patch;
          const ab = s.activeArtboard ? m.artboards?.find((a) => a.name === s.activeArtboard) : undefined;
          if (ab) {
            m.artboards = m.artboards!.map((a) => (a === ab ? { ...a, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) } : a));
            m.settings = { ...m.settings, ...rest };
          } else m.settings = { ...m.settings, ...patch };
        }),
      ),
    ),
  newProject: () =>
    set((s) => {
      for (const a of Object.values(s.assets)) {
        try {
          URL.revokeObjectURL(a.url);
        } catch {
          /* noop */
        }
      }
      const graph = projectToGraph(createProject(), {});
      return {
        graph,
        project: deriveProject(graph, []),
        activeArtboard: null,
        assets: {},
        selectedClipIds: [],
        selectedTrackId: null,
        currentTime: 0,
        playing: false,
        soloTrackIds: [],
        past: [],
        future: [],
        _coalesce: null,
        dirty: false,
      };
    }),

  loadProject: (project, assets) =>
    set((s) => {
      // Revoke URLs from any assets not carried over to the new project.
      for (const a of Object.values(s.assets)) {
        if (!assets[a.id]) {
          try {
            URL.revokeObjectURL(a.url);
          } catch {
            /* noop */
          }
        }
      }
      const graph = projectToGraph(project, assets);
      return {
        graph,
        project: deriveProject(graph, []),
        activeArtboard: null,
        assets,
        selectedClipIds: [],
        selectedTrackId: null,
        currentTime: 0,
        playing: false,
        soloTrackIds: [],
        past: [],
        future: [],
        _coalesce: null,
        dirty: false,
      };
    }),

  undo: () =>
    set((s) => {
      if (!s.past.length) return {};
      const previous = s.past[s.past.length - 1];
      return {
        graph: previous,
        project: deriveProject(previous, s.soloTrackIds, s.activeArtboard),
        past: s.past.slice(0, -1),
        future: [s.graph, ...s.future].slice(0, HISTORY_LIMIT),
        selectedClipIds: [],
        _coalesce: null,
        dirty: true,
      };
    }),
  redo: () =>
    set((s) => {
      if (!s.future.length) return {};
      const next = s.future[0];
      return {
        graph: next,
        project: deriveProject(next, s.soloTrackIds, s.activeArtboard),
        past: [...s.past, s.graph].slice(-HISTORY_LIMIT),
        future: s.future.slice(1),
        selectedClipIds: [],
        _coalesce: null,
        dirty: true,
      };
    }),

  setExportState: (patch) => set((s) => ({ exportState: { ...s.exportState, ...patch } })),

  projectForSave: () => graphToProject(get().graph).project,

  getGraph: () => get().graph,
  loadGraphWithAssets: (graph, assets) =>
    set((s) => {
      for (const a of Object.values(s.assets)) {
        if (!assets[a.id]) {
          try {
            URL.revokeObjectURL(a.url);
          } catch {
            /* noop */
          }
        }
      }
      return {
        graph,
        project: deriveProject(graph, []),
        activeArtboard: null,
        assets,
        selectedClipIds: [],
        selectedTrackId: null,
        currentTime: 0,
        playing: false,
        soloTrackIds: [],
        past: [],
        future: [],
        _coalesce: null,
        dirty: false,
      };
    }),
  adoptGraph: (graph, opts) =>
    set((s) => {
      const project = deriveProject(graph, s.soloTrackIds, s.activeArtboard);
      // An outside edit keeps the selection by clip id: the clips the new graph still has stay selected. A graph with
      // no clips at all is a blank moment of the file, not an edit, so it drops nothing.
      const ids = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      const kept = s.selectedClipIds.filter((id) => ids.has(id));
      return {
        graph,
        project,
        _coalesce: null,
        ...(ids.size && kept.length !== s.selectedClipIds.length ? { selectedClipIds: kept } : {}),
        ...(opts?.clear ? { past: [], future: [] } : {}),
      };
    }),
  openSource: (assetId, view) =>
    set((s) => {
      const asset = s.assets[assetId];
      if (!asset) return {};
      return { source: { assetId, time: view?.time ?? 0, in: view?.in ?? null, out: view?.out ?? null }, monitor: "source", sourcePlaying: false, sourceRate: 1, playing: false, playRate: 1 };
    }),
  closeSource: () => set({ source: null, monitor: "program", sourcePlaying: false, sourceRate: 1 }),
  setSourceTime: (t) =>
    set((s) => {
      if (!s.source) return {};
      const d = s.assets[s.source.assetId]?.duration || 0;
      return { source: { ...s.source, time: clamp(t, 0, d) } };
    }),
  markSourceIn: (t) =>
    set((s) => {
      if (!s.source) return {};
      const v = Math.max(0, t ?? s.source.time);
      return { source: { ...s.source, in: v, out: s.source.out != null && s.source.out > v ? s.source.out : null } };
    }),
  markSourceOut: (t) =>
    set((s) => {
      if (!s.source) return {};
      const v = Math.max(0, t ?? s.source.time);
      return { source: { ...s.source, out: v, in: s.source.in != null && s.source.in < v ? s.source.in : null } };
    }),
  setMonitor: (m) => set((s) => (m === "source" && !s.source ? {} : { monitor: m, sourcePlaying: false, sourceRate: 1, playing: false, playRate: 1 })),
  setSourcePlaying: (p) => set((s) => (s.source ? { sourcePlaying: p, sourceRate: 1, ...(p ? { playing: false, playRate: 1 } : {}) } : {})),
  shuttleSource: (dir) =>
    set((s) => {
      const asset = s.source ? s.assets[s.source.assetId] : undefined;
      if (!asset || asset.kind === "image") return {};
      const rate = shuttleRate(s.sourcePlaying ? s.sourceRate : 0, dir);
      return rate === 0 ? { sourcePlaying: false, sourceRate: 1 } : { sourcePlaying: true, sourceRate: rate, playing: false, playRate: 1 };
    }),
  setTarget: (kind, trackId) => set((s) => ({ targets: { ...s.targets, [kind]: trackId }, patched: { ...s.patched, [kind]: true } })),
  togglePatch: (kind) =>
    set((s) => {
      const other = kind === "video" ? "audio" : "video";
      if (s.patched[kind] && !s.patched[other]) return {};
      return { patched: { ...s.patched, [kind]: !s.patched[kind] } };
    }),
  editSource: (mode) => {
    const s = get();
    const asset = s.source ? s.assets[s.source.assetId] : undefined;
    if (!s.source || !asset) return false;
    const r = threePointEdit(s.project, {
      mode,
      asset,
      sourceIn: s.source.in,
      sourceOut: s.source.out,
      programIn: s.rangeIn,
      programOut: s.rangeOut,
      playhead: s.currentTime,
      // A video with sound goes to the halves that are patched; a sound or a still to its one kind.
      video: asset.kind !== "video" || s.patched.video ? effectiveTarget(s, "video") : null,
      audio: asset.kind !== "video" || s.patched.audio ? effectiveTarget(s, "audio") : null,
    });
    if ("refused" in r) return false;
    let g = s.graph;
    for (const e of r.edits) {
      if (e.type === "remove") g = removeClipNode(g, e.id);
      else if (e.type === "edit") g = editClipNode(g, e.id, (c) => void Object.assign(c, e.patch));
      else g = addClipNode(g, e.clip, e.clip.assetId ? s.assets[e.clip.assetId] : undefined);
    }
    // The first picture in an untouched sequence sets its frame size (one undo step with the edit).
    const size = s.project.tracks.some((t) => t.clips.length) || r.clips.every((c) => c.kind === "audio") ? null : sizeFromFirstClip(s.project.settings, asset);
    if (size)
      g = editComposite(g, (m) => {
        m.settings = { ...m.settings, ...size };
      });
    // The program shows the edit; the source stays open behind its name.
    set({ ...commitGraph(s, g), selectedClipIds: r.clips.map((c) => c.id), selectedKeyIds: [], currentTime: r.end, playing: false, playRate: 1, monitor: "program", sourcePlaying: false, sourceRate: 1 });
    return true;
  },
  matchFrame: () => {
    const s = get();
    const picked = s.selectedClipIds.length === 1 ? findClip(s.project, s.selectedClipIds[0]!) : null;
    let clip = picked && picked.clip.assetId && s.currentTime >= picked.clip.start && s.currentTime < picked.clip.start + picked.clip.duration ? picked.clip : null;
    // Else the front clip with media under the playhead, as the program shows it.
    if (!clip)
      for (const t of s.project.tracks) {
        if (t.hidden) continue;
        const c = clipAt(t, s.currentTime);
        if (c?.assetId && s.assets[c.assetId]) {
          clip = c;
          break;
        }
      }
    if (!clip?.assetId) return false;
    const m = matchFrameOf(clip, s.currentTime);
    get().openSource(clip.assetId, { time: m.time, in: m.in, out: m.out });
    return true;
  },

  selectKeys: (ids, mode = "set") =>
    set((s) => {
      if (mode === "set") return { selectedKeyIds: ids };
      const has = ids.every((id) => s.selectedKeyIds.includes(id));
      return { selectedKeyIds: has ? s.selectedKeyIds.filter((id) => !ids.includes(id)) : [...new Set([...s.selectedKeyIds, ...ids])] };
    }),
  marqueeKeys: (clipId, props, from, to, add = false) =>
    set((s) => {
      const clip = findClip(s.project, clipId)?.clip;
      const lo = Math.min(from, to) - 1e-6;
      const hi = Math.max(from, to) + 1e-6;
      const ids = props.flatMap((p) => getTrack(clip as Clip, p)?.keys.filter((k) => k.time >= lo && k.time <= hi).map((k) => k.id) ?? []);
      return { selectedKeyIds: add ? [...new Set([...s.selectedKeyIds, ...ids])] : ids };
    }),
  liveSetBezierHandle: (clipId, property, keyId, handle, x, y) =>
    set((s) =>
      liveGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const k = getTrack(clip, property)?.keys.find((q) => q.id === keyId);
          if (!k || k.easing !== "bezier") return;
          const b: [number, number, number, number] = [...(k.bezier ?? [0.25, 0.1, 0.25, 1])] as [number, number, number, number];
          b[handle * 2] = clamp(x, 0, 1);
          b[handle * 2 + 1] = y;
          k.bezier = b;
        }),
      ),
    ),
  liveMoveKeys: (clipId, base, ids, delta) =>
    set((s) =>
      liveGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          const moving = new Set(ids);
          clip.keyframes = base
            .map((tr) => {
              const moved = tr.keys.filter((k) => moving.has(k.id)).map((k) => ({ ...k, time: clamp(k.time + delta, 0, clip.duration) }));
              // A key dropped on another key of its property takes its place.
              const stay = tr.keys.filter((k) => !moving.has(k.id) && !moved.some((m) => Math.abs(m.time - k.time) < 1e-6));
              return { ...tr, keys: [...stay, ...moved].sort((a, b) => a.time - b.time) };
            })
            .filter((tr) => tr.keys.length);
        }),
      ),
    ),
  deleteSelectedKeys: () => {
    const s = get();
    const clipId = s.selectedClipIds[0];
    if (!clipId || !s.selectedKeyIds.length) return false;
    const ids = new Set(s.selectedKeyIds);
    set({
      ...commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          clip.keyframes = (clip.keyframes ?? []).map((tr) => ({ ...tr, keys: tr.keys.filter((k) => !ids.has(k.id)) })).filter((tr) => tr.keys.length);
        }),
      ),
      selectedKeyIds: [],
    });
    return true;
  },
  copySelectedKeys: () => {
    const s = get();
    const found = s.selectedClipIds[0] ? findClip(s.project, s.selectedClipIds[0]) : null;
    if (!found || !s.selectedKeyIds.length) return false;
    const ids = new Set(s.selectedKeyIds);
    const keys = (found.clip.keyframes ?? []).flatMap((tr) =>
      tr.keys.filter((k) => ids.has(k.id)).map((k) => ({ property: tr.property, time: k.time, value: k.value, easing: k.easing, ...((k as { bezier?: number[] }).bezier ? { bezier: [...(k as { bezier?: number[] }).bezier!] } : {}) })),
    );
    if (!keys.length) return false;
    set({ keyClipboard: keys });
    return true;
  },
  pasteKeys: () => {
    const s = get();
    const found = s.selectedClipIds[0] ? findClip(s.project, s.selectedClipIds[0]) : null;
    if (!found || !s.keyClipboard.length) return false;
    const first = Math.min(...s.keyClipboard.map((k) => k.time));
    const at = clamp(s.currentTime - found.clip.start, 0, found.clip.duration);
    const pasted: string[] = [];
    const g = editClipNode(s.graph, found.clip.id, (clip) => {
      for (const k of s.keyClipboard) {
        // An effect's key lands only on a clip that has that effect.
        const fx = /^effect\.([^.]+)\./.exec(k.property);
        if (fx && !clip.effects.some((e) => e.id === fx[1])) continue;
        const time = clamp(at + (k.time - first), 0, clip.duration);
        upsertKeyframe(clip, k.property, time, k.value, k.easing);
        const key = getTrack(clip, k.property)!.keys.find((x) => Math.abs(x.time - time) < 1e-6)!;
        if (k.bezier) (key as { bezier?: number[] }).bezier = [...k.bezier];
        else delete (key as { bezier?: number[] }).bezier;
        pasted.push(key.id);
      }
    });
    if (!pasted.length) return false;
    set({ ...commitGraph(s, g), selectedKeyIds: pasted });
    return true;
  },
  setKeysEasing: (easing, bezier) => {
    const s = get();
    const clipId = s.selectedClipIds[0];
    if (!clipId || !s.selectedKeyIds.length) return;
    const ids = new Set(s.selectedKeyIds);
    set(
      commitGraph(
        s,
        editClipNode(s.graph, clipId, (clip) => {
          for (const tr of clip.keyframes ?? [])
            for (const k of tr.keys) {
              if (!ids.has(k.id)) continue;
              k.easing = easing;
              if (easing === "bezier" && bezier) (k as { bezier?: number[] }).bezier = [...bezier];
              else delete (k as { bezier?: number[] }).bezier;
            }
        }),
      ),
    );
  },

  loadFromGraph: (graph) =>
    set((s) => {
      const { project, assets } = graphToProject(graph);
      for (const a of Object.values(s.assets)) {
        if (!assets[a.id]) {
          try {
            URL.revokeObjectURL(a.url);
          } catch {
            /* noop */
          }
        }
      }
      return {
        graph,
        project: deriveProject(graph, []),
        activeArtboard: null,
        assets: assets as Record<string, MediaAsset>,
        selectedClipIds: [],
        selectedTrackId: null,
        currentTime: 0,
        playing: false,
        soloTrackIds: [],
        past: [],
        future: [],
        _coalesce: null,
        dirty: false,
      };
    }),
};
};

/**
 * One store per editor pane. The editor used to keep a single module-level store, which is one per page: two panes
 * showing two `.vid.tsx` files (or one twice) shared it, and the second one opened replaced the first one's project. Now
 * each pane makes its own ({@link EditorStoreProvider}) and its components read the store of the pane they are in.
 */
export function createEditorStore() {
  return create<EditorState>()(editorState);
}
export type EditorStore = ReturnType<typeof createEditorStore>;

const EditorStoreContext = createContext<EditorStore | null>(null);
/** A store for code outside any editor (a test, or a call before an editor mounted). */
const standalone = createEditorStore();
/** The store of the editor pane most recently mounted or interacted with: what code that is not a component acts on. */
let active: EditorStore = standalone;
export const activeEditorStore = (): EditorStore => active;
/** Marks `store` as the one non-component code (an event handler, the agent tools) acts on: a pane's pointer or focus. */
export function activateEditorStore(store: EditorStore): void {
  active = store;
}

/** Gives the editor beneath it its own store; the most recent to mount is the active one until another is used. */
export function EditorStoreProvider({ store, children }: { store: EditorStore; children?: ReactNode }) {
  useEffect(() => {
    activateEditorStore(store);
    return () => {
      if (active === store) active = standalone;
    };
  }, [store]);
  return createElement(EditorStoreContext.Provider, { value: store }, children);
}

/** The store of the editor pane this component is in. */
export function useEditorStore(): EditorStore {
  return useContext(EditorStoreContext) ?? active;
}

/**
 * The editor's state, by selector, from the store of the pane the component is in. The statics (`getState`, `setState`,
 * `subscribe`) act on the active store — an event handler runs in the pane that was just used, and a pane activates
 * itself on its first pointer, key or focus — so components that hold subscriptions over time take
 * {@link useEditorStore} instead.
 */
export const useEditor = Object.assign(
  function useEditor<T>(selector: (s: EditorState) => T): T {
    return useEditorStore()(selector);
  },
  {
    getState: (): EditorState => active.getState(),
    setState: ((...args: Parameters<EditorStore["setState"]>) =>
      active.setState(...args)) as EditorStore["setState"],
    subscribe: ((...args: Parameters<EditorStore["subscribe"]>) =>
      active.subscribe(...args)) as EditorStore["subscribe"],
  },
);

/** Selector helper: total project duration (recomputed). */
export function useProjectDuration(): number {
  return useEditor((s) => projectDuration(s.project));
}

