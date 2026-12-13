/**
 * SIGN IN — this browser on the account as a machine, with no desktop app (docs/devices.md § a browser as a device).
 *
 * The person signs in to CommandAGI in a Chrome window the extension opens (`chrome.identity.launchWebAuthFlow`) and
 * approves "CommandAGI for Chrome" on the consent page. That is OAuth's authorization code with PKCE, against the
 * platform's first-party client `commandagi-chrome` (migration 0816): its one redirect is this extension's own
 * `https://<extension id>.chromiumapp.org/`, which the manifest's `key` fixes.
 *
 * What the extension gets is narrow by construction. The client may ask for one action, `attachWorld`, and its keys
 * reach two route prefixes: `/embodiment-threads` and `/threads/` (making the browser's thread, connecting the browser
 * to it). With it the extension registers this browser as a Chrome machine (`client: "chrome"` with this install's
 * `hwid`, so signing in again lands on the same machine, its placement and the grants on it) and keeps the machine's
 * own runtime binding, as a paired browser does.
 *
 * It keeps the grant's refresh token too, and nothing else of the account: the binding the platform signs lasts 30
 * days, and {@link renew} takes a new one before then, on the same machine. The access token is used for the
 * registration and dropped. The person sees the grant under Connected apps and can end it there; then renewal fails,
 * and the popup asks for a sign-in again. Signing out revokes the grant ({@link signOut}).
 *
 * ⟨needs real host⟩: only the window `launchWebAuthFlow` opens needs Chrome. Everything else runs against the real
 * worker in `sign-in-platform.test.ts`.
 */
import type { IdentityApi } from "./chrome-api.js";
import { t } from "./i18n.js";
import type { StoredPairing } from "./pairing.js";

/** The platform's first-party client for this extension (migration 0816), and the one action it asks for. */
export const CLIENT_ID = "commandagi-chrome";
export const SCOPE = "attachWorld";

/** Where the person signs in (`web`, the consent page) and where the extension calls (`api`, unprefixed paths). */
export interface Platform {
  web: string;
  api: string;
}

/** The environments a person may sign in to: the options page chooses one; production unless chosen. */
export const PLATFORMS = {
  production: { web: "https://app.commandagi.com", api: "https://api.commandagi.com" },
  dev: { web: "https://app-dev.commandagi.com", api: "https://api-dev.commandagi.com" },
  local: { web: "http://localhost:3000", api: "http://localhost:8787" },
} as const satisfies Record<string, Platform>;
export type PlatformName = keyof typeof PLATFORMS;
export const PLATFORM_KEY = "commandagi.platform";
export const platformNamed = (v: unknown): PlatformName =>
  typeof v === "string" && v in PLATFORMS ? (v as PlatformName) : "production";

/**
 * When a signed-in browser takes a new binding: the platform signs one for 30 days (`connect-embodiment`,
 * `signEmbodimentToken`), so 20 days leaves ten for a browser that was closed for a while.
 */
export const RENEW_AFTER_MS = 20 * 24 * 60 * 60 * 1000;

export class SignInError extends Error {}

/** The account side of a signed-in pairing: where it signed in, and the grant's refresh token. */
export interface SignedInAccount {
  api: string;
  refreshToken: string;
  /** When the binding was last taken. */
  renewedAt: number;
}

interface Deps {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = random(48);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: b64url(digest) };
}

/** The consent page's address for this extension. */
export function authorizeUrl(platform: Platform, redirectUri: string, challenge: string, state: string): string {
  const url = new URL(`${platform.web}/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return url.toString();
}

/** The code in the consent page's answer, or why there is none. Never echoes the code in an error. */
export function codeFrom(answer: string | undefined, state: string): string {
  if (!answer) throw new SignInError(t("signInClosed"));
  const params = new URL(answer).searchParams;
  if (params.get("error") === "access_denied") throw new SignInError(t("signInRefused"));
  if (params.get("error")) throw new SignInError(t("signInFailed", params.get("error") ?? ""));
  if (params.get("state") !== state) throw new SignInError(t("signInStateMismatch"));
  const code = params.get("code");
  if (!code) throw new SignInError(t("signInFailed", "no code"));
  return code;
}

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) throw new SignInError(t("signInFailed", `${what}: ${String(body?.error ?? res.status)}`));
  return body ?? {};
}

async function unreachable(platform: { api: string }, call: () => Promise<Response>): Promise<Response> {
  try {
    return await call();
  } catch {
    throw new SignInError(t("signInUnreachable", platform.api));
  }
}

/** The token endpoint, with a form body as OAuth clients send it. → the access and refresh tokens. */
async function token(api: string, form: Record<string, string>, fetchImpl: typeof fetch) {
  const res = await unreachable({ api }, () =>
    fetchImpl(`${api}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...form }).toString(),
    }),
  );
  const body = await json(res, "token");
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string")
    throw new SignInError(t("signInFailed", "token"));
  return { access: body.access_token, refresh: body.refresh_token };
}

