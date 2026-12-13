/** Types for pacer.js, the pacer of a source adapter's rate bucket (docs/scripts.md § the pacer). */
import type { RateLimit } from "./sources.js";
export type { RateLimit };
export interface Bucket {
  log: number[];
  waiting: Record<string, { since: number; until: number; n: number }>;
}
export type PacerAnswer =
  | { ok: true; state: Bucket; sendInMs?: number; never?: undefined; waitMs?: undefined }
  | { ok: false; state: Bucket; waitMs: number; never?: undefined; sendInMs?: undefined }
  | { ok: false; state: Bucket; never: string; waitMs?: undefined; sendInMs?: undefined };
export declare const PER_MS: Readonly<Record<RateLimit["per"], number>>;
/** How long a read waits for its own slot before it is paced instead (`admit`'s `maxSendMs`). */
export declare const SLOT_WAIT_MS: number;
/** A declared gap between two requests of a bucket as milliseconds (`'3s'`), or null when it is not one. */
export declare function everyMsOf(every: unknown): number | null;
export declare function rateProblem(rate: unknown): string | null;
export declare function bucketOf(adapter: { rate?: { by: string } } | null, account?: { id: string; service: string } | null): string | null;
export declare function limitsOf(
  adapter: { rate?: { by: string; limits?: RateLimit[] } } | null,
  account?: { service: string; limits?: RateLimit[] } | null,
): RateLimit[];
export declare function emptyBucket(): Bucket;
export interface Spend {
  charges: { t: number; usd: number; why: string }[];
}
export type SpendAnswer =
  | { ok: true; state: Spend; spentUsd: number; never?: undefined; waitMs?: undefined }
  | { ok: false; state: Spend; spentUsd: number; waitMs: number; never?: undefined }
  | { ok: false; state: Spend; never: string; spentUsd?: undefined; waitMs?: undefined };
export declare const SPEND_WINDOW_MS: number;
export declare function emptySpend(): Spend;
export declare function admitSpend(
  state: Spend | null | undefined,
  input: { maxPerDay: number; usd: number; now: number; why?: string },
): SpendAnswer;
export declare function admit(
  state: Bucket | null | undefined,
  input: { limits: RateLimit[]; n?: number; caller: string; now: number; holdMs?: number; everyMs?: number; maxSendMs?: number; guardMs?: number },
): PacerAnswer;
