// MUSIC PROJECT — the thin DOCUMENT layer over the universal op-graph. The DAW UI never touches nodes
// directly: it reads TRACK VIEWS (a channel strip = its instrument + clips + effect chain) and calls
// these pure helpers, each of which mutates the OpGraph via ../graph/mutate and returns a NEW graph. So
// "add a note" is `setClipNotes`, "insert an effect" splices a node into a track's audio chain, "move a
// fader" is `setTrackParams` — every DAW gesture is a graph edit, and the graph stays the source of truth.

import {
  addNode,
  connect,
  createGraph,
  mergeSubGraph,
  newNodeId,
  removeNode,
  setLiterals,
  setOutput,
  makeInstanceNode,
  type GraphNode,
  type OpGraph,
  type PackageRef,
  type PortBinding,
  } from "@commandagi/document/graph";
import { customAlphabet } from "nanoid";
import {
  MUSIC_NODE,
  type AudioSourceParams,
  type EffectNodeType,
  type EffectParams,
  type EffectSpec,
  type InstrumentParams,
  type InstrumentSpec,
  type MasterParams,
  type MidiClipParams,
  type Note,
  type SampleParams,
  type TrackParams,
} from "./types";
import { createMusicRegistry } from "./registry";
import { NODE_ASSET_PARAM, type NodeAssetParam } from "@commandagi/document/package";

import { wiresInto, wiresOf, literals, appendChannel, removeChannelFrom, setVariadicBindings } from "@commandagi/document/graph";
const noteGen = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 8);
export const newNoteId = () => `n_${noteGen()}`;

const registry = createMusicRegistry();
function defaults<T>(type: string): T {
  return (registry.get(type)?.defaultInputs?.() ?? {}) as T;
}
function node(
  type: string,
  params: Record<string, unknown>,
  inputs: GraphNode["inputs"] = {},
): GraphNode {
  return { id: newNodeId(type), type, inputs: { ...params, ...inputs } };
}

// ── project meta ─────────────────────────────────────────────────────────────────────────────────────

export interface MusicMeta {
  domain: "music";
  name: string;
}

/** The master node — the terminal output that also holds tempo/time-sig (song transport state). */
export function masterNode(graph: OpGraph): GraphNode | undefined {
  const id = graph.outputs?.[0];
  if (id && graph.nodes[id]?.type === MUSIC_NODE.master) return graph.nodes[id];
  return Object.values(graph.nodes).find((n) => n.type === MUSIC_NODE.master);
}

export function masterParams(graph: OpGraph): MasterParams {
  return (
    (masterNode(graph) ? (literals(masterNode(graph)) as unknown as MasterParams) : undefined) ??
    defaults<MasterParams>(MUSIC_NODE.master)
  );
}

// ── track views (the projection the DAW renders) ─────────────────────────────────────────────────────

/** A resolved channel strip: the track node + its instrument, its ordered effect chain, and its clips. */
export interface TrackView {
  trackId: string;
  track: TrackParams;
  instrumentId: string | null;
  instrument: InstrumentParams | null;
  /** An audio track's player (its audio clips arrive on it); null on a MIDI track. */
  playerId: string | null;
  /** An audio track's clips (`sample` nodes), ordered by start beat. */
  audioClipIds: string[];
  /** Effect node ids in signal order (instrument → fx[0] → … → track). */
  effectIds: string[];
  /** Clip node ids feeding this track's instrument, ordered by start beat. */
  clipIds: string[];
}

/** An effect in a track's chain: a kind of the sound kernel (`fx.<kind>`). */
export const isEffectNode = (type: string): boolean => type.startsWith("fx.");

/** Walk one track's audio chain from the track node UP to its instrument, returning the effect node ids
 *  in SIGNAL order (closest to instrument first) and the instrument id. */
function walkChain(
  graph: OpGraph,
  trackId: string,
): { instrumentId: string | null; playerId: string | null; effectIds: string[] } {
  const effects: string[] = [];
  let cursor: string | null = trackId;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const n: GraphNode | undefined = graph.nodes[cursor];
    if (!n) break;
    const up: PortBinding | undefined = wiresInto(n, "audio")[0];
    if (!up) return { instrumentId: null, playerId: null, effectIds: effects.reverse() };
    const upNode: GraphNode | undefined = graph.nodes[up.node];
    if (!upNode) return { instrumentId: null, playerId: null, effectIds: effects.reverse() };
    if (upNode.type === MUSIC_NODE.instrument)
      return { instrumentId: upNode.id, playerId: null, effectIds: effects.reverse() };
    if (upNode.type === MUSIC_NODE.player)
      return { instrumentId: null, playerId: upNode.id, effectIds: effects.reverse() };
    if (!isEffectNode(upNode.type)) {
      return { instrumentId: null, playerId: null, effectIds: effects.reverse() };
    }
    effects.push(upNode.id);
    cursor = upNode.id;
  }
  return { instrumentId: null, playerId: null, effectIds: effects.reverse() };
}

/** An audio track's clips (the `sample` nodes on its player's channels), ordered by start beat. */
function clipsForPlayer(graph: OpGraph, playerId: string | null): string[] {
  if (!playerId) return [];
  const ids = wiresInto(graph.nodes[playerId], "audio")
    .map((b) => b.node)
    .filter((id) => graph.nodes[id]?.type === MUSIC_NODE.sample);
  const start = (id: string) => (literals(graph.nodes[id]) as unknown as SampleParams).start ?? 0;
  return ids.sort((a, b) => start(a) - start(b));
}

