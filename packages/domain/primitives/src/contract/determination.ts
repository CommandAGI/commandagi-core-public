/**
 * Determinations: the only way the contract acts (kernel k3).
 *
 * A determination is a closed question (a prompt and a fixed set of answer labels) over a canonical evidence package,
 * put to the engine tier by tier until a tier answers decisively. Every round is recorded — which seats sat, what each
 * answered, how the answers aggregated — and the record is hashed.
 *
 * The evidence package is text only, every item under a unique id (media reaches it as renderings, `evidence.ts`). Its
 * digest is the record's input; every seat's answer carries the digest of what its adapter actually delivered, and an
 * answer over a different record is an error, not a vote. One identical record (k7).
 *
 * Aggregation (k10): seats of one operator or lineage form one group; a group votes its confidence-weighted plurality
 * label, weighted by that label's mean confidence — each seat's report on its tier's scale (an adopted calibration
 * table may lift it, `engine.ts`); the tier's answer is the uniquely heaviest label, with confidence =
 * its weight over the answering groups, per mille — so disagreement and uncertainty both lower it. A tie has no winner.
 * Below the top tier, a tie, a missing quorum or a confidence below the band climbs; at the top tier a tie or a low
 * confidence is UNRESOLVED and a missing quorum is UNAVAILABLE. Finality means the procedure ended, not that some label
 * had to win. Each consumer says what an unresolved answer means for it (a claimant's burden, the status quo).
 *
 * Panels: a tier is answered by exactly `quorum` independent groups — fixed by the caller for a matter's instance, or
 * drawn here by seed — so the rest of the top tier stays free to hear an appeal.
 *
 * Routing (`routing.ts`): given the question's stakes, the value its wait blocks and its deadline, the plan chooses
 * the starting tier, the highest tier it may climb to (an unsure answer there is unresolved), how many groups sit at
 * each tier and which seat of each group sits. The inputs, the draw and the plan are recorded with the determination,
 * and the replica recomputes them. Without routing a question runs every tier from its start, at the engine's quorum.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { contractHash } from "./hash";
import { calibratedConfidence, drawPanel, eligibleGroups, engineHash, seatGroups, TOP_TIER, type Engine, type Seat, type Tier } from "./engine";
import { planRouting, RoutingInput, type Plan } from "./routing";
import { runMlpHead, type MlpHead } from "./mlp";
import { askAttestationRefusal, type Attestation } from "./attestation";

/** What a party or respondent submits: text, or a reference to media bytes pinned by hash. */
export const InputPart = lazySchema(() => z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), label: z.string().max(200).optional(), text: z.string().max(200_000) }),
  z.object({
    type: z.literal("ref"),
    label: z.string().max(200).optional(),
    /** Where the bytes are (an R2 key or an https URL the contract fetches once). */
    ref: z.string().min(1),
    mime: z.string().min(1),
    modality: z.enum(["image", "audio", "video", "file"]),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
]));
export type InputPart = z.infer<typeof InputPart>;
export type RefPart = Extract<InputPart, { type: "ref" }>;

/** One item of a canonical evidence package. Ids are unique within a question. */
export const EvidenceText = lazySchema(() => z.object({ id: z.string().min(1), label: z.string().optional(), text: z.string() }));
export type EvidenceText = z.infer<typeof EvidenceText>;

export interface Question {
  /** The question kind; tier-1 heads answer by kind (e.g. "rfc.stance", "case.element"). */
  kind: string;
  /** The instruction every seat receives, verbatim. */
  prompt: string;
  /** The closed answer set. */
  labels: string[];
  /** The evidence package: text only, unique ids. */
  inputs: EvidenceText[];
  /** A deterministic answer computed from committed records (tier 0), when one exists. */
  structural?: { label: string; note: string };
}

