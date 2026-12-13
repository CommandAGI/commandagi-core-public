/**
 * The engine: the pinned set of models through which the contract decides (kernel k3, k10).
 *
 * Four tiers, cheapest first. A question climbs until a tier answers decisively:
 *   0 structural — deterministic checks over committed records (no seats);
 *   1 embedding  — one open-weight embedding model plus pinned MLP heads (int8, reproducible bit for bit);
 *   2 classifier — a panel of fast classifier seats (typed answers with calibrated confidence, e.g. TypeSafe Jev);
 *   3 deliberative — a panel of large-model seats; its answer is final, or unresolved.
 * A panel is exactly `quorum` independent groups drawn by a seed from the tier's eligible groups. The top tier holds
 * at least `minTopTierPanels` disjoint panels, so a matter decided there can still be appealed to groups that took no
 * part (k7).
 *
 * Media never reaches a deciding seat: renderers turn each image or audio item into text — at least two independent
 * renderers per item (k10) — and every deciding seat reads the same text record.
 *
 * The engine is data, hashed into the contract; changing any seat, pin, head, renderer, calibration table or band is
 * an engine RFC. Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { KERNEL_FLOORS } from "./kernel";
import { contractHash } from "./hash";
import { MlpHead } from "./mlp";
import { AttestorRef } from "./attestation";
import { CriminalCalibrationReport, calibrationCounts, criminalCalibrationDigest, wilsonLowerPermille } from "./calibration";

export const TIERS = [0, 1, 2, 3] as const;
export type Tier = (typeof TIERS)[number];
export const TOP_TIER: Tier = 3;

export const Modality = lazySchema(() => z.enum(["text", "image", "audio", "video", "file"]));
export type Modality = z.infer<typeof Modality>;

/** What fixes a seat's model. Open weights are pinned by content hash; a hosted model by its exact version id. */
export const SeatPin = lazySchema(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("weights"), sha256: z.string().regex(/^[0-9a-f]{64}$/), source: z.string().min(1) }),
  z.object({ kind: z.literal("version"), id: z.string().min(1) }),
]));
export type SeatPin = z.infer<typeof SeatPin>;

/**
 * What a seat costs and how good it is, as adopted with the engine (`routing.ts`): a prior until an evaluation report
 * replaces it, by engine RFC like everything else in the engine.
 */
export const SeatEconomics = lazySchema(() => z.object({
  /** The chance a decisive answer is wrong, per mille. A measured figure is the Wilson 95% upper bound. */
  errorPermille: z.number().int().min(0).max(1000),
  /** The chance the seat gives no decisive answer (below the band, an error, no label), per mille. */
  climbPermille: z.number().int().min(0).max(1000),
  meanLatencyMs: z.number().int().nonnegative(),
  p99LatencyMs: z.number().int().nonnegative(),
  /** Mean cost of one call, micro-dollars. */
  costMicroUsd: z.number().int().nonnegative(),
  /** Where the figures come from: `prior`, or `evaluation:<sha256 of the report>`. */
  source: z.string().min(1),
}));
export type SeatEconomics = z.infer<typeof SeatEconomics>;

export const Seat = lazySchema(() => z.object({
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_.:-]*$/),
  /**
   * The decision provider's wire protocol, by name. The engine only names it; an executor implements each protocol
   * as an adapter (the api worker's `data/decision-providers/`), so a new provider is one adapter there plus a seat
   * adopted by engine RFC — never a change to this schema. A seat whose protocol the executor does not implement, or
   * whose endpoint is not one of its operator's own hosts, is unavailable: a credential never follows a proposal's URL.
   */
  protocol: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The exact model id sent on the wire. */
  model: z.string().min(1),
  /** Endpoint base URL including the API's version path (e.g. `https://api.openai.com/v1`); the adapter appends its route. */
  baseUrl: z.string().url().optional(),
  /**
   * When the operator is a router (OpenRouter), the one upstream host it must serve the seat from, with no fallback.
   * A router otherwise spreads one model across many hosts and quantizations — some of them other seats' operators —
   * so the pin would fix the weights but not who runs them. A router seat that names none is not admitted
   * (`engine.router_upstream`, `ROUTER_OPERATORS`).
   */
  upstream: z.string().min(1).optional(),
  pin: SeatPin,
  /** The organization running the model. Seats of one operator count as one group. */
  operator: z.string().min(1),
  /** The training lineage (a base model family). Seats of one lineage count as one group. */
  lineage: z.string().min(1),
  /**
   * Contract entities that own or control the operator. A seat never sits in a matter one of them is a party to (k7).
   * The mapping is part of the engine, so it changes only by engine RFC: renaming an operator cannot create independence.
   */
  controlledBy: z.array(z.string().min(1)).default([]),
  modalities: z.array(Modality).min(1),
  /**
   * The attestor that runs this seat and signs its every answer (`attestation.ts`). With one, an answer without the
   * attestor's valid signature is an error, never a vote; without one, answers are recorded `attested: false`.
   */
  attestor: AttestorRef.optional(),
  /**
   * The seat's own confidence mapped onto the tier's scale, as ascending `[reported at least, calibrated]` pairs per
   * mille (`calibratedConfidence`). Absent: the seat's report counts as it is. A well-ordered but under-confident seat
   * (Clef-flash: usually right, rarely above the band) answers once an adopted table raises its reports.
   */
  calibration: z.array(z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)])).min(1).optional(),
  /** Cost per call in cents, for case cost accounting (loser pays). */
  costCents: z.number().int().nonnegative(),
  /** Error, climb, latency and cost figures routing prices the seat by (`routing.ts`). Absent: a pessimistic default. */
  economics: SeatEconomics.optional(),
}));
export type Seat = z.infer<typeof Seat>;
export type SeatInput = z.input<typeof Seat>;

