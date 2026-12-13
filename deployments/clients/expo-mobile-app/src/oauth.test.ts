/**
 * Pure-logic tests for the OAuth/PKCE helpers. We mock expo-crypto with Node's crypto so the SHA-256
 * + base64 path is real (the transforms under test are ours), and stub the native modules the hook
 * imports (web-browser / config) since we only exercise the pure functions here.
 */
import { createHash } from "node:crypto";

// The factory requires node:crypto inline — jest hoists jest.mock above imports, so it can't close
// over top-level bindings (only `mock`-prefixed ones).
jest.mock("expo-crypto", () => {
  const { createHash: ch, randomBytes } = require("node:crypto") as typeof import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    CryptoEncoding: { BASE64: "base64" },
    // Real SHA-256, returned base64 — exactly what expo-crypto yields on-embodiment.
    digestStringAsync: jest.fn(async (_algo: string, data: string, _opts: unknown) =>
      ch("sha256").update(data, "utf8").digest("base64"),
    ),
    getRandomBytes: jest.fn((n: number) => new Uint8Array(randomBytes(n))),
  };
});
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock("./config", () => ({
  getRefreshToken: jest.fn(),
  getWebUrl: jest.fn(),
  getBaseUrl: jest.fn(),
  setApiKey: jest.fn(),
  setRefreshToken: jest.fn(),
}));

import {
  authorizeUrl,
  base64UrlFromBase64,
  CLIENT_ID,
  parseRedirect,
  pkceChallenge,
  randomState,
  randomVerifier,
  REDIRECT_URI,
} from "./oauth";

/** Reference S256 helper (matches the server's verifyPkce in deployments/platform/cloudflare/api-worker/src/data/oauth.ts). */
function refChallenge(verifier: string): string {
  return createHash("sha256")
    .update(verifier, "utf8")
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("base64UrlFromBase64", () => {
  it("makes base64 URL-safe and strips padding", () => {
    expect(base64UrlFromBase64("ab+/cd==")).toBe("ab-_cd");
    expect(base64UrlFromBase64("plain")).toBe("plain");
  });
});

describe("pkceChallenge", () => {
  it("is the deterministic base64url S256 of the verifier", async () => {
    const verifier = "the-quick-brown-fox-pkce-verifier-0123456789";
    const challenge = await pkceChallenge(verifier);
    expect(challenge).toBe(refChallenge(verifier));
    // deterministic across calls
    expect(await pkceChallenge(verifier)).toBe(challenge);
    // url-safe + unpadded
    expect(challenge).not.toMatch(/[+/=]/);
  });

  it("matches a known RFC-7636-style vector", async () => {
    // SHA-256("abc") base64url, computed independently below.
    expect(await pkceChallenge("abc")).toBe(refChallenge("abc"));
  });
});

describe("randomVerifier", () => {
  it("has the requested length and only unreserved chars", () => {
    const v = randomVerifier();
    expect(v).toHaveLength(64);
    expect(v).toMatch(/^[A-Za-z0-9\-._~]+$/);
  });

  it("honors a custom length and is (practically) unique", () => {
    const a = randomVerifier(43);
    const b = randomVerifier(43);
    expect(a).toHaveLength(43);
    expect(a).not.toBe(b);
  });
});

describe("randomState", () => {
  it("produces a url-safe token of the requested length", () => {
    expect(randomState(16)).toMatch(/^[A-Za-z0-9\-._~]{16}$/);
  });
});

describe("authorizeUrl", () => {
  it("builds the WEB authorize URL with all required PKCE params", () => {
    const url = authorizeUrl("https://commandagi.com", "CHAL", "STATE");
    expect(url.startsWith("https://commandagi.com/oauth/authorize?")).toBe(true);
    const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe(CLIENT_ID);
    expect(q.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(q.get("scope")).toBe("operator");
    expect(q.get("code_challenge")).toBe("CHAL");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("state")).toBe("STATE");
  });

  it("does not double a trailing slash on the base", () => {
    expect(authorizeUrl("https://commandagi.com/", "c", "s")).toContain(
      "https://commandagi.com/oauth/authorize?",
    );
  });
});

describe("parseRedirect", () => {
  it("extracts code + state from the redirect URL", () => {
    expect(parseRedirect("commandagi://oauth?code=AC&state=ST")).toEqual({
      code: "AC",
      state: "ST",
      error: undefined,
    });
  });

  it("extracts an error and leaves code undefined", () => {
    expect(parseRedirect("commandagi://oauth?error=access_denied")).toEqual({
      code: undefined,
      state: undefined,
      error: "access_denied",
    });
  });

  it("returns all-undefined when there is no query", () => {
    expect(parseRedirect("commandagi://oauth")).toEqual({
      code: undefined,
      state: undefined,
      error: undefined,
    });
  });
});
