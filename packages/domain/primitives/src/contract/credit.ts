/**
 * Credit: the financing cycle the contract services (kernel k5, k6, k9).
 *
 *   mandate   — an investor commits capital on terms (amount, rate, term, installments, who may borrow);
 *   facility  — a borrower draws on a mandate: the agreement both accept, with its whole schedule fixed up front;
 *   issuance  — the facility's claim is a bond, split into participations (1 unit = 1 cent of principal) held by the
 *               investor; the issuance premium (law `poolPremiumBps`) goes to the protection pool from the drawdown;
 *   servicing — on each due date the contract collects what is due from the borrower's balance (the borrower agreed
 *               to it in the facility), takes the law's servicing fee for the commons, and distributes the rest to the
 *               holders pro rata;
 *   transfer  — a holder may sell participations to anyone (a consenting exchange the law cannot forbid);
 *   default   — an installment unpaid past the grace period is a default: each holder files a breach case for their
 *               share, and justice (k6) executes the judgment against the borrower's holdings; what cannot be
 *               collected is claimed from the pool (k9) and stays owed. Each such case counts the facility's remaining
 *               principal — the face value of the bonds in default — in its stakes, so the engine spends for the
 *               holders' whole loss, not only the claimant's share (`remainingPrincipal`).
 *
 * No politics anywhere: the contract sets no rate and refuses no exchange; it only keeps the agreement. Integer cents;
 * interest is simple, on the outstanding principal, floored. Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { contractHash } from "./hash";
import { issuancePremiumCents } from "./pool";
import type { Law } from "./law";
import type { CaseFiling } from "./justice";

const YEAR_MS = 365 * 86_400_000;

export const InsuranceTier = lazySchema(() => z.enum(["uninsured", "insured-1"]));
export type InsuranceTier = z.infer<typeof InsuranceTier>;

export const Mandate = lazySchema(() => z.object({
  insurance: InsuranceTier.default("uninsured"),
  investor: z.string().min(1),
  /** Capital committed, cents. */
  capitalCents: z.number().int().positive(),
  /** Smallest and largest single facility. */
  minFacilityCents: z.number().int().positive(),
  maxFacilityCents: z.number().int().positive(),
  /** Annual simple interest, basis points. */
  rateBps: z.number().int().min(0).max(100_000),
  termMs: z.number().int().positive(),
  installments: z.number().int().min(1).max(360),
  /** Who may borrow: anyone, or only persons (an entity with a valid personhood proof). */
  borrowers: z.enum(["anyone", "persons"]),
  /** The mandate takes no new facilities after this instant. */
  openUntil: z.number().int(),
}));
export type Mandate = z.infer<typeof Mandate>;

export interface MandateRecord extends Mandate {
  id: string;
  createdAt: number;
  /** Capital not yet drawn (escrowed from the investor at creation). */
  availableCents: number;
  closed: boolean;
}

export function mandateRefusals(m: Mandate, now: number): string[] {
  const r: string[] = [];
  if (m.minFacilityCents > m.maxFacilityCents) r.push("min_above_max");
  if (m.maxFacilityCents > m.capitalCents) r.push("max_above_capital");
  if (m.openUntil <= now) r.push("already_closed");
  return r;
}

export async function openMandate(m: z.input<typeof Mandate>, now: number): Promise<{ mandate: MandateRecord } | { refused: string[] }> {
  const parsed = Mandate.parse(m);
  const refused = mandateRefusals(parsed, now);
  if (refused.length) return { refused };
  return { mandate: { ...parsed, id: await contractHash("mandate", { ...parsed, createdAt: now }), createdAt: now, availableCents: parsed.capitalCents, closed: false } };
}

export interface Installment {
  n: number;
  due: number;
  principalCents: number;
  interestCents: number;
  paidCents: number;
}

export interface Facility {
  insurance: InsuranceTier;
  /** Coverage ceiling fixed at draw; no promise of pool solvency. */
  insuranceCapCents: number;
  id: string;
  mandateId: string;
  borrower: string;
  principalCents: number;
  rateBps: number;
  schedule: Installment[];
  /** Issuance premium paid to the pool out of the drawdown. */
  premiumCents: number;
  /** What the borrower received. */
  disbursedCents: number;
  /** Participations: holder → units (1 unit = 1 cent of principal). Sums to principal. */
  holders: Record<string, number>;
  state: "active" | "repaid" | "defaulted";
  drawnAt: number;
  /** Cases filed on default, by holder. */
  defaultCases: Record<string, string>;
  /** Stable timestamp for resumable default filings. */
  defaultAt?: number;
}

