// A thread's attachments file names the files and the connections its members work from (<file ref>, <connection ref>).
// Run:  cd packages/domain/document && node --import tsx --test code/attachments.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DocTree } from "commandagi/src/design/documents";
import { attachmentsVocabulary } from "./attachments.js";

const el = (tag: string, attrs: Record<string, unknown> = {}, children: DocTree[] = []): DocTree => ({ tag, attrs, children });

test("a file and a connection are attached by ref, each once, and written back as they were", () => {
  const tree = el("attachments", {}, [
    el("skill", { ref: "../../skills/review/SKILL.md" }),
    el("file", { ref: "../../boards/Balancer/firmware/main.cpp" }),
    el("file", { ref: "cloud://home/u1/specs/Balancer.md" }),
    el("connection", { ref: "github" }),
    el("connection", { ref: "google/conn_7f3a" }),
  ]);
  const doc = attachmentsVocabulary.fromTree(tree);
  assert.deepEqual(doc.files, [{ ref: "../../boards/Balancer/firmware/main.cpp" }, { ref: "cloud://home/u1/specs/Balancer.md" }]);
  assert.deepEqual(doc.connections, [{ ref: "github" }, { ref: "google/conn_7f3a" }]);
  const back = attachmentsVocabulary.toTree(doc);
  assert.deepEqual(back.children.filter((c) => c.tag === "file" || c.tag === "connection").map((c) => [c.tag, c.attrs.ref]), [
    ["file", "../../boards/Balancer/firmware/main.cpp"],
    ["file", "cloud://home/u1/specs/Balancer.md"],
    ["connection", "github"],
    ["connection", "google/conn_7f3a"],
  ]);
  assert.deepEqual(attachmentsVocabulary.empty?.("attachments"), { skills: [], apps: [], files: [], connections: [], machines: [], derived: [] });
  assert.ok(attachmentsVocabulary.tags.file && attachmentsVocabulary.tags.connection, "the vocabulary lists both tags");
});

test("a connection's ref is an integration's id or <integration>/<connection>; a file is attached once", () => {
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("connection", { ref: "ghp_secret token" })])), /integration's id/);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("connection", { ref: "" })])), /integration's id/);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("file", { ref: "a.md" }), el("file", { ref: "a.md" })])), /two files/);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("file", {})])), /<file> ref/);
});

test("a machine is a unit by its address or an account's machine by its id, each once, and written back as it was", () => {
  const doc = attachmentsVocabulary.fromTree(el("attachments", {}, [el("machine", { ref: "../../worlds/bench/world.tsx#arm" }), el("machine", { id: "emb_7f3a" })]));
  assert.deepEqual(doc.machines, [{ ref: "../../worlds/bench/world.tsx#arm" }, { id: "emb_7f3a" }]);
  assert.deepEqual(attachmentsVocabulary.toTree(doc).children.filter((c) => c.tag === "machine").map((c) => c.attrs), [{ ref: "../../worlds/bench/world.tsx#arm" }, { id: "emb_7f3a" }]);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("machine", { ref: "../../worlds/bench/world.tsx" })])), /unit's address/);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("machine", { ref: "w.tsx#a", id: "e" })])), /one of them/);
  assert.throws(() => attachmentsVocabulary.fromTree(el("attachments", {}, [el("machine", { id: "e" }), el("machine", { id: "e" })])), /two machines/);
});
