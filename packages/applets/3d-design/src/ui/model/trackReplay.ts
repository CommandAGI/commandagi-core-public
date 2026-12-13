/**
 * THE TRACK REPLAY (docs/worlds-and-runs.md § the Matrix's live tracks): a recorded track stream beside the document,
 * and the instant of it the viewer draws. Pure: the store keeps the state, the viewport draws it, the shell's clock
 * moves it.
 *
 * A recorded track stream is a `.jsonl` file whose lines are `SourceFrame`s (a poller's or an archive import's
 * channel, geo-core `stream.ts`) with observations of movers: aircraft, vessels, satellites or ground vehicles. `readTrackRecording`
 * says what one holds, or why it is none.
 */
import { motionPolicy, tracksOfObservations, type TrackKind } from "@commandagi/geo-core/kinematics";
import { decodeIntegral } from "@commandagi/geo-core/stream";

const KINDS: readonly TrackKind[] = ["aircraft", "vessel", "satellite", "vehicle"];

/** What a recorded track stream holds. */
export interface TrackRecordingInfo {
  sourceId: string;
  kind: TrackKind;
  /** The first and the last fix (unix ms); a satellite's last also holds for the time its elements are drawn at full strength. */
  start: number;
  end: number;
  tracks: number;
  observations: number;
}

/** A recording the person (or an agent) picked, and the instant of it that is drawn. */
export interface TrackReplay extends TrackRecordingInfo {
  /** The file, as a path beside the document. */
  path: string;
  /** The channel's text: what the layer decodes. */
  integral: string;
  /** The instant drawn (unix ms), inside `start`..`end`. */
  at: number;
}

/** A recording beside the document, as the host lists it. */
export interface TrackRecordingRow {
  /** The path of the file beside the document: what `readTrack` takes. */
  id: string;
  label: string;
}

/** Read a recorded track stream's text. Throws a sentence when it is no track stream. */
export function readTrackRecording(text: string): TrackRecordingInfo {
  let frames;
  try {
    frames = decodeIntegral(text);
  } catch (e) {
    throw new Error(`not a recorded source stream: ${e instanceof Error ? e.message : String(e)}`);
  }
  const observations = frames.flatMap((f) => f.observations);
  const kinds = new Set(observations.map((o) => o.entity?.kind).filter((k): k is TrackKind => KINDS.includes(k as TrackKind)));
  if (kinds.size === 0) throw new Error("it holds no aircraft, vessels, satellites or ground vehicles");
  if (kinds.size > 1) throw new Error(`it holds more than one kind of mover (${[...kinds].join(", ")}): one stream is one source`);
  const kind = [...kinds][0]!;
  const tracks = tracksOfObservations(observations.filter((o) => o.entity?.kind === kind));
  const times = tracks.flatMap((t) => t.fixes.map((f) => f.at));
  if (times.length === 0) throw new Error("it holds no position fixes");
  return {
    sourceId: frames[0]!.sourceId,
    kind,
    start: Math.min(...times),
    end: Math.max(...times) + (kind === "satellite" ? motionPolicy(kind, 60_000).fadeAfterMs : 0),
    tracks: tracks.length,
    observations: observations.length,
  };
}

export const clampReplayTime = (r: Pick<TrackReplay, "start" | "end">, at: number): number =>
  Number.isFinite(at) ? Math.min(r.end, Math.max(r.start, at)) : r.start;

/** A time an agent or a person gives: unix ms, or an ISO 8601 instant. Throws a sentence for any other. */
export function replayTimeOf(value: unknown): number {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`at: ${JSON.stringify(value)} is not an instant (unix ms, or an ISO 8601 time such as 2025-06-11T19:10:00Z)`);
  return ms;
}