export interface SeatAnswer {
  seat: string;
  label: string | null;
  /** Per mille. */
  confidence: number;
  reason?: string;
  error?: string;
  /** {@link packageDigest} of what the adapter actually sent. Must equal the question's. */
  delivered?: string;
  /** The seat's attestor's signature over this answer (`attestation.ts`), when the seat has an attestor. */
  attestation?: Attestation;
  /** True when the answer was verified against the seat's attestor; false when the seat has none. */
  attested?: boolean;
  /**
   * How long the call took, ms: a measurement for the seats' latency figures, recorded beside the answer but outside
   * the determination's identity (`identityOf`) — the same answers over the same record are the same determination,
   * however long they took.
   */
  ms?: number;
}

/** A rendering as an executor returns it: the text, with the attestor's signature when the renderer has one. */
export type RenderResult = string | { text: string; attestation?: Attestation };

export interface EngineExecutor {
  /** Embed text with the engine's embedding seat. */
  embed(seat: Seat, text: string): Promise<number[]>;
  /** Ask one seat the question; returns one of `question.labels` or an error, and the digest it delivered. */
  ask(seat: Seat, question: Question): Promise<SeatAnswer>;
  /** Render one media item to text with a renderer seat, after verifying its bytes against `part.sha256`. */
  render?(seat: Seat, part: RefPart): Promise<RenderResult>;
}

export interface Aggregate {
  /** The uniquely heaviest label; null on a tie. */
  label: string | null;
  confidence: number;
  groups: number;
  tie: boolean;
}

export interface Round {
  tier: Tier;
  seats: string[];
  answers: SeatAnswer[];
  aggregate: Aggregate | null;
  decisive: boolean;
  note: string;
}

/** decided: a tier answered with a unique label at its band. unresolved: the top tier answered, tied or below band.
 *  unavailable: no tier could seat a quorum that answered. */
export type OutcomeStatus = "decided" | "unresolved" | "unavailable";

/** What routed a determination: its inputs, the draw it planned over, and the plan. */
export interface RoutingRecord {
  input: RoutingInput;
  /** The draw the plan was computed over (absent for an instance's fixed panels, planned when the instance began). */
  draw?: { seed: string; used: string[]; parties: string[]; unavailable: string[] };
  plan: Plan;
}

export interface Determination {
  id: string;
  kind: string;
  prompt: string;
  labels: string[];
  /** Digest of the canonical package every seat had to receive. */
  packageDigest: string;
  engineHash: string;
  rounds: Round[];
  outcome: { status: OutcomeStatus; label: string | null; confidence: number; tier: Tier | null };
  /** Present when the question was routed by expected loss. */
  routing?: RoutingRecord;
  at: number;
}

export interface RunOptions {
  /** The lowest tier to try. Default 0. */
  startTier?: Tier;
  /** Fixed panels (seat ids) for this matter's instance. A tier without one is drawn with `draw`. */
  panels?: Partial<Record<2 | 3, readonly string[]>>;
  draw?: { seed: string; usedSeatIds?: Iterable<string>; parties?: Iterable<string> };
  /** Seats unavailable right now. */
  unavailable?: Iterable<string>;
  /** Route by expected loss: the plan is computed here over `draw` (`routing.ts`). */
  routing?: RoutingInput;
  /** A plan made earlier (an instance's, with its fixed `panels`). */
  plan?: { input: RoutingInput; plan: Plan };
  now: number;
}

export function packageOf(q: Question): { kind: string; prompt: string; labels: string[]; inputs: EvidenceText[] } {
  return { kind: q.kind, prompt: q.prompt, labels: q.labels, inputs: q.inputs };
}

/** The digest of a question's canonical package. Adapters return it for what they sent (`delivered`). */
export function packageDigest(q: Question): Promise<string> {
  return contractHash("package", packageOf(q));
}

/** The digest of a question with only the given inputs: what an adapter that dropped items actually delivered. */
export function deliveredDigest(q: Question, sentIds: readonly string[]): Promise<string> {
  const sent = new Set(sentIds);
  return packageDigest({ ...q, inputs: q.inputs.filter((p) => sent.has(p.id)) });
}

