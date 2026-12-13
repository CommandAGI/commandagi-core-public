// AN EDIT OF A VALUE THE FILE COMPUTES, THROUGH THE FILE HELD OPEN (docs/code-sandbox.md § an edit of a value the file
// computes). CommandAGI-Router-001 makes almost every part by its own helpers (`box`, `cyl`, `drilled`), each called many
// times, so the write-back refuses an edit of almost any of its numbers ("a loop: an edit to one of them would change all
// of them"; 532 of 608 inspector edits of one number). The inspector now hands such an edit to the code session: the
// file held open (`elementSession`, the code the sandbox runs) finds the number that moves the value, the edit is
// written there, and a step checks its whole effect. The file is then run again here: it declares the edited value and
// nothing else changed. A value whose number moves other values too is refused, naming that number and the values it
// moves, and offered.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/computed-edit.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileImport, compileNumbered, gatherImports, runCodeSource } from "@commandagi/document/code/runner";
import { elementSession, type CodeFactory, type ElementSession } from "@commandagi/document/code/declare";
import type { FileNumber } from "@commandagi/document/code/file-numbers";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { createDocumentStore } from "../store/document";
import { openDeclared } from "./data-files";
import { codeDocument } from "./code-document";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const ROUTER = path.join(REPO, "working/home+org-commandagi+hardware/CommandAGI-Router-001/cad/Router.3d.tsx");
const factory = (js: string) => new Function("require", "module", "exports", "console", js) as CodeFactory;

async function opened(text: string) {
  const read = async (p: string) => {
    try {
      return new Uint8Array(readFileSync(path.join(path.dirname(ROUTER), p)));
    } catch {
      return null;
    }
  };
  const files = await gatherImports("Router.3d.tsx", text, async (p) => {
    const b = await read(p);
    return b && new TextDecoder().decode(b);
  });
  const graph = runCodeSource({ path: "Router.3d.tsx", source: text, inputs: {}, files }).graph;
  return { files, read, graph, doc: await openDeclared(graph, read) };
}

