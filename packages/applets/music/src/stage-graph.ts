// MUSIC ⇄ THE STAGE GRAPH — a song as bundles, representations and taps.
//
// Music already IS an op-graph: `./registry` answers "what does this document SOUND LIKE?". The stage
// graph (`@commandagi/document/stage`) answers the other question — "what THINGS are in here,
// how is each described, which description is live, and what leaves the document?". A `.mus.tsx` is
// genuinely that shape, and this module is the mapping, derived from what `app-music` actually models
// rather than by analogy with the video bridge it sits beside.
//
// ── THE MEDIA LADDER, RUNG BY RUNG, FOR A SONG ──────────────────────────────────────────────────────
//
// A rung is WHAT AN OPERATION AT THIS RUNG IS WRITTEN OVER (see `MEDIA_SCALES`), never containment. Read
// that way each of the four rungs has exactly one meaning here, and all four are occupied:
//
//   song        → `composition`. The whole work as ONE object: tempo, time signature, the bar count that
//                 IS its render bound, the master fader. Every quantity is a summary of what is below it.
//                 Lives on the `master` node, which is where `.mus.tsx` already keeps song transport, so this
//                 rung reads a fact the document states rather than one this file computes.
//   audio file  → `composition`, and `composition` ONLY. An imported/generated file is a FINISHED WORK
//                 this song quotes, and its metadata has the same shape as the song's (a duration, a
//                 rate). It carries NO sampled description of its own: the PCM a mixdown produces is the
//                 PCM its CLIPS ask for, and giving the file a `frame` rung would put the same samples on
//                 the wire twice — counted twice by every budget, and demotable independently of the clip
//                 that quotes them. The deferred ref lives on the clip. (Exactly the video bridge's rule
//                 for a `MediaAsset`, and it holds for the same reason, which is why it is stated again
//                 rather than inherited.)
//   channel strip → `sequence`. An ordered arrangement that sums as one. Its fader, pan, mute and solo
//                 GOVERN what sits on it and describe no samples; its instrument and insert chain are
//                 part of that description, not members of their own — an instrument is not a thing
//                 placed in a song, it is HOW a strip turns notes into samples, and it appears here and
//                 as the producer named on each of its clips' sampled rung.
//   clip        → `shot`, with up to TWO descriptions of itself: its placement (start, length, loop,
//                 offset — a `state`) and its content SAMPLED (`frame`·`raster`, a PCM lattice). A MIDI
//                 clip and an audio clip are both `shot`s: one is a placed block of note events, the
//                 other a placed region of a file, and "one placed piece of content" covers both.
//   mixdown / transport → `output` TAPS. What leaves the document.
//
// ── THE QUESTION THIS DOMAIN ASKS THAT THE OTHERS DID NOT ───────────────────────────────────────────
//
// A synthesised instrument's output is GENERATED FROM NOTE EVENTS; there is no buffer anywhere. So is a
// rendered buffer a `frame`·`raster` description of the clip, or a different thing?
//
// It is a `frame`·`raster`, and the substrate settles it without needing a new concept. The KIND is
// already right: `raster` is defined as "a regularly sampled lattice whose samples ARE the artifact",
// naming an audio buffer's PCM outright and saying a mono buffer is a 1-D lattice. The RUNG is right: a
// synthesised clip's samples are a finer description OF THAT CLIP, 1:1, which is what `resolution` routes
// between. What actually differs between a synthesised clip and a sampled one is PROVENANCE, and the
// substrate already carries that on a different axis — {@link Representation} is either `feature`
// (DERIVED from something in this document) or `asset` (DEFERRED, acquired from outside):
//
//   • an audio clip's samples are `asset: <url>`, `source: "media"` — bytes that exist, fetched only if a
//     `resolution` node routes to them. Nothing decodes a file because a document mentions it.
//   • a MIDI clip's samples are `feature: <instrument node id>`, `source: "synth"` — they exist NOWHERE
//     until something evaluates the instrument, and the representation names the node that would do it.
//     This is precisely the shape the Draw bridge uses for a page's pixels (`feature: <composite node>`),
//     and it is the honest one: a scene DERIVED from the document is never acquired alongside it.
//
// Two consequences worth stating because they are checkable. A synthesised clip is NOT deferred — it
// appears in `report.synthesized` and never in `report.deferred` — and yet it is fully subject to the
// sample budget, because a budget is about what a render must PRODUCE and producing is exactly what a
// synth does. And a MIDI clip that reaches NO instrument has no sampled description at all: there is
// nothing that could produce its samples, so it is `unsampled` and said to be, never given an invented
// buffer.
//
// ── WHAT IS REFUSED, AND WHERE THE VIDEO/DRAW ARGUMENTS DID NOT SURVIVE ─────────────────────────────
//
//   • **A STRIP HAS NO SAMPLES OF ITS OWN.** A stem is what a strip's CLIPS become once its governors are
//     applied — a product of the strip, not a finer description of it. Declaring one would put the same
//     PCM on the wire twice and let a stem be demoted independently of the clips it is made of. Same
//     refusal, same reason, as the file above. (The Draw bridge DOES give a layer a rasterized stratum,
//     and that is not an inconsistency: a drawing's layer is a region of one static image, so its raster
//     is a description of the layer itself; a mixer strip is a routing of other things.)
//   • **THERE IS NO SOLVER — but NOT for the reason the video bridge gave.** Video refused a `solver`
//     stage on the grounds that "a render is a pure function of the document, with no state between
//     frames". That argument does NOT survive contact with audio: an ADSR envelope, a delay line's
//     feedback and a reverb tail are genuinely stateful recurrences carried from sample to sample, and
//     pretending otherwise here would be the analogy this file is supposed to avoid. The refusal rests on
//     two other feet instead, and they hold. (1) A `solver` stage is a dynamics family THE RUNTIME STEPS
//     at the plan's clock, exchanging state with other stages through `couple`; a filter's state never
//     leaves the single pure evaluation that produced it, and nothing else in the document can see it.
//     (2) A stage names a family, and naming one with no registered factory is a declared-not-executing
//     stage — a permanently unrunnable rung in every music plan whose only effect is to mislabel
//     synthesis as integration. So a music {@link StagePlan} has ZERO stages, and that is the honest
//     state rather than a gap.
//   • **THERE IS NO COUPLING**, because `couple` compiles to an exchange between two STAGES and there are
//     none. The one candidate anybody would name — a sidechain, one strip's level ducking another — is
//     a field of an effect (`EffectSpec.sidechain`) that the kernel's renderer resolves inside one block:
//     it makes the strip that is listened to first, in an order of parts that refuses a cycle. That is an
//     order of evaluation, not an exchange between stages. Recorded rather than quietly omitted.
//   • **A SONG IS NOT A FOLD — and here the ARITHMETIC that carried video does not carry.** The video
//     bridge could settle this with a calculation: `MAX_LOOP_STEPS` is 1024, so at 30 fps a fold over
//     frames cannot express 35 seconds of video. Beats are coarser, and the same ceiling at 120 bpm is
//     over eight minutes — comfortably a whole song. So the refusal has to be STRUCTURAL, which is the
//     Draw bridge's ground and it is the right one: a temporal `container` re-evaluates ONE SUBGRAPH once
//     per iteration, and the clips sounding at beat 3 are different nodes from the ones at beat 7, not
//     another pass over the same ones. The one genuine repetition a `.mus.tsx` has — a looping `midiClip` —
//     is already resolved IN THE DOCUMENT (`midiClip.evaluate` emits the repeats as notes), so it is
//     data, not a loop the plan runs. A live-linked sub-project IS a container, an ordinary one-pass
//     boundary with no `maxSteps`, and this module never emits a loop.
//   • **PROXY / PREVIEW IS NOT A RUNG.** Bouncing at 24 kHz is the same description more cheaply, and
//     `resolution` selects by LEVEL. What a proxy actually is is a COST, so the budget gate below carries
//     it and what does not fit falls back to its placement — which is exactly what a DAW does when it
//     cannot render everything: it draws the block and plays nothing.
//
// ── THE TWO GATES, WHICH ARE TWO DIFFERENT QUESTIONS ────────────────────────────────────────────────
//
//   1. WHAT RUNS — an ASK, and a well-definedness test on it. An arrangement view wants the schedule (it
//      draws blocks on a beat grid) and a bouncer wants the samples; neither is the cheap version of the
//      other, so the MODE is stated (`request`). The one thing the DOCUMENT can settle is settled in the
//      open: a graph-scope `code` node derives the extent from the wire, and a second refuses to call it
//      a mixdown when nothing in the song can be sampled. A `choose` takes the case name and the branch
//      it passes over is GATED — the decision lands in `StagePlan.routing`.
//   2. WHAT IS PRODUCED — an AFFORDABILITY, per member. Inside the mixdown branch the `resolution` node
//      carries the stated sample budget, so clips route finest-first until it is spent and the rest fall
//      back to their placement. Absent a stated budget there is no ceiling, exactly as the substrate's
//      own `budget` is optional.
//
// PURE: synthesises nothing, decodes nothing, fetches nothing. An `OpGraph` in, an `OpGraph` out.

