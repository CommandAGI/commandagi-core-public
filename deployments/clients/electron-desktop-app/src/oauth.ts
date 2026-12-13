/**
 * OAuth2 Authorization Code + PKCE (S256) for the desktop app, using only Node's crypto + fetch.
 *
 * Flow (verified against deployments/platform/cloudflare/api-worker), using a loopback redirect per RFC 8252 §7.3 — the native-app
 * pattern that needs NO OS protocol registration, so it behaves identically in `pnpm dev` and a
 * packaged build (custom-scheme deep links require an installed .desktop entry that doesn't exist
 * for an unpackaged Linux dev run):
 *   1. startLoopbackAuth() binds an ephemeral http server on 127.0.0.1, mints a code_verifier + S256
 *      challenge + state, and builds the authorize URL with redirect_uri=http://127.0.0.1:<port>/callback.
 *   2. The caller opens that URL in the system browser (NOT inside Electron — the auth page must be a
 *      trusted, cookie-bearing browser context for the user's existing session). After consent the
 *      browser is navigated straight back to the loopback URL, which our server captures.
 *   3. exchangeCode() POSTs {API}/oauth/token with the code_verifier + the SAME redirect_uri to get
 *      the access_token (the API key) + refresh_token + expires_in.
 *
 * The first-party PUBLIC client is `commandagi-desktop`; its allowlist holds the loopback callback
 * (`http://127.0.0.1/callback`, port-agnostic on the API side). PKCE means no client_secret ships in the binary.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { currentLocale, t } from "./l10n.js";

export const CLIENT_ID = "commandagi-desktop";
export const SCOPE = "operator";
/** Path component of the loopback redirect; must match a registered allowlist entry's path. */
const LOOPBACK_PATH = "/callback";
/** Abandon a sign-in that never returns to the loopback server (browser closed, user walked away). */
const LOOPBACK_TIMEOUT_MS = 5 * 60_000;

// In dev (the README flow sets COMMANDAGI_DESKTOP_DEV_URL=http://localhost:3000 to embed `next dev`),
// default the authorize page to that same local web and the token endpoint to the local API worker
// the web talks to (deployments/platform/cloudflare/web-app-worker/.env.local → NEXT_PUBLIC_API_URL=http://localhost:8787) — so the code is
// minted and exchanged against the SAME local D1 (which has the seeded `commandagi-desktop` client via
// migration 0029). Explicit COMMANDAGI_WEB_URL / COMMANDAGI_API_URL always win (e.g. to target api-dev).
const DEV_WEB = process.env.COMMANDAGI_DESKTOP_DEV_URL?.replace(/\/$/, "");
export const WEB_URL = (
  process.env.COMMANDAGI_WEB_URL ??
  DEV_WEB ??
  "https://app.commandagi.com"
).replace(/\/$/, "");
export const API_URL = (
  process.env.COMMANDAGI_API_URL ??
  (DEV_WEB ? "http://localhost:8787" : "https://api.commandagi.com")
).replace(/\/$/, "");
/**
 * The public status page — a THIRD origin, kept beside the other two because this module is where
 * desktop's endpoints live, not because sign-in uses it (it does not).
 *
 * It has NO dev default derived from `DEV_WEB`: status is a separate deployment precisely so it stays
 * up when the product does not, and a developer asking "is the service down" wants the real answer,
 * not localhost. `COMMANDAGI_STATUS_URL` overrides it for anyone testing status-dev.
 */
export const STATUS_URL = (
  process.env.COMMANDAGI_STATUS_URL ?? "https://status.commandagi.com"
).replace(/\/$/, "");

/** Token endpoint response (deployments/platform/cloudflare/api-worker `POST /oauth/token`). */
export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function buildAuthorizeUrl(redirectUri: string): {
  verifier: string;
  state: string;
  authorizeUrl: string;
} {
  const verifier = base64url(randomBytes(32)); // 43-char high-entropy verifier
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));
  const url = new URL(`${WEB_URL}/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return { verifier, state, authorizeUrl: url.toString() };
}

export interface LoopbackAuth {
  verifier: string;
  state: string;
  /** The runtime loopback redirect_uri (with the bound port) — must be reused at token exchange. */
  redirectUri: string;
  /** Full authorize URL to open in the system browser. */
  authorizeUrl: string;
  /** Resolves once the browser hits the loopback callback (rejects on error/timeout). */
  waitForCallback(): Promise<{ code: string; state: string }>;
  /** Tear down the loopback server. Idempotent; always call once the flow settles. */
  close(): void;
}

/**
 * Begin a PKCE flow over a loopback redirect. Binds an ephemeral 127.0.0.1 port, then resolves with
 * the authorize URL to open and a waitForCallback() that settles when the browser returns the code.
 */
export function startLoopbackAuth(): Promise<LoopbackAuth> {
  return new Promise((resolveStart, rejectStart) => {
    let settle: ((r: { code: string; state: string }) => void) | null = null;
    let fail: ((e: Error) => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const server: Server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname !== LOOPBACK_PATH) {
        res.writeHead(404).end();
        return;
      }
      const error = reqUrl.searchParams.get("error");
      const code = reqUrl.searchParams.get("code");
      const state = reqUrl.searchParams.get("state") ?? "";
      res.writeHead(error || !code ? 400 : 200, { "content-type": "text/html; charset=utf-8" });
      res.end(resultPage(error ?? (code ? null : "no_code")));
      if (error) fail?.(new Error(error));
      else if (code) settle?.({ code, state });
      else fail?.(new Error("no_code"));
    });

    server.on("error", rejectStart);
    // Port 0 → OS picks a free ephemeral port; host 127.0.0.1 keeps it loopback-only.
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const redirectUri = `http://127.0.0.1:${port}${LOOPBACK_PATH}`;
      const { verifier, state, authorizeUrl } = buildAuthorizeUrl(redirectUri);
      const close = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        server.close();
      };
      resolveStart({
        verifier,
        state,
        redirectUri,
        authorizeUrl,
        waitForCallback: () =>
          new Promise((resolve, reject) => {
            settle = resolve;
            fail = reject;
            timer = setTimeout(() => reject(new Error("auth_timeout")), LOOPBACK_TIMEOUT_MS);
          }),
        close,
      });
    });
  });
}

/** Minimal self-closing page shown in the browser tab after the redirect lands. */
function resultPage(error: string | null): string {
  const msg = error
    ? t("signIn.failed", { error })
    : t("signIn.done");
  const locale = currentLocale();
  return `<!doctype html><html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>CommandAGI</title><style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#0a0a0a;color:#fafafa}</style></head><body><p>${msg}</p><script>setTimeout(()=>window.close(),1500)</script></body></html>`;
}

/**
 * Exchange an authorization code for tokens. `redirectUri` MUST equal the one used at authorize time
 * (the API checks them for equality).
 */
export async function exchangeCode(
  code: string,
  verifier: string,
  redirectUri: string,
): Promise<TokenResponse> {
  return tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
}

/** Mint a fresh access token from a refresh token (rotates the refresh token too). */
export async function refresh(refreshToken: string): Promise<TokenResponse> {
  return tokenRequest({
    grant_type: "refresh_token",
    client_id: CLIENT_ID,
    refresh_token: refreshToken,
  });
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${API_URL}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse & {
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(
      `token endpoint ${res.status}: ${data.error_description ?? data.error ?? "no access_token"}`,
    );
  }
  return data;
}