/** The editor's doors over the Router, its file held open by the same code the page's sandbox runs. */
async function router() {
  const original = readFileSync(ROUTER, "utf8");
  const o = await opened(original);
  const store = createDocumentStore();
  store.setState({ doc: structuredClone(o.doc), past: [], future: [], lastTag: null });
  const imports = Object.fromEntries(Object.entries(o.files).map(([p, t]) => {
    const c = compileImport(p, t);
    return [p, "js" in c ? factory(c.js) : c];
  }));
  let text = original;
  let session: ElementSession | null = null;
  const refusals: string[] = [];
  const solved: { solved: boolean; runs: number; ms: number }[] = [];
  const code = codeDocument({
    fileName: "Router.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t) => runCodeSource({ path: "Router.3d.tsx", source: t, inputs: {}, files: o.files }).graph,
    elements: {
      open: async (t) => {
        const compiled = compileNumbered("Router.3d.tsx", t);
        session = elementSession({ path: "Router.3d.tsx", source: t, inputs: {}, files: o.files }, factory(compiled.js), imports);
        return session ? { numbers: compiled.numbers as FileNumber[] } : null;
      },
      step: async (base, moved) => (session ? { step: session.step(base, moved) } : null),
      values: async (target, runs) => session?.values(target, runs) ?? null,
    },
    solvedComputed: (s) => solved.push(s),
    readFile: o.read,
    codeRun: async () => {
      throw new Error("the router has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason) => refusals.push(reason),
    failed: (message) => message && assert.fail(message),
  });
  await code.open();
  store.setState({ codeSource: { undecided: code.undecided, staleEdit: code.staleEdit, refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
  // The worker that held the file is gone (a run past its bound, a failure): its sessions with it.
  const lose = () => void (session = null);
  return { o, store, code, text: () => text, original, refusals, solved, lose };
}

const changedLines = (a: string, b: string) => b.split("\n").flatMap((l, i) => (l !== a.split("\n")[i] ? [i + 1] : []));
const featuresChanged = (a: ThreeDDocument, b: ThreeDDocument) =>
  [...new Set([...Object.keys(a.features), ...Object.keys(b.features)])].filter((id) => JSON.stringify(a.features[id]) !== JSON.stringify(b.features[id]));

test("an inspector's edit of a number the Router computes in a helper called many times is written into the number that moves it", async () => {
  const r = await router();
  try {
    // The Z nut's tapped holes' depth: made by `drilled(…)` (line 472), called for every tapped part of the machine.
    const id = "z-nut-tapped";
    const f = r.o.doc.features[id] as Feature & { depth?: number };
    assert.equal(typeof f.depth, "number", `${id} has a depth`);
    const was = f.depth!;
    for (const [i, now] of [was + 1, was + 2.5].entries()) {
      const before = r.text();
      r.store.getState().updateFeature(id, { depth: now } as Partial<Feature>);
      assert.equal(r.store.getState().codeBlocked, null, "the inspector takes the edit and hands it to the code session");
      await r.code.flush();
      assert.deepEqual(r.refusals, [], "not refused");
      assert.equal(changedLines(before, r.text()).length, 1, `edit ${i + 1}: one line of the file changed`);
      const again = await opened(r.text());
      assert.equal((again.doc.features[id] as { depth?: number }).depth, now, `edit ${i + 1}: the file declares the edited depth`);
      assert.deepEqual(featuresChanged(r.o.doc, again.doc).filter((x) => x !== id), [], `edit ${i + 1}: nothing else changed`);
    }
    assert.ok(r.solved.every((s) => s.solved), JSON.stringify(r.solved));
    // The second edit of the same value reuses the number the first one found.
    assert.ok(r.solved[1]!.runs < r.solved[0]!.runs, JSON.stringify(r.solved));
  } finally {
    r.store.dispose();
  }
});

// Found in the browser (2026-11-23): the value trace's worker replaced under load lost the file it held; the numbers
// that move a value were kept from the first edit, so the next edits read no values and only stepped, and each step
// answered null: refused, one after another, until the page was opened again.
test("an edit of a computed value after the held file was lost opens it again and is written", async () => {
  const r = await router();
  try {
    const id = "z-nut-tapped";
    const was = (r.o.doc.features[id] as Feature & { depth?: number }).depth!;
    r.store.getState().updateFeature(id, { depth: was + 1 } as Partial<Feature>);
    await r.code.flush();
    r.lose();
    r.store.getState().updateFeature(id, { depth: was + 2 } as Partial<Feature>);
    await r.code.flush();
    assert.deepEqual(r.refusals, [], "not refused");
    assert.ok(r.solved.every((s) => s.solved), JSON.stringify(r.solved));
    assert.equal((await opened(r.text())).doc.features[id] && ((await opened(r.text())).doc.features[id] as { depth?: number }).depth, was + 2);
  } finally {
    r.store.dispose();
  }
});

test("a value whose number changes more than it is refused, naming that number", async () => {
  const r = await router();
  try {
    // The left side rail's X: the `d.xr` that places it (line 60) also changes how many holes the rails have.
    const id = "side-rail-left";
    const f = r.o.doc.features[id] as Feature & { center?: number[] };
    const center = f.center!.slice();
    center[0] = center[0]! - 10;
    r.store.getState().updateFeature(id, { center } as Partial<Feature>);
    await r.code.flush();
    assert.equal(r.text(), r.original, "nothing is written");
    assert.equal(r.refusals.length, 1);
    // Either no number makes it alone, or one does and moves other values too: then the person is asked, naming them.
    assert.match(r.refusals[0]!, /is computed from the [\d.-]+ in line \d+(, (which changes other values too \(\d+\)|and changing it changes what the file makes); change it in the code|\. Changing it also changes \d+ other values: .+\. Change all of them\?)$/);
  } finally {
    r.store.dispose();
  }
});

// THE OFFERS (docs/code-sandbox.md § an edit of a value the file computes): a value whose only number moves other values
// too is offered at that number, naming each value that follows; a value no number moves is offered as a number of its
// own. Each offer, taken, writes the file, and a run of it declares the edited value (and the followers moved).
const OFFERS = `const W = 40;
const K = Math.SQRT2;
export default () => (
  <part name="Offers">
    <box id="a" name="a" center={[0, 0, 5]} size={[W * K, 20, 10]} operation="new" />
    <box id="b" name="b" center={[100, 0, 5]} size={[W, 20, 10]} operation="new" />
    <cylinder id="c" name="c" center={[200, 0, 5]} axis={[0, 0, 1]} radius={Math.PI} height={10} operation="new" />
  </part>
);
`;

async function offers() {
  let text = OFFERS;
  const path_ = "Offers.3d.tsx";
  const run = (t: string) => runCodeSource({ path: path_, source: t, inputs: {} }).graph;
  const read = async () => null;
  const doc0 = await openDeclared(run(text), read);
  const store = createDocumentStore();
  store.setState({ doc: structuredClone(doc0), past: [], future: [], lastTag: null });
  let session: ElementSession | null = null;
  const refusals: { reason: string; offer?: { choice: { kind: string; parts: string[] }; how: string; next: ThreeDDocument } }[] = [];
  const code = codeDocument({
    fileName: path_,
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t) => run(t),
    elements: {
      open: async (t) => {
        const compiled = compileNumbered(path_, t);
        session = elementSession({ path: path_, source: t, inputs: {} }, factory(compiled.js));
        return session ? { numbers: compiled.numbers as FileNumber[] } : null;
      },
      step: async (base, moved) => (session ? { step: session.step(base, moved) } : null),
      values: async (target, runs) => session?.values(target, runs) ?? null,
    },
    readFile: read,
    codeRun: async () => {
      throw new Error("no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason, offer) => void refusals.push({ reason, ...(offer ? { offer } : {}) }),
    failed: (message) => message && assert.fail(message),
  });
  await code.open();
  store.setState({ codeSource: { undecided: code.undecided, staleEdit: code.staleEdit, refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
  return { store, code, text: () => text, run, refusals, read };
}

test("a computed value whose number moves others is offered there, naming them; taken, the file moves them all", async () => {
  const r = await offers();
  try {
    const size = (r.store.getState().doc.features.a as unknown as { size: number[] }).size.slice();
    const was = size[0]!;
    size[0] = was + 10;
    r.store.getState().updateFeature("a", { size } as Partial<Feature>);
    await r.code.flush();
    assert.equal(r.text(), OFFERS, "nothing is written before the person chooses");
    assert.equal(r.refusals.length, 1);
    const [{ reason, offer }] = r.refusals as [(typeof r.refusals)[number]];
    assert.match(reason, /computed from the 40 in line 1\. Changing it also changes 1 other values: b size x\. Change all of them\?$/);
    assert.deepEqual(offer?.choice, { kind: "changeAll", parts: ["b size x"] });
    // The person takes it: the same edit, confirmed.
    r.code.confirm(offer!.next, offer!.how as "follow");
    r.store.getState().commitDoc(offer!.next);
    await r.code.flush();
    assert.equal(r.refusals.length, 1, "taken, not refused again");
    assert.match(r.text(), /^const W = 47\.07\d*;/);
    const doc = await openDeclared(r.run(r.text()), r.read);
    assert.ok(Math.abs((doc.features.a as unknown as { size: number[] }).size[0]! - (was + 10)) < 1e-9, "a has the edited size");
    assert.ok(Math.abs((doc.features.b as unknown as { size: number[] }).size[0]! - (was + 10) / Math.SQRT2) < 1e-9, "b followed it");
  } finally {
    r.store.dispose();
  }
});

test("a computed value no number moves is offered as a number of its own; taken, the file holds that number", async () => {
  const r = await offers();
  try {
    r.store.getState().updateFeature("c", { radius: 3.5 } as Partial<Feature>);
    await r.code.flush();
    assert.equal(r.text(), OFFERS, "nothing is written before the person chooses");
    assert.equal(r.refusals.length, 1);
    const [{ reason, offer }] = r.refusals as [(typeof r.refusals)[number]];
    assert.match(reason, /no number of the file moves it\. Write it as a number of its own\?$/);
    assert.equal(offer?.choice.kind, "literal");
    r.code.confirm(offer!.next, offer!.how as "literal");
    r.store.getState().commitDoc(offer!.next);
    await r.code.flush();
    assert.equal(r.refusals.length, 1, "taken, not refused again");
    assert.match(r.text(), /radius=\{3\.5\}/);
    const doc = await openDeclared(r.run(r.text()), r.read);
    assert.equal((doc.features.c as unknown as { radius: number }).radius, 3.5);
  } finally {
    r.store.dispose();
  }
});
