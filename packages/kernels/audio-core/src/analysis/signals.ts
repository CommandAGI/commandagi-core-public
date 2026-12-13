// Exact sounds for the analysis tests: every value a test expects back is a number given here.
import type { Pcm } from "../performance";
import { pitchToHz } from "../performance";
import { prng } from "../registry";

export const SR = 44100;
export const pcmOf = (x: Float32Array, sampleRate = SR): Pcm => ({ sampleRate, channels: [x] });
export const silence = (seconds: number, sampleRate = SR) => new Float32Array(Math.round(seconds * sampleRate));

export interface ToneSpec {
  /** MIDI pitch (or give `hz`). */
  pitch?: number;
  hz?: number;
  dur: number;
  /** Amplitude of each harmonic from the first. Default 1/h for 8 harmonics. */
  amps?: readonly number[];
  gain?: number;
  /** Seconds of raised-cosine fade in and out. Defaults 0.01 and 0.05. */
  attack?: number;
  release?: number;
  /** dB per second the tone falls after its attack (a plucked or struck tone). Default 0 (held). */
  decayDb?: number;
  vibrato?: { rate: number; cents: number };
  /** The tone ends at this pitch: a straight line in pitch (a glissando). */
  glideTo?: number;
}

export function tone(spec: ToneSpec, sampleRate = SR): Float32Array {
  const n = Math.round(spec.dur * sampleRate);
  const amps = spec.amps ?? [1, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 6, 1 / 7, 1 / 8];
  const start = spec.pitch ?? 69 + 12 * Math.log2((spec.hz ?? 440) / 440);
  const attack = Math.max(1, Math.round((spec.attack ?? 0.01) * sampleRate));
  const release = Math.max(1, Math.round((spec.release ?? 0.05) * sampleRate));
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let pitch = start;
    if (spec.glideTo !== undefined) pitch += ((spec.glideTo - start) * i) / n;
    if (spec.vibrato) pitch += (spec.vibrato.cents / 100) * Math.sin(2 * Math.PI * spec.vibrato.rate * t);
    const hz = pitchToHz(pitch);
    phase += (2 * Math.PI * hz) / sampleRate;
    let v = 0;
    for (let h = 0; h < amps.length; h++) if ((h + 1) * hz < sampleRate / 2) v += amps[h]! * Math.sin((h + 1) * phase);
    let env = (spec.gain ?? 0.2) * 10 ** ((-(spec.decayDb ?? 0) * t) / 20);
    if (i < attack) env *= 0.5 - 0.5 * Math.cos((Math.PI * i) / attack);
    if (n - i < release) env *= 0.5 - 0.5 * Math.cos((Math.PI * (n - i)) / release);
    out[i] = v * env;
  }
  return out;
}

/** White noise that falls `decayDb` per second: a drum-like burst when the fall is fast. */
export function noise(dur: number, seed: number, options: { gain?: number; decayDb?: number } = {}, sampleRate = SR): Float32Array {
  const random = prng(seed);
  const out = new Float32Array(Math.round(dur * sampleRate));
  for (let i = 0; i < out.length; i++) out[i] = (random() * 2 - 1) * (options.gain ?? 0.3) * 10 ** ((-(options.decayDb ?? 0) * i) / sampleRate / 20);
  return out;
}

export function add(target: Float32Array, source: Float32Array, at: number, gain = 1, sampleRate = SR): Float32Array {
  const start = Math.round(at * sampleRate);
  for (let i = 0; i < source.length && start + i < target.length; i++) if (start + i >= 0) target[start + i] = target[start + i]! + source[i]! * gain;
  return target;
}

export interface SongSpec {
  bpm: number;
  /** Default 4. */
  beatsPerBar?: number;
  /** One chord per bar: the bass pitch first, then the chord's pitches. */
  bars: readonly (readonly number[])[];
  /** The chord tones' harmonic amplitudes (the instrument). */
  amps?: readonly number[];
  /** A low drum on each beat (louder on the first) and a short noise on each half beat. Default true. */
  drums?: boolean;
  /** One melody pitch per beat, over the chords (0 is a rest). */
  melody?: readonly number[];
  /** Seconds before the first bar. Default 0.5. */
  lead?: number;
  /** Level of everything. Default 1. */
  gain?: number;
  sampleRate?: number;
}

/** A small band in code, for the tests of form, of the whole analysis and of the comparison. */
export function song(spec: SongSpec): { x: Float32Array; beats: number[]; downbeats: number[]; duration: number } {
  const sr = spec.sampleRate ?? SR;
  const perBar = spec.beatsPerBar ?? 4;
  const beat = 60 / spec.bpm;
  const lead = spec.lead ?? 0.5;
  const g = spec.gain ?? 1;
  const duration = lead + spec.bars.length * perBar * beat + 0.5;
  const x = silence(duration, sr);
  const beats: number[] = [], downbeats: number[] = [];
  spec.bars.forEach((chord, bar) => {
    const start = lead + bar * perBar * beat;
    downbeats.push(start);
    chord.forEach((p, i) => add(x, tone({ pitch: p, dur: perBar * beat - 0.03, amps: spec.amps, gain: g * (i === 0 ? 0.1 : 0.05), decayDb: 4 }, sr), start, 1, sr));
    for (let b = 0; b < perBar; b++) {
      const t = start + b * beat;
      beats.push(t);
      const pitch = spec.melody?.[bar * perBar + b];
      if (pitch) add(x, tone({ pitch, dur: beat * 0.9, amps: [1, 0.4, 0.2, 0.1], gain: g * 0.08 }, sr), t, 1, sr);
      if (spec.drums === false) continue;
      add(x, tone({ pitch: b === 0 ? 33 : 40, dur: 0.15, decayDb: 200, attack: 0.002, amps: [1, 0.3], gain: g * (b === 0 ? 0.4 : 0.2) }, sr), t, 1, sr);
      add(x, noise(0.04, bar * 16 + b + 1, { decayDb: 900, gain: g * 0.06 }, sr), t, 1, sr);
      add(x, noise(0.04, 999 + bar * 16 + b, { decayDb: 900, gain: g * 0.06 }, sr), t + beat / 2, 1, sr);
    }
  });
  return { x, beats, downbeats, duration };
}

/** Precision, recall and F-measure of found times against true times, one match each within `tolerance`. */
export function matchTimes(found: readonly number[], truth: readonly number[], tolerance: number): { precision: number; recall: number; f: number; meanError: number } {
  const used = new Set<number>();
  let hits = 0, error = 0;
  for (const t of truth) {
    let best = -1;
    for (let i = 0; i < found.length; i++) if (!used.has(i) && Math.abs(found[i]! - t) <= tolerance && (best < 0 || Math.abs(found[i]! - t) < Math.abs(found[best]! - t))) best = i;
    if (best >= 0) {
      used.add(best);
      hits++;
      error += Math.abs(found[best]! - t);
    }
  }
  const precision = found.length ? hits / found.length : truth.length ? 0 : 1;
  const recall = truth.length ? hits / truth.length : 1;
  return { precision, recall, f: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, meanError: hits ? error / hits : 0 };
}
