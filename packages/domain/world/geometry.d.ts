/** Types for geometry.js (the small triangle/line geometry layer: millimetres, right-handed, Z up internally). */
export interface Mesh {
  positions: number[];
  normals: number[];
  color: number[];
}

export declare function mesh(positions: number[], color?: number[], normals?: number[]): Mesh;
export declare function box(size: number[], center?: number[], color?: number[]): Mesh;
export declare function cylinder(
  radius: number,
  height: number,
  center?: number[],
  sides?: number,
  color?: number[],
): Mesh;
export declare function bounds(m: Mesh): { min: number[]; max: number[] };
export declare function transform(m: Mesh, position?: number[], rotation?: number, tilt_deg?: number): Mesh;
/** Binary or text STL, as triangles; throws on a file that is neither. */
export declare function parseSTL(buffer: Uint8Array | ArrayBuffer): Mesh;
/** Wavefront OBJ text, as triangles; throws on a file with none. */
export declare function parseOBJ(text: string): Mesh;
export declare const srgbToLinear: (c: number) => number;
export declare const linearToSrgb: (c: number) => number;
export declare function encodeGLB(meshes: Mesh[]): Uint8Array;
export declare function modelNodeNames(meshes: { name?: string; skin?: { joints: string[] } }[]): Set<string>;
export declare function parseGLB(buffer: ArrayBuffer, options?: { scenes?: "all" | null }): (Mesh & { name?: string; scene?: string; colors?: Float32Array; skin?: { joints: string[]; index: Uint8Array; weight: Float32Array; base: Float32Array } })[];
