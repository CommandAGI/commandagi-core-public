import assert from "node:assert/strict";
import { test } from "node:test";

import { partRefToFileRef, threeDReferences, threeDResolver } from "./references";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import type { FileRef } from "@commandagi/document/references";
import { threeDCode } from "./ui/model/data-files";
import { documentOfGraph } from "./ui/model/code-source";
import { linkedPartPath } from "./ui/model/linkedPartSource";
import { closeLanguages, runCode, skipPython } from "@commandagi/document/code/languages.test-util";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";

after(closeLanguages);

const component = (over: Partial<ExternalPartRef>): ExternalPartRef => ({
  id: "c1",
  type: "externalPart",
  name: "Component",
  operation: "add",
  placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  ...over,
});

test("a 3D document component (.3d.tsx) is a 3d part ref with no importer", () => {
  const ref = partRefToFileRef(component({ path: "parts/Bracket.3d.tsx", fileName: "Bracket.3d.tsx" }));
  assert.equal(ref.role, "part");
  assert.equal(ref.kind, "3d");
  assert.equal(ref.importer, undefined);
  assert.deepEqual(ref.locator, { by: "relative", path: "parts/Bracket.3d.tsx" });
});

test("a foreign component carries its importer and the model kind", () => {
  // The Sensor mount fixture's shape: an explicit importer on a `.stl`.
  const ref = partRefToFileRef(
    component({ fileId: "drive-2", fileName: "M3 standoff.stl", importer: "stl" }),
  );
  assert.equal(ref.kind, "model");
  assert.equal(ref.importer, "stl");
});

test("a component whose format cannot be named claims NEITHER a kind nor an importer", () => {
  // Claiming `kind: "3d"` here would tell the bundle that a `.edax` ZIP is a 3D document, which puts its bytes in
  // front of the 3D document's reader.
  const ref = partRefToFileRef(component({ path: "Sensor board.edax", fileName: "Sensor board.edax" }));
  assert.equal(ref.kind, undefined);
  assert.equal(ref.importer, undefined);
  assert.equal(ref.role, "part");
  // The file is still pulled into the bundle — what is withheld is the CLAIM about what it is.
  assert.deepEqual(ref.locator, { by: "relative", path: "Sensor board.edax" });
});

test("a board in code is a linked part in the language it is written in — `.pcb.py` resolves, not just `.pcb.tsx`", () => {
  // The general engine writes a board in TSX, Python and Rust. The resolver names the format, and the format
  // says which language the board is run in; `.pcb.tsx` alone would leave a `.pcb.py` board unlinked.
  for (const [name, format] of [
    ["Divider.pcb.tsx", "pcb.tsx"],
    ["Divider.pcb.jsx", "pcb.jsx"],
    ["Divider.pcb.py", "pcb.py"],
    ["Divider.pcb.rs", "pcb.rs"],
  ] as const) {
    const ref = partRefToFileRef(component({ path: `boards/${name}`, fileName: name }));
    assert.equal(ref.kind, "model", `${name} is a model part`);
    assert.equal(ref.importer, format, `${name} carries its language`);
  }
});

test("threeDReferences drops nothing — an unreadable component is still a declared reference", () => {
  // `resolveProject` swallows a throwing resolver and discards EVERY ref of the document with it, so
  // refusing here would hide the good components too. One unreadable component costs one claim.
  const doc = {
    features: {
      good: component({ id: "good", fileName: "Bracket.3d.tsx" }),
      bad: component({ id: "bad", fileName: "Sensor board.edax" }),
    },
  } as unknown as ThreeDDocument;
  const refs = threeDReferences(doc);
  assert.equal(refs.length, 2);
  // Addressed by NAME, not by index. A reference set has no order of its own, and the list this
  // returns is a presentation projection — asserting a position here would be asserting a fact the
  // document does not state.
  const byName = (n: string) => refs.find((r) => r.locator.by === "name" && r.locator.name === n);
  assert.equal(byName("Bracket.3d.tsx")?.kind, "3d");
  assert.ok(byName("Sensor board.edax"), "the unreadable one is still declared");
  assert.equal(byName("Sensor board.edax")?.kind, undefined);
});

