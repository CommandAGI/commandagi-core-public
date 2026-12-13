// arith.test.ts — the arithmetic evaluator specifically. It is the one module rewritten for
// server-safety (the browser original used `new Function`, which a Cloudflare Worker refuses), so it
// gets its own oracle: bash's own `$(( ))`. Each case is evaluated in both and compared.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { runOnce } from "./index";

const BASH = ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"].find((p) => existsSync(p));
const bashArith = (expr: string): string =>
  execFileSync(BASH!, ["-c", `echo $(( ${expr} ))`], { encoding: "utf8" }).trim();

async function ours(expr: string): Promise<string> {
  return (await runOnce(`echo $(( ${expr} ))`)).stdout.trim();
}

const EXPRS = [
  "2 + 3 * 4",
  "(2 + 3) * 4",
  "2 ** 10",
  "2 ** 3 ** 2", // right-assoc → 512, not 64
  "17 / 5",
  "17 % 5",
  "-17 / 5", // truncation toward zero
  "-17 % 5",
  "1 << 4",
  "255 >> 2",
  "6 & 3",
  "6 | 1",
  "5 ^ 1",
  "~0",
  "3 > 2",
  "2 >= 2",
  "3 == 3",
  "3 != 4",
  "1 && 0",
  "0 || 5",
  "1 ? 42 : 99",
  "0 ? 42 : 99",
  "10 - 2 - 3", // left-assoc → 5
  "0x1F + 010", // hex + octal → 31 + 8 = 39
];

test("arithmetic evaluator matches bash $(( )) across operators", { skip: !BASH }, async () => {
  for (const e of EXPRS) {
    assert.equal(await ours(e), bashArith(e), `expr: ${e}`);
  }
});

test("variables read, assign, and mutate like bash", { skip: !BASH }, async () => {
  assert.equal((await runOnce("a=5; b=3; echo $((a*b - 2))")).stdout.trim(), "13");
  assert.equal((await runOnce("echo $((n = 7)); echo $n")).stdout, "7\n7");
  assert.equal((await runOnce("i=0; echo $((i++)) $((i++)) $((i))")).stdout.trim(), "0 1 2");
  assert.equal((await runOnce("i=5; echo $((--i)) $((i))")).stdout.trim(), "4 4");
});

test("&& short-circuits so division-by-zero on the dead branch never runs", async () => {
  // If both sides evaluated eagerly this would throw; short-circuit makes it a clean 0.
  const r = await runOnce("x=0; echo $(( x != 0 && 10 / x ))");
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "0");
});

test("division by zero is an error, not NaN or Infinity", async () => {
  const r = await runOnce("echo $((1/0))");
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /Infinity|NaN/);
});

test("control: a malformed expression is rejected, not silently 0", async () => {
  const r = await runOnce("echo $(( 2 + + * 3 ))");
  assert.notEqual(r.status, 0);
});

test("let sets a variable and reflects truthiness in its status", async () => {
  assert.equal((await runOnce("let x=3+4; echo $x")).stdout.trim(), "7");
  assert.equal((await runOnce("let 0")).status, 1); // result 0 → status 1 (like bash)
  assert.equal((await runOnce("let 5")).status, 0);
});
