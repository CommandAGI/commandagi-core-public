// 3D board model adapter — a thin wrapper over the PURE app-eda generators (eda/lib/export/model3d). Given a
// .kicad_pcb, it imports the board (the one KiCad door, `model/kicad-import`) and writes it as Wavefront OBJ or STEP.
//
// This service carries no OCC or other native dependency. Its STEP is the assembly `boardStep` writes: the board with
// its holes and a body per part. The service is handed the board's text and no other file, so it reads no part's 3D
// model: each part is a bounding body, and the report says so. The 3d-design-eval service reads that STEP with
// OpenCascade (its `/eval { step }` path) to draw the board, so the 3D board render uses the one 3D kernel. The Worker
// client (deployments/platform/cloudflare/api-worker/src/eda-eval.ts `edaEvalRender3d`) chains the two.
import { projectBoard } from "@commandagi/app-eda/lib/model/board-view";
import { importKicad } from "@commandagi/app-eda/model/kicad-import";
import { boardStep, exportObj, type BoardStepReport } from "@commandagi/app-eda/lib/export/model3d";

export type Model3dFormat = "obj" | "step";

export interface Model3dResult {
  format: Model3dFormat;
  /** The generated model as text (OBJ / STEP are both text formats). */
  content: string;
  /** What a STEP holds and what it leaves out (each part's body, the holes, the omissions). */
  report?: BoardStepReport;
}

export async function boardModel3d(pcb: string, format: Model3dFormat): Promise<Model3dResult> {
  const doc = projectBoard(importKicad({ pcbText: pcb }, { id: "board" }).graph);
  if (format === "obj") {
    return { format, content: exportObj(doc) };
  }
  const step = boardStep(doc);
  return { format: "step", content: step.text, report: step.report };
}
