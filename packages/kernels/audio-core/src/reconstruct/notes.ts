// The notes of a recording, from what starts together. At each onset, the partials that are new (a peak that
// was not there before the onset, or stands 5 dB over what was) are explained by the fewest fundamentals: the
// fundamental whose multiples hold the most new amplitude is a note, then the next for what is left. Partials
// that begin together on one harmonic series are one source to the ear (Bregman, 1990: common onset and
// harmonicity), so a tone on a harmonic of a lower tone struck with it is not found here: `proposeHidden` (refine.ts)
// asks for those, and `refine` keeps one only when the distance falls. A sounding note that is struck again
// gains little level: it is found by its partials' phases, which a new stroke resets (the per-bin prediction of
// Bello et al., 2004).
import { hzToPitch } from "../performance";
import { framePeaks } from "../analysis/spectra";
import { peakNear, type Heard } from "./hear";

/** Harmonics kept per note. */
export const HARMONICS = 32;
// A low note's partials reach further than that: they are still its own, and not notes.
const REACH = 80;

export interface HeardNote {
  t: number;
  dur: number;
  /** MIDI at the recording's tuning, fractions. */
  pitch: number;
  /** Hz of the fundamental at the onset. */
  hz: number;
  /** The new partials' amplitudes together at the onset (1 is full scale). */
  amp: number;
  /** The amplitude each harmonic gained at the onset, from the first. 0 where none appeared. */
  gained: Float32Array;
  /** B in f_h = h f_1 sqrt(1 + B h²), from the partials' places. */
  stretch: number;
  /** "onset": new partials. "again": a sounding pitch struck again. "harmony": proposed from the chord.
   *  "held": a pitch that holds with no onset of its own (a pad, a bowed swell), read in what the notes leave.
   *  "melody": a note of the leading line (voice.ts). */
  from: "onset" | "again" | "harmony" | "held" | "melody";
  /** The spectra this note is read in, when it was found in what the notes before it leave of the recording
   *  (estimate and cancel): its levels are what is left there, not the recording's. */
  within?: Pick<Heard, "mix" | "lowMix" | "dt">;
  /** `within` is a stem of the recording (a trained model's separation), not what other notes left of it. */
  inStem?: boolean;
}

interface Peak {
  hz: number;
  amp: number;
  /** The amplitude gained over what was there before the onset; 0 when the peak is not new. */
  gain: number;
  used: boolean;
}

const FLOOR = 10 ** (-78 / 20);
const LOW = 180;
const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

interface Moment {
  /** The first frame whose window starts at the onset, and the last frame read after it. */
  at: number;
  peaks: Peak[];
  strongest: number;
}

/** The spectrum 46 to 70 ms after `t` as peaks, each marked new when it was not there (within a bin) in the
 *  windows that end at `t` and is still a peak 46 ms on (a hit's noise is not). A slow start (a breath, a bow)
 *  is not there yet: the peaks that are new 140 ms after `t` are added, when no other onset comes first. */
