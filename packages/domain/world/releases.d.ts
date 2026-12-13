/** Types for releases.js (a hardware release: docs/formats.md § a hardware release). */
export interface ReleaseVerdict { file: string; id: string; kind: string; status: 'passed' | 'failed' | 'skipped' | 'accepted' | 'unverified'; accepted?: number; reason?: string }
export interface ReleaseRecord {
    id: string; rev: string; of: string; frozen: string; product?: string; createdAt?: number; by?: string; note?: string; previous?: string;
    files: { path: string; digest: string }[];
    checks: ReleaseVerdict[];
    outputs: { path: string; digest: string; from?: string; kind?: string }[];
}
export const NOT_RELEASED: readonly string[];
export const REV: RegExp;
export const DIGEST: RegExp;
export function releasedPath(path: string): boolean;
export function isDesign(path: string): boolean;
export function verdictsOf(file: string, report: Record<string, any> | null | undefined): ReleaseVerdict[];
export function releaseRefusal(verdicts: ReleaseVerdict[]): string | null;
export function validateRelease<T extends ReleaseRecord>(r: T): T;
export function frozenFolder(paths: string[], folder: string): string;
export function outsidePaths(release: Pick<ReleaseRecord, 'files'>): string[];
export function releaseStanding(release: unknown): { ok: true; rev: string } | { ok: false; problems: string[] };
export function releaseStatus(release: Pick<ReleaseRecord, 'files'>, now: Record<string, string>): { same: boolean; changed: string[]; removed: string[]; added: string[] };
