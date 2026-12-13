// Time: the tempo (and its curve when it changes), the beats, the bar they are counted in, and where onsets
// sit against the grid.
import type { Pcm } from "../performance";
import { clamp, durationOf, median, parabola, round } from "./common";
import { onsetEnvelope, type Onset } from "./onsets";
import { chroma } from "./spectra";

export interface TempoOptions {
  /** Default 50..220. */
  minBpm?: number;
  maxBpm?: number;
  /** The tempo that is preferred between a rate, its half and its double. Default 120. */
  preferBpm?: number;
}

export interface Tempo {
  /** Beats per minute over the whole sound. */
  bpm: number;
  /** 0..1: the autocorrelation at the beat period against the envelope's own power. */
  confidence: number;
  /** `[seconds, bpm]` every 2 s when the tempo moves by more than 4%; none for a steady tempo. */
  curve?: [number, number][];
}

export interface Beats {
  tempo: Tempo;
  /** Seconds of every beat. */
  beats: number[];
  /** Seconds of the first beat of every bar. */
  downbeats: number[];
  meter: { beatsPerBar: 2 | 3 | 4; confidence: number };
}

interface Envelope {
  values: Float32Array;
  fps: number;
}

// The onset envelope with its local mean taken off, so a loud passage does not outweigh a quiet one.
function beatEnvelope(pcm: Pcm): Envelope {
  const env = onsetEnvelope(pcm);
  const fps = pcm.sampleRate / env.hop;
  const n = env.values.length;
  const half = Math.round(0.5 * fps);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + env.values[i]!;
  const values = new Float32Array(n);
  let power = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
    values[i] = Math.max(0, env.values[i]! - (prefix[b]! - prefix[a]!) / (b - a));
    power += values[i]! * values[i]!;
  }
  const scale = Math.sqrt(power / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) values[i] = values[i]! / scale;
  return { values, fps };
}

function autocorrelation(x: Float32Array, from: number, to: number, maxLag: number): Float64Array {
  const ac = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = Math.max(from, lag); i < to; i++) s += x[i]! * x[i - lag]!;
    ac[lag] = s / Math.max(1, to - Math.max(from, lag));
  }
  return ac;
}

// The period in frames that the autocorrelation prefers, with the half-period's support added (Ellis, 2007) and
// a log-normal weight around the preferred tempo.
function periodOf(ac: Float64Array, fps: number, o: Required<TempoOptions>, near?: number): { period: number; strength: number } {
  const lo = Math.max(2, Math.floor((60 * fps) / o.maxBpm));
  const hi = Math.min(ac.length - 2, Math.ceil((60 * fps) / o.minBpm));
  const at = (lag: number) => {
    const i = Math.floor(lag);
    return i + 1 < ac.length ? ac[i]! + (ac[i + 1]! - ac[i]!) * (lag - i) : 0;
  };
  let best = lo, bestScore = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    const octaves = Math.log2((60 * fps) / lag / (near ?? o.preferBpm));
    const weight = Math.exp(-0.5 * (octaves / (near ? 0.15 : 0.9)) ** 2);
    const score = weight * (ac[lag]! + 0.5 * at(2 * lag) + 0.25 * at(lag / 2 + lag));
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  const p = parabola(ac[best - 1]!, ac[best]!, ac[best + 1]!);
  return { period: best + p.offset, strength: ac[0]! > 0 ? clamp(p.value / ac[0]!, 0, 1) : 0 };
}

const defaults = (o: TempoOptions): Required<TempoOptions> => ({ minBpm: o.minBpm ?? 50, maxBpm: o.maxBpm ?? 220, preferBpm: o.preferBpm ?? 120 });