import {
  stage,
  stageGraph,
  type BundleMember,
  type GroupParams,
  type Representation,
} from "@commandagi/document/stage";
import { type GraphNode, type OpGraph } from "@commandagi/document/graph";
import {
  beatSpanSeconds,
  beatsPerBar,
  beatsToSeconds,
  constantTempo,
  songBeats,
  tempoAt,
} from "./audio";
import type { TempoMap } from "@commandagi/time";
import { listTracks, masterParams, type TrackView } from "./project";
import {
  MUSIC_NODE,
  type AudioSourceParams,
  type InstrumentParams,
  type MasterParams,
  type MidiClipParams,
  type SampleParams,
  type TrackParams,
} from "./types";

import { wiresInto, literals } from "@commandagi/document/graph";
import { resolveInstrument } from "@commandagi/audio-core";
// ── The input ────────────────────────────────────────────────────────────────────────────────────────

/**
 * ONE song, and the songs it links.
 *
 * Recursive on purpose: a live-linked `.mus.tsx` is another whole document, and the only honest way to put
 * its contents inside a `container` is to be handed them. An instance whose sub-project is NOT supplied
 * is REPORTED (`report.unlinked`) rather than given invented contents.
 */
export interface MusicComposition {
  graph: OpGraph;
  /** Live-linked sub-projects, keyed by the `music.instance` NODE id whose ref they are. */
  nested?: Record<string, MusicComposition>;
  /**
   * WHICH DESCRIPTION this document is being asked for. `"arrangement"` (the default) is the schedule an
   * arrangement view draws; `"mixdown"` is the samples a bouncer writes. An ASK, not a quality.
   */
  request?: MusicMode;
  /**
   * The sample ceiling this document affords, in SAMPLES (PCM frames). ABSENT = no ceiling, exactly as the
   * substrate's own `budget` is absent. Only meaningful inside the mixdown branch.
   */
  sampleBudget?: number;
  /**
   * The rate a mixdown is DESCRIBED at.
   *
   * Not a document fact, and deliberately not stored as one: a `.mus.tsx` is written in BEATS, and the
   * lattice a render samples it onto belongs to the renderer (the browser engine takes whatever its
   * `AudioContext` runs at). So it is an input to the description, defaulted to {@link MIXDOWN_RATE} and
   * echoed in the report, rather than a number invented on the document's behalf and then hidden.
   */
  sampleRate?: number;
}

