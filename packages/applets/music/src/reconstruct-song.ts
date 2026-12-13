// A RECORDING WRITTEN AS A SONG IN CODE. The sound kernel's `reconstruct` and `refine` give a recording as a
// performance in seconds; this writes that performance as a `.mus.tsx` in bars and beats: the tempo of every bar,
// the meter, the key, the sections with their chords, each part as a track with its fitted instrument and its notes
// with their curves, the room and each part's place in it, and what the notes do not explain as an audio clip beside the
// song. docs/music.md § a recording as a song.
//
// Time. The bars are the recording's own (a bar is the span between two downbeats), so each bar has its own tempo:
// the song declares the excerpt's tempo, and a `<tempo>` at each bar whose tempo is another. The song's `rules` turn off the
// two rules that move the time of a performance (the phrase arch and the final ritard), so a note is played at the
// second it was heard, later by the rest of the bar that the lead-in starts in (`songBars`). The beats of every note are computed from the tempos as they are written (rounded to a
// hundredth), not from the downbeats as they were measured: what the song says is what is played.
//
// Pure: PCM in, text and bytes out.
import { encodeWav, isResidual, reconstruct, refine, render, resolveInstrument, separate, withPartIds, withSongInstruments, zoneKey, type Refined, type SampleSet, type StemsModel, type EffectSpec, type InstrumentSpec, type NoteEvent, type Part, type Pcm, type Stems } from "@commandagi/audio-core";
import { expand, type Score, type Section } from "./compose";
import type { ReconstructOptions } from "./project";
import { NOTE_EXPRESSION } from "./types";

