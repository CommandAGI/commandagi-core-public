/**
 * A browser signs in to CommandAGI itself, with no desktop app (`sign-in.ts`, docs/devices.md § a browser as a device),
 * against the api worker's deployed bundle under workerd: its D1 with the real migrations, its Durable Objects, its
 * OAuth server (scripts/workbench/local-platform.mjs). Chrome is faked at two edges only: `chrome.identity`, whose
 * window does what the consent page does when the person approves (`POST /oauth/authorize` in the person's session),
 * and `chrome.debugger` for the tab. Nothing of ours is faked.
 *
 *   1. the extension's id, fixed by the manifest's key, is the one redirect the platform's client allows;
 *   2. sign-in: the consent window asks for `attachWorld` alone, with PKCE; the browser becomes a Chrome machine of
 *      the account and goes live with its binding;
 *   3. the credential is narrow: its key reaches only the browser's registration routes;
 *   4. renewal and a second sign-in are the same machine, listed once;
 *   5. a refused, closed or crossed sign-in says so; signing out ends the grant, and renewal then asks for a sign-in.
 *
 * Run: cd deployments/clients/chrome-extension && node --import tsx --test src/sign-in-platform.test.ts   (starts its own
 * worker: about 2 minutes)
 */
import assert from "node:assert/strict";
import { createHash, createHmac, createPublicKey } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// @ts-expect-error plain JS module of the local platform's launcher
import { startCheckoutPlatform } from "../../../../../scripts/workbench/local-platform.mjs";
import { fakeDebugger, fakeIdentity } from "./fakes.js";
import { buildBrowserHost } from "./host.js";
import { CLIENT_ID, SCOPE, SignInError, renew, signIn, signOut } from "./sign-in.js";
import { DebuggerTabSurface } from "./tabs.js";

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const PERSON = "u_local";
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
/** A session token of the person, as the web app's server signs it for the consent page's action. */
const session = (secret: string) => {
  const payload = b64url(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600, userId: PERSON, scope: "web" }));
  return `${payload}.${b64url(createHmac("sha256", secret).update(payload).digest())}`;
};
const until = async <T>(fn: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> => {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

test("the extension's id is the one redirect the platform's client for it allows", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "core/deployments/clients/chrome-extension/public/manifest.json"), "utf8")) as { key: string; permissions: string[] };
  const der = createPublicKey({ key: Buffer.from(manifest.key, "base64"), format: "der", type: "spki" }).export({ type: "spki", format: "der" });
  // Chrome's rule: the first 128 bits of the key's SHA-256, each hex digit read as a letter a–p.
  const id = [...createHash("sha256").update(der).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  const migration = await readFile(path.join(root, "packages/domain/db/migrations/0816_the_chrome_extension_signs_in_to_register_its_browser.sql"), "utf8");
  assert.ok(migration.includes(`'["https://${id}.chromiumapp.org/"]'`), `the client's redirect is https://${id}.chromiumapp.org/`);
  assert.equal(fakeIdentity().getRedirectURL(), `https://${id}.chromiumapp.org/`, "the fake answers what Chrome would");
  // The store's listing has the store's own id (store/SUBMIT.md): its address is allowed too.
  const store = await readFile(path.join(root, "packages/domain/db/migrations/0817_the_chrome_web_store_install_signs_in_too.sql"), "utf8");
  assert.ok(store.includes(`https://${id}.chromiumapp.org/","https://nhhldapenlloiooabmhiigbogcjjapoa.chromiumapp.org/`), "both ids, the unpacked one first");
  assert.ok(manifest.permissions.includes("identity"));
});

