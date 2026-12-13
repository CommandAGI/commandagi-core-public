/** Types for mesh-files.js: triangle meshes as binary STL and 3MF. */
export interface MeshFileBody {
  name?: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}
export declare function meshesToStl(bodies: readonly MeshFileBody[], header?: string): Uint8Array<ArrayBuffer>;
export declare function meshesTo3mf(bodies: readonly MeshFileBody[], options?: { title?: string }): Uint8Array<ArrayBuffer>;