/** The rate this bridge describes a mixdown at when a caller states none. Reported, never silent. */
export const MIXDOWN_RATE = 48_000;

// ── Ids ──────────────────────────────────────────────────────────────────────────────────────────────

/** Member ids must be writable by every other node, so the producers' own character rule applies. */
const ID_SAFE = /[^A-Za-z0-9_.:/-]+/g;

function slug(raw: string, fallback: string): string {
  const s = raw.replace(ID_SAFE, "_").replace(/^[^A-Za-z0-9]+/, "");
  return s || fallback;
}

/**
 * Sanitize, then de-duplicate WITHIN A KIND — two clips whose names differ only in punctuation must not
 * become one member, and a strip called "x" must not push a clip called "x" to "x_2" for no reason.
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
export const MUSIC_LAYERS = {
  song: "media:song",
  source: "media:source",
  strip: "media:strip",
  clip: "media:clip",
} as const;

/** The members a song puts on the wire, plus what the bridge could and could not describe. */
export interface MusicBundle {
  members: BundleMember[];
  /** The song member's id — the one thing every other member belongs to. */
  songId: string;
  /** CLIP ids whose sampled description is a DEFERRED ref (an audio file), unresolved until routed to. */
  deferred: string[];
  /** CLIP ids whose sampled description is DERIVED in this document — a synth named by node id. */
  synthesized: string[];
  /**
   * CLIP ids the document supports no sampled description for: a MIDI clip reaching no instrument, an
   * audio clip naming no file. Recorded rather than papered over — a member with an invented buffer is
   * worse than one with none.
   */
  unsampled: string[];
  /** Clip node ids reaching no strip: in the document, reaching no output, and said so rather than hidden. */
  detached: string[];
  /** `music.instance` node ids whose sub-project was not supplied — a live link nobody handed us. */
  unlinked: string[];
  /** CLIP ids that extend past the song's own stated render bound (`master.bars`). */
  beyondBound: string[];
  /** The song's stated length in beats and in seconds, and the rate a mixdown is described at. */
  beats: number;
  seconds: number;
  sampleRate: number;
}

/** One clip's extent, in the song's own beats and in seconds at its tempo. */
interface ClipExtent {
  beats: number;
  seconds: number;
  /** The last beat this clip is audible at — what `beyondBound` is measured against. */
  endBeat: number;
}

/**
 * A MIDI clip's audible extent.
 *
 * `length` is a visual/loop bound and notes past it still play (`MidiClipParams`), so the extent is the
 * greater of the two. The instrument's RELEASE is then added in SECONDS, because a synth's tail is real
 * audio a mixdown has to write and it is measured in time rather than in beats — which is also why it is
 * added after the tempo conversion rather than before it.
 */
/** The release an instrument's spec states (a preset's own when the code names one), in seconds; 0 when it states none. */
function releaseOf(instrument: InstrumentParams | null | undefined): number {
  if (!instrument) return 0;
  const release = resolveInstrument(instrument.spec).release;
  return typeof release === "number" ? Math.max(0, release) : 0;
}
/** An instrument's kind: its own, or its preset's. */
const kindOf = (instrument: InstrumentParams) => resolveInstrument(instrument.spec).kind;

