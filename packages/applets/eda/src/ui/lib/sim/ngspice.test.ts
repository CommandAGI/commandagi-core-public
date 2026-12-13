// The SPICE runner against closed forms: ngspice (eecircuit-engine's WebAssembly build) solves an RC low-pass and a
// divider, and its numbers are held to the analytic answers. The built-in solver has its own tests
// (lib/engine/*.test.ts); this is the only test that runs ngspice itself.
import test from "node:test";
import assert from "node:assert/strict";
import { runSpice } from "./ngspice";

const R = 1e3, C = 1e-6, RC = R * C;
// runSpice refuses to load its WebAssembly under server rendering (no `window`); Node runs it as a page does.
(globalThis as { window?: unknown }).window ??= globalThis;

test("ngspice: an RC low-pass's step response is 1 − e^(−t/RC), and a divider's operating point is V·R2/(R1+R2)", { timeout: 120_000 }, async (ctx) => {
  const tran = await runSpice(["* RC step", "V1 in 0 PULSE(0 1 0 1n 1n 1 2)", `R1 in out ${R}`, `C1 out 0 ${C}`, ".tran 10u 5m", ".end"].join("\n"));
  assert.ok(tran.ok, `${tran.error} ${tran.log}`);
  const t = tran.sweep!.values, v = tran.vectors.find((x) => /out/i.test(x.name))!.values;
  let worst = 0;
  for (let i = 0; i < t.length; i++) worst = Math.max(worst, Math.abs(v[i]! - (1 - Math.exp(-t[i]! / RC))));
  ctx.diagnostic(`transient: ${t.length} points to 5 ms, largest error against 1 − e^(−t/RC) ${worst.toExponential(2)} V`);
  assert.ok(worst < 1e-4, `largest error against 1 − e^(−t/RC): ${worst}`);

  const op = await runSpice(["* divider", "V1 in 0 DC 9", "R1 in out 3k", "R2 out 0 1.5k", ".op", ".end"].join("\n"));
  assert.ok(op.ok, `${op.error} ${op.log}`);
  const out = op.vectors.find((x) => /^v?\(?out\)?$/i.test(x.name))!.values[0]!;
  ctx.diagnostic(`operating point: V(out) = ${out} V, closed form 3 V`);
  assert.ok(Math.abs(out - 3) < 1e-6, `V(out) = ${out}, want 3`);
});