/** The clip node ids feeding an instrument's midi input, ordered by start beat. */
function clipsForInstrument(graph: OpGraph, instrumentId: string | null): string[] {
  if (!instrumentId) return [];
  const inst = graph.nodes[instrumentId];
  if (!inst) return [];
  const ids = wiresInto(inst, "midi")
    .map((b) => b.node)
    .filter((id) => graph.nodes[id]?.type === MUSIC_NODE.midiClip);
  return ids.sort(
    (a, b) =>
      ((literals(graph.nodes[a]) as unknown as MidiClipParams).start ?? 0) -
      ((literals(graph.nodes[b]) as unknown as MidiClipParams).start ?? 0),
  );
}

/** Every track (channel strip) in the project, in stable creation order (meta.order fallback to keys). */
export function listTracks(graph: OpGraph): TrackView[] {
  const trackIds = Object.values(graph.nodes)
    .filter((n) => n.type === MUSIC_NODE.track)
    .sort((a, b) => ((a.meta?.order as number) ?? 0) - ((b.meta?.order as number) ?? 0))
    .map((n) => n.id);
  return trackIds.map((trackId) => {
    const { instrumentId, playerId, effectIds } = walkChain(graph, trackId);
    return {
      trackId,
      track: literals(graph.nodes[trackId]) as unknown as TrackParams,
      instrumentId,
      instrument: instrumentId
        ? (literals(graph.nodes[instrumentId]) as unknown as InstrumentParams)
        : null,
      playerId,
      audioClipIds: clipsForPlayer(graph, playerId),
      effectIds,
      clipIds: clipsForInstrument(graph, instrumentId),
    };
  });
}

export function clipParams(graph: OpGraph, clipId: string): MidiClipParams | undefined {
  const n = graph.nodes[clipId];
  return n?.type === MUSIC_NODE.midiClip ? (literals(n) as unknown as MidiClipParams) : undefined;
}

export function sampleParams(graph: OpGraph, sampleId: string): SampleParams | undefined {
  const n = graph.nodes[sampleId];
  return n?.type === MUSIC_NODE.sample ? (literals(n) as unknown as SampleParams) : undefined;
}

// ── creation ─────────────────────────────────────────────────────────────────────────────────────────

const TRACK_NAMES = ["Bass", "Lead", "Keys", "Pad", "Pluck", "Arp"];

/** Build one channel strip (instrument → track → master) with an empty clip, wired into the master bus.
 *  Returns the new graph + the new track id. */
export function addTrack(
  graph: OpGraph,
  opts?: { name?: string; instrument?: InstrumentSpec; order?: number },
): { graph: OpGraph; trackId: string } {
  const master = masterNode(graph);
  const order = opts?.order ?? listTracks(graph).length;
  const name = opts?.name ?? TRACK_NAMES[order % TRACK_NAMES.length] ?? `Track ${order + 1}`;

  const instParams = defaults<InstrumentParams>(MUSIC_NODE.instrument);
  instParams.name = name;
  if (opts?.instrument) instParams.spec = opts.instrument;
  const inst = node(MUSIC_NODE.instrument, instParams as unknown as Record<string, unknown>);

  const clipParamsNew = defaults<MidiClipParams>(MUSIC_NODE.midiClip);
  clipParamsNew.name = `${name} 1`;
  clipParamsNew.length = 4;
  const clip = node(MUSIC_NODE.midiClip, clipParamsNew as unknown as Record<string, unknown>);

  const tParams = defaults<TrackParams>(MUSIC_NODE.track);
  tParams.name = name;
  tParams.colorIndex = order;
  const track: GraphNode = {
    ...node(MUSIC_NODE.track, tParams as unknown as Record<string, unknown>),
    meta: { order },
  };

  let g = addNode(graph, clip);
  g = addNode(g, inst);
  g = addNode(g, track);
  g = appendChannel(g, clip.id, "midi", inst.id, "midi");
  g = connect(g, inst.id, "audio", track.id, "audio");
  if (master) g = appendChannel(g, track.id, "audio", master.id, "audio");
  return { graph: g, trackId: track.id };
}

/** A track (channel strip) of the given kind wired into the master bus: a fresh track node and its chain root. */
function addStrip(graph: OpGraph, root: GraphNode, name: string, order: number): { graph: OpGraph; trackId: string } {
  const master = masterNode(graph);
  const tParams = defaults<TrackParams>(MUSIC_NODE.track);
  tParams.name = name;
  tParams.colorIndex = order;
  const track: GraphNode = { ...node(MUSIC_NODE.track, tParams as unknown as Record<string, unknown>), meta: { order } };
  let g = addNode(graph, root);
  g = addNode(g, track);
  g = connect(g, root.id, "audio", track.id, "audio");
  if (master) g = appendChannel(g, track.id, "audio", master.id, "audio");
  return { graph: g, trackId: track.id };
}

/** An audio track: a player (its clips arrive on it) → track → master, with no clips yet. */
export function addAudioTrack(graph: OpGraph, opts: { name: string; order?: number }): { graph: OpGraph; trackId: string; playerId: string } {
  const order = opts.order ?? listTracks(graph).length;
  const player = node(MUSIC_NODE.player, { name: opts.name });
  return { ...addStrip(graph, player, opts.name, order), playerId: player.id };
}

/**
 * An audio clip on an audio track: a sound file (`src`, a path relative to the song; or a generated file's `url`)
 * placed at `start` for `length` beats, from `offsetSeconds` into the file. Without a length it lasts the file's
 * `durationSeconds` at the song's tempo, else the whole song.
 */
