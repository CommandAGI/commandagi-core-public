// THE TEMPORAL PORT VOCABULARY — how a wire says what kind of time it carries.
//
// `PortType` is an open string tag the substrate treats as opaque (graph/types.ts). This file gives the
// TEMPORAL region of that space a shape, so three questions a consumer must answer before touching a
// value are answerable from the port alone:
//
//   1. Does this wire carry values that know WHEN they are?           → isTemporalPortType
//   2. Do those values TILE their span, or merely sample it?          → densityOfPortType
//   3. What are they counting in?                                     → timebaseHintOfPortType
//
// Question 2 is the one that earns this file. Density is not decoration: a DENSE train may be
// concatenated, resampled and played, because consecutive extents tile without gap or overlap; a SPARSE
// train may only be joined nearest-at-or-before, because between two of its values nothing is known.
// Resampling a sparse train produces numbers indistinguishable from measurements. Encoding that in the
// port type means a `connect` can refuse the wiring, instead of the refusal arriving as a subtly wrong
// render three nodes later.
//
// The encoding is a structured string so it stays a plain `PortType` and needs no substrate change:
//
//     timed<dense,audio,1/48000>
//     timed<sparse,structure>
//     timed<dense,frames,1001/30000>
//
// Anything starting `timed<` is temporal. Everything else is not, which is what makes
// `isTemporalPortType` a total function rather than a list of known names.
import {
  formatTimebase,
  normalizeTimebase,
  type Density,
  type Timebase,
} from "@commandagi/time";
import type { PortType } from "../graph/types.js";

/** The prefix that marks a port type as temporal. */
export const TIMED_PREFIX = "timed<";

/** The parts of a temporal port type. */
export interface TemporalPort {
  /** Whether values on this wire tile their span or sample it. */
  density: Density;
  /**
   * What the payload IS — `frames`, `audio`, `midi`, `structure`, `interaction`, `text`, … Open, because
   * a domain may carry anything; the substrate only ever compares two of these for equality.
   */
  payload: string;
  /** The unit, when the wire commits to one. Absent means "whatever the train declares". */
  timebase?: Timebase;
}

/**
 * Build a temporal port type.
 *
 * Committing to a `timebase` is optional and usually wrong for a general-purpose port: a video track
 * carries whatever rate its clips have, and pinning the port would force a resample the document never
 * asked for. Pin it only where the op genuinely requires one — a 48 kHz synth input, a fixed-rate encoder.
 */
export function timedPort(density: Density, payload: string, timebase?: Timebase): PortType {
  const tb = timebase ? `,${formatTimebase(normalizeTimebase(timebase))}` : "";
  return `${TIMED_PREFIX}${density},${payload}${tb}>`;
}

/**
 * The PRE-`timed<>` spellings of temporal wires, still in use where a domain has not migrated.
 *
 * Without these the invariant check would be vacuous on exactly the registries it exists to police: it
 * would look for `timed<...>` on numbered ports, find none because the domains still say `"clip"` or
 * `"frames"`, and report a clean bill of health for a defect it never examined. A guard whose blind
 * spot is untested is worse than no guard, because a green tick that means "not examined" is now being
 * relied on (docs/ops/ENGINEERING_LESSONS.md).
 *
 * `"media"` is deliberately ABSENT. A `media` wire is a finished work with an extent of its OWN and no
 * position in anything — it does not know when it is relative to a timeline, so numbering a set of them
 * states an order nothing else could. That is the one legitimate ordering of media-ish values.
 */
export const LEGACY_TEMPORAL_TAGS: ReadonlySet<string> = new Set([
  "clip",
  "frames",
  "audio",
  "midi",
]);

/** Is this port type temporal — i.e. do its values know when they are? */
export function isTemporalPortType(type: PortType): boolean {
  if (typeof type !== "string") return false;
  if (type.startsWith(TIMED_PREFIX) && type.endsWith(">")) return true;
  return LEGACY_TEMPORAL_TAGS.has(type);
}