function tempoOf(env: Envelope, options: TempoOptions): { tempo: Tempo; periods: Float32Array } {
  const o = defaults(options);
  const n = env.values.length;
  const maxLag = Math.min(n - 1, Math.ceil((60 * env.fps) / o.minBpm) * 2 + 2);
  const whole = periodOf(autocorrelation(env.values, 0, n, maxLag), env.fps, o);
  const bpm = (60 * env.fps) / whole.period;
  const periods = new Float32Array(n).fill(whole.period);
  const tempo: Tempo = { bpm, confidence: whole.strength };
  // The tempo in 8 s windows every 2 s, each sought near the whole sound's tempo.
  const span = Math.round(8 * env.fps), step = Math.round(2 * env.fps);
  if (n < span * 2) return { tempo, periods };
  const local: { at: number; period: number }[] = [];
  for (let start = 0; start + span <= n; start += step) {
    const found = periodOf(autocorrelation(env.values, start, start + span, maxLag), env.fps, o, bpm);
    local.push({ at: start + span / 2, period: found.strength > 0.1 ? found.period : NaN });
  }
  const known = local.filter((l) => !Number.isNaN(l.period));
  if (known.length < 3) return { tempo, periods };
  // A median of three removes one window that locked to a wrong period.
  const smooth = known.map((l, i) => ({ at: l.at, period: median([known[Math.max(0, i - 1)]!.period, l.period, known[Math.min(known.length - 1, i + 1)]!.period]) }));
  const ratios = smooth.map((l) => l.period / whole.period);
  if (Math.max(...ratios) / Math.min(...ratios) < 1.04) return { tempo, periods };
  tempo.curve = smooth.map((l) => [round(l.at / env.fps, 2), round((60 * env.fps) / l.period, 2)]);
  for (let i = 0, k = 0; i < n; i++) {
    while (k + 1 < smooth.length && smooth[k + 1]!.at <= i) k++;
    const a = smooth[k]!, b = smooth[Math.min(smooth.length - 1, k + 1)]!;
    periods[i] = b.at === a.at || i <= a.at ? a.period : i >= b.at ? b.period : a.period + ((b.period - a.period) * (i - a.at)) / (b.at - a.at);
  }
  return { tempo, periods };
}

export function tempo(pcm: Pcm, options: TempoOptions = {}): Tempo {
  return beats(pcm, options).tempo;
}

// Dynamic programming over the envelope (Ellis, 2007): the best sequence of beats is the one whose envelope
// values, less a cost for each interval's distance from the period (in log ratio), sum highest.
function track(env: Envelope, periods: Float32Array): number[] {
  const n = env.values.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const tightness = 100;
  for (let t = 0; t < n; t++) {
    const period = periods[t]!;
    let best = 0, from = -1;
    for (let prev = Math.max(0, Math.round(t - 2 * period)); prev <= t - Math.round(period / 2) && prev >= 0; prev++) {
      const cost = score[prev]! - tightness * Math.log((t - prev) / period) ** 2;
      if (from < 0 || cost > best) {
        best = cost;
        from = prev;
      }
    }
    score[t] = env.values[t]! + (from >= 0 ? Math.max(best, 0) : 0);
    back[t] = from >= 0 && best > 0 ? from : -1;
  }
  let end = n - 1;
  const tail = Math.max(0, n - Math.round(periods[n - 1]!) - 1);
  for (let t = tail; t < n; t++) if (score[t]! > score[end]!) end = t;
  const frames: number[] = [];
  for (let t = end; t >= 0; t = back[t]!) frames.push(t);
  frames.reverse();
  // Beats before the first sound and after the last hold no envelope: they are cut where it stays near zero.
  const strong = frames.map((f) => env.values[f]!);
  const floor = 0.1 * median(strong);
  let a = 0, b = frames.length;
  while (a < b && strong[a]! < floor) a++;
  while (b > a && strong[b - 1]! < floor) b--;
  return frames.slice(a, b);
}

/** The tempo, the beats (Ellis, 2007), and the bar: the count of 2, 3 or 4 and its first beat are the ones on
 *  which accents and changes of harmony fall most regularly (after Goto & Muraoka, 1999). */
