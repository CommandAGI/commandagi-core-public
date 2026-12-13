// `sampled`: a real instrument as its recorded notes (docs/music.md § the sampled instruments). A set (sampled/) is
// one instrument recorded across its range at several strengths, with several takes of a note where the source has
// them. A note is played by the recording nearest to it in pitch, of the layer its strength (or its colour) falls
// in, read at the note's pitch by the sampler's voice (sampler.ts): a held instrument's recording loops while the
// key is down and ends with its own recorded let-go; a struck one plays as it was recorded and is damped when the
// key comes up. A part's fields change what a mix asks of an instrument (its level, its brightness, how long it
// rises, falls and rings, how often a neighbouring note's recording takes a note's place), never the recording.
//
// The recordings are not in the kernel. They come as the render's media, each under its address
// (`sampleKey`): the ones the notes need (`sampledMedia`). A note whose recording is not there is played by the
// nearest one that is, so a set that is still arriving plays; a set with none of its recordings is refused by name.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain } from "../performance";
import { registerInstrument, type ControlReader } from "../registry";
import { SamplerVoice, type SamplerShared, type SamplerSpec, type VoiceShape } from "./sampler";
import { SAMPLE_SETS, type SampleSetName } from "./sampled/index";
import { SAMPLES_ADDRESS, type SampleSet, type SampleZone } from "./sampled/types";
import { noteRandom, number, polyphonic, strength, type Voice } from "./voices";

export interface SampledPiece {
  gainDb?: number;
  /** Semitones. */
  tune?: number;
  /** A factor on the piece's own ring. */
  decay?: number;
  /** -1..1. */
  pan?: number;
}

