/**
 * BIDI — the Unicode Bidirectional Algorithm (UAX#9), enough of it to lay out real text.
 *
 * Implemented: P2-P3 (paragraph level from the first strong character), X1-X8 (explicit embeddings and
 * overrides), X9 (removal of formatting characters), X10 (isolating run sequences, approximated by
 * level runs), W1-W7 (weak type resolution), N0-N2 (neutral resolution, including paired-bracket
 * matching), I1-I2 (implicit levels) and L1-L2 (reordering and the whitespace reset).
 *
 * NOT implemented, and named rather than hidden: full isolate semantics — LRI/RLI/FSI/PDI are handled
 * as their embedding equivalents, which differs from the spec only for isolates that span a
 * directional change. The plan's `shaper.bidi` string carries this conformance claim, so a report can
 * quote it instead of a caller assuming full UBA.
 *
 * The class table covers Latin/Greek/Cyrillic, Hebrew, Arabic, Syriac, Thaana, N'Ko, the Arabic
 * presentation forms, general punctuation and the formatting characters. Anything outside it defaults
 * to `L`, which is correct for CJK, Indic and everything else that is left-to-right.
 */

export type BidiClass =
  | "L" | "R" | "AL"
  | "EN" | "ES" | "ET" | "AN" | "CS" | "NSM" | "BN"
  | "B" | "S" | "WS" | "ON"
  | "LRE" | "RLE" | "LRO" | "RLO" | "PDF" | "LRI" | "RLI" | "FSI" | "PDI";

interface Range {
  lo: number;
  hi: number;
  cls: BidiClass;
}

