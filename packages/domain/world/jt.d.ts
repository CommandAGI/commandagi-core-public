/** Types for jt.js: a JT file (ISO 14306; Siemens NX, Teamcenter, Process Simulate) read as an assembly of meshes. */
import type { ThreeDXmlPlacement } from './threedxml.js';

export interface JtRefusal {
  what: string;
  /** The node: `<name> (#<object id>)`, or the file. */
  where: string;
  kind: string;
  why: string;
  /** How many constructs of this kind and reason; `nodes` names the first few. */
  count: number;
  nodes: string[];
}
export interface JtShape {
  /** The shape node's object id in the scene graph: a placement's `node`. */
  id: number;
  name: string | null;
  units: string;
  read: boolean;
  triangles: number;
  vertices: number;
  /** How many LOD segments the shape links; the finest is read. */
  lods: number;
  segment?: string;
  /** The writer's untransformed box of the shape, in file units. */
  box?: number[];
  hash?: { topology: boolean; coordinates?: boolean; normals?: boolean };
  coverFaces?: number;
  quantization?: number;
  why?: string;
}
export interface JtPart {
  id: string;
  name: string;
  /** The named nodes from the root down to the shape. */
  path: string[];
  node: string;
  /** In millimetres. */
  placement: ThreeDXmlPlacement;
  triangles: number;
  color?: number[];
}
export interface JtTreeNode {
  id: number;
  kind: string;
  name: string | null;
  children: JtTreeNode[];
  ignored?: boolean;
  alternatives?: number;
}
export interface JtRead {
  source: string;
  header: { version: string; comment: string; byteOrder: string; units: string; lsgCompression: string };
  tree: JtTreeNode;
  /** The writer's box of the whole model (the root partition's), in file units. */
  box?: number[];
  shapes: JtShape[];
  parts: JtPart[];
  refused: JtRefusal[];
  segments: Record<string, { count: number; bytes: number; read: number; readBytes: number }>;
  lsg: { graphElements: number; propertyTables: number };
  summary: { shapes: number; shapesRead: number; occurrences: number; placed: number; triangles: number; trianglesPlaced: number; segmentsRead: number; segments: number; bytesRead: number; bytes: number };
}
type Inflate = ((bytes: Uint8Array) => Promise<Uint8Array>) | null;
export declare function platformInflate(): Inflate;
export declare function readJt(bytes: Uint8Array | ArrayBuffer, options?: { source?: string; inflate?: Inflate; maxParts?: number }): Promise<JtRead>;
export declare function jtMesh(
  bytes: Uint8Array | ArrayBuffer,
  node: string | undefined,
  options?: { source?: string; inflate?: Inflate },
): Promise<{ positions: Float32Array; normals: Float32Array; indices: Uint32Array; color: [number, number, number, number] | null }>;
export declare function jtDocument(read: JtRead, options: { ref: string; name?: string }): string;
