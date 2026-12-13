/**
 * THE CLOCK PLANE — how a time crosses a wire, and how two peers come to agree on one.
 *
 * `./time.ts` is the algebra: what a time IS, and the rules for comparing and converting one. This file
 * is the protocol: the validated shape a time takes on a socket, the four-message exchange by which a
 * host or a browser measures itself against its thread, and the small amount of state each side keeps
 * while doing so.
 *
 * ── The stamp ─────────────────────────────────────────────────────────────────────────────────────
 *
 * Every `frame` and every `data` message now carries a {@link Stamp}: the producer's own clock, its own
 * timebase, the extent the payload covers, and a per-channel sequence number. Before this, neither
 * message carried a time at all and the Durable Object stamped `Date.now()` at receive — so a stream's
 * recorded timeline was a picture of the network rather than of the capture, and two channels sampled in
 * the same instant landed at different times if they arrived in different messages.
 *
 * The sequence number is not redundant with the time. A time says WHEN a value was captured; `seq` says
 * whether anything was LOST between two values, and it keeps saying so when a clock steps, resets, or
 * has never been synced. The robot pose contract in `docs/architecture/platform/SERVERLESS_OS.md` has carried both
 * for exactly this reason — a stale or replayed frame must never reach an actuator — and this
 * generalizes it to every modality.
 *
 * ── The exchange ──────────────────────────────────────────────────────────────────────────────────
 *
 * The thread's AgentThread Durable Object is the hub. It already holds a socket to every host and every
 * viewer, so it asks each of them, periodically, for the four timestamps that separate the offset
 * between their clocks from the round trip that contaminates it:
 *
 * ```
 *   DO  ──clock_ping{id, t1}──▶  peer      t1: the DO's clock, at send
 *   DO  ◀─clock_pong{id,t1,t2,t3,clock}─  peer   t2/t3: the PEER's clock, at receive and at send
 *   DO   records t4 on receipt
 * ```
 *
 * The DO fuses the samples ({@link estimateSync}, minimum-delay filtered) and holds the resulting
 * {@link Sync} in its {@link SyncTable}. Every stamp that arrives afterwards is mapped onto the thread
 * clock at that boundary, with the correspondence's uncertainty attached — so downstream, everything is
 * on one clock and carries an honest error bar, and nothing further in the system has to know that
 * several clocks were ever involved.
 *
 * ── The honest limit ──────────────────────────────────────────────────────────────────────────────
 *
 * A Cloudflare Worker's `Date.now()` advances only across I/O boundaries (a Spectre mitigation), so the
 * hub's own readings are quantized at roughly the granularity of a socket event. Cross-peer sync is
 * therefore good to tens of milliseconds, not to microseconds, and {@link Sync.uncertainty} says so
 * rather than pretending otherwise. That is ample for pointing-and-speaking deixis (whose window is
 * 1.5 s) and is NOT enough for lip-sync-grade AV alignment — which is why the system is built so that
 * AV alignment never needs it: a host stamps its own microphone and its own camera off ONE clock, those
 * values share a {@link ClockRef}, and {@link mapTicks} returns them with zero uncertainty without ever
 * consulting a Sync.
 *
 * See `docs/architecture/platform/TIME.md`.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import {
  TB_MICROS,
  clockKey,
  estimateSync,
  invertSync,
  mapTicks,
  normalizeTimebase,
  rescale,
  type ClockDomain,
  type ClockRef,
  type Extent,
  type Sync,
  type SyncSample,
  type SyncTable,
  type Timebase,
} from "@commandagi/time";

// ─────────────────────────────────────────────────────────────────────────────
// Wire schemas
// ─────────────────────────────────────────────────────────────────────────────

/** `{num, den}` — seconds per tick, as positive integers. See {@link Timebase}. */
export const TimebaseSchema: z.ZodType<Timebase> = lazySchema(() => z.object({
  num: z.number().int().positive(),
  den: z.number().int().positive(),
}));

