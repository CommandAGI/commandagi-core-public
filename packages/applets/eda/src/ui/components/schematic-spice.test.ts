import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { buildCircuit } from "../../model/circuit";
import { attachedSpiceRefusal } from "../../model/spice-bindings";

/** Execute the actual component action body, with only external IO/render callbacks supplied. */
function action(name: string, values: Record<string, unknown>) {
  const source = ts.createSourceFile(
    "SchEditor.tsx",
    readFileSync(new URL("./SchEditor.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let found: ts.FunctionDeclaration | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(found, `actual ${name} action exists`);
  const code = ts.transpileModule(`${found.getText(source)}\nreturn ${name};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(...Object.keys(values), code)(
    ...Object.values(values),
  ) as () => Promise<void> | void;
}

test("actual attached schematic export refuses native bindings before generating or exporting a deck", async () => {
  const graph = buildCircuit({
    id: "native-macro",
    parts: [{ ref: "U1", pins: [], spiceInstances: [{ id: "A", model: "MODEL", terminals: {} }] }],
    nets: [],
  });
  const spiceRefusal = attachedSpiceRefusal(graph);
  assert.match(spiceRefusal!, /eda_simulate_board.*spiceLibraryFileId/);
  let generated = 0,
    exported = 0;
  const notices: string[] = [];
  const run = action("exportSpiceAction", {
    docRef: { current: {} },
    name: "test",
    spiceRefusal,
    showToast: (text: string) => notices.push(text),
    exportSpice: () => {
      generated++;
      return { netlist: "different circuit", warnings: [] };
    },
    setSpice: () => {},
    onExport: async () => {
      exported++;
    },
  });
  await run();
  assert.equal(generated, 0);
  assert.equal(exported, 0);
  assert.deepEqual(notices, [spiceRefusal]);
});

test("actual simulation action refuses bound packages and still opens ordinary attached schematic decks", () => {
  for (const spiceRefusal of ["Use eda_simulate_board with spiceLibraryFileId", undefined]) {
    let generated = 0,
      opened = 0;
    const notices: string[] = [];
    action("simulateAction", {
      docRef: { current: {} },
      name: "test",
      spiceRefusal,
      showToast: (text: string) => notices.push(text),
      exportSpice: () => {
        generated++;
        return { netlist: "deck", warnings: [] };
      },
      setSpice: () => {},
      setShowSim: (show: boolean) => {
        if (show) opened++;
      },
    })();
    assert.equal(generated, spiceRefusal ? 0 : 1);
    assert.equal(opened, spiceRefusal ? 0 : 1);
    assert.deepEqual(notices, spiceRefusal ? [spiceRefusal] : []);
  }
  const source = readFileSync(new URL("../EdaEditor.tsx", import.meta.url), "utf8");
  assert.match(
    source,
    /<SchEditor\s+spiceRefusal=\{attachedSpiceRefusal\(doc\)\}/,
    "the actual shell supplies the native document boundary",
  );
});
