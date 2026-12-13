/**
 * SPICE TEXT — the lexical layer of a vendor model file, and nothing above it.
 *
 * This module knows about continuation lines, comments, case and NUMBERS. It knows nothing about
 * `.MODEL`, `.SUBCKT`, devices or physics; `./spice-model.ts` is where a statement acquires meaning.
 * The split is not tidiness — it is what lets the number table be tested against the published SPICE
 * multiplier list without building a circuit, which is the one thing in this package that is a factor
 * of 10⁹ wrong when it is wrong.
 *
 * ── THE `m` / `meg` TRAP, AND WHY THERE ARE TWO NUMBER PARSERS IN THIS DIRECTORY ────────────────────
 *
 * `netlist-circuit.ts`'s {@link parseEngineering} reads a SCHEMATIC's component value and deliberately
 * follows the DATASHEET convention: `M` is mega, `m` is milli, case-sensitive. Its own test pins that
 * as a divergence from SPICE.
 *
 * This file reads a SPICE FILE, where the published rule is the opposite one: suffixes are
 * CASE-INSENSITIVE, `M` and `m` both mean MILLI, and mega is spelled `MEG`. A `.MODEL` card that says
 * `RS=33.89m` means 33.89 mΩ, and reading it with the datasheet convention would make it 33.89 MΩ.
 *
 * So these are two parsers for two LANGUAGES that disagree, not two implementations of one thing. The
 * one thing that must never happen is either drifting toward the other, and
 * `spice-syntax.test.ts` asserts they DISAGREE on `2.2M` for exactly that reason.
 *
 * The multiplier table below is the published one (SPICE3f5 user's manual §2.1, and ngspice manual
 * §2.1 "Numbers"), reproduced in full:
 *
 *     T = 1e12   G = 1e9   MEG = 1e6   K = 1e3   MIL = 25.4e-6
 *     M = 1e-3   U = 1e-6  N = 1e-9    P = 1e-12  F = 1e-15
 *
 * Two consequences of that table that look like bugs and are not:
 *   • `1F` is one FEMTO, not one farad. `F` is a multiplier before it is a unit.
 *   • LETTERS AFTER A VALID MULTIPLIER ARE IGNORED, which is what makes `1kohm`, `10MEGOHM` and `4.7uF`
 *     all legal. That is the published behaviour of the format, not a lenient fallback: SPICE defines
 *     the trailing text as a unit annotation with no meaning.
 * And `MEG` must be tested before `M`, `MIL` before `M`: `1MIL` is 25.4 µm and `1MEGOHM` is 1e6, while
 * a shortest-match scan would read both as milli.
 *
 * PURE: strings and numbers. No DOM, no IO, no `Math.random`.
 */

/** One logical line of a SPICE file: continuations joined, comments removed. */
export interface SpiceStatement {
  /** The joined logical line, comments stripped. Used verbatim in refusal messages. */
  readonly text: string;
  /**
   * The statement split into tokens, with `(`, `)`, `,` and `=` separated out so a parameter list
   * reads the same whether it was written `NPN(IS=1n)` or `NPN IS = 1n`.
   */
  readonly tokens: readonly string[];
  /** 1-based line number of the statement's FIRST physical line. */
  readonly line: number;
}

/**
 * The published multiplier table, longest-first so `MEG` and `MIL` are matched before `M`.
 *
 * Exported so a test can check the TABLE ITSELF against the published one. The measurements in that
 * test are made against literals written out from the manual rather than read back out of this array —
 * a test that took its expectations from the implementation would restate whatever the code says and
 * prove nothing, which is this repo's "a test written from current output locks the bug in".
 */
export const SPICE_MULTIPLIERS: readonly (readonly [string, number])[] = [
  ["MEG", 1e6],
  ["MIL", 25.4e-6],
  ["T", 1e12],
  ["G", 1e9],
  ["K", 1e3],
  ["M", 1e-3],
  ["U", 1e-6],
  ["N", 1e-9],
  ["P", 1e-12],
  ["F", 1e-15],
];