/** The package as one text, each item headed by its id: what a chat seat reads. */
export function packageText(q: Question): string {
  return [q.prompt, ...q.inputs.map((p) => `[${p.id}]${p.label ? ` ${p.label}` : ""}\n${p.text}`)].join("\n\n");
}

export function questionRefusal(q: Question): string | null {
  if (q.labels.length < 2) return "a determination needs at least two labels";
  if (new Set(q.labels).size !== q.labels.length) return "labels must be distinct";
  const ids = new Set<string>();
  for (const p of q.inputs) {
    if (ids.has(p.id)) return `duplicate evidence id ${p.id}`;
    ids.add(p.id);
  }
  return null;
}

export function aggregateAnswers(labels: readonly string[], seats: readonly Seat[], answers: readonly SeatAnswer[]): Aggregate | null {
  const bySeat = new Map(answers.map((a) => [a.seat, a]));
  const weight = new Map<string, number>();
  let groups = 0;
  for (const group of seatGroups(seats)) {
    const valid = group
      .map((s) => bySeat.get(s.id))
      .filter((a): a is SeatAnswer => !!a && !a.error && a.label !== null && labels.includes(a.label));
    if (valid.length === 0) continue;
    groups++;
    const sum = new Map<string, { total: number; n: number }>();
    for (const s of group) {
      const a = bySeat.get(s.id);
      if (!a || a.error || a.label === null || !labels.includes(a.label)) continue;
      const cur = sum.get(a.label) ?? { total: 0, n: 0 };
      // The seat's report counts on its tier's scale: an adopted calibration table may lift it (engine.ts).
      sum.set(a.label, { total: cur.total + calibratedConfidence(s, a.confidence), n: cur.n + 1 });
    }
    // A group split evenly between labels has no vote: its seats cancel.
    const top = Math.max(...[...sum.values()].map((s) => s.total));
    const best = [...sum.entries()].filter(([, s]) => s.total === top);
    if (best.length !== 1) continue;
    const [label, s] = best[0]!;
    weight.set(label, (weight.get(label) ?? 0) + s.total / s.n);
  }
  if (groups === 0) return null;
  const top = Math.max(0, ...weight.values());
  const winners = [...weight.entries()].filter(([, w]) => w === top);
  if (winners.length !== 1 || top === 0) return { label: null, confidence: 0, groups, tie: true };
  return { label: winners[0]![0], confidence: Math.round(top / groups), groups, tie: false };
}

function clampPermille(c: number): number {
  return Number.isFinite(c) ? Math.max(0, Math.min(1000, Math.round(c))) : 0;
}

export function headFor(engine: Engine, q: Pick<Question, "kind" | "labels">): MlpHead | null {
  return (
    engine.embedding.heads.find(
      (h) => h.task === q.kind && h.embeddingSeat === engine.embedding.seat.id && h.labels.length === q.labels.length && h.labels.every((l, i) => l === q.labels[i]),
    ) ?? null
  );
}

/** The seats sitting for a tier: the fixed panel when given, else a seeded draw (the planned one when routed). */
function panelFor(engine: Engine, tier: 2 | 3, opts: RunOptions, used: Set<string>, plan: Plan | null): { seats: Seat[]; quorate: boolean; note: string } {
  const def = tier === 2 ? engine.classifiers : engine.deliberative;
  const quorum = plan?.tiers[tier]?.quorum ?? def.quorum;
  const down = new Set(opts.unavailable ?? []);
  const fixed = opts.panels?.[tier];
  if (fixed) {
    const seats = fixed.map((id) => def.seats.find((s) => s.id === id)).filter((s): s is Seat => !!s);
    const missing = fixed.filter((id) => !seats.some((s) => s.id === id) || down.has(id));
    const groups = seatGroups(seats).length;
    const quorate = missing.length === 0 && groups >= quorum;
    return { seats, quorate, note: quorate ? "fixed panel" : `fixed panel cannot sit (${missing.join(", ") || `${groups} of ${quorum} groups`})` };
  }
  if (plan) {
    const t = plan.tiers[tier];
    if (!t) return { seats: [], quorate: false, note: "routing: this tier cannot seat a quorum (passed through)" };
    const p = drawPanel(engine, tier, { seed: opts.draw?.seed ?? "", usedSeatIds: [...used], parties: opts.draw?.parties, unavailable: opts.unavailable ?? [], planned: { quorum: t.quorum, seats: t.groups.map((g) => g.seat) } });
    return { seats: p.seats, quorate: p.quorate, note: p.quorate ? `routed panel (${t.quorum} groups)` : "routed panel cannot sit" };
  }
  const p = drawPanel(engine, tier, {
    seed: opts.draw?.seed ?? "",
    usedSeatIds: [...used],
    parties: opts.draw?.parties,
    unavailable: down,
  });
  return { seats: p.seats, quorate: p.quorate, note: p.quorate ? "drawn panel" : `not quorate (${p.excluded.map((e) => `${e.seat}:${e.reason}`).join(", ") || "too few groups"})` };
}