export function addAudioClip(
  graph: OpGraph,
  trackId: string,
  opts: { name: string; src?: string; url?: string; fileId?: string; start?: number; length?: number; offsetSeconds?: number; gain?: number; loop?: boolean; durationSeconds?: number; mime?: string },
): { graph: OpGraph; clipId: string } {
  const { playerId } = walkChain(graph, trackId);
  if (!playerId) return { graph, clipId: "" };
  const song = masterParams(graph);
  const songLength = Math.max(0.25, song.bars * song.timeSig.num * (4 / song.timeSig.den));
  const fromFile = opts.durationSeconds != null ? (opts.durationSeconds * tempoAtStart(song)) / 60 : undefined;
  const params: SampleParams = {
    name: opts.name,
    ...(opts.src ? { src: opts.src } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.fileId ? { fileId: opts.fileId } : {}),
    start: Math.max(0, opts.start ?? 0),
    length: Math.max(0.25, opts.length ?? fromFile ?? songLength),
    offsetSeconds: Math.max(0, opts.offsetSeconds ?? 0),
    gain: opts.gain ?? 1,
    loop: opts.loop ?? false,
  };
  const inputs: Record<string, unknown> = { ...params };
  // A generated file is reached by its url; one named by a path is read beside the song and needs no asset.
  if (opts.url) inputs[NODE_ASSET_PARAM] = { kind: "url", url: opts.url, ...(opts.mime ? { mime: opts.mime } : {}) } satisfies NodeAssetParam;
  const clip = node(MUSIC_NODE.sample, inputs);
  let g = addNode(graph, clip);
  g = appendChannel(g, clip.id, "audio", playerId, "audio");
  return { graph: g, clipId: clip.id };
}

const tempoAtStart = (song: MasterParams) => song.tempo[0]?.bpm ?? 120;

/** A track that plays the sound kernel's sampler: the sound file `src` played at each note's pitch (it sounds at `root`, A4 when not given). */
export function addSamplerTrack(graph: OpGraph, opts: { name: string; src: string; root?: number; order?: number }): { graph: OpGraph; trackId: string } {
  const order = opts.order ?? listTracks(graph).length;
  const inst = node(MUSIC_NODE.instrument, { name: opts.name, spec: { kind: "sampler", zones: [{ src: opts.src, root: opts.root ?? 69 }] } satisfies InstrumentSpec });
  const made = addStrip(graph, inst, opts.name, order);
  const bar = song4(masterParams(made.graph));
  const { graph: g } = addClip(made.graph, made.trackId, { start: 0, length: bar, name: `${opts.name} 1` });
  return { graph: g, trackId: made.trackId };
}
const song4 = (m: MasterParams) => m.timeSig.num * (4 / m.timeSig.den);

// ── moving and ordering ─────────────────────────────────────────────────────────────────────────────

/** Move a clip to another track of its kind (a MIDI clip to a track with an instrument, an audio clip to an audio
 *  track): it leaves its old instrument's or player's channels and joins the other's. */
export function moveClipToTrack(graph: OpGraph, clipId: string, trackId: string): OpGraph {
  const clip = graph.nodes[clipId];
  if (!clip) return graph;
  const audio = clip.type === MUSIC_NODE.sample;
  const set = audio ? "audio" : "midi";
  const { instrumentId, playerId } = walkChain(graph, trackId);
  const to = audio ? playerId : instrumentId;
  if (!to) return graph;
  const from = Object.values(graph.nodes).find(
    (n) => (n.type === (audio ? MUSIC_NODE.player : MUSIC_NODE.instrument)) && wiresInto(n, set).some((b) => b.node === clipId),
  );
  if (!from || from.id === to) return graph;
  const g = removeChannelFrom(graph, from.id, set, { node: clipId });
  return appendChannel(g, clipId, set, to, set);
}

/** Put the tracks in this order (every track id once): their `meta.order` and the master's channels follow it. */
export function reorderTracks(graph: OpGraph, order: readonly string[]): OpGraph {
  const nodes = { ...graph.nodes };
  order.forEach((id, i) => {
    const n = nodes[id];
    if (n) nodes[id] = { ...n, meta: { ...(n.meta ?? {}), order: i } };
  });
  let g: OpGraph = { ...graph, nodes };
  const master = masterNode(g);
  if (master) g = setVariadicBindings(g, master.id, "audio", order.map((id) => ({ node: id, port: "audio" })));
  return g;
}

/** Move one of a track's effects to `index` in its chain (0 = right after the instrument or player). */
export function moveEffect(graph: OpGraph, trackId: string, effectId: string, index: number): OpGraph {
  const { instrumentId, playerId, effectIds } = walkChain(graph, trackId);
  const at = effectIds.indexOf(effectId);
  const to = Math.max(0, Math.min(effectIds.length - 1, index));
  if (at < 0 || at === to) return graph;
  const chain = effectIds.filter((id) => id !== effectId);
  chain.splice(to, 0, effectId);
  const root = instrumentId ?? playerId;
  let g = graph;
  let up = root;
  for (const id of chain) {
    if (up) g = connect(g, up, "audio", id, "audio");
    up = id;
  }
  if (up) g = connect(g, up, "audio", trackId, "audio");
  return g;
}

// ── what the studio's operations and tools take (docs/operations-and-tools.md): the op panels, the piano roll's
// options strip and the agent's `music_<operation>` tools are made from these types (scripts/workbench/schemas.mjs) ──

