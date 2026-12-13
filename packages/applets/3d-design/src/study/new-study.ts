/**
 * The code a new study's file starts with: beside the section that makes the file, because this is the one part of the
 * study model that needs the document package's code writer. A headless reader of `./model` (the 3D design service's
 * study runner) reads the study, the faces and the picks; it never writes a file, so it never loads the writer's parser
 * (docs/formats.md § studies).
 */
import { writeBackDocument } from "@commandagi/document/code/documents";
import { FLOW_UNITS, STUDY_UNITS, WATER_NU, refineFor, type Study } from "./model";

/** A new study of `part` (its file name, beside the study): the code its file starts with. */
export function newStudyCode(studyName: string, part: string): string {
  const doc: Study = { kind: "structural", part, units: STUDY_UNITS, mesh: { order: 2, refine: refineFor(3) } };
  const out = writeBackDocument("study", "", null, doc, studyName.replace(/\.study\.(?:[jt]sx|py|rs)$/i, ""));
  if (out.kind !== "ok") throw new Error(out.reason);
  return out.text;
}

/** A new flow study of `part` (the fluid is `body`, water at 20 °C): its inlet and outlet are picked in the study mode. */
export function newFlowStudyCode(studyName: string, part: string, body?: string): string {
  const doc: Study = { kind: "flow", part, units: FLOW_UNITS, fluid: { nu: WATER_NU, ...(body ? { body } : {}) } };
  const out = writeBackDocument("study", "", null, doc, studyName.replace(/\.study\.(?:[jt]sx|py|rs)$/i, ""));
  if (out.kind !== "ok") throw new Error(out.reason);
  return out.text;
}
