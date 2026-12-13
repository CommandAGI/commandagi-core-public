// The Project⇆op-graph adapter is the load-bearing invariant of the video refactor: the graph is the
// canonical representation, the timeline Project is a PROJECTION, so `graphToProject(projectToGraph(p))`
// MUST reproduce `p` exactly (structure preserved through the node/edge model), and evaluating the graph
// must produce the SAME RenderPlan the existing engine builds from the equivalent Project — proving we
// WRAP `buildRenderPlan` rather than fork it. Real .vid.tsx projects built with the model factories; pure.
//
// Run:  cd deployments/platform/cloudflare/api-worker && node --import tsx --test ../../../../packages/applets/video/src/graph.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { isTemporalPortType } from "@commandagi/document/time";
import type { OpRegistry } from "@commandagi/document/graph/registry";

import {
  createProject,
  createTrack,
  clipFromAsset,
  createTextClip,
  createShapeClip,
  createMidiClip,
  createAdjustmentClip,
} from "./project";
import type {
  AudioEffectInstance,
  Clip,
  EffectInstance,
  KeyframeTrack,
  MediaAsset,
  MotionTracker,
  Project,
} from "./types";
import { DEFAULT_COLOR, DEFAULT_TEXT, DEFAULT_STICKER } from "./types";
import { buildRenderPlan } from "./render-plan";
import {
  projectToGraph,
  graphToProject,
  evaluateVideoGraph,
  createVideoOpRegistry,
  instanceNestedComposition,
  precompClipMap,
  subCompositionProject,
  resolvePrecompFrame,
  EMPTY_INSTANCE_RESOLVER,
  COMPOSITE_NODE_ID,
  VIDEO_OP,
  sourceNodeId,
  trackOrder,
  trackSlots,
  setTrackOrder,
  insertTrackNode,
  addClipNode,
  moveClipNode,
  timelineOrder,
  TRACKS_PORTS,
  CLIPS_PORT,
  type VideoEvalCtx,
} from "./graph";
import { evaluateGraph } from "@commandagi/document/graph/evaluate";
import {
  upsertGraphInput,
  connect,
  literals,
  wiresInto,
  setGraphInputValue,
  makeInstanceNode,
  type InstanceResolver,
  type PackageRef,
} from "@commandagi/document/graph";
import type { OpGraph, PortBinding } from "@commandagi/document/graph/types";
import {
  moveVariadicBinding,
  orderedBindings,
  setVariadicCount,
  variadicShrinkBlockers,
} from "@commandagi/document/graph/variadic";
import type { RenderPlan } from "./render-plan";

function asset(id: string, kind: MediaAsset["kind"], duration: number): MediaAsset {
  return {
    id,
    kind,
    name: `${id}.${kind === "audio" ? "mp3" : "mp4"}`,
    url: `blob:mock/${id}`,
    duration,
    width: kind === "audio" ? 0 : 1920,
    height: kind === "audio" ? 0 : 1080,
    hasAudio: kind !== "image",
  };
}

/** A rich project exercising every clip kind, effects, transitions, keyframes, markers, master bus. */
function richProject(): { project: Project; assets: Record<string, MediaAsset> } {
  const project = createProject("Round-trip");
  const vidTrack = project.tracks.find((t) => t.name === "V1")!;
  const audTrack = project.tracks.find((t) => t.name === "A1")!;

  const clipAsset = asset("vid1", "video", 12);
  const music = asset("aud1", "audio", 30);
  const assets: Record<string, MediaAsset> = { vid1: clipAsset, aud1: music };

  const v = clipFromAsset(clipAsset, vidTrack.id, 0);
  v.effects = [{ id: "fx1", type: "gaussianBlur", enabled: true, params: { radius: 4 } }];
  v.transitionIn = { kind: "crossDissolve", duration: 0.5 };
  v.keyframes = [
    { property: "opacity", keys: [{ id: "k1", time: 0, value: 0, easing: "easeInOut" }] },
  ];
  v.blendMode = "screen";
  v.crop = { top: 0.1, right: 0, bottom: 0, left: 0.05 };
  vidTrack.clips.push(v);

  const text = createTextClip(vidTrack.id, 6, 4);
  vidTrack.clips.push(text);

  const shape = createShapeClip(vidTrack.id, 10, undefined, 3);
  vidTrack.clips.push(shape);

  const a = clipFromAsset(music, audTrack.id, 0);
  a.audioEffects = [{ id: "ae1", type: "reverb", enabled: true, params: { mix: 0.3 } }];
  audTrack.clips.push(a);

  // a MIDI track + clip
  const midiTrack = createTrack("midi", "M1");
  project.tracks.push(midiTrack);
  midiTrack.clips.push(createMidiClip(midiTrack.id, 0));

  project.markers = [{ id: "mk1", time: 2, name: "Intro", color: "#f5d76e" }];
  project.masterEffects = [
    { id: "me1", type: "compressor", enabled: true, params: { threshold: -18 } },
  ];

  return { project, assets };
}

test("projectToGraph → graphToProject is an exact identity for the project structure", () => {
  const { project } = richProject();
  const graph = projectToGraph(project);
  const { project: back } = graphToProject(graph);
  assert.deepStrictEqual(back, project);
});

test("round-trip holds with assets, and assets rebuild from source nodes (minus live File)", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  const { project: back, assets: backAssets } = graphToProject(graph);
  assert.deepStrictEqual(back, project);
  // Every asset comes back (file is runtime-only and intentionally dropped).
  assert.deepStrictEqual(Object.keys(backAssets).sort(), Object.keys(assets).sort());
  for (const id of Object.keys(assets)) {
    const src = assets[id]!;
    const { file: _f, ...expected } = src;
    assert.deepStrictEqual(backAssets[id], expected);
  }
});

test("the graph has the expected node topology (source→clip→track→composite)", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  // one composite output
  assert.deepStrictEqual(graph.outputs, [COMPOSITE_NODE_ID]);
  const composite = graph.nodes[COMPOSITE_NODE_ID]!;
  assert.equal(composite.type, VIDEO_OP.composite);
  // a source node per asset, wired into the clip that uses it
  const sourceNode = graph.nodes[sourceNodeId("vid1")]!;
  assert.ok(sourceNode);
  assert.equal(sourceNode.type, VIDEO_OP.source);
  const videoClipId = project.tracks.find((t) => t.name === "V1")!.clips[0]!.id;
  assert.deepStrictEqual(wiresInto(graph.nodes[videoClipId], "source")[0], {
    node: sourceNodeId("vid1"),
    port: "media",
  });
  // The composite's LAYER STACK is NUMBERED ports, and the numbers ARE the z-order. Nothing about which
  // track composites over which is implied by array position any more — `tracks.1` is the front layer,
  // written into the port id and into the serialized node.
  const trackIds = project.tracks.map((t) => t.id);
  assert.deepStrictEqual(
    Object.keys(composite.inputs).filter((k) => k.startsWith("tracks.")),
    trackIds.map((_id, i) => `tracks.${i + 1}`),
    "one numbered channel per layer",
  );
  assert.deepStrictEqual(composite.inputs["tracks.1"], { wire: { node: trackIds[0], port: "frames" } });
  assert.deepStrictEqual(trackOrder(graph), trackIds);
  assert.deepStrictEqual(trackSlots(graph), trackIds);
});

