// The shape of one tone: how a single note of known pitch is made over its life. Each partial's level and
// frequency frame by frame, the stretch of the partials, the level in half-octave bands over time (the attack's
// noise and the spectral envelope), the share of the sound that is not a partial, the pitch's motion (vibrato,
// glide, jitter) and the note's own level curve (attack, decay, release). `toneDistance` holds two tones to each
// other on these readings: it is what an instrument's notes are fitted to real notes with, and what a test holds a
// preset to (docs/music.md § the shape of a tone).
//
// The note is alone in the sound, and its pitch is known to a semitone: this is not a transcription.
import { fft, window } from "../fft";
import { median } from "./common";

/** Seconds after the onset at which a tone's levels are compared. */
export const TONE_TIMES = [0.005, 0.01, 0.02, 0.04, 0.07, 0.12, 0.2, 0.35, 0.6, 1, 1.5, 2.2, 3] as const;
/** The band edges of the band-time matrix: half octaves from 31.25 Hz to 16 kHz. */
export const TONE_BAND_EDGES: readonly number[] = Array.from({ length: 19 }, (_, i) => 31.25 * 2 ** (i / 2));
/** The spans of the band-time matrix, in seconds from the onset. */
export const TONE_SPANS: readonly (readonly [number, number])[] = [[-0.01, 0.01], [0.01, 0.03], [0.03, 0.08], [0.08, 0.2], [0.2, 0.5], [0.5, 1], [1, 2], [2, 3]];
const FLOOR_DB = -60;
const HOP = 0.005;

export interface ToneOptions {
  /** The note's pitch in hertz, within a semitone. */
  hz: number;
  /** Seconds at which the player lets go (a key up, a bow lifted), from the start of the sound, when it is known. */
  off?: number;
  /** The most partials read. Default 40. */
  partials?: number;
}

export interface ToneShape {
  sampleRate: number;
  /** The fundamental as read, in hertz. */
  hz: number;
  /** B of f_k = k·f₁·√(1 + B·(k² − 1)): how far a stiff string's partials run sharp. */
  stretch: number;
  /** Seconds from the start of the sound to the note's start: where its level first passes −30 dB under its top. */
  onset: number;
  /** Seconds from the start of the sound to where the player lets go: given, or read (the last moment the level is
   *  within 12 dB of its median). */
  off: number;
  /** Seconds between frames of `level`, `tracks`, `cents`. Frame 0 is at the onset. */
  dt: number;
  /** The note's level per frame (RMS over 10 ms), linear. */
  level: Float32Array;
  /** The top of `level`. */
  peak: number;
  /** Seconds the level takes from a tenth to nine tenths of the level its attack reaches. */
  attack: number;
  /** Seconds from the onset to the attack's end: where the level stops rising fast (under 1.5 dB in the next
   *  50 ms). A level that rises after it is the player's swell. Half a second at most. */
  settled: number;
  /** `tracks[k][frame]`: the amplitude of partial k + 1. A partial over 0.45 of the sample rate has no track. */
  tracks: Float32Array[];
  /** Cents of the fundamental from `hz` per frame (read on the strongest of the first five partials); NaN where no
   *  partial stands 40 dB over the floor. */
  cents: Float32Array;
  /** `bands[span][band]`: dB of the level in each half-octave band over each span of `TONE_SPANS`, against `peak`;
   *  NaN where the note has ended or the band is over the sample rate's half. */
  bands: Float32Array[];
  /** `noise[frame][band]`: the power in each band that is between the partials (scaled to the whole band), per
   *  20 ms frame from the onset; `noiseDt` apart. */
  noise: Float32Array[];
  noiseDt: number;
  /** dB of what is between the partials against the partials, over the first 60 ms and from 0.2 s to the let-go. */
  noiseAttackDb: number;
  noiseSustainDb: number;
  /** The vibrato over the held part: its rate, its depth (half the swing, in cents), and seconds from the onset
   *  to where it reaches half its depth. A depth under 3 cents is no vibrato. */
  vibrato: { hz: number; cents: number; delay: number };
  /** Cents the pitch starts from, against the held pitch (the median from 20 to 60 ms after the onset). */
  glide: number;
  /** Cents of pitch motion that is not the vibrato (standard deviation over the held part). */
  jitter: number;
  /** Seconds the level takes to fall 30 dB after the let-go; NaN when the sound ends sooner or never falls so far. */
  release: number;
}