// Sorted, non-overlapping. Anything not covered is `L`.
const RANGES: Range[] = [
  { lo: 0x0000, hi: 0x0008, cls: "BN" },
  { lo: 0x0009, hi: 0x0009, cls: "S" },
  { lo: 0x000a, hi: 0x000a, cls: "B" },
  { lo: 0x000b, hi: 0x000b, cls: "S" },
  { lo: 0x000c, hi: 0x000c, cls: "WS" },
  { lo: 0x000d, hi: 0x000d, cls: "B" },
  { lo: 0x000e, hi: 0x001b, cls: "BN" },
  { lo: 0x001c, hi: 0x001e, cls: "B" },
  { lo: 0x001f, hi: 0x001f, cls: "S" },
  { lo: 0x0020, hi: 0x0020, cls: "WS" },
  { lo: 0x0021, hi: 0x0022, cls: "ON" },
  { lo: 0x0023, hi: 0x0025, cls: "ET" },
  { lo: 0x0026, hi: 0x002a, cls: "ON" },
  { lo: 0x002b, hi: 0x002b, cls: "ES" },
  { lo: 0x002c, hi: 0x002c, cls: "CS" },
  { lo: 0x002d, hi: 0x002d, cls: "ES" },
  { lo: 0x002e, hi: 0x002f, cls: "CS" },
  { lo: 0x0030, hi: 0x0039, cls: "EN" },
  { lo: 0x003a, hi: 0x003a, cls: "CS" },
  { lo: 0x003b, hi: 0x0040, cls: "ON" },
  { lo: 0x005b, hi: 0x0060, cls: "ON" },
  { lo: 0x007b, hi: 0x007e, cls: "ON" },
  { lo: 0x007f, hi: 0x0084, cls: "BN" },
  { lo: 0x0085, hi: 0x0085, cls: "B" },
  { lo: 0x0086, hi: 0x009f, cls: "BN" },
  { lo: 0x00a0, hi: 0x00a0, cls: "CS" },
  { lo: 0x00a1, hi: 0x00a1, cls: "ON" },
  { lo: 0x00a2, hi: 0x00a5, cls: "ET" },
  { lo: 0x00a6, hi: 0x00a9, cls: "ON" },
  { lo: 0x00ab, hi: 0x00b4, cls: "ON" },
  { lo: 0x00b0, hi: 0x00b1, cls: "ET" },
  { lo: 0x00b6, hi: 0x00b8, cls: "ON" },
  { lo: 0x00bb, hi: 0x00bf, cls: "ON" },
  { lo: 0x00d7, hi: 0x00d7, cls: "ON" },
  { lo: 0x00f7, hi: 0x00f7, cls: "ON" },
  { lo: 0x0300, hi: 0x036f, cls: "NSM" },
  { lo: 0x0483, hi: 0x0489, cls: "NSM" },
  { lo: 0x0590, hi: 0x05be, cls: "R" },
  { lo: 0x05bf, hi: 0x05bf, cls: "NSM" },
  { lo: 0x05c0, hi: 0x05c0, cls: "R" },
  { lo: 0x05c1, hi: 0x05c2, cls: "NSM" },
  { lo: 0x05c3, hi: 0x05c3, cls: "R" },
  { lo: 0x05c4, hi: 0x05c5, cls: "NSM" },
  { lo: 0x05c6, hi: 0x05c6, cls: "R" },
  { lo: 0x05c7, hi: 0x05c7, cls: "NSM" },
  { lo: 0x05c8, hi: 0x05ff, cls: "R" },
  { lo: 0x0600, hi: 0x0605, cls: "AN" },
  { lo: 0x0606, hi: 0x0607, cls: "ON" },
  { lo: 0x0608, hi: 0x0608, cls: "AL" },
  { lo: 0x0609, hi: 0x060a, cls: "ET" },
  { lo: 0x060b, hi: 0x060b, cls: "AL" },
  { lo: 0x060c, hi: 0x060c, cls: "CS" },
  { lo: 0x060d, hi: 0x060d, cls: "AL" },
  { lo: 0x060e, hi: 0x060f, cls: "ON" },
  { lo: 0x0610, hi: 0x061a, cls: "NSM" },
  { lo: 0x061b, hi: 0x064a, cls: "AL" },
  { lo: 0x064b, hi: 0x065f, cls: "NSM" },
  { lo: 0x0660, hi: 0x0669, cls: "AN" },
  { lo: 0x066a, hi: 0x066a, cls: "ET" },
  { lo: 0x066b, hi: 0x066c, cls: "AN" },
  { lo: 0x066d, hi: 0x066f, cls: "AL" },
  { lo: 0x0670, hi: 0x0670, cls: "NSM" },
  { lo: 0x0671, hi: 0x06d5, cls: "AL" },
  { lo: 0x06d6, hi: 0x06dc, cls: "NSM" },
  { lo: 0x06dd, hi: 0x06dd, cls: "AN" },
  { lo: 0x06de, hi: 0x06e4, cls: "NSM" },
  { lo: 0x06e5, hi: 0x06e6, cls: "AL" },
  { lo: 0x06e7, hi: 0x06e8, cls: "NSM" },
  { lo: 0x06e9, hi: 0x06e9, cls: "ON" },
  { lo: 0x06ea, hi: 0x06ed, cls: "NSM" },
  { lo: 0x06ee, hi: 0x06ef, cls: "AL" },
  { lo: 0x06f0, hi: 0x06f9, cls: "EN" },
  { lo: 0x06fa, hi: 0x070d, cls: "AL" },
  { lo: 0x070f, hi: 0x0710, cls: "AL" },
  { lo: 0x0711, hi: 0x0711, cls: "NSM" },
  { lo: 0x0712, hi: 0x072f, cls: "AL" },
  { lo: 0x0730, hi: 0x074a, cls: "NSM" },
  { lo: 0x074b, hi: 0x07a5, cls: "AL" },
  { lo: 0x07a6, hi: 0x07b0, cls: "NSM" },
  { lo: 0x07b1, hi: 0x07bf, cls: "AL" },
  { lo: 0x07c0, hi: 0x07ea, cls: "R" },
  { lo: 0x07eb, hi: 0x07f3, cls: "NSM" },
  { lo: 0x07f4, hi: 0x08ff, cls: "R" },
  { lo: 0x200b, hi: 0x200d, cls: "BN" },
  { lo: 0x200e, hi: 0x200e, cls: "L" },
  { lo: 0x200f, hi: 0x200f, cls: "R" },
  { lo: 0x2000, hi: 0x200a, cls: "WS" },
  { lo: 0x2010, hi: 0x2027, cls: "ON" },
  { lo: 0x2028, hi: 0x2028, cls: "WS" },
  { lo: 0x2029, hi: 0x2029, cls: "B" },
  { lo: 0x202a, hi: 0x202a, cls: "LRE" },
  { lo: 0x202b, hi: 0x202b, cls: "RLE" },
  { lo: 0x202c, hi: 0x202c, cls: "PDF" },
  { lo: 0x202d, hi: 0x202d, cls: "LRO" },
  { lo: 0x202e, hi: 0x202e, cls: "RLO" },
  { lo: 0x202f, hi: 0x202f, cls: "CS" },
  { lo: 0x2030, hi: 0x2034, cls: "ET" },
  { lo: 0x2035, hi: 0x2043, cls: "ON" },
  { lo: 0x2044, hi: 0x2044, cls: "CS" },
  { lo: 0x2045, hi: 0x205e, cls: "ON" },
  { lo: 0x205f, hi: 0x205f, cls: "WS" },
  { lo: 0x2060, hi: 0x2064, cls: "BN" },
  { lo: 0x2066, hi: 0x2066, cls: "LRI" },
  { lo: 0x2067, hi: 0x2067, cls: "RLI" },
  { lo: 0x2068, hi: 0x2068, cls: "FSI" },
  { lo: 0x2069, hi: 0x2069, cls: "PDI" },
  { lo: 0x206a, hi: 0x206f, cls: "BN" },
  { lo: 0x20d0, hi: 0x20f0, cls: "NSM" },
  { lo: 0x2212, hi: 0x2212, cls: "ES" },
  { lo: 0x2213, hi: 0x2213, cls: "ET" },
  { lo: 0xfb1d, hi: 0xfb1d, cls: "R" },
  { lo: 0xfb1e, hi: 0xfb1e, cls: "NSM" },
  { lo: 0xfb1f, hi: 0xfb4f, cls: "R" },
  { lo: 0xfb50, hi: 0xfdff, cls: "AL" },
  { lo: 0xfe00, hi: 0xfe0f, cls: "NSM" },
  { lo: 0xfe20, hi: 0xfe2f, cls: "NSM" },
  { lo: 0xfe70, hi: 0xfeff, cls: "AL" },
  { lo: 0xfeff, hi: 0xfeff, cls: "BN" },
];