export function isOpenWeight(seat: Seat): boolean {
  return seat.pin.kind === "weights";
}

/**
 * The operators that serve a model by routing it across hosts. A seat of one names its `upstream` host, and its
 * adapter sends that host only, with no fallback: the pin fixes the weights, and the host must be named too, or the
 * engine records who published the weights and not who answered. Part of the engine's rules, so a router added here
 * is visible as a change to the contract.
 */
export const ROUTER_OPERATORS: ReadonlySet<string> = new Set(["openrouter", "vercel"]);

export const Engine = lazySchema(() => z.object({
  /** Human-readable name; the identity is the hash. */
  name: z.string().min(1),
  /**
   * An adopted held-out evaluation of positive criminal element findings, bound to this configuration. The report
   * travels with the engine, so its digest is always checkable rather than pointing at a document that may be
   * unavailable (`calibration.ts`).
   */
  criminalCalibration: z.object({
    reportSha256: z.string().regex(/^[0-9a-f]{64}$/),
    report: CriminalCalibrationReport,
  }).optional(),
  embedding: z.object({ seat: Seat, heads: z.array(MlpHead) }),
  /**
   * Each model tier: its seats, its minimum quorum (routing may seat more groups when the stakes pay for it), and ρ,
   * the share of their errors its groups are assumed to share (1000: no credit for independence; a prior until
   * measured).
   */
  classifiers: z.object({ seats: z.array(Seat), quorum: z.number().int().min(1), correlationPermille: z.number().int().min(0).max(1000).default(1000) }),
  deliberative: z.object({ seats: z.array(Seat), quorum: z.number().int().min(1), correlationPermille: z.number().int().min(0).max(1000).default(1000) }),
  /** Seats that render media to text; each lists the media modalities it renders. */
  renderers: z.array(Seat).default([]),
  /**
   * Per-tier confidence (per mille) at or above which a tier's answer counts. Below it, or on a tie, the question
   * climbs; at the top tier it is unresolved.
   */
  bands: z.object({ 1: z.number().int().min(0).max(1000), 2: z.number().int().min(0).max(1000), 3: z.number().int().min(0).max(1000) }),
}));
export type Engine = z.infer<typeof Engine>;

export type EngineViolation = { code: string; detail: string };

/**
 * Kernel k7 and k10 checks plus structure. `modalities` are the media kinds the law admits as evidence: each needs at
 * least `minRenderers` independent renderers. Empty = admissible.
 */
