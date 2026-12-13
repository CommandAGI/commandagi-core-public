/** A BOM sheet quoted at the storefronts (docs/formats.md § a BOM sheet): types for bom-sheet.js. */
export interface BomSheetLine {
  id: string;
  quantity: number;
  refs: string[];
  engineeringPartId?: string;
  manufacturer?: string;
  mpn?: string;
  value?: string;
  footprint?: string;
}
export interface BomSheetSkip { row: number; reason: "bad_quantity" | "no_part_identity" }
export declare const QUOTE_COLUMNS: string[];
export declare function bomColumns(header?: unknown[]): Record<string, number> | null;
export declare function bomSheetLines(
  rows: unknown[][],
  options?: { id?: string; name?: string },
): { list: { id: string; name: string; lines: BomSheetLine[] }; rowOf: Map<string, number>; skipped: BomSheetSkip[] } | null;
export declare function quoteCells(
  rows: unknown[][],
  lock: {
    selections?: { lineId: string; supplier: string; sku: string; orderedQuantity: number; unitPrice: number; extendedPrice: number; currency: string; stock?: number; leadTimeDays?: number; binding: string }[];
    unresolved?: { lineId: string; reason: string }[];
  },
  rowOf: Map<string, number>,
  skipped?: BomSheetSkip[],
): { r: number; c: number; value: string }[];
