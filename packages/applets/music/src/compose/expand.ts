// The form: a score expanded into the bars that are played and the notes that sound in them, still in score time
// (quarter notes from the start). Sections are put in order; repeats and endings are played out; a section that is
// `like` another takes its fields; motifs are developed; and the voices that are declared as a task (a line of
// the harmony, an accompaniment pattern, a counterpoint, a drum pattern) are written by their searches.
// `describe` (describe.ts) and `perform` (perform.ts) both read the result.

import { type LineNote, writeCounterpoint } from "./counterpoint";
import { DYNAMIC_LEVELS, type DynamicsCurve, dynamicsAt, parseDynamics } from "./dynamics";
import { type FitContext, applyChain, applyTransform, transformText } from "./motif";
import { type MNote, type Mark, parseNotes } from "./notes";
import { PATTERNS, type PatternNote, drumNotes } from "./patterns";
import { prng, seedOf } from "./random";
import type { Ending, Groove, Player, Score, Section, Voice, VoiceItem } from "./score";
import { playerRange } from "./score";
import { type Style, styleOf } from "./styles";
import { type Key, degreeToMidi, mod, parseKey, pcOf, toMidi, tonicMidi } from "./theory";
import { type Chord, parseHarmony } from "./theory-chords";
import { type Meter, metricWeight, parseMeter, parsePlace } from "./theory-meter";
import { type Range, realizeLines } from "./voicing";

export interface XBar {
  /** From 1, as a musician counts. A pickup has the number of the bar it leads into, and `pickup`. */
  number: number;
  section: string;
  /** Which section of the form, from 0. */
  instance: number;
  /** Which pass of a repeat, from 1. */
  pass: number;
  /** The bar's number in its section's pass, from 1. */
  inSection: number;
  start: number;
  beats: number;
  meter: Meter;
  pickup?: true;
}

export interface XChord {
  start: number;
  dur: number;
  chord: Chord;
  key: Key;
  pivotFrom?: string;
}

export interface XNote {
  voice: string;
  player: string;
  start: number;
  dur: number;
  pitch: number;
  marks: readonly Mark[];
  /** Notes with the same number are under one slur. */
  slur?: number;
  /** dB against the level of its place (an accompaniment's or a drum pattern's own accents). */
  accent?: number;
  drum?: { voice: string; flam?: true; open?: true };
  /** The motif it comes from. */
  motif?: string;
}

export interface XPhrase {
  start: number;
  end: number;
  players?: readonly string[];
  dynamics?: DynamicsCurve;
}

export interface XSection {
  name: string;
  like?: string;
  instance: number;
  start: number;
  end: number;
  /** The number of its first bar, and how many bars it plays with its repeats and endings. */
  firstBar: number;
  bars: number;
  passes: number;
  key: Key;
  meter: Meter;
  tension?: string;
  dynamics?: DynamicsCurve;
  groove?: Groove;
}

export interface XTempo {
  at: number;
  /** Quarter notes a minute. */
  qpm: number;
  over?: number;
  shape?: "linear" | "ritardando" | "accelerando";
}

export interface XVoice {
  name: string;
  player: string;
  role?: Voice["role"];
}

export interface XUse {
  motif: string;
  voice: string;
  section: string;
  at: number;
  transform: string[];
}

export interface Expanded {
  score: Score;
  style?: Style;
  key: Key;
  bars: XBar[];
  chords: XChord[];
  /** In time order. */
  notes: XNote[];
  voices: XVoice[];
  phrases: XPhrase[];
  sections: XSection[];
  tempo: XTempo[];
  uses: XUse[];
  /** Quarter notes in the whole piece. */
  length: number;
  /** What the expansion could not do as written (a note past its section's end, say). */
  issues: string[];
  barAt(beat: number): XBar;
  /** The place in the bar's meter, in quarter notes (a pickup counts back from its bar line). */
  inBar(beat: number): number;
  keyAt(beat: number): Key;
  chordAt(beat: number): XChord | undefined;
  /** True at the start of a pulse. */
  onPulse(beat: number): boolean;
}

const EPS = 1e-6;