function withMs(a: SeatAnswer, ms: number): SeatAnswer {
  return { ...a, ms: a.ms ?? ms };
}

/** The plan for a routed question: computed over the draw, or the one the caller made (an instance's). */
function routeFor(engine: Engine, q: Question, opts: RunOptions, used: Set<string>): RoutingRecord | null {
  if (opts.plan) return { input: opts.plan.input, plan: opts.plan.plan };
  if (!opts.routing) return null;
  const input = RoutingInput.parse(opts.routing);
  const draw = { seed: opts.draw?.seed ?? "", used: [...used].sort(), parties: [...(opts.draw?.parties ?? [])].sort(), unavailable: [...(opts.unavailable ?? [])].sort() };
  return { input, draw, plan: planOver(engine, q, input, draw) };
}

/** The plan over a recorded draw (what `verifyDetermination` recomputes). */
export function planOver(engine: Engine, q: Pick<Question, "kind" | "labels">, input: RoutingInput, draw: NonNullable<RoutingRecord["draw"]>): Plan {
  const panelOpts = { seed: draw.seed, usedSeatIds: draw.used, parties: draw.parties, unavailable: draw.unavailable };
  const head = headFor(engine, q);
  const embeddingDown = draw.unavailable.includes(engine.embedding.seat.id);
  return planRouting(engine, head && !embeddingDown ? head : null, { 2: eligibleGroups(engine, 2, panelOpts).groups, 3: eligibleGroups(engine, 3, panelOpts).groups }, input, draw.seed);
}

