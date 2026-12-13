// BSS Eval (Vincent, Gribonval & Févotte, 2006): an estimate of a source split by projections into the source
// (allowing a time-invariant filter of `taps` taps, 512 as in the toolbox), the other sources' interference and the
// artefacts. SDR, SIR and SAR in dB. For the separation's tests.
//
//   s_target = P_{s_j} ŝ             the projection on the delayed copies of the true source
//   e_interf = P_S ŝ − s_target       the rest of the projection on the delayed copies of all the true sources
//   e_artif  = ŝ − P_S ŝ              what no true source explains
//
// Each channel is decomposed alone; the energies are summed over the channels before the ratios.
import { fft, nextPowerOfTwo } from "../fft";
import type { Pcm } from "../performance";

export interface BssScores {
  sdr: number;
  sir: number;
  sar: number;
}

/** The correlation <a(· − lag), b> for lags 0..taps−1, both zero-padded (exact for the projections). */
function correlate(a: Float64Array[], b: Float64Array[], taps: number, size: number): Float64Array {
  // a and b are spectra (re, im) of size `size`; the cross-spectrum's inverse holds the correlations.
  const plan = fft(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let k = 0; k < size; k++) {
    // conj(A)·B
    re[k] = a[0]![k]! * b[0]![k]! + a[1]![k]! * b[1]![k]!;
    im[k] = a[0]![k]! * b[1]![k]! - a[1]![k]! * b[0]![k]!;
  }
  plan.inverse(re, im);
  return re.slice(0, taps);
}

function spectrum(x: Float32Array, size: number): Float64Array[] {
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(x);
  fft(size).forward(re, im);
  return [re, im];
}

/** Solves G c = b for a symmetric positive (semi-)definite G by Cholesky, with a small ridge. */
function solve(g: Float64Array, b: Float64Array, n: number): Float64Array {
  let trace = 0;
  for (let i = 0; i < n; i++) trace += g[i * n + i]!;
  const ridge = (1e-9 * trace) / n + 1e-30;
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = g[i * n + j]! + (i === j ? ridge : 0);
      for (let k = 0; k < j; k++) s -= l[i * n + k]! * l[j * n + k]!;
      l[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-300)) : s / l[j * n + j]!;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= l[i * n + k]! * y[k]!;
    y[i] = s / l[i * n + i]!;
  }
  const c = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= l[k * n + i]! * c[k]!;
    c[i] = s / l[i * n + i]!;
  }
  return c;
}

/** Σ over sources and taps of c · source delayed, as a signal of length n + taps − 1 (by the sources' spectra). */
function filtered(spectra: Float64Array[][], c: Float64Array, taps: number, n: number, size: number): Float64Array {
  const re = new Float64Array(size), im = new Float64Array(size);
  const plan = fft(size);
  spectra.forEach((S, j) => {
    const cr = new Float64Array(size), ci = new Float64Array(size);
    for (let d = 0; d < taps; d++) cr[d] = c[j * taps + d]!;
    plan.forward(cr, ci);
    for (let k = 0; k < size; k++) {
      re[k] = re[k]! + cr[k]! * S[0]![k]! - ci[k]! * S[1]![k]!;
      im[k] = im[k]! + cr[k]! * S[1]![k]! + ci[k]! * S[0]![k]!;
    }
  });
  plan.inverse(re, im);
  return re.slice(0, n + taps - 1);
}

/** The scores of each estimate against its true source, with the other true sources as interference. `estimates[j]`
 *  estimates `truths[j]`. */
export function bssEval(truths: readonly Pcm[], estimates: readonly Pcm[], taps = 512): BssScores[] {
  const channels = truths[0]!.channels.length;
  const n = truths[0]!.channels[0]!.length;
  const size = nextPowerOfTwo(n + taps);
  const sources = truths.length;
  const energy = estimates.map(() => ({ target: 0, interf: 0, artif: 0 }));
  for (let ch = 0; ch < channels; ch++) {
    const s = truths.map((t) => t.channels[ch]!.subarray(0, n));
    const S = s.map((x) => spectrum(x, size));
    // The Gram matrix of all delayed copies: block Toeplitz from the correlations of each pair.
    const m = sources * taps;
    const gram = new Float64Array(m * m);
    for (let a = 0; a < sources; a++) {
      for (let b = 0; b < sources; b++) {
        // r[d] = <s_a(·), s_b(· + d)>, both ways.
        const forward = correlate(S[a]!, S[b]!, taps, size);
        const backward = correlate(S[b]!, S[a]!, taps, size);
        for (let i = 0; i < taps; i++) for (let j = 0; j < taps; j++) {
          // <s_a(t − i), s_b(t − j)> = r_ab(i − j)
          const d = i - j;
          gram[(a * taps + i) * m + b * taps + j] = d >= 0 ? forward[d]! : backward[-d]!;
        }
      }
    }
    const own = (j: number) => {
      const g = new Float64Array(taps * taps);
      for (let i = 0; i < taps; i++) for (let k = 0; k < taps; k++) g[i * taps + k] = gram[(j * taps + i) * m + j * taps + k]!;
      return g;
    };
    estimates.forEach((e, j) => {
      const x = e.channels[ch] ?? e.channels[0]!;
      const est = x.subarray(0, n);
      const E = spectrum(est, size);
      // <s_a(t − d), ŝ(t)>
      const b = new Float64Array(m);
      for (let a = 0; a < sources; a++) {
        const r = correlate(S[a]!, E, taps, size);
        for (let d = 0; d < taps; d++) b[a * taps + d] = r[d]!;
      }
      const cj = solve(own(j), b.subarray(j * taps, (j + 1) * taps), taps);
      const target = filtered([S[j]!], cj, taps, n, size);
      const call = solve(gram, b, m);
      const all = filtered(S, call, taps, n, size);
      let t = 0, i = 0, a = 0;
      for (let k = 0; k < n + taps - 1; k++) {
        const v = k < n ? est[k]! : 0;
        t += target[k]! ** 2;
        i += (all[k]! - target[k]!) ** 2;
        a += (v - all[k]!) ** 2;
      }
      energy[j]!.target += t;
      energy[j]!.interf += i;
      energy[j]!.artif += a;
    });
  }
  const db = (x: number) => 10 * Math.log10(Math.max(x, 1e-30));
  return energy.map(({ target, interf, artif }) => ({
    sdr: +db(target / (interf + artif)).toFixed(2),
    sir: +db(target / interf).toFixed(2),
    sar: +db((target + interf) / artif).toFixed(2),
  }));
}
