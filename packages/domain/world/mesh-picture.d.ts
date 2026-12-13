/** Types for mesh-picture.js (a mesh drawn flat from a view, for the character-art renderer; docs/organization.md § Glyphloom). */
export declare const VIEWS: Record<string, { eye: number[]; up: number[] }>;
/** A picture of `mesh` from `view`, `width` × `height` RGBA pixels: ink only where the mesh is. */
export declare function meshPicture(
  mesh: { positions: number[]; normals?: number[] },
  options?: { width?: number; height?: number; view?: string },
): { width: number; height: number; data: Uint8ClampedArray };
