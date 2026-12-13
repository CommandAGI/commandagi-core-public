/** Types for convex.js (convex hulls, and a concave collider as convex pieces). */
type Points = ArrayLike<number> | ReadonlyArray<readonly [number, number, number] | number[]>;
export interface ConvexHull {
    points: [number, number, number][];
    /** Into `points`, counter-clockwise seen from outside. */
    faces: [number, number, number][];
    volume: number;
}
export declare function convexHull(points: Points): ConvexHull | null;
export declare function meshVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): { volume: number; closed: boolean };
export interface DecompositionOptions {
    /** Voxels along the mesh's longest side (40). */
    resolution?: number;
    /** The most pieces (32). */
    maxPieces?: number;
    /** A piece whose hull exceeds its voxels by less than this share of the solid is not cut (0.01). */
    concavity?: number;
    /** A mesh whose hull's volume is this factor of its own or more is decomposed (1.1). */
    convexity?: number;
}
export declare const DECOMPOSITION_DEFAULTS: Readonly<Required<DecompositionOptions>>;
export interface Decomposition {
    /** Each piece's hull vertices, in the mesh's unit and frame. One piece: the mesh is convex (or flat). */
    pieces: [number, number, number][][];
    concave: boolean;
    /** One hull's volume over the solid's. */
    hullRatio: number;
    /** The solid's volume: a closed mesh's own; an open mesh's signed volume when its hull holds it; else its voxels'. */
    volume: number;
    volumeFrom: 'mesh' | 'open mesh' | 'voxels';
    piecesVolume: number;
    /** (piecesVolume - volume) / volume: how much more the pieces hold than the solid. */
    error: number;
    cached: boolean;
}
export declare function convexDecomposition(positions: ArrayLike<number>, indices: ArrayLike<number>, options?: DecompositionOptions): Decomposition;
export declare function decompositionCacheStats(): { hits: number; misses: number };
