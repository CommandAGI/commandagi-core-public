/**
 * A BROWSER PAIRS AS A DEVICE, end to end: the pairing link a real local host makes, its code presented by the
 * extension's own `presentCode`, the device credential that comes back, and the extension's own `buildBrowserHost`
 * going live with it — its screen, the page's structure and a frame reaching the platform. The local host is the real
 * one (`startServer`); the platform is the in-process relay fake the relay tests use (it speaks the API worker's
 * embodiment-threads, connect-embodiment and runtime socket); Chrome is the only thing faked here, at its edge
 * (`chrome.debugger`, `fakes.ts`). Authority is checked with an agent key on the same routes: pairing hands out none.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// @ts-expect-error plain JS module of the local host
import { startServer } from "../../../../packages/runtime/local-host/server.mjs";
// @ts-expect-error plain JS module of the local host
import { credentialsPath, grantsPath, issueCredential, readGrants, verifyCredential } from "../../../../packages/runtime/local-host/grants.mjs";
// @ts-expect-error plain JS module of the local host
import { clientSocketUrl } from "../../../../packages/runtime/local-host/relay-platform.mjs";
// @ts-expect-error plain JS test fixture: the platform's side of the relay
import { startFakeRelay } from "../../../../../tests/workbench/relay-fake.mjs";
import { fakePageTitle, fakeChrome, fakeDebugger, fakeStorage } from "./fakes.js";
import { buildBrowserHost } from "./host.js";
import { PAIRING_KEY, PairingError, deviceId, parseHandoff, presentCode, readStoredPairing } from "./pairing.js";
import { AttachmentSet } from "./session.js";
import { DebuggerTabSurface, ExtensionTabs } from "./tabs.js";

const until = async <T>(fn: () => T | Promise<T>, what: string, ms = 10_000): Promise<NonNullable<T>> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

interface LogEntry {
  from: string;
  embodimentId?: string;
  msg: { type?: string; status?: string; channels?: { channelId: string; kind?: string }[]; controls?: { channelId: string; actions?: string[] }[] };
}

test("a browser presents the host's pairing code, gets its own device credential, and goes live as a device with its channels", async () => {
  for (const k of ["COMMANDAGI_CONFIG_DIR", "COMMANDAGI_API_KEY", "COMMANDAGI_BASE_URL"]) delete process.env[k];
  const root = await mkdtemp(path.join(tmpdir(), "ext-pair-"));
  const user = path.join(root, ".commandagi");
  await mkdir(user, { recursive: true });
  process.env.COMMANDAGI_USER_DIR = user;
  const relay = await startFakeRelay();
  const accountKey: string = relay.keys[0];
  await writeFile(path.join(user, "host.json"), JSON.stringify({ embodimentName: "shop", apiKey: accountKey, baseUrl: relay.origin }));
  const host = await startServer({ port: 0, dirs: { user }, home: root, cloudUrl: "", relay: { log: () => {} } });
  let client: ReturnType<typeof buildBrowserHost> | null = null;
  try {
    const page = /name="commandagi-window" content="([0-9a-f]+)"/.exec(await (await fetch(host.url)).text())![1]!;
    const offer = async (): Promise<string> => {
      const r = await fetch(`${host.url}/network/offer`, { method: "POST", headers: { "x-commandagi-window": page, "content-type": "application/json" }, body: "{}" });
      assert.equal(r.status, 200);
      return ((await r.json()) as { link: string }).link;
    };
    const pairDevice = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${host.url}/network/pair-device`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

    // An agent key opens no pairing: making an offer is the person's act at the page.
    const agentKey: string = await issueCredential(credentialsPath(user), { principal: "agent:claude", issuedBy: relay.account });
    const asAgent = await fetch(`${host.url}/network/offer`, { method: "POST", headers: { authorization: `Bearer ${agentKey}`, "content-type": "application/json" }, body: "{}" });
    assert.equal(asAgent.status, 401, "an agent key is not the page");
    const grantsBefore = await readGrants(grantsPath(user));

    // The link the host's devices app makes, read by the extension. With no cloud origin it points at the host itself.
    const link = await offer();
    const handoff = parseHandoff(link);
    assert.equal(handoff.door, host.url, "the door is the host that made the link");
    const code = handoff.code;

    // A web page cannot present it, and an agent's key is no substitute for the code.
    assert.equal((await pairDevice({ code, name: "x" }, { origin: "https://evil.example" })).status, 403);
    const keyOnly = await pairDevice({ code: "z".repeat(43), name: "x" }, { authorization: `Bearer ${agentKey}` });
    assert.equal(keyOnly.status, 403);
    assert.match(((await keyOnly.json()) as { error: string }).error, /not one of this host's open offers/);

    // The extension presents the code (an agent key riding along changes nothing) and keeps what comes back.
    const storage = fakeStorage();
    const hwid = await deviceId(storage);
    const courier: typeof fetch = (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), authorization: `Bearer ${agentKey}`, origin: "chrome-extension://abcdefghijklmnop" } });
    const pairing = await presentCode({ handoff, name: "Chrome on Linux", kind: "desktop", client: "chrome", hwid, fetchImpl: courier });
    await storage.set({ [PAIRING_KEY]: pairing });
    assert.equal(pairing.hostName, "shop");
    assert.equal(pairing.device.kind, "desktop");
    assert.equal(pairing.connect.embodimentId, pairing.device.id);
    const kept = JSON.stringify(storage.bag);
    assert.ok(!kept.includes(code), "the code is presented, never kept");
    assert.ok(!kept.includes(accountKey), "the device never sees the account key");
    assert.notEqual(pairing.connect.token, accountKey, "the device credential is its own");
    assert.deepEqual(readStoredPairing(storage.bag[PAIRING_KEY]), pairing, "what is stored reads back");

    // The code was one use.
    await assert.rejects(
      presentCode({ handoff, name: "again", kind: "desktop", hwid }),
      (e: unknown) => e instanceof PairingError && /refused the pairing/.test(e.message) && !e.message.includes(code),
    );

    // The device is a machine of the host's account — not a host, and the pairing is recorded on the host.
    const machine = relay.embodiments.get(pairing.device.id);
    assert.deepEqual([machine?.name, machine?.kind, machine?.hostId, machine?.client], ["Chrome on Linux", "desktop", null, "chrome"], "a Chrome client, so the account's hosts list says so");
    const state = (await (await fetch(`${host.url}/network/state`, { headers: { "x-commandagi-window": page } })).json()) as { devices: { id: string; name: string; kind: string }[]; peers: unknown[] };
    assert.deepEqual(state.devices.map((d) => [d.id, d.name, d.kind]), [[pairing.device.id, "Chrome on Linux", "desktop"]]);
    assert.deepEqual(state.peers, [], "a device is not a paired host");
    const hostJson = await readFile(path.join(user, "host.json"), "utf8");
    assert.ok(!hostJson.includes(pairing.connect.token), "the host keeps no device credential");

    // Pairing granted nothing: no grant, no principal credential, and the agent holds what it held.
    assert.deepEqual(await readGrants(grantsPath(user)), grantsBefore);
    await assert.rejects(verifyCredential(credentialsPath(user), pairing.connect.token), /not a principal credential/);

    // The extension's machine, bound with the credential, over a tab Chrome would hand it (faked at chrome.debugger).
    const dbg = fakeDebugger();
    dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } });
    dbg.answers.set("Page.captureScreenshot", { data: Buffer.from("jpeg").toString("base64") });
    const tab = new DebuggerTabSurface(dbg, 7, { title: "Example", url: "https://example.com/" });
    // Every tab of the browser, through the tab manager: two pages, the person looking at the second, and a settings page
    // Chrome lets no extension drive.
    const browser = fakeChrome([
      { id: 11, url: "https://mail.example/inbox", title: "Inbox" },
      { id: 12, url: "https://bank.example/accounts", title: "Accounts", active: true },
      { id: 13, url: "chrome://settings", title: "Settings" },
    ]);
    browser.debugger.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } });
    client = buildBrowserHost({ connect: pairing.connect, name: pairing.device.name, resolveTab: async () => tab, tabs: new ExtensionTabs(browser, new AttachmentSet(browser)), clockEpoch: "epoch-under-test" });
    await client.start();
    const log = relay.log as LogEntry[];
    const runtime = (type: string) => log.filter((e) => e.from === "runtime" && e.embodimentId === pairing.device.id && e.msg.type === type).map((e) => e.msg);
    await until(() => runtime("status").some((m) => m.status === "live"), "the browser live on its thread");
    const channels = await until(() => runtime("channels").at(-1)?.channels, "its channels");
    assert.deepEqual(channels.map((c) => [c.channelId, c.kind]).filter(([id]) => id === "screen"), [["screen", "screen"]], "the tab's screen");
    const controls = await until(() => runtime("controls").at(-1)?.controls, "its controls");
    assert.deepEqual(controls.find((c) => c.channelId === "tabs")?.actions, ["list_tabs", "stream_tab", "open_tab"], "the browser's tab manager");
    assert.ok(controls.some((c) => c.channelId === "screen" && c.actions?.includes("capture_structure")), "the page, read as structure");
    await until(() => runtime("frame").length > 0, "a frame of the tab");
    assert.ok(dbg.calls.some((c) => c.method === "Page.captureScreenshot"), "the frame came from the tab");
    assert.equal(relay.embodiments.get(pairing.device.id)?.lastFrameAt !== null, true, "the account sees it live");

    // The account's hosts say it is a Chrome client, live: what the capabilities lists read as the Chrome host.
    const hosts = (await (await fetch(`${relay.origin}/v1/accounts/me/hosts`, { headers: { authorization: `Bearer ${accountKey}` } })).json()) as { hosts: { id: string; client?: string; link: string }[] };
    assert.deepEqual(hosts.hosts.filter((h) => h.id === pairing.device.id).map((h) => [h.client, h.link]), [["chrome", "live"]]);

    // An owner of the thread (a person or an agent with the account's key) lists the tabs and opens one, through the relay.
    const thread = relay.embodiments.get(pairing.device.id)!.thread as string;
    const owner = new WebSocket(clientSocketUrl(relay.origin, thread, accountKey));
    const answers = new Map<string, { ok: boolean; answer?: unknown; error?: string }>();
    owner.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { t?: string; requestId?: string; result?: { ok: boolean; answer?: unknown } };
      if (m.t === "action_result" && m.requestId) answers.set(m.requestId, m.result!);
    });
    await new Promise((r) => owner.addEventListener("open", r, { once: true }));
    const ask = async (requestId: string, action: string, payload: Record<string, unknown> = {}) => {
      owner.send(JSON.stringify({ t: "control", embodimentId: pairing.device.id, action, payload, requestId }));
      return until(() => answers.get(requestId), `the answer to ${action}`);
    };
    try {
      const listed = await ask("r1", "list_tabs");
      assert.deepEqual(listed.answer, {
        tabs: [
          { id: "11", title: "Inbox", url: "https://mail.example/inbox", active: false },
          { id: "12", title: "Accounts", url: "https://bank.example/accounts", active: true },
        ],
      }, "every tab Chrome lets it drive, and the one the person is looking at");
      const opened = await ask("r2", "open_tab", { url: "https://shop.example/cart" });
      assert.equal(opened.ok, true);
      // The answer waits for the page: it says the tab's title, which a thread's step names the tab by (docs/agent-clis.md
      // § tools on a unit), and the tab's channel is announced under it.
      assert.deepEqual(opened.answer, { channelId: "tab:4", transport: "extension", title: fakePageTitle("https://shop.example/cart"), url: "https://shop.example/cart" }, "the new tab, loaded and streamed as its own channel");
      const announced = await until(() => (runtime("channels").at(-1)?.channels as { channelId: string; label?: string }[] | undefined)?.find((c) => c.channelId === "tab:4"), "the new tab's channel");
      assert.equal(announced.label, `Tab · ${fakePageTitle("https://shop.example/cart")}`, "the channel is labelled with the page's title, not its url");
      assert.equal(browser.tabs.tabs.at(-1)?.url, "https://shop.example/cart");
      assert.ok(browser.debugger.attached.includes(4), "the new tab is attached, to be driven");
      const relisted = await ask("r3", "list_tabs");
      assert.equal((relisted.answer as { tabs: { id: string; channelId?: string }[] }).tabs.find((t) => t.id === "4")?.channelId, "tab:4");
      assert.equal((await ask("r4", "open_tab", { url: "file:///etc/passwd" })).ok, false, "only a web page opens");
    } finally {
      owner.close();
    }
  } finally {
    client?.stop();
    await host.close();
    await relay.close();
  }
});
