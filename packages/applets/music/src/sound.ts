// A SONG AS SOUND, AND SOUND AS NUMBERS — what the sound operations run (operations.ts: renderAudio, describe,
// perform, analyze, compare, separate) and the `commandagi music` commands with them: one code, wherever it runs. A song's
// graph goes through `performanceOf` to the kernel's `render`; a sound goes to the kernel's `analyze` and `compare`.
//
// Pure: bytes and graphs in, bytes and data out. Whoever runs it reads the sound files (`SoundPlace.sound`) and
// says how long a render may be there (`renderSeconds`): a place that bounds its work refuses a longer render with
// the command that makes it, in place of a timeout.
import { analyze, compare, decodeWav, earOf, edgesOf, encodeWav, render, separate, STEMS, traitDistance, traitsOf, twoRenders, widthOf, type Analysis, type Comparison, type EarDistance, type Traits, type Pcm, type Performance, type Rendered, type Stem, type StemsModel, type VoiceModel } from "@commandagi/audio-core";
import type { OpGraph } from "@commandagi/document/graph";
import { describe, describeText, type Description } from "./compose";
import { mediaOf, performanceOf } from "./performance";
import type { AnalyzeOptions, CompareOptions, DescribeOptions, PerformOptions, RenderAudioOptions, SeparateOptions } from "./project";
import { scoreOf } from "./song-score";

/** Where a sound operation runs: how it reads a sound file, and how much it may render. */
export interface SoundPlace {
  /** The song's name (a file made is named after it). */
  name(): string;
  /** A sound file beside the song as PCM; absent where no file can be read. */
  sound?(path: string): Promise<Pcm>;
  /** Seconds of music one render may make here; absent: no bound (a command in a process of its own). */
  renderSeconds?: number;
  /** Told about once for every second rendered: the seconds made, and the seconds of the music (the studio's export
   *  shows it). */
  progress?(seconds: number, of: number): void;
  /** The voice separation model, where one runs (`commandagi music`: onnxruntime in Node). Absent: `voiceRemove`,
   *  `voiceIsolate` and `separate` are classical here, and say so. */
  model?: VoiceModel;
  /** The four-stem model, where one runs (`commandagi music`): `separate` takes every stem from it, and the
   *  reconstruction reads its parts in its stems. Absent: the drums, the bass and the rest are split classically. */
  stemsModel?: StemsModel;
}

/** Whether a performance has a voice effect that asks for the model (its default). */
const asksModel = (performance: Performance): boolean => {
  const chains = [...performance.parts.map((p) => p.effects), ...(performance.buses ?? []).map((b) => b.effects), performance.master?.effects];
  return chains.some((chain) => (chain ?? []).some((e) => (e.kind === "voiceRemove" || e.kind === "voiceIsolate") && !e.bypass && ((e as { method?: string }).method ?? "model") === "model"));
};

const COMPRESSED = /\.(mp3|flac|ogg|oga|opus|m4a|aac|wma|aiff?|webm|mp4|mov|mkv)$/i;

/**
 * A sound file's bytes as PCM. The kernel reads WAV; a compressed file is refused by name with what decodes it
 * (the `commandagi music` commands decode through ffmpeg before they come here; a page decodes in the browser).
 */
