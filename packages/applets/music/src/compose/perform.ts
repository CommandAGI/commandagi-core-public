// `perform`: a score to a performance. The expansion gives notes in score time; this file gives each one what a
// player gives it: a time in seconds, a held length, a loudness, an articulation and its curves. Every step is a
// rule of `rules.ts` with a quantity, so a performance can be explained rule by rule, and 0 turns a rule off.
// The base is the KTH rule system (Friberg, Bresin & Sundberg 2006) and Todd's phrase arch (1992).
//
// Everything random is drawn from the score's seed: the same score gives the same performance.

import type { Articulation, Curve, NoteEvent, Part, Performance } from "@commandagi/audio-core/performance";
import { type Expanded, type XNote, expand, isLeadingTone, levelAt, weightAt } from "./expand";
import { pinkNoise, prng, seedOf } from "./random";
import { type RuleName, type Rules, ensembleRules, rulesFor } from "./rules";
import { type Family, type Groove, type Player, type Score, playerRange } from "./score";
import { mod, pcOf } from "./theory";
import { pulseAt } from "./theory-meter";
import { type TimeMap, buildTimeMap, declaredTempo } from "./tempo";

export interface PerformOptions {
  /** Rule quantities that replace the score's and the style's (not a player's own). */
  rules?: Rules;
  /** In place of the score's seed. */
  seed?: number;
}

const EPS = 1e-6;
const SUSTAINED: ReadonlySet<Family> = new Set(["strings", "woodwind", "brass", "voice"]);
const BREATHING: ReadonlySet<Family> = new Set(["woodwind", "brass", "voice"]);

/** The KTH melodic charge of a note against the chord's root, by semitones above it: how far the note is from the
 *  root on the circle of fifths (Friberg, Bresin & Sundberg 2006, table of melodic charge). */
const MELODIC_CHARGE = [0, 6.5, 2, 4.5, 4, 2.5, 6, 1, 5.5, 3, 3.5, 5];

const MARK_ARTICULATION: Partial<Record<string, Articulation>> = { staccato: "staccato", tenuto: "tenuto", accent: "accent", marcato: "marcato", sforzando: "accent", pizzicato: "pizzicato", ghost: "ghost", harmonic: "harmonic", muted: "muted", tremolo: "tremolo" };

/** The groove in force at a score time, and the place of that time in the groove's cycles. */
function grooveReader(x: Expanded, tempo: (beat: number) => number) {
  const grooveAt = (beat: number): Groove | undefined => {
    let section = x.sections[0];
    for (const s of x.sections) if (s.start <= beat + EPS) section = s;
    return section?.groove ?? x.score.groove ?? x.style?.groove;
  };
  const cycleOf = (groove: Groove, beat: number, steps: number) => {
    const bar = x.barAt(beat);
    const pulse = pulseAt(bar.meter, x.inBar(beat));
    const start = groove.bars ? bar.start - ((bar.inSection - 1) % groove.bars) * bar.beats : beat - pulse.phase * pulse.length;
    const length = groove.bars ? groove.bars * bar.beats : pulse.length;
    return { place: ((beat - start) / length) * steps, step: length / steps };
  };
  /** Where a score time sounds, still in score time: the swing first, then the table of offsets. */
  const warp = (beat: number): number => {
    const groove = grooveAt(beat);
    if (!groove) return beat;
    let out = beat;
    if (groove.swing && groove.swing !== 1) {
      const bar = x.barAt(beat);
      const pulse = pulseAt(bar.meter, x.inBar(beat));
      const pair = 2 * (groove.unit ?? 0.5) * pulse.length;
      const into = pulse.phase * pulse.length;
      const k = Math.floor(into / pair + EPS);
      const phase = Math.max(0, into / pair - k);
      // A written triplet is already where it sounds: only the even subdivisions swing.
      const third = phase * 3;
      if (phase > EPS && Math.abs(third - Math.round(third)) < 1e-4) return beat;
      let ratio = groove.swing;
      // Friberg & Sundström 2002: the ratio falls as the tempo rises, and is even near 320 beats a minute.
      if (groove.narrows) ratio = 1 + (ratio - 1) * Math.min(1, Math.max(0, (320 - tempo(beat) / bar.meter.beat) / 200));
      const long = ratio / (1 + ratio);
      const swung = phase < 0.5 ? phase * 2 * long : long + (phase - 0.5) * 2 * (1 - long);
      out = beat - into + (k + swung) * pair;
    }
    if (groove.offsets?.length) {
      const n = groove.offsets.length;
      const { place, step } = cycleOf(groove, beat, n);
      const i = Math.floor(place + EPS);
      const f = Math.max(0, place - i);
      out += step * (groove.offsets[mod(i, n)]! * (1 - f) + groove.offsets[mod(i + 1, n)]! * f);
    }
    return out;
  };
  const accentAt = (beat: number): number => {
    const groove = grooveAt(beat);
    if (!groove?.accents?.length) return 0;
    const n = groove.accents.length;
    const { place } = cycleOf(groove, beat, n);
    return Math.abs(place - Math.round(place)) < 0.05 ? groove.accents[mod(Math.round(place), n)]! : 0;
  };
  return { warp, accentAt };
}

