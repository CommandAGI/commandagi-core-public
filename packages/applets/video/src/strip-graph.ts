// ---------------------------------------------------------------------------
// ONE STRIP'S GRAPH — what made the sound (or picture) of one clip, first to last.
// ---------------------------------------------------------------------------
// The video's op graph wires every clip to its track and every track to the program out; a clip's audio effects,
// its track's and the master's are parameters inside those nodes. A person who selects one strip asks a narrower
// question: what happens to THIS sound, in order, and what ran each step? This module answers it as a chain:
//
//   source file (and the script that made it, from the folder's provenance.json)
//   → turns (a speaker track: the pass, the take, and the script that found who speaks when)
//   → clip (in, out, its own volume) → the clip's audio effects
//   → the track's audio effects → the track's fader
//   → the master's audio effects → program out
//
// Each node names its op, the engine that runs it (the code that does the work, for a reader to find), and its
// parameters, with the place an edit goes (`target`). The strip panel (ui/ui/StripGraphPanel.tsx) draws it and
// writes each edit through the store, which writes it back into the `.vid.tsx`.
//
// PURE: a project in, a chain out.
// ---------------------------------------------------------------------------

import type { AudioEffectInstance, Clip, MediaAsset, Project, Track } from "./types";
import { findClip } from "./project";

/** Where an edit of a node's parameter goes. */
export type StripTarget =
  | { kind: "clip"; clipId: string }
  | { kind: "clipEffect"; clipId: string; effectId: string }
  | { kind: "trackEffect"; trackId: string; effectId: string }
  | { kind: "masterEffect"; effectId: string }
  | { kind: "fader"; trackId: string };

export interface StripParam {
  key: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The unit the engine reads it in. */
  unit?: string;
}

export interface StripNode {
  /** Stable within the chain (for React keys and tests). */
  id: string;
  /** What the node does: `source`, `turns`, `clip`, an audio effect's type, a picture effect's type, `fader`, `out`. */
  op: string;
  /** The op is a picture effect's type (a picture strip's `<effect>`), not an audio effect's. */
  picture?: true;
  /** Which part of the edit it belongs to. */
  scope: "source" | "clip" | "track" | "master" | "out";
  /** The thing it is about, as the file names it: a path, a speaker, a track's or a clip's name. */
  subject?: string;
  /** The code that does the work, as a reader finds it (a script, an ffmpeg filter, a function in the dsp). */
  engine?: string;
  /** What is known about the node and not edited here: label key → value. */
  facts: [string, string][];
  params: StripParam[];
  target?: StripTarget;
  enabled?: boolean;
  /** Runs in the headless render only; the live preview passes the sound through. */
  offline?: boolean;
}

/** Each audio effect's parameters as the engine reads them (min, max, step, unit). */
const AUDIO_PARAMS: Record<string, [string, number, number, number, string?][]> = {
  gain: [["gain", 0, 16, 0.01]],
  eq: [["lowGain", -40, 40, 0.5, "dB"], ["midGain", -40, 40, 0.5, "dB"], ["highGain", -40, 40, 0.5, "dB"]],
  lowpass: [["frequency", 10, 24000, 1, "Hz"], ["q", 0.0001, 100, 0.01]],
  highpass: [["frequency", 10, 24000, 1, "Hz"], ["q", 0.0001, 100, 0.01]],
  bandpass: [["frequency", 10, 24000, 1, "Hz"], ["q", 0.0001, 100, 0.01]],
  compressor: [["threshold", -100, 0, 0.5, "dB"], ["ratio", 1, 20, 0.1], ["attack", 0, 1, 0.001, "s"], ["release", 0, 1, 0.01, "s"]],
  reverb: [["decay", 0.01, 20, 0.1, "s"], ["mix", 0, 1, 0.01]],
  delay: [["time", 0, 2, 0.01, "s"], ["feedback", 0, 0.95, 0.01], ["mix", 0, 1, 0.01]],
  distortion: [["amount", 0, 1, 0.01], ["mix", 0, 1, 0.01]],
  denoise: [["reduction", 0.01, 97, 0.5, "dB"], ["floor", -80, -20, 1, "dB"]],
  loudness: [["target", -70, -5, 0.5, "LUFS"], ["peak", -9, 0, 0.1, "dB"]],
};