test("evaluating the graph produces the SAME RenderPlan the engine builds from the Project", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  const fromGraph = evaluateVideoGraph(graph);
  const fromEngine = buildRenderPlan(project);
  assert.deepStrictEqual(fromGraph, fromEngine);
});

test("evaluation is incremental via a shared cache (memoized rebuild)", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  const registry = createVideoOpRegistry();
  const cache = new Map();
  const a = evaluateGraph(graph, registry, {}, { cache });
  const b = evaluateGraph(graph, registry, {}, { cache });
  // Re-running with the same cache yields the same composite output (referentially, from the memo).
  assert.strictEqual(a.outputs[COMPOSITE_NODE_ID], b.outputs[COMPOSITE_NODE_ID]);
});

// ═══════════════════════════════════════════════════════════════════════════
// FULL-FIDELITY BATTERY — complex, real-world NLE projects.
//
// The adapter is the load-bearing invariant: the graph is canonical, the Project
// is a projection. So for EVERY project shape a professional editor can produce
// (multi-track layered timelines, transitions between clips, deep effect stacks
// with colors + LUTs, keyframed transforms/color/effect params, text + shape
// clips, audio insert/track/master chains, motion trackers, markers, MIDI, …)
// the four invariants below must all hold — any failure is a data-loss bug:
//
//   1. graphToProject(projectToGraph(p))            DEEP-EQUALS p   (project-only)
//   2. graphToProject(projectToGraph(p, assets))    DEEP-EQUALS p   + assets rebuild
//   3. evaluateVideoGraph(graph)                    DEEP-EQUALS buildRenderPlan(p)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A media asset with a full metadata payload (thumbnail + filmstrip) to prove the bin round-trips.
 * Optional fields are only ADDED when present (never set to explicit `undefined`) — real assets are
 * built the same way, and it keeps the in-memory adapter and the JSON `.vid.tsx` container symmetric
 * (JSON drops `undefined`-valued keys, so `{k: undefined}` and an absent `k` must not both appear).
 */
function richAsset(id: string, kind: MediaAsset["kind"], duration: number): MediaAsset {
  const visual = kind !== "audio";
  const a: MediaAsset = {
    id,
    kind,
    name: `${id}.${kind === "audio" ? "mp3" : kind === "image" ? "png" : "mp4"}`,
    url: `blob:mock/${id}`,
    duration,
    width: visual ? 1920 : 0,
    height: visual ? 1080 : 0,
    hasAudio: kind === "video" || kind === "audio",
  };
  if (visual) a.thumbnail = `data:image/png;base64,${id}THUMB`;
  if (kind === "video")
    a.filmstrip = [
      { time: 0, url: "blob:f0" },
      { time: 6, url: "blob:f6" },
    ];
  return a;
}

/** All four invariants for one project shape, over both the project-only and with-assets encodings. */
function proveRoundTrips(
  name: string,
  build: () => { project: Project; assets: Record<string, MediaAsset> },
) {
  test(`[battery] ${name}: graphToProject(projectToGraph(p)) is an exact identity (project-only)`, () => {
    const { project } = build();
    assert.deepStrictEqual(graphToProject(projectToGraph(project)).project, project);
  });

  test(`[battery] ${name}: round-trips with assets and the media bin rebuilds (minus live File)`, () => {
    const { project, assets } = build();
    const { project: back, assets: backAssets } = graphToProject(projectToGraph(project, assets));
    assert.deepStrictEqual(back, project);
    assert.deepStrictEqual(Object.keys(backAssets).sort(), Object.keys(assets).sort());
    for (const id of Object.keys(assets)) {
      const { file: _f, ...expected } = assets[id]!;
      assert.deepStrictEqual(backAssets[id], expected);
    }
  });

  test(`[battery] ${name}: the graph evaluates to the SAME RenderPlan the engine builds from the Project`, () => {
    const { project, assets } = build();
    assert.deepStrictEqual(
      evaluateVideoGraph(projectToGraph(project, assets)),
      buildRenderPlan(project),
    );
    // Render-plan opts (resolution/fps overrides) must thread through the graph identically.
    const opts = { width: 1280, height: 720, fps: 24 };
    assert.deepStrictEqual(
      evaluateVideoGraph(projectToGraph(project, assets), { opts }),
      buildRenderPlan(project, opts),
    );
  });

}

// ── shape 1: a layered multi-track timeline with transitions BETWEEN clips ────
proveRoundTrips("multi-track layered timeline with cut-to-cut transitions", () => {
  const project = createProject("Layered");
  const v2 = project.tracks.find((t) => t.name === "V2")!; // overlay track (front)
  const v1 = project.tracks.find((t) => t.name === "V1")!; // base track
  const a1 = project.tracks.find((t) => t.name === "A1")!;

  const bg = richAsset("bg", "video", 20);
  const overlay = richAsset("ov", "video", 8);
  const still = richAsset("still", "image", 0);
  const music = richAsset("music", "audio", 30);
  const assets = { bg, ov: overlay, still, music };

  // V1: three consecutive clips, each with a leading-edge transition blending into the prior one.
  const c1 = clipFromAsset(bg, v1.id, 0);
  c1.duration = 6;
  const c2 = clipFromAsset(bg, v1.id, 6);
  c2.duration = 6;
  c2.inPoint = 6;
  c2.transitionIn = { kind: "crossDissolve", duration: 0.75, params: { feather: 0.4 } };
  const c3 = clipFromAsset(still, v1.id, 12);
  c3.duration = 4;
  c3.transitionIn = { kind: "wipeLeft", duration: 0.5, params: { direction: "ltr" } };
  c3.fitMode = "fill";
  v1.clips.push(c1, c2, c3);

  // V2: an overlay clip with a blend mode + non-default transform (multi-layer composite path).
  const ov = clipFromAsset(overlay, v2.id, 2);
  ov.blendMode = "screen";
  ov.opacity = 0.6;
  ov.transform = {
    x: 120,
    y: -80,
    scaleX: 0.5,
    scaleY: 0.5,
    rotation: 15,
    anchorX: 0.5,
    anchorY: 0.5,
  };
  v2.clips.push(ov);

  // A1: music with a per-clip volume, plus a track-bus effect and non-default track props.
  const a = clipFromAsset(music, a1.id, 0);
  a.volume = 0.8;
  a1.clips.push(a);
  a1.volume = 0.9;
  a1.height = 90;
  a1.audioEffects = [{ id: "tb1", type: "highpass", enabled: true, params: { frequency: 90 } }];

  project.markers = [
    { id: "m1", time: 3, name: "Hook", color: "#6d5efc" },
    { id: "m2", time: 12, name: "Turn", color: "#19a974" },
  ];
  project.settings = {
    width: 3840,
    height: 2160,
    fps: 60,
    sampleRate: 44100,
    background: "#101014",
  };
  return { project, assets };
});

