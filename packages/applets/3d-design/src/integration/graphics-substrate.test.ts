/**
 * CLAUSE 8's GUARD — nothing electrical leaked DOWN, and the 2D ladder was not written a second time
 * UP HERE.
 *
 * The layering law has two halves and two guards, and this package sits on the upper side of both:
 *
 *   `check-graphics-boundary`   nothing in `packages/domain/2d-core` learns about copper, layers or nets.
 *   `check-graphics-substrate`  nothing outside it re-implements the ladder (rule 5, added with W3b),
 *                               or declares a second sketch model or entity→solver mapping (rule 6,
 *                               added with S11 of docs/architecture/platform/GEOMETRY_2D_OPS.md § "The sketch").
 *
 * The second half did not exist until this package. The implementation brief asserted three times
 * that `make check-graphics-substrate` already forbade a second geometry implementation; it did not —
 * its four rules are about colour, blending and rendering, and a `route` copied into an editor package
 * scored `ok`. Recorded plainly in `docs/records/findings/2026-09-03-…` rather than worked around.
 *
 * THREE CLAIMS, and they are different claims:
 *   1. rules 5 and 6 FIRE — `--selftest` drives each with a violation and with an innocent line, so
 *      a green tick cannot mean "not examined";
 *   2. the WALK reaches a real file — `--selftest-walk` audits a TEMPORARY tree, because a selftest
 *      that hands source to a rule cannot prove the scan arrives anywhere, and that exact hole
 *      shipped twice in this repo's other substrate guards;
 *   3. nothing electrical leaked DOWN into `packages/domain/2d-core`.
 *
 * (1) and (2) used to be "the guard passes over the real repository", and that was NOT REPRODUCIBLE:
 * a whole-tree assertion inside a unit suite depends on every other agent's in-flight work, and it
 * reported `pass 29 / fail 3` once when a different package's mutation harness had a rule-5 violation
 * on disk. The whole-tree claim is `make check-graphics-substrate`'s — it is in `pnpm workbench:check` and on
 * the deploy path, where the checkout is clean.
 *
 * This file spells NEITHER guard's forbidden patterns. Rules 5 and 6 skip `scripts/` and nothing
 * else, so the alphabet, the ladder symbols and the sketch-model shapes live in the script's own
 * selftest, outside the scan — and the ones this file writes into its temp trees are split across
 * string concatenations for the same reason (this file is itself scanned, as part of this package).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("../../../../..", import.meta.url));
/** This package's own directory — the subject of the self-audit below. */
const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function run(script: string, args: string[] = []): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "checks", script), ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