export function soundOf(path: string, bytes: Uint8Array | null): Pcm {
  if (!bytes) throw new Error(`${path} does not exist beside the song`);
  if (COMPRESSED.test(path) && String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF")
    throw new Error(`${path} is a compressed sound, and this place reads WAV only. On a computer with ffmpeg, \`commandagi music analyze ${path}\` (and compare, render) decodes it; or give a .wav file`);
  try {
    return decodeWav(bytes);
  } catch (e) {
    throw new Error(`${path} is not a WAV file this reads (${e instanceof Error ? e.message : String(e)})`);
  }
}

const noFiles = (what: string, name: string) =>
  new Error(`${what}, and no sound file can be read here. Run it on a computer: commandagi music ${name}`);

/** The song's performance with the sound files it plays, read. */
async function performed(graph: OpGraph, place: SoundPlace): Promise<{ performance: Performance; media: Record<string, Pcm> }> {
  const first = performanceOf(graph);
  const names = mediaOf(first);
  if (!names.length) return { performance: first, media: {} };
  if (!place.sound) throw noFiles(`the song plays sound files (${names.join(", ")})`, `render ${place.name()}.mus.tsx`);
  const media: Record<string, Pcm> = {};
  for (const src of names) media[src] = await place.sound(src);
  // A looping clip repeats over its file's length, which is known now.
  const mediaSeconds = Object.fromEntries(names.map((src) => [src, (media[src]!.channels[0]?.length ?? 0) / media[src]!.sampleRate]));
  return { performance: performanceOf(graph, { mediaSeconds }), media };
}

export interface SongRender {
  rendered: Rendered;
  performance: Performance;
  /** The span rendered, in seconds of the song. */
  from: number;
  to: number | null;
}

/** Render the song (or a span of it). Refuses a render longer than the place allows, with the command that makes it. */
export async function renderSong(graph: OpGraph, options: Partial<RenderAudioOptions>, place: SoundPlace): Promise<SongRender> {
  const { performance: base, media } = await performed(graph, place);
  const performance: Performance = options.lufs === undefined ? base : { ...base, master: { ...base.master, targetLufs: options.lufs } };
  const from = options.from ?? 0;
  const to = options.to ?? null;
  if (to !== null && !(to > from)) throw new Error(`the render ends (to: ${to} s) after it starts (from: ${from} s)`);
  const span = (to ?? performance.duration) - from;
  if (place.renderSeconds !== undefined && span > place.renderSeconds) {
    const command = `commandagi music render ${place.name()}.mus.tsx`;
    throw new Error(
      `this render is ${Math.round(span)} s of music, and one render here is at most ${place.renderSeconds} s. Render a span (from, to: at most ${place.renderSeconds} s apart; the song is ${Math.round(performance.duration)} s), or the whole song on a computer: ${command}`,
    );
  }
  const settings = { sampleRate: options.sampleRate ?? 48000, media, ...(from > 0 ? { from } : {}), ...(to !== null ? { to } : {}), ...(options.stems ? { stems: true } : {}), ...(place.progress ? { progress: (seconds: number, of: number) => place.progress!(seconds, of) } : {}) };
  const asks = asksModel(performance);
  // With the model, the song is rendered twice: the first render keeps what each voice effect hears, the model reads
  // all of it at once, and the second render applies its shares (audio-core separation/model.ts, `twoRenders`).
  let failed: string | null = null;
  const rendered = asks && place.model ? await twoRenders(place.model, (separator) => render(performance, { ...settings, separator }), undefined, place.stemsModel).catch((e: unknown) => ((failed = e instanceof Error ? e.message : String(e)), render(performance, settings))) : render(performance, settings);
  if (asks && (!place.model || failed !== null)) rendered.notes = [...(rendered.notes ?? []), failed !== null ? `the voice was separated by the classical method: the separation model failed (${failed})` : "the voice was separated by the classical method: no separation model runs here (commandagi music render runs it)"];
  return { rendered, performance, from, to };
}

export interface SoundFile {
  name: string;
  bytes: Uint8Array;
}

/** A render as WAV files (the mix, then each stem by its part), and its measured facts. */
export function renderFiles(r: SongRender, options: Partial<RenderAudioOptions>, name: string): { files: SoundFile[]; facts: Record<string, unknown> } {
  const format = options.bitDepth === 16 ? "pcm16" : options.bitDepth === 32 ? "float32" : "pcm24";
  const safe = (id: string) => id.replace(/[^A-Za-z0-9_.-]+/g, "_");
  const files: SoundFile[] = [{ name: `${name}.wav`, bytes: encodeWav(r.rendered, format) }];
  for (const [part, pcm] of Object.entries(r.rendered.stems ?? {})) files.push({ name: `${name}.${safe(part)}.wav`, bytes: encodeWav(pcm, format) });
  const round = (v: number, digits = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** digits) / 10 ** digits : null);
  return {
    files,
    facts: {
      seconds: round((r.rendered.channels[0]?.length ?? 0) / r.rendered.sampleRate, 3),
      songSeconds: round(r.performance.duration, 3),
      ...(r.from > 0 || r.to !== null ? { from: r.from, to: r.to } : {}),
      sampleRate: r.rendered.sampleRate,
      bitDepth: options.bitDepth ?? 24,
      lufs: round(r.rendered.lufs),
      truePeakDb: round(r.rendered.truePeakDb),
      parts: r.performance.parts.map((p) => p.id),
      ...(r.rendered.notes?.length ? { notes: r.rendered.notes } : {}),
    },
  };
}

