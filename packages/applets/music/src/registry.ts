// The MUSIC op registry — every node type's ports + `evaluate`. Evaluation is PURE: each op composes
// its resolved inputs into the render-tree (../music/types AudioSignal) that `performanceOf` reads as the sound
// kernel's performance. A midiClip emits its notes (offset into absolute beats); an instrument bundles
// the incoming notes with its spec (the kernel's); each effect wraps its upstream audio; a track applies
// its channel-strip params; the master sums its track channels into the terminal mix. See ./types.ts.

import { EFFECT_FIELDS } from "@commandagi/audio-core";
import { constantTempo } from "./audio";
import type { GraphNode } from "@commandagi/document/graph/types";
import {
  createOpRegistry,
  type OpDef,
  type OpRegistry,
} from "@commandagi/document/graph/registry";
import { channelValues, evaluateInstance, type InstanceResolver } from "@commandagi/document/graph";
import {
  MUSIC_NODE,
  effectNodeType,
  type AudioMedia,
  type AudioSignal,
  type AudioSourceParams,
  type EffectParams,
  type EffectSpec,
  type InstrumentParams,
  type MasterParams,
  type SampleAudio,
  type SampleParams,
  type MidiClipParams,
  type MidiSignal,
  type MusicEvalCtx,
  type Note,
  type TrackParams,
} from "./types";

/** The instrument of a track made in the studio: a preset of the sound kernel that sounds well with nothing changed. */
export const DEFAULT_INSTRUMENT = { preset: "grandPiano" } as const;

const MIDI_PORT = { id: "midi", name: "MIDI", type: "midi" as const };
const AUDIO_PORT = { id: "audio", name: "Audio", type: "audio" as const };

/** Normalize a single "audio" input to one AudioSignal (the first non-null upstream). Effects
 *  and tracks take one input; a null/absent upstream is a silent chain root. */
function oneAudio(resolved: unknown): AudioSignal | null {
  if (resolved == null) return null;
  if (Array.isArray(resolved)) return (resolved.find((x) => x != null) as AudioSignal) ?? null;
  return resolved as AudioSignal;
}

/** Normalize a `"media"` input to one {@link AudioMedia} (a media port is single-binding by nature). */
function oneMedia(resolved: unknown): AudioMedia | null {
  if (resolved == null) return null;
  const first = Array.isArray(resolved) ? resolved.find((x) => x != null) : resolved;
  return (first as AudioMedia | undefined) ?? null;
}

/** Collect every MidiSignal arriving on an instrument's "midi" channels into one flat, absolute-beat note list. */
function collectMidi(resolved: unknown): (Note & { at: number })[] {
  const list = resolved == null ? [] : Array.isArray(resolved) ? resolved : [resolved];
  const out: (Note & { at: number })[] = [];
  for (const sig of list) {
    if (sig && typeof sig === "object" && Array.isArray((sig as MidiSignal).notes)) {
      out.push(...(sig as MidiSignal).notes);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Collect every AudioSignal arriving on the master's "audio" channels. A `mix` arriving here is a
 *  LIVE-LINKED sub-project's own master sub-mix (from an `instance` node): FLATTEN it into the tracks it
 *  sums, so the top-level master's channels stay a flat list of `track`-kind signals — exactly what the Web
 *  Audio engine's `build()` materializes (it only lays out `track` inputs; a nested `mix` input would be
 *  dropped → silence). Recursive, so nested sub-projects fold in cleanly.
 *
 *  When a sub-mix is flattened, its OWN master fader (`master.volumeDb`) must survive — otherwise the
 *  linked project's master gain is silently dropped and only its per-track faders matter. So we carry an
 *  accumulated gain in dB (`gainDb`, 0 at the top) DOWN through the recursion and fold it into each
 *  contributed `track`'s `volumeDb`. dB adds ⇒ linear gains compose (multiply), so a sub-master at −6 dB
 *  attenuates every track it contributes by −6 dB, and nested sub-masters compose cleanly. The top-level
 *  call passes `gainDb = 0`, so this project's own tracks are untouched. */
function collectAudio(resolved: unknown, gainDb = 0): AudioSignal[] {
  const list = resolved == null ? [] : Array.isArray(resolved) ? resolved : [resolved];
  const out: AudioSignal[] = [];
  for (const x of list) {
    if (x == null || typeof x !== "object") continue;
    const sig = x as AudioSignal;
    if (sig.kind === "mix") {
      out.push(...collectAudio(sig.inputs, gainDb + (sig.master?.volumeDb ?? 0)));
    } else if (gainDb !== 0 && sig.kind === "track") {
      // Fold the accumulated sub-master gain into this contributed track's fader (dB addition).
      out.push({ ...sig, track: { ...sig.track, volumeDb: (sig.track.volumeDb ?? 0) + gainDb } });
    } else {
      out.push(sig);
    }
  }
  return out;
}

const midiClipDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.midiClip,
  category: "clip",
  inputs: [],
  outputs: [MIDI_PORT],
  defaultInputs: () =>
    ({
      name: "Clip",
      start: 0,
      length: 4,
      notes: [],
      loop: false,
    }) as MidiClipParams as unknown as Record<string, unknown>,
  evaluate(node, inputs) {
    const p = inputs as unknown as MidiClipParams;
    const start = p.start ?? 0;
    const length = p.length ?? 4;
    const notes = Array.isArray(p.notes) ? p.notes : [];
    const out: (Note & { at: number })[] = [];
    // The base pass places every note at clip.start + note.start.
    for (const n of notes) out.push({ ...n, at: start + n.start });
    // A looping clip repeats its content across `length` up to the last note that fits (bounded to keep
    // evaluation finite; the arrangement bars gate final playback).
    if (p.loop && length > 0 && notes.length) {
      const contentEnd = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
      if (contentEnd > 0 && contentEnd < length) {
        for (let off = contentEnd; off < length; off += contentEnd) {
          for (const n of notes) {
            if (n.start + off >= length) continue;
            out.push({ ...n, id: `${n.id}_l${off}`, at: start + n.start + off });
          }
        }
      }
    }
    const sig: MidiSignal = { notes: out };
    return { midi: sig };
  },
};

const instrumentDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.instrument,
  category: "instrument",
  inputs: [],
  variadic: [{ id: "midi", name: "MIDI", type: "midi" }],
  outputs: [AUDIO_PORT],
  defaultInputs: () =>
    ({
      name: "Instrument",
      spec: { ...DEFAULT_INSTRUMENT },
    }) as InstrumentParams as unknown as Record<string, unknown>,
  evaluate(node, resolved): { audio: AudioSignal } {
    const p = resolved as unknown as InstrumentParams;
    return {
      audio: {
        kind: "instrument",
        nodeId: node.id,
        instrument: p.spec,
        notes: collectMidi(channelValues(node, "midi", resolved)),
      },
    };
  },
};