const db = (a: number) => 20 * Math.log10(Math.max(a, 1e-10));

interface Frames {
  size: number;
  n: number;
  perBin: number;
  /** A sine of amplitude 1 reads 1 at its bin. */
  mags(centre: number): Float64Array;
}

function framer(x: Float32Array, sampleRate: number, length: number, name: "hann" | "blackman", pad: number): Frames {
  const n = Math.max(16, Math.round(length));
  const size = 2 ** Math.ceil(Math.log2(n * pad));
  const w = window(name, n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += w[i]!;
  const plan = fft(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const out = new Float64Array(size / 2);
  return {
    size, n, perBin: sampleRate / size,
    mags(centre) {
      re.fill(0);
      im.fill(0);
      const start = Math.round(centre) - (n >> 1);
      for (let i = 0; i < n; i++) {
        const j = start + i;
        re[i] = j >= 0 && j < x.length ? x[j]! * w[i]! : 0;
      }
      plan.forward(re, im);
      for (let k = 0; k < size / 2; k++) out[k] = (2 * Math.hypot(re[k]!, im[k]!)) / sum;
      return out;
    },
  };
}

/** The strongest bin within `width` hertz of `hz`: its frequency and amplitude by a parabola through the log magnitudes. */
function peak(mags: Float64Array, perBin: number, hz: number, width: number): { hz: number; amp: number } {
  const lo = Math.max(1, Math.ceil((hz - width) / perBin)), hi = Math.min(mags.length - 2, Math.floor((hz + width) / perBin));
  if (hi < lo) return { hz, amp: 0 };
  let k = lo;
  for (let i = lo; i <= hi; i++) if (mags[i]! > mags[k]!) k = i;
  const a = Math.log(mags[k - 1]! + 1e-30), b = Math.log(mags[k]! + 1e-30), c = Math.log(mags[k + 1]! + 1e-30);
  const denom = a - 2 * b + c;
  const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  return { hz: (k + shift) * perBin, amp: Math.exp(b - 0.25 * (a - c) * shift) };
}

function levelOf(x: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.round(HOP * sampleRate), half = Math.round(0.005 * sampleRate);
  const frames = Math.floor(x.length / hop);
  const out = new Float32Array(frames);
  // A running sum of squares: each frame is the RMS of 10 ms around its centre.
  const cum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) cum[i + 1] = cum[i]! + x[i]! * x[i]!;
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f * hop - half), b = Math.min(x.length, f * hop + half);
    out[f] = Math.sqrt((cum[b]! - cum[a]!) / Math.max(1, b - a));
  }
  return out;
}

