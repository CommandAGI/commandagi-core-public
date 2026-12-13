import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { runOptimization } from "@commandagi/app-3d-design/ui/model/targets/opt-run";
import { minimizePatternSearch, costOf } from "@commandagi/3d-core/targets/opt-graph";
import { getKernel } from "../src/kernel.js";
import { handleOptimize } from "../src/optimize-http.js";

function fixture() {
  const doc = addFeature(newDocument("Interruptible optimizer"), {
    id: "box",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [10, 20, 30],
    operation: "new",
  });
  doc.optimization = {
    params: [{ featureId: "box", field: "size.0", min: 5, max: 25 }],
    objectives: [
      {
        id: "volume",
        kind: "volume",
        target: 12345,
        comparator: "eq",
        weight: 1,
        tolerance: 0.000001,
      },
    ],
  };
  return doc;
}

async function watchNative() {
  const kernel = await getKernel();
  const persistent = kernel.occ.makeBox([0, 0, 0], [2, 3, 4]);
  const baseline = kernel.occ.shapeCount();
  const original = kernel.occ.withTemporaryShapes;
  let evaluations = 0;
  let made = 0;
  kernel.occ.withTemporaryShapes = function (operation) {
    return original.call(this, () => {
      const before = kernel.occ.shapeCount();
      const result = operation();
      evaluations++;
      made += kernel.occ.shapeCount() - before;
      return result;
    });
  };
  return {
    kernel,
    count: () => evaluations,
    verify() {
      assert.equal(kernel.occ.shapeCount(), baseline, "every trial's shapes were released");
      assert.ok(Math.abs(kernel.occ.getVolume(persistent) - 24) < 1e-8);
      assert.ok(made > 0, "must measure actual native allocations");
    },
    restore() {
      kernel.occ.withTemporaryShapes = original;
      kernel.occ.freeShape(persistent);
    },
  };
}

test("task-yielding native optimization matches analytic box-volume search and releases native trials", async () => {
  const h = await watchNative();
  try {
    const doc = fixture();
    const expected = minimizePatternSearch(
      [10],
      [5],
      [25],
      (x) => costOf(doc.optimization!.objectives, [600 * x[0]!]),
      { maxEvaluations: 32 },
    );
    const actual = await runOptimization(doc, h.kernel, doc.optimization!, 32);
    assert.deepEqual(actual.values, expected.x);
    assert.equal(actual.evaluations, expected.evaluations);
    assert.ok(Math.abs(actual.residuals[0]!.achieved - 12345) < 30);
    assert.ok(actual.evaluations > 10);
    h.verify();
  } finally {
    h.restore();
  }
});

test("an ordinary timer interrupts native optimization before its budget, preserving prior bodies", async () => {
  const h = await watchNative();
  const controller = new AbortController();
  const reason = new Error("timer cancellation");
  const timer = setTimeout(() => controller.abort(reason), 10);
  try {
    const doc = fixture();
    await assert.rejects(
      runOptimization(doc, h.kernel, doc.optimization!, 120, controller.signal),
      (e) => e === reason,
    );
    assert.ok(h.count() > 0 && h.count() < 120, `actual trials ${h.count()}`);
    h.verify();
  } finally {
    clearTimeout(timer);
    h.restore();
  }
});

test("the production HTTP handler cancels on actual client socket close after upload and removes listeners", async () => {
  const h = await watchNative();
  const docText = serializeDocument(fixture());
  let handled!: Promise<void>;
  let serverReq!: IncomingMessage;
  let serverRes!: ServerResponse;
  const server = createServer((req, res) => {
    serverReq = req;
    serverRes = res;
    handled = handleOptimize(req, res, async (input) => {
      const chunks: Buffer[] = [];
      for await (const chunk of input) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    let responseReceived = false;
    const client = request(
      { host: "127.0.0.1", port, path: "/optimize", method: "POST" },
      (res) => {
        responseReceived = true;
        res.resume();
      },
    );
    client.on("error", () => {});
    client.end(JSON.stringify({ docText }));
    const deadline = Date.now() + 5000;
    while (h.count() === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 1));
    assert.ok(h.count() > 0, "must reach real native optimizer before disconnect");
    client.destroy();
    await handled;
    assert.equal(responseReceived, false);
    assert.ok(h.count() < 120, `disconnect must stop trials (${h.count()})`);
    assert.equal(serverReq.listenerCount("aborted"), 0);
    assert.equal(serverRes.listenerCount("close"), 0);
    h.verify();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    h.restore();
  }
});

test("pre-aborted native optimization allocates no shapes", async () => {
  const h = await watchNative();
  try {
    const controller = new AbortController();
    controller.abort();
    const doc = fixture();
    await assert.rejects(
      runOptimization(doc, h.kernel, doc.optimization!, 120, controller.signal),
      { name: "AbortError" },
    );
    assert.equal(h.count(), 0);
  } finally {
    h.restore();
  }
});

test("normal HTTP upload close does not cancel a successful optimization response", async () => {
  const h = await watchNative();
  const server = createServer((req, res) => {
    void handleOptimize(req, res, async (input) => {
      let body = "";
      for await (const chunk of input) body += chunk;
      return body;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/optimize`, {
      method: "POST",
      body: JSON.stringify({ docText: serializeDocument(fixture()) }),
    });
    assert.equal(response.status, 200);
    const output = (await response.json()) as { evaluations: number; docText: string };
    assert.ok(output.evaluations > 10);
    assert.equal(h.count(), output.evaluations + 1, "includes final measurement");
    assert.ok(output.docText.length > 0);
    h.verify();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    h.restore();
  }
});