/** What the song's structure is, with no sound. A song of tracks alone has none: the refusal says what reads it. */
export function describeSong(graph: OpGraph, options: Partial<DescribeOptions> = {}): Description & { text: string } {
  const score = scoreOf(graph);
  if (!score) throw new Error("the song declares no structure (no <section>): there is nothing to describe. Its sound is read by analyze");
  const d = describe(score, options.counterpoint ? { counterpoint: options.counterpoint } : {});
  return { ...d, text: describeText(d) };
}

/** The song's performance: a line for each part, or every note with `full`. */
export function performSong(graph: OpGraph, options: Partial<PerformOptions> = {}): unknown {
  const p = performanceOf(graph);
  if (options.full) return p;
  return {
    duration: p.duration,
    seed: p.seed,
    ...(p.tuningHz ? { tuningHz: p.tuningHz } : {}),
    parts: p.parts.map((part) => ({
      id: part.id,
      name: part.name,
      instrument: part.instrument?.kind ?? null,
      notes: part.notes?.length ?? 0,
      ...(part.notes?.length ? { first: part.notes[0]!.t, last: part.notes[part.notes.length - 1]!.t, lowest: Math.min(...part.notes.map((n) => n.pitch)), highest: Math.max(...part.notes.map((n) => n.pitch)) } : {}),
      ...(part.clips?.length ? { clips: part.clips.map((c) => c.src) } : {}),
      ...(part.effects?.length ? { effects: part.effects.map((e) => e.kind) } : {}),
      ...(part.gainDb !== undefined ? { gainDb: part.gainDb } : {}),
      ...(part.pan !== undefined ? { pan: part.pan } : {}),
      ...(part.place ? { place: part.place } : {}),
      ...(part.sends?.length ? { sends: part.sends } : {}),
      ...(part.out ? { out: part.out } : {}),
      ...(part.mute ? { mute: true } : {}),
    })),
    ...(p.buses?.length ? { buses: p.buses } : {}),
    ...(p.room ? { room: p.room } : {}),
    ...(p.master ? { master: p.master } : {}),
  };
}

/** One side of an analysis or a comparison: a sound file beside the song, or the song's own render. */
async function side(graph: OpGraph, path: string | undefined, place: SoundPlace, what: string): Promise<{ of: string; pcm: Pcm }> {
  if (path === undefined) return { of: "the song's render", pcm: (await renderSong(graph, {}, place)).rendered };
  if (!place.sound) throw noFiles(`${what} reads the sound file ${path}`, `${what} ${path}`);
  return { of: path, pcm: await place.sound(path) };
}

const ARRAYS = ["beats", "onsets", "notes", "chords", "key", "loudness"] as const;

/** The analysis of the song's render, or of a sound file beside it. */
export async function analyzeSound(graph: OpGraph, options: Partial<AnalyzeOptions>, place: SoundPlace): Promise<Analysis & { of: string }> {
  const { of, pcm } = await side(graph, options.sound, place, "analyze");
  return { of, ...analyze(pcm, options.full ? { include: ARRAYS } : {}) };
}

/** Seconds of recording one separation may take where a call must answer soon (a tool, the studio's page): about
 *  12 s of work on one core. A command in a process of its own has no bound. */