/** Reads the shape of the one note in `x`. */
export function toneShape(x: Float32Array, sampleRate: number, options: ToneOptions): ToneShape {
  const hop = Math.round(HOP * sampleRate);
  const dt = hop / sampleRate;
  const whole = levelOf(x, sampleRate);
  let top = 0;
  for (const v of whole) top = Math.max(top, v);
  let first = 0;
  while (first < whole.length - 1 && whole[first]! < top * 10 ** (-30 / 20)) first++;
  const onsetFrame = first;
  const onset = onsetFrame * dt;
  const level = whole.subarray(onsetFrame);
  const frames = level.length;

  // The let-go.
  const held = Array.from(level).filter((v) => v > top * 0.05);
  const mid = held.length ? median(held) : top;
  let offFrame = frames - 1;
  if (options.off !== undefined) offFrame = Math.max(1, Math.min(frames - 1, Math.round((options.off - onset) / dt)));
  else while (offFrame > 1 && level[offFrame]! < mid * 10 ** (-12 / 20)) offFrame--;
  const off = onset + offFrame * dt;

  // The attack ends where the level stops rising fast: the first frame from which it gains under 1.5 dB in the
  // next 50 ms (and is over a tenth of the top). What rises after that is the player's swell, not the attack.
  const early = Math.min(frames, Math.round(0.5 / dt));
  const ahead = Math.round(0.05 / dt);
  let settledFrame = Math.max(0, early - 1);
  for (let f = 1; f + ahead < early; f++) {
    if (level[f]! > 0.1 * top && level[f + ahead]! < level[f]! * 10 ** (1.5 / 20)) {
      settledFrame = f;
      break;
    }
  }
  // The level the attack reaches: the most from there over the next 50 ms.
  let earlyTop = 0;
  for (let f = settledFrame; f <= Math.min(frames - 1, settledFrame + ahead); f++) earlyTop = Math.max(earlyTop, level[f]!);
  const cross = (share: number) => {
    for (let f = 0; f <= settledFrame + ahead && f < frames; f++) {
      if (level[f]! >= share * earlyTop) {
        if (f === 0) {
          // Before the onset frame: read back in the whole curve.
          let g = onsetFrame;
          while (g > 0 && whole[g - 1]! >= share * earlyTop) g--;
          const a = g > 0 ? whole[g - 1]! : 0, b = whole[g]!;
          return (g - onsetFrame - (b > a ? (b - share * earlyTop) / (b - a) : 0)) * dt;
        }
        const a = level[f - 1]!, b = level[f]!;
        return (f - (b > a ? (b - share * earlyTop) / (b - a) : 0)) * dt;
      }
    }
    return (settledFrame + ahead) * dt;
  };
  const attack = Math.max(0.0005, cross(0.9) - cross(0.1));
  const settled = settledFrame * dt;

  // The fundamental and the stretch, from the mean spectrum of the note's first strong half second.
  const nominal = options.hz;
  const long = framer(x, sampleRate, Math.min(0.25, Math.max(0.04, 12 / nominal)) * sampleRate, "blackman", 4);
  const meanMags = new Float64Array(long.size / 2);
  {
    const from = onsetFrame + Math.round(Math.min(0.06, (offFrame * dt) / 4) / dt);
    const to = Math.min(onsetFrame + offFrame, from + Math.round(0.5 / dt));
    let count = 0;
    for (let f = from; f <= to; f += 4) {
      const m = long.mags(f * hop);
      for (let k = 0; k < m.length; k++) meanMags[k] = meanMags[k]! + m[k]! * m[k]!;
      count++;
    }
    for (let k = 0; k < meanMags.length; k++) meanMags[k] = Math.sqrt(meanMags[k]! / Math.max(1, count));
  }
  const nyquist = 0.45 * sampleRate;
  let hz = nominal;
  {
    // The pitch from the strongest of the first four partials, each within 70 cents of its place.
    let best = 0, at = nominal;
    for (let k = 1; k <= 4 && k * nominal < nyquist; k++) {
      const p = peak(meanMags, long.perBin, k * nominal, k * nominal * 0.041);
      if (p.amp > best * (k === 1 ? 1 : 1.5)) [best, at] = [p.amp, p.hz / k];
    }
    hz = at;
  }
  let stretch = 0;
  {
    // Partial by partial, each looked for where the stretch so far puts it; B by least squares on (f_k/(k·f₁))² − 1 = B·(k² − 1).
    let num = 0, den = 0, f1 = hz;
    const f1Peak = peak(meanMags, long.perBin, hz, hz * 0.03);
    if (f1Peak.amp > 0) f1 = f1Peak.hz;
    let strongest = 0;
    for (let k = 1; k <= 60 && k * f1 < nyquist; k++) strongest = Math.max(strongest, peak(meanMags, long.perBin, k * f1, f1 * 0.3).amp);
    for (let k = 2; k <= 60; k++) {
      const want = f1 * k * Math.sqrt(1 + stretch * (k * k - 1));
      if (want > nyquist) break;
      const p = peak(meanMags, long.perBin, want, Math.min(f1 * 0.3, want * 0.02));
      if (p.amp < strongest * 10 ** (-50 / 20)) continue;
      const y = (p.hz / (k * f1)) ** 2 - 1, w = p.amp * (k * k - 1);
      num += w * y;
      den += w * (k * k - 1);
      if (k >= 6) stretch = Math.max(0, num / den);
    }
    if (stretch < 2e-6) stretch = 0;
    hz = f1;
  }

  // The partials' tracks.
  const count = Math.min(options.partials ?? 40, Math.floor(nyquist / hz));
  const short = framer(x, sampleRate, Math.min(0.2, Math.max(0.012, 4 / hz)) * sampleRate, "hann", 2);
  const tracks = Array.from({ length: count }, () => new Float32Array(frames));
  const cents = new Float32Array(frames).fill(NaN);
  const place = new Float64Array(count);
  for (let k = 0; k < count; k++) place[k] = hz * (k + 1) * Math.sqrt(1 + stretch * ((k + 1) ** 2 - 1));
  const reach = Math.min(hz * 0.35, Math.max(hz * 0.06, short.perBin * 1.5));
  for (let f = 0; f < frames; f++) {
    const m = short.mags((onsetFrame + f) * hop);
    let bestAmp = 0, bestCents = NaN, total = 0;
    for (let k = 0; k < count; k++) {
      if (place[k]! > nyquist) continue;
      const p = peak(m, short.perBin, place[k]!, reach);
      tracks[k]![f] = p.amp;
      total += p.amp * p.amp;
      if (k < 5 && p.amp > bestAmp) [bestAmp, bestCents] = [p.amp, 1200 * Math.log2(p.hz / place[k]!)];
    }
    if (bestAmp > 0 && bestAmp > 0.03 * Math.sqrt(total) && level[f]! > top * 0.01) cents[f] = bestCents;
  }

  // The band-time matrix, from 10 ms windows.
  const bandCount = TONE_BAND_EDGES.length - 1;
  const quick = framer(x, sampleRate, 0.012 * sampleRate, "hann", 2);
  const quickPower: Float64Array[] = [];
  const lastTime = Math.min(frames * dt, TONE_SPANS.at(-1)![1]);
  const quickHop = 0.004;
  for (let t = TONE_SPANS[0]![0]; t < lastTime; t += quickHop) {
    const m = quick.mags((onset + t) * sampleRate);
    const powers = new Float64Array(bandCount);
    for (let b = 0; b < bandCount; b++) {
      const lo = Math.max(1, Math.round(TONE_BAND_EDGES[b]! / quick.perBin)), hi = Math.min(m.length, Math.round(TONE_BAND_EDGES[b + 1]! / quick.perBin));
      for (let k = lo; k < hi; k++) powers[b] = powers[b]! + m[k]! * m[k]!;
      // The bins of a padded Hann window overlap: one sine's power is spread over 1.5 · pad bins.
      powers[b] = powers[b]! / (1.5 * 2) / 2;
    }
    quickPower.push(powers);
  }
  const bands = TONE_SPANS.map(([from, to]) => {
    const out = new Float32Array(bandCount).fill(NaN);
    const a = Math.max(0, Math.round((from - TONE_SPANS[0]![0]) / quickHop)), b = Math.min(quickPower.length, Math.round((to - TONE_SPANS[0]![0]) / quickHop));
    if (b - a < 1 || from > offFrame * dt + 1) return out;
    for (let band = 0; band < bandCount; band++) {
      if (TONE_BAND_EDGES[band + 1]! > nyquist * 1.05) continue;
      let sum = 0;
      for (let i = a; i < b; i++) sum += quickPower[i]![band]!;
      out[band] = Math.max(FLOOR_DB, 10 * Math.log10(Math.max(sum / (b - a), 1e-20)) - db(top));
    }
    return out;
  });

  // What is between the partials.
  const noiseDt = 0.02;
  const noise: Float32Array[] = [];
  let attackNoise = 0, attackAll = 0, heldNoise = 0, heldAll = 0;
  {
    const lobe = (3 * sampleRate) / long.n; // a Blackman window's main lobe, to its first zero
    const guard = lobe * 1.15;
    const end = Math.min(frames * dt, 3.2);
    for (let t = 0; t < end; t += noiseDt) {
      const m = long.mags((onset + t) * sampleRate);
      const row = new Float32Array(bandCount);
      // The partials are where the pitch is now: a vibrato carries them with it.
      const now = cents[Math.min(frames - 1, Math.round(t / dt))]!;
      const f1 = Number.isNaN(now) ? hz : hz * 2 ** (now / 1200);
      let frameNoise = 0, frameAll = 0;
      for (let b = 0; b < bandCount; b++) {
        const lo = Math.max(1, Math.round(TONE_BAND_EDGES[b]! / long.perBin)), hi = Math.min(m.length, Math.round(TONE_BAND_EDGES[b + 1]! / long.perBin));
        let between = 0, betweenBins = 0, all = 0;
        for (let k = lo; k < hi; k++) {
          const f = k * long.perBin;
          const p = m[k]! * m[k]!;
          all += p;
          // The nearest partial's place.
          const n = Math.max(1, Math.round(f / f1));
          const near = f1 * n * Math.sqrt(1 + stretch * (n * n - 1));
          if (Math.abs(f - near) > guard && f > hz * 0.5 + guard) {
            between += p;
            betweenBins++;
          } else if (f <= hz * 0.5 + guard && f < hz - guard) {
            between += p;
            betweenBins++;
          }
        }
        const bins = hi - lo;
        const scaled = betweenBins > 0 ? (between * bins) / betweenBins : 0;
        // Power per band: a Blackman window's bins overlap by its noise bandwidth (1.73) times the padding.
        row[b] = scaled / (1.73 * 4) / 2;
        frameNoise += Math.min(scaled, all);
        frameAll += all;
      }
      noise.push(row);
      if (t < 0.06) {
        attackNoise += frameNoise;
        attackAll += frameAll;
      } else if (t >= 0.2 && t <= offFrame * dt) {
        heldNoise += frameNoise;
        heldAll += frameAll;
      }
    }
  }
  const share = (n: number, all: number) => (all > 0 ? Math.max(FLOOR_DB, 10 * Math.log10(Math.max(n, 1e-30) / Math.max(all - n, 1e-30))) : FLOOR_DB);

  // The pitch's motion over the held part.
  const from = Math.min(Math.round(0.15 / dt), offFrame >> 1), to = offFrame;
  const heldCents: number[] = [];
  for (let f = from; f < to; f++) if (!Number.isNaN(cents[f]!)) heldCents.push(cents[f]!);
  const centre = heldCents.length ? median(heldCents) : 0;
  // The glide is read from 20 to 60 ms: before that, a struck tone's reading is its blow.
  const startCents: number[] = [];
  for (let f = Math.round(0.02 / dt); f < Math.min(from, Math.round(0.06 / dt) + 1); f++) if (!Number.isNaN(cents[f]!) && level[f]! > top * 0.1) startCents.push(cents[f]!);
  const glide = startCents.length >= 3 && heldCents.length ? median(startCents) - centre : 0;
  let vibrato = { hz: 0, cents: 0, delay: 0 };
  let jitter = 0;
  if (heldCents.length >= Math.round(0.4 / dt)) {
    // Detrended by a 0.4 s running mean, then the strongest sine between 3 and 9 Hz.
    const series = new Float64Array(to - from);
    let lastSeen = centre;
    for (let f = from; f < to; f++) {
      if (!Number.isNaN(cents[f]!)) lastSeen = cents[f]!;
      series[f - from] = lastSeen;
    }
    const span = Math.round(0.2 / dt);
    const flat = new Float64Array(series.length);
    for (let i = 0; i < series.length; i++) {
      let sum = 0, n = 0;
      for (let j = Math.max(0, i - span); j <= Math.min(series.length - 1, i + span); j++) {
        sum += series[j]!;
        n++;
      }
      flat[i] = series[i]! - sum / n;
    }
    let best = 0, rate = 0;
    for (let r = 3; r <= 9; r += 0.1) {
      let re = 0, im = 0;
      for (let i = 0; i < flat.length; i++) {
        re += flat[i]! * Math.cos(2 * Math.PI * r * i * dt);
        im += flat[i]! * Math.sin(2 * Math.PI * r * i * dt);
      }
      const amp = (2 * Math.hypot(re, im)) / flat.length;
      if (amp > best) [best, rate] = [amp, r];
    }
    let power = 0;
    for (const v of flat) power += v * v;
    const rmsAll = Math.sqrt(power / flat.length);
    // A vibrato holds most of the motion in one sine: its depth is that sine's.
    if (best >= 3 && best * best * 0.5 > 0.4 * rmsAll * rmsAll) {
      // Where the swing reaches half the depth: a running RMS over one period.
      const period = Math.max(2, Math.round(1 / rate / dt));
      let delay = 0;
      for (let i = 0; i + period < flat.length; i++) {
        let sum = 0;
        for (let j = 0; j < period; j++) sum += flat[i + j]! ** 2;
        if (Math.sqrt((2 * sum) / period) >= best * 0.5) {
          delay = (from + i) * dt;
          break;
        }
      }
      vibrato = { hz: +rate.toFixed(1), cents: best, delay };
      jitter = Math.sqrt(Math.max(0, rmsAll * rmsAll - 0.5 * best * best));
    } else jitter = rmsAll;
  }

  // The release.
  let release = NaN;
  {
    const at = level[offFrame]!;
    for (let f = offFrame + 1; f < frames; f++) {
      if (level[f]! <= at * 10 ** (-30 / 20)) {
        release = (f - offFrame) * dt;
        break;
      }
    }
  }

  return {
    sampleRate, hz, stretch, onset, off, dt, level, peak: top, attack, settled, tracks, cents, bands, noise, noiseDt,
    noiseAttackDb: share(attackNoise, attackAll), noiseSustainDb: share(heldNoise, heldAll), vibrato, glide, jitter, release,
  };
}

