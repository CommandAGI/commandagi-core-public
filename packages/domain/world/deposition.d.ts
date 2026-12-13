/** Types for deposition.js (what a printer lays down, read from its G-code; docs/devices.md § what a printer lays down). */
export const BEAD_FILL: number;
export const USUAL_FILAMENT_MM: number;
export interface BeadGeometry {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint16Array;
}
export function beadGeometry(lod?: 'full' | 'far'): BeadGeometry;
/** Where a channel's G-code lands on a machine: the link the work lies on, and G-code's origin and axes in its frame (mm). */
export interface DepositFrame {
    node: string;
    origin: number[];
    x: number[];
    y: number[];
    z: number[];
}
export function depositFrame(definition: unknown, channel?: string): DepositFrame | { problem: string };
export function depositFilament(definition: unknown): { diameter_mm: number; assumed?: true; grade: string | null; colour: string | null };
export interface Deposition {
    count: number;
    /** Eight numbers a bead: x0, y0, z0, x1, y1, z1, width, height (mm, G-code's coordinates). */
    segments: Float32Array;
    starts: Float64Array;
    ends: Float64Array;
    layers: { z: number; first: number; count: number }[];
    filament_mm: number;
    fed_mm: number;
    volume_mm3: number;
    undrawn_mm: number;
    warnings: string[];
}
export function depositionOf(
    source: { records?: ReadonlyArray<{ t: string; kind?: string; line?: unknown; [k: string]: unknown }> | null; program?: string | null; rapidMmPerMin?: number },
    options?: { filament_mm?: number },
): Deposition;
export function laidAt(dep: Deposition, t: number): { whole: number; partial: number };
export function beadMatrix(dep: Deposition, frame: DepositFrame, i: number, fraction: number, out: Float32Array | number[], offset?: number): Float32Array | number[];
export function beadMatrices(dep: Deposition, frame: DepositFrame): Float32Array;
export function beadBatches(dep: Deposition, size?: number): { first: number; count: number; top: number }[];
