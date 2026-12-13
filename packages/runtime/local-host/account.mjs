/**
 * The account this host acts as on the CommandAGI platform, and the one door the workbench's page uses to reach the
 * platform API through it. Old commandagi's pages reached the api worker through the Next server. Server code called
 * `${API_BASE}/…` with a service token. Client code called a Next route that re-signed and forwarded. Thread sockets went to `/v1/rt/thread/:id` with a token in the query. In the workbench the page talks
 * only to its own origin (CSP `connect-src 'self'`), and the account credential is the host's — the same one the
 * platform link (./platform.mjs) dials out with. So this host plays the Next server's part, and nothing else.
 *
 * The credential is the account's `cagi_` key ("a consumer binary can only ever act as its own signed-in user", as
 * old commandagi's desktop build said). First found wins:
 *
 *   COMMANDAGI_API_KEY          the environment (a service, CI): held by that process only, never written to host.json
 *   host.json `apiKey`          ~/.commandagi/host.json (mode 0600), written only by a sign-in (here, or the desktop
 *                               app's OAuth flow through `adopt`)
 *
 * host.json is the one place a kept key lives: a plain owner-only file, deliberately not the OS keychain, so a user
 * folder copied to another machine keeps its sign-in (owner's decision, docs/devices.md § the account key).
 *
 * and COMMANDAGI_BASE_URL (or host.json `baseUrl`) names the api origin.
 *
 * The local account's name is the cloud's. A linked host is `acct:user:<id>` (the platform's id for the signed-in
 * user, kept beside the key in host.json as `account` and removed with it). So the grants it makes (`grantedBy`), the
 * account keys an owner trusts and the account credentials that account signs share one namespace with the cloud's
 * standing grants. A host that was never signed in is `account:<os user>` (localAccount, localAccountOf).
 *
 * The key never reaches the page:
 *
 *   GET    /platform.json            { state: 'linked' | 'off' | 'unreachable', api, web?, source: env | saved | null,
 *                                      account?: { id, handle, name, email, isAdmin, timezone, locale, flags }, reason?,
 *                                      flags (this host's own: the shipped states, or COMMANDAGI_FLAGS over them, which
 *                                      the shell takes when no account's flags are given: docs/feature-flags.md),
 *                                      password?, signUp?, forgotPassword?, providers? (when signed out: the dialog may
 *                                      take a password, and the platform's pages and OAuth providers) }
 *   POST   /platform.json[?provider=<id>] sign in: → { authorizeUrl } to open in the person's browser (OAuth code + PKCE over a
 *                                    loopback redirect, RFC 8252); the host exchanges the code, verifies the token against
 *                                    /v1/me and keeps it (page token; an explicit account action — refused while the
 *                                    environment sets the key). There is no pasted-key sign-in.
 *   POST   /platform.json {email, password}  sign in with the account's password, in place: the host trades it at the
 *                                    platform's token endpoint (`grant_type=password`, only for its own apps) for the
 *                                    same key and keeps it → the linked status. The password is sent once and kept
 *                                    nowhere (page token).
 *   DELETE /platform.json            sign out: forget the kept key (page token)
 *   *      /platform/v1/<path>       → <api>/v1/<path>   (what `lib/api` calls when API_URL is <origin>/platform, and
 *                                    what the pages and the workbench's own code call; the hosted worker answers the same)
 *   *      /platform/public/<path>   → <api>/v1/public/<path>, with no credential and no cookie, whoever is signed in:
 *                                    the contract's anonymous acts (publicUpstream; docs/coordination-contract.md
 *                                    § anonymous voice)
 *   WS     /platform/v1/rt/<path>    → <api>/v1/rt/<path> with the credential as `token` (thread, feed and inbox
 *                                    sockets: the email app's live updates, /rt/email/<address>)
 *   WS     /platform/v1/drive/<id>/collab   → the same, a Drive file's DocSync socket (?mode=watch: the "changed"
 *                                    signal old commandagi's editors reloaded on; without it, co-editing)
 *   WS     /platform/v1/accounts/<id>/live/<path>  → the same, a file's live session by its path: every write of the
 *                                    file and the presence of the people in it (docs/sync.md § multiplayer)
 *   WS     /platform/v1/kernels/3d/session?doc=<address>  → the same, a 3D document's session in the cloud
 *                                    (docs/local-platform.md § the document session in the cloud)
 *
 * Every forwarded request carries `Authorization: Bearer <credential>` in place of whatever the page sent. With no
 * credential it goes uncredentialed, as a signed-out visitor's did, and the platform answers only its public reads.
 * The door never forwards cookies. It refuses `internal/` paths. Requests must come from the
 * page itself: the door refuses a foreign Origin or a cross-site `Sec-Fetch-Site`, so another website cannot spend
 * the account. Nothing here retries: a failed upstream answers with its own status, an unreachable one with 502.
 */
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { updateJsonFile } from './versions.mjs';
import { credentialsPath, trustAccount, readCredentials } from './grants.mjs';
import { secretsPath, accountFields, accountsHeld } from './secrets.mjs';
import { ACCOUNT_KEY } from './tools.mjs';
import { evaluateFlags, parseFlagBase } from '../../domain/world/flags.js';
import { LOOPBACK_HOST } from './paths.mjs';

/** The feature flags of this host with no account (docs/feature-flags.md): `COMMANDAGI_FLAGS` over the shipped states.
 *  Under `node --test` (NODE_TEST_CONTEXT) and the e2e runner every flag is on unless a test sets it. */
const hostFlags = () => evaluateFlags({ base: parseFlagBase(process.env.COMMANDAGI_FLAGS ?? (process.env.NODE_TEST_CONTEXT ? 'all' : '')) });

