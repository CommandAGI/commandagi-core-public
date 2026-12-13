/** Types for world-event-mappers.js — the mappers of structured records to world events (docs/world-events.md § the mappers). */
import type { WorldEvent } from './world-events.js';

/** A mapped event: a world event without its derived fields (coverage, salience, terms, visibility). */
export type MappedEvent = Omit<WorldEvent, 'terms' | 'visibility'> & { terms?: string[]; visibility?: 'public' | 'private' };

export const MAPPER_READER: string;
export const MAPPED_ROOTS: readonly string[];
export const SERIES_ROOTS: readonly string[];
export const SERIES_LOOKBACK_MS: Readonly<Record<string, number>>;
export function seriesLookbackMs(monitor: string): number;
export const SERIES_CLASSES: readonly string[];
export const PEAK_RANK: number;
export const CROSSING_GAP_DAYS: number;
export const EMERGE_RANK: number;
export function seriesMonitor(monitor: string): boolean;
export function trendCrossings(records: ReadonlyArray<Record<string, any>>): MappedEvent[];
export const RECENT_DAYS: number;
export const UCDP_RECENT_DAYS: number;
export const FULL_LIST: number;
export const COURTS: Readonly<Record<string, { label: string; appellate: boolean; scope: string; region: string; country?: string }>>;
export const EIGHT_K_ITEMS: Readonly<Record<string, readonly [string, string]>>;
export const GDELT_CAMEO: Readonly<Record<string, readonly [string, string, string] | null>>;
export const GDELT_MIN_MENTIONS: number;
export const GDELT_RECENT_DAYS: number;
export function gdeltKindOf(code: string): readonly [string, string, string] | null;
export const MAPPERS: ReadonlyArray<{ family: string; classes: readonly string[]; map: (record: any, ctx: { monitor?: string }) => MappedEvent | MappedEvent[] | null }>;
export function mapperOf(cls: string): (typeof MAPPERS)[number] | null;
export function mapped(cls: string): boolean;
export function mapRecord(record: unknown, ctx?: { monitor?: string }): MappedEvent[] | null;
export function combineMapped(held: MappedEvent | WorldEvent, fresh: MappedEvent): MappedEvent;
export function mapRecords(items: ReadonlyArray<Record<string, any>>): { events: MappedEvent[]; records: number; skipped: { notEvents: number; fullLists: number } };
