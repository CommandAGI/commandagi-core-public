// `describe`: what a score is, read without sound. An agent reads it to check the long-range structure of what it
// wrote: the form as played, the keys, the tension of each bar beside the tension each section intends and the
// bars where they part, the counterpoint findings, and where each motif is used and how it was transformed.

import { type Finding, checkCounterpoint } from "./counterpoint";
import { type Expanded, expand, weightAt } from "./expand";
import { type PerformOptions, timeMapOf } from "./perform";
import type { Score } from "./score";
import { playerRange } from "./score";
import { type TensionPoint, tensionCurve } from "./tension";
import { keyName } from "./theory";

export interface Description {
  name?: string;
  bars: number;
  /** Quarter notes. */
  beats: number;
  seconds: number;
  /** The sections in the order played, as one line (`A A B A'`). */
  form: string;
  sections: { name: string; like?: string; bars: string; passes: number; key: string; meter: string; chords: string }[];
  /** Each change of key: the bar it happens in, and a pivot chord's two names. */
  keys: { bar: number; key: string; pivot?: string }[];
  voices: { name: string; player: string; role?: string; notes: number; lowest: number; highest: number }[];
  tension: TensionPoint[];
  /** How the measured tension follows the intended one over the bars that declare one: Pearson's r (1 is the same
   *  shape), and the bars where they differ by more than `partBy`. */
  intention?: { agreement: number; partBy: number; parts: { bar: number; section: string; measured: number; intended: number }[] };
  counterpoint: (Omit<Finding, "at"> & { bar: number; beat: number })[];
  motifs: { motif: string; uses: { section: string; voice: string; bar: number; beat: number; transform: string[] }[] }[];
  issues: string[];
}

