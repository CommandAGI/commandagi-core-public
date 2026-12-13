// Tasks and projects as code (docs/formats.md § tasks and projects in code). Golden write-backs on the shipped
// examples (working/home+user-commandagi+examples/tasks): each edit the tasks app makes rewrites only the text it changes, and the rewritten
// file runs to the edited task (the round trip). A computed field is refused by name and line.
//
// Run:  cd packages/domain/document && node --import tsx --test code/tasks.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import { runCodeSource } from "./runner.js";
import type { CodeRunInput } from "./bounds.js";

const example = (rel: string) => readFileSync(new URL(`../../../../working/home+user-commandagi+examples/tasks/${rel}`, import.meta.url), "utf8");
const run = async (input: CodeRunInput) => runCodeSource(input);
type Doc = Record<string, any>;

async function edit(path: string, text: string, change: (doc: Doc) => void, name = "Example"): Promise<string> {
  const opened = await runCodeDocument<Doc>(path, text, run);
  const doc = structuredClone(opened.doc ?? {}) as Doc;
  change(doc);
  const r = writeBackDocument(opened.format, text, opened, doc, name);
  if (r.kind === "refused") throw new Error(`refused: ${r.reason}`);
  const again = await runCodeDocument<Doc>(path, r.text, run);
  assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited task:\n${r.text}`);
  return r.text;
}
function diff(before: string, after: string): { added: string[]; removed: string[] } {
  const a = before.split("\n"), b = after.split("\n");
  return { added: b.filter((l) => !a.includes(l)), removed: a.filter((l) => !b.includes(l)) };
}

const SHIP = "Tasks/Ship it.task.tsx";

test("a task in code: a status, a moved lane and a new field are one literal each; a subtask is one element", async () => {
  const text = example(SHIP);
  const opened = await runCodeDocument<Doc>(SHIP, text, run);
  assert.equal(opened.format, "task");
  assert.equal(opened.doc!.dueAt, Date.UTC(2026, 9, 20));
  assert.deepEqual(opened.doc!.subtasks, ["Ship it/Draft the notes.task.tsx", "Ship it/Send the invite.task.tsx"]);

  const status = await edit(SHIP, text, (t) => (t.status = "blocked"));
  assert.equal(status, text.replace('status="doing"', 'status="blocked"'), "only the status changed");

  const lane = await edit(SHIP, text, (t) => (t.priority = "urgent"));
  assert.equal(lane, text.replace('priority="high"', 'priority="urgent"'), "a drag across priority lanes");

  const due = await edit(SHIP, text, (t) => (t.dueAt = Date.UTC(2026, 9, 23, 9, 30)));
  assert.equal(due, text.replace('dueAt="2026-10-20"', 'dueAt="2026-10-23T09:30:00Z"'), "a time is written as a UTC time");

  const touched = await edit(SHIP, text, (t) => (t.updatedAt = Date.UTC(2026, 9, 5, 12)));
  assert.deepEqual(diff(text, touched).removed.length, 1);
  assert.ok(touched.includes('readme="Ship it.md" updatedAt="2026-10-05T12:00:00Z">'), "a new field is written at the end of the tag");

  const added = await edit(SHIP, text, (t) => t.subtasks.push("Ship it/Book the room.task.tsx"));
  assert.deepEqual(diff(text, added), { added: ['    <subtask ref="Ship it/Book the room.task.tsx" />'], removed: [] });
  assert.ok(added.indexOf("Book the room") > added.indexOf("Send the invite"), "after the last subtask");

  const dropped = await edit(SHIP, text, (t) => t.subtasks.splice(0, 1));
  assert.deepEqual(diff(text, dropped), { added: [], removed: ['    <subtask ref="Ship it/Draft the notes.task.tsx" />'] });

  const unassigned = await edit(SHIP, text, (t) => (t.assignees = []));
  assert.ok(!unassigned.includes("assignees="), "an emptied list is no attribute");
});

const CUT = "proposals/Cut the bracket.task.tsx";

test("a proposal in code: its sketch and its asks read as the document; approval and decline are the smallest edits", async () => {
  const text = example(CUT);
  const opened = await runCodeDocument<Doc>(CUT, text, run);
  assert.equal(opened.doc!.status, "proposed");
  assert.equal(opened.doc!.sketch, "../worlds/shop/runs/20261010t231637z-ewpa/run.json");
  assert.deepEqual(opened.doc!.asks, [{ world: "../worlds/shop/world.tsx", units: ["cnc-1"], channels: ["gcode"], verbs: ["open", "arm", "run"], hours: 4, note: "cut the bracket outline" }]);

  // Approval (the review's write at the page): the status, and who, when and which grants, at the end of the tag.
  const approved = await edit(CUT, text, (t) => Object.assign(t, { status: "todo", approvedBy: "person:ada", approvedAt: Date.UTC(2026, 9, 10, 23, 5), grants: ["g-0123456789ab"] }));
  const closing = '    updatedAt="2026-10-10T22:01:41.325Z"\n  >';
  assert.equal(
    approved,
    text
      .replace('status="proposed"', 'status="todo"')
      .replace(closing, '    updatedAt="2026-10-10T22:01:41.325Z"\n    approvedBy="person:ada"\n    approvedAt="2026-10-10T23:05:00Z"\n    grants={["g-0123456789ab"]}\n  >'),
    "the status, then who, when and which grants at the end of the tag",
  );

  const declined = await edit(CUT, text, (t) => (t.status = "declined"));
  assert.equal(declined, text.replace('status="proposed"', 'status="declined"'), "a decline is one literal");

  // A later edit of an ask is one attribute (and widens no grant: the grants are separate records the person made).
  const widened = await edit(CUT, text, (t) => (t.asks[0].units = ["cnc-1", "cnc-2"]));
  assert.equal(widened, text.replace('units={["cnc-1"]}', 'units={["cnc-1", "cnc-2"]}'));
});

test("a task in code refuses an edit of what the code computes, by name and line; the rest of it is written", async () => {
  const path = "Tasks/Weekly review.task.tsx";
  const text = example(path);
  const opened = await runCodeDocument<Doc>(path, text, run);
  assert.equal(opened.doc!.dueAt, Date.UTC(2026, 9, 9), "the run computes the date: the next Friday");
  const doc = structuredClone(opened.doc) as Doc;
  doc.dueAt = Date.UTC(2026, 9, 16);
  const r = writeBackDocument("task", text, opened, doc, "Weekly review");
  assert.deepEqual(r, {
    kind: "refused",
    reason: "<task>'s dueAt is computed by `nextFriday(start)` in line 16; change it in the code",
    said: { key: "computedAttribute", values: { what: "<task>", name: "dueAt", expr: "nextFriday(start)", line: 16 } },
  });
  // The demo task's status is its own (a person moves it on its board): the edit is one literal, whatever it said.
  const done = await edit(path, text, (t) => (t.status = "done"));
  assert.equal(done, text.replace(/status="[^"]*"/, 'status="done"'));
});

test("an empty .task.tsx: the first edit writes the whole file, which runs to the task", async () => {
  const opened = await runCodeDocument<Doc>("Tasks/Plan.task.tsx", "", run);
  assert.equal(opened.doc, null, "an empty file declares no task yet (its id is the app's to give)");
  const first = writeBackDocument("task", "", null, { id: "plan", title: "Plan the week", status: "todo", subtasks: ["Plan/Monday.task.tsx"] }, "Plan");
  assert.equal(first.kind, "ok");
  assert.equal(
    first.kind === "ok" && first.text,
    [
      "// Plan: a task in code. The tasks app writes each edit to this file; edit it here as well.",
      "export default () => (",
      '  <task id="plan" title="Plan the week" status="todo">',
      '    <subtask ref="Plan/Monday.task.tsx" />',
      "  </task>",
      ");",
      "",
    ].join("\n"),
  );
});

test("a project in code: a view's grouping is one attribute; a new view is one element", async () => {
  const path = "Launch.project.tsx";
  const text = example(path);
  const grouped = await edit(path, text, (p) => (p.views[0].groupBy = "priority"));
  assert.equal(grouped, text.replace('mode="board" groupBy="status"', 'mode="board" groupBy="priority"'));
  const viewed = await edit(path, text, (p) => p.views.push({ id: "table", name: "Table", mode: "table", groupBy: "status" }));
  assert.deepEqual(diff(text, viewed).added, ['    <view id="table" name="Table" mode="table" groupBy="status" />']);
  const archived = await edit(path, text, (p) => (p.archived = true));
  assert.ok(archived.includes('<project id="launch" name="Launch" glyph="L" archived>'), "a true flag is a bare attribute");
});