/** A step of the arrangement's grid: a bar of the song, or a note value. */
export type ArrangeGrid = "bar" | "quarter" | "eighth" | "sixteenth";

/** A step of the note grid, as a note value. A quarter note is one beat. */
export type NoteGrid = "quarter" | "eighth" | "sixteenth" | "thirtySecond";
export const GRID_BEATS: Readonly<Record<NoteGrid, number>> = { quarter: 1, eighth: 0.5, sixteenth: 0.25, thirtySecond: 0.125 };

/** Quantize: note starts move to the grid. */
export interface QuantizeOptions {
  /**
   * The MIDI clip whose notes move.
   * @pick clip
   */
  clip: string;
  /**
   * Only these notes of the clip. Absent: every note.
   * @pick note
   */
  notes?: string[];
  /**
   * The grid that the note starts move to.
   * @default "sixteenth"
   */
  grid: NoteGrid;
  /**
   * How far each note moves to its grid step. 100 % puts it on the step.
   * @unit %
   * @minimum 0
   * @maximum 1
   * @step 0.05
   * @default 1
   */
  strength: number;
}

/** Transpose: notes move up or down in pitch. */
export interface TransposeOptions {
  /**
   * The MIDI clip whose notes move.
   * @pick clip
   */
  clip: string;
  /**
   * Only these notes of the clip. Absent: every note.
   * @pick note
   */
  notes?: string[];
  /**
   * Semitones up. A negative number moves the notes down. A pitch stays in the MIDI range 0 to 127.
   * @integer
   * @minimum -48
   * @maximum 48
   * @default 12
   */
  semitones: number;
}

/** The piano roll's note tool: what a click on the grid draws. */
export interface NoteToolOptions {
  /**
   * The grid that a drawn, moved or resized note snaps to (Alt: off the grid).
   * @default "sixteenth"
   */
  grid: NoteGrid;
  /**
   * The velocity of a drawn note.
   * @unit %
   * @minimum 0.05
   * @maximum 1
   * @step 0.01
   * @default 0.8
   */
  velocity: number;
}


/** The arrangement's grid step in beats, in a song whose bar has `bar` beats. */
export function arrangeGridBeats(grid: ArrangeGrid, bar: number): number {
  return grid === "bar" ? bar : GRID_BEATS[grid];
}

/** The arrangement's tool: what a drag of a clip or a click on the ruler snaps to. */
export interface ArrangeToolOptions {
  /**
   * The grid that a moved, resized or trimmed clip and the playhead snap to (Alt: off the grid).
   * @default "sixteenth"
   */
  grid: ArrangeGrid;
}

/** The song as sound: a WAV file made by the sound kernel from the song's performance (docs/music.md § the commands). */
export interface RenderAudioOptions {
  /**
   * Where the render starts, in seconds of the song. Absent: the start.
   * @minimum 0
   */
  from?: number;
  /**
   * Where the render ends, in seconds of the song. Absent: the end of the song and of what still sounds after it.
   * @minimum 0
   */
  to?: number;
  /**
   * Also make one file for each part, as it sounds after its own effects and before the mix.
   * @default false
   */
  stems: boolean;
  /**
   * Samples in a second.
   * @default 48000
   */
  sampleRate: 44100 | 48000 | 96000;
  /**
   * Bits in a sample: 16 and 24 are whole numbers, 32 is floating point.
   * @default 24
   */
  bitDepth: 16 | 24 | 32;
  /**
   * The integrated loudness of the file in LUFS, in place of the target the song's master declares.
   * @minimum -40
   * @maximum -6
   */
  lufs?: number;
}

/** What the song's structure is, read with no sound: its form, keys, tension, counterpoint findings and motif uses. */
export interface DescribeOptions {
  /** The rules the lines are checked for. Absent: the style's (no style: strict). */
  counterpoint?: "strict" | "voice-leading" | "none";
}

/** The performance the sound kernel renders: each part with its instrument, its notes in seconds and its mix. */
export interface PerformOptions {
  /**
   * Give every note of every part, not a count for each part.
   * @default false
   */
  full: boolean;
}

/** The analysis of a sound: tempo, bar, key, sections, chords, notes, loudness and balance. */
export interface AnalyzeOptions {
  /** A sound file beside the song, by its path. Absent: the song's own render. */
  sound?: string;
  /**
   * Add the full arrays (beats, onsets, notes, chords, key, loudness) to the one-screen summary.
   * @default false
   */
  full: boolean;
}

/** A recording's stems, by the sound kernel's separation: its voice, drums, bass and the rest, each a WAV file. */
export interface SeparateOptions {
  /** The recording: a sound file beside the song, by its path. */
  sound: string;
  /**
   * The stems to write. The four add up to the recording.
   * @default ["voice","drums","bass","other"]
   */
  stems: ("voice" | "drums" | "bass" | "other")[];
  /**
   * How the voice is found: "model" (the trained separation models, where they run: the `commandagi music`
   * commands; the recording read in windows of 5.9 s), "quick" (one model in windows of 1.5 s: a third of the
   * work), or "classical" (signal processing, nothing trained). Where no model runs, "model" and "quick" are
   * "classical" and the answer says so.
   * @default "model"
   */
  method: "model" | "quick" | "classical";
}

/** The comparison of two sounds: one distance, its parts by kind, and where they differ, worst first. */
export interface CompareOptions {
  /** The sound to reach: a sound file beside the song, by its path. */
  target: string;
  /** The attempt: a sound file beside the song, by its path. Absent: the song's own render. */
  attempt?: string;
  /**
   * How many rows of the table of differences to give, worst first.
   * @integer
   * @minimum 1
   * @maximum 500
   * @default 20
   */
  rows: number;
}