function midiExtent(
  p: MidiClipParams,
  instrument: InstrumentParams | null,
  tempo: TempoMap,
): ClipExtent {
  const notes = Array.isArray(p.notes) ? p.notes : [];
  const lastNote = notes.reduce((m, n) => Math.max(m, (n.start ?? 0) + (n.dur ?? 0)), 0);
  const beats = Math.max(0, Math.max(p.length ?? 0, lastNote));
  const release = releaseOf(instrument);
  return {
    beats,
    seconds: beatSpanSeconds(p.start ?? 0, beats, tempo) + release,
    endBeat: (p.start ?? 0) + beats,
  };
}

/** An audio clip's extent: the arrangement region it occupies. Looping fills the region, never extends it. */
function sampleExtent(p: SampleParams, tempo: TempoMap): ClipExtent {
  const beats = Math.max(0, p.length ?? 0);
  return {
    beats,
    seconds: beatSpanSeconds(Math.max(0, p.start ?? 0), beats, tempo),
    endBeat: Math.max(0, p.start ?? 0) + beats,
  };
}

/** A PCM description of a clip, in the mixdown's own lattice. One stream — a clip is mono before its pan. */
function pcm(
  extent: ClipExtent,
  sampleRate: number,
  provenance: { feature: string; source: string } | { asset: string; source: string },
  params: Record<string, unknown>,
): Representation {
  return {
    level: "frame",
    kind: "raster",
    ...provenance,
    cost: Math.max(1, Math.round(extent.seconds * sampleRate)),
    params: {
      lattice: "pcm",
      sampleRate,
      channels: 1,
      seconds: extent.seconds,
      beats: extent.beats,
      ...params,
    },
  };
}

/**
 * The SAMPLED description first, the placement second — the order the pre-routing bundle reads in.
 *
 * A member's active representation before any `resolution` node is simply the first declared one, so
 * putting the sampled one there makes an unrouted bundle report what PRODUCING this document would cost.
 * That is exactly the number the routing decision is made from, and having the `extent` node read it off
 * the wire keeps the derivation in the document rather than in this file.
 */
function sampledFirst(sampled: Representation | null, placement: Representation): Representation[] {
  return sampled ? [sampled, placement] : [placement];
}

/**
 * Every member of a song, with every description the document actually supports.
 *
 * Each is present exactly when the document carries it: a MIDI clip reaching no instrument gets NO
 * sampled description rather than a guessed buffer, and an audio clip naming no file gets none either.
 */
