/** Types for world-event-verify.js — the article pipeline's verify step (docs/world-events.md § the threads, step 4). */
import type { WorldEvent } from './world-events.js';

/** An article page's own words, by its HTML's structure. */
export interface ArticleWords {
  headline: string | null;
  publishedAt: string | null;
  publishedDay: string | null;
  publishedFrom: string | null;
  dateline: string | null;
  lead: string;
}
export interface VerifySource { url: string; outlet?: string; publishedAt: string | null; terms: string[]; mayRead: boolean }
/** What provenance.verified keeps: never the article's words, only the happening's verb (the model's English word), the quoted day phrase and the fields changed. */
export interface Verified { url: string; at: string; model: string; publishedFrom: string | null; verb: string; dayPhrase: string; dayIs: string; changed: string[] }

export const LEAD_MAX: number;
export const RECENT_DAYS: number;
export const VERIFY_SYSTEM: string;
export const VERB_KINDS: readonly string[];
export function deedRefusal(answer: unknown): string | null;
export function phraseInArticle(phrase: unknown, article: Partial<Pick<ArticleWords, 'headline' | 'dateline' | 'lead'>>): boolean;
export function publishedOf(raw: unknown): { at: string; day: string } | null;
export function articleOfHtml(html: string): ArticleWords;
export function termsMayRead(terms: readonly string[] | undefined): boolean;
export function verifySources(event: WorldEvent): VerifySource[];
export function keptUnread(event: WorldEvent): boolean;
export function originsOf(urls: Iterable<string>): Map<string, string[]>;
export function robotsVerdict(text: string, status: number, path: string): { allowed: boolean; agent: string | null; line: string | null };
export function verifyPrompt(event: WorldEvent, article: ArticleWords): string;
export function resolvedDay(answer: unknown, publishedDay: string): { day: string; refused?: undefined } | { refused: string; day?: undefined };
export function applyVerification(
  event: WorldEvent,
  answer: unknown,
  article: Pick<ArticleWords, 'publishedDay'> & Partial<Pick<ArticleWords, 'headline' | 'dateline' | 'lead'>>,
  verified: { url: string; at: string; model: string; publishedFrom: string | null },
): { event: WorldEvent; changed: string[]; refused?: undefined } | { refused: string; event?: undefined; changed?: undefined };
export function answerOfText(text: unknown): unknown;