/**
 * This browser as a machine of the account: its thread, then the machine in it, both named by its client and install
 * id so a second registration is the same machine. → the machine's runtime binding.
 */
async function register(api: string, access: string, name: string, hwid: string, fetchImpl: typeof fetch) {
  const call = (path: string, body: unknown) =>
    unreachable({ api }, () =>
      fetchImpl(`${api}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const thread = await json(await call("/embodiment-threads", { title: name, client: "chrome", hwid }), "embodiment-threads");
  if (typeof thread.threadId !== "string") throw new SignInError(t("signInFailed", "embodiment-threads"));
  const machine = await json(
    await call(`/threads/${encodeURIComponent(thread.threadId)}/connect-embodiment`, { kind: "desktop", name, client: "chrome", hwid }),
    "connect-embodiment",
  );
  const { embodimentId, controlUrl, token: bindingToken } = machine;
  if (typeof embodimentId !== "string" || typeof controlUrl !== "string" || typeof bindingToken !== "string")
    throw new SignInError(t("signInFailed", "connect-embodiment"));
  return { embodimentId, controlUrl, token: bindingToken };
}

function pairingOf(platform: Platform, name: string, binding: Awaited<ReturnType<typeof register>>, refreshToken: string, at: number): StoredPairing {
  return {
    host: platform.api,
    hostName: new URL(platform.web).host,
    device: { id: binding.embodimentId, name, kind: "desktop" },
    connect: binding,
    pairedAt: at,
    account: { api: platform.api, refreshToken, renewedAt: at },
  };
}

/**
 * Sign in and put this browser on the account. `identity` opens the consent window (the person signs in there if they
 * are not); `name` is how the browser is listed; `hwid` is this install's id (`pairing.ts deviceId`).
 */
export async function signIn(
  opts: { platform: Platform; identity: IdentityApi; name: string; hwid: string } & Deps,
): Promise<StoredPairing> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const redirectUri = opts.identity.getRedirectURL();
  const { verifier, challenge } = await pkce();
  const state = random(16);
  let answer: string | undefined;
  try {
    answer = await opts.identity.launchWebAuthFlow({ url: authorizeUrl(opts.platform, redirectUri, challenge, state), interactive: true });
  } catch {
    // Chrome rejects when the person closes the window; its message is not the person's language.
    throw new SignInError(t("signInClosed"));
  }
  const code = codeFrom(answer, state);
  const tokens = await token(opts.platform.api, { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }, fetchImpl);
  const binding = await register(opts.platform.api, tokens.access, opts.name, opts.hwid, fetchImpl);
  return pairingOf(opts.platform, opts.name, binding, tokens.refresh, (opts.now ?? Date.now)());
}

/** Whether a signed-in pairing's binding is old enough to renew. A pairing from a host's link has nothing to renew. */
export const renewDue = (pairing: StoredPairing, now: number) => !!pairing.account && now - pairing.account.renewedAt >= RENEW_AFTER_MS;

/**
 * A new binding for the same machine, through the grant's refresh token (which rotates). A grant the person ended
 * answers `SignInError` with `signInEnded`: the caller drops the pairing and the popup asks for a sign-in.
 */
export async function renew(pairing: StoredPairing, opts: { hwid: string } & Deps): Promise<StoredPairing> {
  const account = pairing.account;
  if (!account) throw new SignInError(t("signInFailed", "not signed in"));
  const fetchImpl = opts.fetchImpl ?? fetch;
  let tokens;
  try {
    tokens = await token(account.api, { grant_type: "refresh_token", refresh_token: account.refreshToken }, fetchImpl);
  } catch (err) {
    if (err instanceof SignInError && /invalid_grant/.test(err.message)) throw new SignInError(t("signInEnded"));
    throw err;
  }
  const binding = await register(account.api, tokens.access, pairing.device.name, opts.hwid, fetchImpl);
  const at = (opts.now ?? Date.now)();
  return { ...pairing, device: { ...pairing.device, id: binding.embodimentId }, connect: binding, account: { ...account, refreshToken: tokens.refresh, renewedAt: at } };
}

/** End the grant: the refresh token and the key it holds stop working. A pairing from a host's link holds none. */
export async function signOut(pairing: StoredPairing, deps: Deps = {}): Promise<void> {
  const account = pairing.account;
  if (!account) return;
  const res = await unreachable(account, () =>
    (deps.fetchImpl ?? fetch)(`${account.api}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, token: account.refreshToken }).toString(),
    }),
  );
  if (!res.ok) throw new SignInError(t("signInFailed", `revoke: ${res.status}`));
}
