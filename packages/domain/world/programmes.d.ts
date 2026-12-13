/** Types for programmes.js: what an account gets when it matches a declared circumstance. */
export interface ProgrammeDiscount { planId: string; percent: number; months: number }
export interface ProgrammeFree { planId: string; places: number; days: number; periodDays: number; periodCredits: number }
export interface ProgrammeRule {
  name: string;
  emailDomains: string[];
  statement: string;
  verifyDays: number;
  discount?: ProgrammeDiscount;
  free?: ProgrammeFree;
}
export type AddressRefusal = "not_an_address" | "subaddress" | "domain";
export declare const CREDIT_USD: number;
export declare const PROGRAMMES_DESCRIBE: string;
export declare function programmeOk(v: unknown): v is ProgrammeRule;
export declare function programmesOk(v: unknown): v is Record<string, ProgrammeRule>;
export declare function eligibleAddress(rule: Pick<ProgrammeRule, "emailDomains">, email: unknown): { ok: true; mailbox: string } | { ok: false; why: AddressRefusal };
export declare function couponId(id: string, rule: ProgrammeRule): string;
export declare function freePeriods(free: ProgrammeFree): number;
export declare function poolMaxCredits(rule: ProgrammeRule): number;
export declare function poolMaxUsd(rule: ProgrammeRule): number;
export declare function placeTerms(free: ProgrammeFree, at: number): { freeUntil: number; periodMs: number };
export declare function periodOf(claimedAt: number, periodMs: number, now: number): number;
