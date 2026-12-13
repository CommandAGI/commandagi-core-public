// `performanceOf`: a song (the graph its code declares) to the performance the sound kernel renders
// (`@commandagi/audio-core/performance`). docs/music.md § the song.
//
// - The song's structure (its sections, voices and players) goes through the compose layer's `perform`: each player
//   is a part, with the microtiming, phrasing and articulation its rules give.
// - A note typed by hand is played as typed: its beats become seconds on the song's time (the score's time map when
//   the song has sections, so typed notes follow a ritardando; else the song's tempo map). An audio clip is placed as
//   it is. Each track is a part, named by its track node's id.
// - The mixer becomes the part's gain, pan, mute (a solo mutes the others), place, sends and bus; a track's
//   instrument and effects are the kernel's specs as the code writes them (a preset's name becomes its fields), in
//   chain order; the song's buses, room and master are the performance's.
//
// Pure: a graph in, plain data out. The same graph and options give the same performance.
import { EFFECT_FIELDS, resolveInstrument, sampledMedia } from "@commandagi/audio-core";
import type { AudioClip, EffectSpec, NoteEvent, Part, Performance, Placement, Send } from "@commandagi/audio-core/performance";
import { evaluateGraph, type OpGraph } from "@commandagi/document/graph";
import { beatsToSeconds, songBeats } from "./audio";
import { expand, performExpanded, timeMapOf, type PerformOptions } from "./compose";
import { masterNode } from "./project";
import { createMusicRegistry } from "./registry";
import { withoutExpansion } from "./song-expansion";
import { kernelEffect, mixOf, scoreOf } from "./song-score";
import { NOTE_EXPRESSION, type AudioSignal, type MixAudio, type SampleAudio, type TrackAudio, type TrackParams } from "./types";

export interface PerformanceOptions extends PerformOptions {
  /** Seconds of each sound file a looping audio clip names, by its `src`. Without it a looping clip plays once. */
  mediaSeconds?: Readonly<Record<string, number>>;
}

const registry = createMusicRegistry();
const db = (gain: number) => 20 * Math.log10(Math.max(gain, 1e-6));
const round = (v: number) => Math.round(v * 1e9) / 1e9;

/** A track's chain, from the track down to its source: the effects in signal order, and what plays. */
function chainOf(track: TrackAudio): { effects: Record<string, unknown>[]; source: AudioSignal | null } {
  const effects: Record<string, unknown>[] = [];
  let at: AudioSignal | null = track.input;
  while (at && at.kind === "effect") {
    effects.unshift(at.effect as unknown as Record<string, unknown>);
    at = at.input;
  }
  return { effects, source: at };
}

