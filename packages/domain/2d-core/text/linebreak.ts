/**
 * LINE BREAKING — UAX#14, at the "pair table" conformance level.
 *
 * Implemented: the line-break classes that occur in real authored text, the mandatory breaks (BK, CR,
 * LF, NL), the non-break rules around spaces, and the pair table over AL/HY/BA/CM/CL/CP/EX/GL/ID/IN/
 * IS/NS/NU/OP/PO/PR/QU/SP/SY/WJ/ZW/CJ/CB/EB/EM/RI. That covers Latin, CJK (where every ideograph is a
 * break opportunity), numbers, punctuation and emoji sequences.
 *
 * NOT implemented, and named: dictionary-based breaking for Thai/Lao/Khmer/Burmese (class SA), where a
 * correct answer needs a lexicon rather than a rule. Those runs are treated as unbreakable words, which
 * is a visible over-long line rather than a wrong break — the failure a report can point at.
 */

export type LineBreakClass =
  | "BK" | "CR" | "LF" | "NL" | "SP" | "ZW" | "WJ" | "GL" | "CM"
  | "OP" | "CL" | "CP" | "QU" | "NS" | "EX" | "SY" | "IS" | "PR" | "PO"
  | "NU" | "AL" | "HY" | "BA" | "BB" | "B2" | "ID" | "IN" | "CB" | "SA"
  | "CJ" | "RI" | "EB" | "EM" | "H2" | "H3" | "JL" | "JV" | "JT" | "AI";

interface LBRange {
  lo: number;
  hi: number;
  cls: LineBreakClass;
}

