// THE "PENDING" PROTOCOL OF THE GROUND DOORS — one implementation, held by the local host and the api worker.
//
// A request with `PENDING_HEADER: ok` can wait. The door starts the file's one fetch (by `<source>/<key>`), gives it
// `PENDING_ANSWER_MS`, and if it has not settled answers 202 with `PENDING_HEADER: fetching`, `Retry-After` and no cache.
// The fetch goes on; the viewer asks again (./groundConnections `groundFetch`) and holds no connection meanwhile. A slow
// photo (EOX, 30 to 50 s) once held one of a plain-http origin's six connections, and the building tiles behind it
// waited minutes (Hong Kong, 2026-11-07). An answer that settles is kept `PENDING_KEPT_MS` for the next ask, a failure
// too: it is answered once, not fetched again at once.
//
// Pure: no DOM, no network. The clock is `setTimeout`, which a Worker and Node both have.

/** The header a request says it can wait with, and a 202's value for a fetch that is going on. */
export const PENDING_HEADER = "x-ground-pending";
export const PENDING_ANSWER_MS = 250;
export const PENDING_KEPT_MS = 60_000;

interface Job<T> {
  settled: { value: T } | null;
  done: Promise<T>;
}

export interface PendingAsk<T> {
  /** The settled answer, or null while the fetch is still coming. */
  answer: T | null;
  /** The fetch itself: a Worker holds it with `waitUntil` so that the isolate lives to finish it. */
  done: Promise<T>;
}

const unref = (t: unknown) => (t as { unref?: () => void }).unref?.();

export class PendingAnswers<T extends object> {
  private jobs = new Map<string, Job<T>>();
  private answerMs: number;
  private keptMs: number;

  constructor(options: { answerMs?: number; keptMs?: number } = {}) {
    this.answerMs = options.answerMs ?? PENDING_ANSWER_MS;
    this.keptMs = options.keptMs ?? PENDING_KEPT_MS;
  }

  /** Start the fetch of `id` once (however often it is asked), then wait for it at most `answerMs`. */
  async ask(id: string, start: () => Promise<T>): Promise<PendingAsk<T>> {
    let job = this.jobs.get(id);
    if (!job) {
      const made: Job<T> = { settled: null, done: undefined as unknown as Promise<T> };
      made.done = start().then((value) => {
        made.settled = { value };
        unref(setTimeout(() => this.jobs.get(id) === made && this.jobs.delete(id), this.keptMs));
        return value;
      });
      // A fetch that throws is the caller's to answer: it is dropped here, not left as an unhandled rejection.
      made.done.catch(() => this.jobs.get(id) === made && this.jobs.delete(id));
      this.jobs.set(id, (job = made));
    }
    const kept = job;
    let answer: T | null = null;
    if (kept.settled) answer = kept.settled.value;
    else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), this.answerMs)));
      unref(timer);
      answer = await Promise.race([kept.done, late]);
      clearTimeout(timer);
    }
    if (answer !== null && this.jobs.get(id) === kept) this.jobs.delete(id);
    return { answer, done: kept.done };
  }
}

/** The 202 a door answers while a file is coming: `how` names the work (`fetching` upstream, `filling` at the platform). */
export function pendingAnswer(id: string, how: "fetching" | "filling" = "fetching"): { status: 202; body: string; headers: Record<string, string> } {
  return {
    status: 202,
    body: JSON.stringify({ pending: id }),
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "1", [PENDING_HEADER]: how },
  };
}