/** A song's graph (what its code declares) as the performance the sound kernel renders. */
export function performanceOf(song: OpGraph, options: PerformanceOptions = {}): Performance {
  // The tracks the studio shows for the structure are computed from it: the structure itself is performed.
  const graph = withoutExpansion(song);
  const master = masterNode(graph);
  if (!master) throw new Error("the graph is not a song (it has no master)");
  const evaluated = evaluateGraph(graph, registry, { registry });
  const mix = evaluated.outputs[master.id]?.audio as MixAudio | undefined;
  if (!mix || mix.kind !== "mix") throw new Error("the song's master gives no mix");
  const params = mix.master as MixAudio["master"] & { seed?: number; tuningHz?: number };

  // The structure, performed; and the song's time.
  const score = scoreOf(graph);
  const expanded = score ? expand(score) : null;
  const performed = expanded ? performExpanded(expanded, options) : null;
  const time = expanded ? timeMapOf(expanded, options) : null;
  const seconds = (beat: number) => (time ? time.secondsAt(beat) : beatsToSeconds(beat, params.tempo));
  const declared = score ? { room: score.room, master: score.master } : mixOf(graph);
  const buses = mixOf(graph).buses;
  const busIds = new Set(buses.map((b) => b.id));
  const feeds = (who: string, bus: string | undefined) => {
    if (bus !== undefined && !busIds.has(bus)) throw new Error(`${who} feeds the bus "${bus}", which the song does not declare (${[...busIds].join(", ") || "it declares none"})`);
  };
  for (const b of buses) {
    feeds(`the bus "${b.id}"`, b.out);
    for (const s of b.sends ?? []) feeds(`the bus "${b.id}"`, s.bus);
  }

  const parts: Part[] = [];
  let end = performed?.duration ?? 0;
  for (const p of performed?.parts ?? []) {
    feeds(`the player "${p.name ?? p.id}"`, p.out);
    for (const s of p.sends ?? []) feeds(`the player "${p.name ?? p.id}"`, s.bus);
    parts.push(p);
  }

  const tracks = mix.inputs.filter((s): s is TrackAudio => s.kind === "track");
  const anySolo = tracks.some((t) => t.track.solo);
  const taken = new Set(parts.map((p) => p.id));
  for (const t of tracks) {
    const track = t.track as TrackParams & { place?: Placement; out?: string; sends?: Send[] };
    const who = `the track "${track.name}"`;
    const { effects, source } = chainOf(t);
    let id = t.nodeId;
    for (let n = 2; taken.has(id); n++) id = `${t.nodeId}_${n}`;
    taken.add(id);
    const part: Part = { id, name: track.name };
    if (source?.kind === "instrument") {
      part.instrument = resolveInstrument(source.instrument, `${who}'s instrument`);
      const notes: NoteEvent[] = source.notes.map((n) => {
        const t0 = seconds(n.at);
        const event: NoteEvent = { t: round(t0), dur: round(Math.max(0, seconds(n.at + n.dur) - t0)), pitch: n.pitch, vel: n.vel };
        // A typed note's expression is the kernel's, as written.
        for (const k of NOTE_EXPRESSION) if (n[k] !== undefined) (event as unknown as Record<string, unknown>)[k] = n[k];
        return event;
      });
      notes.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
      part.notes = notes;
      for (const n of notes) end = Math.max(end, n.t + n.dur);
    } else if (source?.kind === "player") {
      const clips: AudioClip[] = [];
      for (const c of source.inputs) {
        const src = c.src ?? c.url;
        if (!src) continue;
        for (const clip of placed(c, src, seconds, options.mediaSeconds?.[src])) {
          clips.push(clip);
          end = Math.max(end, clip.t + (clip.dur ?? 0));
        }
      }
      part.clips = clips;
    } else if (source) continue; // A chain that ends in nothing this song can sound.
    if (effects.length) part.effects = effects.map((e) => kernelEffect(e, `${who}'s ${String(e.kind)}`));
    if (track.volumeDb) part.gainDb = track.volumeDb;
    if (track.pan) part.pan = track.pan;
    if (track.mute || (anySolo && !track.solo)) part.mute = true;
    if (track.place) part.place = track.place;
    if (track.sends?.length) part.sends = track.sends;
    if (track.out !== undefined) part.out = track.out;
    feeds(who, part.out);
    for (const s of part.sends ?? []) feeds(who, s.bus);
    parts.push(part);
  }

  // An effect's `sidechain` in the song's code names a track or a player by its name, or a bus: the kernel's is the
  // part's id.
  const partByName = new Map<string, string>();
  for (const p of parts) if (p.name !== undefined && !partByName.has(p.name)) partByName.set(p.name, p.id);
  const ids = new Set(parts.map((p) => p.id));
  const listening = (who: string, effects: readonly EffectSpec[] | undefined) =>
    effects?.map((e) => {
      if (typeof e.sidechain !== "string" || busIds.has(e.sidechain) || ids.has(e.sidechain)) return e;
      const id = partByName.get(e.sidechain);
      if (id === undefined) throw new Error(`${who}'s ${e.kind} listens to "${e.sidechain}", which the song does not have (tracks and players: ${[...partByName.keys()].join(", ") || "none"}; buses: ${[...busIds].join(", ") || "none"})`);
      return { ...e, sidechain: id };
    });
  for (const p of parts) if (p.effects) p.effects = listening(`the part "${p.name ?? p.id}"`, p.effects);
  const listeningBuses = buses.map((b) => (b.effects ? { ...b, effects: listening(`the bus "${b.id}"`, b.effects) } : b));

  // A song of tracks alone lasts its bars, or to the end of what sounds after them.
  if (!performed) end = Math.max(end, seconds(songBeats(params)));
  const out: Performance = { duration: round(end), parts, seed: options.seed ?? performed?.seed ?? params.seed ?? 0 };
  const tuningHz = performed?.tuningHz ?? params.tuningHz;
  if (tuningHz) out.tuningHz = tuningHz;
  if (buses.length) out.buses = listeningBuses;
  // The song's beats in seconds, for the effects that keep time in beats (a stutter, a reversed buffer): only when one
  // does, so that a performance says no more than its sound needs.
  const effectsOf = [...parts.flatMap((p) => p.effects ?? []), ...listeningBuses.flatMap((b) => b.effects ?? []), ...(declared.master?.effects ?? [])];
  if (effectsOf.some((e) => (EFFECT_FIELDS[e.kind] ?? []).some((f) => f.unit === "beats"))) {
    const beats: number[] = [];
    for (let b = 0; beats.length < 100_000; b++) {
      const t = round(seconds(b));
      beats.push(t);
      if (t > end + 1) break;
    }
    out.beats = beats;
  }
  if (declared.room) out.room = declared.room;
  // The master fader is a gain at the head of the master chain.
  const fader: EffectSpec[] = params.volumeDb ? [{ kind: "gain", gainDb: params.volumeDb }] : [];
  if (declared.master || fader.length) out.master = { ...declared.master, ...(fader.length || declared.master?.effects?.length ? { effects: [...fader, ...(declared.master?.effects ?? [])] } : {}) };
  return out;
}

