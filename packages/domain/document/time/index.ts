// @commandagi/document/time — TIME ON THE OP-GRAPH.
//
// `@commandagi/time` is the algebra: what a time is, and the rules for comparing and converting
// one. This module is what the SUBSTRATE does with it — the port-type vocabulary that makes a wire's
// temporal character legible, the four ops every domain re-implemented differently, and the one
// invariant a registry can be CHECKED against.
//
// ── Why this belongs in the substrate and not in each editor ────────────────────────────────────────
//
// Video, Music, and the live device plane were each solving the same problem in a private dialect.
// Video's clip node maps a source's own timeline onto the arrangement via `inPoint`/`start`/`speed`.
// Music's clip node does the same in beats. `replay_recording` does it with a `setTimeout` loop and a
// persisted cursor. Applying a measured clock correspondence to a live stream does it with an offset.
// Four mechanisms, one operation: **take a value on clock A and state where it sits on clock B.**
//
// That operation is {@link RECLOCK_OP}. The others here are its neighbours — the ones you need the
// moment values from different sources meet: {@link ALIGN_OP} joins several tracks that are already on
// one clock, {@link HOLD_OP} turns point samples into the piecewise-constant signal a consumer usually
// wants, and {@link RESAMPLE_OP} changes a dense train's rate. Each is registered by a domain into its
// OWN registry (the substrate holds no global one), so Video's reclock and Music's reclock are the same
// definition parameterized by the domain's evaluation context.
//
// ── The invariant ───────────────────────────────────────────────────────────────────────────────────
//
// GRAPH.md already says "ask first whether the order is in the DATA". With an {@link Extent} on every
// timed value that guidance becomes mechanical and checkable:
//
//   **A TEMPORAL COMBINATION NEVER READS CHANNEL ORDER.**
//
// Many upstreams into one node are channels (`tracks.1 … tracks.N`, `graph/variadic.ts`). If a wire carries
// an extent, the values on it know when they are, so a temporal op reads its channels as a SET ordered by
// the values ({@link temporalBindings}, {@link orderTrains}) — the channel number would be a second
// ordering that could disagree with the data. Channel order stays exactly right for order that is NOT in
// the data: a layer stack's depth, a signal chain's position.
import type { OpDef, OpRegistry } from "../graph/registry.js";
import type { GraphNode, Port, PortType } from "../graph/types.js";
import { channelValues } from "../graph/variadic.js";
import type { VariadicPortSet } from "../graph/variadic.js";
import {
  TB_MICROS,
  assertExtent,
  compareTicks,
  extentEnd,
  formatTimebase,
  joinAt,
  normalizeTimebase,
  rescale,
  rescaleExtent,
  sameClock,
  sortTimed,
  timebaseEquals,
  timed,
  type ClockRef,
  type Density,
  type Extent,
  type JoinPolicy,
  type Rounding,
  type Timebase,
  type Timed,
} from "@commandagi/time";

export * from "./ports.js";
import { isTemporalPortType } from "./ports.js";

// ─────────────────────────────────────────────────────────────────────────────
// The value on a temporal wire
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What actually travels a temporal wire: a TRAIN of timed values, plus the two facts a consumer needs
 * before it may do anything with them.
 *
 * `density` decides which operations are truthful (see {@link Density}) and `clock` decides which values
 * are comparable at all. Both ride on the WIRE rather than living on a node, because the substrate's
 * rule is that a consumer must be able to do the whole arithmetic from what it received. A frame rate
 * reachable only by walking to a distant settings node, or a tempo map on a master bus three hops away,
 * is the same hidden information numbered ports removed from the layer stack — in the time dimension.
 */
export interface TimedTrain<T = unknown> {
  /** Whose time every value here is on. */
  clock: ClockRef;
  /** The unit every value here counts in. One train, one unit — see {@link assertOneTimebase}. */
  timebase: Timebase;
  /** Whether these values TILE their span or merely SAMPLE it. */
  density: Density;
  /** Half-width of the doubt attached to placing this train on `clock`, in `timebase` ticks. */
  uncertainty: number;
  /** The values, in time order. */
  values: Timed<T>[];
}

