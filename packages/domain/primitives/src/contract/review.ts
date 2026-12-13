/**
 * Review and measurement: fast decisions now, the top tier later (docs/coordination-contract.md § routing).
 *
 * A routed question on the transaction path is decided by fast seats and takes effect at once. A seeded share of those
 * fast determinations (law `reviewSamplePermille`, drawn from the determination's own id, so anyone can tell which
 * were due) is put again, later, to the top tier — by groups that took no part. The review changes nothing by itself:
 * a party who loses by the fast answer still contests it the ordinary way (a case on the agreement). What the review
 * does is measure: every reviewed determination is a labeled example of how each fast seat did, and `seatStats` turns
 * the records into error, climb, latency and cost figures an engine RFC can adopt as the seats' economics (an
 * adopted figure, never a live one: a panel draw never depends on host-reported history). `proposeCalibration` does the
 * same for a seat's confidence: the measured lower bound of its accuracy at each report becomes the table that lifts an
 * under-confident seat onto its tier's scale (`engine.ts`).
 *
 * A measured error is the Wilson 95% upper bound of the observed rate, so a seat with few examples is not trusted
 * beyond them. Pure.
 */
import { wilsonLowerPermille } from "./calibration";
import { calibratedConfidence, drawKey, TOP_TIER, type Engine, type Seat } from "./engine";
import { seatEconomics, type SeatEconomics } from "./routing";
import type { Determination, Question } from "./determination";

/** Whether a determination is due for review: below the top tier, decided, and drawn by its id. */
export function reviewDue(d: Determination, permille: number): boolean {
  if (d.outcome.status !== "decided" || d.outcome.tier === null || d.outcome.tier >= TOP_TIER || d.outcome.tier === 0) return false;
  return drawKey(`${d.id}|review`) % 1000 < permille;
}

/** The seats that sat in a determination (an appeal-style review hears fresh groups). */
export function seatsOf(d: Determination): string[] {
  return [...new Set(d.rounds.flatMap((r) => r.seats))];
}

/** How a review compares with the fast answer. Only a decided review is a reference. */
export type ReviewVerdict = "agree" | "disagree" | "inconclusive";

export function reviewVerdict(fast: Determination, review: Determination): ReviewVerdict {
  if (fast.outcome.status !== "decided" || review.outcome.status !== "decided") return "inconclusive";
  return fast.outcome.label === review.outcome.label ? "agree" : "disagree";
}

/** The run options of a review: the top tier, at its own quorum, by groups that did not sit in the fast answer. */
export function reviewRun(fast: Determination): { startTier: 3; draw: { seed: string; usedSeatIds: string[] } } {
  return { startTier: 3, draw: { seed: `${fast.id}|review`, usedSeatIds: seatsOf(fast) } };
}

/** The question a review asks: the fast determination's own, over the same package (the caller keeps the inputs). */
export function reviewQuestion(q: Question): Question {
  return { ...q, structural: undefined };
}

// ─── measurement ─────────────────────────────────────────────────────────────

export interface SeatStat {
  seat: string;
  /** Calls made (every answer, errors included). */
  calls: number;
  /** Decisive answers (a label at or above the tier's band). */
  decisive: number;
  /** Decisive answers with a reference label (a decided review, or a labeled evaluation item). */
  referenced: number;
  wrong: number;
  /** Latency samples, ms. */
  latencies: number[];
}

export interface SeatMeasure {
  seat: string;
  calls: number;
  referenced: number;
  wrong: number;
  /** Wilson 95% upper bound of wrong / referenced, per mille (1000 with no reference). */
  errorUpperPermille: number;
  /** Calls without a decisive answer, per mille. */
  climbPermille: number;
  meanLatencyMs: number | null;
  p99LatencyMs: number | null;
}

const Z = 1.959963984540054;

/** Wilson 95% upper bound of k successes in n trials, per mille; 1000 for n = 0. */
export function wilsonUpperPermille(k: number, n: number): number {
  if (n <= 0) return 1000;
  const p = k / n;
  const upper = (p + (Z * Z) / (2 * n) + Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / (1 + (Z * Z) / n);
  return Math.min(1000, Math.ceil(upper * 1000));
}

/** Nearest-rank percentile of samples (ms). */
export function percentile(samples: readonly number[], pct: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1))]!;
}

/**
 * Per-seat statistics from determinations, each optionally with a reference label (its decided review, or the
 * known answer of an evaluation item). A seat's answer is decisive when it gave a label at or above its tier's band.
 */
