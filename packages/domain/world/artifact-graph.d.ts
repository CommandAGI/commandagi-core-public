import type { ResearchProfile } from './research-profiles.js';

/** The universal graph's edges (docs/graph.md § the edges): types for artifact-graph.js. */
export interface ArtifactEdge {
  from: string;
  to: string;
  kind: string;
  /** Evidence copied from an explicit profile claim or source declaration, never inferred from its values. */
  provenance?: Record<string, unknown>;
  /** A flow edge's weight (`flow:<kind>`; docs/graph.md § flows). */
  quantity?: number;
  unit?: string;
  period?: string;
  metric?: string;
  measure?: string;
  reporter?: string;
  dimensions?: string;
  parts?: number;
  key?: string;
}
export interface CodeReaders {
  elements(text: string): { tag: string; props: Record<string, unknown> }[];
  imports(text: string): string[];
}

export declare const EDGE_KINDS: readonly string[];
export declare const RELATED_AS: string;
export declare const FLOW: string;
export declare const MAX_FILE_EDGES: number;
export declare function edgeFamily(kind: string): string;
export declare function isEdgeKind(kind: string): boolean;
export declare function isEntityId(id: string): boolean;
export declare function flowFileKind(path: string): string | null;
export declare function refTarget(from: string, ref: string, opts?: { home?: string | null }): { path: string } | { address: string } | null;
export declare function edgeFormat(path: string): "world" | "design" | "company" | "logistics" | "profile" | "data-source" | "run" | "relationships" | "graph" | "markdown" | "flow" | "code" | null;
export declare function saysEdges(path: string): boolean;
export declare function offerRefs(engineering: unknown): string[];
export declare function edgesOf(file: { path: string }, text: string, opts?: { code?: CodeReaders | null; home?: string | null; history?: boolean }): ArtifactEdge[];
export declare function flowEdges(text: string): ArtifactEdge[];

/** A validated evidence-bearing research profile, or null for unrelated/malformed JSON. */
export declare function researchProfileOf(path: string, text: string): ResearchProfile | null;