export interface DescribeOptions extends PerformOptions {
  /** Measured and intended tension part where they differ by more than this. Default 0.25. */
  partBy?: number;
  /** Which rules of counterpoint the lines are checked for. Default: the style's (no style: `strict`). */
  counterpoint?: "strict" | "voice-leading" | "none";
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    ab += (a[i]! - ma) * (b[i]! - mb);
    aa += (a[i]! - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

export function describe(score: Score, options: DescribeOptions = {}): Description {
  return describeExpanded(expand(score), options);
}

export function describeExpanded(x: Expanded, options: DescribeOptions = {}): Description {
  const place = (beat: number) => {
    const bar = x.barAt(beat);
    const inBar = x.inBar(beat);
    let pulse = 0;
    bar.meter.pulses.forEach((p, i) => {
      if (p <= inBar + 1e-6) pulse = i;
    });
    return { bar: bar.number, beat: Math.round((pulse + 1 + (inBar - bar.meter.pulses[pulse]!) / bar.meter.pulseBeats[pulse]!) * 1000) / 1000 };
  };

  const tension = tensionCurve(x);
  const intended = tension.filter((t) => t.intended !== undefined);
  const partBy = options.partBy ?? 0.25;
  const intention =
    intended.length > 0
      ? {
          agreement: Math.round(pearson(intended.map((t) => t.total), intended.map((t) => t.intended!)) * 1000) / 1000,
          partBy,
          parts: intended.filter((t) => Math.abs(t.total - t.intended!) > partBy).map((t) => ({ bar: t.bar, section: t.section, measured: t.total, intended: t.intended! })),
        }
      : undefined;

  // The checker reads lines: a voice that plays chords, and the drums, are not lines.
  const ranges = new Map(x.score.players.map((p) => [p.name, playerRange(p)]));
  const lines = x.voices
    .filter((v) => v.role !== "drums" && v.role !== "comp")
    .map((v) => ({ name: v.name, notes: x.notes.filter((n) => n.voice === v.name), range: ranges.get(v.player) }))
    .filter((v) => v.notes.length > 0 && v.notes.every((n, i) => i === 0 || n.start > v.notes[i - 1]!.start + 1e-6));
  // The rules are those of a style: a walking bass under a blues head is not a fault. No style: every rule.
  const mode = options.counterpoint ?? (x.style ? (x.style.counterpoint ?? "none") : "strict");
  const kept = (rule: string) => mode === "strict" || rule.startsWith("parallel-") || rule === "voice-crossing" || rule === "range";
  const counterpoint = mode === "none" ? [] : checkCounterpoint(lines, (beat) => weightAt(x, beat) >= -1).filter((f) => kept(f.rule)).map(({ at, ...finding }) => ({ ...place(at), ...finding }));

  const keys: Description["keys"] = [];
  let current = "";
  const noteKey = (beat: number, pivot?: string) => {
    const name = keyName(x.keyAt(beat));
    if (name !== current) keys.push(pivot ? { bar: place(beat).bar, key: name, pivot } : { bar: place(beat).bar, key: name });
    current = name;
  };
  for (const section of x.sections) {
    noteKey(section.start);
    for (const c of x.chords) if (c.start >= section.start && c.start < section.end) noteKey(c.start, c.pivotFrom ? `${c.pivotFrom} = ${c.chord.symbol}` : undefined);
  }

  const motifs = new Map<string, Description["motifs"][number]["uses"]>();
  for (const use of x.uses) motifs.set(use.motif, [...(motifs.get(use.motif) ?? []), { section: use.section, voice: use.voice, ...place(use.at), transform: use.transform }]);

  return {
    name: x.score.name,
    bars: x.bars.filter((b) => !b.pickup).length,
    beats: x.length,
    seconds: Math.round(timeMapOf(x, options).duration * 1000) / 1000,
    form: x.sections.map((s) => s.name).join(" "),
    sections: x.sections.map((s) => ({
      name: s.name,
      ...(s.like ? { like: s.like } : {}),
      bars: `${s.firstBar}-${s.firstBar + s.bars - 1}`,
      passes: s.passes,
      key: keyName(s.key),
      meter: s.meter.text,
      chords: x.chords.filter((c) => c.start >= s.start && c.start < s.end).map((c) => c.chord.symbol).join(" "),
    })),
    keys,
    voices: x.voices.map((v) => {
      const own = x.notes.filter((n) => n.voice === v.name);
      return { name: v.name, player: v.player, ...(v.role ? { role: v.role } : {}), notes: own.length, lowest: Math.min(...own.map((n) => n.pitch)), highest: Math.max(...own.map((n) => n.pitch)) };
    }),
    tension,
    ...(intention ? { intention } : {}),
    counterpoint,
    motifs: [...motifs.entries()].map(([motif, uses]) => ({ motif, uses })),
    issues: x.issues,
  };
}

/** The description as lines of text: what an agent prints to read a score. */
export function describeText(d: Description): string {
  const lines: string[] = [];
  lines.push(`${d.name ?? "song"}: ${d.bars} bars, ${d.seconds} s. Form: ${d.form}`);
  for (const s of d.sections) lines.push(`  ${s.name}${s.like ? ` (like ${s.like})` : ""}  bars ${s.bars}${s.passes > 1 ? ` (${s.passes} passes)` : ""}  ${s.key}  ${s.meter}  ${s.chords}`);
  lines.push(`Keys: ${d.keys.map((k) => `bar ${k.bar} ${k.key}${k.pivot ? ` (pivot ${k.pivot})` : ""}`).join("; ")}`);
  lines.push(`Voices: ${d.voices.map((v) => `${v.name} (${v.notes} notes, ${v.lowest}–${v.highest})`).join("; ")}`);
  lines.push(`Tension by bar (total${d.intention ? " / intended" : ""}): ${d.tension.map((t) => (t.intended === undefined ? t.total.toFixed(2) : `${t.total.toFixed(2)}/${t.intended.toFixed(2)}`)).join(" ")}`);
  if (d.intention) {
    lines.push(`Intended tension: agreement r = ${d.intention.agreement}. ${d.intention.parts.length === 0 ? "No bar parts from it" : `Parts by more than ${d.intention.partBy} at bars ${d.intention.parts.map((p) => `${p.bar} (${p.measured} for ${p.intended})`).join(", ")}`}.`);
  }
  if (d.counterpoint.length > 0) lines.push(`Counterpoint: ${d.counterpoint.length} findings.`);
  for (const f of d.counterpoint) lines.push(`  bar ${f.bar} beat ${f.beat}  ${f.rule}  ${f.voices.join(" / ")}: ${f.detail}`);
  for (const m of d.motifs) lines.push(`Motif ${m.motif}: ${m.uses.map((u) => `${u.voice} bar ${u.bar}${u.transform.length ? ` [${u.transform.join(", ")}]` : ""}`).join("; ")}`);
  for (const issue of d.issues) lines.push(`Issue: ${issue}`);
  return lines.join("\n");
}
