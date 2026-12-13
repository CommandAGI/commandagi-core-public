// Where a part is between the two channels, and the room of a recording.
// @geo-substrate-ok: the angle of a sound between two loudspeakers (the equal-power pan law), not a distance on the Earth
import type { Pcm } from "../performance";
import { percentile, sizeFor } from "../analysis/common";
import { stft, type Stft } from "../dsp/stft";
import { peakNear, type Heard } from "./hear";
import type { HeardNote } from "./notes";

export interface Sides {
  left: Stft;
  right: Stft;
}

/** The two channels' spectrograms at the frames of `heard.spec`. None for a recording of one channel. */
export function sidesOf(heard: Heard): Sides | null {
  if (heard.pcm.channels.length < 2) return null;
  const size = heard.spec.size;
  return { left: stft(heard.pcm, { size, hop: size >> 2, channel: 0 }), right: stft(heard.pcm, { size, hop: size >> 2, channel: 1 }) };
}

/** A part's pan, -1..1, from the level of its notes' new partials in each channel (the equal-power law the
 *  renderer pans by, inverted). The part's level was read as the channels' mean power, which that law keeps. */
export function panOf(heard: Heard, sides: Sides | null, notes: readonly HeardNote[]): { pan: number; gainDb: number } {
  if (!sides) return { pan: 0, gainDb: 0 };
  let left = 0, right = 0;
  for (const note of notes) {
    const frame = Math.round(note.t / heard.dt) + 3;
    for (let h = 0; h < note.gained.length; h++) {
      if (note.gained[h]! <= 0) continue;
      const hz = note.hz * (h + 1) * Math.sqrt((1 + note.stretch * (h + 1) ** 2) / (1 + note.stretch));
      const a = peakNear(sides.left, frame, hz, 40), b = peakNear(sides.right, frame, hz, 40);
      left += (a?.amp ?? 0) ** 2;
      right += (b?.amp ?? 0) ** 2;
    }
  }
  if (left + right <= 0) return { pan: 0, gainDb: 0 };
  const angle = Math.atan2(Math.sqrt(right), Math.sqrt(left));
  const pan = Math.abs(angle - Math.PI / 4) < 0.03 ? 0 : +((angle * 4) / Math.PI - 1).toFixed(2);
  return { pan, gainDb: 0 };
}

export interface RoomEstimate {
  /** Seconds to fall 60 dB, per band (under 250 Hz, between, over 4 kHz). */
  rt60: { low: number; mid: number; high: number };
  /** Where each band's time was read: "tail" (the sound after the last note), "falls" (the falls of 20 dB
   *  inside the music), or "mid" (taken from the mid band). */
  from: { low: string; mid: string; high: string };
}

/** The room's decay time per band. First from the tail: what sounds after the last note has ended, by
 *  Schroeder's backward integration of the band's energy (1965), a line through the decay curve from 5 dB to
 *  25 dB under its start (to 12 dB at least, when the recording ends sooner). Else from the music: after a
 *  sound stops, its direct sound is gone at once and the room is heard alone, so the time is the median over
 *  the falls of 20 dB in the band's level, each by a line from 10 dB under its start. None when the mid band
 *  gives no time, or one as short as the window itself (a dry recording). */
export function roomOf(pcm: Pcm, tailFrom: number): RoomEstimate | null {
  const sr = pcm.sampleRate;
  const size = sizeFor(sr, 0.023), hop = size >> 2;
  const s = stft(pcm, { size, hop });
  const dt = hop / sr;
  const line = (points: [number, number][]) => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of points) {
      n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    return n >= 3 && n * sxx - sx * sx > 0 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 0;
  };
  const edges = [[30, 250], [250, 4000], [4000, Math.min(16000, sr / 2)]] as const;
  const times: number[] = [], from: string[] = [];
  for (const [lo, hi] of edges) {
    const a = Math.max(1, Math.round((lo * size) / sr)), b = Math.min(s.bins - 1, Math.round((hi * size) / sr));
    const power = s.mag.map((m) => {
      let p = 0;
      for (let k = a; k < b; k++) p += m[k]! * m[k]!;
      return p;
    });
    // The tail.
    const first = Math.min(power.length - 1, Math.round((tailFrom + 0.03) / dt));
    const curve: [number, number][] = [];
    let sum = 0;
    for (let f = power.length - 1; f >= first; f--) {
      sum += power[f]!;
      curve.push([f * dt, 10 * Math.log10(sum + 1e-16)]);
    }
    curve.reverse();
    const start = curve[0]?.[1] ?? -160;
    const reached = curve.length ? start - Math.min(...curve.slice(0, Math.max(1, curve.length - 4)).map((p) => p[1])) : 0;
    let time = 0;
    if (start > -100 && reached >= 12) {
      const slope = line(curve.filter((p) => p[1] <= start - 5 && p[1] >= start - Math.min(25, reached)));
      if (slope < 0) time = -60 / slope;
    }
    if (time > 0) from.push("tail");
    else {
      // The falls inside the music.
      const level = power.map((p) => 10 * Math.log10(p + 1e-14));
      const found: number[] = [];
      let begin = 0;
      for (let f = 1; f <= level.length; f++) {
        if (f < level.length && level[f]! <= level[f - 1]! + 1 && level[f]! > -110) continue;
        if (level[begin]! - level[f - 1]! >= 20 && f - 1 - begin >= 6) {
          const points: [number, number][] = [];
          for (let i = begin; i < f; i++) if (level[i]! <= level[begin]! - 10) points.push([i * dt, level[i]!]);
          const slope = line(points);
          if (slope < 0) found.push(-60 / slope);
        }
        begin = f;
      }
      time = found.length >= 2 ? percentile(found, 0.5) : 0;
      from.push(time > 0 ? "falls" : "mid");
    }
    times.push(time);
  }
  const mid = times[1]!;
  // A 23 ms window falls 60 dB in about 0.1 s by itself.
  if (mid < 0.15) return null;
  const clamp = (v: number) => +Math.max(0.1, Math.min(6, v)).toFixed(2);
  return {
    rt60: { low: clamp(times[0]! || mid * 1.2), mid: clamp(mid), high: clamp(Math.min(mid, times[2]! || mid * 0.7)) },
    from: { low: from[0]!, mid: from[1]!, high: from[2]! },
  };
}
