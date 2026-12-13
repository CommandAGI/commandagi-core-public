/** Types for graphs.js — a knowledge graph as a view defined over ordinary files (docs/formats.md § graphs). */
export const GRAPH_EXT: '.graph.json';
export const ROW_FORMATS: string[];
export const DATABASE_FORMATS: string[];

export type NodeStatus = 'success' | 'failure' | 'pending' | 'unknown';
export const NODE_STATUSES: NodeStatus[];
export interface GraphNode { id: string; label: string; kind: string; path?: string; status?: NodeStatus; data?: Record<string, unknown>; source?: string; implicit?: boolean }
export interface GraphEdge { from: string; to: string; kind: string; class?: string; label?: string; status?: NodeStatus; data?: unknown; source?: string; quantity?: number; unit?: string; at?: string; until?: string; history?: Record<string, unknown>[] }
export interface NodeMapping { data?: false | string[]; id: string; label?: string; kind?: string; path?: string; status?: string; prefix?: string }
export interface EdgeMapping { from: string; to: string; kind?: string; label?: string; status?: string; prefix?: string; fromPrefix?: string; toPrefix?: string; quantity?: string; unit?: string; at?: string; until?: string; key?: string | string[]; history?: { at: string; values?: string[]; source?: string } }
export interface GraphSource { path?: string; from?: string; at?: string; query?: string; format?: string; ext?: string | string[]; nodes?: NodeMapping | NodeMapping[]; edges?: EdgeMapping; [k: string]: unknown }
export interface GraphQuery { node?: string; depth?: number; kinds?: string[]; edgeKinds?: string[]; edgeClass?: string[]; direction?: "up" | "down" | "both"; q?: string; maxNodes?: number; allowedScopes?: Array<'org_private' | 'public_and_platform' | 'benchmark_opt_in'> }
export interface GraphDefinition {
  name?: string;
  nodes: Array<Partial<GraphNode> & { id: string }>;
  edges: Array<Partial<GraphEdge> & { from: string; to: string }>;
  sources: GraphSource[];
  view?: GraphQuery;
  [k: string]: unknown;
}
/** A source's statement about the whole file it read (a run's forecast errors), keyed by `from: path`; an index
 *  source's is what it read (`index: <manifest>`: the focus, its keys, the datasets, tables and bytes). */
export type GraphSummaries = Record<string, Record<string, unknown>>;
export interface ResolvedGraph { nodes: GraphNode[]; edges: GraphEdge[]; problems: { source: string; error: string }[]; summaries?: GraphSummaries; /** A search's hits, in rank order. */ searched?: string[] }

export function isGraphFile(path: string): boolean;
export function parseGraphDefinition(text: string): { ok: true; graph: GraphDefinition } | { ok: false; error: string };
export function validateGraphDefinition(raw: unknown): { ok: true; graph: GraphDefinition } | { ok: false; error: string };
export function resolvePath(dir: string, rel: string): string | null;
export function dirOf(path: string): string;
export function field(row: unknown, spec: string | undefined): unknown;
export function rowsOf(path: string, text: string, at?: string): Record<string, unknown>[];
export function resolveGraph(
  def: GraphDefinition,
  opts: {
    graphPath?: string;
    read: (path: string) => Promise<string | null | undefined>;
    query?: (path: string, sql: string) => Promise<Record<string, unknown>[]>;
    /** Every file under a folder (project paths); a source whose path ends in `/` needs it. */
    list?: (dir: string) => Promise<string[]>;
    /** The node the query is about: an `index` source reads only the rows about it and its aliases. */
    focus?: string;
    /** The text of a search: an `index` source without a focus reads the entities whose labels hold its tokens. */
    search?: string;
    /** Byte ranges of files, for an `index` source (./table-index.js readIndexed). */
    readRanges?: (requests: Array<{ path: string; ranges: Array<{ offset: number; length: number }> }>) => Promise<Array<{ size: number; sha256?: string; bytes: Uint8Array[] } | null>>;
    extra?: Record<string, (source: GraphSource, ctx: { graphPath: string; read: (path: string) => Promise<string | null | undefined>; list?: (dir: string) => Promise<string[]> }) => Promise<{ nodes?: Array<Partial<GraphNode> & { id: string }>; edges?: Array<Partial<GraphEdge> & { from: string; to: string }>; problems?: Array<{ path?: string; error: string }>; summary?: Record<string, unknown> }>>;
  },
): Promise<ResolvedGraph>;
/** The focus node's flows summed by period (statistics.js flowTotals). */
export interface FlowTotal { side: 'out' | 'in'; kind: string; metric: string; unit: string; measure: string; reporter: string; dimensions: string; edges: number; periods: Array<{ at: string; quantity: number; n: number }> }
export function queryGraph(graph: { nodes: GraphNode[]; edges: GraphEdge[] }, query?: GraphQuery): { nodes: GraphNode[]; edges: GraphEdge[]; total: number; truncated: boolean; flows?: FlowTotal[] };
export function searchGraph(graph: { nodes: GraphNode[]; searched?: string[] }, text: string, limit?: number): GraphNode[];
export const SEARCH_NODES: number;
