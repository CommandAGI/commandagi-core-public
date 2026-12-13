// The browser under the studio's engine: an AudioContext whose AudioWorklet runs the sound kernel
// (dist-apps/music/engine.js), a worker for the stems and the export (dist-apps/music/render.js), a worker for the
// voice separation model (dist-apps/music/separation.js, its files in music/separation/), and the browser's decoder
// for sound files. Both scripts are files of the app bundle, on the page's own origin as its
// Content-Security-Policy asks. Nothing here makes or shapes sound.
import { DEFAULT_SAMPLE_RATE, type Pcm } from "@commandagi/audio-core";
import type { AudioPort, EngineHost } from "./KernelEngine";
import type { FromWorker } from "./renderJobs";
import { PROCESSOR, type FromProcessor } from "./StudioProcessor";

const file = (name: string): string => {
  const base = (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
  if (typeof base !== "string" || !base) throw new Error("the app bundle is not here");
  return new URL(`music/${name}`, new URL(base.endsWith("/") ? base : `${base}/`, location.href)).href;
};

export function browserHost(): EngineHost {
  let context: AudioContext | null = null;
  let decoder: OfflineAudioContext | null = null;
  return {
    // The offline render's rate, whatever the loudspeaker's is: the studio then plays the samples the render writes
    // (the browser converts them for the device).
    sampleRate: DEFAULT_SAMPLE_RATE,
    async open(receive: (message: FromProcessor) => void): Promise<AudioPort> {
      const ctx = (context = new AudioContext({ sampleRate: DEFAULT_SAMPLE_RATE, latencyHint: "interactive" }));
      await ctx.audioWorklet.addModule(file("engine.js"));
      const node = new AudioWorkletNode(ctx, PROCESSOR, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.port.onmessage = (event: MessageEvent<FromProcessor>) => receive(event.data);
      node.connect(ctx.destination);
      // The model loads while the song does: the audio thread asks it over its own port, off the page's thread.
      const separation = new Worker(file("separation.js"), { type: "module", name: "music separation" });
      const channel = new MessageChannel();
      separation.postMessage({ load: file("separation/") });
      separation.postMessage({ port: channel.port1 }, [channel.port1]);
      node.port.postMessage({ type: "separator", port: channel.port2 }, [channel.port2]);
      return {
        post: (message) => node.port.postMessage(message),
        // A context made before a person's gesture waits: each play and each key asks it to run.
        resume: () => void ctx.resume(),
        outputLatency: () => ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000,
        close() {
          separation.terminate();
          node.disconnect();
          void ctx.close();
        },
      };
    },
    async decode(bytes: ArrayBuffer): Promise<Pcm> {
      // The decoder gives the file at the context's rate, so a file at another rate is converted once, here.
      decoder ??= new OfflineAudioContext(1, 1, DEFAULT_SAMPLE_RATE);
      const buffer = await (context ?? decoder).decodeAudioData(bytes);
      return { sampleRate: buffer.sampleRate, channels: Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice()) };
    },
    worker(receive: (message: FromWorker) => void) {
      const worker = new Worker(file("render.js"), { type: "module", name: "music render" });
      worker.onmessage = (event: MessageEvent<FromWorker>) => receive(event.data);
      return { post: (message) => worker.postMessage(message), end: () => worker.terminate() };
    },
    frames(tick: () => void) {
      let id = requestAnimationFrame(function frame() {
        tick();
        id = requestAnimationFrame(frame);
      });
      return () => cancelAnimationFrame(id);
    },
    now: () => performance.now(),
    later(run: () => void, ms: number) {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
  };
}
