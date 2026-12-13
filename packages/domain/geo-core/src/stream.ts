/**
 * **THE RECORDED SOURCE STREAM — a source's `.jsonl` integral, its `.latest.json` tail, and the
 * one derivation both of them are read through.**
 *
 * `source.ts` already said every source is a channel with an integral and a tail, and
 * {@link sourceStreamPaths} already derived the two addresses. What it did not say is what a FRAME
 * is, and without that the sentence was an address with nothing at it: the worldview poller kept a
 * cache shaped however its own module felt like shaping it, the live map read that cache, and
 * nothing else could read anything. This module is the missing half.
 *
 * ## The tail IS the last line of the integral
 *
 * Not "a summary of it", not "a parallel cache kept in step with it" — the same bytes, produced by
 * the same {@link encodeSourceFrame}, so the two cannot disagree by construction rather than by
 * discipline. That is the property the whole design turns on, and it is the geo instance of a
 * failure this program has met before: *the tape is honest and nobody is shown it.* A live surface
 * that fetched its own copy and a recorder that fetched another would be two readers of one source
 * that can differ, and the difference would be invisible — the map would look right.
 *
 * So: **one frame per upstream ATTEMPT**, appended to the integral and written to the tail as the
 * identical line. A live read is `decodeSourceFrame(tail)`. A replay is
 * `decodeIntegral(history)`. The live path and the replay path run the same
 * {@link sourceFrameRuntime}, so what the map showed at 12:04 is what a replay of 12:04 shows.
 *
 * ## A failed attempt is RECORDED, and the carry-forward is recorded WITH it
 *
 * "A failed poll never deletes what we have" is a real rule — dropping the frames turns a transient
 * 502 into *there are no fires*. But a frame that quietly restates yesterday's observations with
 * today's timestamp is a lie in the history, and a replay of it would be a lie about what we knew.
 *
 * So a failed attempt writes a frame that says so: `error` is the fault verbatim, the observations
 * are the ones being carried, and {@link SourceFrame.carriedFromRecordedAt} names the frame they
 * were actually read on. {@link assertSourceFrame} refuses the two dishonest shapes — a carry with
 * no error, and a failed attempt holding observations it does not admit are carried.
 * {@link sourceFrameRuntime} then reads `lastObservedAt` off the CARRY time, so a source failing for
 * an hour ages exactly as it should while its last good data stays drawable.
 *
 * ## What this module is not
 *
 * It is not a store. There is no `fetch`, no clock, no KV and no R2 here; a caller supplies the
 * bytes and the caller decides where they live. {@link integralSegmentKey} exists because the two
 * object stores this platform has (KV, R2) are both append-hostile — the honest representation of an
 * append-only file over an immutable-object store is one immutable object per record, ordered by a
 * key that sorts chronologically — and getting that key spelling wrong in two places is exactly the
 * drift `sourceStreamPaths` was written to prevent.
 */

import type { GeoObservation } from "./observation.js";
import { parseGeoObservation } from "./observation.js";
import type { SourceRuntime } from "./availability.js";

// ─── The frame ───────────────────────────────────────────────────────────────

/**
 * ONE ATTEMPT TO READ A SOURCE, as it is recorded.
 *
 * A frame is not "the current state of the layer". It is what one reader learned on one attempt, at
 * a stated time, under a stated normalization — which is what makes a sequence of them replayable
 * into the sequence of states a surface actually showed.
 */
