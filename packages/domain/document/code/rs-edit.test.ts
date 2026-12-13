// A RUST FILE'S EDITS — the two things the Rust half of the general write-back does where a file is not written by the
// vocabulary's own names: a new element beside a call made through an alias is written by that alias, so the file
// needs no second import (and the edited file still compiles and declares it), and a children list that is an
// expression built elsewhere (`parts`) is refused by name instead of guessing where a child would go
// (docs/formats.md § code as the source of truth: the general engine).
//
// Run: cd packages/domain/document && node --import tsx --test code/rs-edit.test.ts
// The map is `syn`'s, computed in `rs-map.wasm` (`sdk/rust/map`, built with cargo; the app bundle leaves it in
// packages/appkit/workbench/dist-apps/code/). Without it there is no map, so the test skips, as a compile does without
// the toolchain (`skipRust`).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { closeLanguages, runCode, skipRust } from "./languages.test-util.js";
import { rustSourceMap } from "./rust.js";
import { SIGNATURES } from "./signatures.js";
import { CodeRefusal, SourceEdits } from "./write-back.js";

after(closeLanguages);

const here = fileURLToPath(new URL(".", import.meta.url));
const mapAt = [process.env.COMMANDAGI_RUST_MAP, path.join(here, "../../../appkit/workbench/dist-apps/code/rs-map.wasm")].find(
  (p): p is string => !!p && existsSync(p),
);
const skip = !mapAt && "needs rs-map.wasm (pnpm workbench:bundle, with cargo and its wasm32-unknown-unknown target)";

/** The file's edits, over the map `syn` gives it. */
function editsOf(text: string) {
  const map = rustSourceMap(readFileSync(mapAt!), text);
  const edits = new SourceEdits(text, { language: "rs", map, signatures: SIGNATURES.schematic ?? {}, module: "schematic" });
  // The element `tag` the map names (the map keeps the alias a call is made through as its tag).
  const element = (tag: string) => {
    const at = map.elements.find((e) => e.tag === tag);
    assert.ok(at, `${tag} is in the map`);
    return at;
  };
  return { edits, element };
}

test("a new element beside a call made through an alias is written by that alias, and the file compiles and declares it", { skip: skip || skipRust }, async () => {
  const text = [
    "use commandagi::design::schematic::*;",
    "use commandagi::design::schematic::resistor as r;",
    "",
    "fn document() -> El {",
    '    group("Aliased", [',
    '        r("R1").resistance("3k").sch_x(10).sch_y(10),',
    '        ground("#PWR1").sch_x(10).sch_y(20),',
    "    ])",
    "}",
    "",
  ].join("\n");
  const { edits, element } = editsOf(text);
  edits.insert(element("group"), element("r"), { tag: "resistor", props: [["name", "R9"], ["resistance", "10k"], ["sch_x", 30], ["sch_y", 10]], children: [] });
  const written = edits.text();
  assert.equal(
    written,
    text
      // The name is the file's own (`r`, the alias it already imports), so its `use` needs nothing added.
      .replace('        r("R1").resistance("3k").sch_x(10).sch_y(10),', '        r("R1").resistance("3k").sch_x(10).sch_y(10),\n        r("R9").resistance("10k").sch_x(30).sch_y(10),'),
  );
  // The edited file is a file that compiles, and it declares the part the edit added beside the aliased one.
  const run = await runCode("Aliased.sch.rs", written);
  assert.ok(run.graph.nodes.R9, `the edited file declares R9: ${JSON.stringify(Object.keys(run.graph.nodes))}`);
  assert.ok(run.graph.nodes.R1, 'the aliased call is still the part it was');
});

test("a file that calls its vocabulary only through an aliased name writes the new element by that alias, and needs no second import", { skip }, () => {
  const text = [
    "use commandagi::design::schematic::resistor as r;",
    "use commandagi::design::schematic::ground;",
    "use commandagi::design::schematic::group;",
    "use commandagi::design::El;",
    "",
    "fn document() -> El {",
    '    group("Aliased", [',
    '        r("R1"),',
    '        ground("#PWR1"),',
    "    ])",
    "}",
    "",
  ].join("\n");
  const { edits, element } = editsOf(text);
  edits.insert(element("group"), element("r"), { tag: "resistor", props: [["name", "R9"]], children: [] });
  assert.equal(edits.text(), text.replace('        r("R1"),', '        r("R1"),\n        r("R9"),'));
});

test("a children list that is an expression built elsewhere is refused by name, not guessed at", { skip }, () => {
  const text = [
    "use commandagi::design::schematic::*;",
    "",
    "fn document() -> El {",
    '    let parts = [resistor("R1"), ground("#PWR1")];',
    '    group("Built", parts)',
    "}",
    "",
  ].join("\n");
  const { edits, element } = editsOf(text);
  edits.insert(element("group"), null, { tag: "resistor", props: [["name", "R9"]], children: [] });
  assert.throws(
    () => edits.text(),
    (e: unknown) =>
      e instanceof CodeRefusal &&
      e.message === "the children of the group(…) in line 5 are one expression, not a list: write them as a list ([…]) in the code",
  );
});

test("a Rust file declares its own params, and a run's inputs take their place", { skip: skipRust }, async () => {
  const text = [
    "use commandagi::design::params::param;",
    "use commandagi::design::schematic::*;",
    "",
    "fn document() -> El {",
    '    let ohms = param("ohms", 3000.0).unit("ohm").min(1.0).number();',
    '    group("Divider", [resistor("R1").resistance(format!("{ohms}")).sch_x(10).sch_y(10)])',
    "}",
    "",
  ].join("\n");
  const base = await runCode("Divider.sch.rs", text);
  assert.deepEqual(base.params, { ohms: { default: 3000, unit: "ohm", min: 1 } });
  assert.equal(base.graph.nodes.R1!.inputs.value, "3000");
  const given = await runCode("Divider.sch.rs", text, { ohms: 4700 });
  assert.equal(given.graph.nodes.R1!.inputs.value, "4700");
});