// ── shape 2: deep effect stacks with color params + a loaded LUT ──────────────
proveRoundTrips("deep GPU effect stacks with color params and a loaded LUT", () => {
  const project = createProject("Effects");
  const v1 = project.tracks.find((t) => t.name === "V1")!;
  const src = richAsset("grade", "video", 15);

  const effects: EffectInstance[] = [
    {
      id: "fxA",
      type: "brightnessContrast",
      enabled: true,
      params: { brightness: 0.1, contrast: 0.2 },
    },
    {
      id: "fxB",
      type: "duotone",
      enabled: true,
      params: { intensity: 0.7 },
      colors: { dark: "#0a0a2a", light: "#ffd166" },
    },
    { id: "fxC", type: "gaussianBlur", enabled: false, params: { radius: 8 } },
    {
      id: "fxD",
      type: "lut",
      enabled: true,
      params: { intensity: 1 },
      lut: {
        size: 2,
        data: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
        key: "teal-orange:2",
        title: "Teal/Orange",
      },
    },
  ];
  const c = clipFromAsset(src, v1.id, 0);
  c.effects = effects;
  c.color = {
    exposure: 0.15,
    contrast: 0.1,
    saturation: -0.2,
    temperature: 0.3,
    brightness: 0.05,
    hue: 24,
  };
  v1.clips.push(c);
  return { project, assets: { grade: src } };
});

// ── shape 3: keyframed transforms, color, opacity/volume AND effect params ────
proveRoundTrips("keyframed transforms + color + effect-param animation", () => {
  const project = createProject("Keyframed");
  const v1 = project.tracks.find((t) => t.name === "V1")!;
  const a1 = project.tracks.find((t) => t.name === "A1")!;
  const src = richAsset("kf", "video", 10);
  const music = richAsset("kfaud", "audio", 10);

  const c = clipFromAsset(src, v1.id, 0);
  c.effects = [{ id: "blur1", type: "gaussianBlur", enabled: true, params: { radius: 0 } }];
  const keyframes: KeyframeTrack[] = [
    {
      property: "opacity",
      keys: [
        { id: "o0", time: 0, value: 0, easing: "easeInOut" },
        { id: "o1", time: 1, value: 1, easing: "linear" },
        { id: "o2", time: 9, value: 0, easing: "easeOut" },
      ],
    },
    {
      property: "transform.x",
      keys: [
        { id: "x0", time: 0, value: -400, easing: "easeOut" },
        { id: "x1", time: 2, value: 0, easing: "hold" },
      ],
    },
    { property: "transform.y", keys: [{ id: "y0", time: 0, value: 50, easing: "easeIn" }] },
    {
      property: "transform.scaleX",
      keys: [
        { id: "sx0", time: 0, value: 1, easing: "linear" },
        { id: "sx1", time: 5, value: 1.4, easing: "easeInOut" },
      ],
    },
    {
      property: "transform.rotation",
      keys: [
        { id: "r0", time: 0, value: 0, easing: "linear" },
        { id: "r1", time: 10, value: 360, easing: "linear" },
      ],
    },
    // effect-param keyframe target: `effect.<effectId>.<paramKey>`
    {
      property: "effect.blur1.radius",
      keys: [
        { id: "b0", time: 0, value: 0, easing: "easeIn" },
        { id: "b1", time: 3, value: 12, easing: "easeOut" },
      ],
    },
  ];
  c.keyframes = keyframes;
  v1.clips.push(c);

  const a = clipFromAsset(music, a1.id, 0);
  a.keyframes = [
    {
      property: "volume",
      keys: [
        { id: "v0", time: 0, value: 0, easing: "linear" },
        { id: "v1", time: 2, value: 1, easing: "linear" },
      ],
    },
  ];
  a1.clips.push(a);
  return { project, assets: { kf: src, kfaud: music } };
});

// ── shape 4: text + shape (sticker) clips with full options, anims + crop ─────
proveRoundTrips("text + shape clips with full options, intro/outro anims, crop", () => {
  const project = createProject("Titles");
  const v1 = project.tracks.find((t) => t.name === "V1")!;

  const title = createTextClip(v1.id, 0, 4);
  title.text = {
    ...DEFAULT_TEXT,
    text: "Chapter One",
    fontFamily: "Georgia, serif",
    fontSize: 120,
    color: "#ffeecc",
    bold: false,
    italic: true,
    align: "left",
    background: "rgba(0,0,0,0.5)",
    strokeColor: "#221100",
    strokeWidth: 3,
    typewriter: 1.2,
  };
  title.animIn = { preset: "rise", duration: 0.6 };
  title.animOut = { preset: "fade", duration: 0.4 };
  v1.clips.push(title);

  const star = createShapeClip(v1.id, 4, undefined, 3);
  star.sticker = {
    ...DEFAULT_STICKER,
    kind: "svg",
    content: "M10 10 H90 V90 H10 Z",
    fill: "#ff3366",
    stroke: "#ffffff",
    strokeWidth: 4,
  };
  star.animIn = { preset: "pop", duration: 0.3 };
  star.crop = { top: 0.05, right: 0.1, bottom: 0.05, left: 0.1 };
  star.transform.rotation = -12;
  v1.clips.push(star);

  const emoji = createShapeClip(v1.id, 7, { kind: "emoji", content: "🔥" }, 2);
  emoji.fitMode = "stretch";
  v1.clips.push(emoji);
  return { project, assets: {} };
});

