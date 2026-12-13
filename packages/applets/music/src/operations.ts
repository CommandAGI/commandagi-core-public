/**
 * THE MUSIC STUDIO'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md).
 *
 * What each one takes is a TypeScript type in `project.ts` (`QuantizeOptions`, `TransposeOptions`, `PictureOptions`,
 * `MidiExportOptions`, `RenderAudioOptions`, `DescribeOptions`, `PerformOptions`, `AnalyzeOptions`, `CompareOptions`,
 * `ReconstructOptions`, `SeparateOptions`,
 * `NoteToolOptions`, `ArrangeToolOptions`); its JSON Schema is generated from that type
 * (`operations.schemas.json`, scripts/workbench/schemas.mjs). The op panels, the two options strips, the palette and
 * the agent's `music_<operation>` tools (tools.ts) all read it.
 *
 * Pure: no React. The editor runs an operation on its song (one step of its history; an export is written beside the
 * song); the api Worker runs it on the song it loaded from the code (an edit is written back into the code; an export
 * is its reply).
 *
 * The sound operations (`renderAudio`, `describe`, `perform`, `analyze`, `compare`, `separate`, `reconstruct`) run `./sound.ts`
 * and `./reconstruct-song.ts`, which the `commandagi music` commands run too (docs/music.md § the commands). A place
 * that bounds its work says so (`renderSeconds`), and a longer render is refused with the command that makes it. A
 * reconstruction runs only in a process of its own (`ownProcess`): everywhere else it is refused with its command.
 */
import { defineOperation, defineTool, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type Params, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import type { OpGraph } from "@commandagi/document/graph";
import type { Pcm } from "@commandagi/audio-core/performance";
import type { StemsModel, VoiceModel } from "@commandagi/audio-core/separation";
import schemas from "./operations.schemas.json";
import { encodeMidi } from "./midi";
import { decodeMusic } from "./song-model";
import {
  GRID_BEATS,
  clipParams,
  quantizeNotes,
  transposeNotes,
  type ArrangeToolOptions,
  type MidiExportOptions,
  type AnalyzeOptions,
  type CompareOptions,
  type DescribeOptions,
  type MusicFile,
  type NoteToolOptions,
  type PerformOptions,
  type PictureOptions,
  type QuantizeOptions,
  type ReconstructOptions,
  type SeparateOptions,
  type RenderAudioOptions,
  type TransposeOptions,
} from "./project";
import { reconstructSong, stemsOf } from "./reconstruct-song";
import { analyzeSound, compareSounds, describeSong, performSong, renderFiles, renderSong, separateSound } from "./sound";
import en from "../messages/en/editors.music.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.music";

/** What a music operation needs from where it runs: the editor's song and history, or the Worker's loaded song. */
export interface MusicOperationContext {
  /** The song now. */
  graph(): OpGraph;
  /** Take an edited song: one step of the editor's history; the Worker writes it into the code. */
  edit(next: OpGraph): void;
  /** The song's name: an exported file is named after it. */
  name(): string;
  /**
   * The song's picture (`drawSongPicture`, picture.ts) as a PNG, from the canvas at hand: the editor's own; the
   * Worker has none, so music-eval draws it.
   */
  picture(options: PictureOptions): Promise<{ png: Uint8Array; width: number; height: number }>;
  /** Hand a made file over: the editor writes it beside the song, the Worker returns it. */
  deliver(file: MusicFile): unknown;
  /** A sound file beside the song as PCM (a clip's, a sampler's, one to analyze or compare). Absent: none is read here. */
  sound?(path: string): Promise<Pcm>;
  /** Seconds of music one render may make where this runs. Absent: no bound. */
  renderSeconds?: number;
  /** The call is a command in a process of its own (`commandagi music`): work of minutes may run here. */
  ownProcess?: boolean;
  /** The voice separation model, where one runs (`commandagi music`): `separate`, `voiceRemove`, `voiceIsolate`. */
  model?: VoiceModel;
  /** The four-stem model, where one runs (`commandagi music`): `separate` and `reconstruct`. */
  stemsModel?: StemsModel;
  /** The recordings of the kernel's sample sets that are at hand here, each under its address (`commandagi music`:
   *  the instruments folder): a reconstruction may then play a part on a sampled instrument. */
  sampleSets?(): Promise<Record<string, Pcm>>;
}

export type MusicOperation = Operation<Params, MusicOperationContext, unknown>;

const group = `${ROOT}.musicEditor.groups.edit`;
const file = `${ROOT}.musicEditor.groups.file`;
const options = (name: string) => rootSchema(OPTIONS, name);

function op<P extends object>(o: Omit<Operation<P, MusicOperationContext, unknown>, "label">): MusicOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as MusicOperation;
}