/** The picture of a song: its notes on a bar grid, one colour per track, as a PNG. */
export interface PictureOptions {
  /**
   * The picture's width in pixels.
   * @integer
   * @minimum 320
   * @maximum 4096
   * @default 1024
   */
  width: number;
}

/** The song as a Standard MIDI File: its tempo map, time signature and every MIDI track. Audio clips are not in it. */
export interface MidiExportOptions {
  /**
   * Ticks in a quarter note. Most programs read 480; some hardware sequencers need 96.
   * @default 480
   */
  resolution: 96 | 480 | 960;
}

/** A file an export made: the editor writes it beside the song, the Worker returns it. */
/**
 * A recording written as a song in bars and beats: its tempo map, meter, key, sections and chords, each part as a
 * track with its fitted instrument and its notes, and what the notes do not explain as an audio clip beside it.
 */
export interface ReconstructOptions {
  /** The recording: a sound file beside the song, by its path. */
  sound: string;
  /** The name of the song that is written (its file is `<name>.mus.tsx`). Absent: the sound file's name. */
  out?: string;
  /**
   * The most passes of analysis by synthesis (render, compare, refit) after the first reconstruction.
   * @integer
   * @minimum 0
   * @maximum 8
   * @default 3
   */
  passes: number;
  /**
   * `full`: what the notes do not explain is an audio clip beside the song, so the whole render is close to the
   * recording. `none`: the notes alone, to hear what the music explains.
   * @default "full"
   */
  residual: "full" | "none";
  /**
   * `presets`: every part is played by the instrument of the library nearest to it (its preset by name, with the
   * fields tuned to the recording), and the drums by the nearest kit. `nearest`: a preset only where it is nearer
   * to the recording than the partials fitted to the part, which it rarely is (docs/music.md § reconstruction).
   * `song`: as `presets`, and then every part is played by an instrument made from the recording's own notes: the
   * notes of each stem grouped by how they sound, the cleanest of each group cut out as a sample set whose files
   * are written beside the song (`<name>.instruments/<set>/`), the gaps filled from the nearest library set
   * (docs/music.md § the song's own instruments). The files are cut from the recording: keep them where the
   * recording may be.
   * @default "presets"
   */
  instruments: "presets" | "nearest" | "song";
  /**
   * The recording the stems are separated from (a sound file, by its path), when it is not `sound`: the mix that
   * `sound` was made from (a voice taken out of it), of the same length. Where the four-stem model runs, the drum
   * hits are read in its drums, the bass's notes in its bass and the other parts in the rest. Absent: `sound`.
   */
  stemsFrom?: string;
}

export interface MusicFile {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  /** The song's tracks in the file. */
  tracks: number;
  /** A picture's size in pixels. */
  width?: number;
  height?: number;
}

/**
 * Move a clip's notes toward the nearest step of `grid` beats (their starts; a length is kept). `strength` 1 puts a
 * note on the step, 0.5 halfway.
 */
export function quantizeNotes(graph: OpGraph, clipId: string, grid: number, noteIds?: readonly string[], strength = 1): OpGraph {
  const p = clipParams(graph, clipId);
  if (!p || !(grid > 0)) return graph;
  const pick = noteIds ? new Set(noteIds) : null;
  let changed = false;
  const notes = (p.notes ?? []).map((n) => {
    if (pick && !pick.has(n.id)) return n;
    const target = Math.max(0, Math.round(n.start / grid) * grid);
    const start = Math.max(0, n.start + (target - n.start) * strength);
    if (Math.abs(start - n.start) < 1e-9) return n;
    changed = true;
    return { ...n, start };
  });
  return changed ? setClipNotes(graph, clipId, notes) : graph;
}

/** Move a clip's notes by `semitones`, each kept in the MIDI range. */
export function transposeNotes(graph: OpGraph, clipId: string, semitones: number, noteIds?: readonly string[]): OpGraph {
  const p = clipParams(graph, clipId);
  if (!p || !semitones) return graph;
  const pick = noteIds ? new Set(noteIds) : null;
  let changed = false;
  const notes = (p.notes ?? []).map((n) => {
    if (pick && !pick.has(n.id)) return n;
    const pitch = Math.max(0, Math.min(127, n.pitch + semitones));
    if (pitch === n.pitch) return n;
    changed = true;
    return { ...n, pitch };
  });
  return changed ? setClipNotes(graph, clipId, notes) : graph;
}

/** A blank project: a master bus + two starter tracks (Keys, Bass) SEEDED with a short, pleasant
 *  motif in the first bar, so a brand-new file makes sound the instant you hit play. The notes are
 *  real graph state (the clip's `notes`), so they're immediately editable/deletable in the piano-roll. */
export function blankProject(name = "Untitled"): OpGraph {
  let g = createGraph(`music_${noteGen()}`, { domain: "music", name } satisfies MusicMeta);
  const master = node(MUSIC_NODE.master, {
    ...defaults<MasterParams>(MUSIC_NODE.master),
    name: "Master",
  });
  g = addNode(g, master);
  g = setOutput(g, master.id, true);

  // Keys — an electric piano with a gentle C-major arpeggio (C E G C, one beat each).
  const keys = addTrack(g, { name: "Keys", instrument: { preset: "electricPiano" }, order: 0 });
  g = keys.graph;
  const keysClip = listTracks(g)[0]!.clipIds[0];
  if (keysClip) {
    g = setClipNotes(
      g,
      keysClip,
      seedNotes([
        [60, 0, 1, 0.8],
        [64, 1, 1, 0.75],
        [67, 2, 1, 0.75],
        [72, 3, 1, 0.85],
      ]),
    );
  }

  // Bass — an electric bass with a root/fifth pulse under it (C2, G2).
  const bass = addTrack(g, { name: "Bass", instrument: { preset: "electricBass" }, order: 1 });
  g = bass.graph;
  const bassClip = listTracks(g).find((t) => t.trackId === bass.trackId)?.clipIds[0];
  if (bassClip) {
    g = setClipNotes(
      g,
      bassClip,
      seedNotes([
        [36, 0, 1.5, 0.9],
        [43, 2, 1.5, 0.85],
      ]),
    );
  }
  return g;
}

