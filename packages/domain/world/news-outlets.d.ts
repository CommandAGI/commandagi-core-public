/** Types for news-outlets.js — the outlets' catalog from open data, and who covers a story (docs/news-app.md § who covers a story). */
import type { Story } from './news-stories.js';
export interface OutletOwner { wikidata: string; name: string | null; kind: string }
export interface Described { lean: string | null; phrase: string | null; at: string; model: string }
/** An article's infobox field, read by the wikitext's grammar (`field` null: the article has none). */
export interface InfoboxRead { lean: string | null; phrase: string | null; field: string | null; at: string }
export interface OutletDetail { articles: Array<{ lang: string; title: string }>; owners: string[] }
export interface OwnerLean { wikidata: string; name: string | null; lean: string | null; label: string | null; titles: number }
export interface Outlet {
  wikidata: string | null; name: string | null; country: string | null;
  lean: string | null; leanFrom: 'wikidata' | 'infobox' | 'wikipedia' | 'owner' | null; leanPhrase?: string | null; leanUrl?: string; leanField?: string | null; leanOwner?: { wikidata: string; name: string | null };
  /** The outlet's article in the English Wikipedia, by its title. */
  article: string | null;
  /** Its articles by key (`articleKey`): English first, then its own languages'. */
  articles?: string[];
  described?: Described; alignment: Array<{ wikidata: string; label: string | null }>; owners: OutletOwner[]; reliability: string | null;
}
export interface OutletCatalog {
  rule: string; readAt: string;
  sources: Array<{ field: string; holder: string; licence: string; url: string; terms: string }>;
  counts: { outlets: number; lean: number; leanFromWikidata: number; leanFromInfobox: number; leanFromWikipedia: number; leanFromOwner: number; owners: number; reliability: number };
  boxes: Record<string, InfoboxRead>;
  described: Record<string, Described>;
  outlets: Record<string, Outlet>;
}
export interface Coverage {
  outlets: Array<{ outlet: string; name: string | null; country: string | null; lean: string | null; leanFrom: string | null; reliability: string | null; owner: OutletOwner | null; wikidata: string | null }>;
  byLean: Record<string, number>; byCountry: Record<string, number>; byOwner: Record<string, number>; byReliability: Record<string, number>;
  rated: number; blindspot: 'left' | 'right' | null;
}
export const OUTLETS_FILE: string;
export const OUTLETS_RULE: string;
export const LEANS: readonly string[];
export const LEAN_TITLES: Readonly<Record<string, string>>;
export const LEAN_OF: Readonly<Record<string, string>>;
export const OWNER_KINDS: readonly string[];
export const OWNER_KIND_TITLES: Readonly<Record<string, string>>;
export const OWNER_KIND_OF: Readonly<Record<string, string>>;
export const RELIABILITY: readonly string[];
export const RELIABILITY_TITLES: Readonly<Record<string, string>>;
export const OUTLET_CLASSES: readonly string[];
export const OUTLETS_SPARQL: string;
export const RSP_PAGES: readonly string[];
export const BLINDSPOT_MIN_RATED: number;
export const BLINDSPOT_MAX_SHARE: number;
export function parseCsv(text: string): string[][];
export function hostOf(url: string): string | null;
export function outletsOfWikidata(csv: string): Map<string, Omit<Outlet, 'reliability'>>;
export function reliabilityOfRsp(wikitext: string): Map<string, string>;
export function outletsOfWikidataRows(rows: string[][]): Map<string, Omit<Outlet, 'reliability'>>;
export function csvReader(row: (cells: string[]) => void): { push(text: string): void; end(): void };
export function hostKeys(hosts: Iterable<string>): Set<string>;
export function articleKey(lang: string, title: string): string;
export function articleUrl(key: string): string;
export function outletDetailsSparql(qids: string[]): string;
export function ownersSparql(qids: string[]): string;
export function outletDetails(json: unknown): Map<string, OutletDetail>;
export function ownersOf(json: unknown): Map<string, OwnerLean>;
export function ownerLean(detail: OutletDetail | null | undefined, owners: Map<string, OwnerLean> | null | undefined): { lean: string; owner: { wikidata: string; name: string | null }; label: string | null } | null;
export const INFOBOX_FIELDS: Readonly<Record<string, readonly string[]>>;
export function templateParams(wikitext: string): Array<{ name: string; value: string }>;
export function infoboxPosition(wikitext: string, lang: string): { field: string; targets: string[]; phrase: string } | null;
export function itemsOfTitles(json: unknown, asked: string[]): Map<string, string>;
export function leanOfTargets(targets: string[], items: Map<string, string>): string | null;
export function buildCatalog(input: { wikidataCsv?: string; wikidataRows?: string[][]; rspWikitext: string; hosts: string[]; readAt: string; described?: Record<string, Described>; boxes?: Record<string, InfoboxRead>; details?: Map<string, OutletDetail> | null; owners?: Map<string, OwnerLean> | null }): OutletCatalog;
export const LEAD_MAX: number;
export const LEAN_PHRASE_KINDS: readonly string[];
export const LEAN_SYSTEM: string;
export function leanPrompt(title: string, lead: string): string;
export function applyLeanAnswer(lead: string, answer: unknown): { lean: string | null; phrase: string | null };
export function lookupHost<T>(table: Map<string, T> | Record<string, T> | null | undefined, host: string): T | null;
export function coverageOf(story: Story, catalog: OutletCatalog | null | undefined): Coverage;
