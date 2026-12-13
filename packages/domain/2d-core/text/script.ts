/**
 * SCRIPT ITEMIZATION — which writing system a codepoint belongs to.
 *
 * A glyph run must not span two scripts, because font fallback is per-script: "Inter" has Latin and
 * Cyrillic and no Arabic, and a run that mixes them cannot name one face. This table is coarse on
 * purpose — it names the scripts that change FONT SELECTION, and lumps the rest under `Zyyy` (common)
 * or `Zzzz` (unknown), which inherit the surrounding run's script exactly as UAX#24 specifies.
 */

export type ScriptCode =
  | "Latn" | "Grek" | "Cyrl" | "Armn" | "Hebr" | "Arab" | "Syrc" | "Thaa"
  | "Deva" | "Beng" | "Guru" | "Gujr" | "Orya" | "Taml" | "Telu" | "Knda" | "Mlym"
  | "Sinh" | "Thai" | "Laoo" | "Tibt" | "Mymr" | "Geor" | "Hang" | "Ethi" | "Cher"
  | "Khmr" | "Mong" | "Hani" | "Hira" | "Kana" | "Bopo" | "Yiii"
  | "Zyyy" | "Zinh" | "Zzzz";

interface ScriptRange {
  lo: number;
  hi: number;
  s: ScriptCode;
}

const SCRIPT_RANGES: ScriptRange[] = [
  { lo: 0x0000, hi: 0x0040, s: "Zyyy" },
  { lo: 0x0041, hi: 0x005a, s: "Latn" },
  { lo: 0x005b, hi: 0x0060, s: "Zyyy" },
  { lo: 0x0061, hi: 0x007a, s: "Latn" },
  { lo: 0x007b, hi: 0x00bf, s: "Zyyy" },
  { lo: 0x00c0, hi: 0x024f, s: "Latn" },
  { lo: 0x0250, hi: 0x02ff, s: "Zyyy" },
  { lo: 0x0300, hi: 0x036f, s: "Zinh" },
  { lo: 0x0370, hi: 0x03ff, s: "Grek" },
  { lo: 0x0400, hi: 0x052f, s: "Cyrl" },
  { lo: 0x0530, hi: 0x058f, s: "Armn" },
  { lo: 0x0590, hi: 0x05ff, s: "Hebr" },
  { lo: 0x0600, hi: 0x06ff, s: "Arab" },
  { lo: 0x0700, hi: 0x074f, s: "Syrc" },
  { lo: 0x0750, hi: 0x077f, s: "Arab" },
  { lo: 0x0780, hi: 0x07bf, s: "Thaa" },
  { lo: 0x0900, hi: 0x097f, s: "Deva" },
  { lo: 0x0980, hi: 0x09ff, s: "Beng" },
  { lo: 0x0a00, hi: 0x0a7f, s: "Guru" },
  { lo: 0x0a80, hi: 0x0aff, s: "Gujr" },
  { lo: 0x0b00, hi: 0x0b7f, s: "Orya" },
  { lo: 0x0b80, hi: 0x0bff, s: "Taml" },
  { lo: 0x0c00, hi: 0x0c7f, s: "Telu" },
  { lo: 0x0c80, hi: 0x0cff, s: "Knda" },
  { lo: 0x0d00, hi: 0x0d7f, s: "Mlym" },
  { lo: 0x0d80, hi: 0x0dff, s: "Sinh" },
  { lo: 0x0e00, hi: 0x0e7f, s: "Thai" },
  { lo: 0x0e80, hi: 0x0eff, s: "Laoo" },
  { lo: 0x0f00, hi: 0x0fff, s: "Tibt" },
  { lo: 0x1000, hi: 0x109f, s: "Mymr" },
  { lo: 0x10a0, hi: 0x10ff, s: "Geor" },
  { lo: 0x1100, hi: 0x11ff, s: "Hang" },
  { lo: 0x1200, hi: 0x139f, s: "Ethi" },
  { lo: 0x13a0, hi: 0x13ff, s: "Cher" },
  { lo: 0x1780, hi: 0x17ff, s: "Khmr" },
  { lo: 0x1800, hi: 0x18af, s: "Mong" },
  { lo: 0x1e00, hi: 0x1eff, s: "Latn" },
  { lo: 0x1f00, hi: 0x1fff, s: "Grek" },
  { lo: 0x2000, hi: 0x2bff, s: "Zyyy" },
  { lo: 0x2c60, hi: 0x2c7f, s: "Latn" },
  { lo: 0x2d00, hi: 0x2d2f, s: "Geor" },
  { lo: 0x2e80, hi: 0x2eff, s: "Hani" },
  { lo: 0x3000, hi: 0x303f, s: "Zyyy" },
  { lo: 0x3040, hi: 0x309f, s: "Hira" },
  { lo: 0x30a0, hi: 0x30ff, s: "Kana" },
  { lo: 0x3100, hi: 0x312f, s: "Bopo" },
  { lo: 0x3130, hi: 0x318f, s: "Hang" },
  { lo: 0x3400, hi: 0x4dbf, s: "Hani" },
  { lo: 0x4e00, hi: 0x9fff, s: "Hani" },
  { lo: 0xa000, hi: 0xa48f, s: "Yiii" },
  { lo: 0xa720, hi: 0xa7ff, s: "Latn" },
  { lo: 0xac00, hi: 0xd7af, s: "Hang" },
  { lo: 0xf900, hi: 0xfaff, s: "Hani" },
  { lo: 0xfb00, hi: 0xfb17, s: "Latn" },
  { lo: 0xfb1d, hi: 0xfb4f, s: "Hebr" },
  { lo: 0xfb50, hi: 0xfdff, s: "Arab" },
  { lo: 0xfe70, hi: 0xfeff, s: "Arab" },
  { lo: 0xff00, hi: 0xffef, s: "Zyyy" },
  { lo: 0x1f000, hi: 0x1ffff, s: "Zyyy" },
  { lo: 0x20000, hi: 0x2fa1f, s: "Hani" },
];

export function scriptOf(cp: number): ScriptCode {
  let lo = 0;
  let hi = SCRIPT_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = SCRIPT_RANGES[mid]!;
    if (cp < r.lo) hi = mid - 1;
    else if (cp > r.hi) lo = mid + 1;
    else return r.s;
  }
  return "Zzzz";
}

/** UAX#24: common and inherited characters take the script of what precedes them. */
export function itemizeScripts(codepoints: number[]): ScriptCode[] {
  const out: ScriptCode[] = new Array(codepoints.length);
  let current: ScriptCode = "Latn";
  for (let i = 0; i < codepoints.length; i++) {
    const s = scriptOf(codepoints[i]!);
    if (s === "Zyyy" || s === "Zinh" || s === "Zzzz") out[i] = current;
    else {
      current = s;
      out[i] = s;
    }
  }
  // A leading run of common characters takes the script of the FIRST strong one that follows, not the
  // default — otherwise `"العربية"` opens in the Latin face because of the quote.
  let first = -1;
  for (let i = 0; i < codepoints.length; i++) {
    const s = scriptOf(codepoints[i]!);
    if (s !== "Zyyy" && s !== "Zinh" && s !== "Zzzz") {
      first = i;
      break;
    }
  }
  if (first > 0) for (let i = 0; i < first; i++) out[i] = out[first]!;
  return out;
}

/** Scripts whose text runs right to left. Used only as a hint — the resolved bidi level decides. */
export const RTL_SCRIPTS = new Set<ScriptCode>(["Hebr", "Arab", "Syrc", "Thaa"]);