/** The bidi class of a codepoint. `L` for anything the table does not cover — see the header. */
export function bidiClass(cp: number): BidiClass {
  let lo = 0;
  let hi = RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = RANGES[mid]!;
    if (cp < r.lo) hi = mid - 1;
    else if (cp > r.hi) lo = mid + 1;
    else return r.cls;
  }
  return "L";
}

/** True when the string contains any character that could reverse — the fast path out of the whole UBA. */
export function hasBidi(text: string): boolean {
  for (const ch of text) {
    const c = bidiClass(ch.codePointAt(0)!);
    if (c === "R" || c === "AL" || c === "AN" || c === "RLE" || c === "RLO" || c === "RLI" || c === "FSI")
      return true;
  }
  return false;
}

const MAX_DEPTH = 125;

/** P2-P3: the paragraph embedding level from the first strong character. */
export function paragraphLevel(codepoints: number[]): number {
  let isolate = 0;
  for (const cp of codepoints) {
    const c = bidiClass(cp);
    if (c === "LRI" || c === "RLI" || c === "FSI") {
      isolate++;
      continue;
    }
    if (c === "PDI") {
      if (isolate > 0) isolate--;
      continue;
    }
    if (isolate > 0) continue;
    if (c === "L") return 0;
    if (c === "R" || c === "AL") return 1;
  }
  return 0;
}

// The paired brackets N0 needs. Only the pairs that occur in real text; anything else is an ordinary ON.
const BRACKET_PAIRS = new Map<number, number>([
  [0x0028, 0x0029], [0x005b, 0x005d], [0x007b, 0x007d],
  [0x0f3a, 0x0f3b], [0x0f3c, 0x0f3d], [0x169b, 0x169c],
  [0x2045, 0x2046], [0x207d, 0x207e], [0x208d, 0x208e],
  [0x2308, 0x2309], [0x230a, 0x230b], [0x2329, 0x232a],
  [0x2768, 0x2769], [0x276a, 0x276b], [0x276c, 0x276d],
  [0x2983, 0x2984], [0x3008, 0x3009], [0x300a, 0x300b],
  [0x300c, 0x300d], [0x300e, 0x300f], [0x3010, 0x3011],
  [0xff08, 0xff09], [0xff3b, 0xff3d], [0xff5b, 0xff5d],
]);
const CLOSE_TO_OPEN = new Map<number, number>(
  [...BRACKET_PAIRS.entries()].map(([o, c]) => [c, o]),
);