/** Run a question up the tiers. Never throws for seat failures; they are recorded and the question climbs. */
export async function runDetermination(engine: Engine, q: Question, exec: EngineExecutor, opts: RunOptions): Promise<Determination> {
  const refusal = questionRefusal(q);
  if (refusal) throw new Error(refusal);
  const digest = await packageDigest(q);
  const rounds: Round[] = [];
  const used = new Set(opts.draw?.usedSeatIds ?? []);
  let outcome: Determination["outcome"] = { status: "unavailable", label: null, confidence: 0, tier: null };
  const routing = routeFor(engine, q, opts, used);
  const plan = routing?.plan ?? null;
  // Routed: the plan's start (never below the caller's) and its top; unrouted: every tier from the start.
  const start = plan ? Math.max(plan.startTier, opts.startTier ?? 0) : (opts.startTier ?? 0);
  const top: Tier = plan ? plan.maxTier : TOP_TIER;

  if (plan?.infeasible) rounds.push({ tier: start as Tier, seats: [], answers: [], aggregate: null, decisive: false, note: "routing: no path meets the deadline" });
  for (const tier of [0, 1, 2, 3] as const) {
    if (plan?.infeasible) break;
    if (tier === 0) {
      // A structural answer is computed from records: tried first whenever the caller starts at tier 0.
      if ((opts.startTier ?? 0) > 0) continue;
    } else if (tier < start || tier > top) continue;
    if (tier === 0) {
      if (!q.structural) continue;
      if (!q.labels.includes(q.structural.label)) throw new Error(`structural label ${q.structural.label} is not a question label`);
      rounds.push({ tier, seats: [], answers: [], aggregate: { label: q.structural.label, confidence: 1000, groups: 1, tie: false }, decisive: true, note: q.structural.note });
      outcome = { status: "decided", label: q.structural.label, confidence: 1000, tier };
      break;
    }
    if (tier === 1) {
      const head = headFor(engine, q);
      if (!head) continue;
      const seat = engine.embedding.seat;
      try {
        const out = await runMlpHead(head, await exec.embed(seat, packageText(q)));
        const decisive = out.confidence >= engine.bands[1];
        if (!decisive && top === 1) {
          rounds.push({ tier, seats: [seat.id], answers: [{ seat: `${seat.id}/${head.id}`, label: out.label, confidence: out.confidence, reason: `margin ${out.margin}; input ${out.inputHash}`, delivered: digest }], aggregate: { label: out.label, confidence: out.confidence, groups: 1, tie: false }, decisive: false, note: `head ${head.id} below band ${engine.bands[1]}: unresolved` });
          outcome = { status: "unresolved", label: null, confidence: out.confidence, tier };
          break;
        }
        rounds.push({
          tier,
          seats: [seat.id],
          answers: [{ seat: `${seat.id}/${head.id}`, label: out.label, confidence: out.confidence, reason: `margin ${out.margin}; input ${out.inputHash}`, delivered: digest }],
          aggregate: { label: out.label, confidence: out.confidence, groups: 1, tie: false },
          decisive,
          note: decisive ? `head ${head.id} decisive` : `head ${head.id} below band ${engine.bands[1]}`,
        });
        if (decisive) {
          outcome = { status: "decided", label: out.label, confidence: out.confidence, tier };
          break;
        }
      } catch (e) {
        rounds.push({ tier, seats: [seat.id], answers: [{ seat: seat.id, label: null, confidence: 0, error: errorText(e) }], aggregate: null, decisive: false, note: "embedding failed" });
      }
      continue;
    }
    const panel = panelFor(engine, tier, opts, used, plan);
    if (!panel.quorate) {
      rounds.push({ tier, seats: panel.seats.map((s) => s.id), answers: [], aggregate: null, decisive: false, note: panel.note });
      continue;
    }
    const answers = await Promise.all(
      panel.seats.map(async (s): Promise<SeatAnswer> => {
        const t0 = Date.now();
        try {
          const a = withMs(await exec.ask(s, q), Date.now() - t0);
          if (a.error || a.label === null) return { seat: s.id, label: null, confidence: 0, error: a.error ?? "no label", delivered: a.delivered, ms: a.ms };
          if (!q.labels.includes(a.label)) return { seat: s.id, label: null, confidence: 0, error: `answered outside the label set: ${a.label}`, delivered: a.delivered, ms: a.ms };
          if (a.delivered !== digest) return { seat: s.id, label: null, confidence: 0, error: `delivered a different record (${a.delivered ?? "unreported"})`, delivered: a.delivered, ms: a.ms };
          const refused = await askAttestationRefusal(s, digest, a);
          if (refused) return { seat: s.id, label: null, confidence: 0, error: `attestation ${refused}`, delivered: a.delivered, attested: false, ms: a.ms };
          return { ...a, seat: s.id, confidence: clampPermille(a.confidence), attested: !!s.attestor };
        } catch (e) {
          return { seat: s.id, label: null, confidence: 0, error: errorText(e), ms: Date.now() - t0 };
        }
      }),
    );
    for (const s of panel.seats) used.add(s.id);
    const quorum = plan?.tiers[tier]?.quorum ?? (tier === 2 ? engine.classifiers.quorum : engine.deliberative.quorum);
    const agg = aggregateAnswers(q.labels, panel.seats, answers);
    const atTop = tier === top;
    if (!agg || agg.groups < quorum) {
      rounds.push({ tier, seats: panel.seats.map((s) => s.id), answers, aggregate: agg, decisive: false, note: `${agg?.groups ?? 0} of ${quorum} groups answered` });
      continue;
    }
    const meets = !agg.tie && agg.confidence >= engine.bands[tier];
    const note = agg.tie ? "tie: no label wins" : meets ? "decisive" : `below band ${engine.bands[tier]}`;
    rounds.push({ tier, seats: panel.seats.map((s) => s.id), answers, aggregate: agg, decisive: meets, note: atTop && !meets ? `${note}: unresolved` : note });
    if (meets) {
      outcome = { status: "decided", label: agg.label, confidence: agg.confidence, tier };
      break;
    }
    if (atTop) outcome = { status: "unresolved", label: null, confidence: agg.confidence, tier };
  }

  const body = { kind: q.kind, prompt: q.prompt, labels: q.labels, packageDigest: digest, engineHash: await engineHash(engine), rounds, outcome, ...(routing ? { routing } : {}), at: opts.now };
  return { id: await identityOf(body), ...body };
}

