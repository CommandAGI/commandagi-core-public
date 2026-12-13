/** Types for machining.js (stock removal and the workholding check; pure). */
export type Vec3 = [number, number, number];
export interface Box { min_mm: Vec3; max_mm: Vec3 }
export interface Workholding {
    frame?: string;
    stock: Box;
    clamps: (Box & { id: string })[];
    tool: { diameter_mm: number; flute_mm: number; length_mm: number; holder: { diameter_mm: number; length_mm: number } };
    cell_mm?: number;
}
export interface StockField { min: [number, number]; max: [number, number]; cell: number; nx: number; ny: number; bottom: number; topZ: number; top: Float64Array }
export interface MachiningEvent { line: number; kind: 'gouge' | 'holder' | 'shank' | 'rapid' | 'frame'; clamp?: string; at: Vec3; text: string }
export interface Machined { stock: StockField; initialMm3: number; removedMm3: number; events: MachiningEvent[]; moves: number }
export const DEXEL_CELL_MM: number;
export function workholdingProblems(w: unknown): string[];
export function createStock(stock: Box, options?: { cellMm?: number }): StockField;
export function stockVolume(s: StockField): number;
export function cutMove(s: StockField, a: Vec3, b: Vec3, diameterMm: number): number;
export function machine(segments: { from: Vec3; to: Vec3; line: number; rapid: boolean; frame?: string }[], workholding: Workholding, options?: { stop?: boolean }): Machined;
export function machineProgram(text: string, workholding: Workholding, options?: { stop?: boolean }): Machined & { warnings: string[] };
export function workholdingAdmission(channel: { workholding?: Workholding } | null | undefined, program: string): { status: number; text: string; line?: number; kind?: string } | null;
export function stockTriangles(s: StockField, options?: { minRemovedMm?: number }): Float32Array | null;
