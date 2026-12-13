// THE WORKER THAT LEADS A TRACE OF A FILE'S NUMBERS — it replays the probe (`./number-probe.ts` probeInParallel) and hands
// its runs to the workers that hold the file (`./quickjs-worker.ts`), each over a port of its own. The replay is pure
// JavaScript over the runs' answers, so no file runs here. The page (`./trace.ts`) only starts it and steers it.

import { probeInParallel, PROBE_LIMITS, type ProbeChanges, type Snapshot } from "./number-probe.js";
import type { NumberTrace } from "./bounds.js";

/** A port to a worker that holds the file. */
export interface ProbePort {
  onmessage: ((e: { data: ProberAnswer }) => void) | null;
  postMessage(m: { id: number; values: number[] }): void;
}
export type ProberAnswer = { opened: { key: string; numbers: number[]; made: Snapshot } | null } | { failed: string } | { id: number; changes: ProbeChanges };
export type CoordinatorSays = { key: string } | { runs: number } | { trace: NumberTrace | null } | { failed: string };
export type CoordinatorHears = { addProber: ProbePort } | { limit: number } | { paused: boolean } | { proceed: true };

/** How often the page hears the count of runs. */
const SAY_RUNS_EVERY = 16;

export function traceCoordinator(say: (m: CoordinatorSays) => void, startLimit: number) {
  let limit = startLimit, paused = false, numbers: number[] | null = null, made: Snapshot = [], key = "", nextId = 0, done = 0;
  const idle: ProbePort[] = [];
  let busy = 0;
  const waiting: { values: number[]; answer: (c: ProbeChanges) => void }[] = [];
  const asked = new Map<number, { port: ProbePort; answer: (c: ProbeChanges) => void }>();
  const pump = () => {
    while (!paused && busy < limit && waiting.length && idle.length) {
      const job = waiting.shift()!, port = idle.shift()!, id = ++nextId;
      busy++;
      asked.set(id, { port, answer: job.answer });
      port.postMessage({ id, values: job.values });
    }
  };
  const run = () => {
    probeInParallel(numbers!, made, (moved) => Promise.all(moved.map((values) => new Promise<ProbeChanges>((answer) => {
      waiting.push({ values, answer });
      pump();
    }))), PROBE_LIMITS).then(
      (record) => say({ trace: record ? { key, numbers: record } : null }),
      (e) => say({ failed: e instanceof Error ? e.message : String(e) }),
    );
  };
  const hear = (port: ProbePort, m: ProberAnswer) => {
    if ("failed" in m) return numbers ? undefined : say({ failed: m.failed });
    if ("opened" in m) {
      if (!m.opened) return numbers ? undefined : say({ trace: null });
      // Every worker holds the same file; one that reads it otherwise takes no part.
      if (numbers && m.opened.key !== key) return;
      if (!numbers) {
        ({ numbers, made, key } = m.opened);
        say({ key });
      }
      idle.push(port);
      return pump();
    }
    const job = asked.get(m.id);
    if (!job) return;
    asked.delete(m.id);
    busy--;
    idle.push(port);
    job.answer(m.changes);
    if (++done % SAY_RUNS_EVERY === 0) say({ runs: done });
    pump();
  };
  return (m: CoordinatorHears) => {
    if ("addProber" in m) m.addProber.onmessage = (e) => hear(m.addProber, e.data);
    else if ("limit" in m) limit = m.limit;
    else if ("paused" in m) paused = m.paused;
    else return run();
    pump();
  };
}