function moment(heard: Heard, t: number, next: number): Moment {
  const { spec, dt } = heard;
  const n0 = Math.round(t / dt);
  const last = spec.mag.length - 1;
  const at = Math.min(last, n0 + 2);
  const until = Math.round((next - 0.02) / dt) + 1;
  const early = Float32Array.from(spec.mag[at]!);
  if (at + 1 <= Math.min(last, until)) for (let k = 0; k < spec.bins; k++) early[k] = Math.max(early[k]!, spec.mag[at + 1]![k]!);
  const before = new Float32Array(spec.bins);
  for (let f = Math.max(0, n0 - 3); f <= n0 - 2; f++) for (let k = 0; k < spec.bins; k++) if (spec.mag[f]![k]! > before[k]!) before[k] = spec.mag[f]![k]!;
  const perBin = spec.sampleRate / spec.fftSize;
  const peaks: Peak[] = [];
  let strongest = 0;
  const read = (mag: Float32Array, was: Float32Array, frame: number, onlyNew: boolean) => {
    let top = 0, power = 0;
    for (let k = 1; k < spec.bins; k++) {
      top = Math.max(top, mag[k]!);
      power += mag[k]! * mag[k]!;
    }
    for (const p of framePeaks(spec, mag, LOW, Math.min(12000, spec.sampleRate / 2), Math.max(FLOOR, top * 10 ** (-52 / 20)))) {
      const k = Math.round(p.hz / perBin);
      const under = Math.max(was[k - 1] ?? 0, was[k]!, was[k + 1] ?? 0);
      let gain = p.amp >= 1.8 * under ? Math.sqrt(Math.max(0, p.amp * p.amp - under * under)) : 0;
      // A hit's noise is many peaks that are gone 46 ms on. A peak that is gone but held a tenth of the
      // frame's power (three bins of a hann peak hold 1.5 of its square) is a short tone.
      if (gain > 0 && frame + 2 <= last && 1.5 * p.amp * p.amp < 0.1 * power) {
        const stays = peakNear(spec, frame + 2, p.hz, 30);
        if (!stays || stays.amp < 0.3 * p.amp) gain = 0;
      }
      if (onlyNew && gain === 0) continue;
      strongest = Math.max(strongest, gain);
      peaks.push({ hz: p.hz, amp: p.amp, gain, used: false });
    }
  };
  read(early, before, Math.min(last, at + 1), false);
  // Under 180 Hz a 93 ms window does not part a bass note from a drum beside it: there the peaks are read in
  // 186 ms windows, the one that starts at the onset against the one that ends at it.
  const { low } = heard;
  const lowAfter = low.mag[Math.min(last, n0 + 4)]!, lowBefore = low.mag[Math.max(0, n0 - 4)]!;
  for (const p of framePeaks(low, lowAfter, 25, LOW, FLOOR)) {
    const k = Math.round((p.hz * low.fftSize) / low.sampleRate);
    const under = n0 - 4 < 0 ? 0 : Math.max(lowBefore[k - 1] ?? 0, lowBefore[k]!, lowBefore[k + 1] ?? 0);
    let gain = p.amp >= 1.8 * under ? Math.sqrt(Math.max(0, p.amp * p.amp - under * under)) : 0;
    // A thump (a key's or a hammer's) is gone from the next window; a note is not.
    if (gain > 0 && n0 + 8 <= last) {
      const later = low.mag[n0 + 8]!;
      if (Math.max(later[k - 1] ?? 0, later[k]!, later[k + 1] ?? 0) < 0.2 * p.amp) gain = 0;
    }
    strongest = Math.max(strongest, gain);
    peaks.push({ hz: p.hz, amp: p.amp, gain, used: false });
  }
  peaks.sort((x, y) => x.hz - y.hz);
  if (n0 + 6 <= Math.min(last, until)) {
    for (let k = 0; k < spec.bins; k++) before[k] = Math.max(before[k]!, early[k]!);
    read(spec.mag[n0 + 6]!, before, n0 + 6, true);
    peaks.sort((x, y) => x.hz - y.hz);
  }
  return { at, peaks, strongest };
}

interface Series {
  hz: number;
  stretch: number;
  /** Per harmonic, the peak on it or null. */
  on: (Peak | null)[];
  /** Every new peak on the series that no note has taken (two peaks can lie on one multiple). */
  fresh: Peak[];
  /** Their amplitudes together, the part of that on the odd multiples from the third to the ninth, and on the
   *  even ones. */
  score: number;
  odd: number;
  even: number;
}

/** The peaks on the multiples of `hz`. A stiff string's partials run sharp: each match moves the stretch that
 *  the next multiple is sought at. */
function seriesOf(peaks: readonly Peak[], hz: number, perBin: number, nyquist: number): Series {
  const on: (Peak | null)[] = new Array(REACH).fill(null);
  // B by least squares on (f_h / (h f_1))² - 1 = B (h² - 1): the high partials say it, the low ones barely.
  let num = 0, den = 0, stretch = 0, score = 0, odd = 0, even = 0;
  const fresh: Peak[] = [];
  for (let h = 1; h <= REACH; h++) {
    const want = h * hz * Math.sqrt((1 + stretch * h * h) / (1 + stretch));
    if (want > nyquist) break;
    // Never past a fifth of the way to the next multiple: there a peak is on no multiple.
    const reach = Math.min(0.2 * hz, Math.max(0.7 * perBin, want * (2 ** (Math.min(60, 22 + 2 * h) / 1200) - 1)));
    let best: Peak | null = null;
    for (const p of peaks) {
      if (Math.abs(p.hz - want) > reach) continue;
      if (!best || Math.abs(p.hz - want) < Math.abs(best.hz - want)) best = p;
      if (p.gain > 0 && !p.used) {
        fresh.push(p);
        score += p.gain;
        if (h % 2 === 0) even += p.gain;
        else if (h > 1 && h <= 9) odd += p.gain;
      }
    }
    if (!best) continue;
    on[h - 1] = best;
    if (h > 1 && on[0]) {
      const y = (best.hz / (h * on[0].hz)) ** 2 - 1;
      num += best.amp * (h * h - 1) * y;
      den += best.amp * (h * h - 1) ** 2;
      // Under five partials the estimate is the peaks' own error.
      stretch = h >= 5 ? Math.max(0, Math.min(0.005, num / den)) : 0;
    }
  }
  return { hz, stretch, on, fresh, score, odd, even };
}

