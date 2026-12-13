/**
 * A grant lives where the venue it governs lives (owner decision 2026-11-02; docs/devices.md § standing grants).
 *
 * This host runs the sim venue and the venues reached through a gateway on this computer (IBKR), and its grants file
 * (./grants.mjs) holds the grants for them. A platform venue (Alpaca, Coinbase, Kraken, Binance, Binance.US, Tradier) is
 * reached through the platform's integration proxy, which holds every venue write to the principal's standing market
 * grant on the platform (api-worker data/market-actions.ts `venueWriteRefusal`). So a grant for a platform venue is a
 * platform grant: the host's grant form, the CLI and the MCP tool make it through the platform's API
 * (`POST /v1/accounts/me/standing-grants`, a named principal's act recorded there with its principal), and an order,
 * a read-back, a cancel or an amendment on a platform venue is judged against the platform's grants. A grant in this
 * host's file never authorizes a platform order.
 *
 * The platform knows a host's principals by their platform names: the page's person is the signed-in account's person
 * (`person:<user id>`), and a host's agent is `agent:<name>@<host id>` (api-worker data/principal-tokens.ts
 * `exchangedPrincipal`). A principal that came with an account credential (`via: 'account'`) already has that name.
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VENUES } from '../../domain/world/venues.js';

/** Whether `venue` is reached through the platform (its grant is a platform grant), not run by this host. */
export const runsOnPlatform = venue => !!VENUES[venue]?.integration;

/** The page's person on this computer, as server.mjs names it. */
export const pagePrincipalHere = () => {
    try {
        return `person:${os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local'}`;
    }
    catch {
        return 'person:local';
    }
};

/**
 * The link's facts: the account this host is signed in as (`acct:user:<id>`: host.json's, else the platform's answer to
 * `GET /v1/me` through `send`) and this host's id (host.json).
 */
