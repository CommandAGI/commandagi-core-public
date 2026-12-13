// The /optimize core: run a 3D document's parametric optimization spec HEADLESS, using the real OCC
// rebuild loop (the same opt-run driver the browser editor uses, vendored). Each evaluation rebuilds the
// solid + measures it, so the tuned parameters match what a user would get in the editor.
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { runOptimization } from "@commandagi/app-3d-design/ui/model/targets/opt-run";
import { runSceneConstraintSolve } from "@commandagi/app-3d-design/ui/model/targets/scene-run";
import { getKernel } from "./kernel.js";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";

export interface OptimizeResult {
  docText: string;
  residuals: unknown[];
  converged: boolean;
  evaluations: number;
  note?: string;
  sceneStatus?: "satisfied" | "unsatisfied" | "refused";
}

export async function optimizeThreeD(
  docText: string,
  mode: "optimization" | "scene" = "optimization",
  signal?: AbortSignal,
  materials: readonly EngineeringMaterial[] = [],
): Promise<OptimizeResult> {
  signal?.throwIfAborted();
  if (mode !== "optimization" && mode !== "scene") throw new Error("Unknown 3D solve mode");
  const doc = deserializeDocument(docText);
  if (mode === "scene") {
    const result = runSceneConstraintSolve(doc, await getKernel());
    return {
      docText: result.status === "satisfied" ? serializeDocument(result.doc) : docText,
      sceneStatus: result.status,
      residuals: result.residuals,
      converged: result.status === "satisfied",
      evaluations: result.evaluations,
      ...(result.error ? { note: result.error } : {}),
    };
  }
  const spec = doc.optimization;
  if (!spec || !spec.params?.length || !spec.objectives?.length) {
    return {
      docText,
      residuals: [],
      converged: true,
      evaluations: 0,
      note: "no optimization spec (params + objectives) on the document",
    };
  }
  const kernel = await getKernel();
  const result = await runOptimization(doc, kernel, spec, 120, signal, materials);
  return {
    docText: serializeDocument(result.doc),
    residuals: result.residuals,
    converged: result.converged,
    evaluations: result.evaluations,
  };
}
