// The two measures of a reconstruction, always together: how close the whole render is to the recording, and
// how much of the recording's energy the note parts account for.
import type { Part, Pcm, Performance } from "../performance";
import { compare, type CompareKind, type Comparison } from "../analysis/compare";
import { octaveBands, round, sizeFor } from "../analysis/common";
import { stft } from "../dsp/stft";
import { render } from "../render";
import { earDistance, earTarget, type EarDistance } from "./ear";

export interface Measures {
  /** `compare(recording, the whole render)`: the one distance and its parts. */
  soundDistance: { total: number; parts: Record<CompareKind, number> };
  /** The same distance with the residual parts silent: the notes alone. */
  notesOnlyDistance: number;
  /** The notes alone as a listener would judge them (ear.ts): the comparison's distance, how far the traits are and
   *  the clicks, together. A reconstruction's instruments are chosen by this, and it is reported beside the other. */
  ear: EarDistance;
  /** The share of the recording's energy that the note parts account for, 0..1: in each cell of the short-time
   *  spectrum of the channels' mean (the mix that the comparison reads its spectra in), the smaller of the
   *  recording's power and the notes' render's power, summed, over the recording's power. Energy the notes put where the recording has none does not count, and the residual
   *  parts never count. */
  explained: {
    overall: number;
    /** 1 - overall: what is in the residual. */
    residual: number;
    sections: { label: string; from: number; to: number; share: number }[];
    /** By octave band, named by its centre in Hz. */
    bands: Record<string, number>;
  };
}

export const isResidual = (part: Pick<Part, "id">) => part.id === "residual" || part.id.startsWith("residual-");

/** The performance as sound with the recording's shape: its sample rate, its channel count and its length. */
export function play(performance: Performance, like: Pcm, media?: Readonly<Record<string, Pcm>>, span?: { from: number; to: number }): Pcm {
  const n = like.channels[0]!.length;
  const out = render(performance, { sampleRate: like.sampleRate, media, from: span?.from, to: span?.to ?? n / like.sampleRate });
  const length = span ? out.channels[0]!.length : n;
  const fit = (x: Float32Array) => {
    if (x.length === length) return x;
    const y = new Float32Array(length);
    y.set(x.subarray(0, Math.min(length, x.length)));
    return y;
  };
  if (like.channels.length === 1) return { sampleRate: out.sampleRate, channels: [fit(Float32Array.from(out.channels[0]!, (v, i) => (v + out.channels[1]![i]!) / 2))] };
  return { sampleRate: out.sampleRate, channels: [fit(out.channels[0]!), fit(out.channels[1]!)] };
}

/** The stretch `from`..`to` of the performance as sound, at a cost of the stretch and not of what is before
 *  it: only the notes that sound in it are played, moved so that the render starts 2 s before the stretch. A
 *  note that began before that starts there (its attack is then 2 s before the stretch at least). For a fit's
 *  trials: a part's curves over the performance's time are not moved, so a reconstruction's parts have none. */
export function playSpan(performance: Performance, like: Pcm, media: Readonly<Record<string, Pcm>> | undefined, from: number, to: number): Pcm {
  const lead = Math.min(from, 2);
  const shift = from - lead;
  const parts = performance.parts.map((part) => ({
    ...part,
    notes: part.notes?.filter((n) => n.t < to && n.t + n.dur + 1 > from).map((n) => (n.t >= shift ? { ...n, t: n.t - shift } : { ...n, t: 0, dur: Math.max(0.01, n.dur - (shift - n.t)) })),
  }));
  const out = render({ ...performance, parts, duration: lead + to - from }, { sampleRate: like.sampleRate, media, from: lead, to: lead + to - from });
  if (like.channels.length === 1) return { sampleRate: out.sampleRate, channels: [Float32Array.from(out.channels[0]!, (v, i) => (v + out.channels[1]![i]!) / 2)] };
  return { sampleRate: out.sampleRate, channels: [out.channels[0]!, out.channels[1]!] };
}

/** The stretch `from`..`to` of a sound. */
export function cut(pcm: Pcm, from: number, to: number): Pcm {
  const a = Math.max(0, Math.round(from * pcm.sampleRate)), b = Math.min(pcm.channels[0]!.length, Math.round(to * pcm.sampleRate));
  return { sampleRate: pcm.sampleRate, channels: pcm.channels.map((c) => c.subarray(a, b)) };
}