/** Parse a temporal port type, or null when it is not one. Never throws — a foreign tag is just not ours. */
export function parseTemporalPort(type: PortType): TemporalPort | null {
  // Only the STRUCTURED spelling parses. A legacy tag (`"clip"`, `"frames"`, …) is temporal — the
  // invariant must see it — but it states neither a density nor a unit, and manufacturing one here
  // would be an invented fact about a wire whose author never declared it.
  if (typeof type !== "string" || !type.startsWith(TIMED_PREFIX) || !type.endsWith(">"))
    return null;
  const body = type.slice(TIMED_PREFIX.length, -1);
  const parts = body.split(",");
  const density = parts[0];
  const payload = parts[1];
  if ((density !== "dense" && density !== "sparse") || !payload) return null;
  const tbPart = parts[2];
  let timebase: Timebase | undefined;
  if (tbPart) {
    const parts2 = tbPart.split("/");
    const num = Number(parts2[0]);
    const den = Number(parts2[1]);
    if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0)
      return null;
    timebase = { num, den };
  }
  return { density, payload, ...(timebase ? { timebase } : {}) };
}

/** The density a port commits to, or null when the port is not temporal. */
export function densityOfPortType(type: PortType): Density | null {
  return parseTemporalPort(type)?.density ?? null;
}

/** The unit a port pins, or null when it pins none (or is not temporal). */
export function timebaseHintOfPortType(type: PortType): Timebase | null {
  return parseTemporalPort(type)?.timebase ?? null;
}

/**
 * May a wire of type `from` plug into an input of type `to`?
 *
 * Three rules, and the second is the one worth reading:
 *   • a non-temporal pair is not this module's business — say yes and let the domain decide;
 *   • DENSE may feed SPARSE, never the reverse. A dense train satisfies every promise a sparse consumer
 *     makes; a sparse train fed to a dense consumer is a hole about to be interpolated over. This is the
 *     asymmetry the whole density axis exists for, and it is the reason `time.resample` refuses a sparse
 *     input rather than quietly filling it;
 *   • payloads must match exactly. Frames are not audio, and the substrate has no business guessing a
 *     conversion.
 * A pinned timebase must match too, when both ends pin one.
 */
export function temporalPortsCompatible(from: PortType, to: PortType): boolean {
  const a = parseTemporalPort(from);
  const b = parseTemporalPort(to);
  if (!a || !b) return !a && !b; // one temporal, one not ⇒ incompatible; neither ⇒ not our call
  if (a.payload !== b.payload) return false;
  if (b.density === "dense" && a.density !== "dense") return false;
  if (a.timebase && b.timebase) {
    const x = normalizeTimebase(a.timebase);
    const y = normalizeTimebase(b.timebase);
    if (x.num !== y.num || x.den !== y.den) return false;
  }
  return true;
}

/** Why a connection was refused, in a sentence a UI can show. Empty when it is allowed. */
export function temporalPortMismatch(from: PortType, to: PortType): string {
  if (temporalPortsCompatible(from, to)) return "";
  const a = parseTemporalPort(from);
  const b = parseTemporalPort(to);
  if (!a || !b) return `"${from}" and "${to}" are not both temporal wires.`;
  if (a.payload !== b.payload) return `a "${a.payload}" wire cannot feed a "${b.payload}" input.`;
  if (b.density === "dense" && a.density !== "dense") {
    return (
      `a SPARSE "${a.payload}" wire cannot feed a DENSE input: between two sparse values nothing is known, ` +
      `and a dense consumer will interpolate across the holes and present the result as measurement. ` +
      `Put a hold node in front and state, in the document, how long a sample may stand for.`
    );
  }
  return `unit mismatch: ${a.timebase ? formatTimebase(a.timebase) : "unpinned"} cannot feed ${b.timebase ? formatTimebase(b.timebase) : "unpinned"}.`;
}

// ── The named ports the domains actually use ─────────────────────────────────

/** A strand of placed video — what a video track's clip channels carry. Unpinned rate (clips differ). */
export const PORT_VIDEO_CLIPS: PortType = timedPort("sparse", "frames");
/** Continuous audio — tiles by construction, so it may be concatenated and resampled. */
export const PORT_AUDIO: PortType = timedPort("dense", "audio");
/** Placed audio regions on an arrangement — sparse: silence between regions is real silence. */
export const PORT_AUDIO_CLIPS: PortType = timedPort("sparse", "audio");
/** Notes on an arrangement. */
export const PORT_MIDI: PortType = timedPort("sparse", "midi");
/** Scene-graph snapshots of a surface — genuinely sampled; the surface between them is unknown. */
export const PORT_STRUCTURE: PortType = timedPort("sparse", "structure");
/** A human's pointing track — sampled, decimated, and never to be interpolated. */
export const PORT_INTERACTION: PortType = timedPort("sparse", "interaction");
/** Transcript segments. */
export const PORT_TRANSCRIPT: PortType = timedPort("sparse", "text");