/** The pitch of a series from its low partials, where stiffness moves them least. */
function fundamental(series: Series): number {
  let num = 0, den = 0;
  for (let h = 1; h <= 4; h++) {
    const p = series.on[h - 1];
    if (!p) continue;
    num += (p.hz / (h * Math.sqrt((1 + series.stretch * h * h) / (1 + series.stretch)))) * p.amp;
    den += p.amp;
  }
  return den > 0 ? num / den : series.hz;
}

/** How far the phase of the partial at `hz` is, in the first window after the onset, from where the two last
 *  windows before the onset say it would be (radians, 0..π), and its level after over before. A partial that
 *  rings through the onset is near 0; a new stroke starts it at a phase of its own. */
function phaseJump(heard: Heard, n0: number, hz: number): { jump: number; ratio: number } | null {
  const { spec } = heard;
  const a = n0 - 3, b = n0 - 2, c = n0 + 2;
  if (a < 0 || c >= spec.mag.length) return null;
  const pb = peakNear(spec, b, hz, 40), pc = peakNear(spec, c, hz, 40);
  if (!pb || !pc) return null;
  const k = Math.round((pb.hz * spec.fftSize) / spec.sampleRate);
  const phase = spec.phase!;
  const expected = (2 * Math.PI * pb.hz * spec.hop) / spec.sampleRate;
  const step = expected + wrap(phase[b]![k]! - phase[a]![k]! - expected);
  return { jump: Math.abs(wrap(phase[c]![k]! - phase[b]![k]! - (c - b) * step)), ratio: pc.amp / pb.amp };
}

/** True when the partial at `hz` held its phase and its level over the 0.1 s before the windows that the
 *  onset's test reads: only then does a jump at the onset say a new stroke. A voice of several detuned
 *  oscillators, a chorus or a vibrato moves a partial's phase and level all the time, and says nothing here. */
function steady(heard: Heard, n0: number, hz: number): boolean {
  const before = phaseJump(heard, n0 - 5, hz);
  return !!before && before.jump < 0.6 && before.ratio > 0.8 && before.ratio < 1.25;
}

/** True when the partials of a sounding series were struck again at the onset: of its first six that are not
 *  new, two in five have their phase reset and none has fallen (a new stroke gives each a phase of its own, so
 *  three in ten stay near the old phase by chance), or the fundamental has risen 2 dB. */
function struckAgain(heard: Heard, n0: number, series: Series): boolean {
  let tested = 0, reset = 0;
  for (let h = 0; h < 6; h++) {
    const p = series.on[h];
    if (!p || p.gain > 0) continue;
    const moved = phaseJump(heard, n0, p.hz);
    if (!moved || !steady(heard, n0, p.hz)) continue;
    if (h === 0 && moved.ratio >= 1.26) return true;
    if (h === 0 && moved.ratio < 0.9) return false;
    tested++;
    if (moved.jump >= 0.9 && moved.ratio >= 0.9) reset++;
  }
  return tested > 0 && reset >= Math.max(1, 0.4 * tested);
}

/** When the note's sound begins: the detector places a slow start (a bow, a breath) late. The fundamental's
 *  level is read every 4 ms through a window of 20 periods (46 ms at most: it parts a tone a step away and
 *  still places a start), and followed back from its top to a tenth of it. */
function startOf(heard: Heard, t: number, hz: number): number {
  if (hz < 180) return t;
  const x = heard.mono.channels[0]!;
  const sr = heard.sampleRate;
  const length = Math.round(sr * Math.max(0.012, Math.min(0.046, 20 / hz)));
  const step = 0.004;
  const level = (centre: number) => {
    const from = Math.round(centre * sr) - (length >> 1);
    let re = 0, im = 0;
    for (let i = 0; i < length; i++) {
      const j = from + i;
      if (j < 0 || j >= x.length) continue;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length);
      const phase = (2 * Math.PI * hz * i) / sr;
      re += x[j]! * w * Math.cos(phase);
      im += x[j]! * w * Math.sin(phase);
    }
    return Math.hypot(re, im);
  };
  const levels: number[] = [];
  for (let c = t - 0.16; c <= t + 0.12; c += step) levels.push(level(c));
  const first = Math.round(0.16 / step);
  let top = first;
  for (let i = first; i < levels.length; i++) if (levels[i]! > levels[top]!) top = i;
  let i = top;
  while (i > 0 && levels[i - 1]! >= 0.1 * levels[top]!) i--;
  // The sound was there all through the search: it has no start of its own here.
  if (i === 0) return t;
  const start = t - 0.16 + i * step + 0.15 * (length / sr);
  return Math.abs(start - t) > 0.012 ? Math.max(0, start) : t;
}

