/** Types for folder-graph.js — the `folder` source of a `.graph.json` (docs/formats.md § graphs). */
/** A file's text, or a file in code given as `value`: the document its run declared. */
export type FolderFile = { path: string; text: string } | { path: string; value: unknown };
export interface FolderGraphNode {
  id: string;
  kind: string;
  label: string;
  modality: 'abstract' | 'spatial' | 'temporal' | 'visual' | 'auditory' | 'linguistic';
  sourceUrl?: string;
  ts?: number;
  unresolved?: boolean;
}
export interface FolderGraphEdge { id: string; kind: string; family: 'compositional' | 'temporal' | 'grounding' | 'semantic' | 'interactive'; from: string; to: string; label?: string }
export function isFolderGraphFile(path: string): boolean;
export function buildFolderGraph(files: readonly FolderFile[]): { nodes: FolderGraphNode[]; edges: FolderGraphEdge[]; problems: { path: string; error: string }[] };
export function folderSource(files: readonly FolderFile[]): {
  nodes: { id: string; label: string; kind: string; path?: string }[];
  edges: { from: string; to: string; kind: string; label?: string }[];
  problems: { path: string; error: string }[];
};
