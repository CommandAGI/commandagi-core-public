/** Types for stacks.js (a tile grid's stacks; docs/regions.md § stacks). */
export type Stack<T> = { key: string; label: string; items: T[] };
export type Laid<T> = { item: T } | { stack: Stack<T> };
export declare const STACK_MIN: number;
export declare function stackTiles<T>(items: T[], how: { keyOf: (item: T) => string | null | undefined; labelOf?: (key: string, items: T[]) => string; min?: number }): Laid<T>[];
export declare function stacksHelp<T>(laidOut: Laid<T>[], atLeast?: number): boolean;
export declare const FILE_STACK_KINDS: readonly string[];
export type FileStackKindOptions = {
  kind?: string | null;
  valueKind?: string | null;
  defaultSurface?: string | null;
  source?: string | null;
  mime?: string | null;
};
export declare function fileStackKind(name: string, options?: FileStackKindOptions): string;
export type FamilyKey = { maker: string; makerLabel: string; family: string; familyLabel: string };
export declare function familyKeys(titles: string[]): FamilyKey[];
export declare const MARKET_STACK_BY: readonly ['family', 'maker', 'kind'];
