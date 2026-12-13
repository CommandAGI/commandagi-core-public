// coreutils-oracle.test.ts — the INDEPENDENT ground truth for the text/coreutil builtins.
//
// The rule (CLAUDE.md): don't validate a reimplementation against your own reading of it. So here the
// oracle is the machine's OWN coreutils. Each case runs the exact same command line twice — once
// through this package's shell, once through the system `/bin/bash` (via child_process) — and asserts
// the two produce identical bytes. When they agree, the builtin is correct by construction against a
// tool nobody in this repo wrote; when the reimplementation drifts, this fails.
//
// Boundaries worth stating honestly:
//   • The oracle is whatever coreutils this host ships (BSD on macOS, GNU on Linux CI). Cases are chosen
//     where BSD and GNU agree byte-for-byte; the few fields that differ by variant (e.g. `uniq -c` and
//     `wc` column WIDTHS) are compared with whitespace collapsed, so the DATA is still oracle-checked
//     while the cosmetic padding is not over-fit to one platform.
//   • Trailing-newline handling is normalized on both sides (our public entry strips one; bash keeps it).
//   • If no POSIX bash is present the suite skips rather than passing vacuously.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { runOnce } from "./index";

const BASH = ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"].find((p) => existsSync(p));

/** Run a command line in the real system shell and return its stdout. */
function system(cmd: string): string {
  return execFileSync(BASH!, ["-c", cmd], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
}

const strip = (s: string) => s.replace(/\n+$/, "");
const collapse = (s: string) =>
  strip(s)
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .join("\n");

/** Assert our shell and the system shell produce the same stdout for `cmd`. */
async function sameAsSystem(cmd: string, opts: { collapseWs?: boolean } = {}) {
  const ours = strip((await runOnce(cmd)).stdout);
  const theirs = strip(system(cmd));
  if (opts.collapseWs) assert.equal(collapse(ours), collapse(theirs), `\ncmd: ${cmd}`);
  else assert.equal(ours, theirs, `\ncmd: ${cmd}`);
}

const IN3 = "printf 'foo\\nbar\\nboo\\n'";
const NUM = "printf '10\\n2\\n1\\n30\\n'";

// ─── grep ────────────────────────────────────────────────────────────────────────

test("grep — plain, -n, -v, -c, -i, -o", { skip: !BASH }, async () => {
  await sameAsSystem(`${IN3} | grep o`);
  await sameAsSystem(`${IN3} | grep -n o`);
  await sameAsSystem(`${IN3} | grep -v bar`);
  await sameAsSystem(`${IN3} | grep -c o`);
  await sameAsSystem(`printf 'foo\\nFOObar\\n' | grep -i FOO`);
  await sameAsSystem(`printf 'a1b2c3\\n' | grep -oE '[0-9]'`);
});

// ─── sed ─────────────────────────────────────────────────────────────────────────

test(
  "sed — substitution (first/global), delete, print, BRE backrefs",
  { skip: !BASH },
  async () => {
    await sameAsSystem(`printf 'a-b-c\\n' | sed 's/-/_/'`);
    await sameAsSystem(`printf 'a-b-c\\n' | sed 's/-/_/g'`);
    await sameAsSystem(`printf 'one\\ntwo\\nthree\\n' | sed '2d'`);
    await sameAsSystem(`printf 'one\\ntwo\\nthree\\n' | sed -n '2p'`);
    await sameAsSystem(`printf 'John Smith\\n' | sed 's/\\([A-Za-z]*\\) \\([A-Za-z]*\\)/\\2 \\1/'`);
  },
);

// ─── sort / uniq ─────────────────────────────────────────────────────────────────

test("sort — lexical, -n, -r, -u", { skip: !BASH }, async () => {
  await sameAsSystem(`printf 'banana\\napple\\ncherry\\n' | sort`);
  await sameAsSystem(`${NUM} | sort -n`);
  await sameAsSystem(`${NUM} | sort -rn`);
  await sameAsSystem(`printf 'b\\na\\nb\\na\\n' | sort -u`);
});

test(
  "uniq — plain, -d, and -c (counts oracle-checked, width tolerated)",
  { skip: !BASH },
  async () => {
    await sameAsSystem(`printf 'a\\na\\nb\\na\\na\\n' | uniq`);
    await sameAsSystem(`printf 'a\\na\\nb\\n' | uniq -d`);
    await sameAsSystem(`printf 'a\\na\\nb\\na\\na\\n' | uniq -c`, { collapseWs: true });
  },
);

// ─── cut ─────────────────────────────────────────────────────────────────────────

test("cut — -f single, -f range, -c", { skip: !BASH }, async () => {
  await sameAsSystem(`printf 'a:b:c\\n1:2:3\\n' | cut -d: -f2`);
  await sameAsSystem(`printf 'a:b:c:d\\n' | cut -d: -f2-3`);
  await sameAsSystem(`printf 'hello\\n' | cut -c1-3`);
});

// ─── tr ──────────────────────────────────────────────────────────────────────────

test("tr — translate, -d delete, -s squeeze", { skip: !BASH }, async () => {
  await sameAsSystem(`printf 'hello\\n' | tr a-z A-Z`);
  await sameAsSystem(`printf 'h e l l o\\n' | tr -d ' '`);
  await sameAsSystem(`printf 'aabbccdd\\n' | tr -s a-z`);
});

// ─── wc / head / tail ────────────────────────────────────────────────────────────

test("wc — default, -l, -w (column widths tolerated)", { skip: !BASH }, async () => {
  await sameAsSystem(`printf 'one two\\nthree\\n' | wc`, { collapseWs: true });
  await sameAsSystem(`printf 'a\\nb\\nc\\n' | wc -l`, { collapseWs: true });
  await sameAsSystem(`printf 'a b c d\\n' | wc -w`, { collapseWs: true });
});

test("head / tail — -n", { skip: !BASH }, async () => {
  await sameAsSystem(`printf '1\\n2\\n3\\n4\\n' | head -n 2`);
  await sameAsSystem(`printf '1\\n2\\n3\\n4\\n' | tail -n 2`);
});

// ─── awk ─────────────────────────────────────────────────────────────────────────

test("awk — field print, -F, NR, sum in END", { skip: !BASH }, async () => {
  await sameAsSystem(`printf 'a b c\\nd e f\\n' | awk '{print $2}'`);
  await sameAsSystem(`printf 'a:b:c\\n' | awk -F: '{print $3}'`);
  await sameAsSystem(`printf 'x\\ny\\n' | awk '{print NR, $0}'`);
  await sameAsSystem(`printf '1\\n2\\n3\\n' | awk '{s+=$1} END {print s}'`);
});

// ─── a longer composed pipeline, oracle-checked end to end ────────────────────────

test(
  "composed: cut | sort -n | uniq | tail matches the system exactly",
  { skip: !BASH },
  async () => {
    const data = "printf 'x:3\\ny:1\\nz:3\\nw:2\\nv:1\\n'";
    await sameAsSystem(`${data} | cut -d: -f2 | sort -n | uniq`);
  },
);

// ─── date +%A — the LC_TIME-dependent specifier ───────────────────────────────────

// `%A` is the one strftime specifier in `builtins-core.ts` whose output depends on a locale category,
// and it shipped reading the HOST's ambient locale (`toLocaleDateString(undefined, …)`) instead of
// `LC_TIME`. That is only visible against a tool nobody here wrote: the oracle runs with `LC_ALL=C` (see
// `system()` above), so on any non-English workstation the old implementation printed `lunes` where GNU
// coreutils printed `Monday`, and no unit test written from our own output could have said so.
//
// Both sides read the same wall clock a few microseconds apart, so this is in principle racy across a
// midnight boundary — the same property every `date` comparison has, and the alternative (pinning an
// instant) needs a `-d` flag the builtin does not implement.
test(
  "date — %A names the weekday in the C locale, like the system's",
  { skip: !BASH },
  async () => {
    await sameAsSystem(`date +%A`);
    // Control: the C locale is not "whatever ICU does by default". If `%A` regressed to an ambient read,
    // this still passes on an English box — which is exactly why the shell.test.ts LC_ALL case exists too.
    await sameAsSystem(`date '+%Y %A'`);
  },
);