/** Build a train, validating that its values are on one clock, one unit, and in order. */
export function train<T>(
  clock: ClockRef,
  timebase: Timebase,
  density: Density,
  values: Timed<T>[],
  uncertainty = 0,
): TimedTrain<T> {
  const tb = normalizeTimebase(timebase);
  for (const v of values) {
    if (!sameClock(v.clock, clock)) {
      throw new TypeError(
        `time/graph: a train on ${clock.id}@${clock.epoch} was handed a value on ${v.clock.id}@${v.clock.epoch}. ` +
          `Reclock it first — a train is a statement that these values share a timeline.`,
      );
    }
    if (!timebaseEquals(v.timebase, tb)) {
      throw new TypeError(
        `time/graph: a train counting in ${formatTimebase(tb)} was handed a value in ${formatTimebase(v.timebase)}. ` +
          `Resample it first — mixing units inside a train would make every later comparison a rounding.`,
      );
    }
    assertExtent(v, "train value");
  }
  return { clock, timebase: tb, density, uncertainty, values: sortTimed(values) };
}

/** The train's own extent — from the first value's start to the last value's end. Empty ⇒ zero at zero. */
export function trainExtent(t: TimedTrain): Extent {
  if (t.values.length === 0) return { start: 0, duration: 0 };
  const first = t.values[0]!;
  let end = extentEnd(first);
  for (const v of t.values) end = Math.max(end, extentEnd(v));
  return { start: first.start, duration: end - first.start };
}

/** Throw unless every train shares one clock — the precondition of every multi-input op below. */
export function assertOneClock(trains: readonly TimedTrain[], context: string): ClockRef {
  if (trains.length === 0) {
    throw new RangeError(
      `time/graph: ${context} received no inputs. There is no clock to work on.`,
    );
  }
  const base = trains[0]!.clock;
  for (const t of trains) {
    if (!sameClock(t.clock, base)) {
      throw new TypeError(
        `time/graph: ${context} was handed trains on ${base.id}@${base.epoch} and ${t.clock.id}@${t.clock.epoch}. ` +
          `Times from different clocks are not comparable; insert a ${RECLOCK_OP} between them.`,
      );
    }
  }
  return base;
}

/** Throw unless every train shares one unit. */
export function assertOneTimebase(trains: readonly TimedTrain[], context: string): Timebase {
  const base = trains[0]!.timebase;
  for (const t of trains) {
    if (!timebaseEquals(t.timebase, base)) {
      throw new TypeError(
        `time/graph: ${context} was handed trains counting in ${formatTimebase(base)} and ` +
          `${formatTimebase(t.timebase)}. Insert a ${RESAMPLE_OP} — converting inside the combiner would ` +
          `round silently at the step that decides the result.`,
      );
    }
  }
  return base;
}

// ─────────────────────────────────────────────────────────────────────────────
// The four ops
// ─────────────────────────────────────────────────────────────────────────────

/** Node type of the universal re-clock ({@link makeReclockOp}). */
export const RECLOCK_OP = "time.reclock";
/** Node type of the cross-track join ({@link makeAlignOp}). */
export const ALIGN_OP = "time.align";
/** Node type of sample-and-hold ({@link makeHoldOp}). */
export const HOLD_OP = "time.hold";
/** Node type of rate conversion ({@link makeResampleOp}). */
export const RESAMPLE_OP = "time.resample";

/**
 * `time.reclock` params — the placement, stated in full.
 *
 * This is the generalization of a video clip's `start`/`inPoint`/`speed` and a music clip's beat
 * placement: `sourceIn` says where in the source the quote begins, `targetStart` says where on the
 * target timeline it lands, and `rate` is how fast source time advances against target time. Everything
 * else follows.
 */
export interface ReclockParams {
  /** The clock the output sits on. */
  target: ClockRef;
  /** The unit the output counts in. */
  targetTimebase: Timebase;
  /** First source tick to quote (the "in point"). */
  sourceIn: number;
  /** Where `sourceIn` lands on the target timeline, in target ticks. */
  targetStart: number;
  /** How many source ticks pass per target tick. `1` = realtime; `2` = double speed; `0.5` = half. */
  rate: number;
  /** How a placement that does not land on a target tick is resolved. */
  rounding: Rounding;
}

/** Defaults that place a source at the target's origin, unaltered. */
export function defaultReclockParams(
  target: ClockRef,
  targetTimebase: Timebase = TB_MICROS,
): ReclockParams {
  return { target, targetTimebase, sourceIn: 0, targetStart: 0, rate: 1, rounding: "nearest" };
}