// ── shape 5: audio-heavy — clip inserts + track buses + master, every fx type ─
proveRoundTrips("audio insert chains, track buses, master bus, muted/soloed tracks", () => {
  const project = createProject("Mix");
  const a1 = project.tracks.find((t) => t.name === "A1")!;
  const a2 = project.tracks.find((t) => t.name === "A2")!;
  const vox = richAsset("vox", "audio", 40);
  const bed = richAsset("bed", "audio", 60);
  const sfx = richAsset("sfx", "audio", 3);

  const vClip = clipFromAsset(vox, a1.id, 0);
  vClip.audioEffects = [
    { id: "c1", type: "highpass", enabled: true, params: { frequency: 100 } },
    {
      id: "c2",
      type: "compressor",
      enabled: true,
      params: { threshold: -18, ratio: 3, attack: 8, release: 120 },
    },
    { id: "c3", type: "reverb", enabled: false, params: { mix: 0.2 } },
  ];
  a1.clips.push(vClip);
  a1.audioEffects = [
    { id: "b1", type: "delay", enabled: true, params: { delayMs: 320, feedback: 0.35, mix: 0.25 } },
  ];

  const bedClip = clipFromAsset(bed, a2.id, 0);
  const sfxClip = clipFromAsset(sfx, a2.id, 10);
  a2.clips.push(bedClip, sfxClip);
  a2.muted = true;
  a2.volume = 0.5;

  const master: AudioEffectInstance[] = [
    { id: "m1", type: "compressor", enabled: true, params: { threshold: -12, ratio: 2 } },
    { id: "m2", type: "lowpass", enabled: true, params: { frequency: 16000 } },
  ];
  project.masterEffects = master;
  return { project, assets: { vox, bed, sfx } };
});

// ── shape 6: motion trackers + follow-tracker + speed-ramped clips ────────────
proveRoundTrips("motion trackers, follow-tracker binding, speed + crop", () => {
  const project = createProject("Tracking");
  const v1 = project.tracks.find((t) => t.name === "V1")!;
  const src = richAsset("track", "video", 12);

  const trackers: MotionTracker[] = [
    {
      id: "tr1",
      name: "Face",
      color: "#19a974",
      enabled: true,
      solved: true,
      samples: [
        // Clip-local SECONDS, the same unit as every other time in a clip — not frame indices, whose
        // meaning silently changed whenever the project's frame rate was edited.
        { at: 0, x: 0.5, y: 0.5 },
        { at: 1 / 30, x: 0.52, y: 0.49 },
        { at: 2 / 30, x: 0.55, y: 0.47 },
      ],
    },
    { id: "tr2", name: "Logo", color: "#ec4899", enabled: false, solved: false, samples: [] },
  ];
  const c = clipFromAsset(src, v1.id, 0);
  c.trackers = trackers;
  c.followTrackerId = "tr1";
  c.speed = 0.5;
  c.crop = { top: 0.02, right: 0.02, bottom: 0.02, left: 0.02 };
  v1.clips.push(c);
  return { project, assets: { track: src } };
});

// ── shape 7: a MIDI track with a populated clip, plus an adjustment clip ───────
proveRoundTrips("MIDI clip with notes/instrument + adjustment clip + empty track", () => {
  const project = createProject("Music");
  const v1 = project.tracks.find((t) => t.name === "V1")!;
  // an empty video track (V2) must round-trip as a track node with no clip bindings
  const midiTrack = createTrack("midi", "M1");
  project.tracks.push(midiTrack);

  const midiClip = createMidiClip(midiTrack.id, 0, undefined, 8);
  midiClip.midi = {
    instrument: "superSaw",
    gain: 0.65,
    notes: [
      { id: "n1", pitch: 60, start: 0, duration: 0.5, velocity: 0.9 },
      { id: "n2", pitch: 64, start: 0.5, duration: 0.5, velocity: 0.8 },
      { id: "n3", pitch: 67, start: 1, duration: 1, velocity: 1 },
    ],
  };
  midiTrack.clips.push(midiClip);

  const adj = createAdjustmentClip(v1.id, 0, 6);
  adj.color = { ...DEFAULT_COLOR, saturation: 0.4, contrast: 0.15 };
  adj.effects = [{ id: "adjfx", type: "vignette", enabled: true, params: { amount: 0.5 } }];
  v1.clips.push(adj);
  return { project, assets: {} };
});

// ── shape 8: the pristine default project (empty tracks) — the boundary case ──
proveRoundTrips("pristine default project (four empty tracks, no assets)", () => {
  return { project: createProject("Empty"), assets: {} };
});

// ── a clip that references an asset NOT in the bin still round-trips (dangling assetId) ──
test("[battery] a clip whose assetId has no source node still round-trips (dangling ref preserved)", () => {
  const project = createProject("Dangling");
  const v1 = project.tracks.find((t) => t.name === "V1")!;
  const ghost = richAsset("ghost", "video", 5);
  const c = clipFromAsset(ghost, v1.id, 0); // assetId set…
  v1.clips.push(c);
  // …but we pass NO assets, so there is no source node — assetId must survive via clip params.
  const graph = projectToGraph(project, {});
  const { project: back, assets } = graphToProject(graph);
  assert.deepStrictEqual(back, project);
  assert.deepStrictEqual(assets, {});
  assert.equal(back.tracks.find((t) => t.name === "V1")!.clips[0]!.assetId, "ghost");
  assert.deepStrictEqual(evaluateVideoGraph(graph), buildRenderPlan(project));
});

// ── the composite (project-level metadata) round-trips WITHOUT optional fields ──
test("[battery] a project with neither markers nor masterEffects omits them symmetrically (no undefined keys)", () => {
  const project = createProject("Bare");
  assert.equal("markers" in project, false);
  assert.equal("masterEffects" in project, false);
  const { project: back } = graphToProject(projectToGraph(project));
  assert.deepStrictEqual(back, project);
  // Explicitly assert the keys did not sneak back in as `undefined` (deepStrictEqual would already fail,
  // but this pins the intent that the adapter is symmetric on optional project fields).
  assert.equal("markers" in back, false);
  assert.equal("masterEffects" in back, false);
});

// ── LIVE nested composition: the `video.instance` op renders a referenced sub-video's frames ─────────────
// The instance node loads its ref from a resolver (populated async host-side by prepareInstances) and
// evaluates the sub in ITS OWN context, so the sub's frames resolve WITHOUT copying its media into the host.

/** A one-video-clip sub whose `len` parameter DRIVES the clip's duration (⇒ the RenderPlan duration). */
function subWithDurationParam(defaultLen: number): { graph: OpGraph; clipId: string } {
  const project = createProject("Sub");
  const track = project.tracks.find((t) => t.kind === "video")!;
  const a = asset("subvid", "video", 30);
  const clip = clipFromAsset(a, track.id, 0);
  track.clips.push(clip);
  let graph: OpGraph = projectToGraph(project, { subvid: a });
  graph = upsertGraphInput(graph, "len", defaultLen, { unit: "s" });
  graph = connect(graph, "len", "value", clip.id, "duration");
  return { graph, clipId: clip.id };
}

