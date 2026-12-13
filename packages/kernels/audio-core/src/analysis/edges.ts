// Is a sound smooth? Two readings of what makes a render sound made by a machine where a recording does not:
//
//   clicks   per second: samples where the wave bends far more sharply than the sound around them does (the second
//            difference over eight times its level in the 12 ms around it). A note cut or begun at full level, a
//            wave that wraps, a buffer's edge. A drum's hit is loud all around its start and is not one.
//   flux     the usual share of the spectrum that is new from one 23 ms frame to the next, 12 ms later (the median
//            of the positive change of the compressed magnitudes over their sum). A held chord in a room changes
//            little from frame to frame; notes that start and stop dry, and voices that beat, change much.
import type { Pcm } from "../performance";
import { monoOf, sizeFor } from "./common";
import { stft } from "../dsp/stft";

export interface Edges {
  clicks: number;
  flux: number;
}

export function edgesOf(pcm: Pcm): Edges {
  const x = monoOf(pcm);
  const n = x.length;
  const seconds = n / pcm.sampleRate;
  if (n < 4 || !(seconds > 0)) return { clicks: 0, flux: 0 };
  const bend = new Float64Array(n - 2);
  for (let i = 0; i < n - 2; i++) bend[i] = x[i + 2]! - 2 * x[i + 1]! + x[i]!;
  const span = Math.max(8, Math.round(pcm.sampleRate * 0.0116));
  const half = span >> 1;
  // The level around a sample: the root of the mean square over the `span` samples about it (zeros past the ends).
  const before = new Float64Array(bend.length + 1);
  for (let i = 0; i < bend.length; i++) before[i + 1] = before[i]! + bend[i]! * bend[i]!;
  let count = 0;
  for (let i = 0; i < bend.length; i++) {
    const level = Math.sqrt((before[Math.min(bend.length, i + half)]! - before[Math.max(0, i - half)]!) / span) + 1e-7;
    if (Math.abs(bend[i]!) > 8 * level) count++;
  }
  const size = sizeFor(pcm.sampleRate, 0.023);
  const s = stft({ sampleRate: pcm.sampleRate, channels: [x] }, { size, hop: size >> 1 });
  let top = 0;
  for (const m of s.mag) for (let k = 1; k < s.bins; k++) top = Math.max(top, m[k]!);
  const shares: number[] = [];
  if (top > 0) {
    const squeeze = (v: number) => Math.log1p((1000 * v) / top);
    for (let f = 1; f < s.mag.length; f++) {
      const a = s.mag[f - 1]!, b = s.mag[f]!;
      let up = 0, all = 0;
      for (let k = 1; k < s.bins; k++) {
        const now = squeeze(b[k]!);
        up += Math.max(0, now - squeeze(a[k]!));
        all += now;
      }
      if (all > 0) shares.push(up / all);
    }
  }
  shares.sort((p, q) => p - q);
  return { clicks: +(count / seconds).toFixed(2), flux: +(shares[shares.length >> 1] ?? 0).toFixed(4) };
}