/**
 * Re-clock ONE train onto a target clock/timebase, in place — the pure kernel {@link makeReclockOp} wraps.
 *
 * Values before `sourceIn` are dropped (they are outside the quote), and every surviving value's extent
 * is mapped through the rate. Note what this does NOT do: it does not consult a {@link
 * import("@commandagi/time").SyncTable}. Re-clocking across two WORLD clocks needs a measured
 * correspondence and belongs to the platform plane; this is the AUTHORED case — a document quoting a
 * source at a chosen position and speed — where the mapping is a decision rather than a measurement, and
 * so is exact.
 */
export function reclockTrain<T>(source: TimedTrain<T>, params: ReclockParams): TimedTrain<T> {
  if (!(params.rate > 0) || !Number.isFinite(params.rate)) {
    throw new RangeError(
      `time/graph: reclock rate must be a positive finite number (got ${params.rate}). A zero or negative ` +
        `rate is not slow or reversed playback; it is a placement with no inverse.`,
    );
  }
  const targetTb = normalizeTimebase(params.targetTimebase);
  const values: Timed<T>[] = [];
  for (const v of source.values) {
    // Everything happens in SOURCE ticks first, so the rate divide is the only inexact step and it
    // happens once, on a quantity whose rounding the caller has declared.
    const relStart = v.start - params.sourceIn;
    const relEnd = extentEnd(v) - params.sourceIn;
    if (relEnd <= 0) continue; // wholly before the in point — not part of this quote
    const clamped: Extent = {
      start: Math.max(0, relStart),
      duration: Math.max(0, relEnd - Math.max(0, relStart)),
    };
    // Source ticks → target ticks, through the rate. `rate` source ticks pass per target tick, so a
    // source extent of N ticks occupies N/rate target ticks of the source's own unit before rescaling.
    const inTarget = rescaleExtent(
      {
        start: Math.round(clamped.start / params.rate),
        duration: Math.max(0, Math.round(clamped.duration / params.rate)),
      },
      source.timebase,
      targetTb,
    );
    values.push(
      timed(
        params.target,
        targetTb,
        { start: params.targetStart + inTarget.start, duration: inTarget.duration },
        v.payload,
      ),
    );
  }
  // Density SURVIVES a reclock only when the rate is 1 and nothing was clipped mid-value: a rate change
  // resamples positions without resampling content, so consecutive extents may no longer tile exactly.
  const density: Density =
    source.density === "dense" && params.rate === 1
      ? "dense"
      : source.density === "dense"
        ? "sparse"
        : source.density;
  return {
    clock: params.target,
    timebase: targetTb,
    density,
    uncertainty: rescale(source.uncertainty, source.timebase, targetTb, "ceil"),
    values,
  };
}

/**
 * **THE UNIVERSAL RE-CLOCK.** A video clip, a music clip, a replay cursor and a live sync offset are all
 * this op with different params.
 *
 * Registering it into a domain's registry is what lets that domain stop carrying its own private
 * placement mechanism. `TCtx` is the domain's evaluation context, threaded through untouched — the op
 * needs nothing from it, which is exactly why one definition serves every domain.
 */
export function makeReclockOp<TCtx>(type = RECLOCK_OP): OpDef<TCtx> {
  return {
    type,
    category: "time",
    inputs: [{ id: "in", name: "Source", type: "timed" }],
    outputs: [{ id: "out", name: "Placed", type: "timed" }],
    defaultInputs: () => ({
      ...defaultReclockParams({ id: "doc:host", domain: "media", epoch: "doc" }),
    }),
    inputOptions: {
      rounding: [
        { value: "nearest", label: "Nearest tick" },
        { value: "floor", label: "Earlier tick" },
        { value: "ceil", label: "Later tick" },
        { value: "exact", label: "Exact (error if it does not land)" },
      ],
    },
    evaluate(node, resolved) {
      const source = resolved.in as TimedTrain | undefined;
      if (!source) return { out: undefined };
      return { out: reclockTrain(source, resolved as unknown as ReclockParams) };
    },
  };
}

/** `time.align` params — the join, with its policy and its window written where a reader can see them. */
export interface AlignParams {
  /** Which track drives the query instants. Index into the tracks, after sorting by clock+start. */
  policy: JoinPolicy;
  /** Join half-width, in the trains' timebase ticks. REQUIRED — see {@link makeAlignOp}. */
  windowTicks: number;
}

