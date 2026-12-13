/** Types for records.js, the record check (docs/records.md § 1–3). */
export declare const U_DEFAULTS: readonly string[];
export declare const STATUSES: readonly string[];
export declare const ASSERTIONS: readonly string[];
export declare const FLAGS: readonly string[];
/** Subject schemes (§ 2.3): a description, or `{ single, describe }` for a scheme that names one thing. */
export declare const SUBJECT_SCHEMES: Readonly<Record<string, string | { single: boolean; describe: string }>>;
export declare function subjectProblem(about: unknown): string | null;
export declare function typeKnown(type: unknown): boolean;
export declare function optionalField(field: { type: string | readonly (string | null)[] }): boolean;
export declare function typeProblem(type: string | readonly (string | null)[], value: unknown): string | null;
export declare function dataProblems(cls: string, data: unknown): string[];
export declare function uProblem(u: unknown): string | null;
export declare function qualityProblems(cls: string, quality: unknown): string[];
export declare function recordProblems(
  record: { class: string; about?: unknown; data?: unknown; quality?: unknown; ref?: unknown },
  options?: { source?: boolean; unschemad?: boolean },
): string[];
