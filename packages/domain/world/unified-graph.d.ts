import type { GraphDefinition, GraphEdge, GraphNode } from './graphs.js';

export type DataScope = 'org_private' | 'public_and_platform' | 'benchmark_opt_in';

export const DATA_SCOPES: readonly DataScope[];
export const DEFAULT_FILE_SCOPE: DataScope;
export const DEFAULT_WORLD_SCOPE: DataScope;

export interface WorkspaceFileInput {
  path: string;
  text?: string;
  value?: unknown;
  scope?: DataScope;
}

export interface SameAsInput {
  alias: string;
  canonical: string;
  evidence?: string;
}

export interface UnifiedGraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  sameAs: SameAsInput[];
  scopes: DataScope[];
  problems: Array<{ source: string; error: string }>;
}

export interface UnifiedTraversalResult {
  startId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  paths: Record<string, Array<{ from: string; to: string; kind: string }>>;
}

export function resolveRelativeFile(fromFile: string, spec: string): string | null;
export function normalizeEntityId(raw: string): string | null;
export function extractEntityRefs(text: string): Array<{ id: string; kind: string; predicate: string }>;
export function extractFileDependencies(
  file: WorkspaceFileInput,
  opts?: { knownPaths?: Set<string> | null; defaultScope?: DataScope; worldScope?: DataScope; includePackages?: boolean },
): { nodes: GraphNode[]; edges: GraphEdge[]; sameAs: SameAsInput[] };
export function filterGraphByScope<T extends { nodes?: GraphNode[]; edges?: GraphEdge[] }>(graph: T, allowedScopes: DataScope[]): T;
export function buildUnifiedGraph(opts?: {
  files?: WorkspaceFileInput[];
  worldGraph?: { nodes?: GraphNode[]; edges?: GraphEdge[] };
  sameAs?: SameAsInput[];
  allowedScopes?: DataScope[];
  defaultFileScope?: DataScope;
  defaultWorldScope?: DataScope;
  includePackages?: boolean;
}): UnifiedGraphResult;
export function traverseUnifiedGraph(
  graph: { nodes?: GraphNode[]; edges?: GraphEdge[] },
  opts?: {
    startId?: string;
    maxDepth?: number;
    allowedScopes?: DataScope[] | null;
    edgeKinds?: string[] | null;
    kinds?: string[] | null;
    direction?: 'both' | 'out' | 'in';
  },
): UnifiedTraversalResult;
export function emitUnifiedRelationsCsv(
  unified: Pick<UnifiedGraphResult, 'nodes' | 'edges' | 'sameAs'>,
  opts?: { observedAt?: string; reader?: string; sourceName?: string },
): Map<string, string>;
export function unifiedSource(
  files: WorkspaceFileInput[],
  opts?: Parameters<typeof buildUnifiedGraph>[0],
): { nodes: GraphNode[]; edges: GraphEdge[]; problems: Array<{ path?: string; error: string }>; summary: Record<string, unknown> };
export function unifiedGraphDefinition(opts?: {
  name?: string;
  relationPaths?: string[];
  recordPaths?: string[];
  sameAs?: string[];
  worldModelIndex?: string | null;
  sameAsIndex?: string[];
  includeFolderSource?: boolean;
}): GraphDefinition;