/** The account a host never signed in is: `account:<os user>`. */
export const osAccount = () => {
    let name = 'local';
    try {
        name = os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local';
    }
    catch { /* no OS user: local */ }
    return `account:${name.slice(0, 64)}`;
};
/** The cloud's name for a signed-in user: `acct:user:<id>` (null when the id cannot be one). */
export const cloudAccount = id => /^[A-Za-z0-9._@-]{1,64}$/.test(String(id ?? '')) ? `acct:user:${id}` : null;
/**
 * The local account's name without asking the platform (the CLI): host.json's `account` while host.json holds the key
 * that name was learned with (a key given in the environment is written there too), else `account:<os user>`. Until
 * the running host learns who the key is, it reads as the OS user (createAccount().localAccount() resolves it).
 */
export async function localAccountOf({ env = process.env, userDir }) {
    const saved = await readFile(path.join(env.COMMANDAGI_CONFIG_DIR || userDir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    const key = env.COMMANDAGI_API_KEY || saved.apiKey;
    return typeof key === 'string' && key && saved.apiKey === key && cloudAccount(String(saved.account ?? '').replace(/^acct:user:/, '')) === saved.account ? saved.account : osAccount();
}
/**
 * Register the host credentials this host issued with the platform, by hash (never a credential). `PUT
 * /v1/accounts/me/hosts/<hostId>/principal-tokens { tokens: [{ principal, hash }] }` replaces what this host registered
 * before, so a rotated or forgotten credential stops crossing at once. This lets this host's principals — an agent on
 * its MCP relay, a person it granted — reach another host through the relay AS THEMSELVES. The platform signs an
 * account credential for a principal only in exchange for that principal's own token whose hash is registered
 * (api-worker data/principal-tokens.ts), never because this host named it. Needs the account key (a person's; the
 * platform refuses an agent key) and this host's id. → { registered, skipped } or throws with the platform's reason.
 *
 * The platform registers only the host's agents (it names each `agent:<name>@<hostId>` when exchanged) and the person
 * whose key registers (`account`, host.json's `acct:user:<id>`): a person this host granted, a contract or an agent name
 * that already names a host would refuse the whole registration, so they are left out here and named in `skipped`.
 */
export async function registerPrincipals({ api, apiKey, hostId, account = null, credentialsFile, fetch: doFetch = globalThis.fetch }) {
    if (!apiKey)
        throw Object.assign(Error('this host is not signed in: its principals are registered with the platform when it is'), { status: 409 });
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(String(hostId ?? '')))
        throw Object.assign(Error('this host has no id yet (host.json hostId): start it once'), { status: 409 });
    const person = /^acct:user:(.+)$/.exec(String(account ?? ''))?.[1];
    const registrable = p => p === `person:${person}` || (/^agent:[A-Za-z0-9._-]+$/.test(p) && p.length - 'agent:'.length + 1 + hostId.length <= 64);
    const all = (await readCredentials(credentialsFile)).principals.map(p => ({ principal: p.principal, hash: p.hash }));
    const tokens = all.filter(t => registrable(t.principal)), skipped = all.filter(t => !registrable(t.principal)).map(t => t.principal);
    const r = await retryingFetch(doFetch)(`${api}/v1/accounts/me/hosts/${encodeURIComponent(hostId)}/principal-tokens`, { method: 'PUT', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ tokens }), signal: AbortSignal.timeout(8000) });
    const body = await r.json().catch(() => null);
    if (!r.ok)
        // Unclaimed (409) and another person's claim (403) are said as they are: this host never claims its id to register.
        throw Object.assign(Error(`the platform registered none of this host's principals (${r.status}${body?.detail ? `: ${body.detail}` : body?.error ? `: ${body.error}` : ''})`), { status: r.status === 409 || r.status === 403 ? r.status : 502, code: body?.error });
    return { registered: body?.registered ?? tokens.length, skipped, digest: JSON.stringify(tokens) };
}
/**
 * Claim this host's id for the person whose key this host holds: `POST /v1/accounts/me/hosts/<hostId>/claim`, an explicit
 * act the platform records with who and when. Only the claimer registers this host's principals (registerPrincipals). The
 * host claims when its person signs it in (signIn) and by `commandagi grant claim`, never as a side effect of a
 * registration. → { claimedBy, created } or throws with the platform's reason (403 names the person who holds it).
 */
export async function claimHost({ api, apiKey, hostId, fetch: doFetch = globalThis.fetch }) {
    if (!apiKey)
        throw Object.assign(Error('this host is not signed in: sign in to claim its id'), { status: 409 });
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(String(hostId ?? '')))
        throw Object.assign(Error('this host has no id yet (host.json hostId): start it once'), { status: 409 });
    const r = await retryingFetch(doFetch)(`${api}/v1/accounts/me/hosts/${encodeURIComponent(hostId)}/claim`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const body = await r.json().catch(() => null);
    if (!r.ok)
        throw Object.assign(Error(`the platform did not let this host claim ${hostId} (${r.status}${body?.detail ? `: ${body.detail}` : body?.error ? `: ${body.error}` : ''})`), { status: r.status === 403 ? 403 : 502, code: body?.error });
    return { claimedBy: body?.claimedBy, created: r.status === 201 };
}
/** An account key's fingerprint: SHA-256 of its public key's DER bytes (the published key is base64url SPKI), as `sha256:<hex>`. The key is public; the fingerprint is short enough to compare by eye. */
export const keyFingerprint = publicKey => `sha256:${createHash('sha256').update(Buffer.from(String(publicKey), 'base64url')).digest('hex')}`;
/**
 * Rotate an account's signing key (`POST /v1/accounts/:id/signing-key/rotate`; the platform needs a key with the
 * `configure` scope and records who rotated). → { account, generation, fingerprint } of the new key. No key is returned
 * or printed. Throws with the platform's reason when it refuses.
 */
