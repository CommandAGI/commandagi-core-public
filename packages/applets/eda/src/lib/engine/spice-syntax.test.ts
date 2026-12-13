// SPICE TEXT — the multiplier table against the PUBLISHED one, and the lexical rules against real
// vendor formatting.
//
// THE ANCHOR IS THE MANUAL, NOT THIS CODE. Every expectation below is a literal written out from the
// SPICE3f5 user's manual §2.1 (reproduced verbatim in the ngspice manual §2.1, "Numbers"):
//
//     T = 1e12   G = 1e9   MEG = 1e6   K = 1e3   MIL = 25.4e-6
//     M = 1e-3   U = 1e-6  N = 1e-9    P = 1e-12  F = 1e-15
//
// A test that read its expectations out of `SPICE_MULTIPLIERS` would restate whatever the table says
// and pass for any table at all. The one place the exported array is used is the completeness check,
// which asserts the TABLE equals the manual's — the opposite direction.
//
// The mutation this file exists to kill is the `m`/`meg` swap. It is a factor of 1e9 and it looks like
// a units bug forever, which is why clause 3 of this package's bar is a whole clause about ten letters.

import test from "node:test";
import assert from "node:assert/strict";
import {
  SPICE_MULTIPLIERS,
  parseSpiceNumber,
  readAssignments,
  readSpiceStatements,
  tokenize,
} from "./spice-syntax";
import { parseEngineering } from "./netlist-circuit";

/** The published table, written out from the manual. Nothing here is read from the implementation. */
const PUBLISHED: readonly (readonly [string, number])[] = [
  ["T", 1e12],
  ["G", 1e9],
  ["MEG", 1e6],
  ["K", 1e3],
  ["MIL", 25.4e-6],
  ["M", 1e-3],
  ["U", 1e-6],
  ["N", 1e-9],
  ["P", 1e-12],
  ["F", 1e-15],
];

const exact = (got: number | null, want: number, what: string): void => {
  assert.notEqual(got, null, `${what}: parsed to null`);
  const rel = Math.abs(got! - want) / (Math.abs(want) || 1);
  assert.ok(rel <= 1e-12, `${what}: got ${got}, expected ${want}`);
};

test("every published SPICE multiplier maps to its published value", () => {
  for (const [suffix, factor] of PUBLISHED) {
    exact(parseSpiceNumber(`1${suffix}`), factor, `1${suffix}`);
    exact(
      parseSpiceNumber(`1${suffix.toLowerCase()}`),
      factor,
      `1${suffix.toLowerCase()} (lower case)`,
    );
    exact(parseSpiceNumber(`2.5${suffix}`), 2.5 * factor, `2.5${suffix}`);
  }
});

test("the exported table IS the published table — same entries, same values", () => {
  const got = new Map(SPICE_MULTIPLIERS.map(([s, f]) => [s, f]));
  const want = new Map(PUBLISHED.map(([s, f]) => [s, f]));
  assert.equal(got.size, want.size, "a suffix has been added or dropped");
  for (const [suffix, factor] of want) {
    assert.equal(got.get(suffix), factor, `${suffix} disagrees with the manual`);
  }
});

test("MUST-FAIL CONTROL: m is MILLI and meg is MEGA, and they differ by 1e9", () => {
  // The whole point of clause 3. Swap these two and a 33.89 mOhm bulk resistance on a real 1N4001 card
  // becomes 33.89 MOhm, the diode stops conducting, and nothing anywhere reports an error. It is the
  // single largest silent error available in this package.
  exact(parseSpiceNumber("33.89m"), 33.89e-3, "33.89m is milli");
  exact(parseSpiceNumber("10MEG"), 10e6, "10MEG is mega");
  exact(parseSpiceNumber("1M"), 1e-3, "an upper-case M is STILL milli in SPICE");
  const ratio = parseSpiceNumber("2.2MEG")! / parseSpiceNumber("2.2M")!;
  exact(ratio, 1e9, "meg / m");
});

