/** Types for search-exclude.js (`search.exclude`: what a Drive's content index leaves out). */
export type SearchExcludeValue = Record<string, boolean | { when: string | string[] }>;
export interface ExcludeRule {
  glob: string;
  re: RegExp;
  when: string[] | null;
}
export type Exclusion = { at: string; glob: string } | { pending: { at: string; parent: string; when: string[] }[] };
export declare const SEARCH_EXCLUDE_DEFAULT: Readonly<SearchExcludeValue>;
export declare const SEARCH_EXCLUDE_DESCRIBE: string;
export declare function searchExcludeOk(v: unknown): boolean;
export declare function globRegExp(glob: string): RegExp;
export declare function excludeRules(value: SearchExcludeValue | null | undefined): ExcludeRule[];
export declare function exclusionOf(rules: readonly ExcludeRule[], path: string): Exclusion;
