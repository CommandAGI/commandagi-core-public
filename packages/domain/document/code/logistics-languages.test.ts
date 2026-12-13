// A SUPPLIER AND A LOGISTICS PLAN IN PYTHON AND IN RUST — the shipped twins (examples/
// sourcing-routes/code) run as the sandbox runs them (Pyodide; the local host's Rust compile) and declare the
// document their TSX twin declares, with the twins' refs, which are by their own folder.
//
// Run:  cd packages/domain/document && node --import tsx --test code/logistics-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);
const KIT = "working/home+user-commandagi+examples/sourcing-routes";
const read = async (rel: string): Promise<Doc> => (await runCodeDocument<Doc>(rel, readFileSync(repo(`${KIT}/${rel}`), "utf8"), run)).doc ?? {};
/** The TSX twin's plan with its refs as the twin in code/ writes them (one folder down). */
const fromCode = (plan: Doc) => ({ ...plan, boms: plan.boms.map((b: Doc) => ({ ...b, ref: `../${b.ref}` })), routes: plan.routes.map((r: Doc) => ({ ...r, supplier: `../${r.supplier}` })) });

for (const [lang, noToolchain] of [["py", skipPython], ["rs", skipRust]] as const) {
  test(`the tile kit's plan and JLCPCB in ${lang} declare what the TSX declares`, { skip: noToolchain }, async () => {
    const plan = await read("Tile kit.logistics.tsx");
    assert.deepEqual(await read(`code/Tile kit.logistics.${lang}`), fromCode(plan));
    assert.deepEqual(await read(`code/jlcpcb.supplier.${lang}`), await read("suppliers/jlcpcb.supplier.tsx"));
  });
}