/** The code that runs each audio effect in the export (packages/applets/video/eval/src/render.ts and the dsp). */
const ENGINES: Record<string, string> = {
  gain: "dsp.applyGain",
  eq: "dsp.applyEq (250 Hz shelf, 1 kHz peak, 4 kHz shelf)",
  lowpass: "dsp biquad lowpass",
  highpass: "dsp biquad highpass",
  bandpass: "Web Audio biquad bandpass",
  compressor: "dsp.compressor",
  reverb: "dsp.applyReverb",
  delay: "dsp.applyDelay",
  distortion: "Web Audio WaveShaper",
  denoise: "ffmpeg afftdn",
  loudness: "ffmpeg ebur128 (BS.1770) → gain → alimiter",
};
const OFFLINE = new Set(["denoise", "loudness"]);

function effectNode(fx: AudioEffectInstance, scope: StripNode["scope"], target: StripTarget, i: number): StripNode {
  const spec = AUDIO_PARAMS[fx.type] ?? Object.keys(fx.params).map((k) => [k, -1e6, 1e6, 0.01] as [string, number, number, number]);
  return {
    id: `${scope}:${fx.id ?? i}`,
    op: fx.type,
    scope,
    ...(ENGINES[fx.type] ? { engine: ENGINES[fx.type] } : {}),
    facts: [],
    params: spec.map(([key, min, max, step, unit]) => ({ key, value: fx.params[key] ?? 0, min, max, step, ...(unit ? { unit } : {}) })),
    target,
    enabled: fx.enabled,
    ...(OFFLINE.has(fx.type) ? { offline: true } : {}),
  };
}

const OWN_OPS = new Set(["source", "turns", "clip", "fader", "out"]);

/**
 * Whose name a node's op is, for the editor's messages: the panel's own (`stripGraph.ops`), a picture effect's
 * (`library.effects.names`) or an audio effect's (`library.audioEffects.names`).
 */
export function stripNodeFamily(node: Pick<StripNode, "op" | "picture">): "own" | "picture" | "audio" {
  return OWN_OPS.has(node.op) ? "own" : node.picture ? "picture" : "audio";
}

const sec = (v: number) => `${Math.round(v * 1000) / 1000} s`;

/**
 * What a source file is, from the `provenance.json` of its folder (`docs/media.md`: footage/ and stems/ hold one):
 * its `from` line, the script and the model that made it. Absent when the folder has none.
 */
export function provenanceOf(json: unknown, fileName: string): string | undefined {
  const files = (json as { files?: Record<string, { from?: unknown; camera?: unknown }> } | null)?.files;
  const row = files?.[fileName];
  if (!row) return undefined;
  if (typeof row.from === "string") return row.from;
  if (typeof row.camera === "string") return row.camera;
  return undefined;
}

/**
 * The chain of the clip `clipId`: every node its sound (or, for a picture, its frames) passes, in order. `provenance`
 * is what `provenanceOf` read for the clip's source file, when the editor could read it. → [] for an unknown clip.
 */