/** An effect op for one kind of the sound kernel. A new effect holds its kind alone: the kernel has each field's default. */
function effectDef(kind: string): OpDef<MusicEvalCtx> {
  const name = kind[0]!.toUpperCase() + kind.slice(1);
  const spec: EffectSpec = { kind };
  return {
    type: effectNodeType(kind),
    category: "effect",
    inputs: [{ id: "audio", name: "In", type: "audio" }],
    outputs: [AUDIO_PORT],
    defaultInputs: () => ({ name, spec: { ...spec } }) as EffectParams as unknown as Record<string, unknown>,
    evaluate(node, resolved): { audio: AudioSignal } {
      const p = resolved as unknown as EffectParams;
      return {
        audio: { kind: "effect", nodeId: node.id, effect: p.spec, input: oneAudio(resolved.audio) },
      };
    },
  };
}

const trackDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.track,
  category: "mixer",
  inputs: [{ id: "audio", name: "In", type: "audio" }],
  outputs: [AUDIO_PORT],
  defaultInputs: () =>
    ({
      name: "Track",
      volumeDb: 0,
      pan: 0,
      mute: false,
      solo: false,
      colorIndex: 0,
    }) as TrackParams as unknown as Record<string, unknown>,
  evaluate(node, resolved): { audio: AudioSignal } {
    const p = resolved as unknown as TrackParams;
    return { audio: { kind: "track", nodeId: node.id, track: p, input: oneAudio(resolved.audio) } };
  },
};

const masterDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.master,
  category: "mixer",
  inputs: [],
  variadic: [{ id: "audio", name: "Track", type: "audio" }],
  outputs: [AUDIO_PORT],
  defaultInputs: () =>
    ({
      name: "Master",
      volumeDb: 0,
      tempo: constantTempo(120),
      timeSig: { num: 4, den: 4 },
      bars: 8,
    }) as MasterParams as unknown as Record<string, unknown>,
  evaluate(node, resolved): { audio: AudioSignal } {
    const p = resolved as unknown as MasterParams;
    return {
      audio: { kind: "mix", nodeId: node.id, master: p, inputs: collectAudio(channelValues(node, "audio", resolved)) },
    };
  },
};

/** THE MEDIA HALF of the media→clip split: one audio FILE described as a finished work — no inputs, one
 *  `"media"` output. It has an extent of its own (`durationSeconds`) and no position in the song, which is
 *  precisely what distinguishes it from the `sample` clip that places it. */
const audioSourceDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.audioSource,
  category: "source",
  inputs: [],
  outputs: [{ id: "media", name: "Media", type: "media" }],
  defaultInputs: () =>
    ({ name: "Audio" }) as AudioSourceParams as unknown as Record<string, unknown>,
  evaluate(node, resolved): { media: AudioMedia } {
    const p = resolved as unknown as AudioSourceParams;
    return {
      media: {
        kind: "media",
        nodeId: node.id,
        name: p.name ?? "Audio",
        url: p.url,
        mime: p.mime,
        durationSeconds: p.durationSeconds,
      },
    };
  },
};