/** A stub resolver mapping ONE path to a pre-loaded sub-graph (what prepareInstances would populate). */
function stubResolver(path: string, graph: OpGraph): InstanceResolver<VideoEvalCtx> {
  return { get: (ref: PackageRef) => (ref.path === path ? { graph } : undefined) };
}

test("a video.instance node renders the referenced sub's frames from a ctx resolver", () => {
  const { graph: sub } = subWithDurationParam(4);
  const inst = makeInstanceNode(VIDEO_OP.instance, { path: "sub1", name: "Sub" });
  const host: OpGraph = {
    id: "host",
    nodes: { [inst.id]: inst },
    outputs: [inst.id],
    meta: { kind: "video" },
  };

  const registry = createVideoOpRegistry();
  const ctx: VideoEvalCtx = { registry, resolver: stubResolver("sub1", sub) };
  const out = evaluateGraph(host, registry, ctx).outputs[inst.id]!;
  const frames = out.frames as RenderPlan;

  // The instance's frames ARE the sub's program-out RenderPlan (default `len` = 4s drives the duration).
  assert.ok(frames && typeof frames === "object", "instance frames resolved to a RenderPlan");
  assert.equal(frames.durationMs, 4000, "sub renders at its default parameter value");
  assert.deepStrictEqual(
    frames,
    evaluateVideoGraph(sub),
    "frames deep-equal the sub rendered standalone",
  );
});

test("a video.instance node's param overrides drive the sub's frames", () => {
  const { graph: sub } = subWithDurationParam(4);
  // Override `len` = 9s on the instance node.
  const inst = makeInstanceNode(VIDEO_OP.instance, { path: "sub1", name: "Sub" }, { len: 9 });
  const host: OpGraph = {
    id: "host",
    nodes: { [inst.id]: inst },
    outputs: [inst.id],
    meta: { kind: "video" },
  };

  const registry = createVideoOpRegistry();
  const ctx: VideoEvalCtx = { registry, resolver: stubResolver("sub1", sub) };
  const frames = evaluateGraph(host, registry, ctx).outputs[inst.id]!.frames as RenderPlan;

  assert.equal(frames.durationMs, 9000, "the override reshapes the nested composition");
  // …and the single nested clip's visual segment stretches to the overridden length.
  const seg = frames.segments.find((s) => s.kind !== "gap");
  assert.ok(seg, "the nested clip produces a visual segment");
  assert.equal(seg!.durMs, 9000);
});

test("a video.instance with an unresolved ref renders empty (pre-load / missing safety)", () => {
  const inst = makeInstanceNode(VIDEO_OP.instance, { path: "missing", name: "Sub" });
  const host: OpGraph = {
    id: "host",
    nodes: { [inst.id]: inst },
    outputs: [inst.id],
    meta: { kind: "video" },
  };
  const registry = createVideoOpRegistry();
  // The empty default resolver → frames undefined, no throw (server/pure eval + pre-load states).
  const ctx: VideoEvalCtx = { registry, resolver: EMPTY_INSTANCE_RESOLVER };
  const out = evaluateGraph(host, registry, ctx).outputs[inst.id]!;
  assert.equal(out.frames, undefined);
});

test("instanceNestedComposition wires a precomp clip sourced from a video.instance node", () => {
  const host = projectToGraph(createProject("Host"), {});
  const { graph: sub } = subWithDurationParam(5);
  const beforeTracks = trackOrder(host).length;

  const { graph, clipId, trackId, instanceId } = instanceNestedComposition(
    host,
    { path: "sub1", name: "My Comp" },
    { overrides: { len: 7 }, sub },
  );

  // A new track + clip exist; the clip's source binds the instance node's `frames` port.
  assert.equal(trackOrder(graph).length, beforeTracks + 1);
  assert.equal(graph.nodes[instanceId]!.type, VIDEO_OP.instance);
  const src = wiresInto(graph.nodes[clipId], "source")[0];
  assert.deepStrictEqual(src, { node: instanceId, port: "frames" });
  // The clip sits on the returned track's fan-in and takes the sub's natural PROJECTED length (30s — the
  // raw clip duration; the `len` parameter only reshapes the sub at EVAL, not in the static projection).
  const trackClips = wiresInto(graph.nodes[trackId], "clips").map((b) => b.node);
  assert.ok(trackClips.includes(clipId));
  assert.equal((literals(graph.nodes[clipId]) as { duration: number }).duration, 30);

  // Evaluating the whole host with a resolver renders the nested frames off the instance node (override applied).
  const registry = createVideoOpRegistry();
  const frames = evaluateGraph(graph, registry, { registry, resolver: stubResolver("sub1", sub) })
    .outputs[instanceId]!.frames as RenderPlan;
  assert.equal(frames.durationMs, 7000, "the node's override drives the rendered sub");
});

// ── THE HEADLINE: a nested comp actually COMPOSITES into the PARENT program-out RenderPlan ──────────────
// The instance node's own `frames` port renders the sub (proven above). The remaining gap this closes: the
// clip that CONSUMES that instance must contribute the sub's rendered frames to the PARENT plan — as a
// `precomp` segment at the clip's position/in-out — so the nested comp renders in the preview, not just at
// the instance node's tap. Fully testable at the pure render-plan level (what the browser compositor reads).

test("a nested comp composites into the PARENT program-out plan as a precomp segment (overrides drive it)", () => {
  const host = projectToGraph(createProject("Host"), {});
  const { graph: sub } = subWithDurationParam(4);
  const { graph } = instanceNestedComposition(
    host,
    { path: "sub1", name: "My Comp" },
    { overrides: { len: 6 }, sub },
  );

  const registry = createVideoOpRegistry();
  const resolver = stubResolver("sub1", sub);
  // The TERMINAL program-out of the whole host — this is what the preview/compositor renders.
  const parent = evaluateVideoGraph(graph, { resolver });

  const seg = parent.segments.find((s) => s.kind === "precomp");
  assert.ok(seg, "the instance-sourced clip contributes a `precomp` segment to the parent plan");
  assert.ok(seg!.precomp, "the precomp segment carries the nested composition's rendered sub-plan");
  assert.equal(
    seg!.assetId,
    undefined,
    "a precomp segment has no assetId — its pixels come from the sub plan",
  );

  // The nested sub-plan IS the sub rendered standalone WITH the instance's overrides applied (len=6 → 6s).
  const subWithOverride = evaluateVideoGraph(setGraphInputValue(sub, "len", 6));
  assert.deepStrictEqual(
    seg!.precomp,
    subWithOverride,
    "the composited sub-plan matches the sub rendered with the override",
  );
  assert.equal(
    seg!.precomp!.durationMs,
    6000,
    "the override reshaped the nested composition inside the parent plan",
  );
});

