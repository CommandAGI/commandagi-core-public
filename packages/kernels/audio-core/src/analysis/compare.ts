// The comparison of two recordings: align, match loudness, then one distance, its parts by kind, and the table
// of where the two differ (time span × frequency band, worst first). `a` is the target and `b` the attempt:
// "missing_in_b" is something the target has and the attempt lacks.
import { fft, window as makeWindow } from "../fft";
import type { Pcm } from "../performance";
import { resample } from "../dsp/resample";
import { measureLoudness } from "../effects/loudness";
import { clamp, durationOf, monoOf, octaveBands, percentile, pitchName, round, sizeFor, spectrogram, type Band } from "./common";
import { beats as findBeats } from "./beats";
import { onsetEnvelope, onsets } from "./onsets";
import { multiPitch } from "./pitch";
import { chroma, melBands } from "./spectra";

export type CompareKind = "spectrum" | "mel" | "timbre" | "chroma" | "onsets" | "loudness" | "stereo";

export interface CompareOptions {
  /** Seconds `b` may be early or late against `a`. Default 5; 0 compares the two as they are. */
  maxOffset?: number;
  /** Warp `b`'s time onto `a`'s by dynamic time warping on chroma. "auto" (default): when the two tempos differ
   *  by more than 2%. */
  warp?: boolean | "auto";
  /** Bring `b` to `a`'s loudness first. Default true. */
  matchLoudness?: boolean;
  /** The table's time spans: "bar" (`a`'s bars; 1 s when `a` has no beat) or seconds. Default "bar". */
  span?: "bar" | number;
  /** The table's length. Default 40. */
  rows?: number;
  /** Leave the pitch rows out (they take the multi-pitch analysis of both sounds). Default false. */
  noPitch?: boolean;
  /** How much each kind counts in the one distance. */
  weights?: Partial<Record<CompareKind, number>>;
}

export type CompareRow =
  | { kind: "spectrum"; from: number; to: number; bar?: number; band: string; a_db: number; b_db: number; score: number }
  | { kind: "onset"; from: number; to: number; bar?: number; missing_in_b: number[]; extra_in_b: number[]; score: number }
  | { kind: "pitch"; from: number; to: number; bar?: number; missing_in_b: string[]; extra_in_b: string[]; score: number }
  | { kind: "loudness"; from: number; to: number; bar?: number; a_lufs: number; b_lufs: number; score: number }
  | { kind: "stereo"; from: number; to: number; band: string; a_corr: number; b_corr: number; a_side_db: number; b_side_db: number; score: number };

export interface Comparison {
  /** 0 for the same sound. About 1 for two unrelated pieces. */
  distance: number;
  /** The distance's parts, each on the same scale (0 the same, about 1 unrelated), before their weights. */
  parts: Record<CompareKind, number>;
  aligned: {
    /** Seconds `b` was late against `a` (negative: early). */
    offset: number;
    /** dB added to `b` to bring it to `a`'s loudness. */
    gainDb: number;
    /** `[seconds in a, seconds in b]` when `b` was warped, and `b`'s tempo over `a`'s. */
    warp?: [number, number][];
    tempoRatio?: number;
  };
  detail: {
    /** Per transform size: the mean difference of the log magnitudes in dB (over the bins either sound has
     *  over -80 dB), and the spectral convergence (the difference's norm over `a`'s). */
    spectrum: { size: number; logDb: number; convergence: number }[];
    /** Mean difference of 64 mel bands, dB. */
    melDb: number;
    /** Mean distance of the spectral envelopes (12 cepstral coefficients of the mel bands, level left out), dB. */
    timbreDb: number;
    /** Mean of 1 - cosine of the chroma frames. */
    chroma: number;
    onsets: { precision: number; recall: number; f: number; meanErrorMs: number; a: number; b: number };
    loudness: { a_lufs: number; b_lufs: number; curveLu: number; a_range: number; b_range: number };
    stereo: { band: string; a_corr: number; b_corr: number; a_side_db: number; b_side_db: number }[];
  };
  /** Where the two differ, worst first. */
  table: CompareRow[];
}

