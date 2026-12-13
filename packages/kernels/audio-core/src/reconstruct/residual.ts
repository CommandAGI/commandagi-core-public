// The residual: what the note parts do not explain, as sines + noise + transients (Serra & Smith, 1990; Verma
// & Meng, 2000) played by the `additive` instrument. The notes' render is taken from the recording sample by
// sample, and what is left is tracked: its partials become tones of free tracks in hertz, its noise a band of
// noise per third of an octave, its hits short recorded transients.
//
// The tracks keep their phase. A note's partial is never exactly the recording's: what is left of it is a
// partial at the same frequency, and the two give the recording's partial only when they meet at the phase they
// had. So a track starts at the phase read at its first frame, and between two frames its frequency is the one
// that turns the phase by what was read (the phase vocoder's frequency: Flanagan & Golden, 1966), not the
// peak's place. The whole render is then the recording less only what the model of the rest gets wrong.
//
// The rest is made two ways, and `withResidual` keeps the one whose whole render is nearer: the recording less
// the notes sample by sample (above), or less the notes' power in each cell of the short-time spectrum. The
// first is exact but its rest is as large as the notes' error in phase, which is all of them when the notes are
// already near; the second leaves little there, and cannot mend a partial that the notes play at another level.
//
// Stereo: every track is read in each channel (its level and its phases there) and played by a left and a
// right part, so the level and time differences between the channels are kept partial by partial. Noise is
// made for each channel alone, less the share the two channels have in common in each band, which a centre
// part plays to both. Hits are cut from each channel.
import type { NoteEvent, Part, Pcm } from "../performance";
import type { AdditivePartial, AdditiveSpec, AdditiveTone } from "../instruments/additive";
import { biquadCoefficients, biquadMagnitude } from "../biquad";
import { sizeFor } from "../analysis/common";
import { onsets } from "../analysis/onsets";
import { partials, type PartialsModel } from "../analysis/partials";
import { istft, stft } from "../dsp/stft";
import { peakNear } from "./hear";

/** `a` less `b`, sample by sample, channel by channel. `b` may have fewer channels (its first is used) and
 *  another length. */
export function subtract(a: Pcm, b: Pcm): Pcm {
  return {
    sampleRate: a.sampleRate,
    channels: a.channels.map((x, c) => {
      const y = b.channels[c] ?? b.channels[0]!;
      return Float32Array.from(x, (v, i) => v - (y[i] ?? 0));
    }),
  };
}

/** `a` less `b` where the two are not at one phase: the powers of the short-time spectra subtracted (not under
 *  zero), with `a`'s phase (spectral subtraction: Boll, 1979). What is left is never more than `a`. */
export function subtractPower(a: Pcm, b: Pcm): Pcm {
  const size = sizeFor(a.sampleRate, 0.046);
  const channels = a.channels.map((_, c) => {
    const x = stft(a, { size, hop: size >> 2, phase: true, channel: c });
    const other = new Float32Array(a.channels[c]!.length);
    other.set((b.channels[c] ?? b.channels[0]!).subarray(0, other.length));
    const y = stft({ sampleRate: a.sampleRate, channels: [other] }, { size, hop: size >> 2 });
    for (let f = 0; f < x.mag.length; f++) {
      const m = x.mag[f]!, n = y.mag[f]!;
      for (let k = 0; k < x.bins; k++) m[k] = Math.sqrt(Math.max(0, m[k]! * m[k]! - n[k]! * n[k]!));
    }
    return istft(x).channels[0]!;
  });
  return { sampleRate: a.sampleRate, channels };
}

const Q = 4.32;
const SILENT = -100;

/** The level of each band's noise source over time, from the measured band powers: source j through its
 *  two-pole band filter also sounds in the bands beside it, so the sources are solved together, none under
 *  zero (projected Gauss-Seidel on the relative error). */
function noiseLevels(model: PartialsModel): { centre: number; levels: Float32Array }[] {
  const { bands, size, levelsDb } = model.residual;
  const sr = model.sampleRate;
  const n = bands.length;
  // A[b][j]: the power band b reads for one unit of white noise through source j's filter. A hann frame of
  // `size` samples reads white noise of variance 1 as 6 / size per bin.
  const A = bands.map((band) => {
    const lo = Math.max(1, Math.ceil((band.lo * size) / sr)), hi = Math.min(size / 2 - 1, Math.ceil((band.hi * size) / sr) - 1);
    return bands.map((source) => {
      const centre = Math.min(sr * 0.45, Math.sqrt(source.lo * source.hi));
      const c = biquadCoefficients("bandpass", sr, centre, Q);
      let sum = 0;
      for (let k = lo; k <= hi; k++) sum += biquadMagnitude(c, sr, (k * sr) / size) ** 2;
      return (6 / size) * sum;
    });
  });
  const out = bands.map((band) => ({ centre: Math.min(sr * 0.45, Math.sqrt(band.lo * band.hi)), levels: new Float32Array(levelsDb.length) }));
  const x = new Float64Array(n);
  for (let f = 0; f < levelsDb.length; f++) {
    const want = levelsDb[f]!.map((db) => (db <= SILENT ? 0 : 10 ** (db / 10)));
    for (let j = 0; j < n; j++) x[j] = A[j]![j]! > 0 ? want[j]! / A[j]![j]! : 0;
    for (let round = 0; round < 12; round++) {
      for (let j = 0; j < n; j++) {
        // Least squares in each band's own scale: a quiet band counts as much as a loud one.
        let num = 0, den = 0;
        for (let b = 0; b < n; b++) {
          if (A[b]![j]! === 0) continue;
          const w = 1 / Math.max(want[b]!, 1e-12) ** 2;
          let others = 0;
          for (let i = 0; i < n; i++) if (i !== j) others += A[b]![i]! * x[i]!;
          num += w * A[b]![j]! * (want[b]! - others);
          den += w * A[b]![j]! * A[b]![j]!;
        }
        x[j] = den > 0 ? Math.max(0, num / den) : 0;
      }
    }
    for (let j = 0; j < n; j++) out[j]!.levels[f] = Math.sqrt(x[j]!);
  }
  return out;
}

