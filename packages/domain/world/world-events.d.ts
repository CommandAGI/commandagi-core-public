/** Types for world-events.js — world events (docs/world-events.md § the record). */
export type WorldEvent = {
  key: string;
  about: string;
  class: string;
  at: string;
  title: string;
  data: Record<string, any>;
  sources: Array<Record<string, any>>;
  terms: string[];
  visibility: 'public' | 'private';
  provenance: Record<string, any>;
};
export type DayFile = { day: string; domain: string; rule: string; visibility: 'public' | 'private'; records: WorldEvent[] };
export type DayWrite = { path: string; visibility: 'public' | 'private'; file: DayFile };
export type GraphTable = { path: string; kind: string; rows: number; text: string };
export type ShardEvent = {
  key: string; title: string; summary?: string; domain: string; kind: string; kindTitle: string | null; status: string;
  occurredAt: string; reportedAt: string; scope: string; reach: string; region: string; regions: string[];
  salience: number; confidence: number;
  actors: Array<{ id: string; label: string; role: string }>; places: Array<{ id: string; label: string; at?: [number, number] }>;
  coverage: Record<string, unknown>; sources: Array<{ kind: string; url: string; outlet?: string }>;
  media: MediaItem[];
};
export type MediaItem = import('./world-event-media.js').MediaItem;

export const EVENT_CLASS: string;
export const EVENT_RULE: string;
export const EXTRACTOR_README: string;
export const EXTRACTOR_PROGRAM: string;
export const VERIFIED_FIELDS: readonly string[];
export const ACTOR: RegExp;
export const PLACE: RegExp;
export const EVENTS_DIR: string;
export const EVENTS_PRIVATE_DIR: string;
export const GRAPH_READER: string;
export const SUMMARY_MAX: number;
export const SCOPES: readonly string[];
export const STATUSES: readonly string[];
export const DOMAINS: readonly string[];
export const SOURCE_KINDS: readonly string[];
export const TAXONOMY: Readonly<Record<string, Readonly<Record<string, { title: string; lifecycle: 'measure' | 'happening' | 'process'; gdelt: string | null }>>>>;
export const EVENT_PREDICATES: readonly string[];
export function manifestPathOf(visibility: string): string;
export const EVENT_DATASETS: Readonly<{ public: string; private: string }>;
export const READER_ROOTS: readonly string[];
export function seenOf(r: unknown): string;
export function itemsOf(
  events: ReadonlyArray<{ seq: number; source?: string; record?: unknown; [k: string]: unknown }>,
  opts: { monitor: string; since: string; seen?: Set<string>; keep?: (cls: string) => boolean },
): Array<Record<string, unknown>>;
export function eventKeyOf(parts: { day: string; domain: string; kind: string; slug: string }): string;
export function dayOf(r: unknown): string;
export function dayFileOf(domain: string, day: string, visibility: string): string;
export function parseDayFile(path: string): { visibility: 'public' | 'private'; domain: string; day: string } | null;
export function dayFilesOf(records: unknown[]): string[];
export function regionsOf(r: unknown): string[];
export function coverageOf(r: unknown): { sources: number; reporters: string[]; outlets: string[]; mentions: number; fronts: number; bestRank?: number };
export function salienceOf(r: unknown): number;
export function visibilityOf(r: unknown): 'public' | 'private';
export function worldEventProblems(r: unknown, ctx?: { narratives?: Set<string>; series?: Set<string> }): string[];
export function worldEventFileProblems(file: unknown, ctx?: { narratives?: Set<string>; series?: Set<string> }): string[];
export function worldEventBatchProblems(batch: unknown, ctx?: { narratives?: Set<string>; series?: Set<string> }): string[];
export function withDerived<T>(r: T): T & { terms: string[]; visibility: 'public' | 'private' };
export function foldEvents(held: Record<string, DayFile>, records: WorldEvent[]): { writes: DayWrite[]; added: number; replaced: number };
export function mergeEvents(
  held: Record<string, DayFile>,
  opts: { from: string; into: string; by: string; mergedAt: string },
): { writes: DayWrite[]; merged: WorldEvent; already?: boolean; problem?: undefined } | { problem: string; writes?: undefined; merged?: undefined };
export function hintedSeries(d: unknown): { series: string; subject: string; expect: 'move' }[];
export function enrichEvents(
  held: Record<string, DayFile>,
  updates: Array<{ key: string; media?: MediaItem[]; points?: Array<{ placeId: string; at: [number, number]; atFrom: string }> }>,
  opts: { at: string },
): { writes: DayWrite[]; enriched: number; refused: string[] };
export function linkEvent(
  held: Record<string, DayFile>,
  opts: { key: string; narratives?: string[]; series?: { series: string; subject: string; expect: string }[]; by: string },
): { writes: DayWrite[]; linked: WorldEvent; problem?: undefined } | { problem: string; writes?: undefined; linked?: undefined };
export function tally(records: WorldEvent[]): Record<string, unknown>;
export const DAY_DOOR_MAX: number;
export const SUBDIVISION_FLOOR: number;
export function ofCountry(r: unknown, iso3: string): boolean;
export function dayShard(day: string, files: DayFile[], opts?: { max?: number; country?: string | null }): { day: string; country?: string; rule: string; total: number; events: ShardEvent[] };
export const QUERY_DAYS_MAX: number;
export const QUERY_K: number;
export const QUERY_K_MAX: number;
export const QUERY_NEAR_MAX: number;
export function eventInRegion(e: ShardEvent, region: string): boolean;
export function eventMatches(e: ShardEvent, q?: { region?: string | null; domain?: string | null; kind?: string | null }): boolean;
export function eventEmbeddingText(e: ShardEvent): string;
export function graphTables(list: Array<{ r: WorldEvent; path: string }>, opts: { observedAt: string; drive?: string; visibility?: string }): GraphTable[];
export function graphWrites(
  tables: GraphTable[],
  opts: { visibility: 'public' | 'private'; hashes: Record<string, string>; version: string; manifest: string | null; builtAt: string; by: string },
): { dataset: string; version: string; row: Record<string, unknown>; writes: Array<{ path: string; body: string; kind: 'table' | 'index' | 'manifest' }> };