/** The clock domains, as a closed wire enum. See {@link ClockDomain}. */
export const ClockDomainSchema: z.ZodType<ClockDomain> = lazySchema(() => z.enum([
  "wall",
  "monotonic",
  "media",
  "sim",
  "musical",
]));

/** A clock's identity on the wire. `epoch` is what makes a reconnect a NEW clock. See {@link ClockRef}. */
export const ClockRefSchema: z.ZodType<ClockRef> = lazySchema(() => z.object({
  id: z.string().min(1).max(200),
  domain: ClockDomainSchema,
  epoch: z.string().min(1).max(120),
}));

/**
 * **The stamp that rides every media message.** A value's clock, its unit, the extent it covers, and its
 * position in its channel's sequence.
 *
 * `duration` of `0` is a POINT SAMPLE and is the honest stamp for a screen grab or a still: the producer
 * knows when it captured, and does not claim how long the capture stood for. Whether the last frame
 * holds until the next one is a consumer's declared policy, not a producer's silent one.
 */
export const StampSchema = lazySchema(() => z.object({
  /** Whose clock `start`/`duration` are on. */
  clock: ClockRefSchema,
  /** The unit `start`/`duration` are counted in — the source's OWN unit, never a normalized one. */
  timebase: TimebaseSchema,
  /** Inclusive start, in ticks of `timebase`, on `clock`. */
  start: z.number().int(),
  /** Exclusive length, in ticks. `0` = a point sample. */
  duration: z.number().int().nonnegative(),
  /**
   * Monotone per-channel counter, from 0, incremented once per published value.
   *
   * Independent of the clock ON PURPOSE. It survives a clock step, a resync and an unsynced peer, and it
   * is the only thing that can distinguish "nothing happened for 200 ms" from "200 ms of values were
   * dropped on the way here" when the times alone are consistent with both.
   */
  seq: z.number().int().nonnegative(),
}));
export type Stamp = z.infer<typeof StampSchema>;

/** A measured clock correspondence on the wire (persisted on the embodiment row, surfaced in diagnostics). */
export const SyncSchema: z.ZodType<Sync> = lazySchema(() => z.object({
  from: z.string(),
  to: z.string(),
  timebase: TimebaseSchema,
  offset: z.number(),
  skewPpm: z.number(),
  uncertainty: z.number().nonnegative(),
  measuredAt: z.number(),
  samples: z.number().int().nonnegative(),
}));

// ─────────────────────────────────────────────────────────────────────────────
// The exchange
// ─────────────────────────────────────────────────────────────────────────────

/**
 * **Clock-sync timestamps are always microseconds**, whatever timebase a peer's media stamps use.
 *
 * A per-exchange timebase would be one more thing that can disagree between four numbers whose whole
 * purpose is to be subtracted from each other. Media keeps its native unit — that is where exactness
 * matters and where a wrong unit would drift — while the correspondence between two clocks is measured
 * in one unit, everywhere, by rule.
 */
export const CLOCK_SYNC_TIMEBASE: Timebase = TB_MICROS;

/** How often the hub re-measures each peer. Frequent enough that a fitted skew stays fresh, cheap enough
 *  that it is invisible beside the frame traffic on the same socket. */
export const CLOCK_SYNC_INTERVAL_MS = 30_000;

/** Round trips a peer's estimate retains. Enough to fit a skew over ~5 minutes at the interval above. */
export const CLOCK_SYNC_WINDOW = 12;

/** A rapid burst of exchanges on first connect, so a peer is usable before the slow cadence has run. */
export const CLOCK_SYNC_BURST = 4;
/** Spacing of the initial burst. Short, but not so short that all four share one queueing episode. */
export const CLOCK_SYNC_BURST_MS = 250;

/** Hub → peer: "what does your clock say?". `t1` is the hub's clock at send, in µs. */
export const ClockPingSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(64),
  t1: z.number(),
}));
export type ClockPing = z.infer<typeof ClockPingSchema>;