// Sorted, non-overlapping. Anything not covered defaults to AL (an ordinary letter), which is the
// spec's own fallback for unassigned characters.
const LB_RANGES: LBRange[] = [
  { lo: 0x0009, hi: 0x0009, cls: "BA" },
  { lo: 0x000a, hi: 0x000a, cls: "LF" },
  { lo: 0x000b, hi: 0x000c, cls: "BK" },
  { lo: 0x000d, hi: 0x000d, cls: "CR" },
  { lo: 0x0020, hi: 0x0020, cls: "SP" },
  { lo: 0x0021, hi: 0x0021, cls: "EX" },
  { lo: 0x0022, hi: 0x0022, cls: "QU" },
  { lo: 0x0023, hi: 0x0023, cls: "AL" },
  { lo: 0x0024, hi: 0x0024, cls: "PR" },
  { lo: 0x0025, hi: 0x0025, cls: "PO" },
  { lo: 0x0026, hi: 0x0026, cls: "AL" },
  { lo: 0x0027, hi: 0x0027, cls: "QU" },
  { lo: 0x0028, hi: 0x0028, cls: "OP" },
  { lo: 0x0029, hi: 0x0029, cls: "CP" },
  { lo: 0x002a, hi: 0x002a, cls: "AL" },
  { lo: 0x002b, hi: 0x002b, cls: "PR" },
  { lo: 0x002c, hi: 0x002c, cls: "IS" },
  { lo: 0x002d, hi: 0x002d, cls: "HY" },
  { lo: 0x002e, hi: 0x002e, cls: "IS" },
  { lo: 0x002f, hi: 0x002f, cls: "SY" },
  { lo: 0x0030, hi: 0x0039, cls: "NU" },
  { lo: 0x003a, hi: 0x003b, cls: "IS" },
  { lo: 0x003c, hi: 0x003e, cls: "AL" },
  { lo: 0x003f, hi: 0x003f, cls: "EX" },
  { lo: 0x0040, hi: 0x005a, cls: "AL" },
  { lo: 0x005b, hi: 0x005b, cls: "OP" },
  { lo: 0x005c, hi: 0x005c, cls: "PR" },
  { lo: 0x005d, hi: 0x005d, cls: "CP" },
  { lo: 0x005e, hi: 0x007a, cls: "AL" },
  { lo: 0x007b, hi: 0x007b, cls: "OP" },
  { lo: 0x007c, hi: 0x007c, cls: "BA" },
  { lo: 0x007d, hi: 0x007d, cls: "CL" },
  { lo: 0x007e, hi: 0x007e, cls: "AL" },
  { lo: 0x0085, hi: 0x0085, cls: "NL" },
  { lo: 0x00a0, hi: 0x00a0, cls: "GL" },
  { lo: 0x00a1, hi: 0x00a1, cls: "OP" },
  { lo: 0x00a2, hi: 0x00a5, cls: "PR" },
  { lo: 0x00ad, hi: 0x00ad, cls: "BA" },
  { lo: 0x00ab, hi: 0x00ab, cls: "QU" },
  { lo: 0x00bb, hi: 0x00bb, cls: "QU" },
  { lo: 0x00bf, hi: 0x00bf, cls: "OP" },
  { lo: 0x0300, hi: 0x036f, cls: "CM" },
  { lo: 0x058a, hi: 0x058a, cls: "BA" },
  { lo: 0x0591, hi: 0x05bd, cls: "CM" },
  { lo: 0x05bf, hi: 0x05c7, cls: "CM" },
  { lo: 0x060c, hi: 0x060d, cls: "IS" },
  { lo: 0x061b, hi: 0x061b, cls: "EX" },
  { lo: 0x061f, hi: 0x061f, cls: "EX" },
  { lo: 0x064b, hi: 0x065f, cls: "CM" },
  { lo: 0x0660, hi: 0x0669, cls: "NU" },
  { lo: 0x066a, hi: 0x066a, cls: "PO" },
  { lo: 0x06d4, hi: 0x06d4, cls: "EX" },
  { lo: 0x0e01, hi: 0x0e5b, cls: "SA" },
  { lo: 0x0e81, hi: 0x0edf, cls: "SA" },
  { lo: 0x1000, hi: 0x109f, cls: "SA" },
  { lo: 0x1780, hi: 0x17ff, cls: "SA" },
  { lo: 0x1100, hi: 0x115f, cls: "JL" },
  { lo: 0x1160, hi: 0x11a7, cls: "JV" },
  { lo: 0x11a8, hi: 0x11ff, cls: "JT" },
  { lo: 0x2000, hi: 0x2006, cls: "BA" },
  { lo: 0x2007, hi: 0x2007, cls: "GL" },
  { lo: 0x2008, hi: 0x200a, cls: "BA" },
  { lo: 0x200b, hi: 0x200b, cls: "ZW" },
  { lo: 0x2010, hi: 0x2010, cls: "BA" },
  { lo: 0x2011, hi: 0x2011, cls: "GL" },
  { lo: 0x2012, hi: 0x2013, cls: "BA" },
  { lo: 0x2014, hi: 0x2014, cls: "B2" },
  { lo: 0x2018, hi: 0x2019, cls: "QU" },
  { lo: 0x201c, hi: 0x201d, cls: "QU" },
  { lo: 0x2024, hi: 0x2026, cls: "IN" },
  { lo: 0x2028, hi: 0x2029, cls: "BK" },
  { lo: 0x2060, hi: 0x2060, cls: "WJ" },
  { lo: 0x20a0, hi: 0x20bf, cls: "PR" },
  { lo: 0x2e80, hi: 0x2fff, cls: "ID" },
  { lo: 0x3000, hi: 0x3000, cls: "BA" },
  { lo: 0x3001, hi: 0x3002, cls: "CL" },
  { lo: 0x3008, hi: 0x3008, cls: "OP" },
  { lo: 0x3009, hi: 0x3009, cls: "CL" },
  { lo: 0x300a, hi: 0x300a, cls: "OP" },
  { lo: 0x300b, hi: 0x300b, cls: "CL" },
  { lo: 0x300c, hi: 0x300c, cls: "OP" },
  { lo: 0x300d, hi: 0x300d, cls: "CL" },
  { lo: 0x300e, hi: 0x300e, cls: "OP" },
  { lo: 0x300f, hi: 0x300f, cls: "CL" },
  { lo: 0x3010, hi: 0x3010, cls: "OP" },
  { lo: 0x3011, hi: 0x3011, cls: "CL" },
  { lo: 0x3012, hi: 0x3040, cls: "ID" },
  { lo: 0x3041, hi: 0x3041, cls: "CJ" },
  { lo: 0x3042, hi: 0x30ff, cls: "ID" },
  { lo: 0x3400, hi: 0x4dbf, cls: "ID" },
  { lo: 0x4e00, hi: 0x9fff, cls: "ID" },
  { lo: 0xa000, hi: 0xa4cf, cls: "ID" },
  { lo: 0xac00, hi: 0xd7a3, cls: "H2" },
  { lo: 0xf900, hi: 0xfaff, cls: "ID" },
  { lo: 0xfe30, hi: 0xfe4f, cls: "ID" },
  { lo: 0xfeff, hi: 0xfeff, cls: "WJ" },
  { lo: 0xff01, hi: 0xff01, cls: "EX" },
  { lo: 0xff08, hi: 0xff08, cls: "OP" },
  { lo: 0xff09, hi: 0xff09, cls: "CL" },
  { lo: 0xff0c, hi: 0xff0c, cls: "CL" },
  { lo: 0xff0e, hi: 0xff0e, cls: "CL" },
  { lo: 0xff1f, hi: 0xff1f, cls: "EX" },
  { lo: 0xff61, hi: 0xff65, cls: "CL" },
  { lo: 0x1f1e6, hi: 0x1f1ff, cls: "RI" },
  { lo: 0x1f300, hi: 0x1f9ff, cls: "ID" },
  { lo: 0x20000, hi: 0x2fa1f, cls: "ID" },
];