/** A determination's id: the hash of its record without the calls' timings (`SeatAnswer.ms`). */
export function identityOf(body: Omit<Determination, "id">): Promise<string> {
  const rounds = body.rounds.map((r) => ({ ...r, answers: r.answers.map(({ ms: _ms, ...a }) => a) }));
  return contractHash("determination", { ...body, rounds });
}

/**
 * Recompute a published determination from its own record and the engine it names (the replica, k11): its id, the
 * engine hash, every counted answer (inside the label set, over the package, attested when its seat has an attestor),
 * each round's aggregation, each round's decisiveness against the band, and the outcome. Returns the problems found;
 * empty means the record is consistent. What it cannot check: why a seat errored (an executor can report a seat as
 * failed), which seats were unavailable, and a tier-1 head's output without the embedding.
 */
export async function verifyDetermination(engine: Engine, d: Determination): Promise<string[]> {
  const problems: string[] = [];
  const { id, ...body } = d;
  if ((await identityOf(body)) !== id) problems.push("id does not hash the record");
  if ((await engineHash(engine)) !== d.engineHash) problems.push("engine hash is not the named engine's");
  const seats = new Map([engine.embedding.seat, ...engine.classifiers.seats, ...engine.deliberative.seats].map((s) => [s.id, s]));
  let expected: Determination["outcome"] = { status: "unavailable", label: null, confidence: 0, tier: null };
  let ended = false;
  const plan = d.routing?.plan ?? null;
  const top: Tier = plan ? plan.maxTier : TOP_TIER;
  if (d.routing) {
    const parsed = RoutingInput.safeParse(d.routing.input);
    if (!parsed.success) problems.push("routing input is malformed");
    else if (d.routing.draw) {
      const again = planOver(engine, d, parsed.data, d.routing.draw);
      if (JSON.stringify(again) !== JSON.stringify(d.routing.plan)) problems.push("the routing plan does not recompute from its inputs and draw");
    }
    if (plan && !plan.infeasible)
      for (const r of d.rounds) {
        if (r.tier === 0) continue;
        if (r.tier < plan.startTier || r.tier > plan.maxTier) problems.push(`round at tier ${r.tier} is outside the plan (${plan.startTier}–${plan.maxTier})`);
        const t = r.tier === 2 || r.tier === 3 ? plan.tiers[r.tier] : undefined;
        if (t && d.routing.draw && r.seats.length && JSON.stringify(r.seats) !== JSON.stringify(t.groups.map((g) => g.seat))) problems.push(`tier ${r.tier}: the seats are not the planned picks`);
      }
  }
  for (const [i, r] of d.rounds.entries()) {
    const where = `round ${i} (tier ${r.tier})`;
    if (ended) problems.push(`${where}: a round after the outcome was reached`);
    if (r.tier === 0) {
      if (!r.aggregate?.label || !d.labels.includes(r.aggregate.label)) problems.push(`${where}: structural label outside the set`);
      expected = { status: "decided", label: r.aggregate?.label ?? null, confidence: 1000, tier: 0 };
      ended = true;
      continue;
    }
    if (r.tier === 1) {
      const a = r.answers[0];
      if (a && !a.error) {
        const decisive = a.confidence >= engine.bands[1];
        if (decisive !== r.decisive) problems.push(`${where}: decisive does not follow the band`);
        if (decisive) {
          expected = { status: "decided", label: a.label, confidence: a.confidence, tier: 1 };
          ended = true;
        } else if (top === 1) {
          expected = { status: "unresolved", label: null, confidence: a.confidence, tier: 1 };
          ended = true;
        }
      }
      continue;
    }
    const roundSeats = r.seats.map((s) => seats.get(s)).filter((s): s is Seat => !!s);
    if (roundSeats.length !== r.seats.length) problems.push(`${where}: a seat the engine does not have`);
    if (r.answers.length === 0) continue;
    if (seatGroups(roundSeats).length !== roundSeats.length) problems.push(`${where}: two seats of one group sat`);
    for (const a of r.answers) {
      if (!r.seats.includes(a.seat)) problems.push(`${where}: an answer from a seat that did not sit (${a.seat})`);
      if (a.error || a.label === null) continue;
      if (!d.labels.includes(a.label)) problems.push(`${where}: ${a.seat} counted outside the label set`);
      if (a.delivered !== d.packageDigest) problems.push(`${where}: ${a.seat} counted over a different record`);
      const seat = seats.get(a.seat);
      if (seat) {
        const refused = await askAttestationRefusal(seat, d.packageDigest, a);
        if (refused) problems.push(`${where}: ${a.seat} counted with attestation ${refused}`);
        if (!!a.attested !== !!seat.attestor) problems.push(`${where}: ${a.seat} attested flag is wrong`);
      }
    }
    const agg = aggregateAnswers(d.labels, roundSeats, r.answers);
    if (JSON.stringify(agg) !== JSON.stringify(r.aggregate)) problems.push(`${where}: aggregation does not recompute`);
    const quorum = (r.tier === 2 || r.tier === 3 ? plan?.tiers[r.tier]?.quorum : undefined) ?? (r.tier === 2 ? engine.classifiers.quorum : engine.deliberative.quorum);
    if (!agg || agg.groups < quorum) {
      if (r.decisive) problems.push(`${where}: decisive without a quorum`);
      continue;
    }
    const meets = !agg.tie && agg.confidence >= engine.bands[r.tier];
    if (meets !== r.decisive) problems.push(`${where}: decisive does not follow the band`);
    if (meets) {
      expected = { status: "decided", label: agg.label, confidence: agg.confidence, tier: r.tier };
      ended = true;
    } else if (r.tier === top) expected = { status: "unresolved", label: null, confidence: agg.confidence, tier: r.tier };
  }
  if (JSON.stringify(expected) !== JSON.stringify(d.outcome)) problems.push(`outcome ${JSON.stringify(d.outcome)} does not recompute (${JSON.stringify(expected)})`);
  return problems;
}

/** A determination's answer when decided, else null (unresolved and unavailable alike). */
export function decidedLabel(d: Determination): string | null {
  return d.outcome.status === "decided" ? d.outcome.label : null;
}

/** Every seat that sat at tier 2 or 3 in these determinations (appeals and contests must hear fresh groups). */
export function seatsUsed(determinations: readonly Determination[]): Set<string> {
  const s = new Set<string>();
  for (const d of determinations) for (const r of d.rounds) if (r.tier >= 2) for (const id of r.seats) s.add(id);
  return s;
}

/** Seat cost of a determination in cents (only seats that were asked). */
export function determinationCostCents(engine: Engine, d: Determination): number {
  const seats = new Map([...engine.classifiers.seats, ...engine.deliberative.seats, engine.embedding.seat].map((s) => [s.id, s.costCents]));
  let c = 0;
  for (const r of d.rounds) for (const a of r.answers) c += seats.get(a.seat.split("/")[0]!) ?? 0;
  return c;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
