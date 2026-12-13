/**
 * A PLACED FILE BUILT ONCE, ANYWHERE: its root shapes as BRep text, its triangles and its observation (faces, edges,
 * vertices, volume and area), unplaced. A STEP or IGES file placed in an assembly is a source of instances
 * (`./instances.ts`): every body it makes is this, moved. So this is all of the work a file costs, and it is the same
 * whichever kernel worker made it: the page builds the sources of an assembly in several workers at once and keeps them
 * between opens, by the file's sha256 and the kernel's build (`eval/src/source-cache.ts`). A rebuild given one
 * (`RebuildOptions.sources`) reads its BRep text instead of the file, and its bodies are moved from it.
 */
import type { BodyObservation } from "@commandagi/3d-core/observation";
import type { MeshData, OccApi, ShapeHandle } from "../kernel/occ/api";
import { observedMass, observedTopology, withFaceGroups } from "./observe";

/** The chord tolerance of every body's triangles (mm). */
export const MESH_DEFLECTION = 0.1;

export interface BuiltSource {
  /** The file's root shapes as BRep text: one root is one shape, several a compound of them. */
  breps: string[];
  mesh: MeshData;
  /** Observed as a body of no id and no features, with `mesh`'s face groups. */
  observation: BodyObservation;
}

/** The key of a placed file's source: its format and the sha256 of its text (the kernel's build is the store's). */
export const sourceKey = (format: "step" | "iges", sha256: string) => `${format}:${sha256}`;

/** The source's shape in `occ`, as the rebuild imports a file: one root, or a compound of its roots. */
export function sourceShape(occ: OccApi, breps: readonly string[]): ShapeHandle {
  const shapes = breps.flatMap((b) => occ.importBREP(b));
  if (shapes.length === 0) throw new Error("linked part import produced no geometry");
  return shapes.length === 1 ? shapes[0]! : occ.makeCompound(shapes);
}

/**
 * The parts of a source after its file is read: its triangles (`mesh`), its box and mass (`mass`), its faces, edges and
 * vertices (`topology`). Each needs only the BRep text, so the kernels of a pool build a large file's parts at once
 * (eval/src/engine-worker.ts); `joinedSource` puts them together.
 */
export type SourcePart = "mesh" | "mass" | "topology";
export type SourceParts = { mesh: MeshData; mass: Pick<BodyObservation, "bounds" | "mass">; topology: Pick<BodyObservation, "faces" | "edges" | "vertices"> };

/** A placed STEP or IGES file's root shapes as BRep text: the first and longest part of its source. */
export function translatedSource(occ: OccApi, format: "step" | "iges", data: string): string[] {
  if (!occ.translateFile) throw new Error("this kernel cannot hand over a file's shapes");
  return occ.translateFile(format, data);
}

/** One part of a source, of its shape (`sourceShape` of its BRep text) in `occ`. */
export function sourcePart<P extends SourcePart>(occ: OccApi, shape: ShapeHandle, part: P): SourceParts[P] {
  if (part === "mesh") return occ.mesh(shape, MESH_DEFLECTION) as SourceParts[P];
  if (part === "mass") return observedMass(occ, shape) as SourceParts[P];
  return observedTopology(occ, shape) as SourceParts[P];
}

/** The source of its BRep text and its parts: observed as a body of no id and no features, with the mesh's face groups. */
export function joinedSource(breps: string[], { mesh, mass, topology }: SourceParts): BuiltSource {
  return { breps, mesh, observation: { id: "", featureIds: [], ...mass, ...topology, faces: withFaceGroups(topology.faces, mesh) } };
}

/** Build a placed STEP or IGES file's source: all of its work, in this kernel. Throws when the file imports no geometry. */
export function buildSource(occ: OccApi, format: "step" | "iges", data: string): BuiltSource {
  const breps = translatedSource(occ, format, data);
  const shape = sourceShape(occ, breps);
  return joinedSource(breps, { mesh: sourcePart(occ, shape, "mesh"), mass: sourcePart(occ, shape, "mass"), topology: sourcePart(occ, shape, "topology") });
}

/** A source's observation as a rebuild with no triangles observes it: no face says where its triangles start. */
export function withoutTriangles(o: BodyObservation): BodyObservation {
  return { ...o, faces: o.faces.map(({ triStart: _s, triCount: _c, ...f }) => f) };
}

/** What a built source holds, in bytes, for a store's cap. */
export function sourceBytes(s: BuiltSource): number {
  const arrays = [s.mesh.positions, s.mesh.normals, s.mesh.indices, s.mesh.uv].reduce((n, a) => n + (a?.byteLength ?? 0), 0);
  return arrays + s.breps.reduce((n, b) => n + b.length, 0) + JSON.stringify(s.observation).length;
}
