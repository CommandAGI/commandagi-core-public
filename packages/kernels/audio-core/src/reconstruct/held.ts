// Notes with no onset: a pad, a bowed swell, an organ under a band. The onset reader (notes.ts) finds what
// starts together; a tone that takes 0.4 s to speak starts nothing. It is found by its life instead: a pitch
// whose fundamental and one more low harmonic hold for half a second, from its birth to its death (the
// tracks of McAulay & Quatieri, 1986, taken a pitch at a time). It is read in what the found notes leave of the
// recording (estimate and cancel), so a held harmonic of a found note is not a note here. Of two held pitches
// in a harmonic ratio over the same time, the weaker upper one is the lower one's partial (Klapuri, 2006).
import { hzToPitch } from "../performance";
import { peakNear, type Heard } from "./hear";
import { HARMONICS, type HeardNote } from "./notes";

type Spectra = Pick<Heard, "spec" | "low" | "mix" | "lowMix" | "dt">;

export interface HeldOptions {
  /** MIDI range searched. Default 36..88. */
  minPitch?: number;
  maxPitch?: number;
  /** Seconds a pitch must hold. Default 0.5. */
  minSeconds?: number;
}

/** The held notes of `rest` (the recording less the notes found so far), strongest first, and the time their
 *  level takes from a tenth to nine tenths of its top (the median, and `rise` for each). `existing` are the notes
 *  found so far: a held pitch that one of them plays over half of its time is that note's. */
export function proposeHeld(rest: Spectra, tuningHz: number, existing: readonly HeardNote[], options: HeldOptions = {}): { notes: HeardNote[]; attack: number; rise: Map<HeardNote, number> } {
  const { spec, low, dt } = rest;
  const frames = spec.mag.length;
  const least = Math.max(4, Math.round((options.minSeconds ?? 0.5) / dt));
  let top = 0;
  for (const m of spec.mag) for (let k = 1; k < m.length; k++) if (m[k]! > top) top = m[k]!;
  const floor = Math.max(10 ** (-70 / 20), top * 10 ** (-36 / 20));
  const found: { note: HeardNote; rise: number }[] = [];
  for (let pitch = options.minPitch ?? 36; pitch <= (options.maxPitch ?? 88); pitch++) {
    const hz = tuningHz * 2 ** ((pitch - 69) / 12);
    const amps = Array.from({ length: 8 }, () => new Float32Array(frames));
    const level = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      const own = peakNear(hz < 180 ? low : spec, f, hz, 30);
      if (!own || own.amp < floor) continue;
      let sum = own.amp * own.amp, others = 0;
      amps[0]![f] = own.amp;
      for (let h = 2; h <= 8; h++) {
        const p = peakNear(h * hz < 180 ? low : spec, f, h * hz, 30);
        if (!p) continue;
        amps[h - 1]![f] = p.amp;
        sum += p.amp * p.amp;
        if (h <= 4 && p.amp >= 0.1 * own.amp) others++;
      }
      // A fundamental alone is any partial; one more low harmonic makes it a tone.
      if (others > 0) level[f] = Math.sqrt(sum);
    }
    let start = -1, gap = 0;
    for (let f = 0; f <= frames; f++) {
      const on = f < frames && level[f]! > 0;
      if (on) {
        if (start < 0) start = f;
        gap = 0;
        continue;
      }
      if (start < 0) continue;
      if (f < frames && ++gap <= 3) continue;
      const end = f - gap;
      if (end - start >= least) {
        const values = Array.from(level.subarray(start, end)).filter((v) => v > 0).sort((a, b) => a - b);
        const plateau = values[Math.floor(0.75 * (values.length - 1))]!;
        // The birth: back from the first frame at nine tenths of the plateau to a tenth of it.
        let high = start;
        while (high < end - 1 && level[high]! < 0.9 * plateau) high++;
        let born = high;
        while (born > 0 && amps[0]![born - 1]! > 0 && level[born - 1]! >= 0.1 * plateau && level[born - 1]! <= level[born]! * 1.2) born--;
        const gained = new Float32Array(HARMONICS);
        for (let h = 0; h < 8; h++) {
          const seen = Array.from(amps[h]!.subarray(high, end)).sort((a, b) => a - b);
          gained[h] = seen[seen.length >> 1] ?? 0;
        }
        const t = Math.max(0, born * dt - 0.02);
        const fine = peakNear(hz < 180 ? low : spec, Math.min(frames - 1, high + 2), hz, 30)?.hz ?? hz;
        found.push({
          rise: (high - born) * dt,
          note: { t, dur: Math.max(0.05, end * dt - t - 0.02), pitch: hzToPitch(fine, tuningHz), hz: fine, amp: Math.sqrt(gained.reduce((s, a) => s + a * a, 0)), gained, stretch: 0, from: "held", within: rest },
        });
      }
      start = -1;
      gap = 0;
    }
  }
  const overlap = (a: HeardNote, b: { t: number; dur: number }) => Math.max(0, Math.min(a.t + a.dur, b.t + b.dur) - Math.max(a.t, b.t));
  const kept: typeof found = [];
  const levels = existing.map((e) => e.amp).sort((a, b) => a - b);
  const middle = levels[levels.length >> 1] ?? 0;
  for (const candidate of found.sort((a, b) => b.note.amp - a.note.amp)) {
    const n = candidate.note;
    if (existing.some((e) => Math.abs(e.pitch - n.pitch) < 0.5 && overlap(n, e) > 0.5 * n.dur)) continue;
    // A held note has no onset: it speaks slowly (0.12 s at least from a tenth to nine tenths of its level). A
    // pitch that speaks fast is an onset's, and what is left of it here is the fit's error on a found note's
    // partial; the onset reader and the hidden-note step are the ones that may add it.
    if (candidate.rise < 0.12) continue;
    // A tone, in tune: three of its harmonics 2 to 6 stand, and it is within 30 cents of a semitone.
    if (Array.from(n.gained.subarray(1, 6)).filter((g) => g >= 0.05 * n.gained[0]!).length < 3 || Math.abs(n.pitch - Math.round(n.pitch)) > 0.3) continue;
    // 12 dB under the found notes, it is their room or their noise.
    if (n.amp < 0.25 * middle) continue;
    // A partial of a stronger held note. (A found note's partials are not in `rest`: a chord's tones lie on
    // the multiples of its bass, and stay.)
    const under = kept.some(({ note: e }) => {
      if (e.hz > n.hz * 0.97 || overlap(n, e) < 0.5 * n.dur) return false;
      const multiple = Math.round(n.hz / e.hz);
      return multiple >= 2 && multiple <= 8 && Math.abs(n.hz / (multiple * e.hz) - 1) < 0.02;
    });
    if (under) continue;
    // A sub-octave of a stronger held note has weak odd harmonics: its own fundamental must stand.
    if (n.gained[0]! < 0.25 * Math.max(...n.gained)) continue;
    kept.push(candidate);
  }
  const rises = kept.map((k) => k.rise).sort((a, b) => a - b);
  return { notes: kept.map((k) => k.note), attack: rises.length ? rises[rises.length >> 1]! : 0.05, rise: new Map(kept.map((k) => [k.note, k.rise])) };
}
