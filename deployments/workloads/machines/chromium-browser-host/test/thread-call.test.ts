/**
 * THE HOSTED BROWSER SAYS A MEMBER'S CALL BACK (docs/agent-clis.md § what a thread shows). This host's own process
 * (src/main.mjs, a real headless Chromium under Playwright) connects to the api worker's runtime door (`/rt/run/<thread>`
 * with its embodiment token) and through it to the real thread object; Ada's turn clicks its tab. The host says the call
 * back as it starts the click (`actuator { action, call, running: true }`), and its `action_result` settles the line.
 *
 * The thread side is the api worker's (api-worker/src/test-support/member-thread.ts: its fakes stand only at the model
 * provider's API, the Workers socket pair and the Durable Object runtime). Between the process and the worker stands a
 * WebSocket server on this machine that hands each upgrade to the worker's app, as Cloudflare's edge does.
 *
 * Needs this folder's own dependencies and Playwright's Chromium (a workload installs its own, pnpm-workspace.yaml):
 *   npm ci && npx playwright install chromium-headless-shell
 * Run:  npm run test:thread
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { skipStepSettle } from "../../../../platform/cloudflare/api-worker/src/test-support/step-settle";
import { invokeControl, memberThread, type FakeSocket } from "../../../../platform/cloudflare/api-worker/src/test-support/member-thread";
import { aCallRunsThenSettles, hostSocket, script } from "../../../../platform/cloudflare/api-worker/src/test-support/host-call";
import { rtRoutes } from "../../../../platform/cloudflare/api-worker/src/routes/rt";
import { signServiceToken } from "../../../../platform/cloudflare/api-worker/src/auth";
import * as Threads from "../../../../platform/cloudflare/api-worker/src/data/threads";

skipStepSettle();

const THREAD = "th_hosted_browser";
const DEVICE_TOKEN_SECRET = "d".repeat(40);
const PAGE = `data:text/html,${encodeURIComponent(
  `<button style="position:fixed;left:0;top:0;width:400px;height:200px" onclick="document.title='pressed'">Press</button>`,
)}`;

test("the hosted browser's process says a member's call back as it starts it, and its answer settles the line", { timeout: 180_000 }, async (t) => {
  let embodimentId = "";
  const h = await memberThread(t, {
    thread: THREAD,
    steps: script(() => invokeControl(embodimentId, "tab", "click", { x: 100, y: 100 })),
    bindings: { DEVICE_TOKEN_SECRET },
    routes: [rtRoutes],
  });

  // The browser the thread launched (the /services route's container path, whose pool this process stands in for),
  // attached as a launch attaches it: placed as a unit of the account's machines world.
  const added = await Threads.addService(h.db, { threadId: THREAD, ownerScope: `user:${h.owner}`, ownerId: h.owner, snapshotId: "service/gcp-chromium-browser", inputs: [] });
  embodimentId = added.embodimentId;
  await h.call("POST", `/threads/${THREAD}/attach-embodiment`, { embodimentId });
  const token = await signServiceToken(DEVICE_TOKEN_SECRET, { userId: h.owner, scope: `embodiment:${embodimentId}`, exp: Math.floor(Date.now() / 1000) + 3600 });

  // The edge: each upgrade goes to the worker's app; the socket it answers with is relayed to the process.
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  const relays: Array<{ process: WebSocket; worker: FakeSocket }> = [];
  server.on("upgrade", async (request, socket, head) => {
    const res = await h.app.request(`https://api.test${request.url}`, { headers: { Upgrade: "websocket" } }, h.env, h.ctx);
    const worker = (res as unknown as { webSocket?: FakeSocket }).webSocket;
    if (res.status !== 101 || !worker) {
      socket.end(`HTTP/1.1 ${res.status} refused\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      relays.push({ process: ws, worker });
      ws.on("message", (data) => worker.readyState === 1 && worker.send(String(data)));
      worker.addEventListener("message", (e) => ws.readyState === ws.OPEN && ws.send(String((e as MessageEvent).data)));
      ws.on("close", () => worker.close(1000, "host closed"));
      worker.addEventListener("close", () => ws.close());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };

  const host: ChildProcess = spawn(process.execPath, [fileURLToPath(new URL("../src/main.mjs", import.meta.url))], {
    env: {
      ...process.env,
      // As the provisioner gives it (vm-provisioner/poller.mjs): the run, and the embodiment this host serves.
      COMMANDAGI_CONTROL_URL: `http://127.0.0.1:${port}/rt/run/${THREAD}?embodiment=${embodimentId}`,
      COMMANDAGI_TOKEN: token,
      COMMANDAGI_EMBODIMENT_ID: embodimentId,
      COMMANDAGI_START_URL: PAGE,
    },
    stdio: ["ignore", "inherit", "inherit"],
    // Its own process group: the stop below reaches the Chromium it started too.
    detached: true,
  });
  t.after(async () => {
    // Playwright takes SIGTERM to close its browser and leaves the process running: the group is killed after a grace.
    const exited = new Promise((resolve) => (host.exitCode !== null || host.signalCode !== null ? resolve(null) : host.once("exit", resolve)));
    const signal = (s: NodeJS.Signals) => {
      try {
        process.kill(-host.pid!, s);
      } catch {
        /* the group is gone */
      }
    };
    signal("SIGTERM");
    const hard = setTimeout(() => signal("SIGKILL"), 3000);
    await exited;
    clearTimeout(hard);
    signal("SIGKILL");
    for (const r of relays) r.process.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const socket = await hostSocket(h, "click");
  await aCallRunsThenSettles(h, socket, embodimentId, "click");
});
