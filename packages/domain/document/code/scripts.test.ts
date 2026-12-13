// Scripts as code (docs/scripts.md § a script file). A script opens in Code. Golden write-backs: each edit of a
// `<name>.script.tsx` rewrites only the text it changes, and the rewritten file runs to the edited script (the round
// trip). A class is a component in an ordinary code file that a script imports by relative path (the one loader,
// `./imports.ts`): the run gathers it, and an edit of what the class computes is refused by name and line.
//
// Run:  cd packages/domain/document && node --import tsx --test code/scripts.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { codeFormatOf, codeStem, runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import { runCodeSource } from "./runner.js";
import { gatherImports, gatherPythonFiles, importingRun, relativeImports } from "./imports.js";
import { closeLanguages, runCode, skipPython, skipRust } from "./languages.test-util.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);
type Doc = Record<string, any>;
const PATH = "series/fred/cpiaucsl/cpiaucsl.script.tsx";

/** A drive of files by path: what a host's reader reads. */
const drive = (files: Record<string, string>) => async (path: string) => files[path] ?? null;

const CLASS = `// One series of FRED (docs/sources.md § fred).
export const Series = ({ series, title, every = "6h" }) => (
  <script title={title} class="economic-series" about={\`fred:\${series}\`}>
    <source id="fred" adapter="fred" params={{ series }} every={every} />
  </script>
);
`;
const INSTANCE = `import { Series } from "../series.tsx";

export default () => <Series series="CPIAUCSL" title="CPI, all items" />;
`;
const PLAIN = `export default () => (
  <script title="FOMC decisions and statements" class="central-bank-committee" about="fomc:">
    <source id="press" adapter="fed-press" params={{ topic: "monetary" }} every="15m" />
  </script>
);
`;

