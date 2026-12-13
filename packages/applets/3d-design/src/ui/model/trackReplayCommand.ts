/**
 * THE REPLAY AS AN OPERATION (docs/worlds-and-runs.md § the Matrix's live tracks): what the panel's picker, the shell's
 * `world.replay_tracks` command (and so the host's `replay_tracks` tool for an agent) and a test all call. It reads the
 * recording beside the document, puts it in the store, and answers what is replayed. The time bar moves the instant
 * afterwards (`useTrackReplayClock`); a call with `at` moves the playhead too.
 */
import { replayTimeOf, type TrackReplay, type TrackRecordingRow } from "./trackReplay";

/** The host's reads of the recordings beside the document (`ThreeDHost.designRuns`). */
export interface TrackSource {
  tracks?(): Promise<TrackRecordingRow[]>;
  readTrack?(id: string): Promise<string | null>;
}

/** The store's side of a replay. */
export interface TrackReplayStore {
  getState(): {
    trackReplay: TrackReplay | null;
    pickTrackReplay(recording: { path: string; text: string }, at?: number): TrackReplay;
    seekTrackReplay(at: number): void;
    endTrackReplay(): void;
  };
}

/** What a call asks: `end` stops; a `recording` starts one (at `at`, or its start); `at` alone moves the replay shown. */
export interface TrackReplayCall {
  recording?: string;
  at?: unknown;
  end?: boolean;
}

/** What is replayed after a call: times are ISO 8601. */
export type TrackReplayAnswer =
  | { replaying: null }
  | { replaying: { recording: string; kind: string; sourceId: string; tracks: number; start: string; end: string; at: string } };

const iso = (ms: number) => new Date(ms).toISOString();

export function trackReplayAnswer(r: TrackReplay | null): TrackReplayAnswer {
  return r
    ? { replaying: { recording: r.path, kind: r.kind, sourceId: r.sourceId, tracks: r.tracks, start: iso(r.start), end: iso(r.end), at: iso(r.at) } }
    : { replaying: null };
}

/** Do one call. Throws a sentence when it cannot (no such recording, not a track stream, `at` before any recording is picked). */
export async function runTrackReplay(store: TrackReplayStore, source: TrackSource | undefined, call: TrackReplayCall): Promise<TrackReplayAnswer> {
  const s = store.getState();
  if (call.end) {
    s.endTrackReplay();
    return trackReplayAnswer(null);
  }
  const at = call.at === undefined || call.at === null ? undefined : replayTimeOf(call.at);
  if (call.recording === undefined) {
    if (at === undefined) throw new Error("name a recording (recording), an instant (at) or end: true");
    if (!s.trackReplay) throw new Error("no recording is replayed: name one (recording)");
    s.seekTrackReplay(at);
    return trackReplayAnswer(store.getState().trackReplay);
  }
  if (!source?.readTrack) throw new Error("this host reads no files beside the document, so it has no recordings to replay");
  const text = await source.readTrack(call.recording);
  if (text === null) {
    const known = (await source.tracks?.().catch(() => [])) ?? [];
    throw new Error(`there is no recording ${call.recording} beside the document${known.length ? ` (files: ${known.map((k) => k.id).join(", ")})` : ""}`);
  }
  try {
    return trackReplayAnswer(s.pickTrackReplay({ path: call.recording, text }, at));
  } catch (e) {
    throw new Error(`${call.recording}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
