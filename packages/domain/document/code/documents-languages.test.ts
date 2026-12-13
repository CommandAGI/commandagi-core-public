// THE ONTOLOGY'S FILES IN PYTHON AND IN RUST, EDITED AS THEIR EDITORS EDIT THEM — golden rewrites of the shipped twins
// (working/home+user-commandagi+examples/ontology/code: `world`, `Mix.opgraph.*`, `Bench.dashboard`) through the one write-back the TSX uses
// (`writeBackDocument`, the declared document carrying its language and its run's map). Each case runs the file as the
// sandbox does (Pyodide; the local host's Rust compile), edits the document, writes it back in the file's language,
// and checks the new text is the old one with the smallest change and that it runs to the edited document (the round
// trip). The refusal is the named case: a computed attribute.
//
// Run:  cd packages/domain/document && node --import tsx --test code/documents-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, declaredMeaning, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import { elementSource } from "./source-map.js";
import { SourceEdits, writeBack } from "./write-back.js";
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
    const path = repo(`working/home+user-commandagi+examples/ontology/code/${name}.${lang}`);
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
  const refused = async (path: string, text: string, change: (d: Doc) => void): Promise<string> => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, text, opened, doc, "Example");
    assert.equal(r.kind, "refused", r.kind === "ok" ? r.text : "");
    return r.kind === "refused" ? r.reason : "";
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const lines = (text: string) => text.split("\n");
  /** The lines of `after` that are not in `before`, and the reverse. */
  const diff = (before: string, after: string) => ({
    added: lines(after).filter((l) => !lines(before).includes(l)),
    removed: lines(before).filter((l) => !lines(after).includes(l)),
  });
  const py = lang === "py";
  /** An attribute as the language writes it: Python `name=value`, Rust `.name(value)`. */
  const attr = (name: string, value: string) => (py ? `${name}=${value}` : `.${name}(${value})`);
  /**
   * An attribute the engine writes: Python's keyword, Rust's generic `attr` (the one call that compiles for any
   * name, including a field no vocabulary trait lists). A file's own methods stay as it wrote them.
   */
  const engineAttr = (name: string, value: string) => (py ? `${name}=${value}` : `.attr("${name}", ${value})`);

  const world = twin("world");
  const WORLD = `worlds/cell/world.${lang}`;
  const LEFT = "[-300, 0, 750]";

  // A device definition and a geo project's documents have no twin in the examples: each is the shipped TSX file's
  // document written whole in this language (an empty file's first edit), which must run to that document, and then take
  // an edit: a shock's added target (a click on the globe), a model's parameter bound and a layer's opacity are one line each.
  for (const [tsx, file, change, said] of [
    // Every shipped definition has fields named in snake case (`model_number`, `product_url`, `price_usd`).
    ["working/home+user-commandagi+global/devices/annin-ar4-mk5/definition.tsx", "definition", (d: Doc) => void (d.model_number = "AR4 MK6"), "AR4 MK6"],
    ["working/home+user-commandagi+examples/ontology/Chokepoints.geo.tsx", "Chokepoints.geo", (d: Doc) => void (d.name = "Straits"), "Straits"],
    ["Demos/Chokepoint severity/scenarios/hormuz-closure/shocks/closure.shock.tsx", "closure.shock", (d: Doc) => void d.data.targets.push("IR"), '"IR"'],
    ["Demos/Chokepoint severity/models/commodity-shock.geomodel.tsx", "commodity-shock.geomodel", (d: Doc) => void (d.data.parameterSchema.baselinePrice.max = 160), "160"],
    ["Demos/Chokepoint severity/layers/energy/chokepoints.geolayer.tsx", "chokepoints.geolayer", (d: Doc) => void (d.data.opacity = 0.4), "0.4"],
  ] as const) {
    test(`${file}.${lang}: the TSX file's document, written whole, runs to the same document; an edit changes one line`, { skip: noToolchain }, async () => {
      const shipped = await runCodeDocument<Doc>(`${file}.tsx`, readFileSync(repo(tsx), "utf8"), run);
      const whole = writeBackDocument(shipped.format, "", null, shipped.doc, "Example", lang);
      if (whole.kind !== "ok") assert.fail(whole.reason);
      const opened = await runCodeDocument<Doc>(`${file}.${lang}`, whole.text, run);
      assert.ok(sameDocument(shipped.format, opened.doc, shipped.doc), `${file}.${lang} declares what ${file}.tsx declares:\n${whole.text.slice(0, 600)}`);
      const edited = await written(`${file}.${lang}`, whole.text, change);
      const d = diff(whole.text, edited);
      assert.deepEqual([d.added.length, d.removed.length], [1, 1], JSON.stringify(d));
      assert.ok(d.added[0]!.includes(said), d.added[0]);
    });
  }

  // A test plan: the TSX file's document written whole in this language; a changed limit is one line, a new step is
  // one new element after the last, and both run to the edited document.
  test(`Rail.testplan.${lang}: a changed limit is one line; a new step is a new element after the last`, { skip: noToolchain }, async () => {
    const TSX = `export default () => (
  <testplan title="Cam-001 power rail" device="../devices/cam/definition.tsx">
    <fixture id="supply" kind="instrument" unit="psu-1" channel="output" />
    <step id="rail-3v3" channel="power" command={{ verb: "read" }} read="v3v3" min={3.2} max={3.4} unit="V" verifies={["req.tsx#rail"]} />
    <step id="current" fixture="supply" read="current" max={0.4} unit="A" />
  </testplan>
);
`;
    const shipped = await runCodeDocument<Doc>("Rail.testplan.tsx", TSX, run);
    const whole = writeBackDocument(shipped.format, "", null, shipped.doc, "Example", lang);
    if (whole.kind !== "ok") assert.fail(whole.reason);
    const PATH = `Rail.testplan.${lang}`;
    const opened = await runCodeDocument<Doc>(PATH, whole.text, run);
    assert.ok(sameDocument(shipped.format, opened.doc, shipped.doc), `${PATH} declares what the TSX declares:\n${whole.text}`);
    const limit = await written(PATH, whole.text, (d) => (d.steps[1].max = 0.5));
    const d = diff(whole.text, limit);
    assert.deepEqual([d.added.length, d.removed.length], [1, 1], JSON.stringify(d));
    assert.ok(d.added[0]!.includes(engineAttr("max", "0.5")), d.added[0]);
    const added = await written(PATH, whole.text, (p) => p.steps.push({ id: "idle", channel: "power", read: "current", max: 0.1, unit: "A" }));
    assert.deepEqual(diff(whole.text, added).removed, []);
    assert.ok(added.indexOf('"idle"') > added.indexOf('"current"'), added);
  });

  // A scout's two documents: the TSX file's document written whole in this language reads to the same document, and an
  // edit writes back as it does in the TSX (`documents.test.ts`), with the names a language cannot spell (`from`, `by`,
  // `ref`) as the SDK spells them.
  test(`Compare.scout.${lang}: declares what the TSX declares; a raised budget is one line, a new configuration a new element`, { skip: noToolchain }, async () => {
    const TSX = `export default () => (
  <scout title="GLM against Sonnet" budget={10} repeats={3} relativeMargin={0.05}>
    <configuration id="sonnet" model="anthropic/claude-sonnet-5-5" effort="low" incumbent />
    <configuration id="glm" model="dashscope/glm-5.3" maxTokens={2000} />
    <workload id="knowledge" title="Knowledge work" sample={20} needs={["tools"]}>
      <case id="rate" from="synthetic" prompt="What is 4.2% as a decimal?" check={{ number: 0.042, tolerance: 0.0005 }} />
      <case id="essay" from="own-run" prompt="Summarize." rubric="Says what happened." />
    </workload>
    <judge model="openai/gpt-5.6-terra" />
  </scout>
);
`;
    const shipped = await runCodeDocument<Doc>("Compare.scout.tsx", TSX, run);
    const whole = writeBackDocument(shipped.format, "", null, shipped.doc, "Example", lang);
    if (whole.kind !== "ok") assert.fail(whole.reason);
    const PATH = `Compare.scout.${lang}`;
    const opened = await runCodeDocument<Doc>(PATH, whole.text, run);
    assert.equal(opened.format, "scout");
    assert.ok(sameDocument(shipped.format, opened.doc, shipped.doc), `${PATH} declares what the TSX declares:\n${whole.text}`);
    assert.ok(whole.text.includes(py ? 'from_="synthetic"' : '.attr("from", "synthetic")'), whole.text);
    const raised = await written(PATH, whole.text, (d) => (d.budget = 25));
    const d = diff(whole.text, raised);
    assert.deepEqual([d.added.length, d.removed.length], [1, 1], JSON.stringify(d));
    assert.ok(d.added[0]!.includes(engineAttr("budget", "25")), d.added[0]);
    const added = await written(PATH, whole.text, (c) => c.configurations.push({ id: "luna", model: "openai/gpt-6-luna", effort: "low" }));
    assert.deepEqual(diff(whole.text, added).removed, []);
    assert.ok(added.indexOf('"luna"') > added.indexOf('"glm"'), added);
  });

  test(`Named.scout.${lang}: the spelling a person writes (\`from_\`) reads to \`from\`, and an edit keeps it`, { skip: noToolchain }, async () => {
    const text = py
      ? `from commandagi.design.scouts import case, configuration, scout, workload

result = scout(
    configuration(id="a", model="m/a"),
    workload(case(id="c", from_="public", prompt="p", rubric="r"), id="w"),
    budget=10,
)
`
      : `use commandagi::design::scouts::*;

fn document() -> El {
    scout([
        configuration().id("a").model("m/a"),
        workload([case().id("c").from_("public").prompt("p").rubric("r")]).id("w"),
    ])
    .budget(10)
}
`;
    const PATH = `Named.scout.${lang}`;
    const opened = await runCodeDocument<Doc>(PATH, text, run);
    assert.equal(opened.doc?.workloads[0].cases[0].from, "public");
    const moved = await written(PATH, text, (d) => (d.workloads[0].cases[0].from = "synthetic"));
    assert.equal(moved, replaced(text, '"public"', '"synthetic"'));
    const analysis = py
      ? `from commandagi.design.scouts import replacement

result = replacement(product="p", as_of="2026-10-14", by_="me")
`
      : `use commandagi::design::scouts::*;

fn document() -> El {
    replacement([]).product("p").as_of("2026-10-14").by_("me")
}
`;
    const signed = await written(`Named.replacement.${lang}`, analysis, (d) => (d.by = "you"));
    assert.equal(signed, replaced(analysis, '"me"', '"you"'));
  });

  test(`Beehiiv.replacement.${lang}: declares what the TSX declares; a changed capability is one line`, { skip: noToolchain }, async () => {
    const TSX = `export default () => (
  <replacement product="beehiiv" vendor="beehiiv, Inc." asOf="2026-10-14" by="scout-agent">
    <layer kind="invisible" title="Deliverability">
      <capability id="bulk-send" title="3M+ emails a minute" need="must" have="none" effort="XL" ref="docs/outreach.md">
        <evidence source="beehiiv checklist" claim="reported" />
      </capability>
    </layer>
    <decision choice="skip" because="The invisible layer is the product." />
  </replacement>
);
`;
    const shipped = await runCodeDocument<Doc>("Beehiiv.replacement.tsx", TSX, run);
    const whole = writeBackDocument(shipped.format, "", null, shipped.doc, "Example", lang);
    if (whole.kind !== "ok") assert.fail(whole.reason);
    const PATH = `Beehiiv.replacement.${lang}`;
    const opened = await runCodeDocument<Doc>(PATH, whole.text, run);
    assert.equal(opened.format, "replacement");
    assert.ok(sameDocument(shipped.format, opened.doc, shipped.doc), `${PATH} declares what the TSX declares:\n${whole.text}`);
    const built = await written(PATH, whole.text, (r) => (r.layers[0].capabilities[0].have = "partial"));
    const d = diff(whole.text, built);
    assert.deepEqual([d.added.length, d.removed.length], [1, 1], JSON.stringify(d));
    assert.ok(d.added[0]!.includes('"partial"'), d.added[0]);
  });

  // A data sheet has no write-back in any language (docs/formats.md § sheets): what each language must agree on is the
  // document it declares, and what it refuses.
  test(`Sales.sheet.${lang}: a data sheet declares what the TSX declares; a source that names nothing is refused`, { skip: noToolchain }, async () => {
    const tsx = await runCode(
      "Sales.sheet.tsx",
      `export default () => (
  <workbook title="Sales">
    <sheet name="Local" source="sales.parquet" format="parquet" query="select * from sales" />
    <sheet name="Prices" source="https://example.test/prices.csv" />
    <sheet name="Devices" source="surface:devices" />
  </workbook>
);
`,
    );
    const sheets = (surface: string) =>
      py
        ? `from commandagi.design.office import sheet, workbook

result = workbook(
    sheet(name="Local", source="sales.parquet", format="parquet", query="select * from sales"),
    sheet(name="Prices", source="https://example.test/prices.csv"),
    sheet(name="Devices", source="${surface}"),
    title="Sales",
)
`
        : `use commandagi::design::office::*;

fn document() -> El {
    workbook([
        sheet([]).name("Local").source("sales.parquet").format("parquet").query("select * from sales"),
        sheet([]).name("Prices").source("https://example.test/prices.csv"),
        sheet([]).name("Devices").source("${surface}"),
    ])
    .title("Sales")
}
`;
    const PATH = `Sales.sheet.${lang}`;
    assert.equal(declaredMeaning(await runCode(PATH, sheets("surface:devices"))), declaredMeaning(tsx));
    await assert.rejects(runCode(PATH, sheets("surface:planets")), /source is surface:<id>, a platform surface/);
  });

  test(`world.${lang}: a move rewrites the position literal and nothing else`, { skip: world.skip }, async () => {
    const moved = await written(WORLD, world.text, (w) => (w.units[0].position = [-280, 0, 750]));
    assert.equal(moved, replaced(world.text, attr("position", LEFT), attr("position", "[-280, 0, 750]")));
    const turned = await written(WORLD, world.text, (w) => (w.units[1].rotation = 1.5708));
    assert.equal(turned, replaced(world.text, attr("rotation", "3.1416"), attr("rotation", "1.5708")));
  });

  test(`world.${lang}: a placed unit is a new element after the last; a removed one loses its lines`, { skip: world.skip }, async () => {
    const placed = await written(WORLD, world.text, (w) =>
      w.units.push({ uid: "cam", name: "camera", device: "cloud://home/user-commandagi/global/devices/esp32-cam-ov3660/definition.tsx", position: [0, 0, 1200], rotation: 0 }),
    );
    // Long: one attribute a line, after the right arm, before the world's own attributes.
    assert.match(placed, py ? /rotation=3\.1416\),\n {4}unit\(\n {8}uid="cam",\n[\s\S]*\n {8}rotation=0,\n {4}\),\n {4}name="Cell"/ : /\.rotation\(3\.1416\),\n {8}unit\(\)\n {12}\.uid\("cam"\)\n[\s\S]*\.rotation\(0\),\n {4}\]\)/);
    assert.deepEqual(diff(world.text, placed).removed, []);
    const removed = await written(WORLD, world.text, (w) => w.units.splice(0, 1));
    assert.ok(!removed.includes('"left"'), removed);
    assert.deepEqual(diff(world.text, removed).added, []);
  });

  test(`world.${lang}: a changed id rewrites its attribute in place, and the computed position beside it stays`, { skip: world.skip }, async () => {
    const computed = replaced(world.text, attr("position", LEFT), attr("position", "[-150 * 2, 0, 750]"));
    const renamed = await written(WORLD, computed, (w) => (w.units[0].uid = "first"));
    assert.equal(renamed, replaced(computed, attr("uid", '"left"'), attr("uid", '"first"')));
  });

  test(`world.${lang}: a unit a helper returns is not removed; a new one is written inside the world`, { skip: world.skip }, async () => {
    const element = py ? /unit\(uid="left".*\),\n/.exec(world.text)![0].trimEnd().slice(0, -1) : /unit\(\)\s+\.uid\("left"\)[\s\S]*?\.rotation\(0\)/.exec(world.text)![0];
    const helper = py ? `def left():\n    return ${element}\n\n` : `fn left() -> El {\n    ${element}\n}\n\n`;
    const at = py ? "result = world(" : "fn document()";
    const text = replaced(replaced(world.text, element, "left()"), at, `${helper}${at}`);
    assert.match(await refused(WORLD, text, (w) => w.units.splice(0, 1)), /unit/);
    const placed = await written(WORLD, text, (w) => w.units.push({ uid: "c", name: "c", device: "d/definition.tsx", position: [0, 0, 0], rotation: 0 }));
    assert.ok(placed.indexOf('"c"') > placed.indexOf(at), placed);
  });

  // The map is the language's own (Python's `ast`, Rust's `syn`), through the path of an adapter with no tree parent.
  const wrapped = py
    ? `from commandagi.design.twod import drawing, layer, rect\n\ndef art():\n    return layer(rect(x=1), rect(x=2), name="A")\n\nresult = drawing(art(), name="P", width=8, height=6)\n`
    : `use commandagi::design::twod::*;\n\nfn art() -> El {\n    layer([rect().x(1), rect().x(2)]).name("A")\n}\n\nfn document() -> El {\n    drawing([art()]).name("P").width(8).height(6)\n}\n`;
  const own = py
    ? [
        `from commandagi.design.twod import drawing, layer, rect\n\nresult = drawing(layer(rect(x=1), rect(x=2), name="A"), name="P", width=8, height=6)\n`,
        `from commandagi.design.twod import drawing, layer, rect\n\ndef main():\n    return drawing(layer(rect(x=1), rect(x=2), name="A"), name="P", width=8, height=6)\n`,
        `from commandagi.design.twod import drawing, layer, rect\n\ndef build():\n    return drawing(layer(rect(x=1), rect(x=2), name="A"), name="P", width=8, height=6)\n\nresult = build()\n`,
      ]
    : [`use commandagi::design::twod::*;\n\nfn document() -> El {\n    drawing([layer([rect().x(1), rect().x(2)]).name("A")]).name("P").width(8).height(6)\n}\n`];
  const removal = async (text: string) => {
    const out = await runCode(`Art.draw.${lang}`, text);
    const e = new SourceEdits(text, { language: lang, map: out.graph.meta?.sourceMap });
    const el = e.elements.find((x) => x.tag === "rect")!;
    return writeBack(() => (e.remove(elementSource(el, 1), "the rect"), e.text()));
  };

  test(`a ${lang} element a helper wraps is inside an expression; the document's own function is not a helper`, { skip: noToolchain }, async () => {
    const r = await removal(wrapped);
    assert.match(r.kind === "refused" ? r.reason : `wrote ${r.kind === "ok" ? r.text : ""}`, /inside an expression in line \d+ \(.*whose value the code passes on\)/);
    for (const text of own) {
      const kept = await removal(text);
      const [gone, stays] = py ? ["x=1", "x=2"] : [".x(1)", ".x(2)"];
      assert.ok(kept.kind === "ok" && kept.text.includes(stays) && !kept.text.includes(gone), kept.kind === "refused" ? `${kept.reason}\n${text}` : text);
    }
  });

  // Python reads the `def` around an element from the lines; a string's lines are not lines of the code.
  test(`a py helper's element: a line in a string neither hides its def nor names one`, { skip: py ? noToolchain : "Python's reading" }, async () => {
    const IMPORT = `from commandagi.design.twod import drawing, layer, rect\n\n`;
    const LAYER = `layer(rect(x=1), rect(x=2), name="A")`;
    const SIZE = `name="P", width=8, height=6`;
    const helper = (art: string, before = "") => `${IMPORT}${before}def art():\n${art}\n\ndef main():\n    return drawing(art(), ${SIZE})\n`;
    const returned = `    return ${LAYER}`;
    const REFUSAL = /inside an expression in line \d+ \(.*whose value the code passes on\)/;
    const refusal = async (text: string) => {
      const r = await removal(text);
      assert.match(r.kind === "refused" ? r.reason : `wrote ${r.kind === "ok" ? r.text : ""}`, REFUSAL, text);
    };
    for (const art of [
      returned,
      `    """doc\nat column 0\n"""\n${returned}`,
      ...["r", "b", "f", "rb", "Rb", "fr"].map((prefix) => `    ${prefix}'''doc\\\nat column 0\n'''\n${returned}`),
      `    "one quote \\\nat column 0"\n${returned}`,
      `    """\n# at column 0\n"""\n${returned}`,
      `    """ an escaped quote does not close it: \\"""\nat column 0\n"""\n${returned}`,
      // A def in a string names nothing, not even the document's own.
      `    """\n  def main():\n    """\n${returned}`,
      // A comment's apostrophe opens no string.
      `    """\nat column 0\n"""  # don't\n${returned}`,
      // The element's own line starts inside a string.
      `    _, made = """\nat column 0\n""", ${LAYER}\n    return made`,
    ])
      await refusal(helper(art));
    // The document's result named in a string does not make the helper the document's own.
    await refusal(helper(returned, `NOTE = """\nresult = art()\n"""\n\n`));
    // A helper named in a string of the document's own function leaves that function the document's own.
    const own = `${IMPORT}def main():\n    """\n  def art():\n    """\n    return drawing(${LAYER}, ${SIZE})\n`;
    const kept = await removal(own);
    assert.ok(kept.kind === "ok" && !kept.text.includes("x=1"), kept.kind === "refused" ? kept.reason : own);
    // A unit a helper returns, through the world's edit: refused with or without the string.
    const lamp = `unit(uid="lamp", name="Lamp", device="d/definition.tsx", position=[0, 0, 0], rotation=0)`;
    const lit = `from commandagi.design.ontology import unit, world\n\ndef lamp():\n    """doc\nat column 0\n"""\n    return ${lamp}\n\ndef main():\n    return world(lamp(), name="Cell")\n`;
    assert.match(await refused(WORLD, lit, (w) => w.units.splice(0, 1)), /unit/);
  });

  test(`world.${lang}: a computed position is refused by name`, { skip: world.skip }, async () => {
    const computed = replaced(world.text, attr("position", LEFT), attr("position", "[-150 * 2, 0, 750]"));
    assert.match(await refused(WORLD, computed, (w) => (w.units[0].position = [0, 0, 750])), /position is computed by `\[-150 \* 2, 0, 750\]` in line \d+; change it in the code/);
  });

  const graph = twin("Mix.opgraph.");
  const GRAPH = `Mix.opgraph.${lang}`;

  test(`Mix.opgraph.${lang}: a moved node and a set value are one literal each; an unwire removes one element`, { skip: graph.skip }, async () => {
    const moved = await written(GRAPH, graph.text, (g) => (g.nodes.soft.meta.x = 360));
    assert.equal(moved, replaced(graph.text, `${attr("x", "320")}`, `${attr("x", "360")}`));
    const valued = await written(GRAPH, graph.text, (g) => (g.nodes.grain.inputs.density = 0.8));
    assert.equal(valued, replaced(graph.text, attr("density", "0.5"), attr("density", "0.8")));
    const unwired = await written(GRAPH, graph.text, (g) => (g.nodes.view.inputs = {}));
    assert.deepEqual(diff(graph.text, unwired), { added: [], removed: [lines(graph.text).find((l) => l.includes('"soft:out"'))!] });
  });

  test(`Mix.opgraph.${lang}: a new node and its wire are new elements; a wire's name is imported when the file has none`, { skip: graph.skip }, async () => {
    const added = await written(GRAPH, graph.text, (g) => {
      g.nodes.level = { id: "level", type: "value", inputs: { value: 0.5 }, meta: { x: 320, y: 380 } };
      g.nodes.soft.inputs.radius = { wire: { node: "level", port: "out" }, value: 6 };
    });
    assert.deepEqual(diff(graph.text, added).removed, []);
    assert.deepEqual(
      diff(graph.text, added).added.map((l) => l.trim()),
      py
        ? ['node(id="level", type="value", x=320, y=380, value=0.5),', 'wire(from_="level:out", to="soft:radius"),']
        : ['node().id("level").type_("value").x(320).y(380).attr("value", 0.5),', 'wire().from("level:out").to("soft:radius"),'],
    );
    // A file with no wire: Python imports the name it writes (Rust's `ontology::*` has it).
    const bare = graph.text
      .split("\n")
      .filter((l) => !/\bwire\(/.test(l))
      .join("\n")
      .replace("import node, opgraph, wire", "import node, opgraph");
    const wired = await written(GRAPH, bare, (g) => (g.nodes.soft.inputs.in = { wire: { node: "sky", port: "out" } }));
    assert.match(wired, py ? /^from commandagi\.design\.ontology import node, opgraph, wire$/m : /^use commandagi::design::ontology::\*;$/m);
    assert.equal(diff(bare, wired).added.filter((l) => /wire/.test(l)).length, py ? 2 : 1);
  });

  test(`Mix.opgraph.${lang}: a computed value is refused by name`, { skip: graph.skip }, async () => {
    const computed = replaced(graph.text, attr("seed", "7"), attr("seed", "3 + 4"));
    assert.match(await refused(GRAPH, computed, (g) => (g.nodes.grain.inputs.seed = 9)), /seed is computed by `3 \+ 4` in line \d+; change it in the code/);
  });

  test(`Mix.opgraph.${lang}: a port with an underscore in its own name is written as the file can spell it`, { skip: graph.skip }, async () => {
    // A port of a node type of the file's own: no vocabulary lists it, and its name has an underscore. Python's
    // snake-case keyword would name another field (`leadTime`), so it is written `lead_time__`; Rust's method would
    // name another field or not compile, so the element's generic `attr` sets it by its TypeScript name.
    const added = await written(GRAPH, graph.text, (g) => (g.nodes.grain.inputs.lead_time = 4));
    const changed = diff(graph.text, added);
    assert.deepEqual([changed.added.length, changed.removed.length], [1, 1], JSON.stringify(changed));
    assert.ok(changed.added[0]!.includes(py ? "lead_time__=4" : '.attr("lead_time", 4)'), changed.added[0]);
  });

  const dash = twin("Bench.dashboard");
  const DASH = `dashboards/Bench.dashboard.${lang}`;

  test(`Bench.dashboard.${lang}: a ratio is a literal, a region is a new element, swapped sides are a move`, { skip: dash.skip }, async () => {
    const ratio = await written(DASH, dash.text, (d) => (d.layout.ratio = 0.5));
    assert.equal(ratio, replaced(dash.text, attr("ratio", "0.6"), attr("ratio", "0.5")));
    const region = await written(DASH, dash.text, (d) => (d.regions.right = { collapsed: true }));
    assert.deepEqual(diff(dash.text, region), { added: [py ? '    region(side="right", collapsed=True),' : '        region().side("right").attr("collapsed", true),'], removed: [] });
    // The sides swapped: one side is cut and written beside the other, as it was written.
    const swapped = await written(DASH, dash.text, (d) => d.layout.children.reverse());
    assert.deepEqual(diff(dash.text, swapped), { added: [], removed: [] });
    assert.ok(swapped.indexOf('"devices"') < swapped.indexOf('"scene"'));
    const removed = await written(DASH, dash.text, (d) => delete d.regions.left);
    assert.deepEqual(diff(dash.text, removed), { added: [], removed: [lines(dash.text).find((l) => l.includes('"nav"'))!] });
  });

  test(`Bench.dashboard.${lang}: a computed ratio is refused by name`, { skip: dash.skip }, async () => {
    const computed = replaced(dash.text, attr("ratio", "0.6"), attr("ratio", "3.0 / 5.0"));
    assert.match(await refused(DASH, computed, (d) => (d.layout.ratio = 0.7)), /ratio is computed by `3\.0 \/ 5\.0` in line \d+; change it in the code/);
  });
}
