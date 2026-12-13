import { renderMeshes } from "@commandagi/app-3d-design/ui/model/render-meshes";
// Headless simulation of a design: a 3D document (its graph) → the one simulation format (a `.sim.json` scene,
// docs/formats.md § simulations) → the one engine, with no browser. The same compiler the editor calls
// (`@commandagi/app-3d-design/sim/compile`), fed geometry from a headless rebuild with the same OCC kernel.
import { buildFailures, type BuildFailure } from "@commandagi/3d-core/build-status";
import { activeSolvers, type DynPhase } from "@commandagi/3d-core/phase";
import {
  documentToSimScene,
  boundingSphere,
  type BodyGeom,
  type SimScene,
} from "@commandagi/app-3d-design/sim/compile";
import { EngineWorld, ensureRapier } from "@commandagi/app-3d-design/sim/engine-world";
import { rebuildDocument, type LinkedParts } from "./rebuilds.js";
import { placedFile } from "@commandagi/3d-core/linked-parts";
import { withPlacedScenes } from "@commandagi/world/placed-scenes.js";

/**
 * The document with the scenes its `<externalPart … scene />` placements bring (world/placed-scenes.js), from the
 * documents the build placed. The request names its files by their paths from the document's folder.
 */
function withScenes(doc: Parameters<typeof documentToSimScene>[0], placed: Record<string, Parameters<typeof documentToSimScene>[0]>) {
  const read = (f: { path?: string; fileName?: string }) => {
    const d = placedFile(placed, f as never);
    return d ? { doc: d, at: f.path ?? f.fileName ?? "" } : null;
  };
  return withPlacedScenes(doc, { at: null, read });
}

export interface SimCompileResult {
  /** The `.sim.json` scene: what the cloud sim host and the workbench's simulation editor run. */
  spec: SimScene;
  /** How many document bodies made it into the scene — 0 means "nothing to simulate". */
  bodies: number;
  /** Solver families live at the requested phase. */
  enabled: unknown;
  /** What the document asked for that the format has no counterpart for yet. */
  unmapped: string[];
  errors: Record<string, string>;
  /** `errors` as a list. Not empty: the scene is of a build that is not whole. */
  failures: BuildFailure[];
}

/** Rebuild `docText` headlessly and compile it for `phase` (default `simulation`). */
export async function simSpecFromDoc(docText: string, phase: DynPhase = "simulation", parts?: LinkedParts): Promise<SimCompileResult> {
  const { doc: own, result, placed: placedDocs } = await rebuildDocument(docText, parts);
  const { doc, stated } = withScenes(own, placedDocs);
  const geoms: BodyGeom[] = [];
  const nativeIds = new Set(result.meshBodies.map((body) => body.id));
  for (const body of renderMeshes(result)) {
    const { positions, indices } = body.mesh;
    const { center, radius } = boundingSphere(positions);
    const isMesh = nativeIds.has(body.id);
    geoms.push({
      featureId: isMesh ? body.featureIds[0]! : body.id,
      featureLineage: body.featureIds,
      bodyId: body.id,
      center,
      radius,
      vertices: new Float32Array(positions),
      indices: new Uint32Array(indices),
      ...("sourceUv" in body.mesh && body.mesh.sourceUv ? { uv: body.mesh.sourceUv } : {}),
      ...("sourceVertex" in body.mesh && body.mesh.sourceVertex ? { sourceVertex: body.mesh.sourceVertex } : {}),
      isMesh,
      ...("physics" in body.mesh && body.mesh.physics ? { physics: body.mesh.physics } : {}),
    });
  }
  const compiled = documentToSimScene(doc, geoms, { phase, stated });
  return { spec: compiled.scene, bodies: compiled.bodies.length, enabled: activeSolvers(doc.dynamics, phase), unmapped: compiled.unmapped, errors: result.errors as Record<string, string>, failures: buildFailures(result.doc, result.errors as Record<string, string>) };
}

export interface SimRunResult extends SimCompileResult {
  /** Simulated seconds actually advanced. */
  seconds: number;
  steps: number;
  /** Final rigid-body state: bodyId → translation delta from rest (mm) + orientation quaternion. */
  rigid: Record<string, { dp: [number, number, number]; q: [number, number, number, number] }>;
}

/** BATCH simulation, headless: run the compiled scene for `seconds` on the one engine and report the end state. */
export async function runSimHeadless(docText: string, phase: DynPhase = "simulation", seconds = 1, fps = 60, parts?: LinkedParts): Promise<SimRunResult> {
  const { doc: own, result, placed: placedDocs } = await rebuildDocument(docText, parts);
  const { doc, stated } = withScenes(own, placedDocs);
  const geoms: BodyGeom[] = [];
  const nativeIds = new Set(result.meshBodies.map((body) => body.id));
  for (const body of renderMeshes(result)) {
    const { positions, indices } = body.mesh;
    const { center, radius } = boundingSphere(positions);
    const isMesh = nativeIds.has(body.id);
    geoms.push({ featureId: isMesh ? body.featureIds[0]! : body.id, featureLineage: body.featureIds, bodyId: body.id, center, radius, vertices: new Float32Array(positions), indices: new Uint32Array(indices), ...("sourceUv" in body.mesh && body.mesh.sourceUv ? { uv: body.mesh.sourceUv } : {}), ...("sourceVertex" in body.mesh && body.mesh.sourceVertex ? { sourceVertex: body.mesh.sourceVertex } : {}), isMesh, ...("physics" in body.mesh && body.mesh.physics ? { physics: body.mesh.physics } : {}) });
  }
  const compiled = documentToSimScene(doc, geoms, { phase, stated });
  await ensureRapier();
  const world = new EngineWorld(compiled);
  try {
    const dt = 1 / Math.max(1, fps), steps = Math.max(0, Math.round(Math.max(0, seconds) / dt));
    for (let i = 0; i < steps; i++) world.step(dt);
    return { spec: compiled.scene, bodies: compiled.bodies.length, enabled: activeSolvers(doc.dynamics, phase), unmapped: compiled.unmapped, errors: result.errors as Record<string, string>, failures: buildFailures(result.doc, result.errors as Record<string, string>), seconds: world.engine.t, steps: world.engine.steps, rigid: world.frame().rigid };
  } finally {
    world.dispose();
  }
}