/** A level curve with the points a straight line already gives left out (within 1 dB). */
function thin(levels: Float32Array, step: number): [number, number][] {
  const points: [number, number][] = [[0, +levels[0]!.toPrecision(3)]];
  const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-6));
  let last = 0;
  for (let i = 1; i < levels.length; i++) {
    const isLast = i === levels.length - 1;
    let needed = isLast;
    if (!needed) {
      // Would a line from the last kept point to the next point miss this one?
      for (let j = last + 1; j <= i && !needed; j++) {
        const along = db(levels[last]!) + ((db(levels[i + 1]!) - db(levels[last]!)) * (j - last)) / (i + 1 - last);
        if (Math.abs(along - db(levels[j]!)) > 1) needed = true;
      }
    }
    if (needed) {
      points.push([+(i * step).toFixed(4), +levels[i]!.toPrecision(3)]);
      last = i;
    }
  }
  return points;
}

export interface ResidualParts {
  parts: Part[];
  media: Record<string, Pcm>;
}

const instrument = (tones: AdditiveTone[]): AdditiveSpec => ({ kind: "additive", frequencies: "hz", partials: [], tones, release: 0.005 });

const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/** What is left of the recording (`rest`), as parts. One part for a recording of one channel (or of two equal
 *  ones); a centre, a left and a right part for a stereo one. */
