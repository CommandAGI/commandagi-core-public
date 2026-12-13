/** Types for terms.js, the terms catalog of data owners (docs/records.md § 5). */
import type { SourceAdapter } from './sources';

export interface Terms {
  holder: string;
  /** The line shown under a thread or a record that uses the data. */
  attribution: string;
  redistribute: "yes" | "attribution" | "no";
  commercial: "yes" | "no" | "ask";
  thirdParty?: string | null;
  url: string | null;
  /** What was read, and when. */
  source?: string;
  /** A written promise holds every read back until the holder answers ("Until you answer, we do not read …"). */
  reads?: "held";
  /** The promise that holds the reads: its letter (consent-requests/) and its words. */
  hold?: string;
}
/** Every data owner's terms, by id, once. */
export declare const TERMS: Readonly<Record<string, Terms>>;
/** The terms of a source's records with these params (empty: public data); an unlisted id counts as "no". */
export declare function termsOf(
  adapter: (Pick<SourceAdapter, "id"> & { terms?: string | ((params: Record<string, unknown>) => string[]) }) | null | undefined,
  params?: Record<string, unknown>,
): { id: string; redistribute: "yes" | "attribution" | "no" }[];
/** The terms of one read once its records are known: `termsOf` and the ids the adapter adds from what it read (`readTerms`). */
export declare function termsOfRead(
  adapter: (Pick<SourceAdapter, "id"> & { terms?: string | ((params: Record<string, unknown>) => string[]); readTerms?: (records: unknown[]) => string[] }) | null | undefined,
  params?: Record<string, unknown>,
  records?: unknown[],
): { id: string; redistribute: "yes" | "attribution" | "no" }[];
/** The terms ids of this read whose holder is asked first: no read of them runs until they answer. */
export declare function heldTerms(
  adapter: (Pick<SourceAdapter, "id"> & { terms?: string | ((params: Record<string, unknown>) => string[]) }) | null | undefined,
  params?: Record<string, unknown>,
): string[];
