// Meters. All score time is counted in quarter notes ("beats" in this folder), so a bar of 6/8 is 3 beats long and
// has two pulses of 1.5. The pulse is what a tempo counts and what a groove divides.

export interface Meter {
  text: string;
  /** The numerator's groups: `[3]` for 3/4, `[6]` for 6/8, `[2, 2, 3]` for 2+2+3/8. */
  groups: readonly number[];
  denominator: number;
  /** Quarter notes in one bar. */
  barBeats: number;
  /** Where each pulse starts in the bar, in quarter notes. */
  pulses: readonly number[];
  /** The length of each pulse, in quarter notes. */
  pulseBeats: readonly number[];
  /** What a tempo counts, in quarter notes: the pulse; in an additive meter (whose pulses differ) the denominator's
   *  note. */
  beat: number;
  /** Parts a pulse divides into first: 3 in a compound meter, else 2. */
  division: 2 | 3;
  kind: "simple" | "compound" | "additive";
}

export function parseMeter(text: string): Meter {
  const m = /^(\d+(?:\+\d+)*)\/(\d+)$/.exec(text.trim());
  if (!m) throw new Error(`compose: "${text}" is not a meter (as in "3/4", "6/8", "2+2+3/8")`);
  const groups = m[1]!.split("+").map(Number);
  const denominator = Number(m[2]);
  if (![1, 2, 4, 8, 16, 32].includes(denominator) || groups.some((g) => g <= 0)) throw new Error(`compose: "${text}" is not a meter`);
  const unit = 4 / denominator;
  let lengths: number[];
  let kind: Meter["kind"];
  if (groups.length > 1) {
    kind = "additive";
    lengths = groups.map((g) => g * unit);
  } else if (groups[0]! % 3 === 0 && groups[0]! > 3 && denominator >= 8) {
    kind = "compound";
    lengths = Array.from({ length: groups[0]! / 3 }, () => 3 * unit);
  } else {
    kind = "simple";
    lengths = Array.from({ length: groups[0]! }, () => unit);
  }
  const pulses: number[] = [];
  let at = 0;
  for (const l of lengths) {
    pulses.push(at);
    at += l;
  }
  return { text: text.trim(), groups, denominator, barBeats: at, pulses, pulseBeats: lengths, beat: kind === "additive" ? unit : lengths[0]!, division: kind === "compound" ? 3 : 2, kind };
}

const EPS = 1e-6;
const onGrid = (x: number, step: number) => Math.abs(x / step - Math.round(x / step)) < EPS;

/** The metrical weight of a place in the bar, as Longuet-Higgins & Lee (1984) count it: 0 for the downbeat, and one
 *  less for each level of the metrical tree below it. A bar of four pulses has a half-bar level; a pulse divides by
 *  the meter's division, and then by two. */
export function metricWeight(meter: Meter, pos: number): number {
  const p = ((pos % meter.barBeats) + meter.barBeats) % meter.barBeats;
  if (p < EPS || meter.barBeats - p < EPS) return 0;
  let level = 0;
  const n = meter.pulses.length;
  if (meter.kind !== "additive" && n % 2 === 0 && n > 2) {
    level -= 1;
    if (onGrid(p, meter.barBeats / 2)) return level;
  }
  level -= 1;
  let index = 0;
  for (let i = 0; i < n; i++) if (meter.pulses[i]! <= p + EPS) index = i;
  const within = p - meter.pulses[index]!;
  if (within < EPS) return level;
  let step = meter.kind === "additive" ? 4 / meter.denominator : meter.pulseBeats[index]! / meter.division;
  for (let depth = 0; depth < 6; depth++) {
    level -= 1;
    if (onGrid(within, step)) return level;
    step /= 2;
  }
  return level - 1;
}

/** The pulse a place in the bar is in, and how far into it (0 to 1). */
export function pulseAt(meter: Meter, pos: number): { index: number; phase: number; length: number } {
  let index = 0;
  for (let i = 0; i < meter.pulses.length; i++) if (meter.pulses[i]! <= pos + EPS) index = i;
  const length = meter.pulseBeats[index]!;
  return { index, phase: (pos - meter.pulses[index]!) / length, length };
}

/** A place written `bar`, `bar.pulse` or `bar.pulse+fraction`, bars and pulses from 1 (`"8.3"` is the third pulse of
 *  bar 8, `"8.3+0.5"` half a pulse after it). Answers the bar from 0 and the quarter notes into it. */
export function parsePlace(text: string | number, meter: Meter): { bar: number; beat: number } {
  const m = /^(\d+)(?:\.(\d+))?(?:\+(\d*\.?\d+))?$/.exec(String(text).trim());
  if (!m) throw new Error(`compose: "${text}" is not a place (a bar, or bar.pulse, as in "7" or "8.3")`);
  const pulse = m[2] ? Number(m[2]) - 1 : 0;
  if (pulse >= meter.pulses.length) throw new Error(`compose: "${text}": a bar of ${meter.text} has ${meter.pulses.length} pulses`);
  const beat = meter.pulses[pulse]! + (m[3] ? Number(m[3]) * meter.pulseBeats[pulse]! : 0);
  return { bar: Number(m[1]) - 1, beat };
}
