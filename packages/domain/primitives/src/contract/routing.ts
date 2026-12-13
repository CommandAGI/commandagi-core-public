/**
 * Routing: how much of the engine a question uses, chosen by expected loss (docs/coordination-contract.md § routing).
 *
 * A determination costs three things, all in micro-dollars (µ$):
 *
 *   L = S · e        the stakes S times the chance the answer is wrong
 *     + c            the mean cost of the calls
 *     + κ · t        the value blocked per second (κ) times the mean wait (t)
 *
 * and a tier that is unsure passes the question up, so a tier's loss also carries the next tier's, weighted by how
 * often it climbs. The plan picks the starting tier, the highest tier the question may climb to (a deadline caps it:
 * the p99 latency of every tier on the path must fit), and how many independent groups sit at each tier. Within each
 * sitting group the seat is drawn from a soft preference, p(seat) ∝ exp(−L(seat)/τ): at low stakes the losses are
 * close and the draw spreads (every seat keeps being measured; no one model hears every case), at high stakes the
 * stakes term dominates and the draw is near certain.
 *
 * Which groups sit is never weighted: groups are drawn by seed exactly as before, so a preference can never outvote
 * independence (k10). Stakes come from the record and never from who paid (a party may only raise a matter's stakes
 * floor, for both sides; `justice.ts`).
 *
 * Everything here is deterministic and recomputable: only + − × ÷ on IEEE doubles (no Math.exp, pow or log, whose last
 * bits differ between engines), integer draws from the panel seed, and integers in the record. A replica recomputes
 * every plan and every pick (`verifyDetermination`). Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { drawKey, seatGroups, TOP_TIER, SeatEconomics, type Engine, type Seat, type Tier } from "./engine";

export { SeatEconomics };
import type { MlpHead } from "./mlp";

/** A seat without adopted figures is treated as slow, unsure and fairly often wrong. */
export const DEFAULT_ECONOMICS: SeatEconomics = { errorPermille: 200, climbPermille: 500, meanLatencyMs: 5_000, p99LatencyMs: 30_000, costMicroUsd: 10_000, source: "default" };

export function seatEconomics(seat: Seat): SeatEconomics {
  return seat.economics ?? { ...DEFAULT_ECONOMICS, costMicroUsd: seat.costCents * 10_000 };
}

/** What a question's routing is computed from. Every field is recorded with the determination. */
export const RoutingInput = lazySchema(() => z.object({
  /** S: the money the answer moves (or the matter's raised floor, whichever is higher). */
  stakesMicroUsd: z.number().int().nonnegative(),
  /** κ: the value blocked per second while the question is open. */
  flowMicroUsdPerSec: z.number().int().nonnegative(),
  /** The answer is needed within this long (p99 of the whole path), or null. */
  deadlineMs: z.number().int().positive().nullable(),
  /** τ: the softness of the seat preference. 0 = always the cheapest-loss seat. */
  temperatureMicroUsd: z.number().int().nonnegative(),
  /** The lowest tier the procedure allows (criminal matters, appeals and contests start at the top). */
  minStartTier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  /** Top-tier groups to leave free (a disjoint appeal panel). */
  reserveTopGroups: z.number().int().nonnegative(),
}));
export type RoutingInput = z.infer<typeof RoutingInput>;

/** The groups a tier could seat now, in draw order, each with its available seats (engine order). */
export interface EligibleGroup {
  /** The draw key: the group's first available seat (as panels have always been ordered). */
  key: string;
  seats: Seat[];
}

/** One sitting group: the seat that sits, and the preference it was drawn from (per mille, engine order). */
export interface GroupPick {
  seat: string;
  /** seat id → probability per mille (rounded; recorded for the parties to read). */
  preference: Record<string, number>;
}

export interface TierPlan {
  tier: 2 | 3;
  quorum: number;
  groups: GroupPick[];
  /** Expected figures of this tier's panel (integers, as recorded). */
  costMicroUsd: number;
  meanLatencyMs: number;
  p99LatencyMs: number;
  errorPermille: number;
  climbPermille: number;
  /** Expected loss from entering this tier, including what climbing on costs. */
  lossMicroUsd: number;
}

export interface Plan {
  startTier: 1 | 2 | 3;
  /** The highest tier the question may reach; an unsure answer there is unresolved. */
  maxTier: 1 | 2 | 3;
  /** Tier 1, when a head answers this kind. */
  head: { id: string; lossMicroUsd: number; p99LatencyMs: number } | null;
  tiers: Partial<Record<2 | 3, TierPlan>>;
  expectedLossMicroUsd: number;
  /** Every path considered: start, top, loss (µ$), and why a path was refused. */
  options: Array<{ start: number; top: number; lossMicroUsd: number | null; refused?: string }>;
  /** True when no path could meet the deadline: the question is unavailable, not guessed. */
  infeasible: boolean;
}