/** A partial's level in dB against the tone's top, at `t` seconds after the onset: the mean of 3 frames. NaN after the sound's end. */
export function partialDb(shape: ToneShape, k: number, t: number): number {
  const track = shape.tracks[k];
  const f = Math.round(t / shape.dt);
  if (!track || f >= track.length) return NaN;
  let sum = 0, n = 0;
  for (let i = Math.max(0, f - 1); i <= Math.min(track.length - 1, f + 1); i++) {
    sum += track[i]! ** 2;
    n++;
  }
  // A sine of amplitude a has the RMS a/√2: the partials are held against the RMS top.
  return Math.max(FLOOR_DB, db(Math.sqrt(sum / n) / Math.SQRT2) - db(shape.peak));
}

/** The note's level in dB against its top at `t` seconds after the onset. */
export function levelDb(shape: ToneShape, t: number): number {
  const f = Math.round(t / shape.dt);
  if (f >= shape.level.length) return NaN;
  return Math.max(FLOOR_DB, db(shape.level[Math.max(0, f)]!) - db(shape.peak));
}

export interface ToneDistance {
  /** The parts weighed together: lower is nearer. Measured on real notes (docs/music.md § the shape of a tone): about
   *  1 for one tone read twice, 5 for two notes of one instrument a few semitones apart, 18 for the same note on
   *  another instrument of the family, 22 on an instrument of another family. */
  distance: number;
  /** dB: the partials' levels over the note's life (each partial at each of `TONE_TIMES`, weighed by how loud it is). */
  partials: number;
  /** dB: the half-octave bands over the spans of `TONE_SPANS` (the attack's noise, the spectral envelope, the release). */
  bands: number;
  /** dB: the note's level curve at `TONE_TIMES` and after the let-go. */
  envelope: number;
  /** Octaves between the two attack times (|log2| of their ratio). */
  attack: number;
  /** dB between the shares of the sound that are not partials, at the attack and held. */
  noise: number;
  /** Cents: the vibrato's depth, the glide into the note and the jitter, their differences added. */
  pitch: number;
  /** Cents between the two tones' eighth partials from their stretch. */
  stretch: number;
}

