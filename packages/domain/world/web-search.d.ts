/** Types for web-search.js (docs/search.md). */
export type Capability = 'search' | 'news' | 'academic' | 'code' | 'social' | 'images' | 'video' | 'similar' | 'fetch' | 'crawl' | 'answer' | 'research';
export type Access = 'byo' | 'platform' | 'keyless' | null;
export interface WebRequest {
  capability: Capability;
  query?: string;
  url?: string;
  limit: number;
  pages?: number;
  since?: string;
  until?: string;
  domains: string[];
  excludeDomains: string[];
  language?: string;
  country?: string;
  provider?: string;
  fanOut?: number;
}
export interface PassthroughPriceShape {
  provider: string;
  service: string;
  currency: 'USD';
  oneTimeMicros: number;
  monthlyMicros: number;
  usage: Array<{ unit: string; micros: number }>;
  source: 'provider-list-price' | 'provider-quote';
  checkedAt: string;
  marginRule: 'round-up';
  sourceUrl?: string;
  confirmed?: boolean;
  note?: string;
}
/** A provider's own limit: at most `calls` in any window of `ms`. Grammar: an object, or a function of `access`. */
export type WebRate = { calls: number; ms: number };
export interface WebRateLimiter {
  take(key: string, rate: WebRate | null): { ok: boolean; waitMs: number };
}
export interface WebProvider {
  id: string;
  name: string;
  homepage: string;
  docs: string;
  base: string | null;
  hosts: string[];
  setting?: string;
  narrow?: boolean;
  /**
   * `env`: the name a person's own key has in their environment (byo). `platform`: CommandAGI's own key, as the field
   * of a service account (`brave.API_KEY`, docs/services.md); absent: CommandAGI's key is read by `env`.
   */
  credentials: Array<{ env: string; platform: string; optional?: boolean }>;
  price: PassthroughPriceShape | null;
  limits?: string;
  rate?: WebRate | ((access: Access) => WebRate | null);
  status?: string;
  capabilities: Partial<Record<Capability, unknown>>;
}
export interface WebResult {
  url: string;
  title: string;
  snippet: string;
  content: string | null;
  published: string | null;
  source: string;
  sources?: Array<{ provider: string; rank: number }>;
  score: number | null;
  extra: Record<string, unknown>;
}
export interface WebSettings {
  providers: string[];
  exclude: string[];
  fanOut: number;
  maxCostMicros: number;
  cacheSeconds: number | null;
  searxng: string | null;
}
export interface PlanRow { id: string; access: Access; units: Record<string, number>; estimateMicros: number; listMicros: number }
export declare const PROVIDERS: readonly WebProvider[];
export declare const CAPABILITIES: Readonly<Record<Capability, { needs: 'query' | 'url'; label: string }>>;
export declare const CAPABILITY_IDS: readonly Capability[];
export declare const SEARCH_KINDS: readonly Capability[];
export declare const LIMIT_MAX: number, PAGES_MAX: number, FAN_OUT_MAX: number, QUERY_MAX: number;
export declare const ERROR_STATUS: Readonly<Record<string, number>>;
export declare class WebSearchError extends Error {
  code: string;
  /** For `insufficient_credits`: the purse and what the hold needed (the platform offers a top-up for it). */
  need?: { account: string; principal: string; neededMilli: number };
  constructor(code: string, message: string, need?: { account: string; principal: string; neededMilli: number });
}
export declare function providerById(id: string): WebProvider | null;
export declare function validateRequest(input: unknown): WebRequest;
export declare function estimateUnits(provider: WebProvider, req: WebRequest): Record<string, number>;
export declare function listMicros(provider: WebProvider, units: Record<string, number>): number;
export declare function credentialNames(provider: WebProvider): string[];
export declare function keyless(provider: WebProvider): boolean;
export declare const WEB_SETTINGS_DEFAULTS: Readonly<WebSettings>;
export declare function webSettings(get: (key: string) => unknown): WebSettings;
export declare function accessOf(provider: WebProvider, opts: { keySource: (env: string) => 'byo' | 'platform' | null; settings?: Partial<WebSettings> }): Access;
export declare function plan(req: WebRequest, opts: { access: (p: WebProvider) => Access; settings?: Partial<WebSettings> }): { candidates: PlanRow[]; fanOut: number };
export declare function canonicalUrl(href: string): string;
export declare function merge(lists: Array<{ provider: string; results: WebResult[] }>, limit?: number): WebResult[];
export declare const CACHE_SECONDS: Readonly<Record<Capability, number>>;
export declare function cacheSeconds(req: WebRequest, settings?: Partial<WebSettings>): number;
export declare function cacheKey(account: string, providerId: string, req: WebRequest): string;
export declare function describeProviders(access?: (p: WebProvider) => Access): Array<Record<string, unknown>>;
export declare function rateOf(provider: WebProvider, access: Access): WebRate | null;
export declare function rateLimiter(now?: () => number): WebRateLimiter;
export declare function baseUrlEnv(provider: WebProvider): string;
export declare function providerHosts(): Record<string, string[]>;
export interface WebTool { name: string; description: string; inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false } }
export declare const WEB_TOOLS: readonly WebTool[];
export declare function toolRequest(name: string, args?: Record<string, unknown>): Record<string, unknown>;
