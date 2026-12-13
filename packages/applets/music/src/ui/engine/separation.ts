// The voice separation model as the audio thread sees it: a `VoiceModel` (audio-core separation/model.ts) whose
// reads go over a MessagePort to the separation worker (packages/runtime/separation-model/src/worker.js), which runs
// the model off the audio thread. Until a port is given, or while the worker has no model, a read fails, the
// effects' streams answer no share, and `voiceRemove` with the model passes its input through (the state says so).
import { modelSeparator, type Separator, type VoiceModel } from "@commandagi/audio-core";

/** What the studio's state says of the model: whether it answers, and how its reads went. */
export interface SeparationState {
  /** The worker answered a read. */
  ready: boolean;
  reads: number;
  /** Frames that kept the share before theirs: their read came late, or was skipped while one ran. */
  late: number;
  skipped: number;
  /** The longest a read took in the worker, and the longest from ask to answer here, in ms. */
  slowestMs: number;
  slowestRoundMs: number;
  /** The last error the worker gave. */
  failed?: string;
}

interface Port {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

type Answer = { id: number; voice: Float32Array; rest: Float32Array; ms: number } | { id: number; failed: { message: string } };

/** A model over a port, and the separator the renderers are given. `now`: the clock (the audio thread's). */
export function portSeparator(now: () => number = Date.now): { separator: Separator; attach(port: Port): void; state(): SeparationState | null } {
  let port: Port | null = null;
  let next = 0;
  const waiting = new Map<number, { resolve: (out: { voice: Float32Array; rest: Float32Array }) => void; reject: (e: Error) => void; at: number }>();
  const seen = { ready: false, slowestMs: 0, slowestRoundMs: 0, failed: undefined as string | undefined };
  const model: VoiceModel = (magnitudes, frames) =>
    new Promise((resolve, reject) => {
      if (!port) return reject(new Error("no separation worker"));
      const id = next++;
      waiting.set(id, { resolve, reject, at: now() });
      port.postMessage({ id, x: magnitudes, frames }, [magnitudes.buffer]);
    });
  const separator = modelSeparator(model);
  return {
    separator,
    attach(p) {
      port = p;
      p.onmessage = (event: MessageEvent<Answer>) => {
        const answer = event.data;
        const ask = waiting.get(answer.id);
        if (!ask) return;
        waiting.delete(answer.id);
        if ("failed" in answer) {
          seen.failed = answer.failed.message;
          return ask.reject(new Error(answer.failed.message));
        }
        seen.ready = true;
        seen.slowestMs = Math.max(seen.slowestMs, answer.ms);
        seen.slowestRoundMs = Math.max(seen.slowestRoundMs, now() - ask.at);
        ask.resolve(answer);
      };
    },
    state() {
      const c = separator.counts;
      if (!port || c.reads === 0) return null;
      return { ready: seen.ready, reads: c.reads, late: c.late, skipped: c.skipped, slowestMs: Math.round(seen.slowestMs), slowestRoundMs: Math.round(seen.slowestRoundMs), ...(seen.failed ? { failed: seen.failed } : {}) };
    },
  };
}