export function engineViolations(engine: Engine, modalities: readonly Modality[] = ["text"]): EngineViolation[] {
  const v: EngineViolation[] = [];
  if (!isOpenWeight(engine.embedding.seat))
    v.push({ code: "k10.embedding_closed", detail: "the embedding seat must have open weights pinned by hash" });
  const headIds = new Set<string>();
  for (const h of engine.embedding.heads) {
    if (headIds.has(h.id)) v.push({ code: "engine.duplicate_head", detail: h.id });
    headIds.add(h.id);
  }
  const seatIds = new Set<string>([engine.embedding.seat.id]);
  for (const [name, tier] of [
    ["classifiers", engine.classifiers],
    ["deliberative", engine.deliberative],
  ] as const) {
    for (const s of tier.seats) {
      if (seatIds.has(s.id)) v.push({ code: "engine.duplicate_seat", detail: s.id });
      seatIds.add(s.id);
    }
    const operators = new Set(tier.seats.map((s) => s.operator));
    if (operators.size < KERNEL_FLOORS.minDistinctOperatorsPerTier)
      v.push({ code: "k10.operators", detail: `${name}: ${operators.size} distinct operators, kernel needs ${KERNEL_FLOORS.minDistinctOperatorsPerTier}` });
    const open = tier.seats.filter(isOpenWeight).length;
    if (open < KERNEL_FLOORS.minOpenWeightSeatsPerTier)
      v.push({ code: "k10.open_weights", detail: `${name}: ${open} open-weight seats, kernel needs ${KERNEL_FLOORS.minOpenWeightSeatsPerTier}` });
    if (tier.seats.some((s) => !s.modalities.includes("text")))
      v.push({ code: "engine.deciding_seat_text", detail: `${name}: every deciding seat reads text` });
    for (const s of tier.seats) {
      if (ROUTER_OPERATORS.has(s.operator) && !s.upstream)
        v.push({ code: "engine.router_upstream", detail: `${s.id}: operator ${s.operator} routes the model, so the seat names the one host that serves it` });
      const table = s.calibration ?? [];
      for (let i = 1; i < table.length; i++) {
        if (table[i]![0] <= table[i - 1]![0]) v.push({ code: "engine.calibration_order", detail: `${s.id}: reported thresholds must ascend` });
        // A higher report never maps below a lower one: the seat's order is the evidence its answers carry.
        if (table[i]![1] < table[i - 1]![1]) v.push({ code: "engine.calibration_order", detail: `${s.id}: a higher report may not calibrate lower` });
      }
    }
    if (tier.quorum > independentGroups(tier.seats))
      v.push({ code: "engine.quorum_unreachable", detail: `${name}: quorum ${tier.quorum} exceeds its independent seat groups` });
  }
  const topGroups = independentGroups(engine.deliberative.seats);
  const needed = KERNEL_FLOORS.minTopTierPanels * engine.deliberative.quorum;
  if (topGroups < needed)
    v.push({ code: "k7.appeal_capacity", detail: `the top tier has ${topGroups} independent groups; ${KERNEL_FLOORS.minTopTierPanels} disjoint panels of ${engine.deliberative.quorum} need ${needed}` });
  const rendererIds = new Set<string>();
  for (const s of engine.renderers) {
    if (rendererIds.has(s.id)) v.push({ code: "engine.duplicate_renderer", detail: s.id });
    rendererIds.add(s.id);
  }
  for (const m of modalities) {
    if (m === "text") continue;
    const groups = independentGroups(engine.renderers.filter((s) => s.modalities.includes(m)));
    if (groups < KERNEL_FLOORS.minRenderers)
      v.push({ code: "k10.renderers", detail: `${m}: ${groups} independent renderers, kernel needs ${KERNEL_FLOORS.minRenderers}` });
  }
  return v;
}

/** Seats grouped so that one operator or one lineage is one group (union of both relations). */
export function seatGroups(seats: readonly Seat[]): Seat[][] {
  const parent = seats.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < seats.length; i++)
    for (let j = i + 1; j < seats.length; j++)
      if (seats[i]!.operator === seats[j]!.operator || seats[i]!.lineage === seats[j]!.lineage) parent[find(i)] = find(j);
  const groups = new Map<number, Seat[]>();
  seats.forEach((s, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), s]);
  });
  return [...groups.values()];
}

export function independentGroups(seats: readonly Seat[]): number {
  return seatGroups(seats).length;
}

/**
 * A seat's confidence on its tier's scale: the adopted table's band at or below its report, else the report itself.
 * The table only moves a report, never chooses the label, and `engineViolations` refuses one that raises a lower
 * report above a higher one — so a seat that is right in a stable order still outranks one that is not.
 */
export function calibratedConfidence(seat: Seat, reported: number): number {
  const r = Number.isFinite(reported) ? Math.max(0, Math.min(1000, Math.round(reported))) : 0;
  let out = r;
  for (const [at, mapped] of seat.calibration ?? []) if (r >= at) out = mapped;
  return out;
}