/** An audio clip on the song's time: once, or over and over to its length when it loops and its file's length is known. */
function placed(c: SampleAudio, src: string, seconds: (beat: number) => number, fileSeconds: number | undefined): AudioClip[] {
  const t = seconds(c.start);
  const length = Math.max(0, seconds(c.start + c.length) - t);
  const gain = c.gain ?? 1;
  // The clip's own operations are the kernel's; a stretched file plays `stretch` times as long.
  const ops = { ...(c.stretch !== undefined && c.stretch !== 1 ? { stretch: c.stretch } : {}), ...(c.stretchMode ? { stretchMode: c.stretchMode } : {}), ...(c.reverse ? { reverse: true } : {}) };
  const one = (at: number, dur: number): AudioClip => ({ t: round(at), src, ...(c.offsetSeconds ? { offset: c.offsetSeconds } : {}), dur: round(dur), ...(gain !== 1 ? { gainDb: round(db(gain)) } : {}), ...ops });
  const pass = fileSeconds === undefined ? undefined : (fileSeconds - c.offsetSeconds) * (ops.stretch ?? 1);
  if (!c.loop || pass === undefined || pass <= 0 || pass >= length) return [one(t, pass === undefined ? length : Math.min(length, Math.max(0, pass)))];
  const out: AudioClip[] = [];
  for (let at = 0; at < length - 1e-9; at += pass) out.push(one(t + at, Math.min(pass, length - at)));
  return out;
}

/** The sound files a performance names (audio clips, sampler zones, a sampled set's recordings, convolution
 *  responses, an additive transient). */
export function mediaOf(performance: Performance): string[] {
  const out = new Set<string>();
  const effects = (list: readonly EffectSpec[] | undefined) => {
    for (const e of list ?? []) if (e.kind === "convolve" && typeof e.src === "string") out.add(e.src);
  };
  for (const p of performance.parts) {
    for (const c of p.clips ?? []) out.add(c.src);
    for (const z of (p.instrument?.zones as { src?: string }[] | undefined) ?? []) if (typeof z.src === "string") out.add(z.src);
    // A sampled instrument: the recordings of its set that the part's notes play, each by its address.
    if (p.instrument?.kind === "sampled") for (const src of sampledMedia(p.instrument, p.notes ?? [])) out.add(src);
    for (const tone of [p.instrument, ...((p.instrument?.tones as unknown[] | undefined) ?? [])]) {
      const transient = ((tone as { transient?: { src?: string } } | undefined)?.transient)?.src;
      if (typeof transient === "string") out.add(transient);
    }
    effects(p.effects);
  }
  for (const b of performance.buses ?? []) effects(b.effects);
  effects(performance.master?.effects);
  return [...out].sort();
}