// ─── deterministic arithmetic ────────────────────────────────────────────────

const LN2 = 0.6931471805599453;

/** e^(−x) for x ≥ 0 from + − × ÷ only: range reduction by ln 2, then a fixed 24-term Taylor series. */
export function expNeg(x: number): number {
  if (!(x > 0)) return 1;
  if (x > 700) return 0;
  let k = 0;
  while (x - k * LN2 >= LN2) k++;
  const r = x - k * LN2;
  let term = 1;
  let sum = 1;
  for (let i = 1; i <= 24; i++) {
    term = (term * -r) / i;
    sum += term;
  }
  for (let i = 0; i < k; i++) sum *= 0.5;
  return sum;
}

/** P(more than half of m independent answers are wrong) at error rate e. Ties climb, so they are not counted. */
export function majorityWrong(e: number, m: number): number {
  if (m <= 1) return e;
  let total = 0;
  for (let k = Math.floor(m / 2) + 1; k <= m; k++) {
    let c = 1;
    for (let i = 0; i < k; i++) c = (c * (m - i)) / (i + 1);
    let p = c;
    for (let i = 0; i < k; i++) p *= e;
    for (let i = 0; i < m - k; i++) p *= 1 - e;
    total += p;
  }
  return total;
}

// ─── seats within a group ────────────────────────────────────────────────────

/** One seat's expected loss when it answers for its group at a tier whose climbing costs `next`. */
export function seatLoss(seat: Seat, input: RoutingInput, next: number): number {
  const x = seatEconomics(seat);
  const e = x.errorPermille / 1000;
  const q = x.climbPermille / 1000;
  return x.costMicroUsd + (input.flowMicroUsdPerSec * x.meanLatencyMs) / 1000 + (1 - q) * input.stakesMicroUsd * e + q * next;
}

/** The seats of a group able to answer within the deadline. */
export function seatsWithinDeadline(seats: readonly Seat[], input: RoutingInput): Seat[] {
  return input.deadlineMs === null ? [...seats] : seats.filter((s) => seatEconomics(s).p99LatencyMs <= input.deadlineMs!);
}

/** The soft preference over a group's seats, as integer weights (2^30 for the best), engine order. */
export function preferenceWeights(seats: readonly Seat[], input: RoutingInput, next: number): number[] {
  const losses = seats.map((s) => seatLoss(s, input, next));
  const best = Math.min(...losses);
  const tau = input.temperatureMicroUsd;
  return losses.map((l) => {
    if (tau === 0) return l === best ? 1 << 30 : 0;
    return Math.floor(expNeg((l - best) / tau) * (1 << 30));
  });
}

/** Draw the sitting seat from integer weights with a seeded integer: deterministic, no floating point. */
export function weightedPick(ids: readonly string[], weights: readonly number[], key: string): number {
  const total = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (total === 0n) return 0;
  const u = (BigInt(drawKey(`${key}|hi`)) << 32n) | BigInt(drawKey(`${key}|lo`));
  let target = (u * total) >> 64n;
  for (let i = 0; i < ids.length; i++) {
    const w = BigInt(weights[i]!);
    if (target < w) return i;
    target -= w;
  }
  return ids.length - 1;
}

function pickIn(group: EligibleGroup, input: RoutingInput, next: number, seed: string, tier: number): { pick: GroupPick; seat: Seat; expect: Expect } | null {
  const seats = seatsWithinDeadline(group.seats, input);
  if (seats.length === 0) return null;
  const w = preferenceWeights(seats, input, next);
  const total = w.reduce((a, b) => a + b, 0);
  const i = weightedPick(seats.map((s) => s.id), w, `${seed}|${tier}|${group.key}|pick`);
  const preference: Record<string, number> = {};
  const expect: Expect = { cost: 0, latency: 0, p99: 0, error: 0, climb: 0 };
  seats.forEach((s, j) => {
    const p = total > 0 ? w[j]! / total : j === 0 ? 1 : 0;
    preference[s.id] = Math.round(p * 1000);
    const x = seatEconomics(s);
    expect.cost += p * x.costMicroUsd;
    expect.latency += p * x.meanLatencyMs;
    expect.error += (p * x.errorPermille) / 1000;
    expect.climb += (p * x.climbPermille) / 1000;
    if (p > 0) expect.p99 = Math.max(expect.p99, x.p99LatencyMs);
  });
  return { pick: { seat: seats[i]!.id, preference }, seat: seats[i]!, expect };
}