export function musicBundle(input: MusicComposition, prefix = ""): MusicBundle {
  const { graph } = input;
  const sampleRate = input.sampleRate ?? MIXDOWN_RATE;
  const master: MasterParams = masterParams(graph);
  // The map itself, not a bpm. A song with no map declared is a document that never stated its speed —
  // 120 is the editor's default for a NEW song, applied at the one place a new song is created, not
  // silently substituted here for a document that lost it.
  const tempo: TempoMap = master.tempo?.length ? master.tempo : constantTempo(120);
  const beats = songBeats(master);
  const seconds = beatsToSeconds(beats, tempo);

  const members: BundleMember[] = [];
  const deferred: string[] = [];
  const synthesized: string[] = [];
  const unsampled: string[] = [];
  const detached: string[] = [];
  const unlinked: string[] = [];
  const beyondBound: string[] = [];
  const taken = new Set<string>();
  const id = (kind: string, raw: string, fallback: string): string =>
    mintId(prefix, kind, raw, fallback, taken);

  const strips: TrackView[] = listTracks(graph);
  const noteCount = Object.values(graph.nodes)
    .filter((n) => n.type === MUSIC_NODE.midiClip)
    .reduce((n, c) => n + ((literals(c) as unknown as MidiClipParams).notes?.length ?? 0), 0);

  // ── The song itself ──────────────────────────────────────────────────────────────────────────────
  const songId = id("song", graph.id, "song");
  members.push({
    id: songId,
    name: (graph.meta?.name as string | undefined) ?? master.name ?? graph.id,
    layer: MUSIC_LAYERS.song,
    representations: [
      {
        level: "composition",
        kind: "state",
        source: "song",
        cost: 1,
        params: {
          // The MAP is the authority and travels with the representation, so a consumer holding this
          // bundle can convert its beats without walking back to the master node. `tempo` beside it is
          // the readout at the song's start — a summary, explicitly labelled as one.
          tempo: tempoAt(tempo),
          tempoMap: tempo,
          timeSigNum: master.timeSig?.num ?? 4,
          timeSigDen: master.timeSig?.den ?? 4,
          beatsPerBar: beatsPerBar(master.timeSig),
          bars: master.bars,
          beats,
          seconds,
          sampleRate,
          masterVolumeDb: master.volumeDb ?? 0,
          strips: strips.length,
          notes: noteCount,
        },
      },
    ],
  });

  // ── Sources — an imported file is a finished work this song quotes ───────────────────────────────
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== MUSIC_NODE.audioSource) continue;
    const p = literals(node) as unknown as AudioSourceParams;
    members.push({
      id: id("source", node.id, "source"),
      name: p.name ?? node.id,
      layer: MUSIC_LAYERS.source,
      // ONE description, at `composition`, and no finer one — see the module header. The bytes are NAMED
      // here so a reader can find them, but the deferred ref a `resolution` node actually resolves lives
      // on the clips, which are the things a mixdown has to produce.
      representations: [
        {
          level: "composition",
          kind: "state",
          source: "asset",
          cost: 1,
          params: {
            node: node.id,
            ...(p.url ? { url: p.url } : {}),
            ...(p.mime ? { mime: p.mime } : {}),
            ...(p.durationSeconds != null ? { durationSeconds: p.durationSeconds } : {}),
            ...(p.durationSeconds != null
              ? { samples: Math.round(Math.max(0, p.durationSeconds) * sampleRate) }
              : {}),
          },
        },
      ],
    });
  }

  // ── Strips and their clips ───────────────────────────────────────────────────────────────────────
  const owned = new Set<string>();
  for (const view of strips) {
    const stripId = id("strip", view.trackId, "strip");
    const t: TrackParams = view.track;
    members.push({
      id: stripId,
      name: t.name ?? view.trackId,
      layer: MUSIC_LAYERS.strip,
      // `sequence`·`state` and NOTHING finer: a stem is what this strip's CLIPS become, a product of the
      // strip and not a description of it. See the module header's refusal.
      representations: [
        {
          level: "sequence",
          kind: "state",
          source: "song",
          cost: Math.max(1, view.clipIds.length + view.audioClipIds.length),
          params: {
            node: view.trackId,
            volumeDb: t.volumeDb ?? 0,
            pan: t.pan ?? 0,
            mute: !!t.mute,
            solo: !!t.solo,
            clips: view.clipIds.length + view.audioClipIds.length,
            effects: view.effectIds.length,
            ...(view.instrument
              ? { instrument: kindOf(view.instrument), instrumentNode: view.instrumentId }
              : {}),
            effectChain: view.effectIds.map((fx) => graph.nodes[fx]?.type ?? "?"),
          },
        },
      ],
    });

    for (const clipId of view.clipIds) {
      owned.add(clipId);
      pushMidiClip(clipId, view, stripId);
    }
    for (const clipId of view.audioClipIds) {
      owned.add(clipId);
      pushSampleClip(clipId, stripId);
    }
  }

  // ── Clips reaching no strip — in the document, reaching no output, and said so ────────────────────
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== MUSIC_NODE.midiClip && node.type !== MUSIC_NODE.sample) continue;
    if (owned.has(node.id)) continue;
    detached.push(node.id);
    if (node.type === MUSIC_NODE.midiClip) pushMidiClip(node.id, null, null);
    else pushSampleClip(node.id, null);
  }

  // ── Live links nobody supplied ───────────────────────────────────────────────────────────────────
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== MUSIC_NODE.instance) continue;
    if (!input.nested?.[node.id]) unlinked.push(node.id);
  }

  return {
    members,
    songId,
    deferred,
    synthesized,
    unsampled,
    detached,
    unlinked,
    beyondBound,
    beats,
    seconds,
    sampleRate,
  };

  /** A MIDI clip: a placed block of note events, plus the buffer its instrument WOULD synthesize. */
  function pushMidiClip(nodeId: string, view: TrackView | null, stripId: string | null): void {
    const node = graph.nodes[nodeId];
    if (!node) return;
    const p = literals(node) as unknown as MidiClipParams;
    const memberId = id("clip", nodeId, "clip");
    const extent = midiExtent(p, view?.instrument ?? null, tempo);
    // No instrument ⇒ NO sampled description. Nothing in the document could produce these samples, and a
    // member with an invented buffer is worse than one with none.
    const sampled = view?.instrumentId
      ? pcm(
          extent,
          sampleRate,
          { feature: view.instrumentId, source: "synth" },
          {
            startBeat: p.start ?? 0,
            notes: p.notes?.length ?? 0,
            instrument: view.instrument ? kindOf(view.instrument) : "none",
            releaseSeconds: releaseOf(view.instrument),
          },
        )
      : null;
    if (sampled) synthesized.push(memberId);
    else unsampled.push(memberId);
    if (extent.endBeat > beats) beyondBound.push(memberId);
    members.push({
      id: memberId,
      name: p.name ?? nodeId,
      layer: MUSIC_LAYERS.clip,
      representations: sampledFirst(sampled, {
        level: "shot",
        kind: "state",
        source: "song",
        cost: 1,
        params: {
          node: nodeId,
          content: "midi",
          start: p.start ?? 0,
          length: p.length ?? 0,
          beats: extent.beats,
          loop: !!p.loop,
          notes: p.notes?.length ?? 0,
          ...(stripId ? { strip: stripId } : { detached: true }),
          ...(view?.instrumentId ? { instrument: view.instrumentId } : {}),
        },
      }),
    });
  }

  /** An audio clip: a placed region of a file, plus the PCM that file would decode to over that region. */
  function pushSampleClip(nodeId: string, stripId: string | null): void {
    const node = graph.nodes[nodeId];
    if (!node) return;
    const p = literals(node) as unknown as SampleParams;
    const memberId = id("clip", nodeId, "clip");
    const extent = sampleExtent(p, tempo);
    const media = mediaOf(graph, node);
    const url = media?.url ?? p.url;
    // No file ⇒ NO sampled description, for the same reason a MIDI clip with no instrument has none.
    const sampled =
      url && extent.seconds > 0
        ? pcm(
            extent,
            sampleRate,
            { asset: url, source: "media" },
            {
              startBeat: p.start ?? 0,
              offsetSeconds: Math.max(0, p.offsetSeconds ?? 0),
              loop: !!p.loop,
              ...(media ? { mediaNode: media.node } : {}),
            },
          )
        : null;
    if (sampled) deferred.push(memberId);
    else unsampled.push(memberId);
    if (extent.endBeat > beats) beyondBound.push(memberId);
    members.push({
      id: memberId,
      name: p.name ?? nodeId,
      layer: MUSIC_LAYERS.clip,
      representations: sampledFirst(sampled, {
        level: "shot",
        kind: "state",
        source: "song",
        cost: 1,
        params: {
          node: nodeId,
          content: "audio",
          start: p.start ?? 0,
          length: p.length ?? 0,
          beats: extent.beats,
          loop: !!p.loop,
          offsetSeconds: Math.max(0, p.offsetSeconds ?? 0),
          gain: p.gain ?? 1,
          ...(media ? { media: media.node } : {}),
          ...(stripId ? { strip: stripId } : { detached: true }),
        },
      }),
    });
  }
}