export function lineBreakClass(cp: number): LineBreakClass {
  let lo = 0;
  let hi = LB_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = LB_RANGES[mid]!;
    if (cp < r.lo) hi = mid - 1;
    else if (cp > r.hi) lo = mid + 1;
    else return r.cls;
  }
  return "AL";
}

export type BreakOpportunity = "mandatory" | "allowed" | "prohibited";

/**
 * Break opportunities BEFORE each position. `out[i]` describes the boundary before code unit `i`;
 * `out[0]` is always prohibited (there is no break before the first character) and `out[n]` (the
 * position after the last code unit) is always mandatory — a paragraph always ends.
 */
export function lineBreakOpportunities(codepoints: number[]): BreakOpportunity[] {
  const n = codepoints.length;
  const out: BreakOpportunity[] = new Array(n + 1).fill("prohibited");
  out[n] = "mandatory";
  if (!n) return out;

  const cls = codepoints.map(lineBreakClass);
  // LB1: resolve the classes that must be treated as something else before any pair rule runs.
  for (let i = 0; i < n; i++) {
    switch (cls[i]) {
      case "AI":
      case "SA":
        cls[i] = "AL";
        break;
      case "CJ":
        cls[i] = "NS";
        break;
      default:
        break;
    }
  }

  // The class carried across combining marks: LB9 says CM attaches to the preceding character.
  let prev: LineBreakClass = cls[0]!;
  if (prev === "CM" || prev === "ZW") prev = "AL"; // LB10
  let prevSpaces = false;
  let regionalPairs = 0;

  for (let i = 1; i < n; i++) {
    let cur = cls[i]!;

    // LB4/LB5: mandatory breaks after BK, CR (unless CRLF), LF, NL.
    const before = cls[i - 1]!;
    if (before === "BK" || before === "LF" || before === "NL") {
      out[i] = "mandatory";
      prev = cur === "CM" ? "AL" : cur;
      prevSpaces = cur === "SP";
      regionalPairs = cur === "RI" ? 1 : 0;
      continue;
    }
    if (before === "CR") {
      if (cur === "LF") {
        out[i] = "prohibited";
      } else {
        out[i] = "mandatory";
        prev = cur === "CM" ? "AL" : cur;
        prevSpaces = cur === "SP";
        regionalPairs = cur === "RI" ? 1 : 0;
        continue;
      }
    }
    // LB6: never break before a mandatory break character.
    if (cur === "BK" || cur === "CR" || cur === "LF" || cur === "NL") {
      out[i] = "prohibited";
      prev = cur;
      prevSpaces = false;
      regionalPairs = 0;
      continue;
    }

    // LB9: CM/ZWJ attaches to the base — it does not change `prev`.
    if (cur === "CM" && prev !== "SP") {
      out[i] = "prohibited";
      continue;
    }
    if (cur === "CM") cur = "AL"; // LB10: a CM after a space is a base of its own.

    out[i] = pairBreak(prev, cur, prevSpaces, regionalPairs);

    if (cur === "RI") regionalPairs = prev === "RI" && regionalPairs === 1 ? 0 : 1;
    else regionalPairs = 0;

    if (cur === "SP") {
      prevSpaces = true;
    } else {
      prevSpaces = false;
      prev = cur;
    }
  }
  return out;
}

const OPEN_LIKE = new Set<LineBreakClass>(["OP"]);
const CLOSE_LIKE = new Set<LineBreakClass>(["CL", "CP"]);

/**
 * The pair table, as rules rather than a 40x40 matrix — the matrix is unreadable and this ordering IS
 * the spec's, LB7 downwards, first match wins.
 */