interface Expect {
  cost: number;
  latency: number;
  p99: number;
  error: number;
  climb: number;
}

// ─── tiers ───────────────────────────────────────────────────────────────────

/**
 * The expected figures of a panel of these groups. ρ (`correlationPermille`) is the share of errors the groups share:
 * that share errs together; the rest errs independently, where a strict wrong majority is an error and an even split
 * is a tie (the tier climbs). A group that is unsure lowers the weighted confidence; the panel climbs at the groups'
 * mean unsure rate, or on an independent tie.
 */
function panelFigures(picks: readonly Expect[], correlationPermille: number): Expect {
  const m = picks.length;
  const mean = picks.reduce((a, p) => a + p.error, 0) / m;
  const rho = correlationPermille / 1000;
  const unsure = picks.reduce((a, p) => a + p.climb, 0) / m;
  const tie = (1 - rho) * evenSplit(mean, m);
  return {
    cost: picks.reduce((a, p) => a + p.cost, 0),
    // Seats are asked in parallel: the panel waits for its slowest group (the max of the means, a lower bound).
    latency: Math.max(...picks.map((p) => p.latency)),
    p99: Math.max(...picks.map((p) => p.p99)),
    error: rho * mean + (1 - rho) * majorityWrong(mean, m),
    climb: 1 - (1 - unsure) * (1 - tie),
  };
}

/** P(an even panel of m splits exactly in half) at error rate e; 0 for odd m. */
export function evenSplit(e: number, m: number): number {
  if (m % 2 === 1 || m === 0) return 0;
  const k = m / 2;
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (m - i)) / (i + 1);
  let p = c;
  for (let i = 0; i < k; i++) p *= e * (1 - e);
  return p;
}

function lossOf(f: Expect, input: RoutingInput, next: number | null): number {
  const S = input.stakesMicroUsd;
  // At the path's top an unsure answer is unresolved: the burden or the status quo decides, wrong half the time.
  const after = next === null ? S / 2 : next;
  return f.cost + (input.flowMicroUsdPerSec * f.latency) / 1000 + (1 - f.climb) * S * f.error + f.climb * after;
}

/** Plan one model tier given what climbing past it costs; null when it cannot seat a quorum within the deadline. */
function planTier(engine: Engine, tier: 2 | 3, groups: readonly EligibleGroup[], input: RoutingInput, next: number | null, seed: string): TierPlan | null {
  const def = tier === 2 ? engine.classifiers : engine.deliberative;
  const nextCost = next === null ? input.stakesMicroUsd / 2 : next;
  const picked: Array<{ pick: GroupPick; expect: Expect }> = [];
  for (const g of groups) {
    const p = pickIn(g, input, nextCost, seed, tier);
    if (p) picked.push(p);
  }
  const reserve = tier === TOP_TIER ? input.reserveTopGroups : 0;
  const most = Math.min(picked.length - reserve, picked.length);
  let best: TierPlan | null = null;
  for (let m = def.quorum; m <= most; m++) {
    const sitting = picked.slice(0, m);
    const f = panelFigures(sitting.map((p) => p.expect), def.correlationPermille);
    const loss = lossOf(f, input, next);
    if (!best || loss < best.lossMicroUsd) {
      best = {
        tier,
        quorum: m,
        groups: sitting.map((p) => p.pick),
        costMicroUsd: Math.round(f.cost),
        meanLatencyMs: Math.round(f.latency),
        p99LatencyMs: Math.round(f.p99),
        errorPermille: Math.round(f.error * 1000),
        climbPermille: Math.round(f.climb * 1000),
        lossMicroUsd: loss,
      };
    }
  }
  return best;
}

function planHead(engine: Engine, head: MlpHead, input: RoutingInput, next: number | null): { id: string; lossMicroUsd: number; p99LatencyMs: number } {
  const embed = seatEconomics(engine.embedding.seat);
  const h = head.economics ?? { errorPermille: DEFAULT_ECONOMICS.errorPermille, climbPermille: DEFAULT_ECONOMICS.climbPermille };
  const f: Expect = { cost: embed.costMicroUsd, latency: embed.meanLatencyMs, p99: embed.p99LatencyMs, error: h.errorPermille / 1000, climb: h.climbPermille / 1000 };
  return { id: head.id, lossMicroUsd: lossOf(f, input, next), p99LatencyMs: embed.p99LatencyMs };
}