function lastAtOrBefore<T extends { start: number }>(items: readonly T[], t: number): T | undefined {
  let lo = 0;
  let hi = items.length - 1;
  let found: T | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.start <= t + EPS) {
      found = items[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** A section with the fields of the section it is `like`. */
function resolveSections(score: Score): Map<string, Section> {
  const declared = new Map(score.sections.map((s) => [s.name, s]));
  const resolved = new Map<string, Section>();
  const resolve = (name: string, trail: string[]): Section => {
    const done = resolved.get(name);
    if (done) return done;
    const own = declared.get(name);
    if (!own) throw new Error(`compose: no section is named "${name}" (${[...declared.keys()].join(", ")})`);
    if (!own.like) {
      resolved.set(name, own);
      return own;
    }
    if (trail.includes(name)) throw new Error(`compose: sections are like each other in a circle: ${[...trail, name].join(" → ")}`);
    const base = resolve(own.like, [...trail, name]);
    const given = Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined));
    const voices = [...(base.voices ?? [])];
    for (const v of own.voices ?? []) {
      const name = v.name ?? v.player;
      const i = voices.findIndex((b) => (b.name ?? b.player) === name);
      // A voice with a transformation and no content of its own develops the other section's voice.
      if (i >= 0 && !v.content) voices[i] = { ...voices[i]!, ...v, content: voices[i]!.content, transform: [...(voices[i]!.transform ?? []), ...(v.transform ?? [])] };
      else if (i >= 0) voices[i] = v;
      else voices.push(v);
    }
    const merged: Section = { ...base, ...given, voices };
    resolved.set(name, merged);
    return merged;
  };
  for (const s of score.sections) resolve(s.name, []);
  return resolved;
}

const SATB: readonly Range[] = [[40, 60], [48, 67], [55, 74], [60, 81]];

