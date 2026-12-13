import test from "node:test";
import assert from "node:assert/strict";
import type { CheckReport } from "@commandagi/3d-core/design-checks";
import type { RollUp } from "@commandagi/world/logistics.js";
import { withNamedDesigns } from "./named-designs";

/** A design whose one item names another design (`qty` 2), with the cost check judged again on the completed roll-up. */
const report = (): CheckReport =>
  ({
    declared: true,
    checks: [{ id: "cost", kind: "cost", status: "warned", findings: 1, limits: [] }],
    findings: [{ check: "cost", kind: "cost", rule: "no-price", severity: "warning", message: "Board is the design b.pcb.tsx: its price is its own roll-up, which a check that reads files adds" }],
    errors: 0,
    warnings: 1,
    suppressed: 0,
    problems: 0,
    accepts: [],
    logistics: {
      lines: [{ id: "A", name: "A", qty: 1, make: false, leadTimeDays: null, unitPrice: { 1: 1 } }],
      quantities: [{ quantity: 1, currency: "USD", parts: 1, process: 0, assembly: 0, inspection: 0, total: 1, unpriced: [] }],
      criticalPath: { leadTimeDays: null, line: null, unknown: [] },
      pending: [{ id: "pcb", name: "Board", qty: 2, ref: "b.pcb.tsx" }],
      cost: { check: "cost", options: { quantities: [1] } },
    },
  }) as unknown as CheckReport;

/** The board the host prices: two boards at 4 USD each. */
const sub: RollUp = { lines: [], quantities: [{ quantity: 2, currency: "USD", parts: 4, process: 0, assembly: 0, inspection: 0, total: 4, unpriced: [] }], criticalPath: { leadTimeDays: 12, line: "board", unknown: [] } };
const signal = new AbortController().signal;

test("the page asks the host for each line its items name, at the quantities its own roll-up needs, and completes it", async () => {
  const asked: unknown[] = [];
  const done = await withNamedDesigns(report(), { designRollups: async (items) => { asked.push(...items); return [{ path: "b.pcb.tsx", rollup: sub, problems: 0 }]; } }, signal);
  // The item's qty (2) × the product quantity (1): the board's own roll-up at 2, never at 1.
  assert.deepEqual(asked, [{ ref: "b.pcb.tsx", quantities: [2] }]);
  const row = done.logistics!.quantities[0]!;
  assert.deepEqual([row.parts, row.total, done.logistics?.pending, done.findings], [9, 9, undefined, []]);
  assert.deepEqual(done.checks.map((c) => `${c.id} ${c.status}`), ["cost passed"]);
});

test("a line the host cannot price stays pending, and a host with no route or no answer leaves the report as it is", async () => {
  const failed = await withNamedDesigns(report(), { designRollups: async () => { throw Error("no such host"); } }, signal);
  assert.deepEqual([failed.logistics?.pending, failed.findings.length, failed.warnings], [report().logistics?.pending, 1, 1]);
  const unread = await withNamedDesigns(report(), { designRollups: async () => [{ path: "b.pcb.tsx", error: "b.pcb.tsx declares no cost check" }] }, signal);
  assert.deepEqual([unread.logistics?.pending, unread.logistics!.quantities[0]!.parts, unread.warnings], [report().logistics?.pending, 1, 1]);
  const noRoute = await withNamedDesigns(report(), {}, signal);
  assert.deepEqual(noRoute, report());
});