export function stripChain(project: Project, assets: Record<string, MediaAsset>, clipId: string, provenance?: string): StripNode[] {
  const found = findClip(project, clipId);
  if (!found) return [];
  const { clip, track } = found as { clip: Clip; track: Track };
  const audible = track.kind === "audio" || clip.kind === "audio";
  const asset = clip.assetId ? assets[clip.assetId] : undefined;
  const nodes: StripNode[] = [];

  const path = asset?.path ?? asset?.name;
  if (path)
    nodes.push({
      id: "source",
      op: "source",
      scope: "source",
      subject: path,
      ...(provenance ? { engine: provenance } : {}),
      facts: asset?.duration ? [["length", sec(asset.duration)]] : [],
      params: [],
    });

  if (track.speaker && track.turns) {
    const t = track.turns;
    nodes.push({
      id: "turns",
      op: "turns",
      scope: "track",
      subject: track.speaker,
      ...(t.by ? { engine: t.by } : {}),
      facts: [
        ...(t.take ? [["take", t.take] as [string, string]] : []),
        ["pass", `${sec(t.in)} – ${sec(t.out)}`],
        ["turns", String(t.count)],
        ...(clip.turn ? [["says", clip.turn.says] as [string, string]] : []),
        ...(t.note ? [["note", t.note] as [string, string]] : []),
      ],
      params: [],
    });
  }

  nodes.push({
    id: "clip",
    op: "clip",
    scope: "clip",
    subject: clip.name,
    facts: [
      ["in", sec(clip.inPoint)],
      ["out", sec(clip.inPoint + clip.duration * clip.speed)],
      ["at", sec(clip.start)],
      ...(audible ? [] : ([["scale", String(Math.round(clip.transform.scaleX * 1000) / 1000)], ["x", String(clip.transform.x)], ["y", String(clip.transform.y)]] as [string, string][])),
    ],
    // A turn's clip is made by its track from the turns (code has no element of it to write a volume into).
    params: audible && !clip.turn ? [{ key: "volume", value: clip.volume, min: 0, max: 4, step: 0.01 }] : [],
    target: { kind: "clip", clipId: clip.id },
  });

  if (audible) {
    (clip.audioEffects ?? []).forEach((fx, i) => nodes.push(effectNode(fx, "clip", { kind: "clipEffect", clipId: clip.id, effectId: fx.id }, i)));
    (track.audioEffects ?? []).forEach((fx, i) => nodes.push(effectNode(fx, "track", { kind: "trackEffect", trackId: track.id, effectId: fx.id }, i)));
    nodes.push({
      id: "fader",
      op: "fader",
      scope: "track",
      subject: track.speaker ?? track.name,
      engine: "dsp.mixdown",
      facts: [["dB", track.volume > 0 ? (20 * Math.log10(track.volume)).toFixed(1) : "−∞"]],
      params: [{ key: "volume", value: track.volume, min: 0, max: 4, step: 0.01 }],
      target: { kind: "fader", trackId: track.id },
    });
    (project.masterEffects ?? []).forEach((fx, i) => nodes.push(effectNode(fx, "master", { kind: "masterEffect", effectId: fx.id }, i)));
  } else {
    for (const fx of clip.effects ?? []) nodes.push({ id: `fx:${fx.id}`, op: fx.type, picture: true, scope: "clip", engine: "WebGL (the headless render reports what it drops)", facts: [], params: [], enabled: fx.enabled });
  }

  nodes.push({ id: "out", op: "out", scope: "out", subject: project.name, facts: [["frame", `${project.settings.width}×${project.settings.height}, ${project.settings.fps} fps`]], params: [] });
  return nodes;
}

type Box = { left: number; top: number; width: number; height: number };

/**
 * Where the strip panel goes (computatrum's cursor pane: beside the point, flipped at an edge, held 8 px inside the
 * view). The timeline is at the foot of the pane, so the panel opens ABOVE the strip (`anchor.top`), to the right of
 * the point, and never over the playhead: when its span would cross `playheadX`, it moves to the playhead's other side.
 */
export function placeStripPanel(
  point: { x: number; top: number; bottom: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
  playheadX?: number | null,
): Box {
  const gapX = 24, gapY = 12, edge = 8;
  const fitsRight = point.x + gapX + size.width <= view.width - edge;
  let left = fitsRight ? point.x + gapX : point.x - gapX - size.width;
  const fitsAbove = point.top - gapY - size.height >= edge;
  let top = fitsAbove ? point.top - gapY - size.height : point.bottom + gapY;
  if (playheadX != null && playheadX > left - 6 && playheadX < left + size.width + 6) {
    const right = playheadX + 12, before = playheadX - 12 - size.width;
    left = right + size.width <= view.width - edge ? right : before >= edge ? before : left;
  }
  left = Math.max(edge, Math.min(view.width - size.width - edge, left));
  top = Math.max(edge, Math.min(view.height - size.height - edge, top));
  return { left: Math.round(left), top: Math.round(top), width: size.width, height: size.height };
}