test("MIL is 25.4 um and is matched before M", () => {
  // `1MIL` read as milli is 39x wrong and reads as a plausible dimension, which is why the table is
  // matched longest-first rather than by first letter.
  exact(parseSpiceNumber("1MIL"), 25.4e-6, "1MIL");
  exact(parseSpiceNumber("6mil"), 6 * 25.4e-6, "6mil — a real track width");
  assert.notEqual(parseSpiceNumber("1MIL"), 1e-3, "MIL must not be read as M followed by junk");
});

test("letters after a valid multiplier are a unit annotation, which the format says means nothing", () => {
  exact(parseSpiceNumber("1kohm"), 1e3, "1kohm");
  exact(parseSpiceNumber("10MEGOHM"), 10e6, "10MEGOHM");
  exact(parseSpiceNumber("4.7uF"), 4.7e-6, "4.7uF");
  exact(parseSpiceNumber("100n"), 100e-9, "100n");
  // And with NO multiplier at all, the trailing text is still an annotation.
  exact(parseSpiceNumber("5V"), 5, "5V");
});

test("an exponent is an exponent and a bare E is a unit letter", () => {
  exact(parseSpiceNumber("1e3"), 1000, "1e3");
  exact(parseSpiceNumber("800.0E-18"), 800e-18, "800.0E-18, off a real Boyle macromodel");
  exact(parseSpiceNumber("2.887E-12"), 2.887e-12, "2.887E-12");
  exact(parseSpiceNumber(".7371"), 0.7371, "a leading-dot number, as vendor cards write BR");
  exact(parseSpiceNumber("-20E6"), -20e6, "a negative POLY coefficient");
});

test("a non-numeric value is null, not zero", () => {
  // A card's annotations (`MFG=OnSemi`, `TYPE=silicon`) must be distinguishable from a malformed
  // number. Returning 0 would put a zero saturation current into a device.
  assert.equal(parseSpiceNumber("silicon"), null);
  assert.equal(parseSpiceNumber("OnSemi"), null);
  assert.equal(parseSpiceNumber(""), null);
  assert.equal(parseSpiceNumber("   "), null);
});

test("THE TWO NUMBER PARSERS DISAGREE ON PURPOSE, and the divergence is pinned", () => {
  // `parseEngineering` reads a SCHEMATIC value and follows the datasheet convention (M is mega);
  // `parseSpiceNumber` reads a SPICE FILE and follows SPICE's (M is milli). Neither is wrong and
  // neither may drift toward the other: a 2.2 MOhm resistor and a 2.2 mOhm resistor are the same
  // string in two languages.
  exact(parseEngineering("2.2M"), 2.2e6, "the schematic reading of 2.2M");
  exact(parseSpiceNumber("2.2M"), 2.2e-3, "the SPICE reading of 2.2M");
  exact(parseEngineering("2.2M")! / parseSpiceNumber("2.2M")!, 1e9, "and they differ by 1e9");
  // They agree everywhere else that matters, which is why the divergence is easy to miss.
  exact(parseEngineering("4.7u"), parseSpiceNumber("4.7u")!, "u");
  exact(parseEngineering("1k"), parseSpiceNumber("1k")!, "k");
});

// ── Lexical rules, against real vendor formatting ───────────────────────────────────────────────────

test("continuation lines are joined, and vendor cards are wrapped at every one", () => {
  // The 2N3904 card as Fairchild ships it: four physical lines, one logical card. A reader that
  // treated each line separately would read a BJT with no charge parameters and no Rb, silently.
  const text = [
    "* a vendor header comment",
    ".MODEL 2N3904 NPN(Is=6.734f Xti=3 Eg=1.11 Vaf=74.03 Bf=416.4 Ne=1.259",
    "+ Ise=6.734f Ikf=66.78m Xtb=1.5 Br=.7371 Nc=2 Isc=0 Ikr=0 Rc=1",
    "+ Rb=10)",
  ].join("\n");
  const statements = readSpiceStatements(text);
  assert.equal(statements.length, 1, "one logical statement");
  assert.equal(statements[0]!.line, 2, "reported at its FIRST physical line");
  assert.ok(statements[0]!.text.includes("Rb=10"), "the last continuation is present");
  assert.ok(statements[0]!.text.includes("Is=6.734f"), "and so is the first line");
});

