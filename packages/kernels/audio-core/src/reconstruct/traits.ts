// How a sound is made, read without its notes: what tells a struck string from a bowed one and a stack of detuned
// oscillators from either, when the long-term spectra are alike. A synthesizer with a free filter comes near any
// spectrum, so a part's instrument is also held to these (match.ts `screenTraits`, refine.ts). The same reading is
// taken of a part's own sound (its stem, or the recording less the other parts) and of a preset playing the
// part's notes alone, so what the notes themselves do (a chord's partials that beat, a dense passage) is on both
// sides. The traits are read at the spectral peaks of 186 ms windows every 23 ms, weighed by their amplitude (by
// power the lowest partial alone would speak, and a bass's detuned voices beat in its upper partials first). The
// window is long so that two notes' partials are two peaks: in 46 ms windows a chord's partials share a peak and
// beat there, and every dense part read as detuned voices (a commercial mix's piano and strings: flutter 1.0,
// wobble 3.5, nearest a supersaw).
//
//   flutter  dB: the median change of a peak's level from one window to the next. A partial of one string or one
//            air column moves slowly; partials of detuned voices beat (a supersaw, a reese bass, a chorus).
//   wobble   dB: the same over a fifth of a second, less the straight line through it (the level a tenth of a
//            second before and after, against their mean). A fall is a straight line in dB and counts for
//            nothing; voices a few cents apart beat two to five times a second.
//   fall     dB per second: the median signed change. A struck or plucked tone falls all its life; a bowed, blown
//            or held one does not. Under 1 kHz and over it (`fallHigh`): a string's high partials fall faster.
//   hits     dB: the share of the power that is not steady partials (the percussive part of the median filtering,
//            Fitzgerald 2010, in 46 ms windows): a hammer's knock, a pick, a breath's start.
//   floor    dB: the level between the partials against the partials', while the sound is held: bow and breath
//            noise, a room, a noise oscillator.
import type { Pcm } from "../performance";
import { sizeFor, spectrogram } from "../analysis/common";
import { percussiveShare } from "../analysis/hpss";

export interface Traits {
  flutter: number;
  wobble: number;
  fall: number;
  fallHigh: number;
  hits: number;
  floor: number;
}

/** What one unit of `traitDistance` is, per trait: about the difference between two instruments of unlike kinds
 *  (a piano against a string section, one saw against seven detuned), read on the presets playing one part. */
export const TRAIT_SCALE: Readonly<Record<keyof Traits, number>> = { flutter: 0.35, wobble: 1.2, fall: 6, fallHigh: 10, hits: 8, floor: 10 };
/** How much each trait counts. The two that show detuned voices and the fall count most: they are read on the
 *  partials themselves. The hits and the floor are also what a separation and a room change. */
const TRAIT_WEIGHT: Readonly<Record<keyof Traits, number>> = { flutter: 1, wobble: 1.5, fall: 1, fallHigh: 0.5, hits: 0.5, floor: 0.5 };
const TRAIT_CAP = 3;

/** A weighed quantile: the value under which the share `q` of the weight lies. */
function quantile(values: number[], weights: number[], q: number): number {
  if (values.length === 0) return 0;
  const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const total = weights.reduce((s, w) => s + w, 0);
  let seen = 0;
  for (const i of order) {
    seen += weights[i]!;
    if (seen >= q * total) return values[i]!;
  }
  return values[order.at(-1)!]!;
}