export interface SourceFrame {
  /** The {@link "./source".GeoSource} id this frame belongs to. */
  readonly sourceId: string;
  /** The reader's own clock when the attempt completed. Orders the integral. */
  readonly recordedAt: number;
  /**
   * Which adapter version normalized these observations. Required for the same reason
   * `ObservationProvenance.normalizationVersion` is: without it a re-normalized history is
   * indistinguishable from the original — and here it is the FRAME's claim, so a frame recorded
   * under an old adapter stays legible after the adapter changes.
   */
  readonly normalizationVersion: string;
  readonly observations: readonly GeoObservation[];
  /** What the adapter could not do. Carried so a replay reproduces the degradations too. */
  readonly warnings: readonly string[];
  /** The upstream's own "state of the world as of" stamp, when it publishes one. */
  readonly generatedAt?: number;
  /** Digest of the raw body these observations were normalized from. */
  readonly rawDigest?: string;
  /** What went wrong on THIS attempt, verbatim. Present ⟹ nothing new was read. */
  readonly error?: string;
  /**
   * The `recordedAt` of the frame these observations were actually read on.
   *
   * Present exactly when a failed attempt is carrying forward the last good data. It is what keeps
   * the carry honest: the observations are drawable, and every age computed from them is computed
   * from when they were READ rather than from when this attempt failed.
   */
  readonly carriedFromRecordedAt?: number;
  /**
   * Whether the reader held this source's credential at the moment of the attempt.
   *
   * An environment fact rather than a fact about the data — and it is RECORDED because it is what
   * the reader knew, and because without it a replay cannot reproduce the availability the surface
   * showed. `undefined` is a third case with its own meaning (`SourceRuntime.credentialPresent`:
   * "the caller did not check"), so it is carried through rather than defaulted to `false`.
   */
  readonly credentialPresent?: boolean;
  /**
   * Whether the reader was acting for an ACCOUNT at the moment of the attempt.
   *
   * The same argument as `credentialPresent`, one rank down: an account-scoped source read with no
   * account produces nothing, and a replay that could not tell that apart from "there was nothing
   * there" would reconstruct the wrong picture. Three-valued for the same reason — `undefined` is
   * "the caller did not check".
   */
  readonly accountPresent?: boolean;
}

/** Thrown when a frame, a line, or an integral is not a thing this module can read. */
export class SourceStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceStreamError";
  }
}

/** The largest `recordedAt` {@link integralSegmentKey} can zero-pad without losing its ordering. */
export const MAX_RECORDED_AT = 10 ** 15 - 1;

function reqString(v: unknown, path: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new SourceStreamError(`${path} must be a non-empty string, got ${typeof v}`);
  }
  return v;
}

function reqTime(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_RECORDED_AT) {
    throw new SourceStreamError(
      `${path} must be an integer epoch-millisecond in [0, ${MAX_RECORDED_AT}], got ${JSON.stringify(v)}`,
    );
  }
  return v;
}

/**
 * THROW unless this is a well-formed frame, naming the field.
 *
 * The two structural refusals are the module's content rather than its plumbing:
 *
 *  - **a carry with no error** — a frame that says its observations came from an earlier attempt
 *    without saying that this attempt failed is claiming a fetch it did not make;
 *  - **a failed attempt holding observations it does not declare as carried** — which is the exact
 *    shape of "restate the old data with a fresh timestamp", the thing that makes a stale layer
 *    indistinguishable from a live one.
 *
 * Every observation is validated by `parseGeoObservation`, because a frame off a store was written
 * by some earlier deploy's adapter and is untrusted for the same reason a tail frame was.
 */