test("comments are stripped: whole-line `*` and inline `;`", () => {
  const text = [
    "* everything here is prose",
    "R1 1 2 1k ; a load",
    "*R2 1 2 2k",
    "C1 2 0 100n",
  ].join("\n");
  const statements = readSpiceStatements(text);
  assert.deepEqual(
    statements.map((s) => s.text),
    ["R1 1 2 1k", "C1 2 0 100n"],
  );
});

test("a `+` with nothing to continue is returned rather than swallowed", () => {
  const statements = readSpiceStatements("+ Ise=6.734f\nR1 1 2 1k");
  assert.equal(statements.length, 2, "the orphan continuation is a statement of its own");
  assert.ok(
    statements[0]!.text.startsWith("+"),
    "and it still carries its own `+` so it can be refused",
  );
});

test("a parameter list reads the same written `NPN(IS=1n)` or `NPN IS = 1n`", () => {
  const packed = tokenize(".MODEL Q1 NPN(IS=1n BF=100)").filter((t) => t !== "(" && t !== ")");
  const spaced = tokenize(".MODEL Q1 NPN IS = 1n BF = 100");
  assert.deepEqual(packed, spaced);
  const { assignments, leftover } = readAssignments(packed.slice(3));
  assert.deepEqual(assignments, [
    { name: "IS", raw: "1n" },
    { name: "BF", raw: "100" },
  ]);
  assert.deepEqual(leftover, []);
});

test("a token that is not part of a name=value pair is returned as leftover, not ignored", () => {
  // This is what makes a partly-understood card refusable. `LEVEL` with no `=` is a card this reader
  // does not understand, and reading the rest of it anyway is how a wrong parameter set acquires a
  // datasheet provenance.
  const { assignments, leftover } = readAssignments(tokenize("IS=1n LEVEL BF=100"));
  assert.deepEqual(
    assignments.map((a) => a.name),
    ["IS", "BF"],
  );
  assert.deepEqual(leftover, ["LEVEL"]);
});

test("a subcircuit's parenthesised control pair tokenizes to bare nodes", () => {
  // `EGND 99 0 POLY(2) (3,0) (4,0) 0 .5 .5` off the LM358 macromodel.
  const tokens = tokenize("EGND 99 0 POLY(2) (3,0) (4,0) 0 .5 .5").filter(
    (t) => t !== "(" && t !== ")" && t !== ",",
  );
  assert.deepEqual(tokens, ["EGND", "99", "0", "POLY", "2", "3", "0", "4", "0", "0", ".5", ".5"]);
});

test("THE TWO PARSERS ALSO DISAGREE ABOUT WHAT IS A NUMBER AT ALL", () => {
  // The divergence is not only "different value for one token". SPICE defines the text after a valid
  // multiplier as a meaningless unit annotation, so `10MOHM`, `5MIL` and `1MS` are ordinary values —
  // and `parseEngineering`, correctly for the language IT reads, returns null for every one of them.
  //
  // This matters because a null becomes "could not read a positive resistance": a legal vendor line
  // REFUSED, which is the second failure mode of handing a SPICE token to the datasheet parser (the
  // first being the silent 1e9 on `1M`). subcircuit.test.ts pins the same three at the DEVICE.
  const legalInSpice: [string, number][] = [
    ["10MOHM", 1e-2],
    ["5MIL", 5 * 25.4e-6],
    ["1MS", 1e-3],
    ["10MHZ", 1e-2],
    ["4.7uF", 4.7e-6],
  ];
  for (const [written, value] of legalInSpice) {
    assert.equal(parseSpiceNumber(written), value, `SPICE reads ${written} as ${value}`);
  }
  for (const [written] of legalInSpice.slice(0, 4)) {
    assert.equal(
      parseEngineering(written),
      null,
      `${written} must stay unreadable to the SCHEMATIC parser — it is not that language`,
    );
  }
  // And the one that is a number in both, with different answers, stated once more at the boundary.
  assert.equal(parseSpiceNumber("2.2M"), 2.2e-3);
  assert.equal(parseEngineering("2.2M"), 2.2e6);
});
