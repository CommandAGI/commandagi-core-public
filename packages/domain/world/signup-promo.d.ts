/** Types for signup-promo.js: free credits paid for by revenue, earned by milestones, and the surge watch. */
export interface PromoBudget { share: number; floorUsd: number; ceilingUsd: number; taperFromUsd: number; zeroAtUsd: number }
export type GrantKind = "signup" | "email" | "build" | "paid";
export type Milestone = Exclude<GrantKind, "signup">;
export interface PromoGrants { parts: Record<GrantKind, number>; minCredits: number; maxCredits: number; expiryDays: number; dailySpendCredits: number }
export interface SignupSurge { minPerHour: number; factor: number; z: number; clusterMin: number; clusterFactor: number; quietHours: number; weeks: number }
export interface AgentBounds { minDailyCap: number; maxDailyCap: number; maxFreeUsdPerDay: number; maxCreditsPerAccount: number }
export interface SignupWatch { capShares: number[]; conversionShift: number; conversionDays: number }
export interface WatchNotice { id: string; kind: "cap" | "conversion"; numbers: Record<string, number> }
export interface RevenueFact { metric: string; id: string; atMs: number; cents: number; currency: string }
export interface DayPlan {
  day: string; revenueUsd: number; monthlyUsd: number; spentMonthUsd: number; daysLeft: number; todayUsd: number;
  expectedSignups: number; perAccount: number; signupShare: number; credits: Record<GrantKind, number>;
  expiryDays: number; dailySpendCredits: number;
}
export type SliceKind = "ip" | "asn" | "domain" | "ua";
export interface Slice { ip: string | null; asn: string | null; domain: string | null; ua: string | null }
export interface Found { kind: SliceKind | "all"; value: string; count: number; baseline: number; z?: number }
export declare const CREDIT_USD: number;
export declare const ACCOUNT_CREDITS_MAX: number;
export declare const BUDGET_DESCRIBE: string;
export declare const BUDGET_DEFAULT: PromoBudget;
export declare const MILESTONES: readonly Milestone[];
export declare const GRANT_KINDS: readonly GrantKind[];
export declare const GRANTS_DESCRIBE: string;
export declare const GRANTS_DEFAULT: PromoGrants;
export declare const SURGE_DESCRIBE: string;
export declare const SURGE_DEFAULT: SignupSurge;
export declare const BOUNDS_DESCRIBE: string;
export declare const WATCH_DESCRIBE: string;
export declare const STRIPE_FEE: { bps: number; cents: number };
export declare const SLICE_KINDS: readonly SliceKind[];
export declare function budgetOk(v: unknown): v is PromoBudget;
export declare function grantsOk(v: unknown): v is PromoGrants;
export declare function surgeOk(v: unknown): v is SignupSurge;
export declare function boundsOk(v: unknown): v is AgentBounds;
export declare function watchOk(v: unknown): v is SignupWatch;
export declare function boundsRefusal(settings: { cap: number; grants: PromoGrants }, bounds: AgentBounds): string | null;
export declare function watchNotices(input: { day: string; count: number; cap: number; watch: SignupWatch; conversion?: { recent: number; prior: number; recentAccounts?: number; priorAccounts?: number } | null; sent?: Set<string> }): WatchNotice[];
export declare function netRevenue(facts: readonly RevenueFact[], fee?: { bps: number; cents: number }): { cents: number; parts: Record<string, number> };
export declare function monthlyBudgetUsd(revenueUsd: number, budget: PromoBudget): number;
export declare function signupShare(revenueUsd: number, budget: PromoBudget, part: number): number;
export declare function dayOf(ms: number): string;
export declare function monthOf(ms: number): string;
export declare function daysLeft(day: string): number;
export declare function ewma(values: readonly number[], alpha?: number): number;
export declare function dayPlan(input: { day: string; revenueUsd: number; spentMonthUsd: number; expectedSignups: number; budget: PromoBudget; grants: PromoGrants; bounds: AgentBounds }): DayPlan;
export declare function hourOfWeek(ms: number): number;
export declare function rateSpike(input: { count: number; sameHour: readonly number[]; lastDay: readonly number[]; surge: SignupSurge }): { spike: boolean; count: number; baseline: number; z: number };
export declare function ipBlock(ip: string | null | undefined): string | null;
export declare function domainOf(email: string | null | undefined): string | null;
export declare function isDisposable(domain: string | null | undefined): boolean;
export declare function clusters(input: { window: readonly Slice[]; baseline: Partial<Record<SliceKind, Record<string, number>>>; surge: SignupSurge }): Found[];
export declare function surgeOf<T extends { kind: string; value: string }>(slice: Slice, open: readonly T[]): T | null;
export declare function surgeChanges<T extends { id: string; kind: string; value: string; lastSeenAt: number }>(input: { found: readonly Found[]; open: readonly T[]; now: number; surge: SignupSurge }): { opens: Found[]; seen: string[]; closes: string[] };
export declare function expiredMilli(input: { left: number; grants: readonly { milli: number; atMs: number }[]; now: number; expiryDays: number }): number;