/**
 * The plan for a question: every path (start tier → top tier) is priced from the top down, refused when its p99
 * latency does not fit the deadline, and the cheapest feasible one is chosen (ties: the higher top, then the lower
 * start). `groups` are each tier's eligible groups in draw order (`eligibleGroups` in engine.ts).
 */
export function planRouting(
  engine: Engine,
  head: MlpHead | null,
  groups: Readonly<Record<2 | 3, readonly EligibleGroup[]>>,
  input: RoutingInput,
  seed: string,
): Plan {
  const options: Plan["options"] = [];
  let chosen: Plan | null = null;
  const starts = ([1, 2, 3] as const).filter((t) => t >= input.minStartTier && (t !== 1 || head));
  for (const top of [3, 2, 1] as const) {
    for (const start of starts) {
      if (start > top) continue;
      const tiers: Plan["tiers"] = {};
      let next: number | null = null;
      let refused: string | undefined;
      let p99 = 0;
      // Price from the top down: a tier's loss includes what climbing to the next one costs.
      for (const t of [3, 2] as const) {
        if (t > top || t < start) continue;
        const plan = planTier(engine, t, groups[t], input, next, seed);
        if (!plan) {
          // A tier that cannot sit is passed through (the question climbs past it), unless it is the top.
          if (t === top) refused = `tier ${t} cannot seat a quorum${input.deadlineMs !== null ? " within the deadline" : ""}`;
          continue;
        }
        tiers[t] = plan;
        next = plan.lossMicroUsd;
        p99 += plan.p99LatencyMs;
      }
      let headPlan: Plan["head"] = null;
      if (start === 1 && head) {
        headPlan = planHead(engine, head, input, top === 1 ? null : next);
        next = headPlan.lossMicroUsd;
        p99 += headPlan.p99LatencyMs;
      }
      if (!refused && next === null) refused = "no tier on this path can answer";
      if (!refused && input.deadlineMs !== null && p99 > input.deadlineMs) refused = `p99 ${p99} ms exceeds the deadline`;
      options.push({ start, top, lossMicroUsd: refused ? null : Math.round(next!), ...(refused ? { refused } : {}) });
      if (refused) continue;
      const candidate: Plan = { startTier: start, maxTier: top, head: headPlan, tiers, expectedLossMicroUsd: Math.round(next!), options: [], infeasible: false };
      // Paths are visited highest top first, lowest start first: a tie keeps the earlier (more thorough) path.
      if (!chosen || Math.round(next!) < chosen.expectedLossMicroUsd) chosen = candidate;
    }
  }
  if (!chosen) return { startTier: input.minStartTier, maxTier: 3, head: null, tiers: {}, expectedLossMicroUsd: 0, options, infeasible: true };
  return { ...chosen, options, head: chosen.head ? { ...chosen.head, lossMicroUsd: Math.round(chosen.head.lossMicroUsd) } : null, tiers: roundTiers(chosen.tiers) };
}

function roundTiers(t: Plan["tiers"]): Plan["tiers"] {
  const out: Plan["tiers"] = {};
  for (const k of [2, 3] as const) if (t[k]) out[k] = { ...t[k]!, lossMicroUsd: Math.round(t[k]!.lossMicroUsd) };
  return out;
}

/**
 * A plan made without heads (an instance's, shared by every question kind), with a tier-1 head in front when one
 * answers this kind, the procedure allows tier 1, and it lowers the expected loss within the deadline.
 */
export function withHead(engine: Engine, head: MlpHead, input: RoutingInput, plan: Plan): Plan {
  if (plan.infeasible || input.minStartTier > 1 || plan.startTier === 1) return plan;
  const h = planHead(engine, head, input, plan.expectedLossMicroUsd);
  const p99 = h.p99LatencyMs + (plan.tiers[2]?.p99LatencyMs ?? 0) + (plan.tiers[3]?.p99LatencyMs ?? 0);
  if (input.deadlineMs !== null && p99 > input.deadlineMs) return plan;
  if (Math.round(h.lossMicroUsd) >= plan.expectedLossMicroUsd) return plan;
  return { ...plan, startTier: 1, head: { ...h, lossMicroUsd: Math.round(h.lossMicroUsd) }, expectedLossMicroUsd: Math.round(h.lossMicroUsd) };
}

/** The stakes, in µ$, of a sum of cents. */
export function centsToMicroUsd(cents: number): number {
  return Math.max(0, Math.round(cents)) * 10_000;
}

/** Group seats for routing: the engine's grouping, in engine order. */
export function groupsOf(seats: readonly Seat[]): Seat[][] {
  return seatGroups(seats);
}

export type { Tier };