test("clause 8 — the SCAN reaches a real file, and reports the violation in it", () => {
  // Hermetic, over a temporary tree, because the walk cannot be proven by handing source to a rule
  // and the whole repository cannot be asserted from a unit suite six agents share. This file used
  // to spawn the guard over the real tree; it reported `pass 29 / fail 3` once, when another
  // package's mutation harness had a rule-5 violation in flight. A test whose result depends on what
  // someone else is doing is not a test — `make check-graphics-substrate` (in `pnpm workbench:check`, and on
  // the deploy path) is where the whole-tree claim belongs, against a clean checkout.
  const dir = mkdtempSync(join(tmpdir(), "cagi-substrate-"));
  try {
    mkdirSync(join(dir, "packages", "x"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "x", "ladder.ts"),
      "export const localLadder = { routeP" + "oints(p) { return p; } };\n",
    );
    writeFileSync(join(dir, "packages", "x", "fine.ts"), "export const answer = 42;\n");
    const { status, out } = run("check-graphics-substrate.mjs", ["--selftest-walk", dir]);
    assert.equal(status, 0, out);
    assert.match(out, /2 source file\(s\) examined/, `the walk must reach BOTH files:\n${out}`);
    assert.match(out, /1 problem\(s\)/, `and report exactly the violating one:\n${out}`);
    assert.match(out, /packages\/x\/ladder\.ts/, out);
    assert.doesNotMatch(out, /packages\/x\/fine\.ts/, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clause 8 — the SCAN reports a second sketch model and a second solver mapping (rule 6)", () => {
  // S11: the sketch document and its one solver mapping are @commandagi/2d-core/sketch's. One file
  // per signal, beside an innocent one that EXTENDS graphics' model — the shape app-3d-design's own
  // `Sketch` has, which must stay silent.
  const dir = mkdtempSync(join(tmpdir(), "cagi-substrate-sketch-"));
  try {
    mkdirSync(join(dir, "packages", "x"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "x", "model.ts"),
      "export inter" + "face Sketch { points: Record<string, unknown>; pointOrder: string[] }\n",
    );
    writeFileSync(
      join(dir, "packages", "x", "mapping.ts"),
      'switch (c.kind) {\n  case "midpoint": backend.add' + "Midpoint(g, a, b); break;\n}\n",
    );
    writeFileSync(
      join(dir, "packages", "x", "extends.ts"),
      'import type { Sketch as S } from "@commandagi/2d-core/sketch";\nexport inter' +
        "face Sketch extends S { pins?: number }\n",
    );
    const { status, out } = run("check-graphics-substrate.mjs", ["--selftest-walk", dir]);
    assert.equal(status, 0, out);
    assert.match(
      out,
      /3 source file\(s\) examined/,
      `the walk must reach all three files:\n${out}`,
    );
    assert.match(out, /2 problem\(s\)/, `and report exactly the two violations:\n${out}`);
    assert.match(out, /packages\/x\/model\.ts: declares its own `Sketch`/, out);
    assert.match(
      out,
      /packages\/x\/mapping\.ts: maps sketch constraint kinds onto solver primitives/,
      out,
    );
    assert.doesNotMatch(out, /packages\/x\/extends\.ts/, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clause 8 — rules 5 and 6 FIRE, on a violation and not on an innocent line", () => {
  const { status, out } = run("check-graphics-substrate.mjs", ["--selftest"]);
  assert.equal(status, 0, out);
  // Both directions are asserted by the script; this checks it actually ran them rather than
  // exiting 0 having examined nothing.
  assert.match(out, /rule-5 selftests as expected/);
  assert.match(out, /rule-6 selftests as expected/);
  assert.ok(
    (out.match(/^✓ fires: 6/gm) ?? []).length >= 3,
    `rule 6 must have fired on its violations:\n${out}`,
  );
  assert.ok(
    (out.match(/^✓ fires:/gm) ?? []).length >= 3,
    `at least three violating cases must have fired:\n${out}`,
  );
  assert.ok(
    (out.match(/^✓ silent:/gm) ?? []).length >= 4,
    `at least four innocent cases must have stayed silent:\n${out}`,
  );
});

test("clause 8 — THIS PACKAGE re-implements no rung of the ladder, and declares no second sketch model", () => {
  // The claim clause 8 actually needs, asserted over the ONE directory this package owns rather than
  // over the whole repository: a `route` or `offset` copied up here must fail. Reproducible under six
  // concurrent agents, because nobody else edits these files.
  //
  // The audit walks `<root>/packages/...`, so the package is reached through a SYMLINK in a temp
  // root. That exercises the real walk — the skip list, the extension filter, the per-root scoping —
  // against the real files, which a string-fed selftest cannot do.
  const dir = mkdtempSync(join(tmpdir(), "cagi-substrate-self-"));
  try {
    mkdirSync(join(dir, "packages", "applets"), { recursive: true });
    symlinkSync(PACKAGE_ROOT, join(dir, "packages", "applets", "3d-design"), "dir");
    const { status, out } = run("check-graphics-substrate.mjs", ["--selftest-walk", dir]);
    assert.equal(status, 0, out);
    assert.match(
      out,
      /0 problem\(s\)/,
      `this package consumes the ladder, it does not restate it:\n${out}`,
    );
    // …and the walk really reached the package rather than an empty directory.
    const examined = Number(/(\d+) source file\(s\) examined/.exec(out)?.[1] ?? "0");
    assert.ok(examined > 200, `the walk must reach this package's sources, examined ${examined}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clause 8 — nothing electrical leaked DOWN into the 2D substrate", () => {
  // The one whole-tree spawn kept, and it is a different kind of claim: `check-graphics-boundary`
  // scans `packages/domain/2d-core` ONLY, which no package in this arc mutates, so it does not inherit the
  // shared-tree flakiness the substrate walk did.
  const { status, out } = run("check-graphics-boundary.mjs");
  assert.equal(status, 0, out);
});

test("prose scan follows centralized docs and preserves only the historical exclusions", () => {
  const dir = mkdtempSync(join(tmpdir(), "cagi-substrate-prose-"));
  const live = [
    "docs/components/packages/example/CONTRACT.md",
    "docs/components/scripts/README.md",
    "docs/research/example.md",
    "docs/records/archive/example.md",
  ];
  const historical = [
    "docs/records/findings/2026-01-01-example.md",
    "docs/agent/memories/example.md",
  ];
  try {
    for (const path of [...live, ...historical]) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), "import from @commandagi/document/" + "raster\n");
    }
    const { status, out } = run("check-graphics-substrate.mjs", ["--selftest-walk", dir]);
    assert.equal(status, 0, out);
    assert.match(out, /4 problem\(s\)/, out);
    for (const path of live) assert.ok(out.includes(path), `${path} must be checked:\n${out}`);
    for (const path of historical) assert.ok(!out.includes(path), `${path} must retain history:\n${out}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