export async function rotateAccountKey({ api, apiKey, account = 'me', fetch: doFetch = globalThis.fetch }) {
    if (!apiKey)
        throw Object.assign(Error('this host is not signed in: sign in to rotate the account\'s signing key'), { status: 409 });
    const r = await doFetch(`${api}/v1/accounts/${encodeURIComponent(account)}/signing-key/rotate`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const body = await r.json().catch(() => null);
    if (!r.ok)
        throw Object.assign(Error(`the platform did not rotate the signing key (${r.status}${body?.need ? `: needs the ${body.need} scope` : body?.detail ? `: ${body.detail}` : body?.error ? `: ${body.error}` : ''})`), { status: r.status });
    return { account: body.account, generation: body.generation, fingerprint: keyFingerprint(body.publicKey) };
}
/** How long an upstream may take to answer a socket's upgrade before the page's socket is refused. */
const UPGRADE_ANSWER_MS = 20000;
const DROP_REQUEST = new Set(['authorization', 'cookie', 'host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding', 'origin', 'referer', 'x-commandagi-window', 'x-commandagi-credential', 'upgrade', 'keep-alive', 'proxy-connection']);
const DROP_RESPONSE = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie', 'keep-alive']);
export const DEFAULT_API = 'https://api.commandagi.com';
const KEY = /^cagi_[A-Za-z0-9_-]{8,200}$/;

/**
 * The answer the local `wrangler dev` proxy gives a request it could not hand to the worker: workerd closed the
 * pooled connection, and wrangler sends `503`, `retry-after: 0`, and this text. The request never reached the worker,
 * so sending it again is not a second command. A deployed worker's proxy does not answer it, so the retry is limited
 * to a loopback origin — the only place the host meets `wrangler dev` (a developer's `make dev-api`).
 */
const UNDELIVERED = /^Your worker restarted mid-request/;
const loopback = url => /^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname);

/** `doFetch`, sending a request to a loopback origin again while the worker's proxy says it never got it (3 tries). */
export function retryingFetch(doFetch = globalThis.fetch) {
    return async function network(input, init) {
        if (typeof input !== 'string' && !(input instanceof URL))
            return doFetch(input, init);
        let url;
        try { url = new URL(String(input)); }
        catch { return doFetch(input, init); }
        if (!loopback(url))
            return doFetch(input, init);
        for (let attempt = 1; ; attempt++) {
            const r = await doFetch(input, init);
            if (attempt >= 3 || !(r?.status === 503 && r.headers?.get('retry-after') === '0' && UNDELIVERED.test(await r.clone().text())))
                return r;
        }
    };
}

const LIMIT = 64 * 1024 * 1024;
const REFRESH_MS = 30_000;
const PREFIX = /^\/platform\/v1\//;
const PUBLIC_PREFIX = /^\/platform\/public\//;

/** The web origin that serves /oauth/authorize (the sign-in and the consent page): env, else the API's app host. */
export function webOrigin(api, env = process.env) {
    if (env.COMMANDAGI_WEB_URL)
        return new URL(env.COMMANDAGI_WEB_URL).origin;
    const u = new URL(api);
    const port = u.port ? `:${u.port}` : '';
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
        return `${u.protocol}//${u.hostname}:3000`;
    if (/^api-dev\./.test(u.hostname))
        return `${u.protocol}//app-dev.${u.hostname.slice(8)}${port}`;
    if (/^api\./.test(u.hostname))
        return `${u.protocol}//app.${u.hostname.slice(4)}${port}`;
    throw Object.assign(Error('set COMMANDAGI_WEB_URL: no sign-in page is known for this platform'), { status: 422 });
}

