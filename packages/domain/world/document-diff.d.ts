/** Types for document-diff.js (a semantic diff of a flow, a system, requirements or an interface; docs/engineering.md § what changed). */
export const DOCUMENT_FORMATS: readonly ['flow', 'system', 'requirements', 'interface'];
export interface DeclaredDocument { format: string; document: unknown }
export interface DocumentDiff {
    kind: 'flow' | 'system' | 'requirements' | 'interface';
    same: boolean;
    changes: Record<string, unknown>[];
    rollup?: Record<string, unknown>;
}
export function singular(k: string): string;
export function documentDiff(a: DeclaredDocument, b: DeclaredDocument): DocumentDiff;
export function changeFields(changes: Record<string, unknown>[]): string;
export function documentDiffLines(d: DocumentDiff): string[];