test("a browser signs in itself and is a Chrome machine of the account: narrow, renewed on the same machine, signed out", { timeout: 600_000 }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "ext-sign-in-"));
  const outbound: string[] = [];
  // Every route answers here (no cloud behind the gate), and nothing leaves the machine.
  // wrangler's local option resolver requires a dummy connection string whenever wrangler.toml declares [[hyperdrive]],
  // even though the local platform uses D1 (DB_BACKEND unset). Set one only if the caller didn't, and restore on exit.
  const prevHyperdrive = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??= "postgres://local:local@127.0.0.1:5432/local";
  const p = await startCheckoutPlatform({
    dir: path.join(scratch, "platform"),
    cloud: "",
    vars: { CLOUD_API_ORIGIN: "" },
    outbound: (r: Request) => (outbound.push(new URL(r.url).host), new Response("the network is off", { status: 503 })),
  });
  let client: ReturnType<typeof buildBrowserHost> | null = null;
  try {
    const platform = { web: "https://consent.example", api: p.base as string };
    const asked: URLSearchParams[] = [];
    /** The consent window: the person approves (or not) in their own session, as the web consent page's action does. */
    const consent = (answer: "approve" | "deny" | "cross") =>
      fakeIdentity(async (url) => {
        const q = new URL(url).searchParams;
        asked.push(q);
        const back = new URL(q.get("redirect_uri")!);
        if (answer === "deny") return `${back}?error=access_denied&state=${q.get("state")}`;
        const r = await fetch(`${platform.api}/oauth/authorize`, {
          method: "POST",
          headers: { authorization: `Bearer ${session(p.serviceSecret)}`, "content-type": "application/json" },
          body: JSON.stringify({ clientId: q.get("client_id"), redirectUri: q.get("redirect_uri"), scope: q.get("scope"), codeChallenge: q.get("code_challenge"), codeChallengeMethod: q.get("code_challenge_method") }),
        });
        const minted = (await r.json()) as { code?: string; iss?: string; error?: string };
        assert.equal(r.status, 200, JSON.stringify(minted));
        back.searchParams.set("code", minted.code!);
        back.searchParams.set("state", answer === "cross" ? "another-request" : q.get("state")!);
        back.searchParams.set("iss", minted.iss!);
        return back.toString();
      });
    const hosts = async () => {
      const r = await fetch(`${platform.api}/accounts/me/hosts`, { headers: { authorization: `Bearer ${p.key}` } });
      return ((await r.json()) as { hosts: { id: string; client?: string; link: string }[] }).hosts.filter((h) => h.client === "chrome");
    };
    const hwid = "install-0123456789abcdef";

    // 2. Sign in: the window asks for the one action, with PKCE; the browser is a Chrome machine with its own binding.
    const pairing = await signIn({ platform, identity: consent("approve"), name: "Chrome on Linux", hwid });
    const q = asked.at(-1)!;
    assert.deepEqual([q.get("client_id"), q.get("scope"), q.get("code_challenge_method"), q.get("response_type")], [CLIENT_ID, SCOPE, "S256", "code"]);
    assert.ok((q.get("code_challenge") ?? "").length >= 43, "a PKCE challenge");
    assert.equal(pairing.device.kind, "desktop");
    assert.equal(pairing.connect.embodimentId, pairing.device.id);
    assert.equal(pairing.hostName, "consent.example", "the popup names where it signed in");
    assert.ok(pairing.account?.refreshToken, "it keeps the grant's refresh token");
    assert.ok(!JSON.stringify(pairing).includes("cagi_"), "and no account key");

    const dbg = fakeDebugger();
    dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } });
    dbg.answers.set("Page.captureScreenshot", { data: Buffer.from("jpeg").toString("base64") });
    const tab = new DebuggerTabSurface(dbg, 7, { title: "Example", url: "https://example.com/" });
    client = buildBrowserHost({ connect: pairing.connect, name: pairing.device.name, resolveTab: async () => tab, clockEpoch: "epoch-under-test" });
    await client.start();
    const listed = await until(async () => (await hosts()).find((h) => h.id === pairing.device.id && h.link === "live"), "the browser live on the account");
    assert.equal(listed.client, "chrome", "the account's hosts say it is a Chrome client: the capabilities list's Chrome host");
    assert.ok(dbg.calls.some((c) => c.method === "Page.captureScreenshot"), "its frames come from the tab");
    client.stop();
    client = null;

    // 3. Narrow: the grant's key reaches the browser's registration routes and nothing else of the account.
    const token = async (form: Record<string, string>) => {
      const r = await fetch(`${platform.api}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: CLIENT_ID, ...form }).toString() });
      return { status: r.status, body: (await r.json()) as Record<string, string> };
    };
    const refreshed = await token({ grant_type: "refresh_token", refresh_token: pairing.account!.refreshToken });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.scope, SCOPE);
    const as = (method: string, route: string, body?: unknown) =>
      fetch(`${platform.api}${route}`, { method, headers: { authorization: `Bearer ${refreshed.body.access_token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal((await as("GET", "/me")).status, 401, "the account itself is out of reach");
    assert.equal((await as("GET", "/accounts/me/files/")).status, 401, "so are its files");
    assert.equal((await as("POST", "/embodiment-threads", { title: "x", client: "chrome", hwid })).status, 200, "its own thread is in reach");
    const narrow = { ...pairing, account: { ...pairing.account!, refreshToken: refreshed.body.refresh_token! } };

    // 4. Renewal, and a second sign-in, are the same machine: listed once.
    // signEmbodimentToken encodes `exp` at 1-second resolution with no nonce, so wait for the next Unix second
    // before renewing; otherwise a fast local run receives the identical token string.
    const issuedAtSec = Math.floor(Date.now() / 1000);
    while (Math.floor(Date.now() / 1000) <= issuedAtSec) await new Promise((r) => setTimeout(r, 50));
    const renewed = await renew(narrow, { hwid });
    assert.equal(renewed.device.id, pairing.device.id, "renewal keeps the machine");
    assert.notEqual(renewed.connect.token, pairing.connect.token, "with a new binding");
    assert.notEqual(renewed.account!.refreshToken, narrow.account!.refreshToken, "and the refresh token rotated");
    const again = await signIn({ platform, identity: consent("approve"), name: "Chrome on Linux", hwid });
    assert.equal(again.device.id, pairing.device.id, "signing in again lands on the machine it was");
    assert.deepEqual((await hosts()).map((h) => h.id), [pairing.device.id], "the account lists the browser once");
    const other = await signIn({ platform, identity: consent("approve"), name: "Chrome on Linux", hwid: "install-fedcba9876543210" });
    assert.notEqual(other.device.id, pairing.device.id, "another install is another machine");

    // 5. A refused, closed or crossed sign-in says so and changes nothing.
    await assert.rejects(signIn({ platform, identity: consent("deny"), name: "x", hwid }), (e: unknown) => e instanceof SignInError && /did not approve/.test((e as Error).message));
    await assert.rejects(signIn({ platform, identity: fakeIdentity(async () => { throw new Error("The user did not approve access."); }), name: "x", hwid }), (e: unknown) => e instanceof SignInError && /closed/.test((e as Error).message));
    await assert.rejects(signIn({ platform, identity: consent("cross"), name: "x", hwid }), (e: unknown) => e instanceof SignInError && /not for this request/.test((e as Error).message));

    // Signing out ends the grant: its refresh token no longer renews, and the extension asks for a sign-in.
    await signOut(renewed);
    await assert.rejects(renew(renewed, { hwid }), (e: unknown) => e instanceof SignInError && /ended/.test((e as Error).message));
    await signOut(again);
    await signOut(other);
    assert.deepEqual(outbound.filter((h) => !h.endsWith(".invalid")), [], "nothing left the machine");
  } finally {
    client?.stop();
    await p.stop();
    if (prevHyperdrive === undefined) delete process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
    else process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = prevHyperdrive;
    await rm(scratch, { recursive: true, force: true });
  }
});
