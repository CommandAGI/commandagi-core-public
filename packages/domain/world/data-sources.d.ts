/** An authored declaration of evidence/coverage, not a scheduler or an authentication grant. */
export type DataSourceRole = 'subject' | 'script' | 'input' | 'manifest' | 'run' | 'output' | 'account' | 'transcript' | 'connection';
export type DataSourceState = 'unknown' | 'partial' | 'complete' | 'blocked';
export interface DataSourceOrigin {
    source_ref: string; source_kind: string; recorded_by: string; recorded_at: string;
}
export interface DataSourceCoverage {
    status: DataSourceState; scope: string | null; as_of: string | null;
    count: number | null; unit: string | null; reason: string | null;
}
export interface DataSourceSubject {
    ref: string; relationship: 'account-of' | 'controlled-by' | 'about';
    status: 'reported' | 'verified' | 'disputed'; source_ref: string; observed_at: string;
}
export interface DataSource {
    kind: 'data-source'; source_kind: string; name: string; provider: string | null;
    identity: { id: string | null; handle: string | null; url: string | null };
    subjects: DataSourceSubject[]; files: Array<{ ref: string; role: DataSourceRole }>;
    /** A descriptor file only; possession/sharing of this value conveys no connection authority. */
    connection_ref: string | null;
    origin: DataSourceOrigin; provenance: DataSourceOrigin[];
    rights: { license: string | null; redistribution: 'unknown' | 'restricted' | 'permitted'; source_ref: string | null };
    coverage: Record<'acquisition' | 'processing' | 'indexing', DataSourceCoverage>;
}
export declare const DATA_SOURCE_ROLES: DataSourceRole[];
export declare const DATA_SOURCE_STATES: DataSourceState[];
export declare function dataSource(source_kind: string, name: string, origin: DataSourceOrigin): DataSource;
export declare function dataSourceProblems(source: unknown): string[];
export declare function dataSourceOf(path: string, text: string): DataSource | null;
export declare function dataSourceRefs(source: unknown): Array<{ ref: string; role: DataSourceRole }>;
export declare function isDataSourceEvidenceRef(value: unknown): value is string;
export declare function isDataSourceFileRef(value: unknown): value is string;
export declare const DATA_SOURCE_SCHEMA: Record<string, unknown> & { required: string[] };
