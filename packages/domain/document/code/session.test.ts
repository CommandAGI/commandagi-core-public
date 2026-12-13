// AN OUTSIDE CHANGE IS NEVER TAKEN BACK BY AN EDIT MADE BEFORE IT — the session's invariant when an agent writes the
// file while an edit of the editor waits behind a slow run (Python under Pyodide, a Rust compile). Found by the draw
// journey in Python: a graph dock's layout, committed before the agent's write and written after it, put the agent's
// colour back. The format here is the smallest one with a write-back (`k=v` lines); the file and the run are in memory.
//
// Run:  cd packages/domain/document && node --import tsx --test code/session.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { codeSession, STALE } from "./session.js";

type Doc = Record<string, number>;
const parse = (text: string): Doc => Object.fromEntries(text.split("\n").filter(Boolean).map((l) => [l.split("=")[0]!, Number(l.split("=")[1])]));
const lines = (d: Doc) => Object.entries(d).map(([k, v]) => `${k}=${v}`).join("\n");

function harness() {
  let file = "x=1\ny=1";
  let changed = () => {};
  /** Runs wait for `release` while `slow` is set (a run in flight while the agent writes). */
  let slow = false;
  let release = () => {};
  const refused: string[] = [];
  let shown: Doc | null = null;
  const session = codeSession<Doc>({
    read: async () => file,
    write: async (text) => void (file = text),
    run: async (text) => {
      if (slow) await new Promise<void>((r) => (release = r));
      return parse(text);
    },
    writeBack: (_text, _before, after) => ({ kind: "ok", text: lines(after) }),
    same: (a, b) => lines(a) === lines(b),
    shown: () => shown,
    onOutside: (d) => void (shown = d),
    onRefused: (reason) => void refused.push(reason),
    watchFile: (onChange) => ((changed = onChange), () => {}),
  });
  const agent = (text: string) => {
    file = text;
    changed();
  };
  return { session, refused, file: () => file, agent, slow: (on: boolean) => void (slow = on), release: () => release(), show: (d: Doc) => void (shown = d) };
}

test("an edit made before an agent's write and waiting behind a run is not written over that write", async () => {
  const h = harness();
  h.show(await h.session.open());
  h.session.watch();
  // The editor's edit is written; its run is slow. The agent writes meanwhile; then the view states again what the
  // editor showed before (nothing new as code) and the person makes an edit on that same old view.
  h.slow(true);
  h.session.write({ x: 2, y: 1 });
  await new Promise((r) => setImmediate(r));
  assert.equal(h.file(), "x=2\ny=1");
  h.agent("x=2\ny=5");
  h.session.write({ x: 2, y: 1 });
  h.session.write({ x: 3, y: 1 });
  h.slow(false);
  h.release();
  await h.session.settled();
  assert.equal(h.file(), "x=2\ny=5", "the agent's y stays");
  assert.deepEqual(h.refused, [STALE], "the edit that said something is refused by name; the one that said nothing is dropped");
  // An edit made after the agent's write is written as any edit is.
  h.session.write({ x: 3, y: 5 });
  await h.session.settled();
  assert.equal(h.file(), "x=3\ny=5");
});

