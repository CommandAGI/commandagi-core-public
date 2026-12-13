// THE LOCAL HOST'S STATELESS DOOR, BODY BY BODY (docs/local-platform.md § body by body): the host's transport to this
// computer's 3D service (packages/runtime/local-host/threed.mjs `threeDTransport`, `lines`) passes each line of an
// observe asked `delivery: "chunks"` on as it arrives, and the page's client (packages/appkit/workbench/backend.js
// `observeLines`) makes the whole answer of them, each body given to the editor first. The real service and kernel.
//
//   cd packages/applets/3d-design/eval && npx tsx --test scripts/door-stream.test.ts
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { serializeDocument } from "@commandagi/3d-core/io";
import { threeDTransport } from "../../../../runtime/local-host/threed.mjs";
import { observeLines } from "../../../../appkit/workbench/backend.js";
import { branches } from "./bench-docs.js";
import { startService } from "./service-child.js";

const WHERE = new Set(["rebuildMs", "featureMs", "bodyMs", "meshMs", "ran", "reused", "cached"]);
const bytesOf = (a: unknown) => JSON.stringify(a, (k, v) => (WHERE.has(k) ? undefined : v));

test("the host's door passes each body on as the service makes it final, and the page's client makes the whole answer", { timeout: 240000 }, async () => {
  const token = randomBytes(16).toString("hex");
  const service = await startService(token);
  try {
    const text = serializeDocument(branches(6, { join: false }));
    const doc = { id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") };
    const send = threeDTransport({ ensure: async () => ({ url: service.url, token }) } as never, fetch as never) as unknown as (route: string, request: unknown, o: { lines: (l: string) => void }) => Promise<{ status: number; body: unknown }>;
    const got: { line: string; at: number }[] = [];
    const t0 = performance.now();
    const out = await send("/v1/observe", { inputs: { doc }, params: { digest: "d", delivery: "chunks" } }, { lines: (line) => got.push({ line, at: performance.now() - t0 }) });
    assert.deepEqual(out, { status: 200, body: { streamed: true } });
    const end = got.at(-1)!;
    assert.match(end.line, /"kind":"end"/);
    const bodies = got.filter((g) => g.line.includes('"kind":"body"'));
    assert.equal(bodies.length, 6);
    assert.ok(bodies[0]!.at < end.at * 0.6, `the first body at ${bodies[0]!.at.toFixed(0)} ms, the end at ${end.at.toFixed(0)} ms`);
    // The page's client: the lines as the host writes them, each body to the editor, the whole answer at the end.
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (const g of got) c.enqueue(new TextEncoder().encode(`${g.line}\n`)); c.close(); } });
    const drawn: string[] = [];
    const answer = (await observeLines(stream, (c: { body: { id: string } }) => drawn.push(c.body.id))) as { result: unknown; ran: { place: string } };
    assert.equal(drawn.length, 6);
    assert.equal(answer.ran.place, "local");
    const whole = await (await fetch(`${service.url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ inputs: { doc }, params: { digest: "d" } }) })).json();
    assert.equal(bytesOf(answer.result), bytesOf((whole as { result: unknown }).result));
  } finally {
    await service.stop();
  }
});