export interface NoteOptions {
  /** MIDI range of a note's fundamental. Default 28..103. */
  minPitch?: number;
  maxPitch?: number;
}

/** The notes that start at the recording's onsets. */
export function notesAtOnsets(heard: Heard, options: NoteOptions = {}): HeardNote[] {
  const { spec, dt, tuningHz } = heard;
  const minHz = tuningHz * 2 ** (((options.minPitch ?? 28) - 69.5) / 12), maxHz = tuningHz * 2 ** (((options.maxPitch ?? 103) - 68.5) / 12);
  const perBin = spec.sampleRate / spec.fftSize;
  const nyquist = spec.sampleRate / 2;
  const times = heard.onsets.map((o) => o.t);
  const found: HeardNote[] = [];
  let active: HeardNote[] = [];
  times.forEach((t, i) => {
    const { at, peaks, strongest } = moment(heard, t, times[i + 1] ?? Infinity);
    const n0 = Math.round(t / dt);
    const here: HeardNote[] = [];
    for (let round = 0; round < 10; round++) {
      // Every fundamental that a strong new partial can be a low multiple of, and whose own partial is in the
      // spectrum: new, or one that rang before and was struck again (its phase reset, its level not fallen). A
      // chord's tones lie on the multiples of a low pitch that nobody plays; that pitch has no partial of its
      // own. Of the fundamentals whose multiples hold nearly the most new amplitude, the highest is the note.
      // A series with new partials on its even multiples and none on its odd ones is the note an octave up
      // (and, when its own partial is new, a sound of one partial beside it: a drum's head, a hum).
      const roots = peaks.filter((p) => !p.used && p.gain >= strongest * 10 ** (-30 / 20)).sort((a, b) => b.gain - a.gain).slice(0, 12);
      const tried: Series[] = [];
      for (const p of roots) {
        for (let h = 1; h <= 8; h++) {
          const hz = p.hz / h;
          if (hz < minHz || hz > maxHz) continue;
          const series = seriesOf(peaks, hz, perBin, nyquist);
          const own = series.on[0];
          // (a bass with weak odd partials is still in tune with its octave; a drum's head is not).
          const tuned = own && series.on[1] && Math.abs(series.on[1].hz / (2 * own.hz) - 1) < 0.008;
          if (series.odd === 0 && series.even > 0.25 * series.score && !tuned) continue;
          // A drum on the same beat can hide a low fundamental: a note that sounds at this pitch stands for it.
          if (!own && !active.some((n) => Math.abs(n.hz / hz - 1) < 0.03)) continue;
          if (!own || own.gain === 0) {
            if (!struckAgain(heard, n0, series)) continue;
          }
          // A fundamental 30 dB under its own partials is a stray peak, and the series is another note's.
          if (own && own.amp < 0.03 * series.fresh.reduce((m, q) => Math.max(m, q.gain), 0)) continue;
          tried.push(series);
        }
      }
      if (tried.length === 0) break;
      const most = Math.max(...tried.map((x) => x.score));
      const series = tried.filter((x) => x.score >= 0.85 * most).reduce((a, b) => (b.hz > a.hz * 1.02 ? b : a));
      if (series.fresh.length === 0) break;
      // One new partial is a note when it is the fundamental and strong; else it is a stray.
      if (series.fresh.length === 1 && (series.fresh[0] !== series.on[0] || series.score < strongest * 10 ** (-12 / 20))) {
        series.fresh[0]!.used = true;
        continue;
      }
      const gained = new Float32Array(HARMONICS);
      series.on.slice(0, HARMONICS).forEach((q, h) => {
        if (q && q.gain > 0 && !q.used) gained[h] = q.gain;
      });
      for (const q of series.fresh) q.used = true;
      const hz = fundamental(series);
      here.push({ t, dur: 0, pitch: hzToPitch(hz, tuningHz), hz, amp: Math.sqrt(gained.reduce((x, a) => x + a * a, 0)), gained, stretch: series.stretch, from: "onset" });
    }
    // The notes that still sound, struck again: the fundamental's phase is reset, and its level moved, or
    // upper partials are new or reset too.
    active = active.filter((n) => peakNear(spec, at, n.hz, 40) || peakNear(spec, at, 2 * n.hz, 40)).sort((a, b) => a.hz - b.hz);
    for (const note of active) {
      if (t - note.t < 0.08 || here.some((n) => Math.abs(n.pitch - note.pitch) < 0.5)) continue;
      // A tone on a multiple of a note struck here has its partials reset by that note.
      if (here.some((n) => n.hz < note.hz * 0.97 && Math.abs(note.hz / n.hz - Math.round(note.hz / n.hz)) < 0.03 * Math.round(note.hz / n.hz))) continue;
      const series = seriesOf(peaks, note.hz, perBin, nyquist);
      if (!series.on[0]) continue;
      const first = phaseJump(heard, n0, series.on[0].hz);
      if (!first || first.jump < 0.9 || first.ratio < 0.9 || !steady(heard, n0, series.on[0].hz)) continue;
      const gained = new Float32Array(HARMONICS);
      let reset = 0, fresh = 0;
      series.on.slice(0, HARMONICS).forEach((p, h) => {
        if (!p) return;
        const moved = h === 0 ? first : phaseJump(heard, n0, p.hz);
        if (p.gain > 0) fresh++;
        else if (h > 0 && moved && moved.jump > 0.9) reset++;
        if (p.gain > 0 || !moved || moved.jump > 0.6) gained[h] = p.gain > 0 ? p.gain : p.amp;
      });
      if (fresh + reset < 2 && first.ratio < 1.26) continue;
      // The second stroke is about as strong as the first.
      if (Math.sqrt(gained.reduce((x, a) => x + a * a, 0)) < 0.6 * note.amp) continue;
      const hz = fundamental(series);
      here.push({ t, dur: 0, pitch: hzToPitch(hz, tuningHz), hz, amp: Math.sqrt(gained.reduce((s, a) => s + a * a, 0)), gained, stretch: series.stretch, from: "again" });
    }
    const loudest = here.reduce((m, n) => Math.max(m, n.amp), 0);
    for (const note of here) {
      if (note.amp < loudest * 10 ** (-20 / 20)) continue;
      // A note an octave over a note of this onset is that note's even partials: the lower one has odd
      // partials of its own, or it would not have been found.
      if (here.some((n) => Math.abs(note.hz / n.hz - 2) < 0.03)) continue;
      note.t = startOf(heard, t, note.hz);
      active = active.filter((n) => Math.abs(n.pitch - note.pitch) >= 0.5);
      active.push(note);
      found.push(note);
    }
  });
  // A note 20 dB under the loudest note within 1.5 s of it is a stray partial of the room or of a hit.
  const loud = found.filter((n) => n.amp >= 0.1 * found.reduce((m, o) => (Math.abs(o.t - n.t) <= 1.5 ? Math.max(m, o.amp) : m), 0));
  // One pitch within 80 ms twice (two onsets of one slow start) is one note: the stronger.
  const kept: HeardNote[] = [];
  for (const note of loud.sort((a, b) => b.amp - a.amp)) if (!kept.some((n) => Math.abs(n.t - note.t) < 0.08 && Math.abs(n.pitch - note.pitch) < 0.5)) kept.push(note);
  lengths(heard, kept);
  return kept.sort((a, b) => a.t - b.t || a.pitch - b.pitch);
}