export interface ReconstructedSong {
  /** The song's file, then the sound files it names (the residual, the recorded hits), all beside each other. */
  files: { name: string; contentType: string; bytes: Uint8Array }[];
  /** What the command prints. */
  answer: Record<string, unknown>;
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;
const safe = (text: string) => text.replace(/[^A-Za-z0-9_.-]+/g, "_");

/** A bar as the song declares it: where it starts in seconds, and its tempo in beats a minute. */
export interface Bar {
  start: number;
  bpm: number;
  /** The bar of the recording's own count (from 0), or -1 for a bar this adds before or after them. */
  heard: number;
}

/** The bars of the song in the song's time, which is the recording's moved later by `offset` seconds: the lead-in
 *  before the first downbeat as whole bars at the excerpt's tempo (the song starts with the rest of the first of
 *  them), each heard bar, and bars to the end. A lead-in declared as one bar of its own length was four beats in
 *  that span: 934.94 bpm for a downbeat at 0.26 s (2026-11-12). `tempo` is the tempo the song declares: the
 *  excerpt's, not its first bar's (on 2026-11-13 a song whose first heard bar was short declared 191 bpm where the
 *  whole excerpt reads 166); a bar of another tempo says its own. */
export function songBars(music: { tempo: { bpm: number }; beats: readonly number[]; downbeats: readonly number[] }, end: number, beatsPerBar: number): { bars: Bar[]; offset: number; tempo: number } {
  const down = music.downbeats;
  const spans: { from: number; to: number; heard: number }[] = [];
  let offset = 0;
  const excerpt = music.tempo.bpm > 0 ? music.tempo.bpm : 0;
  if (down.length >= 2 && music.beats.length >= 4) {
    // A span under a fiftieth of a second before the first downbeat is the downbeat itself, a little late.
    if (down[0]! > 0.02) {
      const length = excerpt > 0 ? (60 * beatsPerBar) / excerpt : down[1]! - down[0]!;
      const count = Math.max(1, Math.ceil(down[0]! / length - 0.05));
      offset = count * length - down[0]!;
      for (let i = 0; i < count; i++) spans.push({ from: down[0]! - (count - i) * length, to: down[0]! - (count - i - 1) * length, heard: -1 });
    }
    for (let i = 0; i + 1 < down.length; i++) spans.push({ from: i === 0 && down[0]! <= 0.02 ? 0 : down[i]!, to: down[i + 1]!, heard: i });
    const last = spans[spans.length - 1]!;
    const length = last.to - last.from;
    spans.push({ from: last.to, to: last.to + length, heard: down.length - 1 });
    for (let to = last.to + length; to < end - 1e-6; to += length) spans.push({ from: to, to: to + length, heard: -1 });
  } else {
    const bpm = excerpt > 0 ? excerpt : 120;
    const length = (beatsPerBar * 60) / bpm;
    for (let from = 0; from < end - 1e-6 || spans.length === 0; from += length) spans.push({ from, to: from + length, heard: -1 });
  }
  const bars: Bar[] = [];
  let start = 0;
  for (const span of spans) {
    const bpm = round((60 * beatsPerBar) / (span.to - span.from), 2);
    bars.push({ start, bpm, heard: span.heard });
    start += (60 * beatsPerBar) / bpm;
  }
  return { bars, offset, tempo: excerpt > 0 ? round(excerpt, 2) : bars[0]!.bpm };
}

/** Seconds to beats under the bars as declared. */
function beatReader(bars: readonly Bar[], beatsPerBar: number): (seconds: number) => number {
  return (seconds) => {
    let i = bars.length - 1;
    while (i > 0 && bars[i]!.start > seconds) i--;
    return i * beatsPerBar + ((seconds - bars[i]!.start) * bars[i]!.bpm) / 60;
  };
}

// ── The song's text ──────────────────────────────────────────────────────────────────────────────────────────────

type Props = [string, unknown][];
interface Element {
  tag: string;
  props: Props;
  /** A name of a constant whose fields the element takes (`<instrument {...low} />`). */
  spread?: string;
  children?: Element[];
}

const js = (v: unknown): string =>
  typeof v === "string" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(js).join(", ")}]` : v && typeof v === "object" ? `{ ${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${/^[A-Za-z_]\w*$/.test(k) ? k : JSON.stringify(k)}: ${js(x)}`).join(", ")} }` : String(v);
const prop = ([k, v]: [string, unknown]) => (typeof v === "string" ? `${k}=${JSON.stringify(v)}` : `${k}={${js(v)}}`);

function lines(e: Element, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const open = `<${e.tag}${e.spread ? ` {...${e.spread}}` : ""}${e.props.filter(([, v]) => v !== undefined).map((p) => ` ${prop(p)}`).join("")}`;
  if (!e.children?.length) return [`${pad}${open} />`];
  return [`${pad}${open}>`, ...e.children.flatMap((c) => lines(c, depth + 1)), `${pad}</${e.tag}>`];
}

/** A constant of the file named where a value would be written. */
class Named {
  constructor(readonly name: string) {}
}

/** An instrument's spec as a constant of the file: one field a line, and one line for each item of a long list. */
function constant(name: string, spec: Record<string, unknown>): string[] {
  const out = [`const ${name} = {`];
  for (const [k, v] of Object.entries(spec)) {
    if (v === undefined) continue;
    if (v instanceof Named) out.push(`  ${k}: ${v.name},`);
    else if (Array.isArray(v) && v.length > 1 && js(v).length > 100) out.push(`  ${k}: [`, ...v.map((item) => `    ${js(item)},`), `  ],`);
    else out.push(`  ${k}: ${js(v)},`);
  }
  return [...out, `};`];
}

const identifier = (id: string, taken: Set<string>) => {
  let base = id.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[^A-Za-z]+/, "") || "part";
  if (/^(song|track|clip|note|instrument|default|const|export)$/.test(base)) base = `${base}Sound`;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  taken.add(name);
  return name;
};

/** The sound files an instrument names, as files beside the song. */
function withFiles(spec: InstrumentSpec, file: (key: string) => string): InstrumentSpec {
  const out: Record<string, unknown> = { ...spec };
  if (Array.isArray(out.zones)) out.zones = (out.zones as Record<string, unknown>[]).map((z) => (typeof z.src === "string" ? { ...z, src: file(z.src) } : z));
  // An additive tone carries its attack, and so does each tone of `tones`: every one names its file.
  const tone = (t: Record<string, unknown>) => {
    const transient = t.transient as Record<string, unknown> | undefined;
    return transient && typeof transient.src === "string" ? { ...t, transient: { ...transient, src: file(transient.src) } } : t;
  };
  Object.assign(out, tone(out));
  if (Array.isArray(out.tones)) out.tones = (out.tones as Record<string, unknown>[]).map(tone);
  return out as InstrumentSpec;
}

/** The chords of the bars of one section as a harmony line, or null where a bar has no chord to hold. */
function harmonyOf(bars: readonly Bar[], chordsByBar: readonly string[]): string | null {
  const out: string[] = [];
  for (const bar of bars) {
    const chords = bar.heard >= 0 ? (chordsByBar[bar.heard] ?? "N") : "N";
    if (chords !== "N") out.push(chords);
    else if (out.length) out.push(".");
    else return null;
  }
  return out.join(" | ");
}

/**
 * The recording's drums, bass and the rest by the four-stem model, separated from `from`: the recording itself, or
 * the mix it was made from (`stemsFrom`: a voice taken out of it), which must have its rate and its length. Null
 * when the model failed (the reconstruction then reads everything in the recording), with why.
 */
export async function stemsOf(pcm: Pcm, from: Pcm, model: StemsModel, name: string): Promise<{ stems: Stems | undefined; facts: Record<string, unknown> }> {
  const n = pcm.channels[0]!.length;
  if (from.sampleRate !== pcm.sampleRate || Math.abs(from.channels[0]!.length - n) > from.sampleRate * 0.01)
    throw new Error(`${name} is not the recording it was made from: ${from.sampleRate} Hz and ${(from.channels[0]!.length / from.sampleRate).toFixed(2)} s against ${pcm.sampleRate} Hz and ${(n / pcm.sampleRate).toFixed(2)} s`);
  const made = await separate(from, { stemsModel: model, stems: ["drums", "bass", "other"] });
  if (made.method !== "model") return { stems: undefined, facts: { from: name, method: made.method, note: `the parts were read in the recording: the four-stem model failed (${made.failed ?? "no model"})` } };
  const fit = (p: Pcm): Pcm => ({ sampleRate: p.sampleRate, channels: p.channels.map((c) => { const out = new Float32Array(n); out.set(c.subarray(0, n)); return out; }) });
  const energy = (p: Pcm) => p.channels.reduce((sum, c) => sum + c.reduce((s, v) => s + v * v, 0), 0);
  const whole = energy(from);
  const stems: Stems = { drums: fit(made.drums!), bass: fit(made.bass!), other: fit(made.other!) };
  return { stems, facts: { from: name, method: "model", levelsDb: Object.fromEntries(Object.entries(stems).map(([k, p]) => [k, whole > 0 && energy(p!) > 0 ? Math.round(1000 * Math.log10(energy(p!) / whole)) / 100 : null])) } };
}

/**
 * A recording as a song in code, with the sound files it names. `name` is the song's name: its file is
 * `<name>.mus.tsx`.
 */
export function reconstructSong(pcm: Pcm, name: string, options: Partial<ReconstructOptions> = {}, stems?: Stems, samples?: Readonly<Record<string, Pcm>>): ReconstructedSong {
  const residual = options.residual ?? "full";
  // "song": the library's instruments first (each part's level, place and notes are settled on them), then the
  // song's own in their place.
  const instruments = options.instruments === "nearest" ? "nearest" : "presets";
  const passed = refine(reconstruct(pcm, { residual, instruments, ...(stems ? { stems } : {}), ...(samples ? { samples } : {}) }), pcm, { maxPasses: options.passes ?? 3 });
  return writeSong(options.instruments === "song" ? withSongInstruments(passed, pcm, { folder: instrumentsFolder(name), source: `the recording ${name} was written from` }) : passed, pcm, name);
}

/** The folder of a song's own instruments, beside the song: a set's files are in `<folder>/<set>/`. */
export const instrumentsFolder = (name: string) => `${name}.instruments`;

/** A reconstruction written as a song in code, with the sound files it names. A reconstruction on the song's own
 *  instruments (`withSongInstruments` with the folder `instrumentsFolder(name)`) is written with their sets and
 *  their recordings. */
export function writeSong(passed: Refined, pcm: Pcm, name: string): ReconstructedSong {
  // The parts under the ids the song's tracks have (the SDK's `track_<name>`): what the song plays is then the
  // samples its residual was made against, and the measures are the song's own.
  const refined = { ...withPartIds(passed, pcm, (id) => `track_${passed.performance.parts.find((p) => p.id === id)?.name ?? id}`.replace(/[^A-Za-z0-9_.\-]+/g, "_")), history: passed.history, passes: passed.passes };
  const { performance } = refined;
  const music = refined.report.music;
  const beatsPerBar = music.meter.beatsPerBar >= 2 && music.meter.beatsPerBar <= 12 ? music.meter.beatsPerBar : 4;
  const { bars, offset, tempo } = songBars(music, performance.duration, beatsPerBar);
  // A second of the recording to a beat of the song: the song starts `offset` seconds before the recording.
  const songBeat = beatReader(bars, beatsPerBar);
  const beatAt = (seconds: number) => songBeat(seconds + offset);
  const totalBeats = bars.length * beatsPerBar;

  // The sections: the analysis's, the first from the song's first bar and the last to its last.
  const lead = bars[0]!.heard === -1 && bars.some((b) => b.heard === 0) ? 1 : 0;
  const found = music.sections.length ? music.sections : [{ label: "A", fromBar: 1, bars: bars.length }];
  const seen = new Map<string, number>();
  const spans = found.map((s, i) => {
    const from = i === 0 ? 0 : Math.min(bars.length - 1, s.fromBar - 1 + lead);
    const count = (seen.get(s.label) ?? 0) + 1;
    seen.set(s.label, count);
    return { name: count > 1 ? `${s.label} ${count}` : s.label, from };
  });
  const sectionBars = spans.map((s, i) => ({ ...s, to: spans[i + 1]?.from ?? bars.length })).filter((s) => s.to > s.from);
  const sections = (withHarmony: boolean): Section[] =>
    sectionBars.map((s) => {
      const own = bars.slice(s.from, s.to);
      const harmony = withHarmony ? harmonyOf(own, music.chordsByBar) : null;
      const tempoChanges = own.flatMap((bar, i) => (bar.bpm !== (s.from + i > 0 ? bars[s.from + i - 1]!.bpm : tempo) ? [{ at: String(i + 1), to: bar.bpm }] : []));
      return { name: s.name, bars: own.length, ...(harmony ? { harmony } : {}), ...(tempoChanges.length ? { tempoChanges } : {}) };
    });
  // The structure is declared when the score reads it: a key or a chord the score cannot read is left out, and
  // the report says so.
  const meter = `${beatsPerBar}/4`;
  const rules = { phraseArch: 0, finalRitard: 0 };
  const score = (withHarmony: boolean): Score => ({ key: music.key.name, meter, tempo, rules, players: [], sections: sections(withHarmony) });
  const reads = (s: Score) => {
    try {
      expand(s);
      return true;
    } catch {
      return false;
    }
  };
  const declared = reads(score(true)) ? { sections: sections(true), harmony: true } : reads(score(false)) ? { sections: sections(false), harmony: false } : null;

  // The sound files: each recorded sound the performance plays, and the residual parts rendered as one sound.
  const files: ReconstructedSong["files"] = [];
  const fileOf = (key: string) => `${name}.${safe(key)}.wav`;
  for (const [key, sound] of Object.entries(refined.media ?? {})) files.push({ name: fileOf(key), contentType: "audio/wav", bytes: encodeWav(sound, "pcm24") });
  // The song's own instruments: each set is a constant of the file, its recordings are files in its folder.
  const own = refined.working.own;
  const setNames = new Map<string, string>();
  for (const set of own?.sets ?? []) for (const zone of set.zones) files.push({ name: zoneKey(set, zone), contentType: "audio/wav", bytes: encodeWav(own!.files[zoneKey(set, zone)]!, "pcm16") });
  const noteParts = performance.parts.filter((p) => !isResidual(p));
  const residualParts = performance.parts.filter(isResidual);
  const residualFile = `${name}.residual.wav`;
  let residualSeconds = 0;
  if (residualParts.length) {
    const sound = render({ ...performance, parts: residualParts, buses: undefined, master: undefined }, { sampleRate: 48000, media: refined.media });
    residualSeconds = (sound.channels[0]?.length ?? 0) / sound.sampleRate;
    files.push({ name: residualFile, contentType: "audio/wav", bytes: encodeWav({ sampleRate: sound.sampleRate, channels: sound.channels }, "pcm24") });
  }

  // The tracks.
  const names = new Set<string>();
  const constants: string[] = [];
  const effect = (e: EffectSpec): Element => {
    const { kind, ...fields } = e;
    return { tag: kind, props: Object.entries(fields) };
  };
  const note = (n: NoteEvent): Element => {
    const start = round(beatAt(n.t), 5);
    const expression = NOTE_EXPRESSION.filter((k) => n[k] !== undefined).map((k) => [k, n[k]] as [string, unknown]);
    return { tag: "note", props: [["pitch", n.pitch], ["start", start], ["duration", round(Math.max(1e-4, beatAt(n.t + n.dur) - start), 5)], ["velocity", round(Math.min(1, Math.max(0, n.vel)), 3)], ...expression] };
  };
  const setConstant = (set: SampleSet): Named => {
    if (!setNames.has(set.name)) {
      setNames.set(set.name, identifier(`instrument-${set.name}`, names));
      constants.push(`// ${set.title}.`, ...constant(setNames.get(set.name)!, set as unknown as Record<string, unknown>), "");
    }
    return new Named(setNames.get(set.name)!);
  };
  const track = (part: Part): Element => {
    const spec = withFiles(part.instrument!, fileOf) as Record<string, unknown>;
    if (spec.kind === "sampled" && spec.set && typeof spec.set === "object") spec.set = setConstant(spec.set as SampleSet);
    const constantName = identifier(part.id, names);
    constants.push(...constant(constantName, spec), "");
    const title = part.name ?? part.id;
    return {
      tag: "track",
      props: [["name", title], ["volumeDb", part.gainDb || undefined], ["pan", part.pan || undefined], ["place", part.place], ["out", part.out]],
      children: [
        { tag: "instrument", props: [], spread: constantName },
        ...(part.effects ?? []).map(effect),
        ...(part.sends ?? []).map((s): Element => ({ tag: "send", props: [["bus", s.bus], ["gainDb", s.gainDb ?? 0]] })),
        { tag: "clip", props: [["name", `${title} 1`], ["start", 0], ["length", totalBeats]], children: (part.notes ?? []).map(note) },
      ],
    };
  };
  const tracks = noteParts.filter((p) => p.instrument).map(track);
  if (residualParts.length)
    tracks.push({
      tag: "track",
      props: [["name", "residual"]],
      children: [{ tag: "clip", props: [["src", residualFile], ["name", "residual"], ["start", round(beatAt(0), 5)], ["length", round(Math.max(beatAt(residualSeconds) - beatAt(0), 1e-3), 5)]] }],
    });

  const structure: Element[] = (declared?.sections ?? []).map((s) => ({
    tag: "section",
    props: [["name", s.name], ["bars", s.bars], ["harmony", s.harmony]],
    children: (s.tempoChanges ?? []).map((c): Element => ({ tag: "tempo", props: [["at", c.at], ["to", c.to]] })),
  }));
  const buses: Element[] = (performance.buses ?? []).map((b) => ({
    tag: "bus",
    props: [["name", b.id], ["gainDb", b.gainDb], ["pan", b.pan], ["out", b.out]],
    children: [...(b.effects ?? []).map(effect), ...(b.sends ?? []).map((s): Element => ({ tag: "send", props: [["bus", s.bus], ["gainDb", s.gainDb ?? 0]] }))],
  }));
  // The room the parts are placed in (the kernel's `seat`): each track's `place` is its angle, distance and width there.
  const room: Element[] = performance.room ? [{ tag: "room", props: [["size", performance.room.size], ["rt60", performance.room.rt60], ["level", performance.room.level]] }] : [];
  // With no structure the song's own tempo map says each bar's tempo.
  const tempoMap = bars.flatMap((bar, i) => (i === 0 || bar.bpm !== bars[i - 1]!.bpm ? [{ atBeat: i * beatsPerBar, bpm: bar.bpm }] : []));
  const song: Element = {
    tag: "song",
    props: [
      ["name", name],
      ["key", music.key.name],
      ["meter", meter],
      ["tempo", declared ? tempo : tempoMap.length === 1 ? bars[0]!.bpm : tempoMap],
      ["bars", bars.length],
      ["seed", performance.seed ?? 0],
      ["tuningHz", performance.tuningHz && Math.abs(performance.tuningHz - 440) > 0.005 ? performance.tuningHz : undefined],
      ["rules", declared ? rules : undefined],
    ],
    children: [...structure, ...tracks, ...buses, ...room],
  };

  const measures = refined.measures;
  const head = [
    `// ${name}: a recording written as a song by \`commandagi music reconstruct\`. Its bars are the recording's own: each`,
    `// bar's tempo is what was heard, and a note is played at the second it was heard. Each track is a part the`,
    `// analysis found, with the instrument fitted to it; ${residualParts.length ? `\`${residualFile}\` is what the notes do not explain.` : "what the notes do not explain is left out."}`,
    `// Sound distance to the recording ${round(measures.soundDistance.total, 3)}; share of its energy the notes explain ${round(measures.explained.overall, 3)}.`,
    `// Edit a note, an instrument or a chord here, render, and \`commandagi music compare\` says whether it came nearer.`,
  ];
  const text = [...head, ...(constants.length ? ["", ...constants.slice(0, -1)] : []), "", "export default () => (", ...lines(song, 1), ");", ""].join("\n");
  files.unshift({ name: `${name}.mus.tsx`, contentType: "text/plain", bytes: new TextEncoder().encode(text) });

  return {
    files,
    answer: {
      song: `${name}.mus.tsx`,
      files: files.map((f) => f.name),
      soundDistance: measures.soundDistance.total,
      explained: measures.explained.overall,
      declared: {
        key: music.key.name,
        meter,
        tempo: declared ? tempo : bars[0]!.bpm,
        bars: bars.length,
        sections: declared ? declared.sections.map((s) => ({ name: s.name, bars: s.bars, ...(s.harmony ? { harmony: s.harmony } : {}) })) : [],
        ...(declared ? (declared.harmony ? {} : { note: "the chords are not declared: a bar has no chord the score reads" }) : { note: "no section is declared: the score does not read the key or the bars that were found" }),
      },
      tracks: noteParts.map((p) => {
        const reported = refined.report.parts.find((r) => r.id === p.id);
        return { name: p.name ?? p.id, instrument: reported?.kind || null, kind: p.instrument ? resolveInstrument(p.instrument).kind : null, family: reported?.family ?? null, notes: p.notes?.length ?? 0, ...(reported?.stem ? { stem: reported.stem } : {}), ...(reported?.instrument ? { chosen: reported.instrument } : {}), ...(reported?.tried ? { tried: reported.tried } : {}), ...(reported?.kits ? { kits: reported.kits } : {}), ...(reported?.pieces ? { pieces: reported.pieces } : {}) };
      }),
      measures,
      passes: refined.passes,
      history: refined.history,
      report: refined.report,
      ...(own ? { own: own.report } : {}),
    },
  };
}
