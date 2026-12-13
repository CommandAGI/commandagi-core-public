/**
 * A PLACED 3D DOCUMENT'S BUILD, KEPT OUTSIDE THE KERNEL: what an assembly reads of a placed `.3d.tsx` (`./rebuild.ts`,
 * the `document` branch of a placement), with each body's shape as BRep text. Its key is the hash of the placed file's
 * text and of the files it places, at any depth (`placedBuildKey`), and of the kernel's engine and build, so a kept
 * build is always the one this kernel would make of the same files. It is a cache: built again from the files whenever
 * it is missing, and never read as a source of truth.
 *
 * A body also keeps its triangles and its observation when the build that kept it observed them (a placed body is an
 * instance of its shape, `./instances.ts`): a body read back is then that source, as a placed STEP file's is
 * (`./sources.ts`), and is not meshed or observed again.
 *
 * The page's kernel keeps them in its kept builds' database between page loads (`eval/src/engine.ts`): a reload of
 * bunker's care unit reads its eight placed documents' bodies instead of building, meshing and observing them again.
 */
import type { BodyObservation, HoleObservation } from "@commandagi/3d-core/observation";
import type { ThreadZone } from "@commandagi/3d-core/interference";
import type { Id } from "@commandagi/3d-core/ids";
import type { MeshData, OccApi, ShapeHandle } from "../kernel/occ/api";
import { sourceShape } from "./sources";
import type { Rigid } from "./instances";
import type { RebuildResult } from "./rebuild";
import { drawnArrays, instancedMeshBody } from "./mesh-instance";

/** What a placement reads of the rebuild of the document it places. */
export type PlacedResult = Pick<RebuildResult, "errors" | "pending" | "bodies" | "meshBodies" | "threads" | "holes">;

export interface PlacedBuild {
  /**
   * Each body: its id, its feature lineage and its shape as BRep text (`OccApi.exportBREP`); with its triangles and its
   * observation (as a body of no id) when they were made.
   */
  bodies: { id: string; featureIds: Id[]; brep: string; mesh?: MeshData; observation?: BodyObservation }[];
  meshBodies: RebuildResult["meshBodies"];
  threads: ThreadZone[];
  holes: HoleObservation[];
}

/**
 * The kept builds a rebuild may read (`RebuildOptions.placedBuilds`): `get` by key, synchronously (the caller loads what
 * it has before the rebuild), and `built` is told of each placed document it built, to keep.
 */
export interface PlacedBuilds {
  get(key: string): PlacedBuild | undefined;
  built?(key: string, result: PlacedResult): void;
}

/** What a body's shape was made into by the request that built it: its triangles and its observation, if made. */
export type Observed = (shape: ShapeHandle) => { mesh: MeshData; observation: BodyObservation } | undefined;

/**
 * The build to keep of a placed document's result, or null when it cannot be kept: a build that is not whole (an
 * error, a placed file it waits for), a shape the kernel cannot write, or a mesh body that holds what a store cannot
 * copy (a refinement's function, a linked asset's runtime materials).
 */
export function placedBuildOf(occ: OccApi, result: PlacedResult, observed: Observed = () => undefined): PlacedBuild | null {
  if (Object.keys(result.errors).length || result.pending?.length || !occ.exportBREP) return null;
  if (result.meshBodies.some((m) => m.refinement || m.sourceMaterials?.length)) return null;
  const bodies: PlacedBuild["bodies"] = [];
  for (const b of result.bodies) {
    const brep = occ.exportBREP(b.shape);
    if (!brep) return null;
    bodies.push({ id: b.id, featureIds: [...b.featureIds], brep, ...observed(b.shape) });
  }
  return { bodies, meshBodies: result.meshBodies.map(keptMeshBody), threads: result.threads, holes: result.holes };
}

const IDENTITY: Rigid = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** A mesh body as a store copies it: an instance as its file's arrays and its matrix (its vertices are made when read). */
function keptMeshBody(m: RebuildResult["meshBodies"][number]): RebuildResult["meshBodies"][number] {
  if (!m.instance) return m;
  return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(m)).filter(([, d]) => "value" in d).map(([k, d]) => [k, d.value])) as RebuildResult["meshBodies"][number];
}

/** A kept build as a placement reads it: each body's shape read from its BRep text in `occ`, a source when it was observed. */
export function restoredPlaced(occ: OccApi, build: PlacedBuild): PlacedResult {
  return {
    errors: {},
    bodies: build.bodies.map((b) => {
      const shape = sourceShape(occ, [b.brep]);
      const built = b.mesh && b.observation ? { breps: [b.brep], mesh: b.mesh, observation: b.observation } : undefined;
      return { id: b.id, featureIds: b.featureIds, shape, ...(built ? { instance: { source: shape, matrix: IDENTITY, placed: shape, built } } : {}) };
    }),
    meshBodies: build.meshBodies.map((m) => (m.instance && !Object.getOwnPropertyDescriptor(m, "positions") ? instancedMeshBody(m, m.instance) : m)),
    threads: build.threads,
    holes: build.holes,
  };
}

/** What a kept build holds, in bytes, for a store's cap. */
export function placedBuildBytes(b: PlacedBuild): number {
  const arrays = (m?: MeshData) => (m ? [m.positions, m.normals, m.indices, m.uv].reduce((n, a) => n + (a?.byteLength ?? 0), 0) : 0);
  let n = JSON.stringify([b.threads, b.holes]).length;
  for (const x of b.bodies) n += x.brep.length + x.id.length + arrays(x.mesh) + (x.observation ? JSON.stringify(x.observation).length : 0);
  for (const m of b.meshBodies) {
    const drawn = drawnArrays(m);
    n += drawn.positions.byteLength + drawn.normals.byteLength + m.indices.byteLength + m.uv.byteLength;
  }
  return n;
}
