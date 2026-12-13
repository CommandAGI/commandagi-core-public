import { renderMeshes } from "@commandagi/app-3d-design/ui/model/render-meshes";
// The /eval core: a 3D document (its graph) → rebuilt geometry → low-poly GLB + exact measure. Uses the vendored
// editor engine verbatim (deserialize from app-3d-design, rebuild from the web kernel), so what an agent
// gets headless matches what a user sees in the editor.
import { buildFailures, type BuildFailure } from "@commandagi/3d-core/build-status";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { meshesToGlb } from "./glb.js";
import { getKernel } from "./kernel.js";
import { linkedRequest, type LinkedParts } from "./rebuilds.js";

export interface EvalMeasure {
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  } | null;
  volume: number | null;
  exact: boolean;
}

export interface EvalResult {
  glb: Buffer;
  measure: EvalMeasure;
  bodies: number;
  meshTris: number;
  errors: Record<string, string>;
  /** `errors` as a list. Not empty: the picture and the measure are of a build that is not whole. */
  failures: BuildFailure[];
}

/** `parts`: the files the document places, which this service cannot read (`kernel-ops.ts` `LinkedParts`). */
export async function evalThreeD(docText: string, parts?: LinkedParts): Promise<EvalResult> {
  const kernel = await getKernel();
  const { doc, linked } = linkedRequest(docText, parts);
  const result = rebuild(doc, kernel as any, linked);
  const displayMeshes = renderMeshes(result);

  const glb = meshesToGlb(displayMeshes);
  const meshTris = displayMeshes.reduce((s: number, m: any) => s + m.mesh.indices.length / 3, 0);

  // Exact measure over the rebuilt solids (union the per-body bounds, sum the volumes).
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let any = false;
  let measurementsComplete = true;
  const measurementErrors: Record<string,string> = {};
  for (const body of result.bodies) {
    try {
      const bb = kernel.occ.getBoundingBox(body.shape);
      const bodyVolume = kernel.occ.getVolume(body.shape);
      if (![...bb.min, ...bb.max, bodyVolume, volume + bodyVolume].every(Number.isFinite)) throw new Error("nonfinite measurement");
      for (let k = 0; k < 3; k++) {
        if (bb.min[k] < min[k]) min[k] = bb.min[k];
        if (bb.max[k] > max[k]) max[k] = bb.max[k];
      }
      volume += bodyVolume;
      any = true;
    } catch {
      measurementsComplete = false;
      measurementErrors[`measure:${body.id}`] = "exact geometry measurement unavailable";
    }
  }
  // Mesh bounds are exact for their recorded vertices, but mesh volume is not an OCC measurement.
  // A mixed document cannot present a partial solid volume as the whole document's exact volume.
  for (const {mesh} of displayMeshes.slice(result.meshes.length)) {
    for(let i=0;i<mesh.positions.length;i+=3) for(let k=0;k<3;k++) {
      min[k]=Math.min(min[k],mesh.positions[i+k]);max[k]=Math.max(max[k],mesh.positions[i+k]);
    }
    any=true;
  }
  const boundingBox =
    any && Number.isFinite(min[0])
      ? {
          min,
          max,
          size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number],
        }
      : null;

  return {
    glb,
    measure: { boundingBox: measurementsComplete ? boundingBox : null, volume: measurementsComplete && any && !result.meshBodies.length ? volume : null, exact: measurementsComplete && !result.meshBodies.length },
    bodies: result.bodies.length + result.meshBodies.length,
    meshTris,
    errors: {...result.errors, ...measurementErrors} as Record<string, string>,
    failures: buildFailures(result.doc, {...result.errors, ...measurementErrors} as Record<string, string>),
  };
}

/**
 * Ingest a STEP body directly (no feature graph) → GLB + exact measure, using the SAME OCC kernel
 * and GLB packer as evalThreeD. This is the reuse hook the eda-eval service leans on: it generates a
 * board STEP in app-3d-design (pure), then routes it HERE so the 3D board preview is rendered by the one
 * 3D/OCC system — not a second, diverging 3D engine. OpenCASCADE reads the STEP (STEPControl_Reader),
 * we mesh each solid to positions/normals/indices, and pack the standard GLB.
 */
export async function evalStep(step: string): Promise<EvalResult> {
  const kernel = await getKernel();
  const handles = kernel.occ.importSTEP(step);

  // Mesh deflection: coarse enough for a fast, low-poly preview (matches the cad rebuild's intent).
  const DEFLECTION = 0.1;
  const meshes: {
    mesh: { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: ArrayLike<number> };
  }[] = [];
  let meshTris = 0;
  const errors: Record<string, string> = {};
  for (let i = 0; i < handles.length; i++) {
    try {
      const md = kernel.occ.mesh(handles[i], DEFLECTION);
      meshes.push({ mesh: { positions: md.positions, normals: md.normals, indices: md.indices } });
      meshTris += md.indices.length / 3;
    } catch (e) {
      errors[`shape${i}`] = String((e as Error)?.message || e);
    }
  }

  const glb = meshesToGlb(meshes);

  // Exact measure over the imported solids (union the per-shape bounds, sum the volumes).
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let any = false;
  for (const h of handles) {
    try {
      const bb = kernel.occ.getBoundingBox(h);
      for (let k = 0; k < 3; k++) {
        if (bb.min[k] < min[k]) min[k] = bb.min[k];
        if (bb.max[k] > max[k]) max[k] = bb.max[k];
      }
      volume += kernel.occ.getVolume(h);
      any = true;
    } catch {
      /* an unmeasurable shape still contributes its mesh */
    }
  }
  const boundingBox =
    any && Number.isFinite(min[0])
      ? {
          min,
          max,
          size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number],
        }
      : null;

  return {
    glb,
    measure: { boundingBox, volume: any ? volume : null, exact: true },
    bodies: handles.length,
    meshTris,
    errors,
    failures: Object.entries(errors).map(([feature, message]) => ({ feature, message })),
  };
}