/** THE CLIP HALF: a file PLACED on the arrangement — a start, a length, a loop flag and an offset into the
 *  source. Its media is EITHER an upstream `audioSource` on the `media` input OR its own `url` param, and
 *  naming both is a named error: a clip has exactly one source, and two would be a document that can
 *  disagree with itself. Its `audio` output is the render-tree one-shot the engine decodes + plays. */
const sampleDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.sample,
  category: "clip",
  inputs: [{ id: "media", name: "Media", type: "media" }],
  outputs: [AUDIO_PORT],
  defaultInputs: () =>
    ({
      name: "Sample",
      gain: 1,
      start: 0,
      length: 4,
      loop: false,
      offsetSeconds: 0,
    }) as SampleParams as unknown as Record<string, unknown>,
  evaluate(node, resolved): { audio: AudioSignal } {
    const p = resolved as unknown as SampleParams;
    const media = oneMedia(resolved.media);
    if (media && p.url) {
      throw new Error(
        `sample node "${node.id}" binds a media source AND names its own url — a clip quotes exactly one ` +
          `work. Clear the node's \`url\` param, or unbind its \`media\` input.`,
      );
    }
    return {
      audio: {
        kind: "sample",
        nodeId: node.id,
        ...(p.src ? { src: p.src } : {}),
        url: media?.url ?? p.url,
        gain: p.gain ?? 1,
        start: Math.max(0, p.start ?? 0),
        length: Math.max(0, p.length ?? 4),
        loop: p.loop ?? false,
        offsetSeconds: Math.max(0, p.offsetSeconds ?? 0),
        ...(p.stretch !== undefined ? { stretch: p.stretch } : {}),
        ...(p.stretchMode !== undefined ? { stretchMode: p.stretchMode } : {}),
        ...(p.reverse !== undefined ? { reverse: p.reverse } : {}),
      },
    };
  },
};

/** An audio track's player: the sum of the audio clips on its `audio` channels, in channel order. */
const playerDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.player,
  category: "instrument",
  inputs: [],
  variadic: [{ id: "audio", name: "Clip", type: "audio" }],
  outputs: [AUDIO_PORT],
  defaultInputs: () => ({ name: "Audio" }),
  evaluate(node, resolved): { audio: AudioSignal } {
    const inputs = channelValues(node, "audio", resolved).filter((x): x is SampleAudio => !!x && (x as AudioSignal).kind === "sample");
    return { audio: { kind: "player", nodeId: node.id, inputs } };
  },
};

/** A resolver that never resolves — the default when `evaluateGraph` runs with no preloaded instances
 *  (so an instance node renders silent, never throws). */
const EMPTY_RESOLVER: InstanceResolver<MusicEvalCtx> = { get: () => undefined };

/** A LIVE-LINKED sub-project node: no inputs, one `audio` output = the referenced `.mus.tsx`'s master sub-mix.
 *  It resolves its ref through `ctx.resolver` (populated async by `prepareInstances`), applies the node's
 *  param overrides to the sub-project's parameters, evaluates the sub-graph with the SAME music registry
 *  (`ctx.registry`) so nested instances resolve, and emits its terminal `audio`. That sub-mix is FLATTENED
 *  into the host master's track channels by `collectAudio`, so the engine actually sums it. Silent (undefined
 *  audio) when the ref is unresolved (not yet loaded / failed) or no registry is threaded on the ctx. */
const instanceDef: OpDef<MusicEvalCtx> = {
  type: MUSIC_NODE.instance,
  category: "instance",
  inputs: [],
  outputs: [AUDIO_PORT],
  evaluate(node, resolved, ctx): { audio: AudioSignal | undefined } {
    const registry = ctx.registry;
    if (!registry) return { audio: undefined };
    return evaluateInstance<MusicEvalCtx>(node, resolved, {
      resolver: ctx.resolver ?? EMPTY_RESOLVER,
      registry,
      ctx,
      outputPort: "audio",
    }) as { audio: AudioSignal | undefined };
  },
};

/** Build a fresh music op registry with all node types registered. One per document/editor instance. */
export function createMusicRegistry(): OpRegistry<MusicEvalCtx> {
  const reg = createOpRegistry<MusicEvalCtx>();
  reg.register(midiClipDef);
  reg.register(instrumentDef);
  reg.register(trackDef);
  reg.register(masterDef);
  reg.register(instanceDef);
  reg.register(sampleDef);
  reg.register(playerDef);
  reg.register(audioSourceDef);
  // One op for each effect kind the sound kernel describes (docs/music.md § the effects).
  for (const kind of Object.keys(EFFECT_FIELDS)) reg.register(effectDef(kind));
  return reg;
}