export function beats(pcm: Pcm, options: TempoOptions = {}): Beats {
  const env = beatEnvelope(pcm);
  const { tempo: found, periods } = tempoOf(env, options);
  const none: Beats = { tempo: { bpm: 0, confidence: 0 }, beats: [], downbeats: [], meter: { beatsPerBar: 4, confidence: 0 } };
  if (found.confidence <= 0 || !Number.isFinite(found.bpm)) return none;
  const frames = track(env, periods);
  if (frames.length < 2) return none;
  const times = frames.map((f) => {
    const p = f > 0 && f < env.values.length - 1 && env.values[f]! >= env.values[f - 1]! && env.values[f]! >= env.values[f + 1]! ? parabola(env.values[f - 1]!, env.values[f]!, env.values[f + 1]!).offset : 0;
    return (f + p) / env.fps;
  });
  // On a steady tempo the beats' own spacing gives the rate more finely than an autocorrelation lag does.
  if (!found.curve && times.length >= 4) {
    const n = times.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      sx += i; sy += times[i]!; sxx += i * i; sxy += i * times[i]!;
    }
    found.bpm = 60 / ((n * sxy - sx * sy) / (n * sxx - sx * sx));
  }
  found.bpm = round(found.bpm, 2);
  found.confidence = round(found.confidence, 3);
  const meter = meterOf(pcm, env, frames, times);
  return { tempo: found, beats: times.map((t) => round(t, 4)), downbeats: times.filter((_, i) => i % meter.beatsPerBar === meter.first).map((t) => round(t, 4)), meter: { beatsPerBar: meter.beatsPerBar, confidence: round(meter.confidence, 3) } };
}

function meterOf(pcm: Pcm, env: Envelope, frames: number[], times: number[]): { beatsPerBar: 2 | 3 | 4; first: number; confidence: number } {
  const n = times.length;
  if (n < 8) return { beatsPerBar: 4, first: 0, confidence: 0 };
  const accent = frames.map((f) => Math.max(env.values[f]!, env.values[Math.max(0, f - 1)]!, env.values[Math.min(env.values.length - 1, f + 1)]!));
  const c = chroma(pcm);
  const perSecond = pcm.sampleRate / c.hop;
  const spans = times.map((t, i) => {
    const sum = new Float64Array(12);
    const to = i + 1 < n ? times[i + 1]! : t + (t - times[i - 1]!);
    for (let f = Math.max(0, Math.round(t * perSecond)); f < Math.min(c.frames.length, Math.round(to * perSecond)); f++) for (let k = 0; k < 12; k++) sum[k] = sum[k]! + c.frames[f]![k]! * c.energy[f]!;
    return sum;
  });
  const change = spans.map((s, i) => {
    if (i === 0) return 0;
    const p = spans[i - 1]!;
    let dot = 0, a = 0, b = 0;
    for (let k = 0; k < 12; k++) {
      dot += s[k]! * p[k]!; a += s[k]! * s[k]!; b += p[k]! * p[k]!;
    }
    return a > 0 && b > 0 ? 1 - dot / Math.sqrt(a * b) : 0;
  });
  const z = (x: number[]) => {
    const m = x.reduce((s, v) => s + v, 0) / x.length;
    const sd = Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / x.length) || 1;
    return x.map((v) => (v - m) / sd);
  };
  const za = z(accent), zc = z(change);
  const feature = za.map((v, i) => v + zc[i]!);
  const scoreOf = (m: number, first: number) => {
    let on = 0, onCount = 0, off = 0, offCount = 0;
    for (let i = 0; i < n; i++) {
      if (i % m === first) { on += feature[i]!; onCount++; } else { off += feature[i]!; offCount++; }
    }
    return on / Math.max(1, onCount) - off / Math.max(1, offCount);
  };
  const best = ([2, 3, 4] as const).map((m) => {
    let first = 0;
    for (let p = 1; p < m; p++) if (scoreOf(m, p) > scoreOf(m, first)) first = p;
    return { beatsPerBar: m, first, score: scoreOf(m, first) };
  });
  const [two, three, four] = best as [typeof best[0], typeof best[0], typeof best[0]];
  // A bar of four also scores as a bar of two; four must be clearly better to be the answer.
  const duple = four.score > 1.15 * two.score ? four : two;
  const chosen = three.score > duple.score ? three : duple;
  const other = chosen === three ? duple : three;
  return { beatsPerBar: chosen.beatsPerBar, first: chosen.first, confidence: chosen.score > 0 ? clamp((chosen.score - Math.max(0, other.score)) / chosen.score, 0, 1) : 0 };
}

