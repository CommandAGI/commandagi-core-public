// What the studio renders off the page's thread and off the audio thread, in a worker: the stems of the parts it
// freezes, and the song as WAV files. The files are made by the code of the `renderAudio` operation and of
// `commandagi music render` (../../sound.ts: the kernel's offline `render`, with the master chain); here it only
// runs in the worker and reports its progress. Pure: render.worker.ts wraps it, a test drives it directly.
import type { Pcm, Performance, VoiceModel } from "@commandagi/audio-core";
import type { OpGraph } from "@commandagi/document/graph";
import type { RenderAudioOptions } from "../../project";
import { renderFiles, renderSong, type SoundFile } from "../../sound";
// The kinds register themselves when their files load: a bundler must not leave them out.
import "@commandagi/audio-core/instruments";
import "@commandagi/audio-core/effects";
import { StemJob, type FrozenPart } from "./freeze";

export type ToWorker =
  /** Recordings by key, kept for the jobs that follow. */
  | { type: "media"; media: Record<string, Pcm> }
  | { type: "freeze"; job: number; performance: Performance; part: string; sampleRate: number }
  /** The song (its graph, as its code declares it) as WAV files named after `name`. */
  | { type: "render"; job: number; graph: OpGraph; options: Partial<RenderAudioOptions>; name: string }
  /** A freeze that is no longer wanted (the part changed). A render is stopped by ending the worker. */
  | { type: "cancel"; job: number };

export type FromWorker =
  | { type: "frozen"; job: number; part: string; pcm: Pcm; frozen: Omit<FrozenPart, "src"> }
  /** 0..1 of a render's music. */
  | { type: "progress"; job: number; done: number }
  /** The mix, then each stem; and the render's measured facts (seconds, LUFS, true peak, the master's notes). */
  | { type: "rendered"; job: number; files: SoundFile[]; facts: Record<string, unknown> }
  | { type: "error"; job: number; message: string };

/** Frames of a stem between two looks at the messages: half a second. */
const STEP = 24000;

export class RenderJobs {
  private media: Record<string, Pcm> = {};
  private readonly cancelled = new Set<number>();
  private queue: Promise<void> = Promise.resolve();

  /** `pause` lets the messages that wait be taken (a worker: a zero timeout). */
  constructor(
    private readonly post: (message: FromWorker, transfer?: ArrayBufferLike[]) => void,
    private readonly pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
    /** The voice separation model the export reads (render.worker.ts: the page's). None: the voice is classical. */
    private readonly model?: VoiceModel,
  ) {}

  /** Resolves when the message's job has ended. */
  receive(message: ToWorker): Promise<void> {
    if (message.type === "media") {
      this.media = { ...this.media, ...message.media };
      return Promise.resolve();
    }
    if (message.type === "cancel") {
      this.cancelled.add(message.job);
      return Promise.resolve();
    }
    // One job at a time, in the order asked.
    const media = this.media;
    this.queue = this.queue.then(() => (message.type === "freeze" ? this.freeze(message, media) : this.render(message, media))).catch((error: unknown) => this.post({ type: "error", job: message.job, message: error instanceof Error ? error.message : String(error) }));
    return this.queue;
  }

  private async freeze(message: Extract<ToWorker, { type: "freeze" }>, media: Record<string, Pcm>) {
    if (this.cancelled.delete(message.job)) return;
    const job = new StemJob(message.performance, message.part, { sampleRate: message.sampleRate, media });
    while (!job.step(STEP)) {
      await this.pause();
      if (this.cancelled.delete(message.job)) return;
    }
    const { pcm, part } = job.result();
    this.post({ type: "frozen", job: message.job, part: message.part, pcm, frozen: part }, pcm.channels.map((channel) => channel.buffer));
  }

  private async render(message: Extract<ToWorker, { type: "render" }>, media: Record<string, Pcm>) {
    const place = {
      name: () => message.name,
      async sound(path: string) {
        const pcm = media[path];
        if (!pcm) throw new Error(`${path} does not exist beside the song`);
        return pcm;
      },
      progress: (seconds: number, of: number) => this.post({ type: "progress", job: message.job, done: of > 0 ? Math.min(1, seconds / of) : 1 }),
      ...(this.model ? { model: this.model } : {}),
    };
    const { files, facts } = renderFiles(await renderSong(message.graph, message.options, place), message.options, message.name);
    this.post({ type: "rendered", job: message.job, files, facts }, files.map((file) => file.bytes.buffer));
  }
}