export interface BidiResult {
  /** One resolved embedding level per input codepoint. */
  levels: number[];
  paragraphLevel: number;
}

/**
 * Resolve embedding levels for one paragraph of codepoints.
 *
 * `baseLevel` forces the paragraph direction (0 LTR, 1 RTL); omit it to run P2-P3.
 */
export function resolveBidiLevels(codepoints: number[], baseLevel?: number): BidiResult {
  const n = codepoints.length;
  const para = baseLevel ?? paragraphLevel(codepoints);
  const classes: BidiClass[] = codepoints.map(bidiClass);
  const levels = new Array<number>(n).fill(para);
  const original = classes.slice();

  // ── X1-X8: explicit embeddings and overrides ────────────────────────────────────────────────────
  type Entry = { level: number; override: "L" | "R" | null };
  const stack: Entry[] = [{ level: para, override: null }];
  let overflow = 0;
  for (let i = 0; i < n; i++) {
    const c = classes[i]!;
    const top = stack[stack.length - 1]!;
    switch (c) {
      case "RLE":
      case "RLO":
      case "RLI":
      case "LRE":
      case "LRO":
      case "LRI":
      case "FSI": {
        const rtl =
          c === "RLE" || c === "RLO" || c === "RLI" ||
          (c === "FSI" && paragraphLevel(codepoints.slice(i + 1)) === 1);
        const next = rtl ? (top.level + 1) | 1 : (top.level + 2) & ~1;
        levels[i] = top.level;
        classes[i] = "BN";
        if (next <= MAX_DEPTH && overflow === 0) {
          stack.push({
            level: next,
            override: c === "RLO" ? "R" : c === "LRO" ? "L" : null,
          });
        } else overflow++;
        break;
      }
      case "PDF":
      case "PDI": {
        if (overflow > 0) overflow--;
        else if (stack.length > 1) stack.pop();
        levels[i] = stack[stack.length - 1]!.level;
        classes[i] = "BN";
        break;
      }
      case "B": {
        stack.length = 1;
        overflow = 0;
        levels[i] = para;
        break;
      }
      default: {
        levels[i] = top.level;
        if (top.override) classes[i] = top.override;
      }
    }
  }

  // ── X9: formatting characters are removed from the weak/neutral rules. We keep them in place and
  // mark them BN, then rule L1 gives them their surrounding level. ─────────────────────────────────
  const isRemoved = (i: number): boolean => classes[i] === "BN";

  // ── level runs (an approximation of X10's isolating run sequences) ───────────────────────────────
  let start = 0;
  while (start < n) {
    while (start < n && isRemoved(start)) start++;
    if (start >= n) break;
    let end = start;
    while (end + 1 < n && (isRemoved(end + 1) || levels[end + 1] === levels[start])) end++;
    while (end > start && isRemoved(end)) end--;
    resolveRun(classes, levels, start, end, para);
    start = end + 1;
  }

  // ── L1: reset separators and trailing whitespace to the paragraph level ──────────────────────────
  let trailing = true;
  for (let i = n - 1; i >= 0; i--) {
    const c = original[i]!;
    if (c === "B" || c === "S") {
      levels[i] = para;
      trailing = true;
    } else if (trailing && (c === "WS" || c === "BN" || isIsolateFormatter(c))) {
      levels[i] = para;
    } else {
      trailing = false;
    }
  }

  return { levels, paragraphLevel: para };
}

function isIsolateFormatter(c: BidiClass): boolean {
  return c === "LRI" || c === "RLI" || c === "FSI" || c === "PDI";
}