export function assertSourceFrame(u: unknown): asserts u is SourceFrame {
  if (typeof u !== "object" || u === null) {
    throw new SourceStreamError(`frame must be an object, got ${u === null ? "null" : typeof u}`);
  }
  const f = u as Record<string, unknown>;
  reqString(f.sourceId, "frame.sourceId");
  reqTime(f.recordedAt, "frame.recordedAt");
  reqString(f.normalizationVersion, "frame.normalizationVersion");
  if (!Array.isArray(f.observations)) {
    throw new SourceStreamError("frame.observations must be an array");
  }
  for (const o of f.observations) parseGeoObservation(o);
  if (!Array.isArray(f.warnings) || f.warnings.some((w) => typeof w !== "string")) {
    throw new SourceStreamError("frame.warnings must be an array of strings");
  }
  if (f.generatedAt !== undefined) reqTime(f.generatedAt, "frame.generatedAt");
  if (f.rawDigest !== undefined) reqString(f.rawDigest, "frame.rawDigest");
  if (f.error !== undefined) reqString(f.error, "frame.error");
  if (f.credentialPresent !== undefined && typeof f.credentialPresent !== "boolean") {
    throw new SourceStreamError("frame.credentialPresent must be a boolean when present");
  }
  if (f.accountPresent !== undefined && typeof f.accountPresent !== "boolean") {
    throw new SourceStreamError("frame.accountPresent must be a boolean when present");
  }
  if (f.carriedFromRecordedAt !== undefined) {
    const carried = reqTime(f.carriedFromRecordedAt, "frame.carriedFromRecordedAt");
    if (f.error === undefined) {
      throw new SourceStreamError(
        "frame.carriedFromRecordedAt is set but frame.error is not: a frame may only carry observations " +
          "forward when it is admitting that this attempt failed, otherwise it is claiming a fetch it did not make",
      );
    }
    if (carried > (f.recordedAt as number)) {
      throw new SourceStreamError(
        `frame.carriedFromRecordedAt (${carried}) is after frame.recordedAt (${String(f.recordedAt)}): ` +
          "observations cannot have been read on a later attempt than the one carrying them",
      );
    }
  } else if (f.error !== undefined && (f.observations as unknown[]).length > 0) {
    throw new SourceStreamError(
      "frame declares an error and carries observations without a carriedFromRecordedAt: a failed attempt " +
        "read nothing, so observations in it are carried from an earlier frame and must say which one — " +
        "restating old data under a fresh recordedAt is what makes a stale layer look live",
    );
  }
}

// ─── The one derivation ──────────────────────────────────────────────────────

/**
 * A FRAME'S HEALTH — the single place a `SourceRuntime` is derived from recorded bytes.
 *
 * Single is the whole point. Before this existed the worldview poller built a runtime inline in two
 * places, on two subtly different rules, and the replay path did not exist to disagree with either.
 * A surface and a replay that grade the same frame differently is a map that cannot be audited.
 *
 * `lastObservedAt` is WHEN THE DATA WAS READ, never when the reader last ran:
 *
 * | frame | `lastObservedAt` |
 * | --- | --- |
 * | succeeded | the upstream's `generatedAt`, else this attempt's `recordedAt` |
 * | failed, carrying forward | the upstream's `generatedAt` for the carried data, else the carry's own `recordedAt` |
 * | failed, carrying nothing | **absent** — nothing has ever arrived, which `sourceHealth` grades `unknown` rather than `stale` |
 *
 * The middle row is the one that matters: a source failing for an hour must age by an hour, and it
 * only does so if the carried data reports the time it was actually read.
 */
export function sourceFrameRuntime(f: SourceFrame): SourceRuntime {
  const observedAt =
    f.error === undefined
      ? (f.generatedAt ?? f.recordedAt)
      : f.carriedFromRecordedAt !== undefined
        ? (f.generatedAt ?? f.carriedFromRecordedAt)
        : undefined;
  return {
    lastAttemptAt: f.recordedAt,
    ...(observedAt !== undefined ? { lastObservedAt: observedAt } : {}),
    ...(f.error !== undefined ? { lastError: f.error } : {}),
    ...(f.credentialPresent !== undefined ? { credentialPresent: f.credentialPresent } : {}),
    ...(f.accountPresent !== undefined ? { accountPresent: f.accountPresent } : {}),
  };
}

/**
 * The frame a FAILED attempt should record, given the frame before it.
 *
 * Here rather than in the poller so that the carry rule has one implementation and a replay is
 * reading a history built by a rule it can state. `previous` absent (or itself carrying nothing)
 * produces a frame with no observations — the honest record of a source that has never answered.
 */
