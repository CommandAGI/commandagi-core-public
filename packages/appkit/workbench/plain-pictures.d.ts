/** The pictures the Drive draws with no browser (docs/suggestions.md § the hosted renderer): types for plain-pictures.js. */
export declare const PLAIN_BYTES: number;
export declare const SHELL_TOKENS: Record<"dark" | "light", Record<string, string>>;
export declare const MD_RULES: readonly string[];
export declare const drawsPlain: (path: string) => boolean;
export declare function plainPicture(
  path: string,
  opts?: {
    text?: string;
    streams?: { name: string; from: number; to: number; bytes: number }[];
    /** A workbook's first worksheet, already read: the table picture draws these rows instead of parsing text. */
    grid?: string[][] | null;
    /** A frames `data.bin`'s stream.json, parsed, and the bytes its frames are read from. */
    stream?: { encoding?: { type?: string; dtype?: string; fields?: string[] } } | null;
    bytes?: Uint8Array | null;
    theme?: "dark" | "light";
    width?: number;
    height?: number;
  },
): string | null;
