/** Classification codes and tags (./classification.js; docs/formats.md § classification): types for TypeScript readers. */
export interface Scheme { kind: "business" | "product"; name: string; pattern: RegExp; example: string; grammar: string }
export const SCHEMES: Readonly<Record<string, Scheme>>;
export const SCHEME_NAMES: readonly string[];
export const BUSINESS_SCHEMES: readonly string[];
export const PRODUCT_SCHEMES: readonly string[];
export const MAX_CODES: number;
export const MAX_TAGS: number;
export const MAX_TAG_LENGTH: number;
export function codeProblem(raw: unknown): string | null;
export function parseCode(raw: unknown): { scheme: string; code: string } | null;
export function tagProblem(raw: unknown): string | null;
export function normalizeTag(raw: unknown): string;
export function codesProblems(codes: unknown, opts?: { at?: string; schemes?: readonly string[] | null; max?: number }): string[];
export function tagsProblems(tags: unknown, opts?: { at?: string }): string[];
export function classificationProblems(thing: { codes?: unknown; tags?: unknown } | null | undefined, opts?: { at?: string; schemes?: readonly string[] | null }): string[];
export function validCodes(codes: unknown, opts?: { at?: string; schemes?: readonly string[] | null }): boolean;
export function validTags(tags: unknown): boolean;
export function matchesPrefix(code: string, prefix: string): boolean;
export function anyUnder(codes: readonly string[] | null | undefined, prefixes: readonly string[] | null | undefined): boolean;
export function businessCodes(codes: readonly string[] | null | undefined): string[];
export function productCodes(codes: readonly string[] | null | undefined): string[];
export function codePrefixes(code: string): string[];
export function codeAtDepth(code: string, depth: number): string | null;
export function classificationOf(thing: { codes?: unknown; tags?: unknown } | null | undefined): { codes: string[]; tags: string[] };
export function prefixProblem(prefix: unknown): string | null;