/** Peer → hub: the two readings from the peer's side, plus the `t1` it was asked with, plus who it is. */
export const ClockPongSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(64),
  /** Echo of the ping's `t1`, so the hub stays stateless across the exchange. */
  t1: z.number(),
  /** The PEER's clock when the ping arrived, in µs. */
  t2: z.number(),
  /** The PEER's clock when this reply was sent, in µs. */
  t3: z.number(),
  /** The peer's clock identity — how the hub learns its epoch, and notices when it changes. */
  clock: ClockRefSchema,
}));
export type ClockPong = z.infer<typeof ClockPongSchema>;

/**
 * The hub's side of the exchange for ONE peer: hold the recent round trips, produce the correspondence.
 *
 * Deliberately tiny and serializable — a Durable Object keeps one of these per connected peer and must
 * be able to hibernate with them. `samples` is a bounded ring; nothing else is retained.
 */
export class ClockSyncSession {
  private samples: SyncSample[] = [];
  private clock: ClockRef | null = null;

  constructor(
    /** The hub's clock — the target every peer is mapped onto. */
    readonly hub: ClockRef,
    /** Restore a hibernated session's ring. */
    initial: { samples?: SyncSample[]; clock?: ClockRef | null } = {},
  ) {
    this.samples = initial.samples ? [...initial.samples].slice(-CLOCK_SYNC_WINDOW) : [];
    this.clock = initial.clock ?? null;
  }

  /** The peer's clock as last reported, or null before the first pong. */
  peerClock(): ClockRef | null {
    return this.clock;
  }

  /** The ring, for hibernation. */
  state(): { samples: SyncSample[]; clock: ClockRef | null } {
    return { samples: [...this.samples], clock: this.clock };
  }

  /**
   * Record one completed round trip. `t4` is the hub's clock at receipt, in µs.
   *
   * A pong whose `clock.epoch` differs from the last one **discards every prior sample**. That is the
   * whole point of an epoch: the peer reset, reconnected or forked, so its old timeline and its new one
   * share a name and nothing else, and fusing measurements across the boundary would produce a
   * correspondence to a clock that no longer exists.
   */
  record(pong: ClockPong, t4: number): void {
    if (this.clock && (this.clock.id !== pong.clock.id || this.clock.epoch !== pong.clock.epoch)) {
      this.samples = [];
    }
    this.clock = pong.clock;
    this.samples.push({ t1: pong.t1, t2: pong.t2, t3: pong.t3, t4 });
    if (this.samples.length > CLOCK_SYNC_WINDOW) this.samples.shift();
  }

  /** How many round trips have been fused so far. */
  count(): number {
    return this.samples.length;
  }