/** The `audioSource` a `sample` clip quotes, when it quotes one rather than carrying its own url. */
function mediaOf(graph: OpGraph, clip: GraphNode): { node: string; url?: string } | null {
  const b = wiresInto(clip, "media")[0];
  const src = b ? graph.nodes[b.node] : undefined;
  if (!src || src.type !== MUSIC_NODE.audioSource) return null;
  return { node: src.id, url: (literals(src) as unknown as AudioSourceParams).url };
}

// ── The graph ────────────────────────────────────────────────────────────────────────────────────────

/** Stable node ids. Fixed rather than generated, so a saved reference to a view survives a rebuild. */
export const MUSIC_NODES = {
  members: "music_members",
  nested: "music_nested",
  all: "music_all",
  extent: "music_extent",
  mode: "music_mode",
  arrangement: "music_arrangement",
  mixdown: "music_mixdown",
  pick: "music_pick",
  transport: "music_transport",
  export: "music_export",
} as const;

/** The names the two `code` nodes publish under, and the two case names the chooser accepts. */
export const MUSIC_SIGNALS = { extent: "extent", mode: "mode" } as const;
export const MUSIC_MODE = { arrangement: "arrangement", mixdown: "mixdown" } as const;
export type MusicMode = (typeof MUSIC_MODE)[keyof typeof MUSIC_MODE];

/**
 * The program that derives this song's EXTENT — read off the WIRE, not handed over as a constant.
 *
 * `frames` is how many SAMPLE FRAMES a mixdown must produce. That word is not an analogy borrowed from
 * video: a sample frame IS one instant of an audio signal, which is exactly what the media ladder's
 * `frame` rung means, and the song's own tempo and bar count are what say how many of them there are.
 * `samples` sums what every clip's finest description costs, over the CLIPS because a file and the clip
 * that quotes it are the same PCM counted twice. `sampled` is how many clips have a `frame`-rung
 * description AT ALL — the one fact about a mixdown request the document rather than the caller settles.
 */
const EXTENT_PROGRAM = [
  "# The song's own extent. Time enters this graph as a SIZE, not as a loop: `frames` is how many sample",
  "# frames a mixdown must produce, `samples` is what producing every clip costs, and `sampled` is how",
  "# many clips can be sampled at all.",
  "let clips = filter(members, m -> m.layer == params.clipLayer);",
  "{",
  "  frames: ceil(params.seconds * params.sampleRate),",
  "  samples: sum(map(clips, m -> m.cost)),",
  "  sampled: count(filter(clips, m -> contains(m.levels, params.frameRung)))",
  "}",
].join("\n");

/**
 * The program that turns the ASK into a case name.
 *
 * The mode is a request — which description a consumer needs is not something arithmetic decides. The one
 * thing the DOCUMENT can decide about it is whether the request is well defined, and that is decided here,
 * in the open: a "mixdown" of a song in which nothing can be sampled is not a quieter mixdown, it is a
 * mixdown of silence, and calling it one would put an export tap's name on an empty claim.
 */
const MODE_PROGRAM = [
  "# Which description this document is being asked for — and a refusal to call it a mixdown when there",
  "# is nothing in the song that can be sampled.",
  `params.request == "${MUSIC_MODE.mixdown}" && signals.${MUSIC_SIGNALS.extent}.sampled > 0`,
  `  ? "${MUSIC_MODE.mixdown}"`,
  `  : "${MUSIC_MODE.arrangement}"`,
].join("\n");