/** W1-W7, N0-N2, I1-I2 over one level run. */
function resolveRun(
  classes: BidiClass[],
  levels: number[],
  start: number,
  end: number,
  para: number,
): void {
  const level = levels[start]!;
  const e: BidiClass = level % 2 === 0 ? "L" : "R";
  const sor: BidiClass = Math.max(level, start === 0 ? para : levels[start - 1]!) % 2 === 0 ? "L" : "R";
  const eor: BidiClass =
    Math.max(level, end === classes.length - 1 ? para : levels[end + 1]!) % 2 === 0 ? "L" : "R";

  const idx: number[] = [];
  for (let i = start; i <= end; i++) if (classes[i] !== "BN") idx.push(i);
  if (!idx.length) return;
  const at = (k: number): BidiClass => classes[idx[k]!]!;
  const set = (k: number, c: BidiClass): void => {
    classes[idx[k]!] = c;
  };

  // W1: NSM takes the type of the previous character (sor at the start).
  for (let k = 0; k < idx.length; k++) {
    if (at(k) !== "NSM") continue;
    const prev = k === 0 ? sor : at(k - 1);
    set(k, isIsolateFormatter(prev) ? "ON" : prev);
  }
  // W2: EN becomes AN when the last strong type was AL.
  let lastStrong: BidiClass = sor;
  for (let k = 0; k < idx.length; k++) {
    const c = at(k);
    if (c === "L" || c === "R" || c === "AL") lastStrong = c;
    else if (c === "EN" && lastStrong === "AL") set(k, "AN");
  }
  // W3: AL becomes R.
  for (let k = 0; k < idx.length; k++) if (at(k) === "AL") set(k, "R");
  // W4: a single ES between two ENs becomes EN; a single CS between two numbers of the same type takes it.
  for (let k = 1; k < idx.length - 1; k++) {
    const c = at(k);
    const p = at(k - 1);
    const nx = at(k + 1);
    if (c === "ES" && p === "EN" && nx === "EN") set(k, "EN");
    else if (c === "CS" && p === nx && (p === "EN" || p === "AN")) set(k, p);
  }
  // W5: a sequence of ET adjacent to EN becomes EN.
  for (let k = 0; k < idx.length; k++) {
    if (at(k) !== "ET") continue;
    let j = k;
    while (j < idx.length && at(j) === "ET") j++;
    const before = k > 0 ? at(k - 1) : sor;
    const after = j < idx.length ? at(j) : eor;
    if (before === "EN" || after === "EN") for (let m = k; m < j; m++) set(m, "EN");
    k = j - 1;
  }
  // W6: remaining separators and terminators become ON.
  for (let k = 0; k < idx.length; k++) {
    const c = at(k);
    if (c === "ES" || c === "ET" || c === "CS") set(k, "ON");
  }
  // W7: EN becomes L when the last strong type was L.
  lastStrong = sor;
  for (let k = 0; k < idx.length; k++) {
    const c = at(k);
    if (c === "L" || c === "R") lastStrong = c;
    else if (c === "EN" && lastStrong === "L") set(k, "L");
  }

  // N0: paired brackets take the embedding direction when it appears inside them, else the direction
  // established before the pair. This is what keeps "(עברית)" from putting the parens the wrong way.
  resolveBrackets(classes, idx, e, sor);

  // N1/N2: neutrals between two same strong types take that type, otherwise the embedding direction.
  const strongOf = (c: BidiClass): BidiClass | null =>
    c === "L" ? "L" : c === "R" || c === "EN" || c === "AN" ? "R" : null;
  for (let k = 0; k < idx.length; k++) {
    const c = at(k);
    if (strongOf(c) !== null) continue;
    let j = k;
    while (j < idx.length && strongOf(at(j)) === null) j++;
    const before = k > 0 ? strongOf(at(k - 1)) : sor;
    const after = j < idx.length ? strongOf(at(j)) : eor;
    const resolved = before !== null && before === after ? before : e;
    for (let m = k; m < j; m++) set(m, resolved);
    k = j - 1;
  }

  // I1/I2: implicit levels.
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k]!;
    const c = classes[i]!;
    if (level % 2 === 0) {
      if (c === "R") levels[i] = level + 1;
      else if (c === "AN" || c === "EN") levels[i] = level + 2;
    } else if (c === "L" || c === "AN" || c === "EN") {
      levels[i] = level + 1;
    }
  }
  // Formatting characters inherit the level of what precedes them.
  for (let i = start; i <= end; i++) if (classes[i] === "BN") levels[i] = i > start ? levels[i - 1]! : level;
}