test("changing the instance override re-drives the nested precomp inside the parent plan (live)", () => {
  const host = projectToGraph(createProject("Host"), {});
  const { graph: sub } = subWithDurationParam(4);
  const resolver = stubResolver("sub1", sub);
  const registry = createVideoOpRegistry();

  const short = instanceNestedComposition(
    host,
    { path: "sub1", name: "C" },
    { overrides: { len: 3 }, sub },
  ).graph;
  const long = instanceNestedComposition(
    host,
    { path: "sub1", name: "C" },
    { overrides: { len: 11 }, sub },
  ).graph;

  const segOf = (g: OpGraph) =>
    evaluateVideoGraph(g, { resolver }).segments.find((s) => s.kind === "precomp")!;
  assert.equal(segOf(short).precomp!.durationMs, 3000, "override len=3 → 3s nested precomp");
  assert.equal(
    segOf(long).precomp!.durationMs,
    11000,
    "override len=11 → 11s nested precomp — the override drives the parent-composited frames",
  );
});

test("nested comps composite to DEPTH — a precomp whose sub itself contains a precomp", () => {
  // Level-2 sub: a plain one-clip comp with a `len` param.
  const { graph: leaf } = subWithDurationParam(4);
  // Level-1 sub: a host that INSTANCES the leaf as its own precomp clip.
  const mid = instanceNestedComposition(
    projectToGraph(createProject("Mid"), {}),
    { path: "leaf", name: "Leaf" },
    { sub: leaf },
  ).graph;
  // Level-0 host: instances the mid comp.
  const top = instanceNestedComposition(
    projectToGraph(createProject("Top"), {}),
    { path: "mid", name: "Mid" },
    { sub: mid },
  ).graph;

  const resolver: InstanceResolver<VideoEvalCtx> = {
    get: (ref: PackageRef) =>
      ref.path === "leaf" ? { graph: leaf } : ref.path === "mid" ? { graph: mid } : undefined,
  };
  const plan = evaluateVideoGraph(top, { resolver });

  const outer = plan.segments.find((s) => s.kind === "precomp");
  assert.ok(outer?.precomp, "the top plan composites the mid comp as a precomp");
  const inner = outer!.precomp!.segments.find((s) => s.kind === "precomp");
  assert.ok(inner?.precomp, "the mid comp's own precomp (the leaf) composites one level deeper");
  assert.ok(
    inner!.precomp!.segments.some((s) => s.kind !== "gap"),
    "the leaf renders its own visual content at the bottom of the nest",
  );
});

// ── PREVIEW wiring — the pure helpers the browser compositor uses to render nested comps ────────────────
// The live preview renders off the Project projection (which drops the instance link). precompClipMap
// hands it back which clips are live precomps + their ref/overrides; subCompositionProject derives the
// sub's own Project with overrides applied. Both pure ⇒ testable without a browser.

test("precompClipMap identifies instance-sourced clips with their ref + overrides", () => {
  const host = projectToGraph(createProject("Host"), {});
  const { graph: sub } = subWithDurationParam(5);
  const { graph, clipId, instanceId } = instanceNestedComposition(
    host,
    { path: "sub1", name: "My Comp" },
    { overrides: { len: 8 }, sub },
  );

  const map = precompClipMap(graph);
  assert.ok(map[clipId], "the instance-sourced clip is flagged as a precomp");
  assert.equal(map[clipId]!.instanceId, instanceId, "it points back at its video.instance node");
  assert.equal(map[clipId]!.ref.path, "sub1");
  assert.deepStrictEqual(map[clipId]!.overrides, { len: 8 }, "the driving overrides ride along");

  // A plain asset-backed clip is NOT a precomp.
  const plainHost = projectToGraph(
    (() => {
      const p = createProject("Plain");
      const t = p.tracks.find((x) => x.kind === "video")!;
      const a = asset("v", "video", 5);
      t.clips.push(clipFromAsset(a, t.id, 0));
      return p;
    })(),
    {},
  );
  assert.deepStrictEqual(precompClipMap(plainHost), {}, "asset-backed clips are not precomps");
});

// ── EXPORT wiring — the offline MP4/WebM/GIF exporter renders precomp clips (not empty) ─────────────────
// The exporter is a SceneProvider that renders each output frame; for an instance-sourced (precomp) clip it
// samples the sub via the SAME shared derivation the preview uses (resolvePrecompFrame → NestedComp). The
// pixel render needs a browser canvas, but the frame-SOURCE derivation — which decides "sub content vs
// empty" and applies the instance overrides + clip-local sub-time — is pure and unit-testable here.

test("resolvePrecompFrame: the exporter's precomp frame source carries the sub's content (overrides applied), empty headless", () => {
  const host = projectToGraph(createProject("Host"), {});
  const { graph: sub, clipId: subClipId } = subWithDurationParam(4);
  const { graph, clipId } = instanceNestedComposition(
    host,
    { path: "sub1", name: "Nested" },
    { overrides: { len: 10 }, sub },
  );

  const precomp = precompClipMap(graph)[clipId]!;
  assert.ok(precomp, "the instance-sourced clip is flagged as a precomp");

  // The PARENT clip (drives clip-local sub-time) from the projected parent Project.
  const parentClip = graphToProject(graph)
    .project.tracks.flatMap((t) => t.clips)
    .find((c) => c.id === clipId)!;
  assert.ok(parentClip, "the precomp clip exists in the parent projection");

  // WITH a resolver (the interactive export path): the frame source resolves to the sub's rendered content —
  // NOT null/empty — and the instance's override reshaped it (len=10 → the sub's clip is 10s, not 4s).
  const resolver = stubResolver("sub1", sub);
  const frame = resolvePrecompFrame(resolver, precomp, parentClip, parentClip.start);
  assert.ok(
    frame,
    "with a resolver a precomp clip yields a sub frame (non-empty source), not null",
  );
  assert.ok(
    frame!.project.tracks.some((t) => t.clips.length > 0),
    "the exported sub frame carries real content, not an empty project",
  );
  const subClip = frame!.project.tracks.flatMap((t) => t.clips).find((c) => c.id === subClipId)!;
  assert.equal(
    subClip.duration,
    10,
    "the instance override reshaped the exported sub composition (vs the sub's default 4s)",
  );
  assert.equal(
    frame!.graph,
    sub,
    "the sub-graph rides along so the sub's OWN precomps recurse to depth",
  );

  // Per output frame the exporter samples the correct sub-frame (clip-local time honors trim/speed).
  const later = resolvePrecompFrame(resolver, precomp, parentClip, parentClip.start + 1)!;
  assert.ok(later.subTime > frame!.subTime, "a later output frame samples a later sub-frame");

  // WITHOUT a resolver (headless export) OR an unresolved ref → empty precomp: the honest, documented gap.
  assert.equal(
    resolvePrecompFrame(undefined, precomp, parentClip, 0),
    null,
    "headless (no resolver) → empty precomp",
  );
  assert.equal(
    resolvePrecompFrame(EMPTY_INSTANCE_RESOLVER, precomp, parentClip, 0),
    null,
    "unresolved ref → empty precomp",
  );
});

