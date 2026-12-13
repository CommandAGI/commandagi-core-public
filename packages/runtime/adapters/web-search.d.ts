/** Types for web-search.js (the executor, docs/search.md). */
import type { Access, WebProvider, WebResult, WebSettings, WebRateLimiter } from '../../domain/world/web-search.js';
export { WebSearchError } from '../../domain/world/web-search.js';
export interface WebMeter {
  hold(h: { provider: string; micros: number; units: Record<string, number>; ref: string }): Promise<string>;
  settle(holdId: string, s: { actualMicros: number; ref: string }): Promise<{ chargedMicros: number } | void>;
  release(holdId: string, reason: string): Promise<unknown>;
}
export interface WebCache {
  get(key: string): unknown | Promise<unknown>;
  put(key: string, value: unknown, seconds: number): unknown | Promise<unknown>;
}
/** Where a provider's Retry-After is remembered (docs/search.md § the plan): epoch ms until it may be asked again. */
export interface WebCooldown {
  get(providerId: string): number | null | Promise<number | null>;
  set(providerId: string, untilMs: number): unknown;
}
export interface ProviderOutcome {
  provider: string;
  state: 'ok' | 'cached' | 'failed' | 'unknown';
  access: Access;
  micros: number;
  listMicros: number;
  units: Record<string, number>;
  ms: number;
  results: number;
  error?: string;
}
export interface WebAnswer {
  capability: string;
  query?: string;
  url?: string;
  results: WebResult[];
  answer?: { text: string; citations: Array<{ url: string; title?: string }>; provider: string };
  providers: ProviderOutcome[];
  micros: number;
  ok: boolean;
}
export declare function webSearch(input: unknown, opts: {
  account?: string;
  access: (p: WebProvider) => Access;
  credentials?: (p: WebProvider, access: Access) => Promise<Record<string, string>>;
  baseUrl?: (p: WebProvider) => string | null;
  settings?: Partial<WebSettings>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  cache?: WebCache | null;
  limiter?: WebRateLimiter | null;
  meter?: WebMeter | null;
  cooldown?: WebCooldown | null;
  ref?: string;
  sleep?: (ms: number) => Promise<void>;
  onAnswer?: (p: WebProvider, access: Access, answer: { status: number; headers: Record<string, string>; text: string }) => unknown;
}): Promise<WebAnswer>;