export const FacilityRequest = lazySchema(() => z.object({
  mandateId: z.string().min(1),
  borrower: z.string().min(1),
  principalCents: z.number().int().positive(),
  purpose: z.string().min(1).max(5_000),
}));
export type FacilityRequest = z.infer<typeof FacilityRequest>;

/** The full schedule: equal principal per installment (remainder in the last), interest on what is outstanding. */
export function schedule(principalCents: number, rateBps: number, termMs: number, n: number, start: number): Installment[] {
  const period = Math.floor(termMs / n);
  const base = Math.floor(principalCents / n);
  let outstanding = principalCents;
  const out: Installment[] = [];
  for (let i = 1; i <= n; i++) {
    const principal = i === n ? outstanding : base;
    const interest = Math.floor((outstanding * rateBps * period) / (10_000 * YEAR_MS));
    out.push({ n: i, due: start + period * i, principalCents: principal, interestCents: interest, paidCents: 0 });
    outstanding -= principal;
  }
  return out;
}

export function facilityRefusals(m: MandateRecord, req: FacilityRequest, ctx: { borrowerIsPerson: boolean; now: number }): string[] {
  const r: string[] = [];
  if (m.closed || ctx.now > m.openUntil) r.push("mandate_closed");
  if (req.borrower === m.investor) r.push("self_dealing");
  if (req.principalCents < m.minFacilityCents || req.principalCents > m.maxFacilityCents) r.push("outside_mandate_size");
  if (req.principalCents > m.availableCents) r.push("mandate_exhausted");
  if (m.borrowers === "persons" && !ctx.borrowerIsPerson) r.push("borrower_not_a_person");
  return r;
}

/** Draw a facility on a mandate. The borrower accepts the returned terms by drawing (the agreement). */
export async function drawFacility(m: MandateRecord, req: FacilityRequest, law: Law, ctx: { borrowerIsPerson: boolean; now: number }): Promise<{ facility: Facility; mandate: MandateRecord } | { refused: string[] }> {
  const r = FacilityRequest.parse(req);
  const refused = facilityRefusals(m, r, ctx);
  if (refused.length) return { refused };
  const premium = (m.insurance === "insured-1" ? issuancePremiumCents(r.principalCents, law.parameters.poolPremiumBps) : 0);
  const body = { mandateId: m.id, borrower: r.borrower, principalCents: r.principalCents, drawnAt: ctx.now };
  const facility: Facility = {
    id: await contractHash("facility", body),
    ...body,
    insurance: m.insurance,
    insuranceCapCents: m.insurance === "insured-1" ? law.parameters.poolClaimCapCents : 0,
    rateBps: m.rateBps,
    schedule: schedule(r.principalCents, m.rateBps, m.termMs, m.installments, ctx.now),
    premiumCents: premium,
    disbursedCents: r.principalCents - premium,
    holders: { [m.investor]: r.principalCents },
    state: "active",
    defaultCases: {},
  };
  return { facility, mandate: { ...m, availableCents: m.availableCents - r.principalCents } };
}

export function amountDue(f: Facility, now: number): number {
  return f.schedule.filter((i) => i.due <= now).reduce((s, i) => s + i.principalCents + i.interestCents - i.paidCents, 0);
}

export function outstanding(f: Facility): number {
  return f.schedule.reduce((s, i) => s + i.principalCents + i.interestCents - i.paidCents, 0);
}

/**
 * The facility's remaining principal: the face value of the bonds still held (1 unit = 1 cent of principal). A
 * payment covers an installment's interest before its principal. A judgment that puts the bonds in default moves this
 * much of the holders' value, so a case on the facility counts it in its stakes (`justice.ts` `caseStakesCents`).
 */
