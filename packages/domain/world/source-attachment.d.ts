/** Types for source-attachment.js, the third read of a source read's new records (docs/capital.md § notice attachments). */
import type { SourceAdapter, SourceRecord } from "./sources.js";

export const ATTACHMENT_READS_PER_WAKE: number;
export const ATTACHMENT_FAILURES_IN_A_ROW: number;
export const MAX_ATTACHMENT_BYTES: number;
export function readAttachments(
  records: SourceRecord[],
  options: {
    adapterOf(record: SourceRecord): SourceAdapter | undefined;
    fetch: typeof fetch;
    textOf(bytes: Uint8Array, type: string): Promise<string>;
    store(path: string, text: string): Promise<void>;
    today: string;
    now?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    max?: number;
  },
): Promise<{
  records: SourceRecord[];
  held: SourceRecord[];
  read: number;
  failed: { about: string | undefined; error: string }[];
  stopped: "rate" | "failures" | null;
}>;