test("the resolver reads an assembly's code (and nothing else)", () => {
  const doc = {
    id: "asm",
    name: "Assembly",
    units: "mm",
    planes: {},
    features: { good: component({ id: "good", fileName: "Bracket.3d.tsx", path: "parts/Bracket.3d.tsx" }) },
    parameters: {},
    bodyMeta: {},
    isAssembly: true,
  } as unknown as ThreeDDocument;
  const code = threeDCode(doc, "Assembly");
  if (code.kind !== "ok") assert.fail(code.reason);
  const refs = threeDResolver.references({} as never, code.text) as FileRef[];
  assert.equal(refs.length, 1);
  assert.equal(refs[0]!.kind, "3d");
  assert.deepEqual(refs[0]!.locator, { by: "relative", path: "parts/Bracket.3d.tsx" });
  // JSON is not code: a document in any other shape declares nothing here.
  assert.deepEqual(threeDResolver.references({} as never, JSON.stringify({ format: "commandagi-document", kind: "3d", body: doc })) as FileRef[], []);
});

/** An assembly whose one component is `parts/Bracket.3d.tsx`, as the editor writes it in each language. */
const ASSEMBLY = {
  id: "asm",
  name: "Assembly",
  units: "mm",
  planes: {},
  features: {
    c1: component({ id: "c1", name: "Bracket", fileName: "Bracket.3d.tsx", path: "parts/Bracket.3d.tsx" }),
  },
  parameters: {},
  bodyMeta: {},
  isAssembly: true,
} as unknown as ThreeDDocument;

