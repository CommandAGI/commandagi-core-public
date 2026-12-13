/**
 * REAL terminal-attach tests: these drive an actual tmux server / GNU screen session (skipped
 * honestly when the binary is missing — CI images vary). Plus pure key-map unit tests.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

import { rawKey, SystemTerminals, tmuxKey } from "./terminals.js";

const execFileAsync = promisify(execFile);

async function has(cmd: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Poll a terminal surface until its capture satisfies `pred`, or a generous deadline elapses. The
 * real-terminal tests drive live tmux/screen sessions whose frames arrive on wall-clock latency; on a
 * loaded/starved CI runner (cold node+tsx spawn, one job per small EC2 box) that latency stretches past
 * any fixed `delay()` window, which is exactly the flake we saw in CI. Polling keeps the assertions
 * strict — the frames still arrive, just later — while tolerating a slow box. Mirrors the poll pattern
 * already applied to the REAL relay test in extension.test.ts. Returns the last read so a failing assert
 * still produces a readable capture tail.
 */
async function readUntil(
  surface: { read: () => Promise<string | null | undefined> },
  pred: (s: string) => boolean,
  { timeoutMs = 30_000, stepMs = 100 }: { timeoutMs?: number; stepMs?: number } = {},
): Promise<string> {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < timeoutMs) {
    last = (await surface.read()) ?? "";
    if (pred(last)) return last;
    await delay(stepMs);
  }
  return last;
}

/**
 * Wait for a live surface to go QUIET — two consecutive reads (a `stepMs` apart) that match, i.e. the
 * running loop stopped emitting. Sends nothing itself. Returns whether it settled before the deadline.
 * Used after an interrupt so the next typed command lands on a static pane instead of racing a torrent
 * of counter output (an 80×24 pane at 10 lines/sec scrolls a fresh line off in ~2.4s, so a not-yet-
 * interrupted loop would push the typed command out of the capture — the exact CI flake this removes).
 */
async function waitQuiet(
  surface: { read: () => Promise<string | null | undefined> },
  { timeoutMs = 30_000, stepMs = 150 }: { timeoutMs?: number; stepMs?: number } = {},
): Promise<boolean> {
  const start = Date.now();
  let prev: string | null = null;
  while (Date.now() - start < timeoutMs) {
    const cur = (await surface.read()) ?? "";
    if (prev !== null && cur === prev) return true;
    prev = cur;
    await delay(stepMs);
  }
  return false;
}

/** Interrupt a running loop and confirm it actually stopped. On a starved CI box the first ctrl+c can
 *  race the busy pane and be dropped, so resend once if the surface hasn't gone quiet. */
async function interrupt(surface: {
  read: () => Promise<string | null | undefined>;
  sendKey: (k: string) => Promise<unknown>;
}): Promise<void> {
  await surface.sendKey("ctrl+c");
  if (!(await waitQuiet(surface))) {
    await surface.sendKey("ctrl+c");
    await waitQuiet(surface);
  }
}

test("tmuxKey + rawKey translate the xdotool vocabulary", () => {
  assert.equal(tmuxKey("Return"), "Enter");
  assert.equal(tmuxKey("ctrl+c"), "C-c");
  assert.equal(tmuxKey("alt+x"), "M-x");
  assert.equal(tmuxKey("BackSpace"), "BSpace");
  assert.equal(tmuxKey("Up"), "Up");
  assert.equal(rawKey("Return"), "\r");
  assert.equal(rawKey("ctrl+c"), "\x03");
  assert.equal(rawKey("Tab"), "\t");
  assert.equal(rawKey("Up"), "\x1b[A");
});

