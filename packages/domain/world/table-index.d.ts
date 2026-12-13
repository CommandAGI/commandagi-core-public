/** Types for table-index.js — an index of tables by key (docs/formats.md § graphs, "an index of tables by subject"). */
export const INDEX_KEYS: Readonly<Record<'observation' | 'entity' | 'assertion' | 'flow', readonly string[]>>;
export const SHARD_BYTES: number;
export const KEYS_HEADER: string;
export const MANIFEST_COLUMNS: readonly string[];
export const FILES_COLUMNS: readonly string[];
export function keyHash(key: string): number;
export function shardOf(key: string, shards: number): number;
export function csvRecords(bytes: Uint8Array): Generator<[number, number, number]>;
export const LABELS_HEADER: string;
export const NODES_HEADER: string;
export const LATEST_SERIES: number;
export type Latest = { series: string; at: string; value: number | string; unit: string };
export function mergeLatest(a: Latest[], b: Latest[]): Latest[];
export function nodesPath(dataset: string, part: number): string;
export const LABELS_PER_TOKEN: number;
export const SEARCH_TOKENS: number;
export const PREFIX_MIN: number;
export function labelShardKey(token: string): string;
export function matchLabel(tokens: string[], own: string[]): { matched: number; exact: number; whole: boolean };
export function labelTokens(text: unknown): string[];
export function indexTable(bytes: Uint8Array, kind: string): { header: string; keys: Map<string, number[]>; rows: number; counts: Map<string, number>; latest: Map<string, Latest[]> };
export type IndexRow = {
  tables: number; keys: number; rows: number; shards: number; shard_bytes: string; part_shards: string; part_bytes: string;
  labels: number; label_shards: number; label_shard_bytes: string; label_part_shards: string; label_part_bytes: string;
  node_shards: number; node_shard_bytes: string; node_part_shards: string; node_part_bytes: string;
};
export function buildIndex(
  tables: Array<{ path: string; sha256: string; kind: string; bytes?: Uint8Array; load?: () => Uint8Array }>,
  opts?: { shardBytes?: number; partMax?: number; perToken?: number },
): { files: string; parts: string[]; labelParts: string[]; nodeParts: string[]; row: IndexRow };
export function manifestText(rows: Iterable<Record<string, unknown>>): string;
export function shardLines(entries: Map<string, string[]>, header: string, opts?: { shardBytes?: number; partMax?: number; shardKey?: (key: string) => string }): { parts: string[]; shards: number; shardLengths: number[]; partShards: number[] };
export function indexFolder(dataset: string): string;
export function keysPath(dataset: string, part: number): string;
export function labelsPath(dataset: string, part: number): string;
export function shardSpan(row: Record<string, unknown>, i: number, of?: 'keys' | 'labels' | 'nodes'): { part: number; offset: number; length: number };
export type LabelHit = { id: string; label: string; type: string; matched: number; exact: number; whole: boolean; degree: number; datasets: string[] };
export function rankHits(hits: LabelHit[]): LabelHit[];
export type RangeRequest = { path: string; ranges: Array<{ offset: number; length: number }> };
export type RangeAnswer = { size: number; sha256?: string; bytes: Uint8Array[] } | null;
export type NamingDataset = { dataset: string; visibility: string; tables: number; held: number; rows?: number; kinds?: Record<string, number>; latest?: Latest[] };
export function readIndexed(
  manifest: string,
  keys: string[],
  opts: {
    read: (path: string) => Promise<string | null | undefined>;
    readRanges: (requests: RangeRequest[]) => Promise<RangeAnswer[]>;
    table?: (path: string) => string | null;
    maxBytes?: number;
    maxReads?: number;
    gap?: number;
    rowGap?: number;
  },
): Promise<{ tables: Array<{ path: string; kind: string; text: string }>; problems: Array<{ source: string; error: string }>; summary: Record<string, number>; datasets: NamingDataset[] }>;
export function searchIndexed(
  manifest: string,
  text: string,
  opts: {
    read: (path: string) => Promise<string | null | undefined>;
    readRanges: (requests: RangeRequest[]) => Promise<RangeAnswer[]>;
    maxBytes?: number;
    maxReads?: number;
    gap?: number;
  },
): Promise<{ hits: LabelHit[]; problems: Array<{ source: string; error: string }>; summary: Record<string, unknown> }>;