function pairBreak(
  prev: LineBreakClass,
  cur: LineBreakClass,
  hadSpaces: boolean,
  regionalPairs: number,
): BreakOpportunity {
  // LB7: never break before a space or a zero-width space.
  if (cur === "SP" || cur === "ZW") return "prohibited";
  // LB8: break after a zero-width space, even across intervening spaces.
  if (prev === "ZW") return "allowed";
  // LB11: never break before or after a word joiner.
  if (cur === "WJ" || prev === "WJ") return "prohibited";
  // LB12: never break after a non-breaking glue... unless a space intervened (LB12a's converse).
  if (prev === "GL" && !hadSpaces) return "prohibited";
  // LB12a: never break before GL except after SP/BA/HY.
  if (cur === "GL" && prev !== "SP" && prev !== "BA" && prev !== "HY") return "prohibited";
  // LB13: never break before ] } , ; ! ? / etc.
  if (cur === "CL" || cur === "CP" || cur === "EX" || cur === "IS" || cur === "SY")
    return "prohibited";
  // LB14: never break after an opening punctuation, even across spaces.
  if (OPEN_LIKE.has(prev)) return "prohibited";
  // LB15: never break within `"(`.
  if (prev === "QU" && cur === "OP") return "prohibited";
  // LB16: never break between a closing punctuation and a non-starter.
  if (CLOSE_LIKE.has(prev) && cur === "NS") return "prohibited";
  // LB17: never break within an em-dash pair.
  if (prev === "B2" && cur === "B2") return "prohibited";
  // LB18: break after a space.
  if (hadSpaces) return "allowed";
  // LB19: never break before or after a quotation mark.
  if (cur === "QU" || prev === "QU") return "prohibited";
  // LB20: break before and after an unresolved contingent break.
  if (cur === "CB" || prev === "CB") return "allowed";
  // LB21: never break before a hyphen/break-after, nor after a break-before.
  if (cur === "BA" || cur === "HY" || cur === "NS" || prev === "BB") return "prohibited";
  // LB21b: never break between a syllable-final letter and a hyphen-led number.
  if (prev === "HY" && cur === "NU") return "prohibited";
  // LB22: never break before an ellipsis.
  if (cur === "IN") return "prohibited";
  // LB23/23a: letters and digits, and the currency/ideograph pairs, stay together.
  if ((prev === "AL" || prev === "HY") && cur === "NU") return "prohibited";
  if (prev === "NU" && cur === "AL") return "prohibited";
  if (prev === "PR" && (cur === "ID" || cur === "EB" || cur === "EM")) return "prohibited";
  if ((prev === "ID" || prev === "EB" || prev === "EM") && cur === "PO") return "prohibited";
  // LB24: prefixes and postfixes bind to letters.
  if ((prev === "PR" || prev === "PO") && cur === "AL") return "prohibited";
  if (prev === "AL" && (cur === "PR" || cur === "PO")) return "prohibited";
  // LB25: numbers do not break internally.
  if (
    (prev === "CL" || prev === "CP" || prev === "NU") && (cur === "PO" || cur === "PR")
  )
    return "prohibited";
  if ((prev === "PO" || prev === "PR") && (cur === "OP" || cur === "NU")) return "prohibited";
  if ((prev === "HY" || prev === "IS" || prev === "NU" || prev === "SY") && cur === "NU")
    return "prohibited";
  // LB26/27: Hangul syllables.
  if (prev === "JL" && (cur === "JL" || cur === "JV" || cur === "H2" || cur === "H3"))
    return "prohibited";
  if ((prev === "JV" || prev === "H2") && (cur === "JV" || cur === "JT")) return "prohibited";
  if ((prev === "JT" || prev === "H3") && cur === "JT") return "prohibited";
  // LB28/29/30: letters, numbers and brackets.
  if (prev === "AL" && cur === "AL") return "prohibited";
  if (prev === "IS" && cur === "AL") return "prohibited";
  if ((prev === "AL" || prev === "NU") && cur === "OP") return "prohibited";
  if (prev === "CP" && (cur === "AL" || cur === "NU")) return "prohibited";
  // LB30a: keep regional-indicator pairs (flags) together.
  if (prev === "RI" && cur === "RI" && regionalPairs === 1) return "prohibited";
  // LB30b: an emoji modifier binds to its base.
  if (prev === "EB" && cur === "EM") return "prohibited";
  // LB31: everywhere else, break.
  return "allowed";
}