async function edit(path: string, text: string, change: (doc: Doc) => void, run = async (i: CodeRunInput) => runCodeSource(i)): Promise<string> {
  const opened = await runCodeDocument<Doc>(path, text, run);
  const doc = structuredClone(opened.doc ?? {}) as Doc;
  change(doc);
  const r = writeBackDocument(opened.format, text, opened, doc, codeStem(path));
  if (r.kind === "refused") throw new Error(`refused: ${r.reason}`);
  const again = await runCodeDocument<Doc>(path, r.text, run);
  assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten file declares the edited script:\n${r.text}`);
  return r.text;
}
const added = (before: string, after: string) => after.split("\n").filter((l) => !before.split("\n").includes(l));

test("a <name>.script.tsx is one script, named by its file; a source, a tail and a wake are one element each", async () => {
  const path = "entities/central-banks/fed/fed.script.tsx";
  assert.equal(codeFormatOf(path), "script");
  assert.equal(codeFormatOf("entities/central-banks/fed/monitor.tsx"), null, "a script is named <name>.script.tsx");
  assert.equal(codeStem(path), "fed");
  const opened = await runCodeDocument<Doc>(path, PLAIN, async (i) => runCodeSource(i));
  assert.deepEqual(opened.doc!.sources, [{ id: "press", adapter: "fed-press", params: { topic: "monetary" }, every: "15m" }]);

  const sourced = await edit(path, PLAIN, (d) => d.sources.push({ id: "calendar", adapter: "fed-calendar", every: "1d" }));
  assert.deepEqual(added(PLAIN, sourced), ['    <source id="calendar" adapter="fed-calendar" every="1d" />']);
  const tailed = await edit(path, sourced, (d) => d.tails.push({ of: "../../../series/fred/dgs2/dgs2.script.tsx", when: { class: "fred.*" } }));
  assert.deepEqual(added(sourced, tailed), ['    <tail of="../../../series/fred/dgs2/dgs2.script.tsx" when={{ class: "fred.*" }} />']);
  const woken = await edit(path, tailed, (d) => d.wakes.push({ when: { class: "fomc.statement" }, prompt: "Say what changed." }));
  assert.deepEqual(added(tailed, woken), ['    <wake when={{ class: "fomc.statement" }} prompt="Say what changed." />']);
  const every = await edit(path, woken, (d) => (d.sources[0].every = "1h"));
  assert.equal(every, woken.replace('every="15m"', 'every="1h"'), "a literal is one literal");
});

test("a class is a component in an ordinary file: the instance imports it by relative path, the runner gathers it", async () => {
  assert.deepEqual(relativeImports(INSTANCE), [{ spec: "../series.tsx", line: 1 }]);
  const files = { "series/fred/series.tsx": CLASS, [PATH]: INSTANCE };
  assert.deepEqual(await gatherImports(PATH, INSTANCE, drive(files)), { "series/fred/series.tsx": CLASS });
  const run = importingRun(async (i) => runCodeSource(i), drive(files));
  const opened = await runCodeDocument<Doc>(PATH, INSTANCE, run);
  assert.deepEqual(opened.doc, {
    title: "CPI, all items",
    class: "economic-series",
    about: "fred:CPIAUCSL",
    sources: [{ id: "fred", adapter: "fred", params: { series: "CPIAUCSL" }, every: "6h" }],
    tails: [],
    derives: [],
    wakes: [],
    discovers: [],
    judges: [],
    params: [],
    publishes: [],
  });
  // What the class computes is the class's: an edit of it is refused by name, and nothing is written.
  const doc = structuredClone(opened.doc) as Doc;
  doc.sources[0].every = "1h";
  const r = writeBackDocument("script", INSTANCE, opened, doc, "cpiaucsl");
  assert.equal(r.kind, "refused", JSON.stringify(r));
  // A data row imported from a sibling .json.
  const rows = `import rows from "./rows.json";\nexport default () => <script title={rows.title} />;\n`;
  const fromJson = await runCodeSource({ path: "a/a.script.tsx", source: rows, inputs: {}, files: { "a/rows.json": '{ "title": "From JSON" }' } });
  assert.equal(fromJson.document!.document.title, "From JSON");
});

test("a missing import refuses the file with its name and line; chains and counts are bounded", async () => {
  const missing = `// a class that is not there\nimport { Gone } from "../gone.tsx";\nexport default () => <Gone />;\n`;
  await assert.rejects(gatherImports("x/y/y.script.tsx", missing, drive({})), /^Error: x\/y\/y\.script\.tsx:2: imports "\.\.\/gone\.tsx", which is not there \(x\/gone\.tsx\)$/);
  await assert.rejects(gatherImports("a/a.script.tsx", `import x from "./x";\n`, drive({})), /a\/a\.script\.tsx:1: imports "\.\/x", which is not a code file or JSON named with its extension/);
  // A chain: each file imports the next.
  const chain: Record<string, string> = {};
  for (let i = 0; i < 12; i++) chain[`c${i}.ts`] = `export * from "./c${i + 1}.ts";\n`;
  chain["c12.ts"] = "export const end = 1;\n";
  await assert.rejects(gatherImports("c0.ts", chain["c0.ts"]!, drive(chain)), /more than 8 imports deep/);
  const wide = Array.from({ length: 70 }, (_, i) => `import "./w${i}.ts";`).join("\n");
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`w${i}.ts`, "export {};\n"]));
  await assert.rejects(gatherImports("wide.ts", wide, drive(many)), /past the 64 files one run may import/);
  // A run that was not given its import refuses it by name (the sandbox reads no file).
  assert.throws(() => runCodeSource({ path: PATH, source: INSTANCE, inputs: {} }), /imports \.\.\/series\.tsx \(series\/fred\/series\.tsx\), which this run was not given/);
});

test("an empty <name>.script.tsx: it shows an empty script, and the first edit writes the whole file", async () => {
  const path = "markets/equities/nvda/nvda.script.tsx";
  const opened = await runCodeDocument<Doc>(path, "", async (i) => runCodeSource(i));
  assert.deepEqual(opened.doc, { sources: [], tails: [], derives: [], wakes: [], discovers: [], judges: [], params: [], publishes: [] });
  const doc = { ...opened.doc!, title: "NVIDIA (NVDA)", class: "equity", sources: [{ id: "bars", adapter: "alpaca-data", params: { symbols: ["NVDA"] }, every: "1m" }] };
  const first = writeBackDocument("script", "", null, doc, codeStem(path));
  assert.equal(first.kind, "ok");
  assert.equal(
    first.kind === "ok" && first.text,
    [
      "// nvda: a script in code; edit it here.",
      "export default () => (",
      '  <script title="NVIDIA (NVDA)" class="equity">',
      '    <source id="bars" adapter="alpaca-data" params={{ symbols: ["NVDA"] }} every="1m" />',
      "  </script>",
      ");",
      "",
    ].join("\n"),
  );
});