export interface SwingSlot {
  /** Where the slot is in the beat, 0..1 (0 is the beat, 0.5 its half). */
  position: number;
  count: number;
  /** Mean signed distance of the onsets from the slot, ms (positive is late). */
  meanMs: number;
  stdMs: number;
}

export interface Swing {
  /** Long over short of the two halves of a beat: 1 is straight, 2 is a triplet swing. From the onsets between
   *  0.375 and 0.72 of a beat; 1 when there are none. */
  ratio: number;
  /** Where the off-beat sits in the beat, 0..1 (0.5 straight, 0.667 triplet swing). */
  offbeat: number;
  /** The onsets by the nearest half of a beat, and by the nearest quarter of a beat. */
  halves: SwingSlot[];
  quarters: SwingSlot[];
}

/** Where onsets sit against the beat grid (microtiming). */
export function swing(onsetTimes: readonly (number | Onset)[], beatTimes: readonly number[]): Swing {
  const positions: { pos: number; period: number }[] = [];
  let b = 0;
  for (const o of onsetTimes) {
    const t = typeof o === "number" ? o : o.t;
    while (b + 1 < beatTimes.length && beatTimes[b + 1]! <= t) b++;
    if (b + 1 >= beatTimes.length || t < beatTimes[b]!) continue;
    const period = beatTimes[b + 1]! - beatTimes[b]!;
    positions.push({ pos: (t - beatTimes[b]!) / period, period });
  }
  const table = (slots: number): SwingSlot[] =>
    Array.from({ length: slots }, (_, s) => {
      const errors: number[] = [];
      for (const p of positions) {
        let d = p.pos - s / slots;
        if (d > 0.5) d -= 1;
        if (Math.abs(d) <= 0.5 / slots) errors.push(d * p.period * 1000);
      }
      const m = errors.reduce((a, v) => a + v, 0) / Math.max(1, errors.length);
      return { position: s / slots, count: errors.length, meanMs: round(m, 1), stdMs: round(Math.sqrt(errors.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(1, errors.length)), 1) };
    });
  const off = positions.filter((p) => p.pos > 0.375 && p.pos < 0.72).map((p) => p.pos);
  const offbeat = off.length ? median(off) : 0.5;
  return { ratio: round(offbeat / (1 - offbeat), 3), offbeat: round(offbeat, 3), halves: table(2), quarters: table(4) };
}

/** The bar and the beat of a time: `[bar, beat]` from 1, with the fraction of the beat. Before the first
 *  downbeat the bar is 0. */
export function barOf(grid: Pick<Beats, "beats" | "downbeats">, t: number): [number, number] {
  let bar = 0;
  while (bar < grid.downbeats.length && grid.downbeats[bar]! <= t + 1e-6) bar++;
  const start = bar > 0 ? grid.downbeats[bar - 1]! : -Infinity;
  let beat = 0, last = start;
  for (const b of grid.beats) {
    if (b < start - 1e-6) continue;
    if (b > t + 1e-6) break;
    beat++;
    last = b;
  }
  const next = grid.beats.find((x) => x > t + 1e-6);
  const fraction = next !== undefined && Number.isFinite(last) && next > last ? (t - last) / (next - last) : 0;
  return [bar, round(Math.max(1, beat) + fraction, 2)];
}

export const durationInBars = (grid: Beats, pcm: Pcm) => (grid.tempo.bpm > 0 ? (durationOf(pcm) * grid.tempo.bpm) / 60 / grid.meter.beatsPerBar : 0);