// AN EDIT SAID WITHOUT A RUN (docs/code-sandbox.md § an edit of one number): the write takes what was said at once, the
// file's run checks it out of the queue, and a run that disagrees replaces it and stops the saying until one agrees.
test("an edit said without a run is taken at once and checked by the run; a run that disagrees replaces it", async () => {
  let file = "x=1";
  let release = () => {};
  let runs = 0;
  /** What the run declares: the file, or a wrong file while `liar` (what the saying cannot know). */
  let lie = false;
  const differed: Doc[] = [];
  const checked: boolean[] = [];
  const session = codeSession<Doc>({
    read: async () => file,
    write: async (text) => void (file = text),
    run: async (text) => {
      runs++;
      if (runs > 1) await new Promise<void>((r) => (release = r));
      return lie ? { ...parse(text), z: 9 } : parse(text);
    },
    writeBack: (_text, _before, after) => ({ kind: "ok", text: lines(after) }),
    same: (a, b) => lines(a) === lines(b),
    shown: () => null,
    onDiffer: (d) => void differed.push(d),
    speculate: { declared: (_before, text) => parse(text), agrees: (a, b) => lines(a) === lines(b), checked: (ok) => void checked.push(ok) },
  });
  await session.open();
  session.write({ x: 2 });
  session.write({ x: 3 });
  // Both writes are done while the first check's run waits: neither waited for a run.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(file, "x=3");
  assert.deepEqual(session.current()?.declared, { x: 3 });
  assert.equal(runs, 2, "one check runs, of the newest text said then");
  release();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  release();
  await session.settled();
  assert.deepEqual(checked, [true, true]);
  assert.deepEqual(differed, []);
  // A run that disagrees: what it declares is taken and shown.
  lie = true;
  session.write({ x: 4 });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  release();
  await session.settled();
  assert.deepEqual(checked, [true, true, false]);
  assert.deepEqual(session.current()?.declared, { x: 4, z: 9 });
  assert.deepEqual(differed, [{ x: 4, z: 9 }]);
  // Until a run agrees again, the next edit runs in the queue.
  lie = false;
  const before = runs;
  session.write({ x: 5, z: 9 });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  release();
  await session.settled();
  assert.equal(runs, before + 1);
  assert.deepEqual(session.current()?.declared, { x: 5, z: 9 });
});

// THE CHECK AFTER THE BUILD (docs/code-sandbox.md § the check after the build): the check of an edit said without a run
// waits for the edit's own work (`ready`: the 3D editor's exact build), and an edit said while it waits is the one checked.
test("the check of an edit said without a run waits for the edit's build, and a newer edit replaces the text it checks", async () => {
  let file = "x=1";
  const ran: string[] = [];
  let built = () => {};
  const session = codeSession<Doc>({
    read: async () => file,
    write: async (text) => void (file = text),
    run: async (text) => {
      ran.push(text);
      return parse(text);
    },
    writeBack: (_text, _before, after) => ({ kind: "ok", text: lines(after) }),
    same: (a, b) => lines(a) === lines(b),
    shown: () => null,
    speculate: {
      declared: (_before, text) => parse(text),
      agrees: (a, b) => lines(a) === lines(b),
      ready: () => new Promise<void>((r) => (built = r)),
    },
  });
  await session.open();
  ran.length = 0;
  session.write({ x: 2 });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, [], "no check runs while the edit's build runs");
  session.write({ x: 3 });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  built();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, [], "a newer edit was said while it waited: it waits for that one's build");
  built();
  await session.settled();
  assert.deepEqual(ran, ["x=3"], "one check, of the newest text; the older one never ran");
});

// A CHECK STOPPED FOR A NEWER EDIT (docs/code-sandbox.md § the check after the build): a check whose run has begun is
// stopped when a newer edit is said, and the newest text is checked; the stopped run says nothing of the text.
test("a check whose run has begun is stopped by a newer edit, and the newest text is checked", async () => {
  let file = "x=1";
  const ran: string[] = [], stopped: string[] = [];
  const problems: (string | null)[] = [];
  const session = codeSession<Doc>({
    read: async () => file,
    write: async (text) => void (file = text),
    run: (text, opts) => {
      ran.push(text);
      if (!opts?.signal) return Promise.resolve(parse(text));
      return new Promise<Doc>((resolve, reject) => {
        const t = setTimeout(() => resolve(parse(text)), 50);
        opts.signal!.addEventListener("abort", () => {
          clearTimeout(t);
          stopped.push(text);
          reject(Object.assign(new Error("stopped"), { name: "AbortError" }));
        });
      });
    },
    writeBack: (_text, _before, after) => ({ kind: "ok", text: lines(after) }),
    same: (a, b) => lines(a) === lines(b),
    shown: () => null,
    onProblem: (m) => void problems.push(m),
    speculate: { declared: (_before, text) => parse(text), agrees: (a, b) => lines(a) === lines(b) },
  });
  await session.open();
  ran.length = 0;
  session.write({ x: 2 });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, ["x=2"], "the check of x=2 runs");
  session.write({ x: 3 });
  await session.settled();
  assert.deepEqual(stopped, ["x=2"], "x=2's check was stopped");
  assert.deepEqual(ran, ["x=2", "x=3"], "then x=3 was checked");
  assert.ok(!problems.some((m) => m && /stopped/.test(m)), "a stopped run is no problem of the file");
});
