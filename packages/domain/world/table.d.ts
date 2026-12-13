/** Types for table.js (delimited text and the plain sheet model): the parts a caller outside the shell reads. */
export declare function parseDelimited(text: string, delimiter?: string): { rows: string[][]; bom: boolean; eol: string; trailingNewline: boolean };
export declare const delimiterFor: (name: string) => string;
