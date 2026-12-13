// The dynamics line: marks and hairpins over a span, as a score writes them under a phrase.
//
//   "p < f > p"    piano at the start, a crescendo to forte at the middle, a diminuendo to piano at the end
//   "mf"           mezzo-forte throughout
//   "p f"          piano, then forte at once from the middle (no hairpin: a step)
//   "p <"          piano, growing by one mark to the end
//
// The marks are spread evenly over the span. A level is 0..1; `perform` maps it to a player's velocity.

export const DYNAMIC_LEVELS: Readonly<Record<string, number>> = { ppp: 0.16, pp: 0.26, p: 0.38, mp: 0.5, mf: 0.62, f: 0.76, ff: 0.88, fff: 0.97 };
const ONE_MARK = 0.12;

/** Points `[place 0..1, level]`: linear between points. A step is two points at one place. */
export type DynamicsCurve = readonly (readonly [number, number])[];

export function parseDynamics(line: string): DynamicsCurve {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) throw new Error(`compose: a dynamics line is empty`);
  const marks: { level: number; hairpinAfter?: "<" | ">" }[] = [];
  let leading: "<" | ">" | undefined;
  for (const token of tokens) {
    if (token === "<" || token === ">") {
      const last = marks[marks.length - 1];
      if (last) last.hairpinAfter = token;
      else leading = token;
      continue;
    }
    const level = DYNAMIC_LEVELS[token];
    if (level === undefined) throw new Error(`compose: "${token}" is not a dynamic mark (${Object.keys(DYNAMIC_LEVELS).join(" ")}, "<", ">")`);
    marks.push({ level });
  }
  if (marks.length === 0) throw new Error(`compose: dynamics "${line}" has a hairpin and no mark`);
  const clamp = (v: number) => Math.min(1, Math.max(0.05, v));
  if (leading) marks.unshift({ level: clamp(marks[0]!.level + (leading === "<" ? -ONE_MARK : ONE_MARK)), hairpinAfter: leading });
  const end = marks[marks.length - 1]!;
  if (end.hairpinAfter) marks.push({ level: clamp(end.level + (end.hairpinAfter === "<" ? ONE_MARK : -ONE_MARK)) });
  if (marks.length === 1) return [[0, marks[0]!.level], [1, marks[0]!.level]];
  const points: [number, number][] = [];
  marks.forEach((mark, i) => {
    const x = i / (marks.length - 1);
    const before = marks[i - 1];
    if (before && !before.hairpinAfter) points.push([x, before.level]);
    points.push([x, mark.level]);
  });
  return points;
}

export function dynamicsAt(curve: DynamicsCurve, x: number): number {
  if (x <= curve[0]![0]) return curve[0]![1];
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!;
    const b = curve[i]!;
    if (x < b[0]) return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
  }
  return curve[curve.length - 1]![1];
}