/** Build a note list from [pitch, start, dur, vel] tuples (used to seed the starter project). */
function seedNotes(tuples: [number, number, number, number][]): Note[] {
  return tuples.map(([pitch, start, dur, vel]) => ({ id: newNoteId(), pitch, start, dur, vel }));
}

/** Remove a track and its whole upstream chain (instrument, effects, clips, media) — nothing dangles. */
export function removeTrack(graph: OpGraph, trackId: string): OpGraph {
  const { instrumentId, playerId, effectIds } = walkChain(graph, trackId);
  const clipIds = clipsForInstrument(graph, instrumentId);
  const audioClipIds = clipsForPlayer(graph, playerId);
  // A clip's media source goes too — but ONLY if this was its last quote. A file two strips both place is
  // one work with two placements (that is the point of the media→clip split), and deleting one strip must
  // not take the other's source with it.
  const gone = new Set(audioClipIds);
  const media = [...new Set(audioClipIds.map((id) => wiresInto(graph.nodes[id], "media")[0]?.node).filter((m): m is string => !!m))];
  const orphaned = media.filter(
    (m) => !Object.values(graph.nodes).some((n) => !gone.has(n.id) && wiresInto(n, "media").some((b) => b.node === m)),
  );
  let g = graph;
  for (const id of [trackId, ...effectIds, instrumentId, playerId, ...clipIds, ...audioClipIds, ...orphaned]) {
    if (id) g = removeNode(g, id);
  }
  return g;
}

// ── media (the file) vs. its clips (the placements) ──────────────────────────────────────────────────

/**
 * Add an `audioSource` node — ONE imported/generated audio file, described as a finished work.
 *
 * The media half of the media→clip split. Reach for it when a file is placed MORE THAN ONCE: two `sample`
 * clips bound to one source are two placements of one work, where two self-contained samples would be two
 * copies of a url that can drift. A single one-shot import stays self-contained ({@link addAudioClip}) —
 * that is not a second path through this operation but the degenerate case of it, and the `sample` op
 * refuses outright to hold both a bound source and a url of its own.
 */
export function addAudioSource(
  graph: OpGraph,
  opts: { name: string; url: string; fileId?: string; mime?: string; durationSeconds?: number },
): { graph: OpGraph; sourceId: string } {
  const asset: NodeAssetParam = {
    kind: "url",
    url: opts.url,
    ...(opts.mime ? { mime: opts.mime } : {}),
  };
  const src = node(MUSIC_NODE.audioSource, {
    name: opts.name,
    url: opts.url,
    ...(opts.fileId ? { fileId: opts.fileId } : {}),
    ...(opts.mime ? { mime: opts.mime } : {}),
    ...(opts.durationSeconds != null ? { durationSeconds: Math.max(0, opts.durationSeconds) } : {}),
    [NODE_ASSET_PARAM]: asset,
  });
  return { graph: addNode(graph, src), sourceId: src.id };
}

/**
 * Bind a `sample` clip to an `audioSource`, clearing the clip's own `url`/`__asset` in the same edit.
 *
 * Clearing is not tidying — the `sample` op THROWS on a clip that names both, so leaving the url behind
 * would produce a document that fails to evaluate. One edit, one consistent state.
 */
export function attachSampleMedia(graph: OpGraph, sampleId: string, sourceId: string): OpGraph {
  const clip = graph.nodes[sampleId];
  if (!clip || clip.type !== MUSIC_NODE.sample) return graph;
  if (graph.nodes[sourceId]?.type !== MUSIC_NODE.audioSource) return graph;
  const {
    url: _url,
    fileId: _fileId,
    mime: _mime,
    [NODE_ASSET_PARAM]: _asset,
    ...rest
  } = clip.inputs;
  const detached: GraphNode = { ...clip, inputs: rest };
  const g: OpGraph = { ...graph, nodes: { ...graph.nodes, [sampleId]: detached } };
  return connect(g, sourceId, "media", sampleId, "media");
}

/** The `audioSource` node id a `sample` clip quotes, or null when the clip carries its own url. */
export function sampleMediaId(graph: OpGraph, sampleId: string): string | null {
  const b = wiresInto(graph.nodes[sampleId], "media")[0];
  return b && graph.nodes[b.node]?.type === MUSIC_NODE.audioSource ? b.node : null;
}

export function audioSourceParams(graph: OpGraph, sourceId: string): AudioSourceParams | undefined {
  const n = graph.nodes[sourceId];
  return n?.type === MUSIC_NODE.audioSource
    ? (literals(n) as unknown as AudioSourceParams)
    : undefined;
}

// ── parametric nested import (import another `.mus.tsx` as a reusable, parameter-adjustable unit) ─────────