const WEIGHTS: Record<CompareKind, number> = { spectrum: 0.25, mel: 0.2, timbre: 0.1, chroma: 0.15, onsets: 0.15, loudness: 0.1, stereo: 0.05 };
const FLOOR = 1e-4;

function crossCorrelate(a: Float32Array, b: Float32Array, maxLag: number): number {
  let best = 0, bestValue = -Infinity;
  const values = new Float64Array(2 * maxLag + 1);
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = Math.max(0, -lag); i < Math.min(a.length, b.length - lag); i++) s += a[i]! * b[i + lag]!;
    values[lag + maxLag] = s;
    // Of equal peaks, the smallest shift.
    const tie = 1e-9 * Math.abs(s);
    if (s > bestValue + tie || (Math.abs(s - bestValue) <= tie && Math.abs(lag) < Math.abs(best))) {
      bestValue = s;
      best = lag;
    }
  }
  if (bestValue <= 0) return 0;
  const i = best + maxLag;
  if (i === 0 || i === values.length - 1) return best;
  const d = values[i - 1]! - 2 * values[i]! + values[i + 1]!;
  return best + (d < 0 ? clamp((0.5 * (values[i - 1]! - values[i + 1]!)) / d, -0.5, 0.5) : 0);
}

// Dynamic time warping (Sakoe & Chiba, 1978) on chroma frames of about 93 ms: the path of least summed
// (1 - cosine) from the two starts to the two ends, as `[a seconds, b seconds]` points.
function warpPath(a: Pcm, b: Pcm): [number, number][] {
  const reduce = (pcm: Pcm) => {
    const c = chroma(pcm);
    const out: Float32Array[] = [];
    for (let f = 0; f + 4 <= c.frames.length; f += 4) {
      const sum = new Float32Array(12);
      for (let j = 0; j < 4; j++) for (let k = 0; k < 12; k++) sum[k] = sum[k]! + c.frames[f + j]![k]! * c.energy[f + j]!;
      let norm = 0;
      for (let k = 0; k < 12; k++) norm += sum[k]! * sum[k]!;
      norm = Math.sqrt(norm);
      if (norm > 1e-6) for (let k = 0; k < 12; k++) sum[k] = sum[k]! / norm;
      else sum.fill(0);
      out.push(sum);
    }
    return { frames: out, step: (4 * c.hop) / c.sampleRate };
  };
  const A = reduce(a), B = reduce(b);
  const n = A.frames.length, m = B.frames.length;
  if (n < 2 || m < 2) return [[0, 0], [durationOf(a), durationOf(b)]];
  const cost = new Float32Array(n * m);
  const from = new Uint8Array(n * m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      let dot = 0, ea = 0, eb = 0;
      for (let k = 0; k < 12; k++) {
        dot += A.frames[i]![k]! * B.frames[j]![k]!; ea += A.frames[i]![k]!; eb += B.frames[j]![k]!;
      }
      const d = ea === 0 && eb === 0 ? 0 : 1 - dot;
      let best = 0, step = 0;
      if (i > 0 || j > 0) {
        best = Infinity;
        if (i > 0 && j > 0 && cost[(i - 1) * m + j - 1]! < best) { best = cost[(i - 1) * m + j - 1]!; step = 1; }
        if (i > 0 && cost[(i - 1) * m + j]! + 0.02 < best) { best = cost[(i - 1) * m + j]! + 0.02; step = 2; }
        if (j > 0 && cost[i * m + j - 1]! + 0.02 < best) { best = cost[i * m + j - 1]! + 0.02; step = 3; }
      }
      cost[i * m + j] = best + d;
      from[i * m + j] = step;
    }
  }
  const path: [number, number][] = [];
  for (let i = n - 1, j = m - 1; ; ) {
    path.push([i, j]);
    const step = from[i * m + j]!;
    if (step === 0) break;
    if (step === 1) { i--; j--; } else if (step === 2) i--; else j--;
  }
  path.reverse();
  // The path moves in steps of one frame. Its lead (b's time less a's) is smoothed over 4 s, so the warp is
  // finer than a frame, and one point per second of `a` then says it, with the two ends.
  const lead = path.map(([i, j]) => j * B.step - i * A.step);
  const reach = Math.max(1, Math.round(2 / A.step));
  const prefix = new Float64Array(lead.length + 1);
  for (let k = 0; k < lead.length; k++) prefix[k + 1] = prefix[k]! + lead[k]!;
  const every = Math.max(1, Math.round(1 / A.step));
  const points: [number, number][] = [[0, 0]];
  for (let k = every; k < path.length - 1; k += every) {
    const from = Math.max(0, k - reach), to = Math.min(lead.length, k + reach + 1);
    const ta = path[k]![0] * A.step, tb = ta + (prefix[to]! - prefix[from]!) / (to - from);
    const last = points.at(-1)!;
    if (ta > last[0] + 1e-9 && tb > last[1] + 1e-9) points.push([ta, tb]);
  }
  const end: [number, number] = [durationOf(a), durationOf(b)];
  while (points.length > 1 && (points.at(-1)![0] >= end[0] - 1e-9 || points.at(-1)![1] >= end[1] - 1e-9)) points.pop();
  points.push(end);
  return points;
}

