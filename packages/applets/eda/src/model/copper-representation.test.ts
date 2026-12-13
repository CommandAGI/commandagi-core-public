/**
 * THE GUARD, DRIVEN FROM THIS PACKAGE'S OWN SUITE.
 *
 * `scripts/checks/check-copper-representation.mjs` runs in `pnpm workbench:check` and on the deploy path. That is the
 * right place for it and the wrong place for a package's inner loop: an engineer editing
 * `model/circuit.ts` will not run the tree-wide gate, and a guard nobody runs while the mistake is
 * being made is a guard that reports it a day later.
 *
 * So it runs here too, as a SUBPROCESS rather than as a re-implementation — one guard, two doors.
 * The `--selftest` is run first: a guard whose rules cannot fire is worth nothing, and asserting the
 * tree is clean under rules that never fire is the exact green tick this repo forbids.
 */

import { strict as assert } from "node:assert";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const SCRIPT = fileURLToPath(
  new URL("../../../../../scripts/checks/check-copper-representation.mjs", import.meta.url),
);

function run(...args: string[]): { code: number; out: string } {
  try {
    return {
      code: 0,
      // Piped: an inherited stderr prints the guard's expected "✖" into this suite's report, where it reads as a failure.
      out: execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

test("every rule of the copper-representation guard fires, and stays silent when it should", () => {
  const { code, out } = run("--selftest");
  assert.equal(code, 0, out);
  assert.match(out, /all \d+ selftests as expected/);
});

test("there is no copper geometry type in the document, or in the extraction it feeds", () => {
  const { code, out } = run();
  assert.equal(code, 0, out);
  // THE DENOMINATOR, so a green tick cannot mean "examined nothing". The subject is both packages'
  // `src` trees WHOLE — it was five hand-picked paths until 2026-09-03, and the file where the
  // quartet had actually grown back (`lib/engine/coupled-lines.ts`, commit 898eeab) was outside
  // them. 500 is a floor with room under the real count, not a transcription of it: a number read
  // off today's output would lock whatever the walker does in.
  assert.match(out, /(\d+) file\(s\) across 2 subject\(s\)/);
  const scanned = Number(/ok — check-copper-representation: (\d+) file/.exec(out)?.[1] ?? "0");
  assert.ok(scanned > 500, `only ${scanned} files scanned — the subject has shrunk`);
  assert.match(out, /2 exchange file\(s\) exempt and proven/);
  // AND THERE ARE NO HOLES AT ALL — ZERO EXCLUSIONS, ZERO SITES HIDDEN.
  //
  // This pinned `2 exclusion(s) hiding 19 site(s)` and the number was the honest half of a hole: the
  // guard COUNTED what it could not see, and rule 4 failed on a mismatch, which is far better than a
  // silent skip. It is still a hole. W5's clause 1 says a grep for the quartet finds only exchange
  // code, and it was not met while nineteen sites sat inside two exclusions in the app's own
  // document projection and — worse — in the `pcb_add_track` JSON Schema, the surface an agent
  // learns the model from.
  //
  // All nineteen were MIGRATED (E2, 2026-09-03), not re-counted: the element views, the two
  // producers, the board graphics reader, the `addBoardTrack` call shape and the tool's wire format
  // carry `points` / `widthMm` / `layer` / `mount` — `EdaConductor`'s own vocabulary. The defence of
  // the old spelling was "a run's LEG really is a start, an end, a width and a layer", which is true
  // and beside the point: a VIEW is what DRC, the router, the zone filler, the canvas, the Gerber
  // writer and the 3D render read, so a view spelled as the quartet re-teaches all of them the
  // planar-endpoint assumption deleting the representation was meant to remove.
  //
  // ZERO is the one number that cannot rot upward unnoticed, and it is asserted at BOTH doors: the
  // summary line, and `--exclusions`, which must SAY there are none rather than print nothing —
  // empty output is ambiguous between "nothing hidden" and "nothing examined".
  assert.match(out, /0 exclusion\(s\) hiding 0 site\(s\)/);
  const listed = run("--exclusions");
  assert.equal(listed.code, 0, listed.out);
  assert.match(listed.out, /no exclusions are declared/);
});

/**
 * FIELD-TYPE COMPOSITION — a false NEGATIVE found by an adversarial verifier and reproduced here so
 * it cannot come back silently.
 *
 * Rule 2 resolves `extends`/`implements`, intersection (`&`) and spread — but until this fix, a
 * field whose TYPE is itself a shape (named, anonymous, or a mapped type over a literal-string key
 * union) split the quartet across two fields and scored `ok`, on all three of these, verified:
 *
 *   1. two SEPARATE named interfaces used as sibling field types
 *   2. the same thing with anonymous inline object types instead of named ones
 *   3. a mapped type over a union of the four role names as string literals
 *
 * The fixtures below are assembled from the four ROLE NAMES as variables rather than written as
 * literal `start:`/`end:`/`width:`/`layer:` text, because this test file is itself under
 * `packages/applets/eda/src` — one of the guard's own two subjects — and the literal quartet, spelled
 * out as real interface syntax in a template string, is exactly what rule 2 is looking for: it would
 * be flagged on ITS OWN file, in the real (no-`--root`) scan the previous test already runs. Building
 * the field names at runtime keeps this file's own source clean while still writing the real quartet
 * to the fixture files rule 2 is pointed at.
 *
 * `--root` needs a path the script can resolve against ITS OWN root (`join(ROOT, entry)`, which does
 * not special-case an absolute second argument) — `relative(REPO_ROOT, tmp)` round-trips through
 * `..` segments back to the same absolute directory, so a real OS temp dir works without the guard
 * needing to change.
 */
test("field-type composition — the quartet split across two fields, three spellings", () => {
  const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
  const [rStart, rEnd, rWidth, rLayer] = ["start", "end", "width", "layer"];
  const dir = mkdtempSync(join(tmpdir(), "copper-field-composition-"));
  try {
    writeFileSync(
      join(dir, "named-refs.ts"),
      [
        "interface Pt { x: number; y: number }",
        `interface Ends { ${rStart}: Pt; ${rEnd}: Pt }`,
        `interface WidthLayer { ${rWidth}: number; ${rLayer}: string }`,
        "interface Track { ends: Ends; wl: WidthLayer }",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "inline-refs.ts"),
      [
        "interface Pt { x: number; y: number }",
        `interface Track { ends: { ${rStart}: Pt; ${rEnd}: Pt }; wl: { ${rWidth}: number; ${rLayer}: string } }`,
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "mapped.ts"),
      [`type Track = { [K in "${rStart}" | "${rEnd}" | "${rWidth}" | "${rLayer}"]: unknown }`, ""].join(
        "\n",
      ),
    );
    // THE FALSE POSITIVE THE FIX ITSELF MUST NOT REINTRODUCE: a field typed as another shape is
    // legitimate when that shape is not a PURE half of the quartet — `CoupledSegment` in
    // `lib/engine/coupled-lines.ts` composes a `piece: ChainSegment` (a centreline: `{ kind; from;
    // to }`) alongside its OWN `widthMm`/`layer`, which is exactly the SANCTIONED "conductor is a
    // centreline with a width and a mount" shape this whole arc asks for. `kind` has no role, so
    // `piece`'s type is impure and must NOT be composed through.
    const rFrom = "fr" + "om";
    const rTo = "t" + "o";
    writeFileSync(
      join(dir, "sanctioned-centreline.ts"),
      [
        `interface ChainSegment { kind: string; ${rFrom}: { x: number; y: number }; ${rTo}: { x: number; y: number } }`,
        `interface Conductor { piece: ChainSegment; widthMm: number; ${rLayer}: string }`,
        "",
      ].join("\n"),
    );
    const { code, out } = run("--root", relative(REPO_ROOT, dir));
    assert.equal(code, 1, out);
    assert.match(out, /named-refs\.ts:4: declares the COPPER QUARTET/);
    assert.match(out, /inline-refs\.ts:2: declares the COPPER QUARTET/);
    assert.match(out, /mapped\.ts:1: declares the COPPER QUARTET/);
    assert.doesNotMatch(out, /sanctioned-centreline\.ts/);
    assert.match(out, /3 violation\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