/** The MIDI clip a note edit acts on, or why there is none. */
function midiClip(ctx: MusicOperationContext, clip: string): OpGraph {
  const g = ctx.graph();
  if (!clipParams(g, clip)) throw new Error(`${clip} is not a MIDI clip of this song`);
  return g;
}

/** A note edit's result: the clip and how many notes changed. */
function noteEdit(ctx: MusicOperationContext, clip: string, before: OpGraph, after: OpGraph) {
  const was = new Map((clipParams(before, clip)?.notes ?? []).map((n) => [n.id, n]));
  const changed = (clipParams(after, clip)?.notes ?? []).filter((n) => was.get(n.id)?.start !== n.start || was.get(n.id)?.pitch !== n.pitch).length;
  if (after !== before) ctx.edit(after);
  return { clip, changed };
}

export const MUSIC_OPERATIONS: readonly MusicOperation[] = [
  op<QuantizeOptions>({
    id: "quantize",
    icon: "Grid3x3",
    group,
    params: options("QuantizeOptions"),
    run: (p, ctx) => {
      const g = midiClip(ctx, p.clip);
      return noteEdit(ctx, p.clip, g, quantizeNotes(g, p.clip, GRID_BEATS[p.grid], p.notes, p.strength));
    },
  }),
  op<TransposeOptions>({
    id: "transpose",
    icon: "ArrowUpDown",
    group,
    params: options("TransposeOptions"),
    run: (p, ctx) => {
      const g = midiClip(ctx, p.clip);
      return noteEdit(ctx, p.clip, g, transposeNotes(g, p.clip, p.semitones, p.notes));
    },
  }),
  op<MidiExportOptions>({
    id: "exportMidi",
    icon: "FileMusic",
    group: file,
    readOnly: true,
    params: options("MidiExportOptions"),
    run: (p, ctx) => {
      const model = decodeMusic(ctx.graph());
      return ctx.deliver({ name: `${ctx.name()}.mid`, contentType: "audio/midi", bytes: encodeMidi(model, p), tracks: model.tracks.length });
    },
  }),
  op<PictureOptions>({
    id: "renderPicture",
    icon: "Image",
    group: file,
    readOnly: true,
    params: options("PictureOptions"),
    run: async (p, ctx) => {
      const { png, width, height } = await ctx.picture(p);
      return ctx.deliver({ name: `${ctx.name()}.png`, contentType: "image/png", bytes: png, tracks: decodeMusic(ctx.graph()).tracks.length, width, height });
    },
  }),
  op<RenderAudioOptions>({
    id: "renderAudio",
    icon: "AudioLines",
    group: file,
    readOnly: true,
    params: options("RenderAudioOptions"),
    run: async (p, ctx) => {
      const { files, facts } = renderFiles(await renderSong(ctx.graph(), p, ctx), p, ctx.name());
      const made = files.map((f) => ({ file: f.name, ...(ctx.deliver({ name: f.name, contentType: "audio/wav", bytes: f.bytes, tracks: (facts.parts as string[]).length }) as object) }));
      return { ...made[0], ...facts, ...(made.length > 1 ? { stems: made.slice(1) } : {}) };
    },
  }),
  op<DescribeOptions>({
    id: "describe",
    icon: "ListTree",
    group: file,
    readOnly: true,
    params: options("DescribeOptions"),
    run: (p, ctx) => describeSong(ctx.graph(), p),
  }),
  op<PerformOptions>({
    id: "perform",
    icon: "ListMusic",
    group: file,
    readOnly: true,
    params: options("PerformOptions"),
    run: (p, ctx) => performSong(ctx.graph(), p),
  }),
  op<AnalyzeOptions>({
    id: "analyze",
    icon: "AudioWaveform",
    group: file,
    readOnly: true,
    params: options("AnalyzeOptions"),
    run: (p, ctx) => analyzeSound(ctx.graph(), p, ctx),
  }),
  op<CompareOptions>({
    id: "compare",
    icon: "GitCompare",
    group: file,
    readOnly: true,
    params: options("CompareOptions"),
    run: (p, ctx) => compareSounds(ctx.graph(), p, ctx),
  }),
  op<SeparateOptions>({
    id: "separate",
    icon: "Split",
    group: file,
    readOnly: true,
    params: options("SeparateOptions"),
    run: async (p, ctx) => {
      const { files, facts } = await separateSound(p, ctx);
      for (const f of files) ctx.deliver({ name: f.name, contentType: "audio/wav", bytes: f.bytes, tracks: decodeMusic(ctx.graph()).tracks.length });
      return facts;
    },
  }),
  op<ReconstructOptions>({
    id: "reconstruct",
    icon: "AudioLines",
    group: file,
    readOnly: true,
    params: options("ReconstructOptions"),
    run: async (p, ctx) => {
      // A reconstruction renders, compares and refits the recording many times: it takes longer than the recording
      // lasts (35 s of sound: 45 s, and 17 s for each pass after). A tool call, a request and a page must answer sooner.
      if (!ctx.ownProcess)
        throw new Error(`a reconstruction takes longer than its recording lasts, and a call here must answer sooner. Run it on a computer, in a process of its own: commandagi music reconstruct ${p.sound}`);
      if (!ctx.sound) throw new Error(`reconstruct reads the sound file ${p.sound}, and no sound file can be read here. Run it on a computer: commandagi music reconstruct ${p.sound}`);
      const name = p.out ?? p.sound.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
      const pcm = await ctx.sound(p.sound);
      const stems = ctx.stemsModel ? await stemsOf(pcm, p.stemsFrom ? await ctx.sound(p.stemsFrom) : pcm, ctx.stemsModel, p.stemsFrom ?? p.sound) : null;
      const samples = ctx.sampleSets ? await ctx.sampleSets() : undefined;
      const { files, answer } = reconstructSong(pcm, name, p, stems?.stems, samples && Object.keys(samples).length ? samples : undefined);
      if (stems) answer.stems = stems.facts;
      for (const f of files) ctx.deliver({ name: f.name, contentType: f.contentType, bytes: f.bytes, tracks: (answer.tracks as unknown[]).length });
      return answer;
    },
  }),
];

export const musicOperation = (id: string): MusicOperation | undefined => MUSIC_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a music operation: `music_<id> { fileId, …its params }`. */
export const MUSIC_AGENT: AgentSurface = {
  prefix: "music",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the song's code (.mus.tsx)" } },
    required: ["fileId"],
  },
};

/** The piano roll's note tool: its options are settings.json keys `music.tools.note.<option>`. */
export const NOTE_TOOL = defineTool<NoteToolOptions>({
  app: "music",
  id: "note",
  label: `${ROOT}.tools.note.label`,
  icon: "Pencil",
  options: options("NoteToolOptions"),
});

/** The arrangement's tool: its options are settings.json keys `music.tools.arrange.<option>`. */
export const ARRANGE_TOOL = defineTool<ArrangeToolOptions>({
  app: "music",
  id: "arrange",
  label: `${ROOT}.tools.arrange.label`,
  icon: "Rows3",
  options: options("ArrangeToolOptions"),
});

export const MUSIC_TOOLS = [NOTE_TOOL, ARRANGE_TOOL];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: MUSIC_OPERATIONS, tools: MUSIC_TOOLS, agent: MUSIC_AGENT };
