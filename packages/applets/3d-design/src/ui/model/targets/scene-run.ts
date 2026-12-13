/** The production scene solve: portable source solve, then actual geometry admission before commit. */
import {
  solveSceneConstraints,
  sceneConstraintResiduals,
  type SceneSolveResult,
} from "@commandagi/3d-core/scene-constraints";
import { modifyMesh } from "@commandagi/3d-core/mesh-modifiers";
import { rebuild } from "../rebuild";
import { renderMeshes } from "../render-meshes";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Kernel } from "../../kernel";

export function runSceneConstraintSolve(
  doc: ThreeDDocument,
  kernel: Kernel | null,
): SceneSolveResult {
  const result = solveSceneConstraints(doc);
  if (result.status !== "satisfied") return result;
  try {
    // The canonical modifier validator rejects collapsed/invalid authored meshes. A zero-distance
    // operation validates without baking its result or replacing the editable source.
    const checked = new Set<string>();
    for (const p of doc.sceneConstraints!.variables) {
      const feature = result.doc.features[p.featureId];
      if (feature?.type === "meshBody" && !checked.has(feature.id)) {
        modifyMesh(feature, { kind: "displace", distance: 0 });
        checked.add(feature.id);
      }
    }
    const admit = (): SceneSolveResult => {
      const built = rebuild(structuredClone(result.doc), kernel);
      const failures = Object.entries(built.errors);
      if (failures.length)
        throw new Error(
          `Scene candidate did not rebuild: ${failures
            .map(([id]) => id)
            .slice(0, 8)
            .join(", ")}`,
        );
      renderMeshes(built); // validates actual placed output ranges, not only unplaced source numbers
      const residuals = sceneConstraintResiduals(built.doc);
      if (!residuals.every((r) => r.satisfied))
        return {
          ...result,
          status: "unsatisfied",
          doc,
          residuals,
          error: "The rebuilt geometry does not satisfy every scene relation",
        };
      return { ...result, residuals };
    };
    // Admission retains source numbers only. Every native shape and query allocation is temporary,
    // including solids unrelated to the relation that the full document rebuild visits.
    if (!kernel) return admit();
    if (!kernel.occ.withTemporaryShapes)
      throw new Error("Scene admission requires a native lifetime scope");
    return kernel.occ.withTemporaryShapes(admit);
  } catch (error) {
    return {
      ...result,
      status: "refused",
      doc,
      error: error instanceof Error ? error.message : "Scene geometry admission failed",
    };
  }
}
