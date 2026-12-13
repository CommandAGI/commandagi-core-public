/** Types for draw-code.js (a drawing's op graph written as a `.draw.tsx`, docs/computer-use.md § the overlay). */
import type { DrawingGraph } from './protocols/drawing-overlay.js';
export interface DrawTree {
  id?: string;
  tag: string;
  attrs: Record<string, unknown>;
  children: DrawTree[];
  /** Where the element is in the code that declared it (`meta.source`). */
  source?: any;
  unwritable?: string;
  label?: string;
}
export declare function pathData(subpaths: readonly { start: { x: number; y: number }; segs: readonly { to: { x: number; y: number }; c1?: { x: number; y: number }; c2?: { x: number; y: number } }[]; closed?: boolean }[]): string;
export declare function compositeId(graph: DrawingGraph): string;
export declare function listPages(graph: DrawingGraph): { id: string; name: string; width: number; height: number; background?: string; compositeId: string }[];
export declare function drawTree(graph: DrawingGraph): DrawTree;
export declare function drawCode(graph: DrawingGraph, opts?: { size?: { width: number; height: number } }): { kind: 'ok'; text: string } | { kind: 'refused'; reason: string };