export const notesOnly = (performance: Performance): Performance => ({ ...performance, parts: performance.parts.filter((p) => !isResidual(p)) });

/** The comparison used inside a fit: the render is at the recording's time already, and the pitch rows (two
 *  multi-pitch analyses) are left out. */
export const quick = { maxOffset: 0, warp: false, noPitch: true } as const;

export function explainedBy(recording: Pcm, notes: Pcm, sections: readonly { label: string; from: number; to: number }[]): Measures["explained"] {
  const sr = recording.sampleRate;
  const size = sizeFor(sr, 0.046), hop = size >> 2;
  const bands = octaveBands(sr);
  const bandOf = new Int32Array(size / 2 + 1).fill(-1);
  bands.forEach((band, b) => {
    for (let k = Math.max(1, Math.ceil((band.lo * size) / sr)); k <= Math.min(size / 2, Math.ceil((band.hi * size) / sr) - 1); k++) bandOf[k] = b;
  });
  const spans = sections.length ? sections : [{ label: "A", from: 0, to: recording.channels[0]!.length / sr }];
  const bandAll = new Float64Array(bands.length), bandHeld = new Float64Array(bands.length);
  const spanAll = new Float64Array(spans.length), spanHeld = new Float64Array(spans.length);
  let all = 0, held = 0;
  {
    const x = stft(recording, { size, hop });
    const y = stft(notes, { size, hop });
    for (let f = 0; f < x.mag.length; f++) {
      const t = (f * hop) / sr;
      const span = spans.findIndex((s) => t >= s.from && t < s.to);
      const a = x.mag[f]!, b = y.mag[f];
      for (let k = 1; k < x.bins; k++) {
        const p = a[k]! * a[k]!;
        const q = b ? Math.min(p, b[k]! * b[k]!) : 0;
        all += p;
        held += q;
        if (bandOf[k]! >= 0) {
          bandAll[bandOf[k]!] = bandAll[bandOf[k]!]! + p;
          bandHeld[bandOf[k]!] = bandHeld[bandOf[k]!]! + q;
        }
        if (span >= 0) {
          spanAll[span] = spanAll[span]! + p;
          spanHeld[span] = spanHeld[span]! + q;
        }
      }
    }
  }
  const share = (h: number, a: number) => (a > 0 ? round(h / a, 3) : 0);
  const overall = share(held, all);
  return {
    overall,
    residual: round(1 - overall, 3),
    sections: spans.map((s, i) => ({ label: s.label, from: round(s.from, 3), to: round(s.to, 3), share: share(spanHeld[i]!, spanAll[i]!) })),
    bands: Object.fromEntries(bands.map((band, b) => [band.name, share(bandHeld[b]!, bandAll[b]!)])),
  };
}

/** The energy of a sound's mean of channels. */
export function energyOf(pcm: Pcm): number {
  let sum = 0;
  const n = pcm.channels[0]!.length;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const c of pcm.channels) v += c[i]!;
    sum += (v / pcm.channels.length) ** 2;
  }
  return sum;
}

export interface Measured {
  measures: Measures;
  /** The comparison of the whole render with the recording, with its table. */
  comparison: Comparison;
  /** The notes alone, as sound. */
  notes: Pcm;
}

export function measure(recording: Pcm, performance: Performance, media: Readonly<Record<string, Pcm>> | undefined, sections: readonly { label: string; from: number; to: number }[], options: { table?: boolean } = {}): Measured {
  const alone = notesOnly(performance);
  const notes = play(alone, recording, media);
  const hasResidual = alone.parts.length !== performance.parts.length;
  const whole = hasResidual ? play(performance, recording, media) : notes;
  const comparison = compare(recording, whole, options.table ? { maxOffset: 0, warp: false, rows: 12 } : quick);
  const notesOnlyDistance = hasResidual ? compare(recording, notes, quick).distance : comparison.distance;
  const ear = earDistance(earTarget(recording), notes, quick);
  return {
    measures: {
      soundDistance: { total: round(comparison.distance, 4), parts: Object.fromEntries(Object.entries(comparison.parts).map(([k, v]) => [k, round(v, 4)])) as Record<CompareKind, number> },
      notesOnlyDistance: round(notesOnlyDistance, 4),
      ear,
      explained: explainedBy(recording, notes, sections),
    },
    comparison,
    notes,
  };
}