function mapper(points: [number, number][] | undefined, axis: 0 | 1): (t: number) => number {
  if (!points) return (t) => t;
  const other = axis === 0 ? 1 : 0;
  return (t) => {
    let lo = 0, hi = points.length - 1;
    if (t <= points[0]![axis]) return points[0]![other] + (t - points[0]![axis]);
    if (t >= points[hi]![axis]) return points[hi]![other] + (t - points[hi]![axis]);
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid]![axis] <= t) lo = mid;
      else hi = mid;
    }
    const p = points[lo]!, q = points[hi]!;
    return p[other] + ((q[other] - p[other]) * (t - p[axis])) / Math.max(1e-9, q[axis] - p[axis]);
  };
}

function spectrumReader(size: number) {
  const w = makeWindow("hann", size);
  const plan = fft(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const scale = 2 / (size / 2);
  return (x: Float32Array, centre: number, out: Float32Array) => {
    const start = Math.round(centre) - (size >> 1);
    re.fill(0);
    im.fill(0);
    for (let i = Math.max(0, -start); i < Math.min(size, x.length - start); i++) re[i] = x[start + i]! * w[i]!;
    plan.forward(re, im);
    for (let k = 0; k <= size >> 1; k++) out[k] = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!) * scale;
  };
}

export interface StereoBand {
  corr: number;
  sideDb: number;
  power: number;
}

// Per octave band: the correlation of the two channels, and the side signal's level against the mid's.
export function stereoImage(pcm: Pcm, bands: Band[]): StereoBand[] {
  if (pcm.channels.length < 2) return bands.map(() => ({ corr: 1, sideDb: -60, power: 1 }));
  const size = sizeFor(pcm.sampleRate, 0.046);
  const w = makeWindow("hann", size);
  const plan = fft(size);
  const lr = new Float64Array(size), li = new Float64Array(size), rr = new Float64Array(size), ri = new Float64Array(size);
  const L = pcm.channels[0]!, R = pcm.channels[1]!;
  const ll = new Float64Array(bands.length), rrSum = new Float64Array(bands.length), cross = new Float64Array(bands.length);
  const edges = bands.map((b) => [Math.max(1, Math.ceil((b.lo * size) / pcm.sampleRate)), Math.min(size / 2, Math.ceil((b.hi * size) / pcm.sampleRate) - 1)] as const);
  for (let start = 0; start + size <= L.length; start += size >> 1) {
    for (let i = 0; i < size; i++) {
      lr[i] = L[start + i]! * w[i]!; li[i] = 0;
      rr[i] = R[start + i]! * w[i]!; ri[i] = 0;
    }
    plan.forward(lr, li);
    plan.forward(rr, ri);
    for (let b = 0; b < bands.length; b++) {
      const [lo, hi] = edges[b]!;
      for (let k = lo; k <= hi; k++) {
        ll[b] = ll[b]! + lr[k]! * lr[k]! + li[k]! * li[k]!;
        rrSum[b] = rrSum[b]! + rr[k]! * rr[k]! + ri[k]! * ri[k]!;
        cross[b] = cross[b]! + lr[k]! * rr[k]! + li[k]! * ri[k]!;
      }
    }
  }
  return bands.map((_, b) => {
    const mid = ll[b]! + rrSum[b]! + 2 * cross[b]!, side = ll[b]! + rrSum[b]! - 2 * cross[b]!;
    return {
      corr: ll[b]! > 0 && rrSum[b]! > 0 ? cross[b]! / Math.sqrt(ll[b]! * rrSum[b]!) : 1,
      sideDb: mid > 0 ? clamp(10 * Math.log10(Math.max(side, 1e-12 * mid) / mid), -60, 60) : -60,
      power: ll[b]! + rrSum[b]!,
    };
  });
}