export function carryForward(
  previous: SourceFrame | null,
  next: {
    readonly sourceId: string;
    readonly recordedAt: number;
    readonly normalizationVersion: string;
    readonly error: string;
    readonly credentialPresent?: boolean;
    readonly accountPresent?: boolean;
  },
): SourceFrame {
  const carriedFrom =
    previous === null ? undefined : (previous.carriedFromRecordedAt ?? previous.recordedAt);
  const observations = previous?.observations ?? [];
  if (carriedFrom === undefined || observations.length === 0) {
    return { ...next, observations: [], warnings: [] };
  }
  return {
    ...next,
    observations,
    warnings: previous?.warnings ?? [],
    ...(previous?.generatedAt !== undefined ? { generatedAt: previous.generatedAt } : {}),
    ...(previous?.rawDigest !== undefined ? { rawDigest: previous.rawDigest } : {}),
    carriedFromRecordedAt: carriedFrom,
  };
}

// ─── The codec ───────────────────────────────────────────────────────────────

/** The keys a frame serializes, in the order the line writes them. Sorted, so bytes are canonical. */
const FRAME_KEYS = [
  "accountPresent",
  "carriedFromRecordedAt",
  "credentialPresent",
  "error",
  "generatedAt",
  "normalizationVersion",
  "observations",
  "rawDigest",
  "recordedAt",
  "sourceId",
  "warnings",
] as const;

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) {
      if (src[k] !== undefined) out[k] = sortKeys(src[k]);
    }
    return out;
  }
  return v;
}

/**
 * ONE FRAME, ONE LINE — canonical bytes.
 *
 * Keys sorted and `undefined` omitted, the same construction `canonicalObservation` and
 * `canonicalMarketEvent` use, and for a reason that is operational here rather than aesthetic: the
 * tail and the integral's last record must be BYTE-identical, so that "did the live surface and the
 * recording see the same thing" is answerable by string comparison rather than by a deep walk that
 * quietly ignores key order.
 *
 * `JSON.stringify` escapes every newline it emits, so a line can never contain one; the assertion
 * below is not defensive decoration but the guard that would catch a future encoder that stopped
 * going through `JSON.stringify`, since a frame with an embedded newline splits into two records
 * that both parse and neither is what was written.
 */
export function encodeSourceFrame(f: SourceFrame): string {
  assertSourceFrame(f);
  const ordered: Record<string, unknown> = {};
  for (const k of FRAME_KEYS) {
    const v = (f as unknown as Record<string, unknown>)[k];
    if (v !== undefined) ordered[k] = sortKeys(v);
  }
  const line = JSON.stringify(ordered);
  if (line.includes("\n")) {
    throw new SourceStreamError("encodeSourceFrame produced a line containing a newline");
  }
  return line;
}

