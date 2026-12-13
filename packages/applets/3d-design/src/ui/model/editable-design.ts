// WHETHER A DESIGN FOLDER'S 3D DOCUMENTS IN CODE TAKE AN EDIT FROM THE 3D EDITOR (docs/mech-engineer.md § the gates):
// the assembly's first placement moved one millimetre, and in each printed part one feature (a box or a cylinder)
// moved half a millimetre, each written back into its file by the editor's own write-back, the new text running to the
// edited document. The mechanical engineer's `editable` gate runs it (`node --import tsx editable-design.ts <folder>
// <Stem>.3d.tsx`); engineered-designs.test.ts holds the landed designs to it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { updateFeature } from "@commandagi/3d-core/document";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph, threeDMeaning, writeBackThreeD } from "./code-source";

/** The kit's files a design imports, by the paths its files name them from their own folders. */
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lib = path.join(dir, "lib");
  for (const n of existsSync(lib) ? readdirSync(lib) : []) {
    const text = readFileSync(path.join(lib, n), "utf8");
    out[`lib/${n}`] = text;
    out[`../lib/${n}`] = text;
  }
  return out;
}
const run = (rel: string, text: string, files: Record<string, string>) => {
  const graph = runCodeSource({ path: rel, source: text, inputs: {}, files }).graph;
  return { graph, doc: documentOfGraph(graph) };
};
/** Why the edit is not written back, or null. */
function refusal(rel: string, text: string, files: Record<string, string>, edit: (d: ThreeDDocument) => ThreeDDocument): string | null {
  const { graph, doc } = run(rel, text, files);
  const after = edit(structuredClone(doc));
  const r = writeBackThreeD(text, graph, doc, after, path.basename(rel));
  if (r.kind !== "ok") return `${rel}: the 3D editor cannot write an edit back: ${r.reason}`;
  if (threeDMeaning(run(rel, r.text, files).doc) !== threeDMeaning(after)) return `${rel}: the edited file does not declare the edited document`;
  return null;
}

/** The folder's problems, and how many printed parts were edited. */
export function editableDesign(dir: string, stem: string): { problems: string[]; printed: number } {
  const files = filesOf(dir), problems: string[] = [];
  const text = readFileSync(path.join(dir, stem), "utf8");
  const one = (rel: string, t: string, edit: (d: ThreeDDocument) => ThreeDDocument) => {
    try {
      const why = refusal(rel, t, files, edit);
      if (why) problems.push(why);
    } catch (e) {
      problems.push(`${rel}: ${(e as Error).message}`);
    }
  };
  one(stem, text, (d) => {
    const place = Object.values(d.features).find((f) => f.type === "externalPart") as Extract<Feature, { type: "externalPart" }>;
    const p = place.placement!;
    return updateFeature(d, place.id, { placement: { ...p, position: [p.position[0] + 1, p.position[1], p.position[2]] } } as Partial<Feature>);
  });
  let printed = 0;
  for (const n of readdirSync(path.join(dir, "parts")).filter((f) => f.endsWith(".3d.tsx"))) {
    const rel = `parts/${n}`, own = readFileSync(path.join(dir, rel), "utf8");
    let doc: ThreeDDocument;
    try {
      doc = run(rel, own, files).doc;
    } catch (e) {
      problems.push(`${rel}: ${(e as Error).message}`);
      continue;
    }
    if (!Object.values(doc.bodyMeta ?? {}).some((m) => m.engineering?.process === "fdm-printing")) continue;
    printed++;
    const f = Object.values(doc.features).find((x) => x.type === "box" || x.type === "cylinder") as Extract<Feature, { type: "box" }> | undefined;
    if (!f) {
      problems.push(`${rel}: no box or cylinder to move`);
      continue;
    }
    one(rel, own, (d) => updateFeature(d, f.id, { center: [f.center[0], f.center[1], f.center[2] + 0.5] } as Partial<Feature>));
  }
  return { problems, printed };
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [dir, stem] = process.argv.slice(2);
  process.stdout.write(`${JSON.stringify(editableDesign(dir!, stem!))}\n`);
}