/** One aligned instant: the driving value, and what each other track said at that moment. */
export interface AlignedRow {
  /** The instant the row is for, in the shared timebase. */
  at: number;
  /** Index-aligned with the op's inputs: the matched values from each track (empty where none matched). */
  tracks: Timed[][];
}

/**
 * **THE CROSS-MODAL JOIN, AS A NODE.**
 *
 * "What was on screen when I said that, and where was I pointing" was previously a FUNCTION with a
 * hardcoded ±1500 ms window buried in a default parameter (`resolveDeixis`). As a node the window and
 * the policy are visible params on the canvas, the clocks are checked before anything is compared, and a
 * mismatch is a named error on the node rather than a plausible answer.
 *
 * The window is required and not defaulted, for the same reason it is required in
 * {@link import("@commandagi/time").joinAt}: an unbounded join happily matches a value from an hour
 * ago and reports it as contemporaneous.
 */
export function makeAlignOp<TCtx>(type = ALIGN_OP): OpDef<TCtx> {
  return {
    type,
    category: "time",
    // Channels read as a set: every value arriving here carries its own extent, so the join order is
    // derived from the data, never from the channel numbers.
    inputs: [],
    variadic: [{ id: "tracks", name: "Track", type: "timed" }],
    outputs: [{ id: "rows", name: "Aligned", type: "aligned" }],
    defaultInputs: (): Record<string, unknown> => ({ policy: "at-or-before", windowTicks: 0 }),
    inputOptions: {
      policy: [
        { value: "at-or-before", label: "Last known value (never reads forward)" },
        { value: "nearest", label: "Nearest in time (may read forward)" },
        { value: "within", label: "Everything in the window" },
      ],
    },
    evaluate(node, resolved) {
      const trains = channelValues(node, "tracks", resolved) as TimedTrain[];
      if (trains.length === 0) return { rows: [] };
      const params = resolved as unknown as AlignParams;
      const clock = assertOneClock(trains, type);
      const timebase = assertOneTimebase(trains, type);
      // The DRIVER is the first track: a join has to be anchored on something, and making it the first
      // input is a statement the graph can show rather than a heuristic it has to guess.
      const driver = trains[0]!;
      const rows: AlignedRow[] = driver.values.map((v) => ({
        at: v.start,
        tracks: trains.map((t, i) =>
          i === 0
            ? [v]
            : joinAt(t.values, v.start, timebase, clock, params.policy, params.windowTicks),
        ),
      }));
      return { rows, clock, timebase };
    },
  };
}

/**
 * `time.hold` — turn point samples into a piecewise-constant signal, by DECLARING that each value stands
 * until the next one.
 *
 * This is the node that exists so `duration: 0` never has to mean two things. A screen grab genuinely is
 * an instant; "the last frame is the best evidence until the next one" is a separate, reasonable, and
 * entirely optional claim. Making it an op means the claim appears in the document, gets a `maxHold`
 * beyond which it stops being made, and can be pointed at when a downstream result looks too smooth.
 */
export interface HoldParams {
  /** Longest a value may be held, in the train's ticks. Beyond this the signal simply has a hole. */
  maxHoldTicks: number;
}

export function makeHoldOp<TCtx>(type = HOLD_OP): OpDef<TCtx> {
  return {
    type,
    category: "time",
    inputs: [{ id: "in", name: "Samples", type: "timed" }],
    outputs: [{ id: "out", name: "Held", type: "timed" }],
    defaultInputs: (): Record<string, unknown> => ({ maxHoldTicks: 0 }),
    evaluate(node, resolved) {
      const source = resolved.in as TimedTrain | undefined;
      if (!source) return { out: undefined };
      const { maxHoldTicks } = resolved as unknown as HoldParams;
      if (!Number.isSafeInteger(maxHoldTicks) || maxHoldTicks < 0) {
        throw new RangeError(
          `time/graph: hold needs a non-negative maxHoldTicks (got ${maxHoldTicks}). An unbounded hold ` +
            `turns a stream that died an hour ago into a signal that is still confidently reporting.`,
        );
      }
      const values: Timed[] = [];
      for (let i = 0; i < source.values.length; i++) {
        const v = source.values[i]!;
        const next = source.values[i + 1];
        const room = next ? next.start - v.start : maxHoldTicks;
        const duration = Math.max(v.duration, Math.min(room, maxHoldTicks));
        values.push(timed(v.clock, v.timebase, { start: v.start, duration }, v.payload));
      }
      // Held output is dense only where the hold actually reached the next value; reporting `dense`
      // unconditionally would license a downstream concatenation across a hole the hold declined to fill.
      const gaps = values.some((v, i) =>
        values[i + 1] ? extentEnd(v) < values[i + 1]!.start : false,
      );
      return {
        out: { ...source, density: gaps ? "sparse" : "dense", values } satisfies TimedTrain,
      };
    },
  };
}

