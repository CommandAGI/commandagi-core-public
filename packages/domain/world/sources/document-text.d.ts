/** The text of a document by its format (docs/capital.md § notice attachments): types for sources/document-text.js. */
export declare function pdfPageLines(runs: { str: string; x: number; y: number; width: number }[]): string;
export declare function documentText(
  bytes: Uint8Array,
  kind: string,
  options?: { pdf?: (bytes: Uint8Array) => Promise<string> },
): Promise<string>;
