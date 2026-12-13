// The page's side of the water worker (./waterJob.ts holds the work): one worker for a terrain layer, started on its
// first ask from the app bundle (dist-apps/3d/water.js). Where the page has no bundle or no Worker (headless, tests), or
// the worker stops, the same `WaterEngine` runs in place; an ask in flight when a worker stops is refused.
import { WaterEngine, askTransfer, type WaterAnswer, type WaterAsk, type WaterRequest as Ask } from "./waterJob";

const bundleBase = () => (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;

export class WaterOffThread {
  private worker: Worker | null = null;
  private inPlace: WaterEngine | null = null;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (a: WaterAnswer) => void; reject: (e: Error) => void }>();

  /** The answer to an ask, or a refusal when the work failed (its message says why). */
  ask(ask: Ask): Promise<WaterAnswer> {
    const id = ++this.seq;
    const full = { ...ask, id } as WaterAsk;
    const engine = this.engine();
    if (engine) return engine.handle(full).then(({ answer }) => answer);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker!.postMessage(full, askTransfer(ask));
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** The in-place engine, or null while a worker serves. */
  private engine(): WaterEngine | null {
    if (this.inPlace) return this.inPlace;
    if (!this.worker) {
      const base = bundleBase();
      if (!base || typeof Worker === "undefined") return (this.inPlace = new WaterEngine());
      const worker = new Worker(`${base}/3d/water.js`, { type: "module", name: "3d water" });
      worker.onmessage = ({ data }: MessageEvent<WaterAnswer>) => {
        const p = this.pending.get(data.id);
        this.pending.delete(data.id);
        p?.resolve(data);
      };
      worker.onerror = (e) => this.stopped(e.message || "the worker stopped");
      worker.onmessageerror = () => this.stopped("an answer could not be read");
      this.worker = worker;
    }
    return null;
  }

  private stopped(why: string): void {
    console.warn("[3d] the water worker stopped; its work runs on the page:", why);
    this.worker?.terminate();
    this.worker = null;
    this.inPlace = new WaterEngine();
    for (const { reject } of this.pending.values()) reject(new Error(why));
    this.pending.clear();
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.inPlace = null;
    for (const { reject } of this.pending.values()) reject(new Error("disposed"));
    this.pending.clear();
  }
}
