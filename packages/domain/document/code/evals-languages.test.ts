// AN EVAL AND A METRIC IN PYTHON AND IN RUST, EDITED AS AN EDITOR EDITS THEM — golden rewrites through the one
// write-back the TSX uses (`writeBackDocument`, the declared document carrying its language and its run's map). Each
// case runs the file as the sandbox does (Pyodide; the local host's Rust compile), edits the document, writes it back
// in the file's language, and checks the new text is the old one with the smallest change and that it runs to the
// edited document (the round trip). The files are the example of the SDKs' own tests (evals.test.ts, test_evals.py,
// tests/evals.rs).
//
// Run:  cd packages/domain/document && node --import tsx --test code/evals-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const EVAL = {
  py: `from commandagi.design.evals import case, eval

result = eval(
    case(slug="undock-and-lap", name="Undock and lap", task="../Tasks/Undock and lap.task.tsx", environment={"kind": "synthetic", "seed": 41}),
    case(slug="open-a-terminal", name="Open a terminal", instruction="Open a terminal window.", time_limit_ms=120000, environment={"kind": "none"}),
    domain="robot",
    slug="yard-shakedown",
    version="3",
    metrics=["Fleet availability.metric.tsx"],
    repeats=3,
)
`,
  rs: `use commandagi::design::evals::*;

fn document() -> El {
    eval([
        case().slug("undock-and-lap").name("Undock and lap").task("../Tasks/Undock and lap.task.tsx").environment(json(r#"{"kind": "synthetic", "seed": 41}"#)),
        case().slug("open-a-terminal").name("Open a terminal").instruction("Open a terminal window.").time_limit_ms(120000).environment(json(r#"{"kind": "none"}"#)),
    ])
    .domain("robot")
    .slug("yard-shakedown")
    .version("3")
    .metrics(["Fleet availability.metric.tsx"])
    .repeats(3)
}
`,
};
const METRIC = {
  py: `from commandagi.design.evals import metric

result = metric(slug="fleet-availability", probe={"kind": "event", "eventKind": "telemetry"}, aggregation="rate", target=0.96)
`,
  rs: `use commandagi::design::evals::*;

fn document() -> El {
    metric().slug("fleet-availability").probe(json(r#"{"kind": "event", "eventKind": "telemetry"}"#)).aggregation("rate").target(0.96)
}
`,
};

for (const { lang, skip } of [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
]) {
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
  const lines = (text: string) => text.split("\n");
  const diff = (before: string, after: string) => ({
    added: lines(after).filter((l) => !lines(before).includes(l)),
    removed: lines(before).filter((l) => !lines(after).includes(l)),
  });
  const py = lang === "py";
  const attr = (name: string, value: string) => (py ? `${name}=${value}` : `.${name}(${value})`);
  const FILE = `Yard shakedown.eval.${lang}`;

  test(`${FILE}: it reads as the TSX declares it; repeats is one literal; a case is one new element after the last`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(FILE, EVAL[lang], run);
    assert.equal(opened.format, "eval");
    assert.deepEqual(opened.doc!.cases.map((c: Doc) => c.task ?? c.instruction), ["../Tasks/Undock and lap.task.tsx", "Open a terminal window."]);
    const repeated = await written(FILE, EVAL[lang], (e) => (e.repeats = 5));
    assert.equal(repeated, EVAL[lang].replace(attr("repeats", "3"), attr("repeats", "5")));
    const added = await written(FILE, EVAL[lang], (e) =>
      e.cases.push({ slug: "dock", name: "Dock", task: "../Tasks/Dock.task.tsx", environment: { kind: "synthetic", seed: 7 } }),
    );
    // A new element longer than a line is written one attribute a line, as the engine writes every element.
    assert.deepEqual(diff(EVAL[lang], added), {
      added: py
        ? ["    case(", '        slug="dock",', '        name="Dock",', '        task="../Tasks/Dock.task.tsx",', '        environment={"kind": "synthetic", "seed": 7},', "    ),"]
        : ["        case()", '            .slug("dock")', '            .name("Dock")', '            .task("../Tasks/Dock.task.tsx")', '            .environment(json(r#"{"kind":"synthetic","seed":7}"#)),'],
      removed: [],
    });
    assert.ok(added.indexOf('"dock"') > added.indexOf('"open-a-terminal"'), "after the last case");
  });

  test(`${FILE}: a removed case loses its line; a frozen digest is one new attribute`, { skip }, async () => {
    const dropped = await written(FILE, EVAL[lang], (e) => e.cases.splice(0, 1));
    assert.deepEqual(diff(EVAL[lang], dropped), { added: [], removed: [lines(EVAL[lang]).find((l) => l.includes("undock-and-lap"))!] });
    const frozen = await written(FILE, EVAL[lang], (e) => (e.frozen = `sha256:${"ab".repeat(32)}`));
    assert.deepEqual(diff(EVAL[lang], frozen).removed, []);
    assert.ok(frozen.includes(py ? `frozen="sha256:${"ab".repeat(32)}"` : `.attr("frozen", "sha256:${"ab".repeat(32)}")`), frozen);
  });

  const METRIC_FILE = `Fleet availability.metric.${lang}`;
  test(`${METRIC_FILE}: a metric's target is one literal`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(METRIC_FILE, METRIC[lang], run);
    assert.equal(opened.format, "metric");
    const raised = await written(METRIC_FILE, METRIC[lang], (m) => (m.target = 0.98));
    assert.equal(raised, METRIC[lang].replace(attr("target", "0.96"), attr("target", "0.98")));
  });
}