/** Each note's length: until its fundamental falls 30 dB under its own top, drops out, or the same pitch
 *  starts again. The fundamental alone: a later note an octave up sounds on the second partial. Where the
 *  fundamental is not seen at the start (a weak one, a drum over it), the second partial stands for it. */
export function lengths(heard: Heard, notes: HeardNote[]): void {
  const { spec, low, dt } = heard;
  const last = spec.mag.length - 1;
  for (const note of notes) {
    const again = notes.filter((n) => n !== note && n.t > note.t + 0.03 && Math.abs(n.pitch - note.pitch) < 0.5).reduce((t, n) => Math.min(t, n.t), Infinity);
    const n0 = Math.round(note.t / dt);
    const read = (f: number, h: number) => peakNear(h * note.hz < 180 ? low : spec, f, h * note.hz, 40)?.amp ?? 0;
    const h = read(Math.min(last, n0 + 3), 1) > 0 || read(Math.min(last, n0 + 5), 1) > 0 ? 1 : 2;
    let top = 0, quiet = 0, end = n0 + 2;
    for (let f = n0 + 1; f <= last && f * dt < again - 0.01; f++) {
      const level = read(f, h);
      top = Math.max(top, level);
      if (level < Math.max(FLOOR, top * 0.03)) {
        if (++quiet > 2) break;
      } else {
        quiet = 0;
        end = f;
      }
    }
    // The window reaches half its length past the sound's end.
    note.dur = Math.max(0.05, Math.min(again - note.t, end * dt - note.t - (end < last ? 0.02 : 0)));
  }
}
