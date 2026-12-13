/** Types for sim-cloth.js (the cloth kernel: a membrane in SI units, solved per particle, its forces). */
export type TensionCurve = number | [number, number][] | { poly: number[] };
export interface Fabric {
    /** @unit kg/m² */
    density: number;
    /** Tension (N/m) against strain along u and v, or one curve for both. */
    stretch: TensionCurve | [TensionCurve, TensionCurve];
    /** @unit N/m */
    shear: number;
    /** @unit N·m */
    bend: number;
}
export const DEFAULT_FABRIC: Readonly<Fabric>;
export const MAX_CLOTH_SUBSTEPS: number;
export const CLOTH_COUPLING: number;
export const MAX_RECORDED_EDGES: number;
export function curveError(c: unknown): string | null;
export function stretchPair(s: unknown): [TensionCurve, TensionCurve];
export function clothTriangles(cloth: { mesh?: { indices: ArrayLike<number> }; n?: [number, number] }): ArrayLike<number>;
export function clothPins(cloth: Record<string, unknown>): number[];
export function clothEdges(tris: ArrayLike<number>): { a: Int32Array; b: Int32Array; of: Int32Array; n: number };
export function clothForceCounts(cloth: Record<string, unknown>): { pins: number; edges: number } | null;