/**
 * PARAMETRIC NESTED IMPORT — merge another music project (`sub`, a parsed `.mus.tsx` OpGraph) into THIS one
 * as a reusable, parameter-adjustable track group. The generic analog of 3D's primitive merge:
 *   • every sub node is cloned in under a fresh namespace (ids re-id'd, internal bindings rewired), via
 *     the shared `mergeSubGraph`;
 *   • the sub's graph INPUTS come along as host inputs (namespaced, with any chosen values applied) so
 *     the imported group stays parametric — its numeric inputs show up in the Parameters panel and
 *     reshape playback live;
 *   • its terminal output — the sub's own master sub-mix — is summed into THIS project's master bus.
 *
 * The sub's master node is NOT kept as a nested mix: the Web Audio engine's master only builds
 * `track`-kind inputs, so we splice the sub-master's TRACK feeds directly into this project's master
 * (one new channel each, `appendChannel`) and drop the redundant sub-master. The imported channel strips then appear in
 * the arrangement (after the existing tracks) and play alongside them. Returns the new graph.
 */
export function importSubProject(
  graph: OpGraph,
  sub: OpGraph,
  opts?: { overrides?: Record<string, number> },
): OpGraph {
  const ns = newNodeId("imp");
  const base = listTracks(graph).length;
  const { graph: merged, rootNodeIds } = mergeSubGraph(graph, sub, {
    values: opts?.overrides,
    namespace: ns,
  });
  let g = merged;

  const master = masterNode(g);
  if (master) {
    for (const rid of rootNodeIds) {
      const root = g.nodes[rid];
      if (!root) continue;
      if (root.type === MUSIC_NODE.master) {
        // Splice the imported sub-master's track feeds straight into new channels of this project's master, then
        // drop the sub-master (a nested `mix` input wouldn't be built by the engine). The sub-master's own
        // fader (`volumeDb`) is being dropped with the node, so FOLD it into each spliced track's fader
        // (dB addition ⇒ linear gains compose) — otherwise the imported group ignores the sub's master gain.
        const subMasterDb = (literals(root) as unknown as MasterParams).volumeDb ?? 0;
        for (const b of wiresInto(root, "audio")) {
          const feed = g.nodes[b.node];
          if (!feed) continue;
          if (subMasterDb !== 0 && feed.type === MUSIC_NODE.track) {
            const tp = literals(feed) as unknown as TrackParams;
            g = setTrackParams(g, b.node, { volumeDb: (tp.volumeDb ?? 0) + subMasterDb });
          }
          g = appendChannel(g, b.node, b.port, master.id, "audio");
        }
        g = removeNode(g, rid);
      } else {
        // Any other terminal output (e.g. a bare track/instrument) sums in directly.
        g = appendChannel(g, rid, "audio", master.id, "audio");
      }
    }
  }

  // Offset the imported track strips' display order so they append AFTER the existing tracks in the rail.
  let nodes = g.nodes;
  let cloned = false;
  for (const [id, n] of Object.entries(nodes)) {
    if (id.startsWith(`${ns}__`) && n.type === MUSIC_NODE.track) {
      if (!cloned) {
        nodes = { ...nodes };
        cloned = true;
      }
      nodes[id] = {
        ...n,
        meta: { ...(n.meta ?? {}), order: base + ((n.meta?.order as number) ?? 0) },
      };
    }
  }
  return cloned ? { ...g, nodes } : g;
}

// ── live-linked nested import (reference another `.mus.tsx` as a single re-rendering instance node) ───────

/**
 * LIVE-LINKED nested import — the INSTANCE analog of {@link importSubProject}'s flatten-merge. Instead of
 * cloning the sub-project's tracks into this graph, drop ONE `music.instance` node that REFERENCES the
 * other `.mus.tsx` (by Drive `fileId` / public `assetPath` / inline name) and holds its inputs as ports. Its
 * `audio` output is the referenced project's master sub-mix, resolved + evaluated live at eval time (via
 * `ctx.resolver`, populated by `prepareInstances`) — so the linked project re-renders whenever ITS source
 * or these input values change, without ever copying its bytes in.
 *
 * The node is wired straight into a new channel of THIS project's master, exactly like a track feed; the
 * master's `collectAudio` flattens the sub-mix into its tracks so the engine sums it. Returns the new graph
 * + the instance node id. Unlike the merge path, the sub-project's individual channel strips do NOT appear
 * in the arrangement — a linked sub-project is a single node (the point of the live reference).
 */
export function importLinkedSubProject(
  graph: OpGraph,
  ref: PackageRef,
  opts?: { overrides?: Record<string, number>; name?: string },
): { graph: OpGraph; nodeId: string } {
  const inst = makeInstanceNode(
    MUSIC_NODE.instance,
    { ...ref, name: opts?.name ?? ref.name },
    opts?.overrides,
  );
  let g = addNode(graph, inst);
  const master = masterNode(g);
  if (master) g = appendChannel(g, inst.id, "audio", master.id, "audio");
  return { graph: g, nodeId: inst.id };
}

/** Set a live-linked instance node's input values — its ports ARE the referenced sub-project's inputs
 *  (the ParamImportDialog flow, and any later re-tweak). They reshape the sub-project at eval time. */
export function setInstanceInputs(
  graph: OpGraph,
  nodeId: string,
  values: Record<string, number>,
): OpGraph {
  if (!graph.nodes[nodeId]) return graph;
  return setLiterals(graph, nodeId, values);
}

// ── clips + notes ──────────────────────────────────────────────────────────────────────────────────

