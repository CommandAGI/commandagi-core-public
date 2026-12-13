/**
 * The print-job → bounty binding (docs/architecture/economy/ORG_ACTUATORS.md §5): runPrintJobForBounty completes a print
 * (via the MockPrinter) and POSTs the canonical PrintDelivery to /bounties/:id/submit with the right Bearer and shape.
 * Machine drivers themselves are tested once, in the workbench suite (tests/workbench/*print*.test.mjs, protocols-*),
 * and their translation to PrinterControl in world-machine.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MockPrinter } from "./printer.js";
import { runPrintJobForBounty, submitPrintBounty, type PrintDelivery } from "./printjob.js";

test("runPrintJobForBounty: completing a print submits the backing bounty on the rail", async () => {
  // A fast-completing mock printer + a stub fetch that captures the /bounties/:id/submit call.
  const printer = new MockPrinter({ ticksToComplete: 2, tickMs: 5 });
  const calls: { url: string; auth?: string; body: { delivery: PrintDelivery } }[] = [];
  const stubFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, auth: headers.authorization, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ submitted: true, ok: true, band: "A", paid: 500 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const res = await runPrintJobForBounty(
    printer,
    { id: "print-77", gcode: "G28\nG1 X1", filename: "part.gcode", bountyId: "bounty-abc" },
    {
      baseUrl: "https://api.commandagi.com",
      token: "svc-token",
      pollMs: 5,
      fetchImpl: stubFetch,
      captureFrame: async () => ({ frameUrl: "data:image/jpeg;base64,AAAA", channelId: "cam" }),
    },
  );

  assert.equal(res.ok, true);
  assert.equal(res.delivery?.phase, "completed");
  assert.equal(res.delivery?.progressPct, 100);
  assert.equal(res.delivery?.verification?.channelId, "cam");
  // Exactly one submit, to the unified rail, with the Bearer token + the canonical delivery shape.
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.commandagi.com/v1/bounties/bounty-abc/submit");
  assert.equal(calls[0]!.auth, "Bearer svc-token");
  assert.equal(calls[0]!.body.delivery.jobId, "print-77");
  assert.equal(calls[0]!.body.delivery.printerType, "mock");
  printer.dispose();
});

test("runPrintJobForBounty: no bountyId → prints but does not submit", async () => {
  const printer = new MockPrinter({ ticksToComplete: 2, tickMs: 5 });
  let called = false;
  const stubFetch = (async (): Promise<Response> => {
    called = true;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const res = await runPrintJobForBounty(
    printer,
    { id: "bare", gcode: "G28" },
    {
      baseUrl: "https://api.commandagi.com",
      token: "t",
      pollMs: 5,
      fetchImpl: stubFetch,
    },
  );
  assert.equal(res.ok, true);
  assert.equal(called, false, "no submit without a bountyId");
  assert.equal(res.submit, undefined);
  printer.dispose();
});

test("submitPrintBounty: posts the delivery under { delivery } with Bearer auth", async () => {
  type Seen = { url: string; body: unknown; auth?: string };
  let seen: Seen | null = null;
  const stubFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen = {
      url: typeof input === "string" ? input : input.toString(),
      body: JSON.parse(String(init?.body ?? "{}")),
      auth: headers.authorization,
    };
    return new Response(JSON.stringify({ submitted: true, ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const delivery: PrintDelivery = {
    jobId: "j1",
    printerType: "octoprint-http",
    phase: "completed",
    progressPct: 100,
    startedAt: 1,
    completedAt: 2,
  };
  const r = await submitPrintBounty({
    baseUrl: "https://api.commandagi.com/",
    token: "tok",
    bountyId: "b1",
    delivery,
    fetchImpl: stubFetch,
  });
  assert.equal(r.ok, true);
  const s = seen as Seen | null;
  assert.ok(s);
  assert.equal(s!.url, "https://api.commandagi.com/v1/bounties/b1/submit");
  assert.equal(s!.auth, "Bearer tok");
  assert.deepEqual((s!.body as { delivery: PrintDelivery }).delivery, delivery);
});
