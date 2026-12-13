/** Types for drawing-overlay.js (the screen overlay as code, docs/computer-use.md § the overlay). */
export interface DrawingGraph {
  id?: string;
  nodes: Record<string, { id: string; type: string; inputs: Record<string, unknown>; label?: string; disabled?: boolean; meta?: Record<string, unknown> }>;
  outputs?: string[];
  meta?: Record<string, unknown>;
}
export interface Rgba { width: number; height: number; data: Uint8Array }
export declare const MAX_NODES: number;
export declare const MAX_TEXT: number;
export declare const SHAPES: readonly string[];
export declare const MODIFIERS: readonly string[];
export declare const BITMAPS: readonly string[];
export declare const EMPTY_DRAWING: DrawingGraph;
export declare function drawingSize(graph: DrawingGraph): { width: number; height: number } | null;
export declare function drawingToSvg(graph: DrawingGraph, size: { width: number; height: number }): string;
export declare function bitmapShapes(img: Rgba, place: { x: number; y: number; w: number; h: number }, opts?: { cells?: number }): { x: number; y: number; w: number; h: number; fill: string }[];
export declare function vectorizeBitmaps(graph: DrawingGraph, pixelsOf: (node: DrawingGraph['nodes'][string]) => Rgba | null | Promise<Rgba | null>, opts?: { cells?: number }): Promise<DrawingGraph>;
/** Where a run keeps a drawing an agent sent as code: the `.draw.tsx` as run evidence, and the record that says so. */
export declare function drawingEvidence(input: { uid: unknown; channel: unknown; t: string | number | Date; frame?: unknown }): { name: string; record: Record<string, unknown> };
