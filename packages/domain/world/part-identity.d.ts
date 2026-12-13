/** A part's identity across panes (docs/regions.md § linked selection): types for part-identity.js. */
export function partKeys(part?: { id?: string | null; partNumber?: string | null; mpn?: string | null }): string[];
export function samePart(a?: readonly string[], b?: readonly string[]): boolean;
export function inSelection(keys: readonly string[], selection: readonly string[]): boolean;