/** FNV-1a: a deterministic, platform-independent order for panel draws (public, not a secret). */
export function drawKey(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export interface PanelOptions {
  /** Seats that already sat in this matter: their whole groups are excluded (an appeal hears fresh groups). */
  usedSeatIds?: Iterable<string>;
  /** Entities that are parties to the matter: a seat whose operator or controller is a party never sits (k7). */
  parties?: Iterable<string>;
  /** Seats unavailable right now (no adapter, no credential, provider down). */
  unavailable?: Iterable<string>;
  /** The draw's seed (the matter and its instance). */
  seed: string;
}

export interface Panel {
  tier: 2 | 3;
  /** One seat per drawn group, exactly `quorum` of them when quorate. */
  seats: Seat[];
  excluded: Array<{ seat: string; reason: "already_sat" | "party" | "unavailable" }>;
  quorate: boolean;
}

/**
 * The groups a tier could seat for a matter, in draw order. A group is excluded when any seat in it already sat in the
 * matter or is run or controlled by a party, or when none of its seats is available; the rest are ordered by the seed
 * on each group's first available seat. Deterministic: anyone holding the record redraws the same order.
 */
export function eligibleGroups(engine: Engine, tier: 2 | 3, opts: PanelOptions): { groups: Array<{ key: string; seats: Seat[] }>; excluded: Panel["excluded"] } {
  const used = new Set(opts.usedSeatIds ?? []);
  const parties = new Set(opts.parties ?? []);
  const down = new Set(opts.unavailable ?? []);
  const def = tier === 2 ? engine.classifiers : engine.deliberative;
  const excluded: Panel["excluded"] = [];
  const groups: Array<{ key: string; seats: Seat[] }> = [];
  for (const group of seatGroups(def.seats)) {
    let reason: Panel["excluded"][number]["reason"] | null = null;
    if (group.some((s) => used.has(s.id))) reason = "already_sat";
    else if (group.some((s) => parties.has(s.operator) || s.controlledBy.some((c) => parties.has(c)))) reason = "party";
    const seats = reason ? [] : group.filter((s) => !down.has(s.id));
    if (!reason && seats.length === 0) reason = "unavailable";
    if (reason) for (const s of group) excluded.push({ seat: s.id, reason });
    else groups.push({ key: seats[0]!.id, seats });
  }
  groups.sort((a, b) => drawKey(`${opts.seed}|${a.key}`) - drawKey(`${opts.seed}|${b.key}`) || (a.key < b.key ? -1 : 1));
  return { groups, excluded };
}

/**
 * Draw a panel of exactly `quorum` independent groups for a tier: the first `quorum` eligible groups in draw order
 * (`eligibleGroups`), each by its first available seat in engine order — or, when routing planned the tier
 * (`routing.ts`), by its planned quorum and the seat its soft preference drew.
 */
export function drawPanel(engine: Engine, tier: 2 | 3, opts: PanelOptions & { planned?: { quorum: number; seats: readonly string[] } }): Panel {
  const def = tier === 2 ? engine.classifiers : engine.deliberative;
  const { groups, excluded } = eligibleGroups(engine, tier, opts);
  if (opts.planned) {
    const byId = new Map(groups.flatMap((g) => g.seats).map((s) => [s.id, s]));
    const seats = opts.planned.seats.map((id) => byId.get(id)).filter((s): s is Seat => !!s);
    return { tier, seats, excluded, quorate: seats.length === opts.planned.seats.length && seats.length >= opts.planned.quorum && opts.planned.quorum >= def.quorum };
  }
  return { tier, seats: groups.slice(0, def.quorum).map((g) => g.seats[0]!), excluded, quorate: groups.length >= def.quorum };
}

/** The renderers able to render a modality, one per independent group, in engine order. */
export function renderersFor(engine: Engine, modality: Modality, unavailable: Iterable<string> = []): Seat[] {
  const down = new Set(unavailable);
  const out: Seat[] = [];
  for (const group of seatGroups(engine.renderers.filter((s) => s.modalities.includes(modality)))) {
    const s = group.find((x) => !down.has(x.id));
    if (s) out.push(s);
  }
  return out;
}

/** Every seat the engine names, for availability checks and credential binding. */
export function allSeats(engine: Engine): Seat[] {
  return [engine.embedding.seat, ...engine.classifiers.seats, ...engine.deliberative.seats, ...engine.renderers];
}

export function engineHash(engine: Engine): Promise<string> {
  return contractHash("engine", engine);
}

/**
 * Why the engine's criminal calibration does not hold now, or null when it does. The counts are computed from the
 * report's findings and the digest is recomputed, so an engine cannot claim a calibration whose evidence it does not
 * carry. The arithmetic does not validate the examples, the labels or the auditor; only the audit can (`docs/next.md`
 * § coordination contract review).
 */
export async function criminalCalibrationRefusal(engine: Engine, now: number, minimum: number = KERNEL_FLOORS.criminalConfidencePermille): Promise<string | null> {
  const c = engine.criminalCalibration;
  if (!c) return "no_adopted_calibration";
  if (await criminalCalibrationDigest(c.report) !== c.reportSha256) return "calibration_report_digest";
  const { criminalCalibration: _calibration, ...configuration } = engine;
  if (await contractHash("criminal-configuration", configuration) !== c.report.configurationHash) return "calibration_configuration_changed";
  if (c.report.evaluatedAt > now || c.report.validUntil <= now) return "calibration_outside_window";
  const { positives, correct } = calibrationCounts(c.report);
  if (positives < 100) return "calibration_counts";
  return wilsonLowerPermille(correct, positives) >= minimum ? null : "calibration_below_standard";
}