export const SEPARATE_SECONDS = 60;

/** A recording's stems as WAV files (`<sound's name>.<stem>.wav`, 24 bit at the recording's rate), and their
 *  facts: each stem's level against the recording. */
export async function separateSound(options: Partial<SeparateOptions> & { sound: string }, place: SoundPlace & { ownProcess?: boolean }): Promise<{ files: SoundFile[]; facts: Record<string, unknown> }> {
  if (!place.sound) throw noFiles(`separate reads the sound file ${options.sound}`, `separate ${options.sound}`);
  const pcm = await place.sound(options.sound);
  const seconds = (pcm.channels[0]?.length ?? 0) / pcm.sampleRate;
  const bound = Math.min(place.renderSeconds ?? SEPARATE_SECONDS, SEPARATE_SECONDS);
  if (!place.ownProcess && seconds > bound)
    throw new Error(`${options.sound} is ${Math.round(seconds)} s of sound, and one separation here is at most ${bound} s. Separate it on a computer, in a process of its own: commandagi music separate ${options.sound}`);
  const wanted = options.stems?.length ? options.stems : [...STEMS];
  const method = options.method ?? "model";
  const stems = await separate(pcm, { stems: wanted, method, ...(place.model ? { model: place.model } : {}), ...(place.stemsModel ? { stemsModel: place.stemsModel } : {}) });
  const name = options.sound.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
  const energy = (p: Pcm) => p.channels.reduce((sum, c) => sum + c.reduce((s, v) => s + v * v, 0), 0);
  const whole = energy(pcm);
  const files: SoundFile[] = [];
  const facts: { stem: Stem; file: string; levelDb: number | null }[] = [];
  for (const stem of wanted) {
    const file = `${name}.${stem}.wav`;
    files.push({ name: file, bytes: encodeWav(stems[stem]!, "pcm24") });
    const e = energy(stems[stem]!);
    facts.push({ stem, file, levelDb: whole > 0 && e > 0 ? Math.round(1000 * Math.log10(e / whole)) / 100 : null });
  }
  const note = method !== "classical" && stems.method === "classical" ? { note: stems.failed ? `the voice was separated by the classical method: the separation model failed (${stems.failed})` : "the voice was separated by the classical method: no separation model runs here (commandagi music separate runs it)" } : {};
  return { files, facts: { sound: options.sound, seconds: Math.round(seconds * 1000) / 1000, sampleRate: pcm.sampleRate, channels: pcm.channels.length, method: stems.method, stems: facts, ...note } };
}

/** The comparison of an attempt (the song's render, or a sound file) with a target sound file, worst rows first. */
export async function compareSounds(graph: OpGraph, options: Partial<CompareOptions> & { target: string }, place: SoundPlace): Promise<Comparison & { target: string; attempt: string; heard: { ear: EarDistance; traits: { target: Traits; attempt: Traits }; width: { target: number; attempt: number } } }> {
  const target = await side(graph, options.target, place, "compare");
  const attempt = await side(graph, options.attempt, place, "compare");
  const c = compare(target.pcm, attempt.pcm, { rows: options.rows ?? 20 });
  // The warp's points are for a program; the table is what an agent reads.
  const { warp: _warp, ...aligned } = c.aligned;
  // What a listener would say (the kernel's ear.ts): the distance with how the two sounds are made, the clicks and
  // the width weighed in, and each sound's width (the side's level over the middle's).
  const targetTraits = traitsOf(target.pcm), attemptTraits = traitsOf(attempt.pcm);
  const width = { target: widthOf(target.pcm).ratio, attempt: widthOf(attempt.pcm).ratio };
  const ear = earOf(c.distance, traitDistance(targetTraits, attemptTraits).distance, { attempt: edgesOf(attempt.pcm).clicks, target: edgesOf(target.pcm).clicks }, width);
  const heard = { ear, traits: { target: targetTraits, attempt: attemptTraits }, width };
  return { target: target.of, attempt: attempt.of, ...c, aligned, heard };
}