/** One line back into a frame, or THROW naming the field. */
export function decodeSourceFrame(line: string): SourceFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    throw new SourceStreamError(
      `frame line is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  assertSourceFrame(parsed);
  return parsed;
}

// ─── The integral ────────────────────────────────────────────────────────────

/** The `.jsonl` bytes for a run of frames, in order. Newline-separated, no trailing newline. */
export function encodeIntegral(frames: readonly SourceFrame[]): string {
  return frames.map(encodeSourceFrame).join("\n");
}

/**
 * READ A RECORDED HISTORY BACK, or THROW.
 *
 * Three assertions, and each names a way a history can be wrong in a manner nothing downstream would
 * notice:
 *
 *  - **one source per channel.** A frame from another source in this integral means two writers are
 *    sharing an address, and a replay would interleave two worlds into one.
 *  - **non-decreasing `recordedAt`.** Segments are ordered by their key, so an out-of-order integral
 *    means the key spelling and the frame disagree — after which "the last line" and "the newest
 *    frame" are different frames, and the tail is the wrong one.
 *  - **blank lines are refused**, rather than skipped. A skipped line is a dropped attempt, and a
 *    dropped attempt is invisible in the reconstruction.
 *
 * Equal `recordedAt` is allowed: two attempts inside one millisecond are possible and a strict
 * increase would make the reader reject a history that is merely fast.
 */
export function decodeIntegral(text: string): SourceFrame[] {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  const frames: SourceFrame[] = [];
  let previous: SourceFrame | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length === 0) {
      throw new SourceStreamError(
        `integral line ${i + 1} is empty: a blank line is a dropped attempt, and a dropped attempt is ` +
          "invisible in a reconstruction",
      );
    }
    const frame = decodeSourceFrame(line);
    if (previous !== null) {
      if (frame.sourceId !== previous.sourceId) {
        throw new SourceStreamError(
          `integral mixes sources: line ${i + 1} is ${JSON.stringify(frame.sourceId)} after ` +
            `${JSON.stringify(previous.sourceId)} — two writers are sharing one channel address`,
        );
      }
      if (frame.recordedAt < previous.recordedAt) {
        throw new SourceStreamError(
          `integral is out of order: line ${i + 1} recordedAt ${frame.recordedAt} precedes ` +
            `${previous.recordedAt} — the last line is then not the newest frame, and the tail derived ` +
            "from it would be the wrong one",
        );
      }
    }
    frames.push(frame);
    previous = frame;
  }
  return frames;
}

/**
 * THE TAIL — the last frame of a recorded history, as the identical line the integral holds.
 *
 * This is the function that makes "the tail is the last line of the integral" a fact rather than a
 * convention: a writer calls it to produce the tail bytes it stores, and a reader compares them.
 */
export function tailLineOf(frames: readonly SourceFrame[]): string | null {
  const last = frames[frames.length - 1];
  return last === undefined ? null : encodeSourceFrame(last);
}

// ─── Addressing one record in an append-hostile store ────────────────────────

/**
 * The number of digits {@link integralSegmentKey} zero-pads `recordedAt` to.
 *
 * Fifteen, so lexicographic order over the keys IS chronological order for every epoch-millisecond
 * this platform will ever see (the 14th digit turns over in the year 5138). Ordering by string is
 * the only ordering an object store's `list` gives, so getting this wrong does not produce an error
 * — it produces a history that replays in the wrong order, which `decodeIntegral` then rejects.
 */
export const SEGMENT_TIME_DIGITS = 15;

/** FNV-1a over the line. A tiebreak and a dedupe key, not a cryptographic digest, and named so. */
function lineTiebreak(line: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * WHERE ONE FRAME LIVES when the integral is stored as immutable objects.
 *
 * KV and R2 both refuse to append, so an append-only file over either is one immutable object per
 * record under the integral's own path, and the concatenation of those objects IN KEY ORDER is the
 * `.jsonl`. Read-modify-writing a single object instead would be a lost-update race between two
 * pollers with no way to detect that a frame vanished.
 *
 * The tiebreak makes a re-recorded identical frame land on the same key, so a retry is idempotent
 * rather than a duplicate record — and makes two genuinely different frames inside one millisecond
 * two records rather than one overwriting the other.
 */
export function integralSegmentKey(integralPath: string, frame: SourceFrame): string {
  if (!integralPath || integralPath.endsWith("/")) {
    throw new SourceStreamError(
      `integralSegmentKey: integralPath must be a non-empty path with no trailing slash (got ${JSON.stringify(integralPath)})`,
    );
  }
  const line = encodeSourceFrame(frame);
  const at = String(frame.recordedAt).padStart(SEGMENT_TIME_DIGITS, "0");
  return `${integralPath}/${at}-${lineTiebreak(line)}`;
}

/** The prefix every segment of one integral shares — what a store's `list` is called with. */
export function integralSegmentPrefix(integralPath: string): string {
  if (!integralPath || integralPath.endsWith("/")) {
    throw new SourceStreamError(
      `integralSegmentPrefix: integralPath must be a non-empty path with no trailing slash (got ${JSON.stringify(integralPath)})`,
    );
  }
  return `${integralPath}/`;
}
