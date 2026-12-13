/** Types for world-event-media.js — a world event's media and the points of its places (docs/world-events.md § media and points). */
import type { WorldEvent } from './world-events.js';

export interface MediaItem {
  url: string;
  kind: 'image' | 'video';
  width?: number;
  height?: number;
  alt?: string;
  credit: string;
  license?: string;
  licenseUrl?: string;
  sourceUrl: string;
  outlet: string;
}
export type WikidataAsk =
  | { item: string }
  | { geonames: string }
  | { iso3166_2: string }
  | { iso3: string }
  | { ocd: string }
  | { city: { label: string; sub: string; ocd: string } };
export interface EventAsk { ask: WikidataAsk; placeId?: string; role: 'point' | 'picture' }
export interface WikidataAnswer { item: string; at: [number, number] | null; file: string | null }
export interface CommonsInfo {
  thumburl?: string; thumbwidth?: number; thumbheight?: number; mime?: string; descriptionurl?: string;
  extmetadata?: Record<string, { value?: unknown }>;
}

export const MEDIA_KINDS: readonly string[];
export const MEDIA_MAX: number;
export const MEDIA_PAGES: number;
export const COMMONS_PER_EVENT: number;
export const COMMONS_WIDTH: number;
export const MEDIA_PATH: string;
export const MEDIA_KEY_PREFIX: string;
export const ALT_MAX: number;
export const CREDIT_MAX: number;
export const ENRICH_PROGRAM: string;
export const COMMONS_OUTLET: string;
export function outletOf(pageUrl: string, outlet?: string | null): string;
export function pageMedia(html: string, opts: { pageUrl: string; outlet?: string | null }): MediaItem[];
export function freeLicense(shortName: unknown): boolean;
export function commonsMedia(info: CommonsInfo, opts: { hostedUrl: string }): MediaItem | null;
export function isHosted(url: unknown): boolean;
export function mediaProblems(media: unknown): string[];
export function wikidataAsks(event: WorldEvent): EventAsk[];
export function askKey(ask: WikidataAsk): string;
export function codeSparql(asks: WikidataAsk[]): string | null;
export function citySparql(asks: WikidataAsk[]): string | null;
export function pointOfWkt(wkt: unknown): [number, number] | null;
export function answersOfSparql(json: unknown): Map<number, WikidataAnswer>;
export function commonsFileOf(url: unknown): string | null;
export function pointsOf(asks: EventAsk[], answerOf: (ask: WikidataAsk) => WikidataAnswer | undefined): Array<{ placeId: string; at: [number, number]; atFrom: string }>;
export function pictureOf(asks: EventAsk[], answerOf: (ask: WikidataAsk) => WikidataAnswer | undefined): { file: string; item: string } | null;
export function mediaPages(event: WorldEvent, mayRead?: (terms: string[] | undefined) => boolean, max?: number): Array<{ url: string; outlet: string | null }>;
export function mergedMedia(...lists: Array<MediaItem[] | MediaItem | null>): MediaItem[];
export function needsEnrich(r: WorldEvent, now?: number | null): boolean;
export const RETRY_BARE_MS: number;
export const ACTOR_ITEMS: Readonly<Record<string, readonly string[]>>;