/** Add a new (empty) clip to a track's instrument at a start beat. */
export function addClip(
  graph: OpGraph,
  trackId: string,
  opts?: { start?: number; length?: number; name?: string },
): { graph: OpGraph; clipId: string } {
  const { instrumentId } = walkChain(graph, trackId);
  if (!instrumentId) return { graph, clipId: "" };
  const p = defaults<MidiClipParams>(MUSIC_NODE.midiClip);
  p.start = opts?.start ?? 0;
  p.length = opts?.length ?? 4;
  p.name = opts?.name ?? "Clip";
  const clip = node(MUSIC_NODE.midiClip, p as unknown as Record<string, unknown>);
  let g = addNode(graph, clip);
  g = appendChannel(g, clip.id, "midi", instrumentId, "midi");
  return { graph: g, clipId: clip.id };
}

export function removeClip(graph: OpGraph, clipId: string): OpGraph {
  return removeNode(graph, clipId);
}

/** Replace a clip's whole note list (the piano-roll's atomic write). */
export function setClipNotes(graph: OpGraph, clipId: string, notes: Note[]): OpGraph {
  return setLiterals(graph, clipId, { notes });
}

export function addNote(
  graph: OpGraph,
  clipId: string,
  note: Omit<Note, "id"> & { id?: string },
): { graph: OpGraph; noteId: string } {
  const p = clipParams(graph, clipId);
  if (!p) return { graph, noteId: "" };
  const full: Note = {
    id: note.id ?? newNoteId(),
    pitch: note.pitch,
    start: note.start,
    dur: note.dur,
    vel: note.vel,
  };
  return { graph: setClipNotes(graph, clipId, [...(p.notes ?? []), full]), noteId: full.id };
}

export function updateNote(
  graph: OpGraph,
  clipId: string,
  noteId: string,
  patch: Partial<Note>,
): OpGraph {
  const p = clipParams(graph, clipId);
  if (!p) return graph;
  return setClipNotes(
    graph,
    clipId,
    (p.notes ?? []).map((n) => (n.id === noteId ? { ...n, ...patch } : n)),
  );
}

export function removeNote(graph: OpGraph, clipId: string, noteId: string): OpGraph {
  const p = clipParams(graph, clipId);
  if (!p) return graph;
  return setClipNotes(
    graph,
    clipId,
    (p.notes ?? []).filter((n) => n.id !== noteId),
  );
}

export function setClipParams(
  graph: OpGraph,
  clipId: string,
  patch: Partial<MidiClipParams>,
): OpGraph {
  return setLiterals(graph, clipId, patch as Record<string, unknown>);
}

export function setSampleParams(
  graph: OpGraph,
  sampleId: string,
  patch: Partial<SampleParams>,
): OpGraph {
  return setLiterals(graph, sampleId, patch as Record<string, unknown>);
}

// ── effects (insert/remove into a track's audio chain) ───────────────────────────────────────────────

/** Append an effect at the END of a track's chain (right before the track node): rewire the track's
 *  audio input through the new effect. */
export function insertEffect(
  graph: OpGraph,
  trackId: string,
  effectType: EffectNodeType,
): { graph: OpGraph; effectId: string } {
  const trackNode = graph.nodes[trackId];
  if (!trackNode) return { graph, effectId: "" };
  const source = wiresInto(trackNode, "audio")[0]; // instrument or last effect currently feeding the track
  const p = defaults<EffectParams>(effectType);
  const fx = node(effectType, p as unknown as Record<string, unknown>);
  let g = addNode(graph, fx);
  if (source) g = connect(g, source.node, source.port, fx.id, "audio");
  g = connect(g, fx.id, "audio", trackId, "audio");
  return { graph: g, effectId: fx.id };
}

/** Remove an effect and heal the chain (its upstream feeds whatever it fed). */
export function removeEffect(graph: OpGraph, effectId: string): OpGraph {
  const fx = graph.nodes[effectId];
  if (!fx) return graph;
  const up = wiresInto(fx, "audio")[0];
  // Find the consumer whose audio input reads this effect.
  // The consumer's exact port: a track's `audio`, or one of the master's `audio.N` channels.
  let consumer: { node: string; port: string } | undefined;
  for (const n of Object.values(graph.nodes))
    for (const { port, wire: b } of wiresOf(n)) if (b.node === effectId) consumer ??= { node: n.id, port };
  let g = removeNode(graph, effectId);
  if (consumer && up && g.nodes[up.node]) g = connect(g, up.node, up.port, consumer.node, consumer.port);
  return g;
}

export function setEffectSpec(graph: OpGraph, effectId: string, spec: EffectSpec): OpGraph {
  return setLiterals(graph, effectId, { spec });
}

// ── params ───────────────────────────────────────────────────────────────────────────────────────────

export function setTrackParams(
  graph: OpGraph,
  trackId: string,
  patch: Partial<TrackParams>,
): OpGraph {
  return setLiterals(graph, trackId, patch as Record<string, unknown>);
}
export function setInstrumentParams(
  graph: OpGraph,
  instrumentId: string,
  patch: Partial<InstrumentParams>,
): OpGraph {
  return setLiterals(graph, instrumentId, patch as Record<string, unknown>);
}
export function setInstrumentSpec(
  graph: OpGraph,
  instrumentId: string,
  spec: InstrumentSpec,
): OpGraph {
  return setLiterals(graph, instrumentId, { spec });
}
export function setMasterParams(graph: OpGraph, patch: Partial<MasterParams>): OpGraph {
  const m = masterNode(graph);
  return m ? setLiterals(graph, m.id, patch as Record<string, unknown>) : graph;
}