/** The factors the ensemble's rules put on the tempo. */
function tempoFactors(x: Expanded, rules: Record<RuleName, number>): ((beat: number) => number)[] {
  const factors: ((beat: number) => number)[] = [];
  const phrases = x.phrases.filter((p) => !p.players);
  if (rules.phraseArch > 0 && phrases.length > 0) {
    // Todd 1992: the tempo follows a parabola over the phrase. The 1/3 keeps the phrase's mean tempo as declared.
    factors.push((beat) => {
      let phrase = phrases[0]!;
      for (const p of phrases) if (p.start <= beat + EPS) phrase = p;
      if (beat >= phrase.end) return 1;
      const xIn = (beat - phrase.start) / (phrase.end - phrase.start);
      return 1 - rules.phraseArch * 0.09 * ((2 * xIn - 1) ** 2 - 1 / 3);
    });
  }
  const last = x.bars[x.bars.length - 1];
  if (rules.finalRitard > 0 && last) {
    const span = Math.min(x.length / 2, 1.5 * last.beats);
    const endTempo = Math.max(0.3, 1 - 0.5 * rules.finalRitard);
    factors.push((beat) => (beat <= x.length - span ? 1 : Math.cbrt(1 + (endTempo ** 3 - 1) * Math.min(1, (beat - (x.length - span)) / span))));
  }
  const fermatas = x.notes.filter((n) => n.marks.includes("fermata"));
  if (fermatas.length > 0 && rules.fermata > 0) factors.push((beat) => (fermatas.some((n) => n.start <= beat && beat < n.start + n.dur) ? 1 / rules.fermata : 1));
  return factors;
}

function vibratoCurve(dur: number, vel: number, k: number, startAfter: number, rand: () => number): [number, number][] {
  // Prame 1997: about 6 Hz, a few tens of cents. Louder notes get a faster, wider vibrato, and it begins after the
  // note has started.
  const delay = Math.max(startAfter, Math.min(0.12 + 0.15 * (1 - vel), dur * 0.3));
  const rate = 5.2 + 1.2 * vel + (rand() - 0.5) * 0.4;
  const depth = k * (8 + 14 * vel) * Math.min(1, dur / 1.2);
  const points: [number, number][] = [[delay, 0]];
  const step = 1 / (rate * 8);
  for (let t = step; delay + t < dur; t += step) points.push([delay + t, depth * Math.min(1, t / 0.25) * Math.sin(2 * Math.PI * rate * t)]);
  return points;
}

/** Score time to seconds for an expanded score, with the ensemble's tempo rules applied. */
export function timeMapOf(x: Expanded, options: PerformOptions = {}): TimeMap {
  return buildTimeMap(declaredTempo(x.tempo), x.length, tempoFactors(x, ensembleRules(x.style?.rules, x.score.rules, options.rules)));
}

export function perform(score: Score, options: PerformOptions = {}): Performance {
  return performExpanded(expand(score), options);
}

