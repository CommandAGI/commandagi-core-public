/**
 * Hermetic tests for DesktopComputer's filesystem + shell surface. We pass a temp `home` so relative
 * paths and the exec cwd never touch the real home dir, and we never call screenshot/nut (no display
 * in CI). Parity assertions mirror `deployments/workloads/machines/desktop-vm-runtime/agent/computer.py`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { DesktopComputer } from "./computer.js";

let home: string;
let pc: DesktopComputer;

before(() => {
  home = mkdtempSync(join(tmpdir(), "desktop-computer-"));
  pc = new DesktopComputer({ home });
});

after(() => {
  rmSync(home, { recursive: true, force: true });
});

test("fsWrite creates parent dirs and returns a byte-count status", async () => {
  const status = await pc.fsWrite("nested/dir/hello.txt", "hi there");
  assert.match(status, /^wrote 8 bytes to .*hello\.txt$/);
});

test("fsRead reads back a relative path rooted at home", async () => {
  await pc.fsWrite("note.txt", "round trip");
  assert.equal(await pc.fsRead("note.txt"), "round trip");
});

test("fsRead truncates beyond the 100KB cap", async () => {
  const big = "x".repeat(150_000);
  await pc.fsWrite("big.txt", big);
  const out = await pc.fsRead("big.txt");
  assert.ok(out.endsWith("…(truncated)"));
  // 100_000 chars + the truncation marker.
  assert.equal(out.length, 100_000 + "\n…(truncated)".length);
});

test("fsList prefixes dirs with 'd ' and files with '- ', sorted", async () => {
  const sub = mkdtempSync(join(home, "ls-"));
  const c = new DesktopComputer({ home: sub });
  await c.fsWrite("afile.txt", "a");
  await c.fsWrite("adir/inner.txt", "b");
  const listing = await c.fsList(".");
  assert.equal(listing, "d adir\n- afile.txt");
});

test("fsList reports empty dirs as (empty)", async () => {
  const empty = mkdtempSync(join(home, "empty-"));
  const c = new DesktopComputer({ home: empty });
  assert.equal(await c.fsList("."), "(empty)");
});

test("exec returns the [exit 0] prefix with combined output, cwd=home", async () => {
  const out = await pc.exec("echo hi");
  assert.equal(out, "[exit 0]\nhi");
});

test("exec reports a non-zero exit code", async () => {
  // Use node (always on PATH, same on Windows cmd + POSIX sh) instead of shell builtins.
  const out = await pc.exec(`node -e "console.error('oops'); process.exit(3)"`);
  assert.match(out, /^\[exit 3\]\noops$/);
});

test("exec caps combined output at 8KB with a truncation marker", async () => {
  // Print ~10KB of 'a' on one line (no trailing newline) so the cap is exercised. node, not
  // printf/seq, so this runs identically under cmd.exe and sh.
  const out = await pc.exec(`node -e "process.stdout.write('a'.repeat(10000))"`);
  assert.ok(out.startsWith("[exit 0]\n"));
  assert.ok(out.endsWith("…(truncated)"));
});

// ── spawn: run a program with NO shell in the path ────────────────────────────────────────────────

test("spawn runs an argv and feeds stdin to the program", async () => {
  const r = await pc.spawn(["node", "-"], { stdin: "process.stdout.write('read ' + 'stdin')" });
  assert.equal(r.exitCode, 0);
  assert.equal(r.output, "read stdin");
});

test("spawn never parses its arguments as shell grammar", async () => {
  // As a shell command line this would redirect, glob, and substitute. As argv it is one string
  // argument, printed back byte for byte — which is exactly why code can ride this path safely.
  const nasty = "a > b | c $(d) `e` *";
  const r = await pc.spawn(["node", "-e", "process.stdout.write(process.argv[1])", nasty]);
  assert.equal(r.exitCode, 0);
  assert.equal(r.output, nasty);
});

test("spawn reports a non-zero exit code with the program's output", async () => {
  const r = await pc.spawn(["node", "-e", "console.error('nope'); process.exit(7)"]);
  assert.equal(r.exitCode, 7);
  assert.match(r.output, /nope/);
});

test("spawn REJECTS when the program isn't installed — distinct from a program that failed", async () => {
  await assert.rejects(
    () => pc.spawn(["definitely-not-a-real-program-xyz"]),
    /ENOENT|not found|spawn/i,
  );
});

test("spawn rejects an empty argv (there is nothing to run)", async () => {
  await assert.rejects(() => pc.spawn([]), /non-empty argv/);
});

test("spawn caps combined output like exec does", async () => {
  const r = await pc.spawn(["node", "-e", "process.stdout.write('a'.repeat(10000))"]);
  assert.ok(r.output.endsWith("…(truncated)"));
});

test("spawn kills a program that outruns its timeout and reports 124", async () => {
  const r = await pc.spawn(["node", "-e", "setTimeout(() => {}, 60000)"], { timeoutSec: 1 });
  assert.equal(r.exitCode, 124);
  assert.match(r.output, /timed out/);
});
