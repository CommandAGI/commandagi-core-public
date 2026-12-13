/**
 * OAuth2 Authorization-Code + PKCE (S256) sign-in for the phone.
 *
 * We are a first-party **public** client (`commandagi-mobile`, redirect `commandagi://oauth`,
 * scope `operator`). The flow spans two origins on purpose:
 *   - authorize page is served by the WEB app   (https://commandagi.com/oauth/authorize)
 *   - token exchange is served by the API worker (https://api.commandagi.com/oauth/token)
 * so we wire those endpoints separately rather than assuming a single issuer.
 *
 * The access_token the API returns IS a `cagi_…` API key — we store it via config.setApiKey, plus
 * the `cagirefresh_…` refresh token, so the rest of the app (HostClient, etc.) just reads the key.
 *
 * `pkceChallenge` / `randomVerifier` are kept pure (no React, only expo-crypto) so they are unit
 * testable and exactly reproduce the server's check: base64url(SHA-256(verifier)) — see
 * deployments/platform/cloudflare/api-worker/src/data/oauth.ts `verifyPkce`.
 */
import { useCallback, useState } from "react";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { getRefreshToken, getWebUrl, getBaseUrl, setApiKey, setRefreshToken } from "./config";

// First-party public client identity (seeded in deployments/platform/cloudflare/api-worker). Redirect must match the seed exactly.
export const CLIENT_ID = "commandagi-mobile";
export const REDIRECT_URI = "commandagi://oauth";
export const SCOPE = "operator";

// PKCE verifiers are 43–128 chars of the unreserved set [A-Za-z0-9-._~] (RFC 7636 §4.1).
const VERIFIER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

/** Base64url-encode (no padding) a base64 string — matches the server's b64url transform. */
export function base64UrlFromBase64(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A high-entropy code verifier (default 64 chars from the unreserved set). Uses expo-crypto's CSPRNG;
 * we map each random byte into VERIFIER_CHARS so the output is always URL-safe.
 */
export function randomVerifier(length = 64): string {
  const bytes = Crypto.getRandomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += VERIFIER_CHARS[bytes[i] % VERIFIER_CHARS.length];
  return out;
}

/** A random opaque `state` value for CSRF protection on the authorize round-trip. */
export function randomState(length = 32): string {
  return randomVerifier(length);
}

/** S256 PKCE challenge: base64url(SHA-256(verifier)). Deterministic for a given verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const b64 = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  return base64UrlFromBase64(b64);
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** Build the in-browser authorize URL (served by the WEB origin). */
export function authorizeUrl(webBase: string, challenge: string, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `${webBase.replace(/\/$/, "")}/oauth/authorize?${q.toString()}`;
}

/** A provider id as the site names it (`google`, `apple`, `microsoft-entra-id` …); anything else is not one. */
export function providerId(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9-]{1,40}$/.test(value) ? value : null;
}

/**
 * Where the auth session starts. With a provider, the site's log-in page starts that provider at once and then goes to
 * the authorize page (the same door a computer's host uses, packages/runtime/local-host/account.mjs); without one, the
 * authorize page, which asks for a sign-in when there is none.
 */
export function signInUrl(webBase: string, challenge: string, state: string, provider?: string | null): string {
  const authorize = authorizeUrl(webBase, challenge, state);
  const id = providerId(provider);
  if (!id) return authorize;
  const at = new URL(authorize);
  const login = new URL("/login", at.origin);
  login.searchParams.set("provider", id);
  login.searchParams.set("callbackUrl", at.pathname + at.search);
  return login.toString();
}

/** Exchange an authorization code for tokens at the API origin. Throws on any non-2xx / error body. */
export async function exchangeCode(
  apiBase: string,
  code: string,
  codeVerifier: string,
): Promise<TokenResponse> {
  const res = await fetch(`${apiBase.replace(/\/$/, "")}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code_verifier: codeVerifier,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(
      json.error_description || json.error || `token exchange failed (${res.status})`,
    );
  }
  return json as TokenResponse;
}

/** Refresh an expired access token. Stores the rotated access + refresh tokens on success. */
export async function refreshSession(): Promise<TokenResponse | null> {
  const refresh = await getRefreshToken();
  if (!refresh) return null;
  const apiBase = await getBaseUrl();
  const res = await fetch(`${apiBase.replace(/\/$/, "")}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: refresh,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string };
  if (!res.ok || !json.access_token) return null;
  await persistTokens(json as TokenResponse);
  return json as TokenResponse;
}

/** Persist the access token (as the API key) + refresh token. */
async function persistTokens(tok: TokenResponse): Promise<void> {
  await setApiKey(tok.access_token);
  if (tok.refresh_token) await setRefreshToken(tok.refresh_token);
}

/** Parse the `code` (and `state`) out of the redirect URL returned by the auth session. */
export function parseRedirect(url: string): { code?: string; state?: string; error?: string } {
  const q = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
  const params = new URLSearchParams(q);
  return {
    code: params.get("code") ?? undefined,
    state: params.get("state") ?? undefined,
    error: params.get("error") ?? undefined,
  };
}

/**
 * The whole round trip: the auth session (ASWebAuthenticationSession on iOS, a Custom Tab on Android) returns to
 * `commandagi://oauth`, the code is traded with the verifier, and the tokens are kept. Null when the person closes the
 * session. Throws for a refusal, a state mismatch or a failed exchange.
 */
export async function runSignIn(provider?: string | null): Promise<TokenResponse | null> {
  const [webBase, apiBase] = await Promise.all([getWebUrl(), getBaseUrl()]);
  const verifier = randomVerifier();
  const state = randomState();
  const url = signInUrl(webBase, await pkceChallenge(verifier), state, provider);
  const result = await WebBrowser.openAuthSessionAsync(url, REDIRECT_URI);
  if (result.type !== "success" || !result.url) return null;
  const { code, state: returnedState, error } = parseRedirect(result.url);
  if (error) throw new Error(error);
  if (returnedState !== state) throw new Error("state mismatch — possible CSRF, aborting");
  if (!code) throw new Error("no authorization code returned");
  const tokens = await exchangeCode(apiBase, code, verifier);
  await persistTokens(tokens);
  return tokens;
}

export type SignInState = "idle" | "running" | "error";

/**
 * React hook that drives the full PKCE round-trip and stores the resulting tokens. Returns a
 * `signIn()` you can wire to a button plus transient state/error for UI feedback.
 */
export function useSignIn(): {
  state: SignInState;
  error: string | null;
  signIn: () => Promise<boolean>;
} {
  const [state, setState] = useState<SignInState>("idle");
  const [error, setError] = useState<string | null>(null);

  const signIn = useCallback(async (): Promise<boolean> => {
    setState("running");
    setError(null);
    try {
      const tokens = await runSignIn();
      setState("idle");
      return !!tokens;
    } catch (e) {
      setError(e instanceof Error ? e.message : "sign-in failed");
      setState("error");
      return false;
    }
  }, []);

  return { state, error, signIn };
}
