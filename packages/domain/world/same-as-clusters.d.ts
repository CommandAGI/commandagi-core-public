/** Types for same-as-clusters.js — the world-model's identity clusters as same-as rows (docs/statistics.md § identity resolution). */
import type { RangeRequest, RangeAnswer } from './table-index.js';
export const CLUSTER_COLUMNS: readonly string[];
export const CLUSTER_HEADER: string;
export const CLUSTER_MANIFEST_COLUMNS: readonly string[];
export const CLUSTER_FOLDER: string;
export const CLUSTER_SETS: Readonly<{ accepted: 'same-as'; candidate: 'candidate-same-as' }>;
export function clusterFile(set: string, part: number): string;
export const UNIQUE_NAMESPACES: ReadonlySet<string>;
export const WIKIDATA_PROPERTIES: Readonly<Record<string, string>>;
export const LINK_PREDICATES: readonly string[];
export type Claim = { namespace: string; value: string; scope?: string; rule: string };
export function normalizeValue(namespace: string, raw: unknown): string | null;
export function cusipOfIsin(isin: string): string | null;
export function idClaims(id: string): Claim[];
export function recordClaims(record: Record<string, unknown>): Claim[];
export function canonicalOf(members: string[], resolved: string): string;
export type ClusterRow = { alias: string; canonical: string; rule: string; reason: string; evidence: string; datasets: string[] };
export function classifyCluster(cluster: {
  canonical: string;
  members: string[];
  links?: Array<{ from: string; to: string; predicate: string; evidence: string; dataset: string }>;
  claims?: Array<Claim & { id: string; evidence: string; dataset: string }>;
}): { accepted: boolean; canonical: string; rows: ClusterRow[]; unreached: string[] };
export function clusterShards(rows: Array<Record<string, unknown>>, opts?: { shardBytes?: number; partMax?: number }): {
  parts: string[];
  row: { clusters: number; rows: number; shards: number; shard_bytes: string; part_shards: string; part_bytes: string };
};
export function clusterManifestText(rows: Array<Record<string, unknown>>): string;
export function readClusters(
  manifest: string,
  ids: string[],
  opts: { read: (path: string) => Promise<string | null | undefined>; readRanges: (requests: RangeRequest[]) => Promise<RangeAnswer[]>; set?: string },
): Promise<{ rows: Array<Record<string, string>>; problems: Array<{ source: string; error: string }>; summary: Record<string, number | boolean> }>;
export function clusterRowsOver(
  identity: { canonical: Map<string, string>; aliases: Map<string, string[]> },
  rows: Array<{ alias: string; canonical: string }>,
): { rows: Array<{ alias: string; canonical: string }>; problems: string[] };