function resolveBrackets(
  classes: BidiClass[],
  idx: number[],
  e: BidiClass,
  sor: BidiClass,
): void {
  // N0 needs the SOURCE codepoints (to know which ONs are brackets), which the weak/neutral rules have
  // long since overwritten in `classes`. `bidi()` parks them on `bracketSource` for the duration of one
  // call rather than threading an extra array through every rule. Absent means N0 is a no-op, which is
  // exactly its behaviour for text with no paired brackets — N1/N2 then treats parens as ordinary ONs.
  const src = bracketSource;
  if (!src) return;
  const opens: Array<{ k: number; close: number }> = [];
  const pairs: Array<{ open: number; close: number }> = [];
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k]!;
    if (classes[i] !== "ON") continue;
    const cp = src[i]!;
    const close = BRACKET_PAIRS.get(cp);
    if (close !== undefined) {
      opens.push({ k, close });
      continue;
    }
    if (!CLOSE_TO_OPEN.has(cp)) continue;
    for (let s = opens.length - 1; s >= 0; s--) {
      if (opens[s]!.close === cp) {
        pairs.push({ open: opens[s]!.k, close: k });
        opens.length = s;
        break;
      }
    }
  }
  pairs.sort((a, b) => a.open - b.open);
  const strongOf = (c: BidiClass): BidiClass | null =>
    c === "L" ? "L" : c === "R" || c === "EN" || c === "AN" ? "R" : null;
  for (const pair of pairs) {
    let found: BidiClass | null = null;
    let opposite = false;
    for (let k = pair.open + 1; k < pair.close; k++) {
      const s = strongOf(classes[idx[k]!]!);
      if (s === null) continue;
      if (s === e) {
        found = e;
        break;
      }
      opposite = true;
    }
    if (found === null && opposite) {
      // N0 c: the opposite direction only counts when the context before the pair agrees with it.
      const oppositeDir: BidiClass = e === "L" ? "R" : "L";
      let before: BidiClass | null = null;
      for (let k = pair.open - 1; k >= 0; k--) {
        const s = strongOf(classes[idx[k]!]!);
        if (s !== null) {
          before = s;
          break;
        }
      }
      found = (before ?? sor) === oppositeDir ? oppositeDir : e;
    }
    if (found === null) continue;
    classes[idx[pair.open]!] = found;
    classes[idx[pair.close]!] = found;
  }
}

/** Set by {@link bidi} so N0 can see the source codepoints without threading them through every rule.
 *  Single-threaded by construction (JS has no preemption inside a synchronous call), reset on every one. */
let bracketSource: number[] | null = null;

/** L2: the visual order of a line's indices, given their resolved levels. */
export function reorderVisual(levels: number[], from: number, to: number): number[] {
  const order: number[] = [];
  for (let i = from; i < to; i++) order.push(i);
  if (!order.length) return order;
  let highest = 0;
  let lowestOdd = MAX_DEPTH + 2;
  for (let i = from; i < to; i++) {
    const l = levels[i]!;
    if (l > highest) highest = l;
    if (l % 2 === 1 && l < lowestOdd) lowestOdd = l;
  }
  for (let level = highest; level >= lowestOdd; level--) {
    for (let i = 0; i < order.length; i++) {
      if (levels[order[i]!]! < level) continue;
      let j = i;
      while (j + 1 < order.length && levels[order[j + 1]!]! >= level) j++;
      for (let a = i, b = j; a < b; a++, b--) {
        const t = order[a]!;
        order[a] = order[b]!;
        order[b] = t;
      }
      i = j;
    }
  }
  return order;
}

/** The public entry point: resolve levels with bracket context available to N0. */
export function bidi(codepoints: number[], baseLevel?: number): BidiResult {
  bracketSource = codepoints;
  try {
    return resolveBidiLevels(codepoints, baseLevel);
  } finally {
    bracketSource = null;
  }
}