export function expand(score: Score): Expanded {
  const style = styleOf(score.style);
  const seed = score.seed ?? 0;
  const players = new Map<string, Player>(score.players.map((p) => [p.name, p]));
  const motifs = new Map<string, MNote[]>((score.motifs ?? []).map((m) => [m.name, parseNotes(m.notes)]));
  const sections = resolveSections(score);
  const order = score.form ? score.form.trim().split(/\s+/) : score.sections.map((s) => s.name);

  const out: Expanded = {
    score,
    style,
    key: parseKey(score.key),
    bars: [],
    chords: [],
    notes: [],
    voices: [],
    phrases: [],
    sections: [],
    tempo: [],
    uses: [],
    length: 0,
    issues: [],
    barAt: (beat) => lastAtOrBefore(out.bars, beat) ?? out.bars[0]!,
    inBar: (beat) => {
      const bar = out.barAt(beat);
      return bar.pickup ? bar.meter.barBeats - bar.beats + (beat - bar.start) : beat - bar.start;
    },
    keyAt: (beat) => lastAtOrBefore(keys, beat)?.key ?? out.key,
    chordAt: (beat) => {
      const c = lastAtOrBefore(out.chords, beat);
      return c && beat < c.start + c.dur - EPS ? c : undefined;
    },
    onPulse: (beat) => {
      const bar = out.barAt(beat);
      const at = out.inBar(beat);
      return bar.meter.pulses.some((p) => Math.abs(p - at) < EPS);
    },
  };
  const keys: { start: number; key: Key }[] = [];
  let cursor = 0;
  let barNumber = 1;
  let slurs = 0;

  const voiceMeta = (voice: Voice): { name: string; player: Player; range: Range } => {
    const player = players.get(voice.player);
    if (!player) throw new Error(`compose: a voice names the player "${voice.player}", and no player has that name (${[...players.keys()].join(", ")})`);
    const name = voice.name ?? voice.player;
    if (!out.voices.some((v) => v.name === name)) out.voices.push({ name, player: player.name, role: voice.role ?? (player.family === "drums" ? "drums" : undefined) });
    else if (voice.role) out.voices.find((v) => v.name === name)!.role = voice.role;
    return { name, player, range: voice.range ? [toMidi(voice.range[0]), toMidi(voice.range[1])] : playerRange(player) };
  };

  interface Span {
    section: Section;
    instance: number;
    /** Where the content starts (the pickup, when there is one) and where bar 1 starts. */
    origin: number;
    start: number;
    end: number;
    bars: XBar[];
    key: Key;
  }
  interface Job {
    item: Exclude<VoiceItem, { type: "notes" | "use" | "rest" }>;
    name: string;
    player: Player;
    range: Range;
    from: number;
    to: number;
  }

  const placeIn = (span: Span, at: string | number): number => {
    const place = parsePlace(at, span.bars[0]!.meter);
    const bar = span.bars[place.bar];
    if (!bar) throw new Error(`compose: section "${span.section.name}": the place "${at}" is past its ${span.bars.length} bars`);
    return bar.start + place.beat;
  };
  const afterBars = (span: Span, from: number, count: number): number => {
    const index = span.bars.findIndex((b) => b.start <= from + EPS && from < b.start + b.beats - EPS);
    const last = span.bars[Math.min(span.bars.length, Math.max(0, index) + count) - 1]!;
    return Math.max(from, last.start + last.beats);
  };

  const renderVoice = (voice: Voice, span: Span, jobs: Job[]) => {
    const { name, player, range } = voiceMeta(voice);
    const centre = (range[0] + range[1]) / 2;
    // Degree 1 is the tonic a fifth or so under the middle of the range, so a line of an octave sits in the middle.
    const octave = voice.octave ?? [0, 1, 2, 3, 4, 5, 6, 7].reduce((best, o) => (Math.abs(tonicMidi(span.key, o) + 5 - centre) < Math.abs(tonicMidi(span.key, best) + 5 - centre) ? o : best), 4);
    let c = span.origin;
    let slur: number | undefined;
    let tied: XNote | undefined;
    for (const item of voice.content ?? []) {
      if (item.at !== undefined) c = placeIn(span, item.at);
      if (item.type === "rest") {
        if (item.bars) c = afterBars(span, c, item.bars);
        c += item.beats ?? 0;
        tied = undefined;
        continue;
      }
      if (item.type !== "notes" && item.type !== "use") {
        const to = item.bars ? Math.min(span.end, afterBars(span, c, item.bars)) : span.end;
        jobs.push({ item, name, player, range, from: c, to });
        c = to;
        continue;
      }
      let base: readonly MNote[];
      if (item.type === "notes") base = parseNotes(item.line);
      else {
        const motif = motifs.get(item.motif);
        if (!motif) throw new Error(`compose: section "${span.section.name}" uses the motif "${item.motif}", and no motif has that name (${[...motifs.keys()].join(", ")})`);
        base = motif;
      }
      const chain = [...(item.transform ?? []), ...(voice.transform ?? [])];
      for (let k = 0; k < (item.type === "use" ? (item.times ?? 1) : 1); k++) {
        const ctx: FitContext = { at: c, keyAt: out.keyAt, chordAt: (beat) => out.chordAt(beat)?.chord.tones.map(pcOf), strongAt: out.onPulse, octave };
        if (item.type === "use") out.uses.push({ motif: item.motif, voice: name, section: span.section.name, at: c, transform: chain.map(transformText) });
        // A trill mark is played: the note becomes the figure the ornament writes.
        const developed = applyChain(base, chain, ctx).flatMap((n) => (n.marks?.includes("trill") && n.degree !== undefined ? applyTransform([n], { op: "ornament", figure: "trill" }) : [n]));
        for (const n of developed) {
          if (n.rest) tied = undefined;
          else if (c >= span.end - EPS) out.issues.push(`section "${span.section.name}", voice "${name}": a note at beat ${(c - span.start).toFixed(2)} is past the section's end and is not played`);
          else {
            const pitch = n.pitch ?? degreeToMidi(out.keyAt(c), n.degree!, octave, n.alter ?? 0);
            if (tied && tied.pitch === pitch && Math.abs(tied.start + tied.dur - c) < EPS) {
              tied.dur += n.dur;
              if (n.slur === "start") tied.slur = slur = ++slurs;
            }
            else {
              if (n.slur === "start") slur = ++slurs;
              const note: XNote = { voice: name, player: player.name, start: c, dur: n.dur, pitch, marks: n.marks ?? [] };
              if (slur !== undefined) note.slur = slur;
              if (item.type === "use") note.motif = item.motif;
              out.notes.push(note);
              tied = n.tie ? note : undefined;
            }
            if (!n.tie) tied = undefined;
            if (n.slur === "end") slur = undefined;
          }
          c += n.dur;
        }
      }
    }
  };

  const voiceLine = (name: string, from: number, to: number): LineNote[] => {
    const own = out.notes.filter((n) => n.voice === name && n.start >= from - EPS && n.start < to - EPS).sort((a, b) => a.start - b.start);
    // The writer needs one note after another: a rest is the note before it held on.
    return own.map((n, i) => ({ start: n.start, dur: (own[i + 1]?.start ?? to) - n.start, pitch: n.pitch })).filter((n) => n.dur > EPS);
  };

  /** The pitch a voice had last before a time: a written line goes on from there. */
  const lastBefore = (voice: string, beat: number): number | undefined =>
    out.notes.filter((n) => n.voice === voice && n.start < beat - EPS).reduce<XNote | undefined>((last, n) => (!last || n.start >= last.start ? n : last), undefined)?.pitch;

  const runJobs = (span: Span, jobs: Job[]) => {
    const chordsIn = (from: number, to: number) =>
      out.chords.filter((c) => c.start < to - EPS && c.start + c.dur > from + EPS).map((c) => ({ ...c, start: Math.max(c.start, from), dur: Math.min(c.start + c.dur, to) - Math.max(c.start, from) }));
    const barsIn = (from: number, to: number) => span.bars.filter((b) => !b.pickup && b.start >= from - EPS && b.start < to - EPS);
    const emit = (job: Job, notes: readonly PatternNote[]) => {
      for (const n of notes) out.notes.push({ voice: job.name, player: job.player.name, start: n.start, dur: n.dur, pitch: n.pitch, marks: n.marks ?? [], accent: n.accent, drum: n.drum });
    };
    const harmonized = new Map<string, Job[]>();
    for (const job of jobs) {
      if (job.item.type !== "harmonize") continue;
      const group = `${job.item.of}@${job.from}-${job.to}`;
      harmonized.set(group, [...(harmonized.get(group) ?? []), job]);
    }
    for (const group of harmonized.values()) {
      const of = (group[0]!.item as { of: number }).of;
      const chords = chordsIn(group[0]!.from, group[0]!.to);
      const ranges: Range[] = Array.from({ length: of }, (_, i) => {
        const job = group.find((j) => (j.item as { part: number }).part === i + 1);
        if (job) return job.range;
        return of === 4 ? SATB[i]! : ([40 + Math.round((i * 24) / Math.max(1, of - 1)), 60 + Math.round((i * 21) / Math.max(1, of - 1))] as const);
      });
      const under = group.map((j) => (j.item as { under?: string }).under).find((u) => u !== undefined);
      const top = under === undefined ? [] : out.notes.filter((n) => n.voice === under);
      const melody = under === undefined ? undefined : chords.map((c) => top.find((n) => n.start <= c.start + EPS && c.start < n.start + n.dur - EPS)?.pitch);
      // The melody moves inside a chord: the note it leaves each chord on is what the next chord's parallels are with.
      const leaving = under === undefined ? undefined : chords.map((c) => top.filter((n) => n.start < c.start + c.dur - EPS).reduce<XNote | undefined>((last, n) => (!last || n.start >= last.start ? n : last), undefined)?.pitch);
      const from = group[0]!.from;
      const parts = Array.from({ length: of }, (_, i) => group.find((j) => (j.item as { part: number }).part === i + 1));
      const before = parts.map((job) => (job ? lastBefore(job.name, from) : undefined));
      const lines = realizeLines(chords.map((c) => c.chord), ranges, { key: span.key, melody, leaving, before: before.every((p) => p !== undefined) ? (before as number[]) : undefined, melodyBefore: under === undefined ? undefined : lastBefore(under, from) });
      for (const job of group) {
        const part = (job.item as { part: number }).part;
        if (part < 1 || part > of) throw new Error(`compose: harmonize: part ${part} of ${of} does not exist`);
        emit(job, chords.map((c, i) => ({ start: c.start, dur: c.dur, pitch: lines[i]![part - 1]! })));
      }
    }
    for (const job of jobs) {
      const { item } = job;
      const rand = prng(seedOf(seed, span.instance, span.start, job.name, item.type));
      if (item.type === "accompany") {
        const pattern = PATTERNS[item.pattern];
        if (!pattern) throw new Error(`compose: no accompaniment pattern is named "${item.pattern}" (${Object.keys(PATTERNS).join(", ")})`);
        const chords = chordsIn(job.from, job.to);
        if (chords.length > 0) emit(job, pattern({ chords, bars: barsIn(job.from, job.to), from: job.from, to: job.to, range: job.range, rand, voicing: item.voicing ?? style?.voicing, voices: item.voices, after: lastBefore(job.name, job.from) }));
      } else if (item.type === "drums") {
        const named = item.pattern ?? Object.keys(style?.drums ?? {})[0];
        const pattern = item.kit ? { per: item.per, kit: item.kit } : named ? style?.drums?.[named] : undefined;
        if (!pattern) throw new Error(`compose: drums: ${named ? `the style has no pattern named "${named}"` : "give a kit, or a pattern of the song's style"}`);
        emit(job, drumNotes(pattern, barsIn(job.from, job.to), item.fill === true ? (style?.fill ?? true) : item.fill));
      }
    }
    for (const job of jobs) {
      if (job.item.type !== "counterpoint") continue;
      const cantus = voiceLine(job.item.against, job.from, job.to);
      if (cantus.length < 2) throw new Error(`compose: counterpoint against "${job.item.against}": that voice has no notes in bars of section "${span.section.name}" to write against`);
      const written = writeCounterpoint(cantus, {
        key: out.keyAt(cantus[0]!.start),
        species: job.item.species,
        above: job.item.above,
        range: job.range,
        seed: seedOf(seed, span.instance, job.name),
        strong: job.item.species === "free" ? out.onPulse : undefined,
        after: lastBefore(job.name, cantus[0]!.start),
        givenBefore: lastBefore(job.item.against, cantus[0]!.start),
        then: out.notes.filter((n) => n.voice === job.name && n.start >= job.to - EPS).reduce<XNote | undefined>((first, n) => (!first || n.start < first.start ? n : first), undefined)?.pitch,
      });
      emit(job, written);
    }
  };

  order.forEach((sectionName, instance) => {
    const section = sections.get(sectionName);
    if (!section) throw new Error(`compose: the form names "${sectionName}", and no section has that name (${[...sections.keys()].join(", ")})`);
    const key = parseKey(section.key ?? score.key);
    const meter = parseMeter(section.meter ?? score.meter);
    const passes = section.repeat ?? 1;
    const harmony = section.harmony ? parseHarmony(section.harmony, key) : undefined;
    const bodyBars = section.bars ?? harmony?.bars.length;
    if (!bodyBars) throw new Error(`compose: section "${section.name}" has no length: give its bars or its harmony`);
    if (harmony && bodyBars % harmony.bars.length !== 0) throw new Error(`compose: section "${section.name}" has ${bodyBars} bars and a harmony of ${harmony.bars.length}; the harmony must fill the bars a whole number of times`);
    const sectionStart = cursor;
    const firstBar = barNumber;
    out.tempo.push({ at: cursor, qpm: (section.tempo ?? score.tempo) * meter.beat });

    for (let pass = 1; pass <= passes; pass++) {
      const ending: Ending | undefined = section.endings?.find((e) => (typeof e.pass === "number" ? e.pass === pass : e.pass.includes(pass)));
      const origin = cursor;
      const bars: XBar[] = [];
      if (section.pickup && pass === 1) {
        bars.push({ number: barNumber, section: section.name, instance, pass, inSection: 1, start: cursor, beats: section.pickup, meter, pickup: true });
        cursor += section.pickup;
      }
      const start = cursor;
      for (let b = 0; b < bodyBars + (ending?.bars ?? 0); b++) {
        bars.push({ number: barNumber++, section: section.name, instance, pass, inSection: b + 1, start: cursor, beats: meter.barBeats, meter });
        cursor += meter.barBeats;
      }
      out.bars.push(...bars);
      const sounding = bars.filter((b) => !b.pickup);
      const bodyEnd = sounding[bodyBars - 1]!.start + meter.barBeats;
      keys.push({ start: origin, key });

      const addHarmony = (line: ReturnType<typeof parseHarmony>, into: XBar[]) => {
        into.forEach((bar, b) => {
          for (const slot of line.bars[b % line.bars.length]!) {
            const last = out.chords[out.chords.length - 1];
            const at = bar.start + slot.from * bar.beats;
            const dur = (slot.to - slot.from) * bar.beats;
            if (slot.held && last && Math.abs(last.start + last.dur - at) < EPS) last.dur += dur;
            else out.chords.push({ start: at, dur, chord: slot.chord, key: slot.key, pivotFrom: slot.pivotFrom });
            if (slot.key !== keys[keys.length - 1]!.key) keys.push({ start: at, key: slot.key });
          }
        });
      };
      if (harmony) addHarmony(harmony, sounding.slice(0, bodyBars));
      if (ending?.harmony) addHarmony(parseHarmony(ending.harmony, harmony?.endKey ?? key), sounding.slice(bodyBars));

      for (const change of section.tempoChanges ?? []) {
        const place = parsePlace(change.at, meter);
        const bar = sounding[place.bar];
        if (!bar) throw new Error(`compose: section "${section.name}": the tempo change at "${change.at}" is past its bars`);
        out.tempo.push({ at: bar.start + place.beat, qpm: change.to * meter.beat, over: change.over, shape: change.shape });
      }

      const jobs: Job[] = [];
      const body: Span = { section, instance, origin, start, end: bodyEnd, bars: sounding.slice(0, bodyBars), key };
      for (const voice of section.voices ?? []) renderVoice(voice, body, jobs);
      runJobs(body, jobs);
      if (ending) {
        const endingJobs: Job[] = [];
        const span: Span = { section, instance, origin: bodyEnd, start: bodyEnd, end: cursor, bars: sounding.slice(bodyBars), key: harmony?.endKey ?? key };
        for (const voice of ending.voices ?? []) renderVoice(voice, span, endingJobs);
        runJobs(span, endingJobs);
      }

      const barSpan = (text: string): [number, number] => {
        const m = /^(\d+)(?:-(\d+))?$/.exec(text.trim());
        if (!m) throw new Error(`compose: section "${section.name}": "${text}" is not a span of bars (as in "1-4")`);
        const a = Number(m[1]);
        const b = Number(m[2] ?? m[1]);
        if (a < 1 || b < a || b > sounding.length) throw new Error(`compose: section "${section.name}": the phrase "${text}" is outside its ${sounding.length} bars`);
        return [a === 1 ? origin : sounding[a - 1]!.start, sounding[b - 1]!.start + sounding[b - 1]!.beats];
      };
      if (section.phrases?.length) {
        for (const phrase of section.phrases) {
          const [from, to] = barSpan(phrase.bars);
          out.phrases.push({ start: from, end: to, players: phrase.players, dynamics: phrase.dynamics ? parseDynamics(phrase.dynamics) : undefined });
        }
      } else {
        const size = style?.phraseBars ?? 4;
        for (let b = 0; b < sounding.length; b += size) {
          const last = sounding[Math.min(sounding.length, b + size) - 1]!;
          out.phrases.push({ start: b === 0 ? origin : sounding[b]!.start, end: last.start + last.beats });
        }
      }
    }
    out.sections.push({
      name: section.name,
      like: score.sections.find((s) => s.name === section.name)?.like,
      instance,
      start: sectionStart,
      end: cursor,
      firstBar,
      bars: barNumber - firstBar,
      passes,
      key,
      meter,
      tension: section.tension,
      groove: section.groove,
      dynamics: section.dynamics ? parseDynamics(section.dynamics) : undefined,
    });
  });

  out.length = cursor;
  out.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  out.tempo.sort((a, b) => a.at - b.at);
  out.phrases.sort((a, b) => a.start - b.start);
  return out;
}