  /**
   * The correspondence PEER → HUB, or null before the first completed round trip.
   *
   * The exchange runs hub-asks / peer-answers, so the raw estimate is hub → peer; this returns its
   * inverse, because every consumer wants "put this peer's stamp on the thread clock" and inverting once
   * here beats inverting at every call site.
   */
  sync(): Sync | null {
    if (!this.clock || this.samples.length === 0) return null;
    const hubToPeer = estimateSync(
      clockKey(this.hub),
      clockKey(this.clock),
      CLOCK_SYNC_TIMEBASE,
      this.samples,
    );
    // Through `invertSync` rather than by hand. Negating the offset and the skew is the obvious part;
    // REBASING `measuredAt` onto the new target clock is the part hand-inversion forgets, and getting it
    // wrong makes every age — and therefore every widened uncertainty — measured against an instant on
    // the wrong clock.
    return invertSync(hubToPeer);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Producing stamps — the host/browser side
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A producer's clock: one monotonic reading source, one epoch, and a per-channel sequence counter.
 *
 * **One of these per host, not one per channel.** That is the whole reason intra-embodiment alignment is
 * exact: a laptop's microphone and its camera are stamped from the same `StampSource`, so their values
 * carry the same {@link ClockRef} and can be compared directly, with no correspondence and no error bar.
 * Handing each capture path its own clock would push the tightest alignment in the system through the
 * loosest mechanism in it.
 *
 * `now()` is injected because every platform names its monotonic clock differently (`performance.now()`
 * in a browser, `process.hrtime.bigint()` in Node, `CLOCK_MONOTONIC` under Python, `AudioContext
 * .currentTime` for a capture graph). What it must guarantee is only that it advances and never steps.
 */
export class StampSource {
  private readonly seqs = new Map<string, number>();
  /** Per-channel "where the previous dense value ended", so {@link stampContinuing} tiles by construction. */
  private readonly dense = new Map<string, number>();

  constructor(
    readonly clock: ClockRef,
    /** Monotonic microseconds. Origin arbitrary; `clock.epoch` is what names that origin. */
    private readonly nowMicros: () => number,
  ) {}

  /** The current reading, in µs on this source's clock — what a clock-pong reports. */
  now(): number {
    return Math.round(this.nowMicros());
  }

  /**
   * Mint the stamp for one published value on `channelId`.
   *
   * `extent` is in `timebase` ticks and is the producer's own account of what the payload covers: 48
   * samples at `1/48000`, two frames at `1001/30000`, or a point sample (`duration: 0`) for a still. A
   * producer that genuinely does not know its own frame interval must say `0` rather than invent one —
   * an invented duration is a claim about coverage that a consumer will act on.
   */
  stamp(channelId: string, timebase: Timebase, extent: Extent): Stamp {
    const seq = this.seqs.get(channelId) ?? 0;
    this.seqs.set(channelId, seq + 1);
    return {
      clock: this.clock,
      timebase: normalizeTimebase(timebase),
      start: extent.start,
      duration: extent.duration,
      seq,
    };
  }

  /**
   * Mint a stamp for a POINT SAMPLE captured at the current instant — the common case for a screen
   * grab, a still camera frame, or a structure snapshot, whose stamp is in microseconds because the
   * capture path has no finer unit of its own.
   */
  stampNow(channelId: string): Stamp {
    return this.stamp(channelId, CLOCK_SYNC_TIMEBASE, { start: this.now(), duration: 0 });
  }

  /**
   * Mint a stamp for a value that CONTINUES a dense channel: it starts exactly where the previous value
   * on this channel ended, so the train tiles by construction and any hole is a hole the producer
   * actually dropped rather than one its stamping introduced.
   */
  stampContinuing(
    channelId: string,
    timebase: Timebase,
    duration: number,
    startIfFirst: number,
  ): Stamp {
    const prev = this.dense.get(channelId);
    const start = prev !== undefined ? prev : startIfFirst;
    this.dense.set(channelId, start + duration);
    return this.stamp(channelId, timebase, { start, duration });
  }
}

/**
 * A peer's side of the exchange: answer a ping with the two readings from this side.
 *
 * There is no state and no estimate here. The peer does not need to know its own offset — the hub holds
 * every correspondence, because the hub is the one place that has to put every stamp on one clock.
 */
export function answerClockPing(ping: ClockPing, source: StampSource): ClockPong {
  // Two readings, not one: the interval between them is the peer's own processing time, and subtracting
  // it is what leaves the round trip measuring the NETWORK rather than the peer's event loop.
  const t2 = source.now();
  const t3 = source.now();
  return { id: ping.id, t1: ping.t1, t2, t3, clock: source.clock };
}

// ─────────────────────────────────────────────────────────────────────────────
// Consuming stamps — the hub side
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A stamp mapped onto the hub's clock, with the doubt the mapping introduced — the wire form.
 *
 * Where a message carries `HubTime | null`, **`null` means UNPLACEABLE**: the value arrived from a clock
 * that has not completed a round trip, so the hub genuinely does not know when it happened. That is a
 * third state, not a missing field, and it exists because the alternative — substituting the receive
 * time — is the defect this whole plane was built to remove. A consumer that needs a time must refuse on
 * `null`; it must never fill one in.
 */
export const HubTimeSchema = lazySchema(() => z.object({
  start: z.number().int(),
  duration: z.number().int().nonnegative(),
  uncertainty: z.number().nonnegative(),
  seq: z.number().int().nonnegative(),
  sourceClock: ClockRefSchema,
}));

/** A stamp mapped onto the hub's clock, with the doubt the mapping introduced. */
export interface HubTime {
  /** Inclusive start, in µs on the hub clock. */
  start: number;
  /** Exclusive length, in µs. `0` for a point sample. */
  duration: number;
  /** Half-width of the interval `start` is claimed within, in µs. `0` when the stamp was already on the
   *  hub clock (nothing to map) — never `0` for a mapped one. */
  uncertainty: number;
  /** The producer's sequence number, carried through untouched. */
  seq: number;
  /** The producer's own clock, kept so a consumer can still group values by their true source. */
  sourceClock: ClockRef;
}

/** A gap in a channel's sequence — values the producer sent and the hub never saw. */
export interface SequenceGap {
  channel: string;
  /** The last sequence number received before the gap. */
  after: number;
  /** The sequence number that actually arrived. */
  got: number;
  /** How many values are missing. */
  missing: number;
}

/**
 * Per-channel sequence tracking — the "did anything get lost?" half of the stamp, kept separate from the
 * clock half because it answers a question no timestamp can.
 *
 * A restart is detected rather than assumed: a sequence that jumps BACKWARDS means the producer restarted
 * its counter (a new epoch it may not have announced), which is reported as such and resets the tracker
 * instead of being reported as a gap of minus-a-million.
 */
export class SequenceTracker {
  private readonly last = new Map<string, number>();

  /** Record a stamp's sequence on a channel. Returns a gap when values were skipped, else null. */
  observe(channel: string, seq: number): SequenceGap | null {
    const prev = this.last.get(channel);
    this.last.set(channel, seq);
    if (prev === undefined) return null;
    if (seq <= prev) return null; // a restart or a duplicate — not a loss
    const missing = seq - prev - 1;
    return missing > 0 ? { channel, after: prev, got: seq, missing } : null;
  }

  /** Forget a channel (its embodiment detached, or its producer announced a new epoch). */
  reset(channel: string): void {
    this.last.delete(channel);
  }
}

/**
 * Put a stamp on the hub's clock.
 *
 * This is the ONE boundary where a foreign clock becomes the thread clock, and therefore the one place
 * the uncertainty is charged. Everything downstream of it — recording, the deixis join, the watermark,
 * every trigger — reads a single clock and an explicit error bar, and none of them has to re-derive
 * either. Throws {@link MissingSyncError} when the peer has never completed a round trip: a stamp from
 * an unmeasured clock is not "probably about now", it is unplaceable, and the caller must decide loudly.
 */
export function stampToHubTime(
  stamp: Stamp,
  hub: ClockRef,
  syncs: SyncTable,
  opts: { nowMicros?: number; context?: string } = {},
): HubTime {
  const context = opts.context ?? "stampToHubTime";
  const start = mapTicks(
    stamp.start,
    stamp.clock,
    stamp.timebase,
    hub,
    CLOCK_SYNC_TIMEBASE,
    syncs,
    {
      nowTicks: opts.nowMicros,
      context,
      rounding: "floor",
    },
  );
  const end = mapTicks(
    stamp.start + stamp.duration,
    stamp.clock,
    stamp.timebase,
    hub,
    CLOCK_SYNC_TIMEBASE,
    syncs,
    {
      nowTicks: opts.nowMicros,
      context,
      rounding: "ceil",
    },
  );
  return {
    start: start.count,
    duration: Math.max(0, end.count - start.count),
    uncertainty: Math.max(start.uncertainty, end.uncertainty),
    seq: stamp.seq,
    sourceClock: stamp.clock,
  };
}

/** Milliseconds from hub microseconds — for the many D1 columns and UI surfaces that speak `Date.now()`. */
export function hubMicrosToMillis(micros: number): number {
  return rescale(Math.round(micros), CLOCK_SYNC_TIMEBASE, { num: 1, den: 1_000 }, "floor");
}

/** Hub microseconds from a `Date.now()` millisecond reading. */
export function millisToHubMicros(millis: number): number {
  return rescale(Math.round(millis), { num: 1, den: 1_000 }, CLOCK_SYNC_TIMEBASE, "exact");
}