test(
  "tmux: enumerate, attach, watch live output, send input",
  { skip: !(await has("tmux", ["-V"])) },
  async () => {
    const session = `cagitest-${process.pid}`;
    // An interactive shell (like a human's real terminal), into which we type a 10Hz counter loop —
    // so ctrl+c later interrupts the loop and returns to the prompt instead of killing the pane. Its
    // history goes nowhere: an interactive bash saves what it ran to ~/.bash_history when it exits, and
    // every run of this test would land its typed lines in the person's own up-arrow history.
    await execFileAsync("tmux", [
      "new-session",
      "-d",
      "-s",
      session,
      "-x",
      "80",
      "-y",
      "24",
      "env",
      "HISTFILE=/dev/null",
      "bash",
    ]);
    try {
      const provider = new SystemTerminals();
      const terms = await provider.list();
      const mine = terms.find((t) => t.kind === "tmux" && t.title.includes(session));
      assert.ok(
        mine,
        `our session should be listed (got: ${terms.map((t) => t.title).join(", ")})`,
      );

      const surface = await provider.attach(mine!.id);
      // Type the counter loop through the surface itself (the input path under test).
      await surface.sendText("i=0; while true; do i=$((i+1)); echo tick-$i; sleep 0.1; done");
      await surface.sendKey("Return");
      const first = await readUntil(surface, (s) => /tick-\d+/.test(s));
      assert.ok(/tick-\d+/.test(first), "capture should contain the counter output");
      const second = await readUntil(surface, (s) => s !== first && /tick-\d+/.test(s));
      assert.ok(second !== first, "content should change between captures (live output)");

      // Input: interrupt the loop (confirming it actually stopped), then run an echo and see it land.
      await interrupt(surface);
      await surface.sendText("echo INPUT-OK-$((40+2))");
      await surface.sendKey("Return");
      const after = await readUntil(surface, (s) => s.includes("INPUT-OK-42"));
      assert.ok(
        after.includes("INPUT-OK-42"),
        `typed command should have run (tail: ${after.slice(-200)})`,
      );
      surface.close();
    } finally {
      await execFileAsync("tmux", ["kill-session", "-t", session]).catch(() => {});
    }
  },
);

test(
  "screen: enumerate, attach, watch output, send input",
  { skip: !(await has("screen", ["-v"])) },
  async (t) => {
    const name = `cagiscr${process.pid}`;
    try {
      // Interactive bash, like a human's real screen session, keeping no history (as the tmux test).
      await execFileAsync("screen", ["-dmS", name, "env", "HISTFILE=/dev/null", "bash"]);
    } catch (err) {
      // Some sandboxes can't create the screen socket dir — skip honestly.
      t.skip(`screen cannot start sessions here: ${String(err)}`);
      return;
    }
    try {
      const provider = new SystemTerminals();
      // `screen -dmS` returns once screen has forked; its socket appears a moment later on a loaded host.
      let terms = await provider.list();
      const found = (ts: typeof terms) => ts.find((t) => t.kind === "screen" && t.id.includes(name));
      for (const end = Date.now() + 30_000; !found(terms) && Date.now() < end; ) {
        await delay(100);
        terms = await provider.list();
      }
      const mine = found(terms);
      assert.ok(
        mine,
        `our screen session should be listed (got: ${terms.map((t) => t.id).join(", ")})`,
      );

      const surface = await provider.attach(mine!.id);
      // Type the counter loop through the surface (exercises the $-escaping stuff path).
      await surface.sendText("i=0; while true; do i=$((i+1)); echo s-tick-$i; sleep 0.1; done");
      await surface.sendKey("Return");
      const first = await readUntil(surface, (s) => /s-tick-\d+/.test(s));
      assert.ok(
        /s-tick-\d+/.test(first),
        `hardcopy should contain the counter (got: ${first.slice(-120)})`,
      );
      const second = await readUntil(surface, (s) => s !== first && /s-tick-\d+/.test(s));
      assert.ok(second !== first, "content should change between captures");

      await interrupt(surface);
      await surface.sendText("echo SCREEN-OK-$((40+2))");
      await surface.sendKey("Return");
      const after = await readUntil(surface, (s) => s.includes("SCREEN-OK-42"));
      assert.ok(
        after.includes("SCREEN-OK-42"),
        `typed command should have run (tail: ${after.slice(-200)})`,
      );
      surface.close();
    } finally {
      await execFileAsync("screen", ["-S", name, "-X", "quit"]).catch(() => {});
    }
  },
);

test("spawned terminal: rolling output + exit marker", async () => {
  const provider = new SystemTerminals();
  const surface = await provider.spawn("echo spawned-line-1; echo spawned-line-2");
  const out = await readUntil(surface, (s) => s.includes("[exited 0]"));
  assert.ok(out.includes("spawned-line-1") && out.includes("spawned-line-2"), `got: ${out}`);
  assert.ok(out.includes("[exited 0]"), "exit marker should land");
  assert.equal(surface.closed, true);
});

test("attach to a bogus id throws an honest error", async () => {
  const provider = new SystemTerminals();
  await assert.rejects(() => provider.attach("nonsense"), /bad terminal id/);
  await assert.rejects(() => provider.attach("warp:1"), /unknown terminal kind/);
});
