/** Types for world-event-extract.js — the news extractor's pipeline: grouping, batches, the fixed prompt and the build (docs/world-events.md § the threads). */
import type { WorldEvent } from './world-events.js';

/** An article as the pipeline reads it: once by its canonical URL, with every reader that read it. */
export interface ExtractItem {
  url: string;
  canonical: string;
  outlet: string;
  day: string;
  reportedAt: string;
  country: string | null;
  theme: string | null;
  gdelt: { eventId: string; key: string; monitor: string; url: string; mentions: number; terms: string[] } | null;
  headline: string;
  summary: string | null;
  readers: Array<{ monitor: string; key: string; terms: string[] }>;
}
export interface ExtractGroup { group: string; items: ExtractItem[] }
export interface ExtractBatch { groups: ExtractGroup[] }

export const BATCH_ITEMS: number;
export const EXTRACT_SYSTEM: string;
/** The model's text answer as JSON (the object from its first `{` to its last `}`), or null. */
export function answerOfText(text: unknown): unknown;
export function canonicalUrl(raw: unknown): string | null;
export function extractItems(items: ReadonlyArray<Record<string, any>>): ExtractItem[];
export function groupOf(item: ExtractItem): string;
export function extractGroups(items: ReadonlyArray<Record<string, any>>): ExtractGroup[];
export function extractBatches(groups: ReadonlyArray<ExtractGroup>, max?: number): ExtractBatch[];
export function batchItems(batch: ExtractBatch): ExtractItem[];
export function batchPrompt(batch: ExtractBatch): string;
export function eventsOfAnswer(
  answer: unknown,
  batch: ExtractBatch,
  opts: { model: string; extractedAt: string; window?: { since: string; until: string } | null },
): { events: WorldEvent[]; dropped: Array<{ title?: string; key?: string; why: string; problems?: number }>; trimmed: number };
/** Whether a place id names a place the catalogs know (iso3:, iso3166-2:, a chokepoint), with its label. */
export function knownPlace(place: unknown): boolean;
