/** Types for licences.js: an asset licence's terms, read from its SPDX id. */
export interface LicenceTerms {
  id: string;
  name: string;
  url: string;
  adapt: boolean;
  commercial: boolean;
  attribution: boolean;
  shareAlike: boolean;
}
export declare function licenceTerms(id: unknown): LicenceTerms | null;
export declare function licenceParts(expr: unknown): string[];
export declare function redistribution(expr: unknown): { copy: true } | { copy: false; why: string };
export declare function licenceLabel(expr: unknown): string | null;
export declare function ingestPlan<T extends { licence?: string | null }>(items: T[]): { copy: T[]; reference: (T & { why: string })[] };