export interface SampledSpec extends InstrumentSpec {
  kind: "sampled";
  /** One of the kernel's sample sets by its name (sampled/index.ts), or a set of the song's own, written whole: its
   *  numbers are in the song's code and its files beside the song (`SampleSet.folder`). */
  set: SampleSetName | SampleSet;
  /** dB on what is over 1.5 kHz, -12 to 12. Default 0. */
  brightness?: number;
  /** Factors on what was recorded. `attack` over 1 is a slower rise over the recording's own, under 1 starts
   *  inside it. `decay` is a struck note's fall (0.5: it dies in half the time). `release` is the time a let-go
   *  note takes to stop; under 1, a held note leaves its recorded let-go for a plain fall. Default 1 each. */
  attack?: number;
  decay?: number;
  release?: number;
  /** 0..1, how often a repeated note is played by the recording of the note beside it, where the set has one
   *  take of a note: at 1, every second time. Default 0.5. */
  roundRobin?: number;
  /** 0..1, how much a soft note is dulled beside the layer it plays (sampler.ts). Default 0.2, and 0.5 for a set
   *  of one layer. */
  velocityTone?: number;
  /** 0..1, the seeded change from note to note: at 1, ±10 cents and ±1.5 dB. Default 0.3. */
  humanize?: number;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0: a stereo recording keeps its own picture. */
  spread?: number;
  /** A kit: semitones on every piece. Default 0. */
  tune?: number;
  /** A kit: its pieces by their General MIDI note. */
  pieces?: Readonly<Record<string, SampledPiece>>;
  /** The exponent from a note's strength to its amplitude. Default: the set's. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

/** The media key of a file of a set of the library: its address. */
export const sampleKey = (set: string, file: string): string => `${SAMPLES_ADDRESS}/${set}/${file}`;

/** The media key of a recording of a set: its address in the library, or the ref of a song's own file. */
export const zoneKey = (set: Pick<SampleSet, "name" | "folder">, zone: Pick<SampleZone, "file">): string => (set.folder !== undefined ? (set.folder ? `${set.folder}/${zone.file}` : zone.file) : sampleKey(set.name, zone.file));

/** What a set written in a song must say to be played: refused by the field that is missing. */
function ownSet(value: object, who: string): SampleSet {
  const set = value as Partial<SampleSet>;
  const named = typeof set.name === "string" && set.name ? `"${set.name}"` : "a set with no name";
  const refuse = (what: string): never => {
    throw new Error(`${who}: ${named} is a sample set written in the song, and ${what}`);
  };
  if (typeof set.name !== "string" || !set.name) refuse("it has no name");
  if (typeof set.folder !== "string") refuse('it names no folder of its files (folder="Song.instruments/keys")');
  if (!Array.isArray(set.zones) || set.zones.length === 0) refuse("it has no recordings (zones)");
  for (const z of set.zones!) if (typeof z?.file !== "string" || typeof z.root !== "number" || typeof z.seconds !== "number") refuse("a recording of it lacks its file, its root or its seconds");
  if (set.role !== "melodic" && set.role !== "kit") refuse('its role is not "melodic" or "kit"');
  if (!Array.isArray(set.layers) || set.layers.length === 0) refuse("it has no strength layers (layers={[1]})");
  const defaults: Omit<SampleSet, "name" | "role" | "layers" | "zones"> = { title: set.name!, family: "other", sound: "acoustic", held: false, damped: true, release: 0.2, velocityCurve: 1.3, low: 0, high: 127, source: { name: "the song", url: "", licence: "" }, bytes: 0 };
  return Object.assign(defaults, set) as SampleSet;
}

/** A set by its name, or a song's own set as it is written. */
export function sampleSet(name: unknown, who = "a sampled instrument"): SampleSet {
  if (name && typeof name === "object") return ownSet(name, who);
  const set = typeof name === "string" && Object.hasOwn(SAMPLE_SETS, name) ? (SAMPLE_SETS as Record<string, SampleSet>)[name] : undefined;
  if (!set) throw new Error(`${who}: "${String(name)}" is not a sample set (${Object.keys(SAMPLE_SETS).join(", ")})`);
  return set;
}

/** A sampled instrument's name where instruments are listed: `sampled:<set>` of the library, `own:<set>` of the song. */
export const sampledName = (set: unknown): string => (set && typeof set === "object" ? `own:${String((set as { name?: unknown }).name)}` : `sampled:${String(set)}`);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The piece of a kit that plays a note: the note's own where the set has it, else its alias. */
const pieceOf = (set: SampleSet, pitch: number): number => {
  const p = Math.round(pitch);
  return set.zones.some((z) => z.root === p) ? p : (set.alias?.[p] ?? p);
};

/** The recordings that may play a note of a pitch and a colour (0..1), among `zones`: every take of the nearest
 *  note of the colour's layer (or of the nearest layer that has any), and one take of the note beside it within
 *  four semitones (what a repeated note borrows). */
export function zonesFor(set: SampleSet, zones: readonly SampleZone[], pitch: number, colour: number): { own: SampleZone[]; beside: SampleZone | null } {
  const at = set.layers.findIndex((bound) => colour <= bound);
  const wanted = at < 0 ? set.layers.length - 1 : at;
  const kit = set.role === "kit";
  const p = kit ? pieceOf(set, pitch) : pitch;
  const fits = kit ? zones.filter((z) => z.root === p) : zones;
  if (fits.length === 0) return { own: [], beside: null };
  const layer = fits.reduce((best, z) => (Math.abs(z.layer - wanted) < Math.abs(best - wanted) ? z.layer : best), fits[0]!.layer);
  const inLayer = fits.filter((z) => z.layer === layer);
  const nearest = inLayer.reduce((best, z) => (Math.abs(z.root - p) < Math.abs(best.root - p) - 1e-9 ? z : best));
  const own = inLayer.filter((z) => Math.abs(z.root - nearest.root) < 0.5);
  const others = kit ? [] : inLayer.filter((z) => Math.abs(z.root - nearest.root) >= 0.5 && Math.abs(z.root - p) <= 4);
  const beside = others.length ? others.reduce((best, z) => (Math.abs(z.root - p) < Math.abs(best.root - p) - 1e-9 ? z : best)) : null;
  return { own, beside };
}

/** The recordings a note of several voices may be sung by beside its own takes: those of its layer within two and a
 *  half semitones, nearest first. */
const unisonPool = (zones: readonly SampleZone[], own: readonly SampleZone[], pitch: number): SampleZone[] =>
  zones.filter((z) => z.layer === own[0]!.layer && !own.includes(z) && Math.abs(z.root - pitch) <= 2.5).sort((x, y) => Math.abs(x.root - pitch) - Math.abs(y.root - pitch));

const colourOf = (note: NoteEvent): number => clamp(note.timbreCurve ? curveAt(note.timbreCurve, 0, strength(note)) : strength(note), 0, 1);

/** The media a sampled instrument needs to play `notes` (their addresses); with no notes, all of the set's. */
export function sampledMedia(spec: InstrumentSpec, notes?: readonly NoteEvent[]): string[] {
  const set = sampleSet(spec.set);
  if (!notes) return set.zones.map((z) => zoneKey(set, z));
  const out = new Set<string>();
  for (const note of notes) {
    const { own, beside } = zonesFor(set, set.zones, note.pitch, colourOf(note));
    for (const z of own) out.add(zoneKey(set, z));
    if (beside && number(spec.roundRobin, 0.5) > 0 && own.length === 1) out.add(zoneKey(set, beside));
    // The recordings that sing a note together are also those of the notes beside it.
    if (number(set.unison, 1) > 1 && own.length) for (const z of unisonPool(set.zones, own, note.pitch)) out.add(zoneKey(set, z));
  }
  return [...out].sort();
}

registerInstrument("sampled", (raw, ctx) => {
  const spec = raw as SampledSpec;
  const set = sampleSet(spec.set);
  const zones = set.zones.filter((z) => ctx.media[zoneKey(set, z)]);
  if (zones.length === 0) throw new Error(`the sampled instrument "${set.name}" plays recordings, and the render's media has none of them (${set.folder !== undefined ? set.folder : `${SAMPLES_ADDRESS}/${set.name}`}/)`);
  const kit = set.role === "kit";
  const humanize = number(spec.humanize, 0.3);
  const plain: SamplerSpec = { kind: "sampler", zones: [], humanize, velocityTone: number(spec.velocityTone, set.layers.length > 1 ? 0.2 : 0.5), spread: number(spec.spread, 0) };
  const shared: SamplerShared = { spec: plain, ctx, turns: new Map() };
  const first = Math.floor(ctx.random() * 65536);
  const attack = clamp(number(spec.attack, 1), 0.1, 16), decay = clamp(number(spec.decay, 1), 0.05, 4), release = clamp(number(spec.release, 1), 0.05, 16);
  const roundRobin = clamp(number(spec.roundRobin, 0.5), 0, 1);
  const curve = number(spec.velocityCurve, set.velocityCurve);
  /** The voices that sound each piece of a kit: a closed hi-hat stops the open one. */
  const ringing = new Map<number, Set<Voice>>();
  const unison = Math.max(1, Math.round(number(set.unison, 1)));
  const voiceOf = (note: NoteEvent, zone: SampleZone, random: () => number, tuned: SampledPiece | undefined, scale: number, pan: number | undefined): SamplerVoice => {
    const s = strength(note);
    const amplitude = scale * dbToGain(number(spec.gainDb, 0) + zone.gainDb + number(tuned?.gainDb, 0) + humanize * 3 * (random() - 0.5)) * s ** curve;
    const fall = clamp(decay * number(tuned?.decay, 1), 0.05, 4);
    const loops = set.held && zone.loop !== undefined;
    const shape: VoiceShape = {
      amplitude,
      fadeIn: attack > 1 ? Math.max(0.002, (attack - 1) * Math.max(zone.attack, 0.01)) : 0.002,
      release: Math.max(0.01, set.release * release),
      oneShot: !set.held && !set.damped,
      ...(!set.held && zone.fall !== undefined && fall !== 1 ? { fallDb: zone.fall / fall - zone.fall } : {}),
      ...(spec.brightness ? { shelfDb: clamp(spec.brightness, -24, 24) } : {}),
      // The loop's end is crossfaded into what is before its start: never into the note's own start.
      ...(loops ? { loopFade: Math.max(0.01, Math.min(0.25, (zone.loop![1] - zone.loop![0]) / 2, zone.loop![0] - zone.attack - (zone.seconds < 1.5 ? 0.02 : 0.1))) } : {}),
      ...(loops && zone.tail !== undefined && release >= 1 ? { tail: zone.tail } : {}),
      ...(set.damped ? { pedal: true } : {}),
      ...(pan !== undefined ? { pan } : {}),
    };
    // A kit's piece sounds its own pitch, moved by its `tune`; a note sounds the note.
    const pitched: NoteEvent = kit ? { ...note, pitch: zone.root + number(spec.tune, 0) + number(tuned?.tune, 0) } : note;
    return new SamplerVoice(shared, pitched, { src: zoneKey(set, zone), root: zone.root, ...(loops ? { loop: zone.loop } : {}), ...(attack < 1 ? { start: (1 - attack) * zone.attack } : {}) }, shape);
  };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start(note) {
      const random = noteRandom(ctx);
      const piece = kit ? pieceOf(set, note.pitch) : 0;
      const tuned = kit ? spec.pieces?.[String(Math.round(note.pitch))] ?? spec.pieces?.[String(piece)] : undefined;
      const { own, beside } = zonesFor(set, zones, note.pitch, colourOf(note));
      if (own.length === 0) return null;
      const key = kit ? `k${piece}` : `${own[0]!.layer}/${Math.round(note.pitch * 2)}`;
      const turn = shared.turns.get(key) ?? (own.length > 1 ? first : 0);
      shared.turns.set(key, turn + 1);
      if (unison > 1) {
        // Several recordings sing the note together: the takes of its own note first, then those of the notes
        // beside it, each at its place from left to right.
        const pool = [...own.map((_, i) => own[(turn + i) % own.length]!), ...unisonPool(zones, own, note.pitch)].slice(0, unison);
        return new Together(pool.map((zone, i) => voiceOf(note, zone, random, tuned, 1 / Math.sqrt(pool.length), pool.length > 1 ? (((i + turn) % pool.length) / (pool.length - 1) - 0.5) * 1.2 : undefined)));
      }
      // A set with one take of the note: every second time it is played, the note beside it may play it.
      const borrow = own.length === 1 && beside !== null && turn % 2 === 1 && random() < roundRobin;
      const voice = voiceOf(note, borrow ? beside! : own[turn % own.length]!, random, tuned, 1, tuned?.pan);
      if (kit) {
        for (const other of set.chokes?.[piece] ?? []) for (const v of ringing.get(other) ?? []) v.steal();
        const mine = ringing.get(piece) ?? new Set<Voice>();
        if (mine.size > 16) mine.clear();
        ringing.set(piece, mine.add(voice));
      }
      return voice;
    },
  });
});

/** Several voices that are one note. */
class Together implements Voice {
  constructor(private readonly voices: Voice[]) {}
  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean {
    for (let v = 0; v < this.voices.length; ) {
      if (this.voices[v]!.render(left, right, offset, count, frame, control)) v++;
      else this.voices.splice(v, 1);
    }
    return this.voices.length > 0;
  }
  steal(): void {
    for (const v of this.voices) v.steal();
  }
  release(): void {
    for (const v of this.voices) v.release();
  }
}

/** The sets by name, for what lists them (the studio's library, the reconstruction's candidates). */
export const sampleSets = (): readonly SampleSet[] => Object.values(SAMPLE_SETS);
