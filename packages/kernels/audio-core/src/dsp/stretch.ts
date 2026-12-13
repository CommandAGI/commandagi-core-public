// A recording made longer or shorter at its own pitch, offline (an audio clip's `stretch`).
//
// - "vocoder": the phase vocoder with phase locking (`pitch-shift.ts`): partials stay sinusoids, so held and
//   polyphonic music stretches cleanly; a sharp attack is smeared over a frame (43 ms).
// - "wsola": waveform-similarity overlap-add (Verhelst & Roelands, 1993): 30 ms pieces of the recording itself, each
//   moved up to 12 ms from where the stretch puts it so that it continues the piece before it. A voice or a drum
//   keeps its attacks and its pulse; a dense chord can flutter.
import { fft, nextPowerOfTwo, window as makeWindow } from "../fft";
import { pvStretch } from "./pitch-shift";

export type StretchMode = "wsola" | "vocoder";

/** `x` made `ratio` times as long (2: twice as long) at the same pitch: `round(x.length * ratio)` samples. The
 *  ratio is held to 0.25..4. */
export function timeStretch(x: Float32Array, ratio: number, sampleRate: number, mode: StretchMode = "vocoder"): Float32Array {
  const r = Math.min(4, Math.max(0.25, Number.isFinite(ratio) ? ratio : 1));
  if (r === 1) return x.slice();
  return mode === "wsola" ? wsola(x, r, sampleRate) : pvStretch(x, r, sampleRate);
}

function wsola(x: Float32Array, ratio: number, sampleRate: number): Float32Array {
  const n = 2 * Math.round(0.015 * sampleRate);
  const hop = n / 2;
  const tolerance = Math.round(0.012 * sampleRate);
  const win = makeWindow("hann", n);
  const length = Math.round(x.length * ratio);
  const out = new Float32Array(length);
  const at = (i: number) => (i >= 0 && i < x.length ? x[i]! : 0);
  const size = nextPowerOfTwo(n + 2 * tolerance + 1);
  const plan = fft(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const energy = new Float64Array(n + 2 * tolerance + 2);
  let previous = -n / 2;
  for (let k = 0; k * hop - n / 2 < length; k++) {
    const nominal = Math.round((k * hop) / ratio) - n / 2;
    let start = nominal;
    if (k > 0) {
      // The piece that best continues the one before: the largest normalized correlation with what followed it.
      const from = nominal - tolerance;
      const span = n + 2 * tolerance;
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < n; i++) re[i] = at(previous + hop + i);
      for (let i = 0; i < span; i++) im[i] = at(from + i);
      energy[0] = 0;
      for (let i = 0; i < span; i++) energy[i + 1] = energy[i]! + im[i]! * im[i]!;
      plan.forward(re, im);
      for (let j = 0; j <= size / 2; j++) {
        const m = (size - j) & (size - 1);
        const ar = (re[j]! + re[m]!) / 2, ai = (im[j]! - im[m]!) / 2;
        const br = (im[j]! + im[m]!) / 2, bi = -(re[j]! - re[m]!) / 2;
        const cr = ar * br + ai * bi, ci = ar * bi - ai * br;
        re[j] = cr;
        im[j] = ci;
        if (j > 0 && j < size / 2) {
          re[m] = cr;
          im[m] = -ci;
        }
      }
      plan.inverse(re, im);
      let best = -Infinity;
      for (let tau = 0; tau <= 2 * tolerance; tau++) {
        const e = energy[tau + n]! - energy[tau]!;
        const score = re[tau]! / Math.sqrt(e + 1e-12);
        if (score > best + 1e-12) {
          best = score;
          start = from + tau;
        }
      }
    }
    const base = k * hop - n / 2;
    for (let i = 0; i < n; i++) {
      const o = base + i;
      if (o >= 0 && o < length) out[o] = out[o]! + at(start + i) * win[i]!;
    }
    previous = start;
  }
  return out;
}
