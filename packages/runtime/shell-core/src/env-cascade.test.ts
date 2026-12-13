// env-cascade.test.ts — the serverless terminal's ENVIRONMENT contract (docs/architecture/platform/SERVERLESS_OS.md §4b).
//
// A terminal with no machine must log in with the same environment a terminal on a VM gets. The caller
// (the API's `/shell` route) resolves the drive cascade — org ‹ user ‹ project, `.env` plus the DECRYPTED
// `.env.enc` — and hands it to `createShellSession`; the workspace's own `.env`/`.profile` at cwd are then
// the most-specific `local` layer, applied lazily by the interpreter.
//
// These drive the same public entry the API does (`createShellSession` → `runShellLine`), and each has a
// control that fails if the seeding is silently dropped. The point is the PRECEDENCE and the EXPORT flag:
// a value that is present but not exported would leave every `node`/`python` child blind to it, which is
// exactly the bug this wiring exists to prevent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createShellSession, makeMemoryFs, runShellLine, type ShellHooks } from "./index";

/** Run one line against a session seeded exactly as the `/shell` route seeds it. */
async function run(
  line: string,
  opts: { env?: Record<string, string>; files?: Record<string, string>; hooks?: ShellHooks } = {},
) {
  const fs = makeMemoryFs(opts.files ?? {});
  const session = createShellSession("", opts.env);
  const r = await runShellLine(line, session, fs, opts.hooks ?? {});
  return {
    stdout: r.out
      .filter((o) => o.kind === "out")
      .map((o) => o.text)
      .join("\n"),
    stderr: r.out
      .filter((o) => o.kind === "err")
      .map((o) => o.text)
      .join("\n"),
    status: r.status,
    session,
  };
}

// ─── the cascade reaches the shell ────────────────────────────────────────────

test("a seeded cascade value is readable as a shell variable", async () => {
  const r = await run("echo $STRIPE_KEY", { env: { STRIPE_KEY: "sk_live_x" } });
  assert.equal(r.stdout, "sk_live_x");
});

test("control: with NO cascade seeded the same variable is empty", async () => {
  // If this ever prints a value, the test above is passing for the wrong reason.
  const r = await run("echo $STRIPE_KEY");
  assert.equal(r.stdout, "");
});

test("seeded values are EXPORTED, so a child process would inherit them", async () => {
  // `export -p`-style check via the session itself: the exported set is what the API hands to run_code.
  const r = await run("echo ok", { env: { API_TOKEN: "t1", OTHER: "o1" } });
  assert.ok(r.session.exported.has("API_TOKEN"), "API_TOKEN must be exported");
  assert.ok(r.session.exported.has("OTHER"), "OTHER must be exported");
  assert.equal(r.session.vars.get("API_TOKEN"), "t1");
});

test("a non-POSIX key name is skipped rather than corrupting the session", async () => {
  const r = await run("echo ok", { env: { "not-a-var": "x", GOOD: "y" } });
  assert.equal(r.session.vars.get("GOOD"), "y");
  assert.ok(!r.session.exported.has("not-a-var"));
});

// ─── precedence: local (cwd .env) beats the cascade ───────────────────────────

test("the workspace's own .env overrides the cascade (it is the `local` layer)", async () => {
  const r = await run("echo $REGION", {
    env: { REGION: "from-cascade" },
    files: { ".env": "REGION=from-workspace\n" },
  });
  assert.equal(r.stdout, "from-workspace");
});

test("a cascade key absent from the workspace .env still survives", async () => {
  const r = await run("echo $ONLY_CASCADE", {
    env: { ONLY_CASCADE: "kept" },
    files: { ".env": "SOMETHING_ELSE=1\n" },
  });
  assert.equal(r.stdout, "kept");
});

// ─── the cascade .profile ─────────────────────────────────────────────────────

test("the cascade .profile is sourced (aliases/exports a plain .env cannot express)", async () => {
  const r = await run("echo $DERIVED", {
    env: { BASE: "abc" },
    hooks: { profile: 'export DERIVED="${BASE}-suffix"\n' },
  });
  assert.equal(r.stdout, "abc-suffix");
});

test("the workspace .profile runs AFTER the cascade profile, so it wins", async () => {
  const r = await run("echo $LAYER", {
    hooks: { profile: "export LAYER=cascade\n" },
    files: { ".profile": "export LAYER=workspace\n" },
  });
  assert.equal(r.stdout, "workspace");
});

test("a broken cascade .profile does not break the shell", async () => {
  // A syntax error in a profile must degrade to "that profile did nothing", never to a dead terminal.
  const r = await run("echo alive", { hooks: { profile: "if then fi (((\n" } });
  assert.equal(r.stdout, "alive");
});

// ─── what a child process sees ────────────────────────────────────────────────

test("a variable exported IN the shell joins what a child would inherit", async () => {
  const r = await run("export RUNTIME_ONLY=set-here", { env: { FROM_CASCADE: "c" } });
  assert.ok(r.session.exported.has("RUNTIME_ONLY"));
  assert.ok(r.session.exported.has("FROM_CASCADE"));
});