/** The platform API origin (no trailing slash): env, then host.json `baseUrl`, then the default. https, or loopback. */
export function apiOrigin(env = {}, saved = {}) {
    const raw = env.COMMANDAGI_BASE_URL || saved?.baseUrl || DEFAULT_API;
    const u = new URL(raw);
    if (u.protocol !== 'https:' && !/^((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1)$/i.test(u.hostname))
        throw Error(`the platform API must be https: ${raw}`);
    return u.origin;
}

/** The upstream path for a page path, null when it is not a platform route, false when it is refused (pure). */
export function upstreamPath(pathname) {
    const m = /^\/platform\/v1\/(.*)$/.exec(pathname);
    if (!m)
        return null;
    const segments = m[1].split('/');
    if (segments[0] === 'internal' || segments.some(s => s === '..' || s === '.'))
        return false;
    return '/v1/' + m[1];
}

/**
 * The public door (`/platform/public/<path>`): the platform's `/public/` routes, forwarded with NO credential and no
 * cookie. The contract's anonymous acts use it (docs/coordination-contract.md § anonymous voice): an act that must not
 * say who sent it cannot go through `/platform/v1`, which always carries the signed-in account's key. It reaches only
 * the platform's public routes.
 */
export function publicUpstream(pathname) {
    const m = /^\/platform\/public\/(.*)$/.exec(pathname);
    if (!m)
        return null;
    if (!m[1].startsWith('public/') || m[1].split('/').some(s => s === '..' || s === '.'))
        return false;
    return '/v1/' + m[1];
}

/**
 * Whether a page path is a platform socket the door dials upstream (pure): realtime (`rt/…`), a Drive file's
 * DocSync socket (`drive/<id>/collab`), a file's live session by its path (`accounts/<id>/live/<path>`) or a 3D
 * document's session (`kernels/3d/session`), or a presence room of the Matrix (`together/…/live`, docs/matrix/together.md).
 */
export function socketPath(pathname) {
    return /^\/platform\/v1\/(rt\/[^?#]+|drive\/[^/?#]+\/collab|accounts\/[^/?#]+\/live\/[^?#]+|shares\/[0-9A-Za-z]{22}\/live|kernels\/3d\/session|together\/(?:places\/\d{1,2}\/\d{1,7}\/\d{1,7}|sessions\/[A-Z2-9]{8})\/live)$/.test(String(pathname ?? '')) && upstreamPath(pathname) !== false;
}
/** Why a request did not come from the page itself, or null (pure). */
export function foreignRequest(headers) {
    const host = headers.host ?? '';
    if (headers.origin && headers.origin !== `http://${host}`)
        return 'platform requests must come from the commandagi page';
    const site = headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none')
        return 'platform requests must come from the commandagi page';
    return null;
}

/** What an account key holds: a sign-in's key has `operator`; `*` and `manager` reach more. */
const ACCOUNT_SCOPES = ['*', 'operator', 'manager'];

/**
 * Why a key's record cannot be this machine's account key, or null. The account key is the long-lived key a sign-in
 * makes. A one-use key, a revoked or expired one, and a key narrower than the account key (a `share` key) is a key
 * for one act: it is held in memory for that act and never written to host.json.
 */
export function accountKeyRefusal(record, now = Date.now()) {
    if (!record)
        return null;
    if (record.oneUse === true || record.maxUses === 1)
        return 'it is a one-use key, made for one act';
    if (record.revokedAt)
        return 'it is revoked';
    if (typeof record.expiresAt === 'number' && record.expiresAt <= now)
        return 'it has expired';
    const scopes = Array.isArray(record.scopes) ? record.scopes : [];
    if (!scopes.some(s => ACCOUNT_SCOPES.includes(s)))
        return `its scopes (${scopes.join(', ') || 'none'}) are narrower than the account key's (operator)`;
    return null;
}

/**
 * Refuse, naming why, a key that is not an account key. The platform's record of the key is read with the key itself
 * (`GET /v1/me/api-keys`); a key that cannot list its own record is narrower than an account key. A key the listing
 * does not name (a session token) or an unreachable platform decides nothing here: the sign-in verified the key.
 */
async function assertAccountKey(api, apiKey, net) {
    let r;
    try {
        r = await net(`${api}/v1/me/api-keys`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    }
    catch {
        return;
    }
    const refuse = why => { throw Object.assign(Error(`host.json keeps only this machine's account key; this key is refused because ${why}`), { status: 409, refused: true }); };
    if (r.status === 401 || r.status === 403)
        refuse('it cannot read its own record, so it is narrower than the account key');
    if (!r.ok)
        return;
    const { keys } = await r.json().catch(() => ({}));
    const record = Array.isArray(keys) ? keys.find(k => typeof k?.prefix === 'string' && apiKey.startsWith(k.prefix)) : null;
    const why = accountKeyRefusal(record);
    if (why)
        refuse(why);
}

/**
 * → { credential(), status({ fresh }), signIn(apiKey), adopt(apiKey), signOut(), onChange(fn), handle(req, res, pathname, { guard }),
 *     upgrade(req, socket, head) }
 * `adopt(apiKey)` keeps a key an embedder already verified (the desktop app's OAuth sign-in and token refresh).
 * `fetch` and `request` are injectable for tests. `door()` → { api, apiKey } | null: where the page's platform
 * requests and sockets go in place of the cloud (the local platform while it runs, ./local-platform.mjs). Sign-in and
 * the account's status always ask the cloud.
 */
export function createAccount({ env = process.env, userDir, fetch: doFetch = globalThis.fetch, request = null, door = () => null } = {}) {
    // The host's every request to the platform, including the door's forward of a page's: a local `wrangler dev`
    // that never handed one to the worker says so, and the host asks again rather than failing the page.
    const net = retryingFetch(doFetch);
    const file = path.join(env.COMMANDAGI_CONFIG_DIR || userDir, 'host.json');
    const readSaved = () => readFile(file, 'utf8').then(JSON.parse, () => ({}));
    const listeners = new Set();
    let cached = null;
    /** { api, apiKey, source }: the one credential this host acts with (apiKey null when signed out). */
    async function credential() {
        const saved = await readSaved(), api = apiOrigin(env, saved);
        // A key given through the environment is held by this process only. host.json's account key is written by a
        // sign-in alone: a one-use or short-lived key made for one act must never replace it (2026-11-06: a one-use
        // share key did, and every caller of this machine's host got 401).
        if (env.COMMANDAGI_API_KEY)
            return { api, apiKey: env.COMMANDAGI_API_KEY, source: 'env' };
        if (typeof saved.apiKey === 'string' && saved.apiKey)
            return { api, apiKey: saved.apiKey, source: 'saved' };
        return { api, apiKey: null, source: null };
    }
    /** Who the key is, from the platform: /v1/me, filled in from /v1/users/:id where it answers. */
    async function whoIs(api, apiKey) {
        const headers = { authorization: `Bearer ${apiKey}`, accept: 'application/json' };
        const me = await net(`${api}/v1/me`, { headers, signal: AbortSignal.timeout(8000) });
        if (!me.ok)
            throw Object.assign(Error(`the platform refused this key (${me.status})`), { status: me.status === 401 || me.status === 403 ? 401 : 502, refused: true });
        const m = await me.json();
        const user = await net(`${api}/v1/users/${encodeURIComponent(m.id)}`, { headers, signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null, () => null);
        const u = user?.user ?? user ?? {};
        return { id: String(m.id ?? ''), handle: u.handle ?? m.handle ?? null, name: u.name ?? m.name ?? null, email: u.email ?? null, isAdmin: !!m.isAdmin, timezone: m.timezone ?? null, locale: m.locale ?? null, flags: m.flags ?? null };
    }
    async function status({ fresh = false } = {}) {
        const { api, apiKey, source } = await credential();
        if (!apiKey)
            return { state: 'off', api, source, reason: 'no platform account on this host: sign in', ...(await accountPages(api)) };
        if (!fresh && cached && cached.key === apiKey && cached.api === api && Date.now() - cached.at < 60_000)
            return cached.value;
        let value;
        try {
            // `web`: the platform's site, whose pages a provider's sign-in returns to (the Money app's bank connect).
            let web = null;
            try { web = webOrigin(api, env); } catch { /* no site known: a page that needs one says so */ }
            value = { state: 'linked', api, source, ...(web ? { web } : {}), account: await whoIs(api, apiKey) };
            await remember(api, apiKey, source, value.account.id);
        }
        catch (e) {
            value = e.refused ? { state: 'off', api, source, reason: e.message, ...(await accountPages(api)) } : { state: 'unreachable', api, source, reason: `the platform did not answer: ${e.message}` };
        }
        cached = { key: apiKey, api, at: Date.now(), value };
        return value;
    }
    const changed = async () => {
        cached = null;
        const c = await credential();
        for (const fn of listeners)
            try {
                await fn(c);
            }
            catch { /* a listener's failure is its own (the platform link reports it in its state) */ }
    };
    /**
     * Keep `apiKey` (and its account name, when known) in host.json (0600), or remove both when null. Tell the
     * listeners.
     */
    async function keep(apiKey, account = null) {
        if (apiKey)
            await assertAccountKey(apiOrigin(env, await readSaved()), apiKey, net);
        // host.json is shared with the platform link and the network: change these keys on the file as it is at write
        // time (versions.mjs), owner-only. A new key drops the old key's account name until the host learns the new one.
        await updateJsonFile(file, ({ apiKey: _old, account: _was, ...rest }) => (apiKey ? { ...rest, apiKey, ...(account ? { account } : {}) } : rest), { mode: 0o600 });
        await changed();
    }
    let envAccount = null;
    /**
     * The platform said who the key is: keep its cloud name beside the key in host.json (never beside another key).
     * The first time this host learns it is that account — a sign-in, the desktop's OAuth, or a key given in the
     * environment — it also trusts that account's public signing key (principals.json). Then the account credentials
     * that the cloud signs for the account's people and agents (`cagc.`, docs/devices.md) verify here, for the grants
     * that account made and no others. An owner may untrust it again (`commandagi grant untrust`). Only learning the
     * account anew trusts it again.
     */
    async function remember(api, apiKey, source, id) {
        const name = cloudAccount(id);
        if (!name)
            return;
        if (source === 'env')
            envAccount = { apiKey, name };
        if (source !== 'saved' && source !== 'env')
            return;
        let learned = false;
        await updateJsonFile(file, current => current.apiKey === apiKey && current.account !== name ? (learned = true, { ...current, account: name }) : undefined, { mode: 0o600 }).catch(() => { });
        if (learned)
            await trustOwnKey(api, apiKey, name).catch(() => { });
    }
    /**
     * Trust `account`'s public signing key here (GET /v1/accounts/:id/signing-key): false when the platform has none,
     * 'same' when that key is already trusted, 'changed' when it is trusted now (the account rotated its key).
     */
    async function trustOwnKey(api, apiKey, account) {
        const r = await net(`${api}/v1/accounts/${encodeURIComponent(account)}/signing-key`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (!r.ok)
            return false;
        const { publicKey } = await r.json();
        const principals = credentialsPath(userDir);
        const doc = await readFile(principals, 'utf8').then(JSON.parse, () => ({ accounts: [] }));
        if ((doc.accounts ?? []).some(a => a.account === account && a.publicKey === publicKey))
            return 'same';
        await trustAccount(principals, { account, publicKey });
        return 'changed';
    }
    /**
     * The account rotated its signing key (`POST /v1/accounts/:id/signing-key/rotate`): a credential this host cannot
     * verify names its own account, so ask the platform for the account's key again. Only this host's own account, only
     * with the key this host is signed in with, and at most once in half a minute. So a stranger who sends credentials
     * that do not verify cannot make this host ask the platform on every one. → whether a new key is trusted now.
     */
    let lastRefresh = 0;
    async function refreshKey(target) {
        if (!target || target !== await localAccount() || Date.now() - lastRefresh < REFRESH_MS)
            return false;
        lastRefresh = Date.now();
        const { apiKey } = await credential();
        if (!apiKey)
            return false;
        return (await trustOwnKey(apiOrigin(env, await readSaved()), apiKey, target).catch(() => false)) === 'changed';
    }
    /**
     * An account rotated its signing key (`POST /accounts/:id/signing-key/rotate`): replace a key this host already
     * trusts for its own account with the key the account signs with now. It adds no trust: a host that never trusted
     * the account, or that untrusted it on purpose (`commandagi grant untrust`), stays as it is. Returns whether the
     * trusted key changed. The host runs it at start and each time its platform link connects; it reads one public key.
     */
    async function refreshOwnKey() {
        const { apiKey } = await credential();
        const account = (await readSaved()).account ?? envAccount?.name;
        if (!apiKey || !cloudAccount(String(account ?? '').replace(/^acct:user:/, '')))
            return false;
        const principals = credentialsPath(userDir);
        const doc = await readFile(principals, 'utf8').then(JSON.parse, () => ({ accounts: [] }));
        const trusted = (doc.accounts ?? []).find(a => a.account === account);
        if (!trusted)
            return false;
        const r = await net(`${apiOrigin(env, await readSaved())}/v1/accounts/${encodeURIComponent(account)}/signing-key`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (!r.ok)
            return false;
        const { publicKey } = await r.json();
        if (typeof publicKey !== 'string' || !publicKey || trusted.publicKey === publicKey)
            return false;
        await trustAccount(principals, { account, publicKey });
        return true;
    }
    /**
     * The local account's name (docs/devices.md § standing grants): `acct:user:<id>` while linked, `account:<os user>`
     * on a host never signed in (or one whose platform cannot say who its key is right now and never said before).
     */
    async function localAccount() {
        const { apiKey, source } = await credential();
        if (!apiKey)
            return osAccount();
        const saved = await readSaved();
        if ((source === 'saved' || source === 'env') && saved.apiKey === apiKey && cloudAccount(String(saved.account ?? '').replace(/^acct:user:/, '')) === saved.account)
            return saved.account;
        if (source === 'env' && envAccount?.apiKey === apiKey)
            return envAccount.name;
        const s = await status();
        return s.state === 'linked' ? cloudAccount(s.account.id) ?? osAccount() : osAccount();
    }
    /** Verify the token a completed browser sign-in returned, then keep it in host.json. */
    async function signIn(apiKey) {
        if (env.COMMANDAGI_API_KEY)
            throw Object.assign(Error('this host takes its account from COMMANDAGI_API_KEY; unset it to sign in here'), { status: 409 });
        if (typeof apiKey !== 'string' || !KEY.test(apiKey))
            throw Object.assign(Error('the platform returned no account key'), { status: 502 });
        const api = apiOrigin(env, await readSaved());
        const me = await whoIs(api, apiKey);
        await keep(apiKey, cloudAccount(me.id));
        if (cloudAccount(me.id))
            await trustOwnKey(api, apiKey, cloudAccount(me.id)).catch(() => { });
        // Signing a host in is its person's act on it: the host claims its id then. Another person's claim stays theirs,
        // and this host's registration says so when one of its principals would cross.
        await claimHost({ api, apiKey, hostId: (await readSaved()).hostId, fetch: doFetch }).catch(() => { });
        return status({ fresh: true });
    }
    const CLIENT_ID = 'commandagi-desktop';
    const SIGN_IN_MS = 5 * 60_000;
    let pending = null;
    /**
     * What the sign-in dialog offers when signed out: the platform's create-account and password-reset pages and its
     * OAuth providers (Auth.js `/api/auth/providers`, read once per process); none when no web origin is known.
     */
    async function accountPages(api) {
        let web;
        try {
            web = webOrigin(api, env);
        }
        catch {
            return { password: true };
        }
        return { password: true, signUp: `${web}/signup`, forgotPassword: `${web}/forgot-password`, providers: await signInProviders(web) };
    }
    let providersP = null;
    function signInProviders(web) {
        providersP ??= net(`${web}/api/auth/providers`, { signal: AbortSignal.timeout(5000) })
            .then(r => r.ok ? r.json() : {})
            .then(all => Object.values(all ?? {}).filter(p => p?.type === 'oauth' || p?.type === 'oidc').map(p => ({ id: String(p.id), name: String(p.name ?? p.id) })))
            .catch(() => { providersP = null; return []; });
        return providersP;
    }
    /**
     * Start a browser sign-in: bind a loopback port, answer with the authorize URL. When the browser returns the code,
     * exchange it (PKCE) and keep the token as a sign-in keeps it. A second start replaces the first.
     */
    async function beginSignIn({ provider = null } = {}) {
        if (env.COMMANDAGI_API_KEY)
            throw Object.assign(Error('this host takes its account from COMMANDAGI_API_KEY; unset it to sign in here'), { status: 409 });
        const api = apiOrigin(env, await readSaved()), web = webOrigin(api, env);
        pending?.close();
        const b64 = buf => buf.toString('base64url');
        const verifier = b64(randomBytes(32)), state = b64(randomBytes(16));
        const server = http.createServer(async (req, res) => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (url.pathname !== '/callback')
                return res.writeHead(404).end();
            const code = url.searchParams.get('code');
            let failure = url.searchParams.get('error') || (!code ? 'no_code' : url.searchParams.get('state') !== state ? 'state_mismatch' : null);
            if (!failure)
                try {
                    const r = await net(`${api}/v1/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: CLIENT_ID, redirect_uri: redirectUri, code_verifier: verifier }), signal: AbortSignal.timeout(10000) });
                    const token = await r.json().catch(() => ({}));
                    if (!r.ok || !token.access_token)
                        throw Error(token.error ?? `token ${r.status}`);
                    await signIn(token.access_token);
                }
                catch (e) {
                    failure = e.message;
                }
            res.writeHead(failure ? 400 : 200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><meta charset="utf-8"><title>CommandAGI</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0a0a0a;color:#fafafa"><p>${failure ? 'Sign-in failed. You can close this tab.' : 'Signed in. You can close this tab.'}</p><script>setTimeout(()=>window.close(),1500)</script>`);
            close();
        });
        let timer = null;
        const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections?.(); if (pending?.close === close)
            pending = null; };
        await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
        timer = setTimeout(close, SIGN_IN_MS);
        pending = { close };
        const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
        const authorize = new URL(`${web}/oauth/authorize`);
        for (const [k, v] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirectUri, scope: 'operator', code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state }))
            authorize.searchParams.set(k, v);
        // A provider chosen in the dialog: the platform's log-in page starts that provider at once, then authorizes.
        if (provider && (await signInProviders(web)).some(p => p.id === provider)) {
            const login = new URL(`${web}/login`);
            login.searchParams.set('provider', provider);
            login.searchParams.set('callbackUrl', authorize.pathname + authorize.search);
            return { authorizeUrl: login.toString() };
        }
        return { authorizeUrl: authorize.toString() };
    }
    /** Trade the account's email and password for its key at the platform's token endpoint, then keep the key. */
    async function signInWithPassword({ email, password } = {}) {
        if (env.COMMANDAGI_API_KEY)
            throw Object.assign(Error('this host takes its account from COMMANDAGI_API_KEY; unset it to sign in here'), { status: 409 });
        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password)
            throw Object.assign(Error('an email and a password are needed'), { status: 422 });
        const api = apiOrigin(env, await readSaved());
        const r = await net(`${api}/v1/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'password', client_id: CLIENT_ID, username: email.trim(), password, scope: 'operator' }), signal: AbortSignal.timeout(10000) });
        const token = await r.json().catch(() => ({}));
        if (r.status === 429)
            throw Object.assign(Error('too many sign-in attempts; try again in a minute'), { status: 429 });
        if (token.error === 'invalid_grant')
            throw Object.assign(Error('wrong email or password'), { status: 401 });
        if (!r.ok || !token.access_token)
            throw Object.assign(Error(`the platform did not sign in (${token.error_description ?? token.error ?? r.status})`), { status: 502 });
        return signIn(token.access_token);
    }
    /** A key the embedder verified itself (an OAuth sign-in or refresh): keep it as a sign-in here keeps it. */
    async function adopt(apiKey) {
        if (env.COMMANDAGI_API_KEY)
            throw Object.assign(Error('this host takes its account from COMMANDAGI_API_KEY'), { status: 409 });
        if (typeof apiKey !== 'string' || !apiKey)
            throw Object.assign(Error('no key to keep'), { status: 422 });
        if ((await readSaved()).apiKey === apiKey)
            return;
        await keep(apiKey);
        await claimHost({ api: apiOrigin(env, await readSaved()), apiKey, hostId: (await readSaved()).hostId, fetch: doFetch }).catch(() => { });
    }
    async function signOut() {
        if (env.COMMANDAGI_API_KEY)
            throw Object.assign(Error('this host takes its account from COMMANDAGI_API_KEY'), { status: 409 });
        await keep(null);
    }
    const answer = (res, code, body) => { res.setHeader('Content-Type', typeof body === 'string' ? 'text/plain' : 'application/json'); res.writeHead(code); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    const readBody = async (req, limit) => {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
            size += c.length;
            if (size > limit)
                throw Object.assign(Error('too large'), { status: 413 });
            chunks.push(c);
        }
        return Buffer.concat(chunks);
    };
    /**
     * Handles /platform.json and /platform/v1/*; false for anything else.
     * `guard(req)` → [status, message] | null.
     */
    async function handle(req, res, pathname, { guard = () => null } = {}) {
        if (pathname === '/platform.json') {
            const refused = foreignRequest(req.headers);
            if (refused)
                return answer(res, 403, { error: refused }), true;
            try {
                if (req.method === 'GET')
                    return answer(res, 200, { ...await status({ fresh: /[?&]fresh=1/.test(req.url ?? '') }), flags: hostFlags() }), true;
                if (req.method !== 'POST' && req.method !== 'DELETE')
                    return answer(res, 405, 'GET, POST or DELETE'), true;
                const denied = guard(req);
                if (denied)
                    return answer(res, denied[0], denied[1]), true;
                if (req.method === 'POST' && /^application\/json/.test(req.headers['content-type'] ?? ''))
                    return answer(res, 200, await signInWithPassword(JSON.parse((await readBody(req, 16 * 1024)).toString() || '{}'))), true;
                if (req.method === 'POST')
                    return answer(res, 200, await beginSignIn({ provider: new URL(req.url ?? '/', 'http://host').searchParams.get('provider') })), true;
                await signOut();
                return answer(res, 200, await status()), true;
            }
            catch (e) {
                return answer(res, e.status ?? 502, e.status ? e.message : `platform unreachable: ${e.message}`), true;
            }
        }
        const pub = publicUpstream(pathname);
        const up = pub ?? upstreamPath(pathname);
        if (up === null)
            return false;
        if (up === false)
            return answer(res, 403, { error: 'forbidden' }), true;
        const refused = foreignRequest(req.headers);
        if (refused)
            return answer(res, 403, { error: refused }), true;
        const { api, apiKey } = door() ?? await credential();
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers))
            if (!DROP_REQUEST.has(k) && !k.startsWith('sec-') && typeof v === 'string')
                headers.set(k, v);
        // With no credential the request goes as a signed-out visitor's did: uncredentialed. The platform then answers
        // only what it answers anyone (the public marketplace, worldview feeds) and refuses the rest itself. The public
        // door never carries the credential, whoever is signed in here.
        if (apiKey && !pub)
            headers.set('authorization', `Bearer ${apiKey}`);
        const method = (req.method ?? 'GET').toUpperCase();
        let body;
        if (method !== 'GET' && method !== 'HEAD') {
            try {
                body = await readBody(req, LIMIT);
            }
            catch (e) {
                return answer(res, e.status ?? 400, { error: e.message }), true;
            }
        }
        // Send the page's own spelling of the path and query (still percent-encoded) upstream unchanged.
        const raw = (req.url ?? '/').replace(pub ? PUBLIC_PREFIX : PREFIX, '');
        let upstream;
        try {
            upstream = await net(`${api}/v1/${raw}`, { method, headers, body, redirect: 'manual' });
        }
        catch (e) {
            return answer(res, 502, { error: 'platform_unreachable', message: e.message }), true;
        }
        upstream.headers.forEach((v, k) => { if (!DROP_RESPONSE.has(k.toLowerCase()))
            res.setHeader(k, v); });
        res.writeHead(upstream.status);
        if (!upstream.body || method === 'HEAD')
            return res.end(), true;
        Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
        return true;
    }
    /** A WebSocket upgrade to a platform socket (socketPath): dial upstream with the credential, pipe both ways. */
    function upgrade(req, socket, head) {
        const pathname = (req.url ?? '').split('?')[0];
        if (!pathname.startsWith('/platform/v1/'))
            return false;
        const refuse = (code, text) => { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
        if (!LOOPBACK_HOST.test(req.headers.host ?? '') || foreignRequest(req.headers))
            return refuse(403, 'Forbidden'), true;
        void Promise.resolve(door() ?? credential()).then(({ api, apiKey }) => {
            const shareSocket = /^\/platform\/v1\/shares\/[0-9A-Za-z]{22}\/live$/.test(pathname);
            if (!apiKey && !shareSocket)
                return refuse(401, 'Unauthorized');
            if (!socketPath(pathname))
                return refuse(403, 'Forbidden');
            const url = new URL(api + req.url.slice('/platform'.length));
            // A link's socket is anonymous: the link is its authority, and this host's key stays here.
            if (shareSocket)
                url.searchParams.delete('token');
            else
                url.searchParams.set('token', apiKey);
            const headers = { host: url.host, connection: 'Upgrade', upgrade: 'websocket' };
            for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions', 'user-agent'])
                if (req.headers[k])
                    headers[k] = req.headers[k];
            const open = request ?? (url.protocol === 'https:' ? https.request : http.request);
            const out = open(url, { method: 'GET', headers });
            // An upstream that takes the connection and never answers the upgrade (a worker or an object that hangs) is
            // refused, so the page's socket closes and dials again: a page waits on an unanswered handshake with no limit
            // of its own. 20 s is far above a cold thread object's answer (130-200 ms on the local platform under load).
            const silent = setTimeout(() => { out.destroy(); refuse(504, 'Gateway Timeout'); }, UPGRADE_ANSWER_MS);
            silent.unref?.();
            for (const settled of ['upgrade', 'response', 'error'])
                out.once(settled, () => clearTimeout(silent));
            out.on('upgrade', (ures, usock, uhead) => {
                const lines = [`HTTP/1.1 101 ${ures.statusMessage || 'Switching Protocols'}`];
                for (let i = 0; i < ures.rawHeaders.length; i += 2)
                    if (ures.rawHeaders[i].toLowerCase() !== 'set-cookie')
                        lines.push(`${ures.rawHeaders[i]}: ${ures.rawHeaders[i + 1]}`);
                socket.write(lines.join('\r\n') + '\r\n\r\n');
                if (uhead?.length)
                    socket.write(uhead);
                if (head?.length)
                    usock.write(head);
                // One end gone, the other goes: a page cut without a Close (the host's close cuts its sockets) leaves no
                // socket open upstream.
                usock.on('error', () => socket.destroy());
                socket.on('error', () => usock.destroy());
                usock.on('close', () => socket.destroy());
                socket.on('close', () => usock.destroy());
                usock.pipe(socket).pipe(usock);
            });
            out.on('response', r => { refuse(r.statusCode ?? 502, r.statusMessage || 'Bad Gateway'); r.resume(); });
            out.on('error', () => refuse(502, 'Bad Gateway'));
            out.end();
        }, () => refuse(500, 'Internal Server Error'));
        return true;
    }
    /**
     * Register this host's principals with the platform by hash (registerPrincipals above). Register again only when
     * principals.json or the key changed since the last registration that went through (`force` registers anyway). The
     * host runs it at start, after a grant form issues a credential, and before a principal of this host crosses the relay.
     */
    let registered = null;
    async function registerOwnPrincipals({ force = false } = {}) {
        const { apiKey } = await credential();
        const saved = await readSaved(), principals = credentialsPath(userDir);
        const tokens = JSON.stringify((await readCredentials(principals)).principals.map(p => ({ principal: p.principal, hash: p.hash })));
        const mark = `${apiKey} ${saved.hostId} ${tokens}`;
        if (!force && registered === mark)
            return { registered: JSON.parse(tokens).length, unchanged: true };
        const r = await registerPrincipals({ api: apiOrigin(env, saved), apiKey, hostId: saved.hostId, account: saved.account, credentialsFile: principals, fetch: doFetch });
        registered = mark;
        return { registered: r.registered };
    }
    return { credential, status, localAccount, refreshKey, refreshOwnKey, registerOwnPrincipals, signIn, beginSignIn, adopt, signOut, onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }, handle, upgrade };
}

/**
 * `credentialFor` of the git door (./tools.mjs): a remote that acts as this host's account (`ACCOUNT_KEY`, the remote
 * `cloud` of a synced folder) gets the account key, which git reads from its own child's environment only; any other
 * remote's account is the secret store's (`<service>/<account>`).
 */
export function gitCredentials({ userDir, env = process.env, accountKey = async () => (await createAccount({ env, userDir }).credential()).apiKey }) {
    const credentialFor = async account => {
        if (account !== ACCOUNT_KEY)
            return accountFields(secretsPath(userDir), account, env);
        const key = await accountKey();
        return key ? { USERNAME: 'commandagi', TOKEN: key } : null;
    };
    /** The accounts a remote may name: `<service>/<account>` of the secret store that hold a TOKEN. Names only, never a value. */
    credentialFor.accounts = async () => Object.entries(await accountsHeld(secretsPath(userDir), env))
        .flatMap(([service, list]) => list.filter(a => a.enabled !== false && a.fields.TOKEN).map(a => `${service}/${a.name}`))
        .sort();
    return credentialFor;
}
