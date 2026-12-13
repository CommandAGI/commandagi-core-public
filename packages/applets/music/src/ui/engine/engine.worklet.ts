// The studio's AudioWorklet: the sound kernel on the audio thread (StudioProcessor.ts). An AudioWorklet module is a
// script, so scripts/workbench/bundle.mjs builds this file with the kernel inside to dist-apps/music/engine.js, a
// file of the page's own origin as the Content-Security-Policy asks (a blob: URL is not one it allows).
import { portSeparator } from "./separation";
import { PROCESSOR, StudioProcessor, type ToProcessor } from "./StudioProcessor";

// The AudioWorklet's globals: TypeScript's DOM library does not describe that scope.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class MusicEngine extends AudioWorkletProcessor {
  private readonly engine: StudioProcessor;
  private spare: Float32Array | null = null;

  constructor() {
    super();
    // The separation worker's port comes first (browserHost.ts); a model read goes there off this thread.
    const separation = portSeparator();
    this.engine = new StudioProcessor(sampleRate, (message) => this.port.postMessage(message), Date.now, separation);
    this.port.onmessage = (event: MessageEvent<ToProcessor | { type: "separator"; port: MessagePort }>) => {
      const message = event.data;
      if (message.type === "separator") separation.attach(message.port);
      else this.engine.receive(message);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    if (!left) return true;
    this.engine.process(left, out[1] ?? (this.spare ??= new Float32Array(left.length)));
    return true;
  }
}
registerProcessor(PROCESSOR, MusicEngine);
