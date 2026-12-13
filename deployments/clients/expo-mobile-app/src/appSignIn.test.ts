/**
 * A provider button in the web view's sign-in dialog, in the phone app: the page calls `window.commandagi.signInWith`
 * (the injected bridge), the app runs the provider in the system's auth session (the edge we cannot run here is
 * expo-web-browser, faked) and answers the page with the access token. The site's half (token → session) is
 * tests/workbench/browser_app_sign_in.py and api-worker src/routes/oauth-app-session.test.ts.
 */
import { createHash } from "node:crypto";
import vm from "node:vm";

jest.mock("expo-crypto", () => {
  const { createHash: ch, randomBytes } = require("node:crypto") as typeof import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    CryptoEncoding: { BASE64: "base64" },
    digestStringAsync: jest.fn(async (_a: string, data: string) => ch("sha256").update(data, "utf8").digest("base64")),
    getRandomBytes: jest.fn((n: number) => new Uint8Array(randomBytes(n))),
  };
});
const mockAuthSession = jest.fn();
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: (...a: unknown[]) => mockAuthSession(...a) }));
const mockKept: Record<string, string> = {};
jest.mock("./config", () => ({
  getRefreshToken: jest.fn(),
  getWebUrl: jest.fn(async () => "https://commandagi.com"),
  getBaseUrl: jest.fn(async () => "https://api.commandagi.com"),
  setApiKey: jest.fn(async (k: string) => void (mockKept.key = k)),
  setRefreshToken: jest.fn(async (t: string) => void (mockKept.refresh = t)),
}));

import { nativeBridgeJs, rpcTarget } from "./bridge";
import { REDIRECT_URI, runSignIn } from "./oauth";

/** The API's token endpoint: checks the PKCE pair like api-worker `verifyPkce`, then issues a key. */
function tokenEndpoint(challenges: Map<string, string>) {
  return jest.fn(async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    const ok =
      url === "https://api.commandagi.com/v1/oauth/token" &&
      body.redirect_uri === REDIRECT_URI &&
      challenges.get(body.code) === createHash("sha256").update(body.code_verifier).digest("base64url");
    return {
      ok,
      status: ok ? 200 : 400,
      json: async () => (ok ? { access_token: "cagi_app", refresh_token: "cagirefresh_app", token_type: "Bearer", expires_in: 1, scope: "operator" } : { error: "invalid_grant" }),
    };
  });
}

/** The auth session as the site drives it: log-in page → provider → authorize page → `commandagi://oauth?code&state`. */
function siteReturns(challenges: Map<string, string>, tamper?: (q: URLSearchParams) => void) {
  mockAuthSession.mockImplementation(async (start: string, redirect: string) => {
    const login = new URL(start);
    const authorize = new URL(login.searchParams.get("callbackUrl")!, login.origin);
    challenges.set("code_1", authorize.searchParams.get("code_challenge")!);
    const back = new URLSearchParams({ code: "code_1", state: authorize.searchParams.get("state")! });
    tamper?.(back);
    return { type: "success", url: `${redirect}?${back}` };
  });
}

beforeEach(() => {
  mockAuthSession.mockReset();
  for (const k of Object.keys(mockKept)) delete mockKept[k];
});

describe("a provider sign-in from the web view", () => {
  it("runs the provider in the auth session, returns to the app's scheme and keeps the token", async () => {
    const challenges = new Map<string, string>();
    siteReturns(challenges);
    global.fetch = tokenEndpoint(challenges) as unknown as typeof fetch;
    const tokens = await runSignIn("apple");
    const [start, redirect] = mockAuthSession.mock.calls[0];
    expect(new URL(start).pathname).toBe("/login");
    expect(new URL(start).searchParams.get("provider")).toBe("apple");
    expect(redirect).toBe("commandagi://oauth");
    expect(tokens?.access_token).toBe("cagi_app");
    expect(mockKept).toEqual({ key: "cagi_app", refresh: "cagirefresh_app" });
  });

  it("answers null when the person closes the auth session, and keeps nothing", async () => {
    mockAuthSession.mockResolvedValue({ type: "cancel" });
    await expect(runSignIn("google")).resolves.toBeNull();
    expect(mockKept).toEqual({});
  });

  it("refuses a return whose state is not the one it sent, and a refusal from the site", async () => {
    const challenges = new Map<string, string>();
    global.fetch = tokenEndpoint(challenges) as unknown as typeof fetch;
    siteReturns(challenges, (q) => q.set("state", "forged"));
    await expect(runSignIn("google")).rejects.toThrow(/state mismatch/);
    siteReturns(challenges, (q) => (q.delete("code"), q.set("error", "access_denied")));
    await expect(runSignIn("google")).rejects.toThrow("access_denied");
    expect(mockKept).toEqual({});
  });
});

describe("the injected bridge", () => {
  it("gives the page signInWith, which asks the app over RPC and resolves with the app's answer", async () => {
    const posted: string[] = [];
    const window: Record<string, any> = {
      ReactNativeWebView: { postMessage: (m: string) => posted.push(m) },
      dispatchEvent: () => true,
    };
    vm.runInNewContext(nativeBridgeJs("ios", "US"), { window, Event: class {}, Promise, JSON });
    const answer = window.commandagi.signInWith("apple");
    const msg = JSON.parse(posted[0]!);
    expect(msg).toMatchObject({ type: "rpc", method: "auth.signIn", args: ["apple"] });
    expect(rpcTarget(msg.method)).toBe("auth");
    window.__cagiResolve(msg.id, true, "cagi_app");
    await expect(answer).resolves.toBe("cagi_app");
    expect(rpcTarget("ble.scan")).toBe("ble");
    expect(rpcTarget("wifi.ssid")).toBe("ble");
  });
});