/** `perform` on a score that is already expanded (`describe` and `perform` share one expansion). */
export function performExpanded(x: Expanded, options: PerformOptions = {}): Performance {
  const score = x.score;
  const seed = options.seed ?? score.seed ?? 0;
  const shared = [x.style?.rules, score.rules, options.rules];
  const ensemble = ensembleRules(...shared);
  const tempo = declaredTempo(x.tempo);
  const time: TimeMap = buildTimeMap(tempo, x.length, tempoFactors(x, ensemble));
  const groove = grooveReader(x, tempo);
  const quarters = Math.ceil(x.length) + 2;
  const sectionNoise = pinkNoise(quarters, prng(seedOf(seed, "rhythm section")));

  const declaredMelody = x.voices.filter((v) => v.role === "melody").map((v) => v.name);
  const pitched = x.voices.filter((v) => v.role !== "drums" && v.role !== "bass");
  const meanPitch = (voice: string) => {
    const own = x.notes.filter((n) => n.voice === voice);
    return own.reduce((sum, n) => sum + n.pitch, 0) / Math.max(1, own.length);
  };
  const melody = new Set(declaredMelody.length > 0 ? declaredMelody : pitched.length > 1 ? [[...pitched].sort((a, b) => meanPitch(b.name) - meanPitch(a.name))[0]!.name] : []);

  const phraseOf = (player: string, beat: number) => {
    let found: (typeof x.phrases)[number] | undefined;
    for (const p of x.phrases) if (beat >= p.start - EPS && beat < p.end - EPS && (!p.players || p.players.includes(player))) found = p;
    return found;
  };

  const parts: Part[] = [];
  for (const player of score.players) {
    const notes = x.notes.filter((n) => n.player === player.name);
    if (notes.length === 0) continue;
    const rules = rulesFor(player.family, shared, player.rules);
    const [low, high] = playerRange(player);
    const centre = (low + high) / 2;
    const drums = player.family === "drums";
    const sustained = SUSTAINED.has(player.family);
    const rand = prng(seedOf(seed, player.name, "curves"));

    // Timing: one deviation for each distinct onset of the player, so the notes of a chord stay together.
    const starts = [...new Set(notes.map((n) => Math.round(n.start * 960)))].sort((a, b) => a - b);
    const own = pinkNoise(starts.length, prng(seedOf(seed, player.name, "timing")));
    const tight = Math.min(1, Math.max(0, rules.tightness));
    const onsetOf = new Map<number, number>();
    const offsetOf = new Map<number, number>();
    let before = -Infinity;
    starts.forEach((tick, k) => {
      const beat = tick / 960;
      const leads = notes.some((n) => Math.round(n.start * 960) === tick && melody.has(n.voice));
      const deviation = rules.timingVariation * (tight * sectionNoise[Math.min(quarters - 1, Math.floor(beat))]! + Math.sqrt(1 - tight * tight) * own[k]!);
      const offset = (rules.layBack - (leads ? rules.melodyLead : 0) + deviation) / 1000;
      const t = Math.max(0, before + 0.002, time.secondsAt(groove.warp(beat)) + offset);
      onsetOf.set(tick, t);
      offsetOf.set(tick, t - time.secondsAt(groove.warp(beat)));
      before = t;
    });
    const onset = (n: XNote) => onsetOf.get(Math.round(n.start * 960))!;
    const nominalEnd = (n: XNote) => time.secondsAt(groove.warp(n.start + n.dur)) + offsetOf.get(Math.round(n.start * 960))!;

    // The note after each note in its own voice (the next onset: a chord's notes share it).
    const byVoice = new Map<string, XNote[]>();
    for (const n of notes) byVoice.set(n.voice, [...(byVoice.get(n.voice) ?? []), n]);
    const nextIn = new Map<XNote, XNote | undefined>();
    const prevIn = new Map<XNote, XNote | undefined>();
    for (const own of byVoice.values()) {
      own.forEach((n, i) => {
        nextIn.set(n, own.slice(i + 1).find((m) => m.start > n.start + EPS));
        prevIn.set(n, [...own.slice(0, i)].reverse().find((m) => m.start < n.start - EPS));
      });
    }
    const chordTop = new Map<number, number>();
    const chordSize = new Map<number, number>();
    for (const n of notes) {
      const tick = Math.round(n.start * 960);
      chordTop.set(tick, Math.max(chordTop.get(tick) ?? -Infinity, n.pitch));
      chordSize.set(tick, (chordSize.get(tick) ?? 0) + 1);
    }

    const events: NoteEvent[] = [];
    for (const n of notes) {
      const tick = Math.round(n.start * 960);
      const t = onset(n);
      const next = nextIn.get(n);
      const prev = prevIn.get(n);
      const written = nominalEnd(n) - t;
      const marks = new Set(n.marks);
      const slurredOn = n.slur !== undefined && next?.slur === n.slur;
      const slurredFrom = n.slur !== undefined && prev?.slur === n.slur;

      // Loudness: the level of the place, then each rule in dB.
      let db = groove.accentAt(n.start) + (n.accent ?? 0);
      db += rules.metricalAccent * Math.max(-2, Math.min(2, 2 + weightAt(x, n.start)));
      const phrase = phraseOf(player.name, n.start);
      if (phrase && rules.phraseArch > 0) {
        const xIn = (n.start - phrase.start) / (phrase.end - phrase.start);
        db += rules.phraseArch * 4.5 * (1 - (2 * xIn - 1) ** 2 - 2 / 3);
      }
      db += rules.highLoud * Math.max(-4, Math.min(4, (3 * (n.pitch - centre)) / 12));
      const chord = x.chordAt(n.start);
      const charge = chord && !drums ? MELODIC_CHARGE[mod(n.pitch - pcOf(chord.chord.root), 12)]! : 0;
      db += rules.melodicCharge * 0.2 * charge;
      const short = Math.max(0, Math.min(1, (0.6 - written) / 0.6));
      db -= rules.durationContrast * 1.5 * short;
      if (marks.has("accent")) db += rules.accent;
      if (marks.has("marcato")) db += rules.accent * 1.5;
      if (marks.has("sforzando")) db += rules.accent * 2;
      if (marks.has("tenuto")) db += 1;
      if (marks.has("ghost")) db -= 12;
      if ((chordSize.get(tick) ?? 1) > 1 && rules.melodyVoicing > 0) db += n.pitch === chordTop.get(tick) ? rules.melodyVoicing / 2 : -rules.melodyVoicing / 2;
      const vel = Math.min(1, Math.max(0.02, levelAt(x, player.name, n.start) * 10 ** (db / 30)));

      // Length and articulation.
      let articulation: Articulation | undefined;
      for (const m of n.marks) articulation = MARK_ARTICULATION[m] ?? articulation;
      let dur: number;
      if (drums) dur = n.drum?.open ? 0.35 : 0.1;
      else if (marks.has("staccato")) dur = Math.max(0.04, Math.min(0.2, written * rules.staccato));
      else if (slurredOn && next) {
        // One bow or one breath for the slur: the next note is joined, with no new attack.
        dur = sustained ? onset(next) - t : onset(next) - t + rules.overlap / 1000;
      } else {
        const share = marks.has("tenuto") ? 1 : slurredFrom ? rules.legato * 0.92 : rules.legato;
        dur = written * share * (1 + (rules.melodicCharge * 0.004 * charge - rules.durationContrast * 0.1 * short));
      }
      if (slurredFrom && sustained && !articulation) articulation = "legato";
      if (!drums && next && !slurredOn) {
        const gap = onset(next) - (t + dur);
        if (next.pitch === n.pitch && gap < rules.repetitionGap / 1000) dur = Math.max(0.03, onset(next) - t - rules.repetitionGap / 1000);
        // A phrase ends with a breath (or a change of bow), and the breath takes its time from the last note.
        const ends = phrase && next.start >= phrase.end - EPS;
        const pause = BREATHING.has(player.family) ? rules.breath : player.family === "strings" ? rules.breath / 5 : 0;
        if (ends && pause > 0 && gap < pause) dur = Math.max(dur * 0.6, onset(next) - t - pause);
      }
      dur = Math.max(0.02, dur);

      const event: NoteEvent = { t, dur, pitch: n.pitch, vel };
      if (articulation) event.articulation = articulation;
      if (n.drum) event.params = { open: n.drum.open ? 1 : 0 };

      // Intonation and the curves inside the note.
      if (rules.leadingTone > 0 && next && next.pitch - n.pitch === 1 && isLeadingTone(x, n.start, n.pitch)) event.pitch = n.pitch + rules.leadingTone / 100;
      const pitchCurve: [number, number][] = [];
      let glide = 0;
      if (rules.portamento > 0 && slurredFrom && prev && Math.abs(prev.pitch - n.pitch) >= 3) {
        glide = Math.min(dur * 0.3, 0.04 + 0.08 * rules.portamento);
        pitchCurve.push([0, (prev.pitch - n.pitch) * 100 * Math.min(1, 0.5 * rules.portamento)], [glide, 0]);
      }
      const plain = !articulation || articulation === "legato" || articulation === "tenuto" || articulation === "accent";
      if (rules.vibrato > 0 && dur > 0.35 && plain) pitchCurve.push(...vibratoCurve(dur, vel, rules.vibrato, glide, rand));
      if (pitchCurve.length > 0) event.pitchCurve = pitchCurve;
      if (sustained && rules.swell > 0 && dur > 0.5 && plain) {
        const k = Math.min(1.5, rules.swell);
        event.ampCurve = [[0, 1 - 0.18 * k], [dur * 0.4, 1 + 0.06 * k], [dur, Math.max(0.3, 1 - 0.3 * k)]];
      }
      if (sustained && dur > 0.2) event.timbreCurve = [[0, Math.min(1, vel * 0.85)], [dur * 0.4, Math.min(1, vel * 1.1)], [dur, vel * 0.6]];
      events.push(event);
      // A flam is two strokes: a soft one just before the main one.
      if (n.drum?.flam) events.push({ ...event, t: Math.max(0, t - 0.03), vel: vel * 0.55, articulation: "ghost" });
    }
    events.sort((a, b) => a.t - b.t || a.pitch - b.pitch);

    const controls: Record<string, Curve> = {};
    if (rules.pedal > 0 && player.family === "keyboard") {
      // Repp 1996: the pedal comes up at the change of harmony and goes down again just after the new notes sound.
      const changes = x.chords.map((c) => time.secondsAt(groove.warp(c.start))).filter((t) => t >= events[0]!.t - 0.5 && t <= events[events.length - 1]!.t);
      const sustain: [number, number][] = [[0, 0]];
      changes.forEach((t, i) => {
        if (i > 0) sustain.push([Math.max(0, t - 0.03), rules.pedal], [t + 0.02, 0]);
        sustain.push([t + 0.07, 0], [t + 0.13, rules.pedal]);
      });
      if (changes.length > 0) {
        sustain.push([time.duration, rules.pedal], [time.duration + 0.1, 0]);
        controls.sustain = sustain;
      }
    }

    const part = (id: string, shift: (e: NoteEvent, i: number) => NoteEvent, place: Player["place"], gainDb: number | undefined): Part => {
      const out: Part = { id, name: player.name, notes: events.map(shift).sort((a, b) => a.t - b.t || a.pitch - b.pitch) };
      if (player.instrument) out.instrument = player.instrument;
      if (Object.keys(controls).length > 0) out.controls = controls;
      if (player.effects) out.effects = player.effects;
      if (player.sends) out.sends = player.sends;
      if (place) out.place = place;
      if (gainDb !== undefined) out.gainDb = gainDb;
      return out;
    };
    const desks = Math.max(1, Math.round(player.desks ?? 1));
    if (desks === 1) parts.push(part(player.name, (e) => e, player.place, player.gainDb));
    else {
      // A section is several players: each a little out of tune and out of time with the others, across a width.
      for (let d = 0; d < desks; d++) {
        const spread = d / (desks - 1) - 0.5;
        const deskRand = prng(seedOf(seed, player.name, "desk", d));
        const late = ((deskRand() - 0.5) * rules.async) / 1000;
        const detune = (spread * 2 * rules.detune) / 100;
        const place = player.place ? { ...player.place, azimuth: player.place.azimuth + spread * (player.place.width ?? 20), width: (player.place.width ?? 20) / desks } : undefined;
        const gain = (player.gainDb ?? 0) - 10 * Math.log10(desks);
        parts.push(part(`${player.name}.${d + 1}`, (e) => ({ ...e, t: Math.max(0, e.t + late + ((deskRand() - 0.5) * rules.async) / 2000), pitch: e.pitch + detune }), place, gain));
      }
    }
  }

  const performance: Performance = { duration: time.duration, parts, seed };
  if (score.tuningHz) performance.tuningHz = score.tuningHz;
  if (score.room) performance.room = score.room;
  if (score.master) performance.master = score.master;
  return performance;
}