/** What the bridge described, what it deferred, and what it refused to invent. */
export interface MusicStageReport {
  /** Members on the wire, by the visibility group they were put in. */
  counts: Record<string, number>;
  /** Representation kinds actually present, `level·kind` → count. The honest inventory of the document. */
  representations: Record<string, number>;
  /** Clip ids whose sampled description is a DECLARED ref — bytes that exist, unresolved until routed to. */
  deferred: string[];
  /** Clip ids whose sampled description is DERIVED here — samples that exist nowhere until a synth runs. */
  synthesized: string[];
  /** Clip ids the document supports no sampled description for — and none was invented for them. */
  unsampled: string[];
  /** Sample frames a full mixdown must produce, and what producing every clip costs in samples. */
  frames: number;
  samples: number;
  /** How many clips have a `frame`-rung description at all — what the document settles about a request. */
  sampled: number;
  /** The ceiling the document states, if it states one. ABSENT = no ceiling, never an invented one. */
  sampleBudget?: number;
  /** The rate this description uses. Always present, because it is an input and never a document fact. */
  sampleRate: number;
  /** The song's stated length, in beats and in seconds at its tempo. */
  beats: number;
  seconds: number;
  /** What was ASKED for, and what the graph's chooser actually took. They differ exactly when a mixdown
   *  was asked of a song in which nothing can be sampled. */
  request: MusicMode;
  mode: MusicMode;
  /** Container node ids — one per live-linked sub-project. NEVER a fold; see the module header. */
  containers: string[];
  /** Clip node ids reaching no strip. */
  detached: string[];
  /** `music.instance` node ids whose sub-project was not supplied. */
  unlinked: string[];
  /** Clip ids sounding past the song's own stated render bound — carried rather than clipped silently. */
  beyondBound: string[];
}

interface Built {
  nodes: GraphNode[];
  bundle: MusicBundle;
  report: MusicStageReport;
}