/** The dynamic level (0..1) a player has at a score time: the phrase's line, else the section's, else mezzo-forte. */
export function levelAt(x: Expanded, player: string, beat: number): number {
  let level: number | undefined;
  for (const p of x.phrases) {
    if (!p.dynamics || beat < p.start - EPS || beat >= p.end - EPS || (p.players && !p.players.includes(player))) continue;
    level = dynamicsAt(p.dynamics, (beat - p.start) / (p.end - p.start));
  }
  if (level !== undefined) return level;
  for (const s of x.sections) if (s.dynamics && beat >= s.start - EPS && beat < s.end - EPS) return dynamicsAt(s.dynamics, (beat - s.start) / (s.end - s.start));
  return DYNAMIC_LEVELS.mf!;
}

/** The notes of one voice, in time order. */
export const notesOf = (x: Expanded, voice: string): XNote[] => x.notes.filter((n) => n.voice === voice);

/** The weight of a score time in its bar (0 the downbeat, lower is weaker). */
export const weightAt = (x: Expanded, beat: number): number => metricWeight(x.barAt(beat).meter, x.inBar(beat));

/** True when the pitch is the key's leading tone at that time. */
export const isLeadingTone = (x: Expanded, beat: number, pitch: number): boolean => mod(Math.round(pitch) - pcOf(x.keyAt(beat).tonic), 12) === 11;
