/**
 * A STEP file's semantic PMI through CommandAGI and back (docs/engineering.md § PMI in STEP): the file placed by a
 * `.3d.tsx` (`<externalPart importer="step">`) whose annotations are its PMI, written as code, read back by the SDK,
 * rebuilt by the service's kernel and exported as STEP with its PMI; the export's PMI graph held to the file's.
 *
 *   node --import tsx step-pmi-roundtrip.ts <folder of .stp files> [part of a name]
 *
 * prints, for each file, what was not read, what was not written, and the graph's nodes that differ. With `OUT=<folder>`
 * it also writes each export there under the file's name, for a reader that is not ours
 * (`scripts/workbench/cad/step_pmi_read.py`).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { linkedFileKey } from "@commandagi/3d-core/linked-assets";
import { importStepPmi } from "@commandagi/3d-core/step-pmi";
import { graphDifference, pmiGraph } from "@commandagi/3d-core/step-pmi-graph";
import { documentOfGraph, emptyThreeD, writeBackThreeD } from "@commandagi/app-3d-design/ui/model/code-source";
import { exportDocument } from "../src/kernel-ops.js";

export interface RoundTrip {
  /** The `.3d.tsx` the import writes. */
  code: string;
  annotations: number;
  unread: string[];
  unplaced: { id: string; reason: string }[];
  /** The graph's roots only the file has, and only the export has. */
  onlyBefore: string[];
  onlyAfter: string[];
  /** The export. */
  step: string;
}

/** One file through the import, the code, the kernel and the export. */
export async function roundTrip(fileName: string, text: string): Promise<RoundTrip> {
  const name = basename(fileName).replace(/\.(stp|step)$/i, "");
  const ref = { id: "part", name, type: "externalPart" as const, fileName, importer: "step" as const, operation: "new" as const, placement: { position: [0, 0, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: 1 } };
  const empty = emptyThreeD(name);
  const { doc, unread } = importStepPmi(addFeature(empty, ref as never), text);
  const written = writeBackThreeD("", { id: "", nodes: {} }, empty, doc, name);
  if (written.kind !== "ok") throw new Error(`the import's .3d.tsx was not written: ${written.reason}`);
  const back = documentOfGraph(runCodeSource({ path: `${name}.3d.tsx`, source: written.text, inputs: {} }).graph);
  const out = await exportDocument({ docText: serializeDocument(back), parts: { [linkedFileKey(ref)]: { format: "step", data: text } }, format: "step" });
  const diff = graphDifference(pmiGraph(text), pmiGraph(out.content));
  return { code: written.text, annotations: back.annotations?.length ?? 0, unread, unplaced: out.pmi?.unplaced ?? [], onlyBefore: diff.onlyA, onlyAfter: diff.onlyB, step: out.content };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, only] = process.argv.slice(2);
  if (!dir) throw new Error("give the folder of .stp files");
  for (const f of readdirSync(dir).filter((f) => /\.(stp|step)$/i.test(f) && (!only || f.includes(only))).sort()) {
    const t0 = Date.now();
    try {
      const r = await roundTrip(f, readFileSync(join(dir, f), "utf8"));
      if (process.env.OUT) writeFileSync(join(process.env.OUT, f), r.step);
      const whole = !r.unread.length && !r.unplaced.length && !r.onlyBefore.length && !r.onlyAfter.length;
      console.log(`${whole ? "whole" : "PARTIAL"} ${f}: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${pmiGraph(readFileSync(join(dir, f), "utf8")).nodes.length} roots, ${r.annotations} annotations, unread ${r.unread.length}, unplaced ${r.unplaced.length}, only before ${r.onlyBefore.length}, only after ${r.onlyAfter.length}`);
      for (const u of r.unread) console.log(`   unread: ${u}`);
      for (const u of r.unplaced) console.log(`   unplaced: ${u.id}: ${u.reason}`);
      for (const n of r.onlyBefore.slice(0, Number(process.env.SHOW ?? 0))) console.log(`   - ${n.slice(0, 400)}`);
      for (const n of r.onlyAfter.slice(0, Number(process.env.SHOW ?? 0))) console.log(`   + ${n.slice(0, 400)}`);
    } catch (e) {
      console.log(`FAILED ${f}: ${(e as Error).message.slice(0, 400)}`);
    }
  }
  process.exit(0);
}
