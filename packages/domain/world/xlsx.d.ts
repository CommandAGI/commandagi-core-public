/** .xlsx (SpreadsheetML) values in and out (docs/formats.md § spreadsheets): types for xlsx.js. */
export interface XlsxCell {
  /** The cached value; `null` for a cell that holds only a formula with no cached answer. */
  v: string | number | boolean | null;
  t: "s" | "n" | "b" | "e" | "d";
  /** The formula, without its leading `=`. */
  f?: string;
  /** How Excel shows the cached value. */
  text: string;
}
export interface XlsxSheet { name: string; rows: (XlsxCell | null)[][] }
export interface XlsxTable { name: string; rows: string[][]; formulas: Map<string, string> }

export declare const formatNumber: (n: number) => string;
export declare function readXlsx(
  bytes: Uint8Array | ArrayBuffer,
  options?: { inflateRaw?: ((bytes: Uint8Array) => Promise<Uint8Array>) | null },
): Promise<{ sheets: XlsxSheet[] }>;
export declare function sheetToTable(sheet: { name: string; rows: (XlsxCell | null)[][] }): XlsxTable;
export declare function inferValue(text: string | number | boolean | null | undefined): string | number | boolean | null;
export declare function writeXlsx(
  sheets: { name: string; rows: (string | number | boolean | null)[][] }[],
  options?: { deflateRaw?: ((bytes: Uint8Array) => Promise<Uint8Array>) | null },
): Promise<Uint8Array>;
export declare const tablesToSheets: (
  tables: { name: string; rows: (string | number | boolean | null)[][] }[],
) => { name: string; rows: (string | number | boolean | null)[][] }[];