/** The traits of a sound. Silence reads as zeros. */
export function traitsOf(pcm: Pcm): Traits {
  const size = sizeFor(pcm.sampleRate, 0.186);
  const s = spectrogram(pcm, size, size >> 3);
  const frames = s.mag.length;
  const dt = s.hop / s.sampleRate;
  const perBin = s.sampleRate / s.fftSize;
  const lo = Math.max(2, Math.round(60 / perBin)), hi = Math.min(s.bins - 2, Math.round(8000 / perBin));
  const split = Math.round(1000 / perBin);
  let top = 0;
  for (let f = 0; f < frames; f++) for (let k = lo; k <= hi; k++) top = Math.max(top, s.mag[f]![k]!);
  if (!(top > 0)) return { flutter: 0, wobble: 0, fall: 0, fallHigh: NaN, hits: -40, floor: -60 };
  // A peak counts when it is within 30 dB of its window's strongest and 50 dB of the sound's.
  const steps: number[] = [], weights: number[] = [];
  const bends: number[] = [], bendW: number[] = [];
  const lag = Math.max(1, Math.round(0.1 / dt));
  const near = (m: Float32Array | undefined, k: number, least: number) => (m ? Math.max(m[k - 1]!, m[k]!, m[k + 1]!, least) : least);
  const low: number[] = [], lowW: number[] = [], high: number[] = [], highW: number[] = [];
  const floors: number[] = [], floorW: number[] = [];
  for (let f = 0; f < frames; f++) {
    const m = s.mag[f]!, next = s.mag[f + 1];
    let most = 0, power = 0;
    for (let k = lo; k <= hi; k++) {
      most = Math.max(most, m[k]!);
      const p = m[k]! * m[k]!;
      power += p;
    }
    if (most < top * 0.003) continue;
    let peaks = 0, peakPower = 0, between = 0, betweenCount = 0;
    let last = lo;
    for (let k = lo; k <= hi; k++) {
      if (m[k]! < most * 0.03 || m[k]! < m[k - 1]! || m[k]! <= m[k + 1]!) continue;
      peaks++;
      peakPower += m[k]! * m[k]!;
      // Between this peak and the one before: the lowest third of the bins there.
      if (k - last > 4) {
        const gap = Array.from(m.subarray(last + 2, k - 1)).sort((a, b) => a - b);
        const third = gap.slice(0, Math.max(1, Math.floor(gap.length / 3)));
        between += third.reduce((x, v) => x + v * v, 0) / third.length;
        betweenCount++;
      }
      last = k;
      if (f >= lag && f + lag < frames) {
        const before = near(s.mag[f - lag], k, most * 1e-3), later = near(s.mag[f + lag], k, most * 1e-3);
        bends.push(Math.abs(20 * Math.log10(m[k]! / Math.sqrt(before * later))));
        bendW.push(m[k]!);
      }
      if (!next) continue;
      const after = Math.max(next[k - 1]!, next[k]!, next[k + 1]!);
      const step = 20 * Math.log10(Math.max(after, most * 1e-3) / m[k]!);
      const w = m[k]!;
      steps.push(step);
      weights.push(w);
      if (k < split) {
        low.push(step);
        lowW.push(w);
      } else {
        high.push(step);
        highW.push(w);
      }
    }
    if (peaks && betweenCount) {
      floors.push(10 * Math.log10(Math.max(between / betweenCount, 1e-20) / (peakPower / peaks)));
      floorW.push(power);
    }
  }
  if (steps.length < 8) return { flutter: 0, wobble: 0, fall: 0, fallHigh: NaN, hits: -40, floor: -60 };
  const flutter = quantile(steps.map(Math.abs), weights, 0.5);
  // A fall is read between 60 dB per second down and 20 up: past that it is a hit's own length, not a note's.
  const fallOf = (v: number[], w: number[]) => Math.max(-60, Math.min(20, quantile(v, w, 0.5) / dt));
  const sum = (w: number[]) => w.reduce((x, y) => x + y, 0);
  // A sound with little over 1 kHz (a bass) has no high fall of its own (NaN): it is not held to another's.
  const fall = fallOf(low.length >= 8 ? low : steps, low.length >= 8 ? lowW : weights);
  const hasHigh = high.length >= 8 && sum(highW) > 0.1 * sum(weights);
  return {
    flutter,
    wobble: quantile(bends, bendW, 0.5),
    fall,
    fallHigh: hasHigh ? fallOf(high, highW) : NaN,
    hits: 10 * Math.log10(Math.max(percussiveShare(pcm), 1e-4)),
    floor: floors.length ? Math.max(-60, quantile(floors, floorW, 0.5)) : -60,
  };
}

/** How far two sounds' traits are, in units of `TRAIT_SCALE`: the weighed mean over the traits, each at most 3. A
 *  trait that one of the two does not have counts for nothing. */
export function traitDistance(a: Traits, b: Traits): { distance: number; parts: Record<keyof Traits, number> } {
  const parts = {} as Record<keyof Traits, number>;
  let sum = 0, weight = 0;
  for (const key of Object.keys(TRAIT_SCALE) as (keyof Traits)[]) {
    const apart = Math.abs(a[key] - b[key]);
    parts[key] = Number.isNaN(apart) ? 0 : Math.min(TRAIT_CAP, apart / TRAIT_SCALE[key]);
    sum += TRAIT_WEIGHT[key] * parts[key];
    weight += TRAIT_WEIGHT[key];
  }
  return { distance: sum / weight, parts };
}
