/** Exercise the assembled producer, real Chromium and its websocket consumer contract offline. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { WebSocketServer } from "ws";

const requests = [];
const server = createServer((req, res) => {
  requests.push(req.url);
  res.setHeader("content-type", "text/html");
  res.end(
    req.url === "/next"
      ? "<title>Next page</title><h1>Navigation reached</h1>"
      : `<title>Runtime selfcheck</title><style>input,button{display:block;width:200px;height:40px}</style>
      <input aria-label="message"><button onclick="document.querySelector('output').textContent=document.querySelector('input').value">Apply</button><output>Waiting</output>`,
  );
});
const sockets = new WebSocketServer({ server });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const messages = [];
let socket;
let log = "";
let sequence = 0;
const child = spawn(process.execPath, [new URL("./main.mjs", import.meta.url).pathname], {
  env: {
    ...process.env,
    COMMANDAGI_CONTROL_URL: `${base}/control`,
    COMMANDAGI_TOKEN: "isolated-selfcheck-token",
    COMMANDAGI_EMBODIMENT_ID: "selfcheck-browser",
    COMMANDAGI_START_URL: base,
  },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (chunk) => {
    log = (log + chunk).slice(-8000);
  });
sockets.on("connection", (ws, req) => {
  const url = new URL(req.url, base);
  assert.equal(url.searchParams.get("runtime"), "1");
  assert.equal(url.searchParams.get("role"), "agent");
  assert.equal(url.searchParams.get("token"), "isolated-selfcheck-token");
  socket = ws;
  ws.on("message", (raw) => messages.push(JSON.parse(String(raw))));
});
async function waitFor(predicate, label, timeout = 15000, start = 0) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = messages.slice(start).find(predicate);
    if (found) return found;
    if (child.exitCode !== null) throw new Error(`runtime exited ${child.exitCode}: ${log}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out: ${label}\n${log}`);
}
async function control(action, payload, channelId = "tab") {
  const requestId = `selfcheck-${++sequence}`;
  socket.send(JSON.stringify({ type: "control", requestId, channelId, action, payload }));
  return (await waitFor((m) => m.type === "action_result" && m.requestId === requestId, requestId))
    .result;
}
const dom = (m) =>
  m.type === "data" && m.format === "dom-v1"
    ? JSON.parse(Buffer.from(m.url.split(",")[1], "base64").toString())
    : null;
try {
  const declaration = await waitFor((m) => m.type === "controls", "control declaration");
  assert.equal(declaration.controls[0].channelId, "tab");
  assert.ok(declaration.controls[0].actions.includes("type"));
  const frame = await waitFor((m) => m.type === "frame", "real screenshot");
  const jpeg = Buffer.from(frame.url.split(",")[1], "base64");
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
  assert.ok(jpeg.length > 1000);
  assert.equal(frame.channelId, "tab");
  await waitFor((m) => dom(m)?.title === "Runtime selfcheck", "initial DOM");
  assert.equal((await control("click", { x: 40, y: 25 })).ok, true);
  assert.equal((await control("type", { text: "producer-consumer-verified" })).ok, true);
  assert.equal((await control("click", { x: 40, y: 70 })).ok, true);
  await waitFor(
    (m) => dom(m)?.text.includes("producer-consumer-verified"),
    "applied input and button DOM",
  );
  assert.equal((await control("exec", { command: `${base}/next` })).ok, true);
  await waitFor((m) => dom(m)?.title === "Next page", "real navigation DOM");
  let historyStart = messages.length;
  assert.equal((await control("exec", { command: "back" })).ok, true);
  await waitFor(
    (m) => dom(m)?.title === "Runtime selfcheck",
    "history back DOM",
    15000,
    historyStart,
  );
  historyStart = messages.length;
  assert.equal((await control("exec", { command: "forward" })).ok, true);
  await waitFor((m) => dom(m)?.title === "Next page", "history forward DOM", 15000, historyStart);
  const loadsBefore = requests.filter((path) => path === "/next").length;
  assert.equal((await control("exec", { command: "reload" })).ok, true);
  assert.ok(
    requests.filter((path) => path === "/next").length > loadsBefore,
    "reload reaches real HTTP consumer",
  );
  for (const [action, payload, channel] of [
    ["type", { text: "must-not-apply" }, "other-tab"],
    ["exec", { command: "touch /tmp/not-an-os" }, "tab"],
    ["click", { x: 1, y: 2, invented: true }, "tab"],
    ["undeclared", {}, "tab"],
    ["wait", null, "tab"],
    ["wait", [], "tab"],
    ["wait", { channelId: "other-tab" }, "tab"],
  ])
    assert.equal((await control(action, payload, channel)).ok, false);
  const refused = await control("exec", { command: "http://127.0.0.1:1/unavailable" });
  assert.equal(refused.ok, false, "navigation failure must not claim execution success");
  assert.ok(refused.error);
  console.log(
    `browser consumer selfcheck: real JPEG ${jpeg.length} bytes, DOM, click/type, navigation/history/reload, 8 refusals passed`,
  );
} finally {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* child already exited */
  }
  await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 2000))]);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    /* process group already gone */
  }
  for (const ws of sockets.clients) ws.terminate();
  await new Promise((resolve) => sockets.close(resolve));
  await new Promise((resolve) => server.close(resolve));
}
