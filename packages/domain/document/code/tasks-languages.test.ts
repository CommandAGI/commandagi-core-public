// TASKS AND PROJECTS IN PYTHON AND IN RUST, EDITED AS THE TASKS APP EDITS THEM — golden rewrites of the shipped twins
// (working/home+user-commandagi+examples/tasks/code: `Order pumps.task.*`, `Launch.project.*`) through the one write-back the TSX uses
// (`writeBackDocument`, the declared document carrying its language and its run's map). Each case runs the file as the
// sandbox does (Pyodide; the local host's Rust compile), edits the document, writes it back in the file's language,
// and checks the new text is the old one with the smallest change and that it runs to the edited document (the round
// trip). The refusal is the named case: a computed field.
//
// Run:  cd packages/domain/document && node --import tsx --test code/tasks-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const LANGUAGES = [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];

for (const { lang, skip: noToolchain } of LANGUAGES) {
  // A twin by its name and kind (`Launch.project.`): its file is that in this language.
  const twin = (stem: string) => {
    const name = stem.replace(/\.$/, "");
    const path = repo(`working/home+user-commandagi+examples/tasks/code/${name}.${lang}`);
    const skip = noToolchain || (!existsSync(path) && `${name}.${lang} is not written yet`);
    return { skip, text: skip ? "" : readFileSync(path, "utf8") };
  };
  const written = async (path: string, text: string, change: (d: Doc) => void): Promise<string> => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.language, lang);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, text, opened, doc, "Example");
    if (r.kind !== "ok") assert.fail(r.reason);
    const again = await runCodeDocument<Doc>(path, r.text, run);
    assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const lines = (text: string) => text.split("\n");
  const diff = (before: string, after: string) => ({
    added: lines(after).filter((l) => !lines(before).includes(l)),
    removed: lines(before).filter((l) => !lines(after).includes(l)),
  });
  const py = lang === "py";
  /** An attribute as the language writes it: Python `name=value`, Rust `.name(value)`. */
  const attr = (name: string, value: string) => (py ? `${name}=${value}` : `.${name}(${value})`);

  const task = twin("Order pumps.task.");
  const TASK = `Order pumps.task.${lang}`;

  test(`${TASK}: a status, a moved lane and a due date are one literal each`, { skip: task.skip }, async () => {
    const status = await written(TASK, task.text, (t) => (t.status = "doing"));
    assert.equal(status, replaced(task.text, attr("status", '"todo"'), attr("status", '"doing"')));
    const lane = await written(TASK, task.text, (t) => (t.priority = "urgent"));
    assert.equal(lane, replaced(task.text, attr("priority", '"medium"'), attr("priority", '"urgent"')));
    const due = await written(TASK, task.text, (t) => (t.dueAt = Date.UTC(2026, 10, 9, 9, 30)));
    assert.equal(due, replaced(task.text, attr("due_at", '"2026-11-02"'), attr("due_at", '"2026-11-09T09:30:00Z"')));
  });

  test(`${TASK}: a subtask is one new element after the last; a removed one loses its line; a reorder is a move`, { skip: task.skip }, async () => {
    const added = await written(TASK, task.text, (t) => t.subtasks.push("Order pumps/Pay.task.tsx"));
    assert.deepEqual(diff(task.text, added), { added: [py ? '    subtask(ref="Order pumps/Pay.task.tsx"),' : '        subtask().ref_("Order pumps/Pay.task.tsx"),'], removed: [] });
    assert.ok(added.indexOf("Pay.task.tsx") > added.indexOf("Place the order"), "after the last subtask");
    const dropped = await written(TASK, task.text, (t) => t.subtasks.splice(0, 1));
    assert.deepEqual(diff(task.text, dropped), { added: [], removed: [lines(task.text).find((l) => l.includes("Get quotes"))!] });
    const reordered = await written(TASK, task.text, (t) => t.subtasks.reverse());
    assert.deepEqual(diff(task.text, reordered), { added: [], removed: [] });
    assert.ok(reordered.indexOf("Place the order") < reordered.indexOf("Get quotes"), "the subtasks swapped as they were written");
  });

  // The Rust map marks the root (the value `fn document()` returns) as passed on, so the engine refuses to add an
  // attribute it does not write ("may come from task(…), whose value the code passes on").
  test(`${TASK}: a new field is written at the end of the task's attributes`, { skip: task.skip }, async () => {
    const touched = await written(TASK, task.text, (t) => (t.updatedAt = Date.UTC(2026, 9, 5, 12)));
    assert.deepEqual(diff(task.text, touched).removed, []);
    // No element of the file writes `updatedAt`, so the engine sets it by name; `due_at` is the file's own method.
    assert.ok(
      touched.indexOf(py ? 'updated_at="2026-10-05T12:00:00Z"' : '.attr("updatedAt", "2026-10-05T12:00:00Z")') > touched.indexOf(attr("due_at", "")),
      touched,
    );
  });

  test(`${TASK}: a computed due date is refused by name`, { skip: task.skip }, async () => {
    const computed = replaced(task.text, attr("due_at", '"2026-11-02"'), attr("due_at", py ? '"2026-11-" + "02"' : 'format!("2026-11-{:02}", 2)'));
    const opened = await runCodeDocument<Doc>(TASK, computed, run);
    const doc = structuredClone(opened.doc) as Doc;
    doc.dueAt = Date.UTC(2026, 10, 9);
    const r = writeBackDocument("task", computed, opened, doc, "Order pumps");
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /<task>'s due_at is computed by `.+` in line \d+; change it in the code/);
  });

  const proposal = twin("Cut the bracket.task.");
  const PROPOSAL = `Cut the bracket.task.${lang}`;

  test(`${PROPOSAL}: a proposal's sketch and asks read as the TSX twin's; approval and decline are the smallest edits`, { skip: proposal.skip }, async () => {
    const opened = await runCodeDocument<Doc>(PROPOSAL, proposal.text, run);
    assert.equal(opened.doc!.sketch, "../worlds/shop/runs/20261010t231637z-ewpa/run.json");
    assert.deepEqual(opened.doc!.asks, [{ world: "../worlds/shop/world.tsx", units: ["cnc-1"], channels: ["gcode"], verbs: ["open", "arm", "run"], hours: 4, note: "cut the bracket outline" }]);
    const approved = await written(PROPOSAL, proposal.text, (t) => Object.assign(t, { status: "todo", approvedBy: "person:ada", approvedAt: Date.UTC(2026, 9, 10, 23, 5), grants: ["g-0123456789ab"] }));
    assert.deepEqual(diff(proposal.text, approved), {
      added: py
        ? ['    status="todo",', '    approved_by="person:ada",', '    approved_at="2026-10-10T23:05:00Z",', '    grants=["g-0123456789ab"],']
        : // The three fields no element of the file writes are set by name.
          ['    .status("todo")', '    .attr("approvedBy", "person:ada")', '    .attr("approvedAt", "2026-10-10T23:05:00Z")', '    .attr("grants", ["g-0123456789ab"])'],
      removed: [py ? '    status="proposed",' : '    .status("proposed")'],
    });
    const declined = await written(PROPOSAL, proposal.text, (t) => (t.status = "declined"));
    assert.equal(declined, replaced(proposal.text, attr("status", '"proposed"'), attr("status", '"declined"')));
    const widened = await written(PROPOSAL, proposal.text, (t) => (t.asks[0].units = ["cnc-1", "cnc-2"]));
    assert.equal(widened, replaced(proposal.text, attr("units", '["cnc-1"]'), attr("units", '["cnc-1", "cnc-2"]')));
  });

  test(`${PROPOSAL}: a change a proposal carries is one new element, written in the file's language and read back`, { skip: proposal.skip }, async () => {
    const change = { file: "../cad/Plate.3d.tsx", base: "a".repeat(64), proposed: "Cut the bracket/cad/Plate.3d.tsx" };
    const changed = await written(PROPOSAL, proposal.text, (t) => (t.changes = [change]));
    const added = diff(proposal.text, changed).added.join("\n");
    assert.match(added, py ? /change\(/ : /change\(\)/, `the change is an element of the ${lang} file:\n${added}`);
    assert.deepEqual((await runCodeDocument<Doc>(PROPOSAL, changed, run)).doc!.changes, [change]);
  });

  const project = twin("Launch.project.");
  const PROJECT = `Launch.project.${lang}`;

  test(`${PROJECT}: a view's grouping is one literal; a new view is one element; a removed one loses its line`, { skip: project.skip }, async () => {
    const grouped = await written(PROJECT, project.text, (p) => (p.views[0].groupBy = "priority"));
    assert.equal(grouped, replaced(project.text, attr("group_by", '"status"'), attr("group_by", '"priority"')));
    const viewed = await written(PROJECT, project.text, (p) => p.views.push({ id: "table", name: "Table", mode: "table", groupBy: "status" }));
    assert.deepEqual(diff(project.text, viewed), {
      added: [py ? '    view(id="table", name="Table", mode="table", group_by="status"),' : '        view().id("table").name("Table").mode("table").group_by("status"),'],
      removed: [],
    });
    const dropped = await written(PROJECT, project.text, (p) => p.views.splice(1, 1));
    assert.deepEqual(diff(project.text, dropped), { added: [], removed: [lines(project.text).find((l) => l.includes('"due"'))!] });
    const moved = await written(PROJECT, project.text, (p) => p.views.reverse());
    assert.deepEqual(diff(project.text, moved), { added: [], removed: [] });
    assert.ok(moved.indexOf('"due"') < moved.indexOf('"board"'));
  });

  test(`${PROJECT}: a linked file is one more string in its files literal`, { skip: project.skip }, async () => {
    const opened = await runCodeDocument<Doc>(PROJECT, project.text, run);
    assert.deepEqual(opened.doc?.files, ["../Tasks/Ship it.md"], "the twin links the file in its own syntax");
    const linked = await written(PROJECT, project.text, (p) => p.files.push("../Tasks/Ship it.task.tsx"));
    assert.equal(linked, replaced(project.text, '["../Tasks/Ship it.md"]', '["../Tasks/Ship it.md", "../Tasks/Ship it.task.tsx"]'));
  });

  test(`${PROJECT}: a project with no view: the first view is written with its name imported`, { skip: project.skip }, async () => {
    // Python imports the name it writes; Rust's `tasks::*` has it.
    const bare = project.text
      .split("\n")
      .filter((l) => !/\bview\(/.test(l))
      .join("\n")
      .replace("import project, view", "import project");
    const viewed = await written(PROJECT, bare, (p) => (p.views = [...(p.views ?? []), { id: "board", name: "Board", mode: "board", groupBy: "status" }]));
    assert.match(viewed, py ? /^from commandagi\.design\.tasks import project, view$/m : /^use commandagi::design::tasks::\*;$/m);
    // The file has no view to learn a method from: each attribute is set by its name.
    assert.ok(
      viewed.includes(
        py ? 'view(id="board", name="Board", mode="board", group_by="status")' : 'view().id("board").name("Board").attr("mode", "board").attr("groupBy", "status")',
      ),
      viewed,
    );
  });

  test(`${PROJECT}: a computed view name is refused by name`, { skip: project.skip }, async () => {
    const computed = replaced(project.text, attr("name", '"Board"'), attr("name", py ? '"Bo" + "ard"' : '&format!("Bo{}", "ard")'));
    const opened = await runCodeDocument<Doc>(PROJECT, computed, run);
    const doc = structuredClone(opened.doc) as Doc;
    doc.views[0].name = "Lanes";
    const r = writeBackDocument("project", computed, opened, doc, "Launch");
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /name is computed by `.+` in line \d+; change it in the code/);
  });
}