/** Weighs a level: one at the tone's top, none at 60 dB under it. */
const weight = (a: number, b: number) => Math.max(0, (Math.max(a, b) - FLOOR_DB) / -FLOOR_DB);

/** How far two tones of one pitch are, on their shapes. The two are aligned at their onsets and each is read against
 *  its own top, so a difference of level or of a silence before the note counts for nothing. */
export function toneDistance(a: ToneShape, b: ToneShape): ToneDistance {
  // After the first let-go the two notes are compared from their let-gos, so a longer note is not held against a shorter one's release.
  const offA = a.off - a.onset, offB = b.off - b.onset;
  const held = Math.min(offA, offB);
  const times = TONE_TIMES.filter((t) => t <= held);
  let sum = 0, weights = 0;
  const count = Math.min(a.tracks.length, b.tracks.length);
  for (const t of times) {
    for (let k = 0; k < count; k++) {
      const la = partialDb(a, k, t), lb = partialDb(b, k, t);
      if (Number.isNaN(la) || Number.isNaN(lb)) continue;
      const w = weight(la, lb);
      sum += w * Math.abs(la - lb);
      weights += w;
    }
  }
  // A partial one tone has and the other's sample rate or count cannot hold is not compared.
  const partials = weights > 0 ? sum / weights : 0;

  sum = 0;
  weights = 0;
  for (let s = 0; s < TONE_SPANS.length; s++) {
    if (TONE_SPANS[s]![0] > held) break;
    for (let band = 0; band < a.bands[s]!.length; band++) {
      const la = a.bands[s]![band]!, lb = b.bands[s]![band]!;
      if (Number.isNaN(la) || Number.isNaN(lb)) continue;
      const w = weight(la, lb);
      sum += w * Math.abs(la - lb);
      weights += w;
    }
  }
  const bands = weights > 0 ? sum / weights : 0;

  sum = 0;
  let n = 0;
  for (const t of times) {
    const la = levelDb(a, t), lb = levelDb(b, t);
    if (Number.isNaN(la) || Number.isNaN(lb)) continue;
    sum += Math.abs(la - lb);
    n++;
  }
  for (const after of [0.05, 0.15, 0.4]) {
    const la = levelDb(a, offA + after) - levelDb(a, offA), lb = levelDb(b, offB + after) - levelDb(b, offB);
    if (Number.isNaN(la) || Number.isNaN(lb)) continue;
    sum += Math.abs(Math.max(-40, la) - Math.max(-40, lb));
    n++;
  }
  const envelope = n > 0 ? sum / n : 0;

  const attack = Math.abs(Math.log2(Math.max(a.attack, 0.001) / Math.max(b.attack, 0.001)));
  const clampNoise = (v: number) => Math.max(-45, Math.min(0, v));
  const noise = (Math.abs(clampNoise(a.noiseAttackDb) - clampNoise(b.noiseAttackDb)) + Math.abs(clampNoise(a.noiseSustainDb) - clampNoise(b.noiseSustainDb))) / 2;
  const pitch = Math.abs(a.vibrato.cents - b.vibrato.cents) + Math.abs(a.glide - b.glide) + Math.abs(a.jitter - b.jitter);
  const stretch = Math.abs(1200 * Math.log2(Math.sqrt((1 + 63 * a.stretch) / (1 + 63 * b.stretch))));
  const distance = 0.35 * partials + 0.35 * bands + 0.3 * envelope + 1.2 * attack + 0.1 * noise + 0.04 * Math.min(pitch, 60) + 0.05 * Math.min(stretch, 40);
  return { distance, partials, bands, envelope, attack, noise, pitch, stretch };
}