export function residualParts(rest: Pcm): ResidualParts {
  const sr = rest.sampleRate;
  const n = rest.channels[0]!.length;
  const duration = n / sr;
  let stereo = rest.channels.length > 1;
  if (stereo) {
    let same = 0, power = 0;
    for (let i = 0; i < n; i++) {
      same += (rest.channels[0]![i]! - rest.channels[1]![i]!) ** 2;
      power += rest.channels[0]![i]! ** 2 + rest.channels[1]![i]! ** 2;
    }
    if (same < 1e-4 * power) stereo = false;
  }
  const mid: Pcm = { sampleRate: sr, channels: [Float32Array.from(rest.channels[0]!, (v, i) => (stereo ? (v + rest.channels[1]![i]!) / 2 : v))] };
  const sides: Pcm[] = stereo ? rest.channels.slice(0, 2).map((c) => ({ sampleRate: sr, channels: [c] })) : [mid];
  const hits = onsets(mid);
  const model = partials(mid, { onsets: hits });
  const media: Record<string, Pcm> = {};
  const ids = stereo ? ["residual", "residual-left", "residual-right"] : ["residual"];
  const tones: AdditiveTone[][] = ids.map(() => []);
  const notes: NoteEvent[][] = ids.map(() => []);
  const add = (part: number, t: number, dur: number, tone: AdditiveTone) => {
    tones[part]!.push(tone);
    notes[part]!.push({ t, dur: +dur.toFixed(5), pitch: 60, vel: 1, params: { tone: tones[part]!.length } });
  };

  // The partials: each track, read in each channel at the frames the tracker read the mean at.
  const size = sizeFor(sr, 0.093), hop = size >> 2, dt = hop / sr;
  const spectra = sides.map((side) => stft(side, { size, hop, phase: true }));
  const floor = 10 ** (-72 / 20);
  const edge = 1e-4;
  for (const track of model.tracks) {
    const points = track.slice(1, -1);
    if (points.length < 2 || Math.max(...points.map((p) => p[2])) < floor) continue;
    const hz = points[points.length >> 1]![1];
    // The note starts on a sample: the phases are counted from that sample.
    const start = Math.max(0, Math.round((points[0]![0] - dt) * sr)) / sr;
    spectra.forEach((spec, c) => {
      const read = points.map((p) => {
        const f = Math.min(spec.mag.length - 1, Math.round(p[0] / dt));
        const k = Math.max(1, Math.min(spec.bins - 2, Math.round((p[1] * size) / sr)));
        // The phase of a sine at the frame's centre: the bin's phase turned back by the half window.
        return { t: f * dt, hz: p[1], amp: stereo ? (peakNear(spec, f, p[1], 40)?.amp ?? 0) : p[2], phase: spec.phase![f]![k]! + Math.PI * k + Math.PI / 2 };
      });
      if (Math.max(...read.map((p) => p.amp)) < floor) return;
      const amps: [number, number][] = [[0, 0]];
      const cents: [number, number][] = [];
      const at = (f: number) => +(1200 * Math.log2(f / hz)).toFixed(3);
      const flat = (from: number, to: number, f: number) => {
        if (to - from > 2 * edge) cents.push([+(from - start + edge).toFixed(6), at(f)], [+(to - start - edge).toFixed(6), at(f)]);
      };
      flat(start, read[0]!.t, read[0]!.hz);
      read.forEach((p, i) => {
        amps.push([+(p.t - start).toFixed(6), +p.amp.toPrecision(4)]);
        const next = read[i + 1];
        if (!next) return;
        const expected = Math.PI * (p.hz + next.hz) * (next.t - p.t);
        flat(p.t, next.t, (expected + wrap(next.phase - p.phase - expected)) / (2 * Math.PI * (next.t - p.t)));
      });
      const end = read.at(-1)!;
      flat(end.t, end.t + dt, end.hz);
      amps.push([+(end.t + dt - start).toFixed(6), 0]);
      const phase = wrap(read[0]!.phase - 2 * Math.PI * read[0]!.hz * (read[0]!.t - start));
      add(stereo ? c + 1 : 0, start, end.t + dt - start, { partials: [[hz, amps, cents, +phase.toFixed(4)] satisfies AdditivePartial] });
    });
  }

  // The noise and the hits, per channel. In stereo, each band's share that the channels have in common (their
  // correlation in that band, over the whole sound) is the centre part's.
  const models = stereo ? sides.map((side) => partials(side, { onsets: hits })) : [model];
  const noise = models.map(noiseLevels);
  if (stereo) {
    const short = sides.map((side) => stft(side, { size: model.residual.size, hop: model.residual.size >> 1, phase: true }));
    noise[0]!.forEach((band, j) => {
      const { lo, hi } = model.residual.bands[j]!;
      const from = Math.max(1, Math.ceil((lo * model.residual.size) / sr)), to = Math.min(short[0]!.bins - 1, Math.ceil((hi * model.residual.size) / sr) - 1);
      let re = 0, pl = 0, pr = 0;
      for (let f = 0; f < short[0]!.mag.length; f++) {
        for (let k = from; k <= to; k++) {
          const a = short[0]!.mag[f]![k]!, b = short[1]!.mag[f]![k]!;
          re += a * b * Math.cos(short[0]!.phase![f]![k]! - short[1]!.phase![f]![k]!);
          pl += a * a;
          pr += b * b;
        }
      }
      const common = pl > 0 && pr > 0 ? Math.max(0, re / Math.sqrt(pl * pr)) : 0;
      const other = noise[1]![j]!;
      const centre = new Float32Array(band.levels.length);
      for (let f = 0; f < centre.length; f++) {
        const c = Math.sqrt(common) * Math.min(band.levels[f]!, other.levels[f] ?? 0);
        centre[f] = c;
        band.levels[f] = Math.sqrt(Math.max(0, band.levels[f]! ** 2 - c * c));
        if (f < other.levels.length) other.levels[f] = Math.sqrt(Math.max(0, other.levels[f]! ** 2 - c * c));
      }
      if (common > 0.05) add(0, 0, duration, { partials: [], noise: { frequency: +band.centre.toFixed(1), q: Q, level: thin(centre, model.residual.step) } });
    });
  }
  sides.forEach((side, c) => {
    const part = stereo ? c + 1 : 0;
    const own = models[c]!;
    for (const band of noise[c]!) {
      let top = 0;
      for (const v of band.levels) top = Math.max(top, v);
      if (top < 1e-5) continue;
      add(part, 0, duration, { partials: [], noise: { frequency: +band.centre.toFixed(1), q: Q, level: thin(band.levels, own.residual.step) } });
    }
    const x = side.channels[0]!;
    own.transients.forEach((hit, i) => {
      const from = Math.max(0, Math.round((hit.t - 0.006) * sr)), frames = Math.min(n - from, Math.round(0.046 * sr));
      if (frames < 16) return;
      const sound = x.slice(from, from + frames);
      const edge = Math.round(0.004 * sr);
      for (let j = 0; j < edge; j++) {
        sound[j] = sound[j]! * (j / edge);
        sound[frames - 1 - j] = sound[frames - 1 - j]! * (j / edge);
      }
      const key = `${ids[part]}:hit:${i}`;
      media[key] = { sampleRate: sr, channels: [sound] };
      add(part, from / sr, frames / sr, { partials: [], transient: { src: key } });
    });
  });

  const parts: Part[] = ids.map((id, i) => ({
    id,
    name: "residual",
    instrument: instrument(tones[i]!),
    notes: notes[i]!.slice().sort((a, b) => a.t - b.t),
    // A part at one side plays 3 dB up (the pan's law): taken off, so a tone's amplitude is the channel's.
    ...(i > 0 ? { pan: i === 1 ? -1 : 1, gainDb: -3.01 } : {}),
  }));
  return { parts: parts.filter((p) => p.notes!.length > 0), media };
}