export function remainingPrincipal(f: Facility): number {
  return f.schedule.reduce((s, i) => s + Math.max(0, i.principalCents - Math.max(0, i.paidCents - i.interestCents)), 0);
}

/** Pro-rata split by units, cumulative floor over holders sorted by id: exact. */
export function splitByUnits(holders: Record<string, number>, amount: number): Record<string, number> {
  const ids = Object.keys(holders).filter((h) => holders[h]! > 0).sort();
  const total = ids.reduce((s, h) => s + holders[h]!, 0);
  const out: Record<string, number> = {};
  let cumulative = 0;
  let allocated = 0;
  for (const h of ids) {
    cumulative += holders[h]!;
    const target = total === 0 ? 0 : Math.floor((cumulative * amount) / total);
    out[h] = target - allocated;
    allocated = target;
  }
  return out;
}

export interface Repayment {
  facility: Facility;
  /** Applied to the schedule. */
  appliedCents: number;
  servicingCents: number;
  /** holder → cents. */
  distributions: Record<string, number>;
}

/** Apply a payment to the earliest unpaid installments, take the servicing fee, distribute the rest to holders. */
export function applyRepayment(f: Facility, amountCents: number, law: Law): Repayment {
  let left = Math.min(amountCents, outstanding(f));
  const applied = left;
  const sched = f.schedule.map((i) => {
    const open = i.principalCents + i.interestCents - i.paidCents;
    const pay = Math.min(open, left);
    left -= pay;
    return { ...i, paidCents: i.paidCents + pay };
  });
  const servicing = Math.floor((applied * law.parameters.creditServicingBps) / 10_000);
  const next: Facility = { ...f, schedule: sched };
  if (outstanding(next) === 0) next.state = "repaid";
  return { facility: next, appliedCents: applied, servicingCents: servicing, distributions: splitByUnits(f.holders, applied - servicing) };
}

export function transferRefusal(f: Facility, from: string, to: string, units: number): string | null {
  if (!Number.isInteger(units) || units <= 0) return "units_positive";
  if (from === to) return "same_holder";
  if ((f.holders[from] ?? 0) < units) return "insufficient_units";
  if (f.state !== "active") return "not_active";
  return null;
}

export function transferParticipation(f: Facility, from: string, to: string, units: number): Facility {
  const refusal = transferRefusal(f, from, to, units);
  if (refusal) throw new Error(refusal);
  const holders = { ...f.holders, [from]: f.holders[from]! - units, [to]: (f.holders[to] ?? 0) + units };
  if (holders[from] === 0) delete holders[from];
  return { ...f, holders };
}

/** The earliest installment unpaid past due plus grace, or null. */
export function defaultedInstallment(f: Facility, law: Law, now: number): Installment | null {
  if (f.state !== "active") return null;
  return f.schedule.find((i) => i.paidCents < i.principalCents + i.interestCents && now > i.due + law.parameters.creditGraceMs) ?? null;
}

/**
 * On default the whole outstanding amount is accelerated and each holder files a breach case for their share against
 * the borrower — an agreement duty the borrower accepted by drawing. Justice decides it like any other case.
 */
export function defaultFilings(f: Facility, now: number): CaseFiling[] {
  const owed = outstanding(f);
  const shares = splitByUnits(f.holders, owed);
  return Object.entries(shares)
    .filter(([, cents]) => cents > 0)
    .map(([holder, cents]) => ({
      claimant: holder,
      respondent: f.borrower,
      criminal: false,
      duty: { source: "agreement" as const, agreementId: `facility:${f.id}`, term: "repay every installment of the schedule when due" },
      act: { description: `The borrower did not pay facility ${f.id}'s installments when due; ${owed} cents remain outstanding.`, at: now },
      harms: [{ id: "unpaid", interest: "agreement" as const, description: `this holder's share of the unpaid balance of facility ${f.id}`, amountCents: cents }],
      relief: [{ kind: "restitution" as const, harmIds: ["unpaid"], description: "payment of the holder's share of the unpaid balance", amountCents: cents }],
      evidence: [{ type: "text" as const, label: "facility record", text: JSON.stringify({ id: f.id, borrower: f.borrower, principalCents: f.principalCents, rateBps: f.rateBps, schedule: f.schedule, holders: f.holders }) }],
    }));
}
