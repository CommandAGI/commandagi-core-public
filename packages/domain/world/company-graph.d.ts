/** Types for company-graph.js — a company's graph from every substrate that names it (docs/formats.md § graphs). */

export interface CompanyGraphNode { id: string; kind: string; label: string; path?: string; implicit?: boolean; data?: Record<string, unknown>; history?: Array<Record<string, unknown>> }
export interface CompanyGraphEdge { from: string; to: string; kind: string; label?: string; data: Record<string, unknown>; history?: Array<Record<string, unknown>> }
export interface CompanyGraph { nodes: CompanyGraphNode[]; edges: CompanyGraphEdge[]; problems: Array<{ path?: string; error: string }> }
export interface MonitorEntry { path: string; about?: string; record?: string; ticker?: string; name?: string; class?: string; adapters?: string[] }
export interface NarrativeEntry { path: string; title?: string; follows: string[] }

/**
 * `{ "from": "company", "path": "…/records/companies/<slug>", "roles"?: false, "insiders"?: false }`: a record's graph;
 * `"path": "…/records/companies"` (with `"category"?`): every record's.
 */
export function companySource(
    spec: { path?: unknown; roles?: unknown; insiders?: unknown; category?: unknown },
    io: {
        graphPath?: string;
        read: (path: string) => Promise<string | null | undefined>;
        /** Every file under a folder, at any depth (drive paths). */
        list: (folder: string) => Promise<string[]>;
        monitors?: MonitorEntry[];
        narratives?: NarrativeEntry[];
        readBy?: string;
    },
): Promise<CompanyGraph>;

export function buildRecordGraph(record: string, io: { read: (path: string) => Promise<string | null>; list: (dir: string) => Promise<string[]>; monitors?: MonitorEntry[]; narratives?: NarrativeEntry[]; readBy?: string; peopleRoles?: boolean; insiders?: boolean; facts?: (monitorPath: string) => Promise<{ records: unknown[]; stream: string } | null> }): Promise<CompanyGraph>;
export function buildOrgGraph(org: string, io: Record<string, unknown>): Promise<CompanyGraph>;
/** Each person's active roles (`roles`) and director roles (`boards`) at each quarter end, from `insider-of` edges. */
export function insiderCounts(edges: CompanyGraphEdge[]): Array<{ id: string; kind: "person"; history: Array<Record<string, unknown>> }>;
export function graphFeatures(graph: CompanyGraph, root: string): Record<string, unknown>;
export function csvRows(text: string | null | undefined): Array<Record<string, string>>;
export function join(dir: string, rel: string): string | null;
