import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { isBoardCodeFormat, linkedModelFormat } from "@commandagi/3d-core/linked-assets";
import { runInWorker } from "@commandagi/document/code";
import { importCircuitFile, type ReadRelative } from "../../model/files";
import { openCodeDocument, type CodeDeps } from "../../model/code-document";
import { projectPcbToThreeD } from "./board-3d-bridge";

/** A board in code runs in the page's sandbox (a fresh worker per run). */
const workerRun: CodeDeps["run"] = async (path, source, inputs) => (await runInWorker({ path, source, inputs: inputs ?? {} })).graph;

/**
 * A board linked into a 3D assembly, with its pads and copper: a board in code (`.pcb.tsx`, `.pcb.jsx`, `.pcb.py` or
 * `.pcb.rs`, run with the schematic it names, read beside it) or a KiCad board (imported).
 */
export async function decodeLinkedBoard(
  bytes: ArrayBuffer,
  ref: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "importer">,
  readCompanion?: ReadRelative,
  run: CodeDeps["run"] = workerRun,
) {
  const format = linkedModelFormat(ref);
  if (format !== "kicad_pcb" && !isBoardCodeFormat(format)) return null;
  const name = (ref.fileName ?? "").split(/[?#]/, 1)[0]!.split("/").pop() || `linked.${format}`;
  const doc =
    format === "kicad_pcb"
      ? await importCircuitFile(bytes, name, readCompanion)
      : (
          await openCodeDocument(name, new TextDecoder().decode(bytes), {
            read: async (path) => {
              const raw = readCompanion ? await readCompanion(path) : null;
              return raw ? new TextDecoder().decode(raw) : null;
            },
            run,
          })
        ).graph;
  const projection = projectPcbToThreeD(doc);
  return {
    document: projection.document,
    warnings: [
      ...(projection.layers.refusal ? [projection.layers.refusal] : []),
      ...projection.conductors.refusals.map((issue) => `${issue.conductor}: ${issue.reason}`),
      ...projection.pads.refusals.map((issue) => `${issue.footprint}: ${issue.reason}`),
    ],
  };
}
