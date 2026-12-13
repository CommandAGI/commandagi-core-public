// THE GUARD THAT COMPILES SOMETHING — clause 1 of W11, stated as a test rather than a convention.
//
// A property enforced only by review is a convention; a property enforced by the type system is a
// shape. But a shape nobody exercises is invisible to a test suite, so a mutation that dissolves it
// would SURVIVE. This test closes that: it runs `tsc` over `tsconfig.type-reject.json` and asserts
//
//   • every `@ts-expect-fail` region in the fixture still produces at least one error, and
//   • no line OUTSIDE those regions — in the fixture or in `model/derived-annotations.ts` — errors.
//
// The second assertion is the one that makes "add a path that writes a derived annotation into the
// persisted layer" fail: such a path does not compile, and this program is where that is noticed.
// Errors in OTHER packages' sources are ignored on purpose — this suite must not go red because a
// neighbouring package is mid-refactor, and it would say nothing about this property if it did.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

const PKG = dirname(fileURLToPath(import.meta.url));
const FIXTURE = "type-reject/derived-annotations-must-not-compile.ts";
/** Only errors in these files are judged. A neighbour's red package is not this property's business. */
const JUDGED = [FIXTURE, "derived-annotations.ts"];

interface Region {
  readonly from: number;
  readonly to: number;
  readonly reason: string;
}

/** The `@ts-expect-fail` … `@ts-expect-fail-end` regions in the fixture, as 1-based line ranges. */
function expectedFailRegions(source: string): Region[] {
  const lines = source.split("\n");
  const out: Region[] = [];
  let open: { at: number; reason: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const start = /^\s*\/\/ @ts-expect-fail:(.*)$/.exec(line);
    if (start) {
      assert.equal(open, null, `nested @ts-expect-fail at line ${i + 1}`);
      open = { at: i + 1, reason: start[1]!.trim() };
      continue;
    }
    if (/^\s*\/\/ @ts-expect-fail-end\s*$/.test(line)) {
      assert.notEqual(open, null, `@ts-expect-fail-end with no opener at line ${i + 1}`);
      out.push({ from: open!.at + 1, to: i, reason: open!.reason });
      open = null;
    }
  }
  assert.equal(open, null, "unterminated @ts-expect-fail region");
  return out;
}

interface Diagnostic {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function runRejectProgram(): Diagnostic[] {
  const r = spawnSync("npx", ["tsc", "--noEmit", "-p", "tsconfig.type-reject.json"], {
    cwd: PKG,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const diags: Diagnostic[] = [];
  for (const line of out.split("\n")) {
    const m = /^(.+?)\((\d+),(\d+)\): error (.*)$/.exec(line.trim());
    if (!m) continue;
    diags.push({ file: m[1]!, line: Number(m[2]), text: m[4]! });
  }
  return diags;
}

const source = readFileSync(join(PKG, FIXTURE), "utf8");
const regions = expectedFailRegions(source);
const diagnostics = runRejectProgram();
const judged = diagnostics.filter((d) => JUDGED.includes(d.file));

test("the reject fixture declares regions, and the program was actually compiled", () => {
  // Six properties are stated in the fixture. A fixture that lost them would make every other
  // assertion here vacuously true, which is the failure mode this whole file exists to avoid.
  assert.equal(regions.length, 6, `expected 6 @ts-expect-fail regions, found ${regions.length}`);
  assert.ok(
    judged.length > 0,
    `tsc reported no errors at all in ${JUDGED.join(", ")} — the reject program did not run, so ` +
      `every "this does not compile" claim below would be unproven. Diagnostics seen: ` +
      `${diagnostics.length}`,
  );
});

for (const region of regions) {
  test(`a derived annotation is unrepresentable: ${region.reason}`, () => {
    const hits = judged.filter(
      (d) => d.file === FIXTURE && d.line >= region.from && d.line <= region.to,
    );
    assert.ok(
      hits.length > 0,
      `lines ${region.from}-${region.to} of ${FIXTURE} COMPILED. That property is now a convention ` +
        `rather than a shape: "${region.reason}"`,
    );
  });
}

test("nothing outside a declared region errors — a persisting path would land here", () => {
  const inRegion = (d: Diagnostic) =>
    d.file === FIXTURE && regions.some((r) => d.line >= r.from && d.line <= r.to);
  const stray = judged.filter((d) => !inRegion(d));
  assert.deepEqual(
    stray.map((d) => `${d.file}:${d.line} ${d.text}`),
    [],
    "an unmarked line failed to typecheck",
  );
});