export function seatStats(engine: Engine, records: ReadonlyArray<{ d: Determination; reference?: string | null }>): Map<string, SeatStat> {
  const stats = new Map<string, SeatStat>();
  const seats = new Map([...engine.classifiers.seats, ...engine.deliberative.seats].map((s) => [s.id, s]));
  const stat = (seat: string) => {
    let s = stats.get(seat);
    if (!s) stats.set(seat, (s = { seat, calls: 0, decisive: 0, referenced: 0, wrong: 0, latencies: [] }));
    return s;
  };
  for (const { d, reference } of records)
    for (const r of d.rounds) {
      if (r.tier !== 2 && r.tier !== 3) continue;
      for (const a of r.answers) {
        const s = stat(a.seat);
        s.calls++;
        if (typeof a.ms === "number" && Number.isFinite(a.ms) && a.ms >= 0) s.latencies.push(a.ms);
        const seat = seats.get(a.seat);
        // The band is met on the seat's calibrated scale: an adopted table is part of how its answers count.
        const decisive = !a.error && a.label !== null && (seat ? calibratedConfidence(seat, a.confidence) : a.confidence) >= engine.bands[r.tier];
        if (!decisive) continue;
        s.decisive++;
        if (reference) {
          s.referenced++;
          if (a.label !== reference) s.wrong++;
        }
      }
    }
  return stats;
}

export function measure(s: SeatStat): SeatMeasure {
  const mean = s.latencies.length ? Math.round(s.latencies.reduce((a, b) => a + b, 0) / s.latencies.length) : null;
  return {
    seat: s.seat,
    calls: s.calls,
    referenced: s.referenced,
    wrong: s.wrong,
    errorUpperPermille: wilsonUpperPermille(s.wrong, s.referenced),
    climbPermille: s.calls ? Math.round(((s.calls - s.decisive) * 1000) / s.calls) : 1000,
    meanLatencyMs: mean,
    p99LatencyMs: percentile(s.latencies, 99),
  };
}

/**
 * Proposed calibration for a seat from its referenced answers: at each confidence the seat reported, the Wilson 95%
 * lower bound of how often it was right at or above that report. A point needs `minSamples` answers; the table never
 * lowers a higher report below a lower one. Null when the sample is too small to propose anything, so the seat's own
 * reports stand. The result is what an engine RFC proposes (a seat's calibration is part of the engine).
 */
export function proposeCalibration(samples: ReadonlyArray<{ confidence: number; correct: boolean }>, minSamples = 20): Array<[number, number]> | null {
  if (samples.length < minSamples) return null;
  const reports = [...new Set(samples.map((s) => Math.max(0, Math.min(1000, Math.round(s.confidence)))))].sort((a, b) => a - b);
  const table: Array<[number, number]> = [];
  for (const at of reports) {
    const above = samples.filter((s) => Math.round(s.confidence) >= at);
    if (above.length < minSamples) continue;
    // A table entry is whole per mille; the floor keeps it conservative.
    const bound = Math.floor(wilsonLowerPermille(above.filter((s) => s.correct).length, above.length));
    const previous = table.at(-1)?.[1] ?? 0;
    table.push([at, Math.max(previous, bound)]);
  }
  return table.length ? table : null;
}

/**
 * Proposed economics for a seat from a measurement. The error is the Wilson upper bound of whatever sample there is —
 * a small sample gives a wide bound, never the optimism of a prior — and is kept from before only with no referenced
 * answer at all. Climb and latency are point estimates, replaced at `minSamples` calls. Cost stays as adopted (a
 * price, not a measurement). The result is what an engine RFC proposes, tagged with the report it came from.
 */
export function proposeEconomics(seat: Seat, m: SeatMeasure | undefined, source: string, minSamples = 20): SeatEconomics {
  const was = seatEconomics(seat);
  if (!m) return was;
  const errorMeasured = m.referenced > 0;
  const callsMeasured = m.calls >= minSamples && m.meanLatencyMs !== null && m.p99LatencyMs !== null;
  // A figure kept from before says so: the source names what the report did not measure.
  const kept = [...(errorMeasured ? [] : ["error"]), ...(callsMeasured ? [] : ["climb", "latency"])];
  return {
    errorPermille: errorMeasured ? m.errorUpperPermille : was.errorPermille,
    climbPermille: callsMeasured ? m.climbPermille : was.climbPermille,
    meanLatencyMs: callsMeasured ? m.meanLatencyMs! : was.meanLatencyMs,
    p99LatencyMs: callsMeasured ? m.p99LatencyMs! : was.p99LatencyMs,
    costMicroUsd: was.costMicroUsd,
    source: kept.length ? `${source}; ${kept.join(", ")}: ${was.source}` : source,
  };
}