/** `time.resample` params — change a DENSE train's unit, with the rounding stated. */
export interface ResampleParams {
  timebase: Timebase;
  rounding: Rounding;
}

/**
 * `time.resample` — convert a train to another unit.
 *
 * REFUSES a sparse input, and that refusal is the whole reason `density` is a port-type axis rather than
 * a comment. Resampling a sparse train invents values between its samples that look exactly like
 * measurements: a 1 fps screen grab "resampled" to 30 fps is 29 frames per second of fiction, and
 * nothing downstream could tell.
 */
export function makeResampleOp<TCtx>(type = RESAMPLE_OP): OpDef<TCtx> {
  return {
    type,
    category: "time",
    inputs: [{ id: "in", name: "Dense", type: "timed" }],
    outputs: [{ id: "out", name: "Resampled", type: "timed" }],
    defaultInputs: (): Record<string, unknown> => ({
      timebase: { ...TB_MICROS },
      rounding: "nearest",
    }),
    evaluate(node, resolved) {
      const source = resolved.in as TimedTrain | undefined;
      if (!source) return { out: undefined };
      if (source.density !== "dense") {
        throw new TypeError(
          `time/graph: ${type} received a SPARSE train. Resampling holes produces numbers that look like ` +
            `measurements and are not — put a ${HOLD_OP} in front of it and state, in the document, how long ` +
            `a sample may stand for.`,
        );
      }
      const { timebase, rounding } = resolved as unknown as ResampleParams;
      const tb = normalizeTimebase(timebase);
      const values = source.values.map((v) =>
        timed(
          v.clock,
          tb,
          {
            start: rescale(v.start, v.timebase, tb, rounding),
            duration: rescale(v.duration, v.timebase, tb, rounding),
          },
          v.payload,
        ),
      );
      return { out: { ...source, timebase: tb, values } satisfies TimedTrain };
    },
  };
}

/** Register all four time ops into a domain's registry. One call; a domain adds no placement of its own. */
export function registerTimeOps<TCtx>(registry: OpRegistry<TCtx>): void {
  registry.register(makeReclockOp<TCtx>());
  registry.register(makeAlignOp<TCtx>());
  registry.register(makeHoldOp<TCtx>());
  registry.register(makeResampleOp<TCtx>());
}

/**
 * A node's temporal channels (`port.1 … port.N`), in the order the DATA says — never binding order.
 *
 * The counterpart to `orderedBindings` for the non-numbered case: a caller that wants "the clips on this
 * track, in time" gets them sorted by the values, so rewiring the same clips in a different order yields
 * a byte-identical result. That property is asserted directly in the domain suites.
 */
export function temporalBindings(
  node: GraphNode,
  port: string,
  resolved: Record<string, unknown>,
): TimedTrain[] {
  const values = channelValues(node, port, resolved);
  return values.filter(
    (v): v is TimedTrain => !!v && typeof v === "object" && "values" in (v as object),
  );
}

/** Sort several trains into one deterministic order by their extents (never by arrival). */
export function orderTrains(
  trains: readonly TimedTrain[],
  key: (t: TimedTrain) => string,
): TimedTrain[] {
  return [...trains].sort((a, b) => {
    const ea = trainExtent(a);
    const eb = trainExtent(b);
    const byStart = compareTicks(ea.start, a.timebase, eb.start, b.timebase);
    if (byStart !== 0) return byStart;
    const byDur = compareTicks(ea.duration, a.timebase, eb.duration, b.timebase);
    if (byDur !== 0) return byDur;
    const ka = key(a);
    const kb = key(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Re-exported so a domain never has to reach past this module for the algebra it is built on. */
export type {
  ClockRef,
  Density,
  Extent,
  JoinPolicy,
  Rounding,
  Timebase,
  Timed,
  Port,
  VariadicPortSet,
};