test("a script in Python: a new source and a tail are written as calls, and the file runs to the edit", { skip: skipPython }, async () => {
  const path = "series/fred/cpiaucsl/cpiaucsl.script.py";
  const text = [
    "from commandagi.design.scripts import script, source",
    "",
    'result = script(source(id="fred", adapter="fred", params={"series": "CPIAUCSL"}, every="6h"), title="CPI", class_="economic-series")',
    "",
  ].join("\n");
  const py = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);
  const opened = await runCodeDocument<Doc>(path, text, py);
  assert.equal(opened.language, "py");
  assert.equal(opened.doc!.class, "economic-series");
  const doc = structuredClone(opened.doc) as Doc;
  doc.sources.push({ id: "bls", adapter: "bls", params: { series: "CUUR0000SA0" }, every: "12h" });
  doc.tails.push({ of: "../dgs10/dgs10.script.py" });
  const r = writeBackDocument("script", text, opened, doc, "cpiaucsl");
  if (r.kind !== "ok") assert.fail(r.reason);
  const again = await runCodeDocument<Doc>(path, r.text, py);
  assert.ok(sameDocument("script", again.doc, doc), `the rewritten file declares the edit:\n${r.text}`);
});

test("a script in Rust: a new source and a tail are written as constructors, and the file runs to the edit", { skip: skipRust }, async () => {
  const path = "series/fred/dgs10/dgs10.script.rs";
  // A source and a tail already in the file: the engine writes the new ones as the file's own vocabulary does,
  // a tail's `when` as the predicate's JSON.
  const text = [
    "use commandagi::design::scripts::*;",
    "",
    "fn document() -> El {",
    "    script([",
    '        source().id("dgs2").adapter("fred").params(json(r#"{"series": "DGS2"}"#)).every("6h"),',
    '        tail().of("../../../entities/central-banks/fed/fed.script.tsx").when(json(r#"{"class": "fomc.*"}"#)),',
    "    ])",
    '    .title("10-year Treasury yield")',
    "}",
    "",
  ].join("\n");
  const rs = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);
  const opened = await runCodeDocument<Doc>(path, text, rs);
  assert.equal(opened.language, "rs");
  const doc = structuredClone(opened.doc) as Doc;
  doc.sources.push({ id: "fred", adapter: "fred", params: { series: "DGS10" }, every: "6h" });
  doc.tails.push({ of: "../cpiaucsl/cpiaucsl.script.rs", when: { class: "fred.*" } });
  const r = writeBackDocument("script", text, opened, doc, "dgs10");
  if (r.kind !== "ok") assert.fail(r.reason);
  const again = await runCodeDocument<Doc>(path, r.text, rs);
  assert.ok(sameDocument("script", again.doc, doc), `the rewritten file declares the edit:\n${r.text}`);
  assert.match(r.text, /\.when\(json\(r#"\{"class":"fred\.\*"\}"#\)\)/, "a tail's filter is written as the predicate's JSON");
});

test("every way Python writes an import names the file: a star, a parenthesised list, a statement after another on a line, a continued line, a module of a folder, an import from inside a package, a literal importlib call", async () => {
  const names = async (source: string, more: Record<string, string> = {}) => Object.keys(await gatherPythonFiles("w/world.py", source, drive({ "w/h.py": "X = 1\n", ...more }))).sort();
  for (const statement of ["from h import *", "from h import (\n    X,  # a note\n)", "x = 1; import h", "try: import h\nexcept ImportError: pass", "from h \\\n    import X", "from.h import X", "import os, h as helper", "s = \"#\"; import h", "import importlib\nm = importlib.import_module(\"h\")", "m = __import__('h')"])
    assert.deepEqual(await names(statement), ["w/h.py"], statement);
  assert.deepEqual(await names("from pkg import mod\n", { "w/pkg/mod.py": "" }), ["w/pkg/mod.py"], "a module of a folder with no __init__.py");
  assert.deepEqual(await names("from .pkg import mod\n", { "w/pkg/mod.py": "" }), ["w/pkg/mod.py"]);
  // A run's sys.path is the document's folder, so an absolute import inside a package starts there.
  assert.deepEqual(await names("import pkg.mod\n", { "w/pkg/__init__.py": "", "w/pkg/mod.py": "import h\n" }), ["w/h.py", "w/pkg/__init__.py", "w/pkg/mod.py"]);
});
