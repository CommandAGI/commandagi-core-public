// What every step of a reconstruction reads of the recording, made once: the mono mix, its long-window
// spectrogram (93 ms, the resolution that parts close partials), the tuning and the onsets.
import type { Pcm } from "../performance";
import { monoOf, sizeFor } from "../analysis/common";
import { onsets, type Onset } from "../analysis/onsets";
import { tuning } from "../analysis/spectra";
import { stft, type Stft } from "../dsp/stft";

export interface Heard {
  pcm: Pcm;
  /** The channels' mean, as a sound of one channel. */
  mono: Pcm;
  sampleRate: number;
  duration: number;
  /** Hz of A4 in the recording. */
  tuningHz: number;
  /** 93 ms windows every 23 ms. A frame's time is its centre. The magnitudes are the root of the channels'
   *  mean power; the phase is that of the channels' mean. */
  spec: Stft;
  /** Seconds between frames of `spec`. */
  dt: number;
  /** 186 ms windows at the frames of `spec`: what is under 180 Hz. */
  low: Stft;
  /** The same two with the magnitudes of the channels' mean: the level a part has in the mix that the
   *  comparison reads, which a centre part must be fitted to. */
  mix: Stft;
  lowMix: Stft;
  /** Every onset, at a sensitivity that also finds a soft start beside a loud one. */
  onsets: Onset[];
}

/** The spectrograms that a note's harmonics are read in: 93 ms and 186 ms windows every 23 ms. `mix` holds the
 *  magnitudes of the channels' mean. */
export function spectraOf(pcm: Pcm): Pick<Heard, "mono" | "spec" | "low" | "mix" | "lowMix" | "dt"> {
  const mono: Pcm = { sampleRate: pcm.sampleRate, channels: [monoOf(pcm)] };
  const size = sizeFor(pcm.sampleRate, 0.093);
  const spec = stft(mono, { size, hop: size >> 2, phase: true });
  const low = stft(mono, { size: size * 2, hop: size >> 2 });
  // Two channels that a room has made unlike cancel in their mean: to find a partial, its level is read as the
  // root of the channels' mean power, and only the phase is the mean's.
  const mix: Stft = { ...spec, mag: pcm.channels.length > 1 ? spec.mag.map((m) => Float32Array.from(m)) : spec.mag };
  const lowMix: Stft = { ...low, mag: pcm.channels.length > 1 ? low.mag.map((m) => Float32Array.from(m)) : low.mag };
  if (pcm.channels.length > 1) {
    for (const [mean, length] of [[spec, size], [low, size * 2]] as const) {
      const sides = pcm.channels.map((_, c) => stft(pcm, { size: length, hop: size >> 2, channel: c }));
      mean.mag.forEach((m, f) => {
        for (let k = 0; k < m.length; k++) m[k] = Math.sqrt(sides.reduce((p, side) => p + side.mag[f]![k]! ** 2, 0) / sides.length);
      });
    }
  }
  return { mono, spec, low, mix, lowMix, dt: spec.hop / pcm.sampleRate };
}

export function hear(pcm: Pcm): Heard {
  const spectra = spectraOf(pcm);
  const tuned = tuning(spectra.mono);
  return {
    pcm,
    ...spectra,
    sampleRate: pcm.sampleRate,
    duration: spectra.mono.channels[0]!.length / pcm.sampleRate,
    tuningHz: tuned.confidence > 0.3 ? tuned.hz : 440,
    onsets: onsets(spectra.mono, { sensitivity: 0.04 }),
  };
}

/** The spectral peak of one frame nearest to `hz`, within `cents` (and 0.7 of a bin at least): its frequency and
 *  amplitude, or null when the spectrum has no peak there. */
export function peakNear(spec: Stft, frame: number, hz: number, cents = 35): { hz: number; amp: number } | null {
  const mag = spec.mag[frame];
  if (!mag) return null;
  const perBin = spec.sampleRate / spec.fftSize;
  const reach = Math.max(0.7, (hz * (2 ** (cents / 1200) - 1)) / perBin);
  const centre = hz / perBin;
  const lo = Math.max(1, Math.round(centre - reach)), hi = Math.min(spec.bins - 2, Math.round(centre + reach));
  let best = -1;
  for (let k = lo; k <= hi; k++) {
    if (mag[k]! < mag[k - 1]! || mag[k]! < mag[k + 1]!) continue;
    if (best < 0 || mag[k]! > mag[best]!) best = k;
  }
  if (best < 0) return null;
  const a = Math.log(mag[best - 1]! + 1e-12), b = Math.log(mag[best]! + 1e-12), c = Math.log(mag[best + 1]! + 1e-12);
  const curve = a - 2 * b + c;
  const offset = curve < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / curve)) : 0;
  const found = (best + offset) * perBin;
  if (Math.abs(found - hz) > reach * perBin) return null;
  return { hz: found, amp: Math.exp(b - 0.25 * (a - c) * offset) };
}