/**
 * Read a SPICE number: a mantissa, an optional exponent, an optional multiplier, optional unit text.
 *
 * Returns `null` for anything that is not a number at all (`silicon`, `OnSemi`, an empty string), which
 * is how a card's non-numeric annotations (`MFG=OnSemi`, `TYPE=silicon`) are told apart from a
 * malformed value.
 *
 * `1e3` is an EXPONENT and `1E` is the number 1 with a stray unit letter — the exponent group requires
 * digits, so the two cannot be confused.
 */
export function parseSpiceNumber(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return null;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(.*)$/.exec(s);
  if (!m) return null;
  const mantissa = Number(m[1]);
  if (!Number.isFinite(mantissa)) return null;
  const rest = (m[2] ?? "").trim().toUpperCase();
  if (rest === "") return mantissa;
  for (const [suffix, factor] of SPICE_MULTIPLIERS) {
    if (rest.startsWith(suffix)) return mantissa * factor;
  }
  // No multiplier: the trailing text is a unit annotation, which the format defines as meaningless.
  return mantissa;
}

/**
 * Split a SPICE file into logical statements.
 *
 * The four lexical rules, each of which is load-bearing in real vendor files:
 *   • a line whose first non-blank character is `*` is a COMMENT — vendor libraries are half comments;
 *   • `;` starts an inline comment, to the end of the line;
 *   • a line whose first non-blank character is `+` CONTINUES the previous statement, and vendor cards
 *     are wrapped at ~60 columns so almost every real `.MODEL` uses it;
 *   • blank lines separate nothing and are dropped.
 *
 * A leading `+` with no statement to continue is not silently discarded — it is returned as its own
 * statement so the caller refuses it by name rather than losing it.
 */
export function readSpiceStatements(text: string): SpiceStatement[] {
  const out: SpiceStatement[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const physical = lines[i]!;
    const trimmed = physical.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("*")) continue;
    const semi = trimmed.indexOf(";");
    const body = (semi >= 0 ? trimmed.slice(0, semi) : trimmed).trim();
    if (body === "") continue;
    const last = out[out.length - 1];
    if (body.startsWith("+") && last !== undefined) {
      const joined = `${last.text} ${body.slice(1).trim()}`.trim();
      out[out.length - 1] = { text: joined, tokens: tokenize(joined), line: last.line };
      continue;
    }
    out.push({ text: body, tokens: tokenize(body), line: i + 1 });
  }
  return out;
}

/**
 * Break a statement into tokens.
 *
 * `(`, `)`, `,` and `=` become tokens of their own, so `NPN(IS=6.734f BF=416.4)` and
 * `NPN IS = 6.734f BF = 416.4` produce the same sequence. A card in the wild uses both forms, sometimes
 * in the same file, and a parser that handled only one of them would read half a vendor library and
 * report the other half as malformed.
 */
export function tokenize(line: string): string[] {
  return line
    .replace(/([(),=])/g, " $1 ")
    .split(/\s+/)
    .filter((t) => t !== "");
}

/** One `name = value` pair off a card, with the value kept as written for the refusal message. */
export interface Assignment {
  readonly name: string;
  readonly raw: string;
}

/**
 * Read the `name=value` pairs out of a token run, stopping at the first token that is not part of one.
 *
 * Returns the pairs AND the tokens it did not consume, because a leftover token on a `.MODEL` card is
 * exactly the case that must be refused rather than ignored — a stray `LEVEL` with no `=` is a card
 * this reader does not understand, and understanding it partially is how a wrong parameter set gets a
 * datasheet provenance.
 */
export function readAssignments(tokens: readonly string[]): {
  assignments: Assignment[];
  leftover: string[];
} {
  const assignments: Assignment[] = [];
  const leftover: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const name = tokens[i]!;
    if (name === ",") {
      i++;
      continue;
    }
    if (tokens[i + 1] === "=" && tokens[i + 2] !== undefined && tokens[i + 2] !== "=") {
      assignments.push({ name: name.toUpperCase(), raw: tokens[i + 2]! });
      i += 3;
      continue;
    }
    leftover.push(name);
    i++;
  }
  return { assignments, leftover };
}