export async function hostLinkOf({ userDir, env = process.env, send = null }) {
    const saved = await readFile(path.join(env.COMMANDAGI_CONFIG_DIR || userDir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    let account = /^acct:user:[A-Za-z0-9._@-]{1,64}$/.test(String(saved.account ?? '')) ? saved.account : null;
    if (!account && send) {
        const me = await send({ method: 'GET', path: '/v1/me' }).catch(() => null);
        if (me?.status === 200 && /^[A-Za-z0-9._@-]{1,64}$/.test(String(me.json?.id ?? ''))) account = `acct:user:${me.json.id}`;
    }
    return { account, hostId: /^[a-z0-9][a-z0-9-]{0,47}$/.test(String(saved.hostId ?? '')) ? saved.hostId : null };
}

/**
 * The principal `who` is on the platform, or null when the platform knows no such principal of this account:
 * `who` is `{ principal, page?, via? }` (a verified identity of this host) or a principal's name.
 */
export function platformPrincipalOf(who, { account, hostId }) {
    const { principal, page = false, via = null } = typeof who === 'string' ? { principal: who } : who ?? {};
    if (typeof principal !== 'string') return null;
    if (via === 'account') return principal;
    const userId = /^acct:user:(.+)$/.exec(account ?? '')?.[1] ?? null;
    if (page || principal === pagePrincipalHere()) return userId ? `person:${userId}` : null;
    if (userId && principal === `person:${userId}`) return principal;
    if (/^agent:[^@\s]+@[a-z0-9][a-z0-9-]*$/.test(principal)) return principal;
    const agent = /^agent:([^@\s]+)$/.exec(principal);
    return agent && hostId ? `agent:${agent[1]}@${hostId}` : null;
}

const refuse = (message, status = 403) => Object.assign(Error(message), { status });

/** A platform grant row (api-worker GrantRow) in the shape this host reads a market grant in (./grants.mjs). */
function hostShape(row, hostPrincipal) {
    const m = row.market ?? {};
    return {
        id: row.id, principal: hostPrincipal, platformPrincipal: row.principal, on: 'platform',
        grantedBy: row.grantedBy, account: row.accountId, created: new Date(row.createdAt ?? Date.now()).toISOString(),
        folder: m.folder, venues: m.venues ?? [],
        ...(m.symbols?.length ? { symbols: m.symbols } : {}), ...(m.maxQty ? { maxQty: m.maxQty } : {}),
        ...(m.maxNotional ? { maxNotional: m.maxNotional } : {}), ...(m.perDay ? { perDay: m.perDay } : {}),
        ...(row.expiresAt ? { expires: new Date(row.expiresAt).toISOString() } : {}), ...(row.note ? { note: row.note } : {}),
    };
}

/**
 * The market grants in force that the platform holds for `principal` (its platform name), in this host's shape and
 * named by `hostPrincipal` (the name this host verified), so ./grants.mjs `authorizeOrder` and `authorizeCancel` read
 * them as they read a file's. `send({ method, path, body }) → { status, json }` is one call to the platform API.
 */
export async function platformMarketGrants(send, principal, hostPrincipal) {
    const r = await send({ method: 'GET', path: '/v1/accounts/me/standing-grants' }).catch(e => ({ status: 0, json: { error: e.message } }));
    if (r.status !== 200 || !Array.isArray(r.json?.grants))
        throw refuse(`could not read the account's market grants on the platform (${r.status}${r.json?.error ? `: ${r.json.error}` : ''}); nothing was sent`, 502);
    return r.json.grants.filter(g => g.market && g.principal === principal && g.inForce !== false && !g.revokedAt).map(g => hostShape(g, hostPrincipal));
}

/**
 * Every market grant in force on the account's platform, whoever it names, in this host's shape and marked
 * `on: 'platform'` (settings -> grants lists them beside the host's own, `on: 'host'`). `principal` is the platform's
 * name for the principal the grant names.
 */
export async function platformMarketGrantsListed(send) {
    const r = await send({ method: 'GET', path: '/v1/accounts/me/standing-grants' }).catch(e => ({ status: 0, json: { error: e.message } }));
    if (r.status !== 200 || !Array.isArray(r.json?.grants))
        throw refuse(`could not read the account's market grants on the platform (${r.status}${r.json?.error ? `: ${r.json.error}` : ''})`, 502);
    return r.json.grants.filter(g => g.market && g.inForce !== false && !g.revokedAt).map(g => hostShape(g, g.principal));
}

/**
 * Make a market grant on the platform for `principal` (its platform name): the platform records it with the principal
 * whose key this host is signed in with. → the grant in this host's shape (`on: 'platform'`).
 */
export async function makePlatformMarketGrant(send, { principal, hostPrincipal, folder, venues, symbols, maxQty, maxNotional, perDay, expires, note }) {
    const market = { folder, venues, ...(symbols?.length ? { symbols } : {}), ...(maxQty ? { maxQty } : {}), ...(maxNotional ? { maxNotional } : {}), ...(perDay ? { perDay } : {}) };
    const r = await send({ method: 'POST', path: '/v1/accounts/me/standing-grants', body: { principal, market, ...(expires ? { expiresAt: Date.parse(expires) } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) } })
        .catch(e => ({ status: 0, json: { error: e.message } }));
    if (r.status !== 201 || !r.json?.grant)
        throw refuse(`the platform did not make the market grant for ${venues.join(', ')} (${r.status}): ${r.json?.detail ?? r.json?.error ?? 'no answer'}`, r.status >= 400 && r.status < 500 ? r.status : 502);
    return hostShape(r.json.grant, hostPrincipal);
}

/** One call to the platform API with this host's account key → { status, json }. */
export function platformSender({ api, apiKey, fetch: doFetch = globalThis.fetch, timeoutMs = 15000 }) {
    return async ({ method, path: rel, body }) => {
        const res = await doFetch(new URL(rel, api), { method, headers: { accept: 'application/json', authorization: `Bearer ${apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs) });
        const text = await res.text().catch(() => '');
        let json = null;
        try { json = JSON.parse(text); } catch { /* the status decides */ }
        return { status: res.status, json };
    };
}

/**
 * This computer's link to the platform: { send, account, hostId }, or a refusal when it is signed out. `credential` is
 * the host's account credential ({ api, apiKey }: account.mjs `credential()`); without one it is read from the user level.
 */
export async function hostPlatform({ userDir, env = process.env, fetch: doFetch = globalThis.fetch, credential = null }) {
    const { api, apiKey } = credential ? await credential() : await (await import('./account.mjs')).createAccount({ env, userDir, fetch: doFetch }).credential();
    if (!apiKey) throw refuse('a grant for a platform venue is the platform\'s, and this host is not signed in to the platform: sign it in (the account menu of the workbench, or COMMANDAGI_API_KEY), then grant again', 409);
    const send = platformSender({ api, apiKey, fetch: doFetch });
    return { send, ...(await hostLinkOf({ userDir, env, send })) };
}
