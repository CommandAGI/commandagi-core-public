/** Types for threedxml.js: a 3DXML (CATIA, DELMIA, 3DEXPERIENCE) read as an assembly of meshes. */
export interface ThreeDXmlPlacement {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: number;
}
export interface ThreeDXmlRefusal {
  what: string;
  /** The archive entry and the node: `Product.3dxml#7`. */
  where: string;
  kind: string;
  why: string;
}
export interface ThreeDXmlPart {
  id: string;
  name: string;
  /** The Reference3D the part is a representation of, by key. */
  reference: string;
  /** The instances from the root down to it, by name. */
  path: string[];
  /** The ReferenceRep it draws: `<structure file>#<id>`. */
  node: string;
  placement: ThreeDXmlPlacement;
  triangles: number;
}
export interface ThreeDXmlTreeNode {
  name: string;
  key: string;
  reps: string[];
  /** Each instance in it: its name, the reference it places (by name), its RelativeMatrix, and that reference's own tree. */
  children: Array<ThreeDXmlTreeNode & { instance: string; reference: string; matrix: number[] }>;
}
export interface ThreeDXmlRead {
  source: string;
  header: Record<string, string>;
  manifest: { root: string };
  tree: ThreeDXmlTreeNode;
  references: Array<{ key: string; name: string }>;
  instances: Array<{ key: string; name: string; matrix: number[] }>;
  reps: Array<{ key: string; name: string; format: string | null; entry: string | null; read: boolean; binary?: boolean; triangles: number; vertices: number; edges: number; lods?: number; why?: string }>;
  parts: ThreeDXmlPart[];
  refused: ThreeDXmlRefusal[];
  /** Archive entries nothing in the structure names. */
  unread: string[];
  summary: { references: number; instances: number; reps: number; repsRead: number; repsBinary: number; occurrences: number; placed: number; triangles: number; trianglesPlaced: number };
}
type Inflate = ((bytes: Uint8Array) => Promise<Uint8Array>) | null;
export declare function readThreeDXml(bytes: Uint8Array | ArrayBuffer, options?: { source?: string; inflateRaw?: Inflate; maxParts?: number }): Promise<ThreeDXmlRead>;
export declare function threeDXmlMesh(
  bytes: Uint8Array | ArrayBuffer,
  node: string | undefined,
  options?: { source?: string; inflateRaw?: Inflate },
): Promise<{ positions: Float32Array; normals: Float32Array; indices: Uint32Array; color: [number, number, number, number] | null }>;
export declare function readRep(text: string, where: string): { positions: number[]; normals: number[] | null; indices: number[]; edges: { polylines: number; points: number }; lods: number; color: number[] | null; refused: ThreeDXmlRefusal[] };
/** The identity, as a 12-number matrix: the rotation's three columns, then the translation. */
export declare const IDENTITY: number[];
/** a ∘ b, both 12-number matrices: b applied first. */
export declare function compose(a: number[], b: number[]): number[];
export declare function placementOf(matrix: number[]): { placement: ThreeDXmlPlacement; why?: undefined } | { placement?: undefined; why: string };
/** Normals by the faces around each vertex, area-weighted, where a file gives none. */
export declare function vertexNormals(positions: Float32Array, indices: ArrayLike<number>): Float32Array;
export declare function threeDXmlDocument(read: ThreeDXmlRead, options: { ref: string; name?: string }): string;