test("a .3d.py and a .3d.rs declare no references to the read, and both name the part in their own spelling", () => {
  // The design call of 2026-10-25 (docs/next.md §12): the scan is JSX only. Python's and Rust's elements are known
  // only from their run — Python's `ast` and Rust's `syn` make the map — and a resolver is pure and synchronous, so a
  // JavaScript reader of either language would be a second parser. The files DO declare the part; it is this read
  // that cannot see it. Both facts are asserted so neither can change silently.
  const py = threeDCode(ASSEMBLY, "Assembly", { language: "py" });
  const rs = threeDCode(ASSEMBLY, "Assembly", { language: "rs" });
  const tsx = threeDCode(ASSEMBLY, "Assembly");
  for (const w of [py, rs, tsx]) if (w.kind !== "ok") assert.fail(w.reason);
  const text = (w: typeof py) => (w.kind === "ok" ? w.text : "");

  assert.match(text(py), /externalPart\(/);
  assert.match(text(py), /path="parts\/Bracket\.3d\.tsx"/);
  assert.match(text(rs), /\.attr\("path", "parts\/Bracket\.3d\.tsx"\)/);
  assert.match(text(tsx), /path="parts\/Bracket\.3d\.tsx"/);

  const read = (name: string, body: string) =>
    threeDResolver.references({ name } as never, body) as FileRef[];
  assert.equal(read("Assembly.3d.tsx", text(tsx)).length, 1, "the same document in JSX is one reference");
  assert.deepEqual(read("Assembly.3d.py", text(py)), [], "a Python file declares none to the read");
  assert.deepEqual(read("Assembly.3d.rs", text(rs)), [], "a Rust file declares none to the read");
});

test(
  "a .3d.py's part, unseen by the read, is named when it runs — the open path reads it beside the file",
  { skip: skipPython },
  async () => {
    // The other half of the design call: "the run is the scan" for Python and Rust. The part the read cannot see is
    // in the document the file declares, and the address it gives is the one the open path reads (by path relative
    // to the assembly's folder, `linkedPartSource.ts`). Rust has the same path and is not run here.
    const py = threeDCode(ASSEMBLY, "Assembly", { language: "py" });
    if (py.kind !== "ok") assert.fail(py.reason);
    const doc = documentOfGraph((await runCode("Assembly.3d.py", py.text)).graph);
    const refs = threeDReferences(doc).filter((r) => r.role === "part");
    assert.equal(refs.length, 1, "the run declares the one linked part");
    assert.deepEqual(refs[0]!.locator, { by: "relative", path: "parts/Bracket.3d.tsx" });
    assert.equal(linkedPartPath(doc.features.c1 as ExternalPartRef), "parts/Bracket.3d.tsx");
  },
);

test("the seed's assembly resolves its linked parts from its code", () => {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware/Sensor mount.3d.tsx"), "utf8");
  const refs = threeDResolver.references({} as never, text) as FileRef[];
  const parts = refs.filter((r) => r.role === "part");
  assert.equal(parts.length, 5);
  const names = parts.map((r) => (r.locator.by === "name" ? r.locator.name : JSON.stringify(r.locator))).sort();
  assert.deepEqual(names, ["Mounting bracket.3d.tsx", "spacer.stl", "spacer.stl", "spacer.stl", "spacer.stl"]);
  assert.equal(parts.find((r) => r.locator.by === "name" && r.locator.name === "Mounting bracket.3d.tsx")?.kind, "3d");
  assert.equal(parts.filter((r) => r.importer === "stl").length, 4);
});

test("a Python or Rust assembly declares no references to this scan — its RUN is the scan", () => {
  // Design call (2026-10-25): this resolver reads JSX text only. Where a `.3d.py`/`.3d.rs` element is, is known from
  // the file's run (the graph's `meta.sourceMap`, made by Python's `ast` or Rust's `syn`), and a resolver does not run
  // code — it is pure and synchronous, called blind for every file of kind 3d. So the OPEN path, which runs the file,
  // resolves a Python or Rust assembly's linked parts; this scan answers "none" rather than guessing from text.
  const python = 'from commandagi.design.threed import external_part\nresult = external_part(name="Bracket", path="parts/Bracket.3d.tsx")\n';
  const rust = 'let result = external_part("Bracket").path("parts/Bracket.3d.tsx");\n';
  assert.deepEqual(threeDResolver.references({ name: "Assembly.3d.py" } as never, python) as FileRef[], []);
  assert.deepEqual(threeDResolver.references({ name: "Assembly.3d.rs" } as never, rust) as FileRef[], []);
});

// A nested assembly names its files from its own folder (`tiles/R1.3d.tsx` names `../models/tile-R1-board.step`): the
// resolver reads each from the file that holds it, at every depth, and a cycle is read once.
test("the references of a nest resolve from each file's own folder, at every depth", async () => {
  const { resolveProject } = await import("@commandagi/document/references");
  const place = (id: string, fileName: string, importer: string) =>
    `<externalPart id="${id}" name="${id}" fileName="${fileName}" importer="${importer}" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`;
  const code = (...els: string[]) => `export default () => (<assembly name="x">${els.join("")}</assembly>);`;
  const files = [
    { id: "h", name: "Helmet.3d.tsx", path: "cad", type: "3d", text: code(place("t", "tiles/R1.3d.tsx", "3d")) },
    { id: "r1", name: "R1.3d.tsx", path: "cad/tiles", type: "3d", text: code(place("board", "../models/tile-R1-board.step", "step"), place("back", "../Helmet.3d.tsx", "3d")) },
    { id: "b", name: "tile-R1-board.step", path: "cad/models", type: "model", text: "" },
  ];
  const bundle = await resolveProject(files[0] as never, {
    list: async (_scope: string, dir?: string) => files.filter((f) => f.path === dir) as never,
    readText: async (m: { id: string }) => files.find((f) => f.id === m.id)?.text ?? null,
  } as never);
  assert.deepEqual(bundle.files.map((f) => f.meta.id), ["h", "r1", "b"]);
  assert.deepEqual(bundle.unresolved, []);
});