const dbOf = (amplitude: number) => 20 * Math.log10(Math.max(amplitude, FLOOR));

export function compare(a: Pcm, b: Pcm, options: CompareOptions = {}): Comparison {
  const sr = a.sampleRate;
  if (b.sampleRate !== sr) b = { sampleRate: sr, channels: b.channels.map((c) => resample(c, b.sampleRate, sr)) };
  const durA = durationOf(a);
  const same = a === b;

  // 1. One shift for the whole of `b`: the lag at which the two onset envelopes agree best.
  let offset = 0;
  const maxOffset = options.maxOffset ?? 5;
  if (maxOffset > 0 && !same) {
    const ea = onsetEnvelope(a), eb = onsetEnvelope(b);
    offset = (crossCorrelate(ea.values, eb.values, Math.round((maxOffset * sr) / ea.hop)) * ea.hop) / sr;
  }
  const shift = Math.round(offset * sr);
  const lengthA = a.channels[0]?.length ?? 0;

  // 2. `b` at `a`'s loudness.
  const loudA = measureLoudness(a, false);
  const loudB0 = same ? loudA : measureLoudness(b, false);
  let gainDb = 0;
  if ((options.matchLoudness ?? true) && Number.isFinite(loudA.lufs) && Number.isFinite(loudB0.lufs)) gainDb = loudA.lufs - loudB0.lufs;
  const gain = 10 ** (gainDb / 20);
  const moved: Pcm = same ? a : {
    sampleRate: sr,
    channels: b.channels.map((c) => {
      const out = new Float32Array(Math.max(lengthA, Math.min(c.length - shift, lengthA + Math.round(maxOffset * sr))));
      for (let i = Math.max(0, -shift); i < out.length && i + shift < c.length; i++) out[i] = c[i + shift]! * gain;
      return out;
    }),
  };

  // 3. The warp, when the tempos differ.
  let warp: [number, number][] | undefined;
  let tempoRatio: number | undefined;
  const gridA = findBeats(a);
  if (!same && (options.warp ?? "auto") !== false) {
    let wanted = options.warp === true;
    if (!wanted) {
      const tb = findBeats(moved).tempo.bpm;
      wanted = gridA.tempo.bpm > 0 && tb > 0 && Math.abs(Math.log2(tb / gridA.tempo.bpm)) > Math.log2(1.02);
    }
    if (wanted) {
      warp = warpPath(a, moved);
      // b's tempo over a's: a's seconds per second of b, by a line through the warp's inner points.
      const inner = warp.length > 4 ? warp.slice(1, -1) : warp;
      const ma = inner.reduce((x, p) => x + p[0], 0) / inner.length, mb = inner.reduce((x, p) => x + p[1], 0) / inner.length;
      const slope = inner.reduce((x, p) => x + (p[0] - ma) * (p[1] - mb), 0) / Math.max(1e-9, inner.reduce((x, p) => x + (p[0] - ma) ** 2, 0));
      tempoRatio = round(1 / slope, 4);
    }
  }
  const toB = mapper(warp, 0), toA = mapper(warp, 1);

  // 4. The spectra, at several sizes. The 46 ms pass also gives the mel bands, the envelope and the table's
  // band levels.
  const xa = monoOf(a), xb = monoOf(moved);
  const bands = octaveBands(sr);
  const grid = gridA.downbeats.length >= 4 && (options.span ?? "bar") === "bar" ? gridA.downbeats : null;
  const spanSeconds = typeof options.span === "number" ? options.span : 1;
  const spanEdges: number[] = [];
  if (grid) {
    if (grid[0]! > 0.05) spanEdges.push(0);
    spanEdges.push(...grid);
    if (durA - spanEdges.at(-1)! > 0.05) spanEdges.push(durA);
  } else for (let t = 0; t < durA + spanSeconds; t += spanSeconds) spanEdges.push(Math.min(t, durA));
  const spans = Math.max(1, spanEdges.length - 1);
  const spanOf = (t: number) => {
    let lo = 0, hi = spans;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (spanEdges[mid]! <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const barOfSpan = (s: number) => (grid ? s + (grid[0]! > 0.05 ? 0 : 1) : undefined);
  const cellA = Array.from({ length: spans }, () => new Float64Array(bands.length));
  const cellB = Array.from({ length: spans }, () => new Float64Array(bands.length));
  const cellFrames = new Float64Array(spans);
  const spectrum: Comparison["detail"]["spectrum"] = [];
  let melSum = 0, melCount = 0, timbreSum = 0, timbreCount = 0;
  const main = sizeFor(sr, 0.046);
  for (const size of [main >> 2, main >> 1, main]) {
    const read = spectrumReader(size);
    const bins = (size >> 1) + 1;
    const ma = new Float32Array(bins), mb = new Float32Array(bins);
    const hop = size >> 2;
    let logSum = 0, logCount = 0, diff = 0, norm = 0;
    const isMain = size === main;
    const shape = { sampleRate: sr, fftSize: size, bins } as Parameters<typeof melBands>[0];
    const mel = isMain ? melBands(shape, 64, 30, 16000) : null;
    const bandEdges = bands.map((band) => [Math.max(1, Math.ceil((band.lo * size) / sr)), Math.min(bins - 1, Math.ceil((band.hi * size) / sr) - 1)] as const);
    for (let centre = 0; centre <= lengthA; centre += hop) {
      const t = centre / sr;
      read(xa, centre, ma);
      read(xb, warp ? toB(t) * sr : centre, mb);
      for (let k = 1; k < bins; k++) {
        const va = ma[k]!, vb = mb[k]!;
        diff += (va - vb) ** 2;
        norm += va * va;
        if (va > FLOOR || vb > FLOOR) {
          logSum += Math.abs(dbOf(va) - dbOf(vb));
          logCount++;
        }
      }
      if (!mel) continue;
      const pa = mel.apply(ma), pb = mel.apply(mb);
      let any = false;
      const la = new Float64Array(64), lb = new Float64Array(64);
      for (let m = 0; m < 64; m++) {
        la[m] = 10 * Math.log10(Math.max(pa[m]!, FLOOR * FLOOR));
        lb[m] = 10 * Math.log10(Math.max(pb[m]!, FLOOR * FLOOR));
        if (pa[m]! > FLOOR * FLOOR || pb[m]! > FLOOR * FLOOR) {
          melSum += Math.abs(la[m]! - lb[m]!);
          melCount++;
          any = true;
        }
      }
      if (any) {
        // The envelope's shape: the cosine transform of the band levels, without its first term (the level).
        let d = 0;
        for (let q = 1; q <= 12; q++) {
          let c = 0;
          for (let m = 0; m < 64; m++) c += (la[m]! - lb[m]!) * Math.cos((Math.PI * q * (m + 0.5)) / 64);
          d += (c * c * 2) / 64 / 64;
        }
        timbreSum += Math.sqrt(d);
        timbreCount++;
      }
      const s = spanOf(Math.min(t, durA - 1e-6));
      cellFrames[s] = cellFrames[s]! + 1;
      for (let band = 0; band < bands.length; band++) {
        const [lo, hi] = bandEdges[band]!;
        let sa = 0, sb = 0;
        for (let k = lo; k <= hi; k++) {
          sa += ma[k]! * ma[k]!;
          sb += mb[k]! * mb[k]!;
        }
        cellA[s]![band] = cellA[s]![band]! + sa;
        cellB[s]![band] = cellB[s]![band]! + sb;
      }
    }
    spectrum.push({ size, logDb: round(logCount ? logSum / logCount : 0, 3), convergence: round(norm > 0 ? Math.sqrt(diff / norm) : diff > 0 ? 1 : 0, 4) });
  }
  const melDb = melCount ? melSum / melCount : 0;
  const timbreDb = timbreCount ? timbreSum / timbreCount : 0;

  // 5. Pitch content.
  const ca = chroma(a), cb = same ? ca : chroma(moved);
  const cFps = sr / ca.hop;
  let chromaSum = 0, chromaCount = 0;
  let strongest = 0;
  for (let f = 0; f < ca.energy.length; f++) strongest = Math.max(strongest, ca.energy[f]!);
  for (let f = 0; f < cb.energy.length; f++) strongest = Math.max(strongest, cb.energy[f]!);
  for (let f = 0; f < ca.frames.length; f++) {
    const g = warp ? Math.round(toB(f / cFps) * cFps) : f;
    const va = ca.frames[f]!, ea = ca.energy[f]!;
    const vb = cb.frames[g], eb = cb.energy[g] ?? 0;
    const hasA = ea > 0.01 * strongest, hasB = eb > 0.01 * strongest && vb !== undefined;
    if (!hasA && !hasB) continue;
    chromaCount++;
    if (!hasA || !hasB) {
      chromaSum += 1;
      continue;
    }
    let dot = 0, na = 0, nb = 0;
    for (let k = 0; k < 12; k++) {
      dot += va[k]! * vb![k]!; na += va[k]! * va[k]!; nb += vb![k]! * vb![k]!;
    }
    chromaSum += 1 - dot / Math.sqrt(na * nb);
  }
  const chromaDistance = chromaCount ? chromaSum / chromaCount : 0;

  // 6. Onsets: each of `a`'s against the nearest free one of `b` within 50 ms.
  const onA = onsets(a).map((o) => o.t);
  const onB = same ? onA : onsets(moved).map((o) => toA(o.t)).filter((t) => t <= durA + 0.05);
  const usedB = new Uint8Array(onB.length);
  const missing: number[] = [];
  let hits = 0, timing = 0;
  for (const t of onA) {
    let best = -1;
    for (let i = 0; i < onB.length; i++) if (!usedB[i] && Math.abs(onB[i]! - t) <= 0.05 && (best < 0 || Math.abs(onB[i]! - t) < Math.abs(onB[best]! - t))) best = i;
    if (best < 0) missing.push(t);
    else {
      usedB[best] = 1;
      hits++;
      timing += Math.abs(onB[best]! - t);
    }
  }
  const extra = onB.filter((_, i) => !usedB[i]);
  const precision = onB.length ? hits / onB.length : 1, recall = onA.length ? hits / onA.length : 1;
  const f = onA.length === 0 && onB.length === 0 ? 1 : precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const meanErrorMs = hits ? (timing / hits) * 1000 : 0;

  // 7. Loudness over time (400 ms windows every 100 ms) and its range.
  const loudB = same ? loudA : measureLoudness(moved, false);
  let curveSum = 0, curveCount = 0;
  const activeA: number[] = [], activeB: number[] = [];
  const spanLoudA = new Float64Array(spans), spanLoudB = new Float64Array(spans), spanLoudCount = new Float64Array(spans);
  for (let i = 0; i < loudA.momentary.length; i++) {
    const j = warp ? Math.round(toB(i * 0.1) * 10) : i;
    const la = Math.max(-70, loudA.momentary[i]!), lb = Math.max(-70, loudB.momentary[j] ?? -70);
    if (la > -70) activeA.push(la);
    if (lb > -70) activeB.push(lb);
    if (la <= -70 && lb <= -70) continue;
    curveSum += Math.abs(la - lb);
    curveCount++;
    const s = spanOf(Math.min(i * 0.1 + 0.2, durA - 1e-6));
    spanLoudA[s] = spanLoudA[s]! + la;
    spanLoudB[s] = spanLoudB[s]! + lb;
    spanLoudCount[s] = spanLoudCount[s]! + 1;
  }
  const curveLu = curveCount ? curveSum / curveCount : 0;
  const rangeOf = (v: number[]) => (v.length > 1 ? percentile(v, 0.95) - percentile(v, 0.1) : 0);
  const rangeA = rangeOf(activeA), rangeB = rangeOf(activeB);

  // 8. The stereo image by band.
  const imageA = stereoImage(a, bands), imageB = same ? imageA : stereoImage(moved, bands);
  let stereoSum = 0, stereoWeight = 0;
  const totalPower = imageA.reduce((s, x) => s + x.power, 0) || 1;
  const bothMono = a.channels.length < 2 && moved.channels.length < 2;
  for (let band = 0; band < bands.length && !bothMono; band++) {
    const w = imageA[band]!.power / totalPower;
    if (w < 1e-4) continue;
    stereoSum += w * (Math.abs(imageA[band]!.corr - imageB[band]!.corr) + Math.min(2, Math.abs(imageA[band]!.sideDb - imageB[band]!.sideDb) / 12));
    stereoWeight += w;
  }

  const parts: Record<CompareKind, number> = {
    spectrum: spectrum.reduce((s, x) => s + 0.5 * (x.logDb / 12) + 0.5 * Math.min(1.5, x.convergence), 0) / spectrum.length,
    mel: melDb / 12,
    timbre: timbreDb / 6,
    chroma: chromaDistance / 0.5,
    onsets: 1 - f,
    loudness: curveLu / 6 + Math.abs(rangeA - rangeB) / 12,
    stereo: stereoWeight > 0 ? stereoSum / stereoWeight : 0,
  };
  const weights = { ...WEIGHTS, ...options.weights };
  let distance = 0, weightSum = 0;
  for (const kind of Object.keys(parts) as CompareKind[]) {
    parts[kind] = round(parts[kind], 4);
    distance += weights[kind] * parts[kind];
    weightSum += weights[kind];
  }

  // 9. The table.
  const table: CompareRow[] = [];
  let loudestCell = -Infinity;
  const cellDb = (cells: Float64Array[], s: number, band: number) => 10 * Math.log10(Math.max(cells[s]![band]! / Math.max(1, cellFrames[s]!), FLOOR * FLOOR));
  for (let s = 0; s < spans; s++) for (let band = 0; band < bands.length; band++) loudestCell = Math.max(loudestCell, cellDb(cellA, s, band), cellDb(cellB, s, band));
  for (let s = 0; s < spans; s++) {
    const from = round(spanEdges[s]!, 3), to = round(spanEdges[s + 1]!, 3);
    const bar = barOfSpan(s);
    const where = bar === undefined ? { from, to } : { from, to, bar };
    for (let band = 0; band < bands.length; band++) {
      const da = cellDb(cellA, s, band), db = cellDb(cellB, s, band);
      const louder = Math.max(da, db);
      // A difference counts by its size and by how loud the cell is in the piece (nothing under -50 dB of
      // the loudest cell).
      const score = Math.abs(da - db) * clamp((louder - (loudestCell - 50)) / 50, 0, 1);
      if (Math.abs(da - db) >= 1.5 && score >= 1) table.push({ kind: "spectrum", ...where, band: bands[band]!.name, a_db: round(da, 1), b_db: round(db, 1), score: round(score, 2) });
    }
    const miss = missing.filter((t) => t >= spanEdges[s]! && t < spanEdges[s + 1]!), more = extra.filter((t) => t >= spanEdges[s]! && t < spanEdges[s + 1]!);
    if (miss.length + more.length) table.push({ kind: "onset", ...where, missing_in_b: miss.map((t) => round(t, 3)), extra_in_b: more.map((t) => round(t, 3)), score: 6 * (miss.length + more.length) });
    if (spanLoudCount[s]! > 0) {
      const la = spanLoudA[s]! / spanLoudCount[s]!, lb = spanLoudB[s]! / spanLoudCount[s]!;
      if (Math.abs(la - lb) >= 2) table.push({ kind: "loudness", ...where, a_lufs: round(la, 1), b_lufs: round(lb, 1), score: round(Math.abs(la - lb), 2) });
    }
  }
  if (!(options.noPitch ?? false) && !same) {
    const pa = multiPitch(a), pb = multiPitch(moved);
    const pFps = sr / pa.hop;
    const held = (frames: typeof pa.frames, time: (f: number) => number) => {
      const counts: Map<number, number>[] = Array.from({ length: spans }, () => new Map());
      const sizes = new Float64Array(spans);
      frames.forEach((frame, i) => {
        const t = time(i);
        if (t < 0 || t >= durA) return;
        const s = spanOf(t);
        sizes[s] = sizes[s]! + 1;
        for (const p of frame) counts[s]!.set(Math.round(p.pitch), (counts[s]!.get(Math.round(p.pitch)) ?? 0) + 1);
      });
      return { counts, sizes };
    };
    const heldA = held(pa.frames, (i) => i / pFps), heldB = held(pb.frames, (i) => toA(i / pFps));
    // A pitch is in a span when it sounds for 0.2 s of it (or a quarter of a short span). It is missing from
    // the other sound only when it sounds there for under a third of that, so a pitch at the edge of being
    // found in both is not a difference.
    const only = (mine: typeof heldA, theirs: typeof heldA, s: number) => {
      const need = Math.max(2, Math.min(0.25 * mine.sizes[s]!, 0.2 * pFps));
      return [...mine.counts[s]!].filter(([p, n]) => n >= need && (theirs.counts[s]!.get(p) ?? 0) < need / 3).map(([p]) => p).sort((x, y) => x - y);
    };
    for (let s = 0; s < spans; s++) {
      const miss = only(heldA, heldB, s), more = only(heldB, heldA, s);
      if (miss.length + more.length === 0) continue;
      const from = round(spanEdges[s]!, 3), to = round(spanEdges[s + 1]!, 3);
      const bar = barOfSpan(s);
      table.push({ kind: "pitch", ...(bar === undefined ? { from, to } : { from, to, bar }), missing_in_b: miss.map(pitchName), extra_in_b: more.map(pitchName), score: 6 * (miss.length + more.length) });
    }
  }
  const stereoDetail = bothMono ? [] : bands.map((band, i) => ({ band: band.name, a_corr: round(imageA[i]!.corr, 3), b_corr: round(imageB[i]!.corr, 3), a_side_db: round(imageA[i]!.sideDb, 1), b_side_db: round(imageB[i]!.sideDb, 1) })).filter((_, i) => imageA[i]!.power / totalPower >= 1e-4);
  for (const row of stereoDetail) {
    const score = 20 * Math.abs(row.a_corr - row.b_corr) + Math.abs(row.a_side_db - row.b_side_db);
    if (Math.abs(row.a_corr - row.b_corr) > 0.15 || Math.abs(row.a_side_db - row.b_side_db) > 3) table.push({ kind: "stereo", from: 0, to: round(durA, 3), ...row, score: round(score, 2) });
  }
  table.sort((x, y) => y.score - x.score);

  return {
    distance: round(distance / weightSum, 4),
    parts,
    aligned: { offset: round(offset, 4), gainDb: round(gainDb, 2), ...(warp ? { warp: warp.map((p) => [round(p[0], 3), round(p[1] + offset, 3)] as [number, number]), tempoRatio } : {}) },
    detail: {
      spectrum,
      melDb: round(melDb, 3),
      timbreDb: round(timbreDb, 3),
      chroma: round(chromaDistance, 4),
      onsets: { precision: round(precision, 3), recall: round(recall, 3), f: round(f, 3), meanErrorMs: round(meanErrorMs, 1), a: onA.length, b: onB.length },
      loudness: { a_lufs: round(Math.max(-70, loudA.lufs), 2), b_lufs: round(Math.max(-70, loudB0.lufs), 2), curveLu: round(curveLu, 3), a_range: round(rangeA, 2), b_range: round(rangeB, 2) },
      stereo: stereoDetail,
    },
    table: table.slice(0, options.rows ?? 40),
  };
}