test("subCompositionProject derives the sub's Project with the instance overrides applied", () => {
  const { graph: sub, clipId } = subWithDurationParam(4);
  const { project, assets } = subCompositionProject(sub, { len: 12 });
  const subClip = project.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  assert.ok(subClip, "the sub's clip is present in its derived Project");
  assert.equal(
    subClip!.duration,
    12,
    "the override reshaped the sub's clip duration in the projection",
  );
  assert.ok(assets.subvid, "the sub carries its OWN media (never copied into the host)");

  // Without overrides it renders at the sub's default parameter value.
  assert.equal(
    subCompositionProject(sub)
      .project.tracks.flatMap((t) => t.clips)
      .find((c) => c.id === clipId)!.duration,
    4,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// THE TWO COMBINERS — the point of the `"clip"` port type and of numbered ports.
//
// A timeline and a layer stack are both "many inputs into one node", and they are
// NOT the same problem. These assert the difference, in both directions: a track's
// clip fan-in is provably order-INDEPENDENT because every value on it carries its
// own start and end, and the composite's layer stack is order-DEPENDENT and
// therefore states its order on numbered ports instead of implying it.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ONE one-track project with three shots — built once, so the only thing that varies between the
 * permutations below is the ORDER OF THE BINDINGS. (Rebuilding the project per permutation would mint a
 * fresh track id and the comparison would be about nanoid, not about ordering.)
 */
const STRAND = (() => {
  const project = createProject("Strand");
  project.tracks = [project.tracks.find((t) => t.name === "V1")!];
  const media = asset("m", "video", 30);
  const track = project.tracks[0]!;
  const clips = [0, 4, 8].map((start, i) => {
    const c = clipFromAsset(media, track.id, start);
    c.id = `clip_${i}`;
    c.duration = 4;
    c.inPoint = i;
    c.name = `shot ${i}`;
    return c;
  });
  // The PROJECT lists them in timeline order (that is what a Project is); the GRAPH is then rewired with
  // the bindings in whatever order a case asks for, which is the thing under test.
  track.clips = clips;
  return {
    project,
    trackId: track.id,
    clipIds: clips.map((c) => c.id),
    graph: projectToGraph(project, { m: media }),
  };
})();

/** The strand's graph with its track's clip fan-in wired in the given binding order. */
function strand(order: number[]): OpGraph {
  const bindings: PortBinding[] = order.map((i) => ({ node: STRAND.clipIds[i]!, port: "frames" }));
  return {
    ...STRAND.graph,
    nodes: {
      ...STRAND.graph.nodes,
      [STRAND.trackId]: {
        ...STRAND.graph.nodes[STRAND.trackId]!,
        inputs: {
          ...Object.fromEntries(
            Object.entries(STRAND.graph.nodes[STRAND.trackId]!.inputs).filter(
              ([k]) => !k.startsWith(CLIPS_PORT + "."),
            ),
          ),
          ...Object.fromEntries(bindings.map((b, i) => [`${CLIPS_PORT}.${i + 1}`, { wire: b }])),
        },
      },
    },
  };
}

test("A TIMELINE IS ORDER-AGNOSTIC: the same clips wired in any order compile to an IDENTICAL plan", () => {
  // The whole reason the timeline does NOT need numbered ports. Every value on the `clips` fan-in is a
  // TIMED CLIP — it carries its own start and in-point — so the sequence is recoverable from the wire and
  // the binding order carries no information at all. Six permutations, one plan.
  const reference = evaluateVideoGraph(strand([0, 1, 2]));
  for (const order of [
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const plan = evaluateVideoGraph(strand(order));
    assert.deepStrictEqual(
      plan,
      reference,
      `bindings in order ${order.join(",")} must compile identically`,
    );
  }
  // …and identical means identical all the way down, not merely "the segments sort the same": the
  // engine's own `unsupported` list is built by walking the clips, so a plan that agreed on segments and
  // disagreed here would still make binding order observable.
  const reversed = evaluateVideoGraph(strand([2, 1, 0]));
  assert.deepStrictEqual(
    reversed.segments.map((s) => s.clipId),
    reference.segments.map((s) => s.clipId),
  );
  assert.deepStrictEqual(reversed.unsupported, reference.unsupported);
  assert.deepStrictEqual(reversed.audio, reference.audio);

  // MUST-FAIL CONTROL: the plan is not simply insensitive to everything. Move ONE clip in TIME — the
  // property the order is derived FROM — and the compiled plan changes. Without this, "identical for
  // every permutation" would be satisfied by a plan that ignored the clips altogether.
  const moved = strand([0, 1, 2]);
  const shifted: OpGraph = {
    ...moved,
    nodes: {
      ...moved.nodes,
      clip_0: { ...moved.nodes.clip_0!, inputs: { ...moved.nodes.clip_0!.inputs, start: 20 } },
    },
  };
  assert.notDeepStrictEqual(evaluateVideoGraph(shifted).segments, reference.segments);
});

test("the ORDER a track presents its clips in is DERIVED from time, not from the bindings", () => {
  // The derivation itself, one level below the plan: whatever order the wires arrive in, the projection
  // the render engine is handed is in timeline order, tie-broken totally so nothing is left to chance.
  const plan = evaluateVideoGraph(strand([2, 0, 1]));
  assert.deepStrictEqual(
    plan.segments.filter((s) => s.kind !== "gap").map((s) => s.clipId),
    STRAND.clipIds,
  );
  // Two clips starting at the same instant are still ordered — by in-point, then by id — so a strand of
  // simultaneous clips has ONE reading rather than the reading its author happened to wire.
  const a = { clip: { id: "b", start: 1, inPoint: 2 }, media: undefined } as never;
  const b = { clip: { id: "a", start: 1, inPoint: 2 }, media: undefined } as never;
  const c = { clip: { id: "c", start: 1, inPoint: 0 }, media: undefined } as never;
  assert.deepStrictEqual(
    timelineOrder([a, b, c]).map((r) => r.clip.id),
    ["c", "a", "b"],
  );
  assert.deepStrictEqual(
    timelineOrder([c, b, a]).map((r) => r.clip.id),
    ["c", "a", "b"],
  );
});

test("A LAYER STACK IS ORDERED: the composite's z-order lives on numbered ports and drives the plan", () => {
  // The other half. Which track is the base layer is NOT on any wire — it is a bare authorial decision —
  // so it is stated by port NUMBER. Reordering the ports reorders the composition.
  const project = createProject("Stack");
  project.tracks = project.tracks.filter((t) => t.kind === "video");
  const media = asset("m", "video", 30);
  for (const [i, t] of project.tracks.entries()) {
    const c = clipFromAsset(media, t.id, 0);
    c.id = `on_${t.name}`;
    c.duration = 2 + i;
    t.clips = [c];
  }
  const graph = projectToGraph(project, { m: media });
  const [front, back] = project.tracks.map((t) => t.id) as [string, string];
  assert.deepStrictEqual(trackOrder(graph), [front, back]);

  // `buildRenderPlan` renders the BOTTOM-most video track with clips as the base layer and flags the rest
  // as multi-layer compositing, so the z-order is directly observable in the compiled plan.
  const base = evaluateVideoGraph(graph)
    .segments.filter((s) => s.kind !== "gap")
    .map((s) => s.clipId);
  const swapped = moveVariadicBinding(graph, COMPOSITE_NODE_ID, TRACKS_PORTS, 2, 1);
  assert.deepStrictEqual(trackOrder(swapped), [back, front]);
  const swappedBase = evaluateVideoGraph(swapped)
    .segments.filter((s) => s.kind !== "gap")
    .map((s) => s.clipId);
  assert.notDeepStrictEqual(
    swappedBase,
    base,
    "moving a wire between numbered ports restacks the layers",
  );
  assert.deepStrictEqual(base, [`on_${project.tracks[1]!.name}`]);
  assert.deepStrictEqual(swappedBase, [`on_${project.tracks[0]!.name}`]);
});

test("an EMPTY layer port keeps its number, and the projection simply has one fewer track", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  const dropped = removeTrackNodeAndKeepSlot(graph, project.tracks[1]!.id);
  assert.equal(trackSlots(dropped).length, project.tracks.length, "the port survives its wire");
  assert.equal(trackSlots(dropped)[1], null);
  assert.equal(trackOrder(dropped).length, project.tracks.length - 1);
  assert.equal(graphToProject(dropped).project.tracks.length, project.tracks.length - 1);
  // The tracks BELOW the hole did not renumber — which is the whole reason a removal leaves a hole.
  assert.equal(trackSlots(dropped)[2], project.tracks[2]!.id);
});

/** Remove only the track NODE, leaving the composite port it was wired to in place (as `removeNode` does). */
function removeTrackNodeAndKeepSlot(graph: OpGraph, trackId: string): OpGraph {
  const { [trackId]: _gone, ...nodes } = graph.nodes;
  const composite = graph.nodes[COMPOSITE_NODE_ID]!;
  const inputs: Record<string, unknown> = {};
  for (const [port, value] of Object.entries(composite.inputs)) {
    inputs[port] = (value as { wire?: PortBinding } | null)?.wire?.node === trackId ? null : value;
  }
  return { ...graph, nodes: { ...nodes, [COMPOSITE_NODE_ID]: { ...composite, inputs } } };
}

test("shrinking the layer count over a WIRED port is refused; the editing verbs keep the numbering honest", () => {
  const { project, assets } = richProject();
  const graph = projectToGraph(project, assets);
  const n = project.tracks.length;
  assert.deepStrictEqual(
    variadicShrinkBlockers(graph.nodes[COMPOSITE_NODE_ID]!, TRACKS_PORTS, n - 1),
    [`tracks.${n}`],
  );
  assert.throws(
    () => setVariadicCount(graph, COMPOSITE_NODE_ID, TRACKS_PORTS, n - 1),
    /would disconnect/,
  );

  // MUST-FAIL CONTROL: growing is free, and shrinking back over the EMPTY port it added is allowed —
  // otherwise the refusal above would just mean "the count is frozen".
  const grown = setVariadicCount(graph, COMPOSITE_NODE_ID, TRACKS_PORTS, n + 1);
  assert.equal(trackSlots(grown).length, n + 1);
  assert.equal(trackSlots(grown)[n], null);
  assert.equal(trackSlots(setVariadicCount(grown, COMPOSITE_NODE_ID, TRACKS_PORTS, n)).length, n);

  // insertTrackNode still splices, and now the splice is a visible renumbering of the stack.
  const inserted = insertTrackNode(graph, createTrack("video", "V0"), 0);
  assert.deepStrictEqual(trackOrder(inserted).slice(1), trackOrder(graph));
  assert.equal(orderedBindings(inserted.nodes[COMPOSITE_NODE_ID]!, TRACKS_PORTS).length, n + 1);
});

test("the port TYPES say what actually travels: media in, a timed clip out", () => {
  // The label was the lie that made a timeline look like a render pipeline: a `video.clip` node emits a
  // PLACEMENT, not pixels, and it is that placement on the wire that lets the fan-in above be unordered.
  const reg = createVideoOpRegistry();
  assert.equal(reg.get(VIDEO_OP.source)!.outputs[0]!.type, "media");
  assert.equal(reg.get(VIDEO_OP.clip)!.inputs[0]!.type, "media");
  assert.equal(reg.get(VIDEO_OP.clip)!.outputs[0]!.type, "clip");
  assert.equal(reg.get(VIDEO_OP.track)!.variadic![0]!.type, "clip");
  assert.equal(reg.get(VIDEO_OP.track)!.variadic![0]!.id, CLIPS_PORT);
  // The composite declares NO fixed inputs at all — its whole input surface is the ordered set.
  assert.deepStrictEqual(reg.get(VIDEO_OP.composite)!.inputs, []);
  assert.deepStrictEqual(reg.get(VIDEO_OP.composite)!.variadic, [TRACKS_PORTS]);
});

test("the layer stack's channel number is its depth; the clip channels are ordered by time", () => {
  const reg = createVideoOpRegistry();
  const composite = reg.get(VIDEO_OP.composite)!;
  const track = reg.get(VIDEO_OP.track)!;
  // Depth is NOT in the data, so it is numbered.
  assert.equal(composite.variadic?.length, 1);
  assert.equal(composite.variadic![0]!.id, "tracks");
  assert.ok(
    !isTemporalPortType(composite.variadic![0]!.type),
    "a layer slot must not claim to be timed",
  );
  // Time IS in the data, so the track reads its clip channels as a set, ordered by time.
  assert.equal(track.variadic![0]!.id, CLIPS_PORT);
  assert.ok(
    isTemporalPortType(track.variadic![0]!.type),
    "a clip wire carries values that know when they are",
  );
});
