// A trace of a file's numbers shared among workers: the record is the serial one, and the leader keeps to what the page
// asks of it. Fake ports stand where a browser's workers would (Node has no Web Worker); the keep's rules are pure.
// Run:  cd packages/domain/document && node --import tsx --test code/trace.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { probeChanges, probeInParallel, probeNumbers, PROBE_LIMITS, type Snapshot } from "./number-probe.js";
import { traceCoordinator, type CoordinatorSays, type ProbePort, type ProberAnswer } from "./trace-coordinator.js";
import { snapshotOfText, snapshotText } from "./probe-snapshot.js";
import { evicted, NUMBER_TRACES_DATABASE, traceFrom } from "./trace-store.js";
import { backgroundWorkers, traceWorkers } from "./trace.js";

/** A small model of a file: numbers that size elements, one shared, one that changes what is made, one that does nothing. */
const values = Array.from({ length: 41 }, (_, i) => i + 1);
function made(v: readonly number[]): Snapshot | null {
  if (v[7] !== 8) return null;
  return Array.from({ length: 12 }, (_, k) => ({ type: "box", props: { id: `b${k}`, size: v[k]! * 2 + v[20]!, center: [v[k + 12]!, v[30]! * v[31]!, 0], axis: { a: [Math.sin(v[33]! / 40), 0, 1] } } }));
}
const base = made(values)!;
const withoutMs = <T extends { ms: number } | null>(r: T) => (r ? { ...r, ms: 0 } : r);
const serial = probeNumbers(values, base, made, { ...PROBE_LIMITS, now: () => 0 });

test("runs shared out and answered in any order give the record the serial probe gives", async () => {
  assert.ok(serial?.runs);
  let rounds = 0;
  const shuffled = await probeInParallel(values, base, async (moved) => {
    rounds++;
    const out = moved.map(() => null as ReturnType<typeof probeChanges>);
    for (const i of moved.keys()) out[moved.length - 1 - i] = probeChanges(base, made(moved[moved.length - 1 - i]!));
    return out;
  }, PROBE_LIMITS);
  assert.deepEqual(withoutMs(shuffled), withoutMs(serial));
  assert.ok(rounds < serial!.runs / 4, `${rounds} rounds for ${serial!.runs} runs`);
});

/** A port answered when the test says, as a worker holding the file. */
function prober(sent: { port: ProbePort; id: number; values: number[] }[]): ProbePort {
  const port: ProbePort = { onmessage: null, postMessage: (m) => void sent.push({ port, ...m }) };
  return port;
}
const answer = (port: ProbePort, m: ProberAnswer) => port.onmessage!({ data: m });
const settle = () => new Promise((r) => setImmediate(r));

test("the leader gives each worker one run, keeps to its limit, holds while paused, and ends with the serial record", async () => {
  const said: CoordinatorSays[] = [], sent: { port: ProbePort; id: number; values: number[] }[] = [];
  const hear = traceCoordinator((m) => said.push(m), 1);
  const ports = [prober(sent), prober(sent), prober(sent)];
  for (const p of ports) hear({ addProber: p });
  for (const p of ports) answer(p, { opened: { key: "k", numbers: values, made: base } });
  assert.deepEqual(said, [{ key: "k" }], "the page hears the key, and decides");
  hear({ proceed: true });
  await settle();
  assert.equal(sent.length, 1, "one run at the limit of one");
  hear({ paused: true });
  hear({ limit: 3 });
  assert.equal(sent.length, 1, "paused: nothing more is sent");
  hear({ paused: false });
  let most = 0;
  while (!said.some((m) => "trace" in m)) {
    const now = sent.splice(0);
    most = Math.max(most, now.length);
    for (const s of now) answer(s.port, { id: s.id, changes: probeChanges(base, made(s.values)) });
    await settle();
  }
  assert.ok(most <= 3 && most >= 2, `at most the limit of runs at once (${most})`);
  const end = said.find((m) => "trace" in m) as { trace: { key: string; numbers: { ms: number } } };
  assert.equal(end.trace.key, "k");
  assert.deepEqual(withoutMs(end.trace.numbers), withoutMs(serial));
});

test("a file with nothing to trace ends at once", () => {
  const said: CoordinatorSays[] = [], hear = traceCoordinator((m) => said.push(m), 2), p = prober([]);
  hear({ addProber: p });
  answer(p, { opened: null });
  assert.deepEqual(said, [{ trace: null }]);
});

test("about half the processors, at most six, and half of that while nobody waits", () => {
  assert.deepEqual([1, 2, 8, 20, 64].map(traceWorkers), [1, 1, 4, 6, 6]);
  assert.deepEqual([1, 8, 20].map(backgroundWorkers), [1, 2, 3]);
});

test("the keep drops the entries used longest ago, never the new one, and ignores what is not this trace", () => {
  const e = (id: string, usedAt: number, n: number) => ({ id, usedAt, text: "x".repeat(n) });
  assert.deepEqual(evicted([e("old", 1, 50), e("mid", 2, 50), e("new", 0, 50)], 100, "new"), ["old"]);
  assert.deepEqual(evicted([e("a", 1, 10)], 100, "a"), []);
  const good = JSON.stringify({ key: "k", numbers: { runs: 3, ms: 1, shapes: [], sets: {}, moves: {} } });
  assert.equal(traceFrom(good, "k")?.key, "k");
  assert.equal(traceFrom(good, "other"), null);
  assert.equal(traceFrom("{not json", "k"), null);
  assert.equal(traceFrom(JSON.stringify({ key: "k", numbers: {} }), "k"), null);
});

test("a sign-out deletes the database the traces are kept in", async () => {
  const at = "../../../appkit/workbench/page-kernel.js";
  const shell = (await import(at)) as { NUMBER_TRACES_DATABASE: string; clearNumberTraces(scope: unknown): Promise<boolean> };
  assert.equal(shell.NUMBER_TRACES_DATABASE, NUMBER_TRACES_DATABASE);
  const deleted: string[] = [];
  const scope = { indexedDB: { deleteDatabase(name: string) { deleted.push(name); const r: { onsuccess?: () => void } = {}; queueMicrotask(() => r.onsuccess?.()); return r; } } };
  assert.equal(await shell.clearNumberTraces(scope), true);
  assert.deepEqual(deleted, [NUMBER_TRACES_DATABASE]);
});

test("what a run made reads back as it was: what JSON alone would change is kept", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const made: Snapshot = [{ type: "box", props: { a: Number.NaN, b: Infinity, c: -Infinity, d: -0, e: undefined, f: [1, undefined, Number.NaN], g: { h: undefined, i: 2 }, j: "text", k: () => 1 } }];
  const back = snapshotOfText(snapshotText(made))[0]!.props;
  assert.ok(Number.isNaN(back.a));
  assert.equal(back.b, Infinity);
  assert.equal(back.c, -Infinity);
  assert.ok(Object.is(back.d, -0));
  assert.ok("e" in back && back.e === undefined);
  assert.deepEqual(back.f, [1, undefined, Number.NaN]);
  assert.deepEqual(Object.keys(back.g as object), ["h", "i"]);
  assert.equal(back.k, undefined);
  assert.equal(typeof snapshotOfText(snapshotText([{ type: "x", props: { c: cycle } }]))[0]!.props.c, "string");
});
