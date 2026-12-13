/** Types for source-detail.js, the second read of a source read's new records (docs/capital.md § topics' full text). */
import type { SourceAdapter, SourceRecord } from "./sources.js";

export const DETAIL_READS_PER_WAKE: number;
export const DETAIL_FAILURES_IN_A_ROW: number;
export function detailGapMs(rate: { per: string; max: number } | undefined): number;
export function readDetails(
  records: SourceRecord[],
  options: {
    adapterOf(record: SourceRecord): SourceAdapter | undefined;
    fetch: typeof fetch;
    today: string;
    now?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    max?: number;
    /** The account's fields a detail's requests name (a declared user agent). */
    secrets?: Record<string, unknown>;
  },
): Promise<{
  records: SourceRecord[];
  held: SourceRecord[];
  read: number;
  failed: { about: string | undefined; error: string }[];
  stopped: "rate" | "failures" | null;
}>;
