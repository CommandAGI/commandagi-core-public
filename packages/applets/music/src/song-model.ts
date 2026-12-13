// THE SONG AS NOTES — the op graph a song's code (`X.mus.tsx`) declares, flattened into tracks of notes at absolute
// beats. The MIDI encoder (`./midi.ts`) and the music-eval service's piano-roll picture both read it. Timing comes
// from the model's own helpers (masterParams, songBeats, beatsPerBar), so the beat grid is the editor's.

import { masterParams, listTracks, clipParams } from "./project";
import { songBeats, beatsPerBar } from "./audio";
import type { MasterParams } from "./types";
import type { OpGraph } from "@commandagi/document/graph";

export interface EvalNote {
  /** MIDI note number 0..127. */
  pitch: number;
  /** Onset in ABSOLUTE beats from song start (clip.start + note.start). */
  at: number;
  /** Duration in beats. */
  dur: number;
  /** Velocity 0..1. */
  vel: number;
}

export interface EvalTrack {
  id: string;
  name: string;
  /** Neutral-gray swatch index for the strip / lane header. */
  colorIndex: number;
  notes: EvalNote[];
}

export interface MusicModel {
  name: string;
  master: MasterParams;
  /** Total song length in beats (the loop / render bound). */
  songBeats: number;
  /** Beats per bar under the time signature. */
  beatsPerBar: number;
  tracks: EvalTrack[];
  /** Max absolute beat reached by any note end — so a render can span real content past `songBeats`. */
  contentBeats: number;
}

/** A song's op graph → the normalized music model (tracks + absolute-beat notes + transport). */
export function decodeMusic(graph: OpGraph): MusicModel {
  if (!graph || typeof graph !== "object" || !graph.nodes) throw new Error("graph is not an op graph");
  const master = masterParams(graph);
  const bpb = beatsPerBar(master.timeSig);
  const total = songBeats(master);

  let contentBeats = total;
  const tracks: EvalTrack[] = listTracks(graph).map((tv) => {
    const notes: EvalNote[] = [];
    for (const clipId of tv.clipIds) {
      const clip = clipParams(graph, clipId);
      if (!clip) continue;
      const base = clip.start ?? 0;
      for (const n of clip.notes ?? []) {
        const at = base + (n.start ?? 0);
        const dur = Math.max(0, n.dur ?? 0);
        notes.push({ pitch: n.pitch, at, dur, vel: n.vel ?? 0.8 });
        if (at + dur > contentBeats) contentBeats = at + dur;
      }
    }
    notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch);
    return {
      id: tv.trackId,
      name: tv.track?.name ?? "Track",
      colorIndex: tv.track?.colorIndex ?? 0,
      notes,
    };
  });

  const name = (graph.meta as { name?: string } | undefined)?.name ?? master.name ?? "Untitled";
  return { name, master, songBeats: total, beatsPerBar: bpb, tracks, contentBeats };
}