function buildComposition(
  input: MusicComposition,
  opts: { terminal: boolean; prefix: string },
): Built {
  const bundle = musicBundle(input, opts.prefix);
  const nodes: GraphNode[] = [];

  // Everything the DOCUMENT describes, declared outright — the substrate's atlas path: a domain whose
  // members are not 3D features declares them with their representations and needs no document to look
  // them up in.
  nodes.push(
    stage.group(
      { members: bundle.members } satisfies GroupParams,
      [],
      "Song members",
      MUSIC_NODES.members,
    ),
  );
  const upstream: string[] = [MUSIC_NODES.members];
  const containers: string[] = [];

  // Live-linked sub-projects → containers. A linked `.mus.tsx` IS a subgraph with a boundary, and the
  // substrate has exactly one of those. NO `maxSteps` is passed, so this is an ordinary one-pass boundary
  // and the plan records no loop.
  Object.entries(input.nested ?? {}).forEach(([instanceId, sub], i) => {
    const nodeId = `${MUSIC_NODES.nested}_${i}`;
    // The sub-project's members are ITS things, not this document's, so they are namespaced by the
    // container: two songs can legitimately hold clips with the same node id, and merging them at a
    // `group` fan-in would silently make one of them disappear into the de-dup.
    const inner = buildComposition(sub, { terminal: false, prefix: `${nodeId}/` });
    const inside: GraphNode[] = [
      stage.inlet("Sub-project boundary", `${nodeId}_inlet`),
      ...inner.nodes,
      stage.outlet(
        [inner.nodes[inner.nodes.length - 1]!.id],
        "Sub-project out",
        `${nodeId}_outlet`,
      ),
    ];
    nodes.push(
      stage.container(
        inside,
        [],
        {},
        (sub.graph.meta?.name as string | undefined) ?? `Linked ${i + 1}`,
        nodeId,
      ),
    );
    void instanceId;
    upstream.push(nodeId);
    containers.push(nodeId);
  });

  const all = stage.group({}, upstream, "All", MUSIC_NODES.all);
  nodes.push(all);

  // The SAME arithmetic the `extent` node performs in the document, and the test asserts they agree — a
  // second derivation that could drift is worth having only because a test makes drifting impossible.
  const clips = bundle.members.filter((m) => m.layer === MUSIC_LAYERS.clip);
  const frames = Math.ceil(Math.max(0, bundle.seconds) * bundle.sampleRate);
  const samples = clips.reduce((n, m) => n + (m.representations[0]?.cost ?? 0), 0);
  const sampledClips = clips.filter((m) =>
    m.representations.some((r) => r.level === "frame"),
  ).length;
  // An arrangement, by default: an open song is a schedule, and a bounce is a thing somebody asks for.
  const request = input.request ?? MUSIC_MODE.arrangement;
  const mode =
    request === MUSIC_MODE.mixdown && sampledClips > 0
      ? MUSIC_MODE.mixdown
      : MUSIC_MODE.arrangement;
  const extra = {
    frames,
    samples,
    sampled: sampledClips,
    ...(input.sampleBudget !== undefined ? { sampleBudget: input.sampleBudget } : {}),
    sampleRate: bundle.sampleRate,
    beats: bundle.beats,
    seconds: bundle.seconds,
    request,
    mode,
    containers,
  };

  if (!opts.terminal) return { nodes, bundle, report: reportOf(bundle, extra) };

  nodes.push(
    stage.expr(
      {
        scope: "graph",
        name: MUSIC_SIGNALS.extent,
        code: EXTENT_PROGRAM,
        constants: {
          seconds: bundle.seconds,
          sampleRate: bundle.sampleRate,
          clipLayer: MUSIC_LAYERS.clip,
          frameRung: "frame",
        },
      },
      [all.id],
      {},
      "Extent (sample frames × samples)",
      MUSIC_NODES.extent,
    ),
  );
  nodes.push(
    stage.expr(
      { scope: "graph", name: MUSIC_SIGNALS.mode, code: MODE_PROGRAM, constants: { request } },
      [MUSIC_NODES.extent],
      { signals: [MUSIC_NODES.extent] },
      "Mode (the ask, checked)",
      MUSIC_NODES.mode,
    ),
  );

  // ── The two alternatives: ONE song, routed two ways ──────────────────────────────────────────────
  //
  // `at-most` and not `exact`, because these nodes route the WHOLE bundle and a strip has no description
  // at `frame` — "the finest description no finer than this" is exactly the right answer for it, and it
  // is a declared selection whose result is reported per member rather than a silent fallback.
  nodes.push(
    stage.resolution(
      { level: "shot", policy: "at-most" },
      [MUSIC_NODES.mode],
      "Arrangement (the schedule)",
      MUSIC_NODES.arrangement,
    ),
  );
  nodes.push(
    stage.resolution(
      // The SECOND gate: within the branch that runs, the stated budget decides which clips are actually
      // worth producing. What does not fit falls back one rung to its placement — a block drawn and not
      // played, which is what a proxy is, and why "bounce at 24 kHz" is a budget here and not a rung.
      {
        level: "frame",
        policy: "at-most",
        ...(input.sampleBudget !== undefined ? { budget: input.sampleBudget } : {}),
      },
      [MUSIC_NODES.mode],
      "Mixdown (the samples)",
      MUSIC_NODES.mixdown,
    ),
  );
  nodes.push(
    stage.choose(
      {
        cases: [
          {
            name: MUSIC_MODE.arrangement,
            node: MUSIC_NODES.arrangement,
            label: "Arrangement — the schedule",
          },
          { name: MUSIC_MODE.mixdown, node: MUSIC_NODES.mixdown, label: "Mixdown — the samples" },
        ],
        signal: MUSIC_SIGNALS.mode,
      },
      { signal: [MUSIC_NODES.mode] },
      "Mode",
      MUSIC_NODES.pick,
    ),
  );

  nodes.push(
    stage.output({ role: "viewport" }, [MUSIC_NODES.pick], "Transport", MUSIC_NODES.transport),
  );
  // What LEAVES the document. Both taps read the CHOOSER rather than the mixdown branch directly: a tap
  // wired straight to the expensive routing would keep it alive through every gating decision, and the
  // chooser would then be a node that decides nothing.
  nodes.push(stage.output({ role: "export" }, [MUSIC_NODES.pick], "Bounce", MUSIC_NODES.export));

  return { nodes, bundle, report: reportOf(bundle, extra) };
}

function reportOf(
  bundle: MusicBundle,
  extra: Pick<
    MusicStageReport,
    | "frames"
    | "samples"
    | "sampled"
    | "sampleBudget"
    | "sampleRate"
    | "beats"
    | "seconds"
    | "request"
    | "mode"
    | "containers"
  >,
): MusicStageReport {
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
    deferred: [...bundle.deferred],
    synthesized: [...bundle.synthesized],
    unsampled: [...bundle.unsampled],
    detached: [...bundle.detached],
    unlinked: [...bundle.unlinked],
    beyondBound: [...bundle.beyondBound],
    ...extra,
  };
}

/** The graph AND the account of what it described — the two things a caller usually wants together. */
export function musicStage(input: MusicComposition): {
  graph: OpGraph;
  report: MusicStageReport;
  bundle: MusicBundle;
} {
  const built = buildComposition(input, { terminal: true, prefix: "" });
  return {
    graph: stageGraph(`stage:music:${input.graph.id}`, built.nodes, {
      media: {
        ladder: "media",
        frames: built.report.frames,
        samples: built.report.samples,
        ...(built.report.sampleBudget !== undefined
          ? { sampleBudget: built.report.sampleBudget }
          : {}),
        sampleRate: built.report.sampleRate,
        request: built.report.request,
        mode: built.report.mode,
      },
    }),
    report: built.report,
    bundle: built.bundle,
  };
}

/** The stage graph a song IS. */
export function musicStageGraph(input: MusicComposition): OpGraph {
  return musicStage(input).graph;
}
