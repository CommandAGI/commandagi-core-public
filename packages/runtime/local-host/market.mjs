/**
 * Orders from a market file (docs/formats.md § orders, § venues; the pure model is packages/domain/world/orders.js and
 * the venues packages/domain/world/venues.js).
 *
 * An order is an action under a standing market grant (./grants.mjs authorizeOrder): the principal is the one the
 * caller proved (the page's person at the page, an agent's credential over MCP), and the order is written into the
 * `<name>.market.tsx` (or `.py`, `.rs`) it was placed from BEFORE it goes anywhere — then what became of it. Each record
 * is one element written after the last one (domain/world/market-code.js): the bytes before it never change, so the
 * file only grows. A sim order is filled here
 * against the prices the file recorded (never a position anything holds). A paper or live order goes to one venue
 * account:
 *   - a platform venue (Alpaca, Coinbase, Kraken, Binance, Binance.US, Tradier): an account the person connected on the
 *     platform, through the platform's integration proxy, as the account this host is signed in as (`platform()` →
 *     { api, apiKey }; no key is in a record). The connection is chosen by the venue it is (venues.js
 *     venueOfConnection): a paper order never reaches a live account, and a named connection of another venue is
 *     refused before anything is recorded;
 *   - IBKR: the Client Portal Gateway on this computer (settings `market.ibkrGateway`), which the person logged in to a
 *     paper or a live account — its own `isPaper` must be the venue's.
 * A grant's daily bound is held from the count to the record (./grant-holds.mjs), so two orders at once take one place.
 * That lock holds over this computer only: where another computer writes the grant's folder too (a platform grant, or a
 * file in a folder synced with the cloud), the place is also taken at the platform, last before the record
 * (`placeAtPlatform`, POST /v1/trading/places); a refusal there, or no answer, is recorded as a note and places nothing.
 * Before the order is recorded, the symbol's rules at the venue are read and a ticket that breaks one is refused (the
 * price and quantity steps, the minimums, whether it trades now). Nothing is retried: a rejected, failed or unknown
 * order stays so, and a retry is a new order its principal decides on.
 *
 * Read-back (`sync`) asks the venue for the account, its positions and open orders, and for every pending order of the
 * file its state and executions; what changed is appended (order-updates and fills, `src: 'venue'`). Cancel is a safing
 * action (./grants.mjs authorizeCancel): recorded, then sent; the venue's 2xx is `requested`, and only a read-back says
 * the order was cancelled. An amendment of a resting order's quantity, limit and time in force is an order-like action:
 * the amended ticket keeps a market grant's venue and bounds, is recorded, then sent once; the venue's 2xx is
 * `requested` too, and only a read-back says the order rests as amended.
 *
 *   POST /market/order   { path, sym, side, qty, type, limit?, stop?, takeProfit?, stopLoss?, effect?, tif?, venue, connection? }  (the page, as its person)
 *   POST /market/sync    { path?, venue, connection? }
 *   POST /market/cancel  { path, order? | ref + venue (+ sym at Binance), connection? }
 *   POST /market/amend   { path, order, qty?, limit?, tif?, connection? }
 *   GET  /market/venues  → [{ id, mode, label, tif, available, connections?, reason? }]
 *   MCP  market_venues, market_order, market_account, market_cancel, market_amend (./mcp.mjs)
 */
import { readFile, writeFile, open, readdir, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import https from 'node:https';
import path from 'node:path';
import { readGrants, authorizeOrder, authorizeCancel } from './grants.mjs';
import { runsOnPlatform, hostLinkOf, platformPrincipalOf, platformMarketGrants } from './platform-grants.mjs';
import { createGrantHolds } from './grant-holds.mjs';
import { parseMarket, isMarketPath, validateMarketRecord, accountRecord, accountOf, sameAccountReading, marketLanguage } from '../../domain/world/market.js';
import { appendMarketText } from '../../domain/world/market-code.js';
import { validateTicket, orderRecord, orderUpdate, cancelRecord, cancelUpdate, amendRecord, amendUpdate, amendRefusal, amendedTicket, simFill, notionalOf, lastPriceOf, ordersOf, isPending, reconcile, FINAL_STATES, exitToCancel, entryRests } from '../../domain/world/orders.js';
import { VENUES, venueIds, venueSession, venueOfConnection, platformCall, rulesRefusal, VenueError } from '../../domain/world/venues.js';
import { parseJsonc, mergeSettings } from '../../domain/world/settings.js';

const DAY = 86400000;
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const NOT_SIGNED_IN = 'this host is not signed in to the platform, where venue accounts are connected; nothing was placed';

/**
 * `here` (./here.mjs) is the folder a call is about, `files` (./catalog.mjs) what turns a name into an address, `dirs`
 * this computer's global and user levels (its settings).
 */
export function createMarket({ dirs, here, files, grantsFile, platform = async () => ({ api: null, apiKey: null }), now = () => Date.now(), fetchImpl = fetch, publicFetch = fetchImpl, timeoutMs = 15000 }) {
    const holds = createGrantHolds(grantsFile);
    /** A market file between two writes: a read beside a write can see it short, and a short count lets an order past the bound. */
    const written = file => holds.appending(file, () => readFile(file, 'utf8'));
    /** The market file a call names (an address, an absolute path, or a path in the call's folder) → { file, at }. */
    async function fileOf(rel) {
        if (typeof rel !== 'string' || !isMarketPath(rel))
            throw refuse('path names a market file (<name>.market.tsx, .market.py or .market.rs): an address, or a path in the folder');
        const at = files.addressFor(rel, here.folder());
        if (!here.writable(at)) throw refuse(`${at} is read-only on this host: place orders from a market file of your own`, 403);
        const file = here.pathOf(at);
        if (!await stat(file).then(s => s.isFile(), () => false)) throw refuse(`${at} does not exist`, 404);
        return { file, at };
    }
    /**
     * Write records into the file under its lock, which holds over every process of this computer: each validated, each
     * at a time that never goes backwards, each one element after the last. Only the file's closing is written again, at the offset it started at, so a reader that
     * holds the file reads only what changed. A file whose text does not read takes nothing (what it holds would be
     * lost), and so an order into it is refused before it goes anywhere.
     */
    // `records` may be a function of the file's records read under the lock: what a read-back adds is what the file does
    // not hold yet, so two read-backs at once never record one fill twice. → the records written (none: nothing written).
    async function append(file, records, { atLeast = false } = {}) {
        return holds.appending(file, async () => {
            const text = await readFile(file, 'utf8');
            const { records: have } = parseMarket(text, file);
            const adding = typeof records === 'function' ? records(have) : records;
            if (!adding.length) return [];
            const last = have.length ? Date.parse(have.at(-1).t) : -Infinity;
            let t = now();
            if (t < last) {
                if (!atLeast) throw refuse(`the file's last record (${new Date(last).toISOString()}) is later than now; an order cannot be recorded before it`, 409);
                t = last; // an outcome (or a safing cancel) is recorded whatever the clock says: never back past the file
            }
            const lines = adding.map(r => validateMarketRecord({ t: new Date(t).toISOString(), ...r }));
            let next;
            try {
                next = appendMarketText(text, marketLanguage(file), lines, { name: path.basename(file).replace(/\.market\.\w+$/i, '') });
            }
            catch (e) {
                throw refuse(e.message, 409);
            }
            if (next.at === 0) await writeFile(file, next.text);
            else {
                const handle = await open(file, 'r+');
                try {
                    await handle.write(Buffer.from(next.text.slice(next.at), 'utf8'), 0, undefined, Buffer.byteLength(text.slice(0, next.at), 'utf8'));
                }
                finally {
                    await handle.close();
                }
            }
            return lines;
        });
    }
    /**
     * Orders placed under grant `g` in the last 24 hours, in EVERY market file of the folder it names (one grant, one
     * count), stopping once its bound is reached. A file that cannot be read stops the order instead of counting as no
     * orders: a count that is short would let the grant place more a day than it allows, so the bound is trusted only
     * when the count is complete. A folder or a file that is gone (ENOENT) holds no orders.
     */
    async function placedUnder(g, pairs = []) {
        const t = now();
        let n = 0, dir;
        try { dir = here.pathOf(copyOf(g.folder, pairs)); } catch { return 0; }
        const uncounted = (what, e) => refuse(`${what} (${e?.code ?? e?.message}), so the orders placed under the grant cannot be counted; nothing was placed`, 409);
        const names = await readdir(dir, { recursive: true }).catch(e => { if (e?.code === 'ENOENT') return []; throw uncounted(`the market files of the grant's folder ${g.folder} cannot be listed`, e); });
        for (const rel of names.filter(p => isMarketPath(p) && !p.split(path.sep).some(s => s === 'node_modules' || s.startsWith('.')))) {
            const text = await written(path.join(dir, rel)).catch(e => { if (e?.code === 'ENOENT') return ''; throw uncounted(`the market file ${rel} of the grant's folder cannot be read`, e); });
            const read = parseMarket(text, rel);
            // A file a writer has not finished, or whose text does not read, cannot be counted: the bound is trusted only
            // when the count is complete.
            if (read.open || (text.trim() && read.problems.length && !read.records.length)) throw uncounted(`the market file ${rel} of the grant's folder does not read`, { message: read.problems[0]?.message ?? 'not finished' });
            for (const r of read.records) if (r.kind === 'order' && r.grant === g.id && t - Date.parse(r.t) < DAY) n++;
            if (g.perDay !== undefined && g.perDay !== null && n >= g.perDay) return n;
        }
        return n;
    }

    // ─── the day's places at one authority ────────────────────────────────────────────────────────────────────────
    /** The pairs of `host.sync` (this computer's settings: its global, then its user level; never a folder's). */
    const syncPairs = async () => {
        const pairs = (await hostSettings()).get('host.sync');
        return Array.isArray(pairs) ? pairs : [];
    };
    const trimmed = a => String(a ?? '').replace(/\/+$/, '');
    /** The cloud address of `at` when it is a cloud file or lies in a folder this host syncs with the cloud, else null. */
    const cloudOf = (at, pairs) => {
        if (at.startsWith('cloud://')) return at;
        for (const p of pairs) {
            const local = trimmed(p?.folder), cloud = trimmed(p?.with);
            if (local && cloud.startsWith('cloud://') && (at === local || at.startsWith(`${local}/`))) return cloud + at.slice(local.length);
        }
        return null;
    };
    /** The folder of this computer that holds a cloud folder (its synced copy); any other folder as it is. */
    const copyOf = (folder, pairs) => {
        if (!String(folder ?? '').startsWith('cloud://')) return folder;
        for (const p of pairs) {
            const local = trimmed(p?.folder), cloud = trimmed(p?.with);
            if (cloud && local.startsWith('local://') && (folder === cloud || folder.startsWith(`${cloud}/`))) return local + folder.slice(cloud.length);
        }
        return folder;
    };
    /**
     * Take an order's place of the day at the platform: the one authority for a grant whose folder more than one computer
     * writes (a platform grant; this host's grant over a folder synced with the cloud). This computer's lock cannot see
     * another computer's orders before they sync, so the bound is counted where every one of them asks. Unknown is
     * refused: a host that is not signed in, or a platform that does not answer, places nothing. The refusal is recorded
     * in the file as a note (no order is recorded, so it takes no place of the day). → the place's id.
     */
    async function placeAtPlatform(file, who, ticket, grant, principal) {
        const refused = async (reason, status) => {
            const why = `${who.principal}'s order to ${ticket.side} ${ticket.qty} ${ticket.sym} at ${ticket.venue} under grant ${grant.id} was refused: ${reason}; nothing was sent`;
            await append(file, [{ kind: 'note', text: why }]).catch(() => { });
            return refuse(why, status);
        };
        const p = await signedIn();
        if (!p) throw await refused('the platform counts the orders of the day of a grant whose folder another computer writes, and this host is not signed in to it', 503);
        const body = grant.on === 'platform' ? { grant: grant.id, principal } : { grant: grant.id, principal, on: 'host', perDay: grant.perDay };
        const r = await call(p, { method: 'POST', path: '/v1/trading/places', body }).catch(e => ({ status: 0, json: { detail: e.message } }));
        if (r.status === 201 && typeof r.json?.place === 'string') return r.json.place;
        if (r.status === 409) throw await refused(`its ${grant.perDay} orders a day are placed, counted at the platform over every computer that writes its folder`, 403);
        throw await refused(`the platform, which counts the orders of the day of a grant whose folder another computer writes, ${r.status ? `answered ${r.status}${r.json?.detail ? ` (${r.json.detail})` : ''}` : `did not answer (${r.json.detail})`}`, 503);
    }

    // ─── the venues ───────────────────────────────────────────────────────────────────────────────────────────────
    async function signedIn() {
        const { api, apiKey } = await platform().catch(() => ({}));
        return api && apiKey ? { api, apiKey } : null;
    }
    /** One request to the platform → { status, json }; throws on no answer (`refused` when the connection was refused). */
    async function call(p, { method, path: rel, body }) {
        const res = await fetchImpl(new URL(rel, p.api), { method, headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${p.apiKey}` }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs) })
            .catch(e => { throw Object.assign(e, { refused: e?.cause?.code === 'ECONNREFUSED' || e?.code === 'ECONNREFUSED' }); });
        const text = await res.text().catch(() => '');
        let json = null;
        try { json = JSON.parse(text); } catch { /* the status decides */ }
        return { status: res.status, json };
    }
    /** A venue's public market data (a symbol's rules) → { status, body }. No key goes with it. */
    async function sendPublic(url) {
        const res = await publicFetch(url, { headers: { accept: 'application/json', 'user-agent': 'commandagi' }, signal: AbortSignal.timeout(timeoutMs) });
        const text = await res.text().catch(() => '');
        let body = text;
        try { body = JSON.parse(text); } catch { /* text */ }
        return { status: res.status, body };
    }
    /** This computer's settings: its global, then its user level; never a folder's. */
    async function hostSettings() {
        const read = file => readFile(file, 'utf8').then(parseJsonc).catch(() => ({}));
        const layers = { user: await read(path.join(dirs.user, 'settings.json')) };
        if (dirs.global) layers.global = await read(path.join(dirs.global, 'settings.json'));
        return mergeSettings(layers, { folders: [] });
    }
    /** The IBKR gateway's address: this computer's settings. */
    async function gatewayBase() {
        const base = (await hostSettings()).get('market.ibkrGateway');
        if (!base) throw refuse('no IBKR gateway is set: run the IBKR Client Portal Gateway on this computer, log in to it, and set market.ibkrGateway in your settings to its address (https://localhost:5000 unless you changed it)');
        return String(base).replace(/\/+$/, '');
    }
    /**
     * One call to the IBKR Client Portal Gateway (its API is under /v1/api) → the proxy's envelope, so a session reads
     * it the same way. The gateway on this computer answers with its own self-signed certificate, which is accepted for
     * a loopback address only.
     */
    function gatewaySend(base) {
        return async spec => {
            const url = new URL(`${base}/v1/api${spec.path}`);
            for (const [k, v] of Object.entries(spec.query ?? {})) url.searchParams.set(k, v);
            const body = spec.body !== undefined ? JSON.stringify(spec.body) : undefined;
            const headers = { accept: 'application/json', 'user-agent': 'commandagi', ...(body ? { 'content-type': 'application/json' } : {}) };
            const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
            let status, text;
            try {
                if (url.protocol === 'https:' && loopback) {
                    ({ status, text } = await new Promise((resolve, reject) => {
                        const req = https.request(url, { method: spec.method, headers, rejectUnauthorized: false, timeout: timeoutMs }, res => { let t = ''; res.setEncoding('utf8'); res.on('data', c => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
                        req.on('timeout', () => req.destroy(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })));
                        req.on('error', reject);
                        req.end(body);
                    }));
                }
                else {
                    const res = await fetchImpl(url, { method: spec.method, headers, ...(body ? { body } : {}), signal: AbortSignal.timeout(timeoutMs) });
                    status = res.status;
                    text = await res.text().catch(() => '');
                }
            }
            catch (e) {
                const code = e?.cause?.code ?? e?.code ?? e?.name ?? 'error';
                throw Object.assign(Error(`no IBKR Client Portal Gateway answers at ${base} (${code})`), { code, refused: code === 'ECONNREFUSED' });
            }
            let json = text;
            try { json = JSON.parse(text); } catch { /* text */ }
            return status >= 200 && status < 300 ? { status: 200, json: { ok: true, status, body: json } } : { status: 502, json: { ok: false, status, body: json } };
        };
    }
    /** The account's platform connections: [{ id, integrationId, label, venue, names }] (no secrets). */
    async function connections(p) {
        const r = await call(p, { method: 'GET', path: '/v1/connections' }).catch(() => ({ status: 0 }));
        if (r.status !== 200 || !Array.isArray(r.json?.connections)) throw refuse(`could not list the account's connections on the platform (${r.status}); nothing was sent`, 502);
        return r.json.connections.filter(c => c.status === 'connected').map(c => ({ id: String(c.id), integrationId: c.integrationId, label: c.label ?? c.providerAccountId ?? String(c.id), venue: venueOfConnection(c.integrationId, c.meta), names: [c.id, c.label, c.providerAccountId].filter(Boolean).map(String) }));
    }
    const kindOf = venue => VENUES[venue].paper ? 'paper' : 'live';
    /**
     * The one connected account a venue's call acts as: the named one (by id, label or provider account), which must be
     * that venue's, else the only one of it. Refused (nothing recorded, nothing sent) otherwise.
     */
    function pickConnection(all, venue, wanted) {
        const v = VENUES[venue], mine = all.filter(c => c.integrationId === v.integration);
        if (wanted) {
            const c = mine.find(c => c.names.includes(wanted));
            if (!c) throw refuse(`no connected ${v.integration} account is named ${wanted}`);
            if (c.venue !== venue) throw refuse(`${c.label} is ${c.venue === null ? 'an account that does not say whether it is paper or live' : `a ${kindOf(c.venue)} account`}; ${venue} takes a ${kindOf(venue)} one`);
            return c;
        }
        const of = mine.filter(c => c.venue === venue);
        if (!of.length) throw refuse(`no ${v.label} account (${v.integration}, ${kindOf(venue)}) is connected on the platform; connect one there (Integrations), then place the order again`);
        if (of.length > 1) throw refuse(`${of.length} ${v.label} accounts are connected (${of.map(c => c.label).join(', ')}); name one as connection`);
        return of[0];
    }
    const venueOf = id => { const v = VENUES[id]; if (!v || v.mode === 'sim') throw refuse(`venue is one of ${venueIds().join(', ')}`); return v; };
    const asRefusal = e => e instanceof VenueError ? refuse(e.message, e.status) : e;
    /**
     * A session with the venue account an order, read-back or cancel acts as → { session, conn: { id, label } }. Every
     * refusal here comes before anything is recorded.
     */
    /**
     * What a call through the platform's proxy says it is (venues.js `platformCall`, the proxy's one rule): the principal
     * it is for, the venue, the grant it acts under and the record it sends. A read is `read`; an order, a cancel and an
     * amendment name the record written before the call, and an order or an amendment its ticket.
     */
    const actOf = (who, venue, kind, grant, record = kind, ticket = null, notional = null) =>
        ({ principal: who.principal, venue, kind, grant: grant.id, record, ...(ticket ? { ticket: { sym: ticket.sym, qty: String(ticket.qty), notional: notional === null ? null : String(notional) } } : {}) });
    /**
     * The grants an act of `who` on `venue` is held to, and who the act is for there (`as`). A grant lives where the
     * venue it governs lives (./platform-grants.mjs): a venue this host runs (sim, a gateway on this computer) is held
     * to this host's grants file; a platform venue to the account's market grants on the platform, for the principal
     * as the platform names it. A grant in this host's file never authorizes a platform order.
     */
    async function grantsFor(who, venue) {
        if (!runsOnPlatform(venue)) return { grants: await readGrants(grantsFile), as: who };
        const p = await signedIn();
        if (!p) throw refuse(NOT_SIGNED_IN, 403);
        const link = await hostLinkOf({ userDir: path.dirname(grantsFile), send: spec => call(p, spec) });
        const principal = platformPrincipalOf(who, link);
        if (!principal) throw refuse(`${who.principal} is not a principal the platform knows for this account (the signed-in person, or an agent of this host); ${venue} is a platform venue, so its market grant is the platform's; nothing was sent`, 403);
        return { grants: await platformMarketGrants(spec => call(p, spec), principal, who.principal), as: { ...who, principal } };
    }
    async function openVenue(venue, wanted, known = null, act = null) {
        const v = venueOf(venue);
        if (v.gateway) {
            const session = venueSession(venue, { send: gatewaySend(await gatewayBase()), sendPublic });
            const c = await session.context().catch(e => { throw asRefusal(e); });
            if (wanted && wanted !== c.account) throw refuse(c.accounts?.includes(wanted) ? `the IBKR gateway's selected account is ${c.account}, not ${wanted}; select it there` : `the IBKR gateway has no account ${wanted}`);
            if (c.paper !== v.paper) throw refuse(`the IBKR gateway is logged in to ${c.paper === null ? 'an account that does not say whether it is paper or live' : `a ${c.paper ? 'paper' : 'live'} account`} (${c.account}); ${venue} takes a ${kindOf(venue)} one`);
            return { session, conn: { id: c.account, label: c.label ?? c.account }, act: () => {} };
        }
        const p = await signedIn();
        if (!p) throw refuse(NOT_SIGNED_IN);
        const conn = pickConnection(known ?? await connections(p), venue, wanted);
        // Every call names the principal it is for: the platform holds it to that principal's grant (no one's exception).
        let current = act;
        const session = venueSession(venue, { send: spec => call(p, platformCall(venue, spec, conn.id, current)), sendPublic });
        return { session, conn: { id: conn.id, label: conn.label }, act: next => { current = next; } };
    }
    const api = {
        /** Where orders can go now: sim here, and each venue with the connected accounts of it (or why it cannot). */
        async venues() {
            const p = await signedIn();
            const all = p ? await connections(p).catch(e => e) : null;
            const out = [];
            for (const [id, v] of Object.entries(VENUES)) {
                const base = { id, mode: v.mode, label: v.label, tif: v.tif, types: v.types, ...(v.marketTif ? { marketTif: v.marketTif } : {}), ...(v.stopTif ? { stopTif: v.stopTif } : {}), ...(v.symbol ? { symbol: v.symbol } : {}) };
                if (v.mode === 'sim') { out.push({ ...base, available: true }); continue; }
                if (v.gateway) {
                    const r = await openVenue(id).then(x => x, e => e);
                    out.push(r instanceof Error ? { ...base, available: false, reason: r.message } : { ...base, available: true, connections: [r.conn] });
                    continue;
                }
                if (!p) { out.push({ ...base, available: false, reason: 'this host is not signed in to the platform, where venue accounts are connected' }); continue; }
                if (all instanceof Error) { out.push({ ...base, available: false, reason: all.message }); continue; }
                const mine = all.filter(c => c.integrationId === v.integration && c.venue === id);
                out.push({ ...base, available: mine.length > 0, connections: mine.map(c => ({ id: c.id, label: c.label })), ...(mine.length ? {} : { reason: `no ${v.label} account (${v.integration}, ${kindOf(id)}) is connected on the platform` }) });
            }
            return out;
        },

        /** Place one order as `who` ({ principal, account }). → { order, state, mode, venue, price?, ref?, error?, rules?, path }. */
        async order(who, { path: rel, connection, ...fields }) {
            if (!who?.principal) throw Object.assign(Error('an order is placed as a principal: this connection has none'), { status: 401 });
            const { file, at } = await fileOf(rel);
            let ticket = validateTicket(fields);
            const { records } = parseMarket(await written(file), file);
            // The count and the record are one step: the place is held from here until the order is recorded, and a
            // refusal before that gives it back (./grant-holds.mjs).
            const { grants, as } = await grantsFor(who, ticket.venue);
            // A file in a folder this host syncs with the cloud is also at its cloud address, where a grant may name it.
            const pairs = await syncPairs(), cloudAt = cloudOf(at, pairs);
            const hold = await holds.take(grants.filter(g => g.venues && g.perDay && g.principal === who.principal), g => placedUnder(g, pairs), placedToday => authorizeOrder(grants, { principal: who.principal, account: who.account ?? null, at: cloudAt && cloudAt !== at ? [at, cloudAt] : at, venue: ticket.venue, sym: ticket.sym, qty: ticket.qty, notional: notionalOf(records, ticket), now: now(), placedToday }));
            const { grant } = hold;
            let session = null, instrument = null, rules = null, id, recorded, actAs = () => {};
            try {
                // A venue order acts as one account of that venue, and keeps the symbol's rules there: both before anything
                // is recorded.
                if (ticket.mode !== 'sim') {
                    const opened = await openVenue(ticket.venue, connection, null, actOf(as, ticket.venue, 'read', grant));
                    session = opened.session;
                    actAs = opened.act;
                    ticket = { ...ticket, connection: opened.conn.id };
                    instrument = await session.instrument(ticket).catch(e => { throw asRefusal(e); });
                    rules = await session.rules(ticket.sym).catch(e => ({ unread: e.message }));
                    if (rules.refusal) throw refuse(`${rules.refusal}; nothing was recorded or sent`);
                    // A market order's notional is judged at the venue's own last price (Coinbase's product states one;
                    // Kraken and Binance answer a ticker), and at the file's last price only where the venue states none:
                    // a file's price goes stale, and the venue judges the fill.
                    const judged = ticket.type === 'market' && rules.rules && (rules.rules.minNotional || rules.rules.maxNotional)
                        ? (rules.rules.last ?? await session.price(ticket.sym, rules.rules)) ?? lastPriceOf(records, ticket)
                        : lastPriceOf(records, ticket);
                    const broken = rules.rules ? rulesRefusal(rules.rules, ticket, judged) : null;
                    if (broken) throw refuse(`${broken}; nothing was recorded or sent`);
                }
                id = `o-${randomBytes(6).toString('hex')}`;
                await hold.keep();
                // The lock above holds over this computer's processes. Where another computer writes the folder too, the
                // place of the day is taken at the platform as well, last before the record: a place is never given back.
                if (grant.perDay && (grant.on === 'platform' || cloudAt)) await placeAtPlatform(file, who, ticket, grant, as.principal);
                // 1. Recorded before it goes anywhere.
                [recorded] = await append(file, [orderRecord({ id, ticket, by: who.principal, grant: grant.id, account: who.account, instrument })]);
            }
            finally {
                await hold.release(); // the record counts now, or the order was refused
            }
            const out = { order: id, venue: ticket.venue, mode: ticket.mode, path: rel, recorded: recorded.t, ...(ticket.connection ? { connection: ticket.connection } : {}), ...(rules ? { rules: rules.rules ? 'kept' : `not read (${rules.unread}); the venue judges the order` } : {}) };
            // 2a. Sim: matched once, here, against what the file recorded when it was placed.
            if (ticket.mode === 'sim') {
                const fill = simFill(records, ticket, Date.parse(recorded.t));
                if (fill.state === 'filled') {
                    await append(file, [{ kind: 'fill', sym: ticket.sym, side: ticket.side, price: fill.price, qty: ticket.qty, by: who.principal, order: id, mode: 'sim' }, orderUpdate({ order: id, state: 'filled', mode: 'sim' })], { atLeast: true });
                    return { ...out, state: 'filled', price: fill.price };
                }
                await append(file, [orderUpdate({ order: id, state: 'expired', mode: 'sim', error: fill.reason })], { atLeast: true });
                return { ...out, state: 'expired', error: fill.reason };
            }
            // 2b. A venue: sent once, as the chosen account; never retried.
            actAs(actOf(as, ticket.venue, 'order', grant, id, ticket, notionalOf(records, ticket)));
            const verdict = await session.place(ticket, id, instrument);
            await append(file, [orderUpdate({ order: id, state: verdict.state, mode: ticket.mode, ref: verdict.ref, error: verdict.error })], { atLeast: true });
            return { ...out, state: verdict.state, ...(verdict.ref ? { ref: verdict.ref } : {}), ...(verdict.error ? { error: verdict.error } : {}) };
        },

        /**
         * Read the venue back as `who`: the account, positions, open orders; and, with `path`, what became of the file's
         * pending orders on that venue (appended). Every principal, the page's person as an agent, needs a market grant
         * naming the venue. → { venue, mode, connection, account, positions, open, recorded, problems, read }.
         */
        async sync(who, { path: rel, venue, connection } = {}) {
            if (!who?.principal) throw Object.assign(Error('a read-back is made as a principal: this connection has none'), { status: 401 });
            const v = venueOf(venue);
            // A read-back is made under a grant naming the venue, by the page's person as by an agent (owner decision
            // 2026-11-02: every principal is held to one rule).
            const { grants, as } = await grantsFor(who, venue);
            const grant = authorizeCancel(grants, { principal: who.principal, account: who.account ?? null, venue, now: now() });
            const file = rel ? (await fileOf(rel)).file : null;
            const { session, conn } = await openVenue(venue, connection, null, actOf(as, venue, 'read', grant)).catch(e => { throw e.message === NOT_SIGNED_IN ? refuse(NOT_SIGNED_IN.replace('; nothing was placed', '')) : e; });
            const { account, positions, open, more } = await session.account().catch(e => { throw asRefusal(e); });
            let recorded = 0, itemized = true;
            const problems = more ? [more] : [];
            if (file) {
                const { records } = parseMarket(await written(file), file);
                const pending = ordersOf(records).filter(o => o.venue === venue && isPending(o) && (!o.connection || o.connection === conn.id));
                const states = await session.states(pending, open);
                problems.push(...states.problems);
                let fills = [];
                if (pending.length) {
                    const since = new Date(Math.min(...pending.map(o => o.t)) - 60000).toISOString();
                    const f = await session.fills(since, pending);
                    fills = f.fills;
                    itemized = f.itemized;
                    problems.push(...f.problems);
                }
                // Reconciled against the file under its lock: another read-back may have recorded the same fill meanwhile.
                const venueOrders = [...open, ...states.venueOrders];
                recorded = (await append(file, have => reconcile(have, { venue, connection: conn.id, venueOrders, fills, missing: states.missing }), { atLeast: true })).length;
                const ids = new Map(ordersOf(records).filter(o => o.ref).map(o => [o.ref, o.id]));
                for (const o of open) o.order = ids.get(o.ref) ?? (/^o-[a-z0-9]{6,32}$/.test(o.client ?? '') ? o.client : null);
                // The account as the venue stated it, recorded in the file (the venue's reading, not the file's holding):
                // the account panel shows it without asking the venue again, and one read after another that says the
                // same adds nothing.
                const snapshot = accountRecord({ venue, mode: v.mode, connection: conn.id, account, positions, open, problems });
                recorded += (await append(file, have => sameAccountReading(accountOf(have, { venue, connection: conn.id }), snapshot) ? [] : [snapshot], { atLeast: true })).length;
            }
            return { venue, mode: v.mode, connection: conn, account, positions, open, recorded, ...(itemized ? {} : { fills: 'this venue lists no executions: an order\'s filled quantity and average price are read on the order' }), problems, read: new Date(now()).toISOString() };
        },

        /**
         * Cancel a resting venue order as `who`: an order of the file (`order`) or the venue's order id (`ref` + `venue`;
         * Binance needs the `sym` too). Safing: any unexpired market grant naming the venue. Recorded in the file, then
         * sent once; → { cancel, state, ref }.
         */
        async cancel(who, { path: rel, order, leg, ref, venue, sym, connection } = {}) {
            if (!who?.principal) throw Object.assign(Error('a cancel is sent as a principal: this connection has none'), { status: 401 });
            const { file } = await fileOf(rel);
            const { records } = parseMarket(await written(file), file);
            const o = order ? ordersOf(records).find(x => x.id === order) : null;
            if (order && !o) throw refuse(`${order} is not an order of ${rel}`, 404);
            if (o?.mode === 'sim') throw refuse('a sim order never rests: there is nothing to cancel');
            if (o && !isPending(o)) throw refuse(`the file says ${o.id} is ${o.state}; read the venue back if you think it still rests`, 409);
            if (leg !== undefined && !o) throw refuse('an exit is cancelled as a leg of an order of this file (order)', 422);
            const asked = leg === undefined ? null : exitToCancel(o, leg);
            if (asked?.error) throw refuse(asked.error, asked.status);
            const exit = asked?.exit ?? null;
            // A filled bracket with a resting exit is cancelled by the exit: its entry no longer rests at the venue.
            if (o?.legs && !exit && !entryRests(o)) throw refuse(`the entry of ${o.id} is ${o.state} and its exits rest: name the exit to cancel (leg: take-profit or stop-loss)`, 422);
            const at = o?.venue ?? venue;
            venueOf(at);
            const symbol = o?.sym ?? (typeof sym === 'string' && sym ? sym : null);
            if (VENUES[at].family === 'binance' && !symbol) throw refuse(`${at} cancels an order by its symbol too: name it (sym)`);
            const { grants, as } = await grantsFor(who, at);
            const grant = authorizeCancel(grants, { principal: who.principal, account: who.account ?? null, venue: at, now: now() });
            const { session, conn, act: actAs } = await openVenue(at, connection ?? o?.connection, null, actOf(as, at, 'read', grant)).catch(e => { throw e.message === NOT_SIGNED_IN ? refuse(NOT_SIGNED_IN.replace('placed', 'sent')) : e; });
            let target = exit?.ref ?? o?.ref ?? ref;
            if (!target && o && !exit) {
                const found = await session.states([o], []);
                if (found.missing.length) throw refuse(`the venue has no order ${o.id}: it was not placed, so there is nothing to cancel`, 404);
                target = found.venueOrders[0]?.ref;
                if (!target) throw refuse(`the venue could not be asked for ${o.id} (${found.problems.join('; ')}); read it back, then cancel it by its venue id (ref)`, 502);
            }
            if (typeof target !== 'string' || !target) throw refuse('a cancel names an order of this file (order) or the venue\'s order id (ref) with its venue');
            const id = `x-${randomBytes(6).toString('hex')}`;
            // 1. Recorded before it is sent (safing: recorded whatever the clock says, never back past the file).
            await append(file, [cancelRecord({ id, venue: at, ref: target, order: o?.id ?? ordersOf(records).find(x => x.ref === target)?.id, ...(exit ? { leg } : {}), connection: conn.id, by: who.principal, grant: grant.id, account: who.account })], { atLeast: true });
            // 2. Sent once. A 2xx is a request the venue took, not a cancelled order.
            actAs(actOf(as, at, 'cancel', grant, id));
            const verdict = await session.cancel(target, symbol);
            await append(file, [cancelUpdate({ cancel: id, state: verdict.state, mode: VENUES[at].mode, error: verdict.error })], { atLeast: true });
            return { cancel: id, venue: at, ref: target, ...(o ? { order: o.id } : {}), state: verdict.state, ...(verdict.error ? { error: verdict.error } : {}) };
        },

        /**
         * Amend a resting venue order as `who`: an order of the file (`order`) whose quantity, limit price or time in
         * force is replaced (at least one of them, and only what changes is named). Not safing: the amended ticket must
         * keep a market grant's venue and bounds (it replaces an order already counted, so it is not another order a
         * day). Recorded in the file, then sent once; → { amend, order, state, ref }.
         */
        async amend(who, { path: rel, order, qty, limit, tif, connection } = {}) {
            if (!who?.principal) throw Object.assign(Error('an amendment is sent as a principal: this connection has none'), { status: 401 });
            const { file, at } = await fileOf(rel);
            const { records } = parseMarket(await written(file), file);
            if (!order) throw refuse('an amendment names the order it amends (order)');
            const o = ordersOf(records).find(x => x.id === order);
            if (!o) throw refuse(`${order} is not an order of ${rel}`, 404);
            const changes = { ...(qty !== undefined ? { qty } : {}), ...(limit !== undefined ? { limit } : {}), ...(tif !== undefined ? { tif } : {}) };
            const why = amendRefusal(o, changes);
            if (why) throw refuse(why, FINAL_STATES.includes(o.state) ? 409 : 422);
            const ticket = validateTicket(amendedTicket(o, changes));
            const venue = o.venue;
            venueOf(venue);
            const { grants, as } = await grantsFor(who, venue);
            const grant = authorizeOrder(grants, { principal: who.principal, account: who.account ?? null, at, venue, sym: ticket.sym, qty: ticket.qty, notional: notionalOf(records, ticket), now: now(), placedToday: () => 0 });
            const { session, conn, act: actAs } = await openVenue(venue, connection ?? o.connection, null, actOf(as, venue, 'read', grant)).catch(e => { throw e.message === NOT_SIGNED_IN ? refuse(NOT_SIGNED_IN.replace('placed', 'sent')) : e; });
            let target = o.ref;
            if (!target) {
                const found = await session.states([o], []);
                if (found.missing.length) throw refuse(`the venue has no order ${o.id}: it was not placed, so there is nothing to amend`, 404);
                target = found.venueOrders[0]?.ref;
                if (!target) throw refuse(`the venue could not be asked for ${o.id} (${found.problems.join('; ')}); read it back, then amend it by its venue id (ref)`, 502);
            }
            const rules = await session.rules(ticket.sym).catch(e => ({ unread: e.message }));
            if (rules.refusal) throw refuse(`${rules.refusal}; nothing was recorded or sent`);
            const broken = rules.rules ? rulesRefusal(rules.rules, ticket, lastPriceOf(records, ticket)) : null;
            if (broken) throw refuse(`${broken}; nothing was recorded or sent`);
            const id = `m-${randomBytes(6).toString('hex')}`;
            // 1. Recorded before it is sent.
            await append(file, [amendRecord({ id, order: o.id, ticket, ref: target, connection: conn.id, by: who.principal, grant: grant.id, account: who.account })]);
            // 2. Sent once. A 2xx is the venue taking the amendment, not an order resting as amended.
            actAs(actOf(as, venue, 'amend', grant, id, ticket, notionalOf(records, ticket)));
            const verdict = await session.amend(ticket, target, o.instrument ?? null);
            await append(file, [amendUpdate({ amend: id, state: verdict.state, mode: VENUES[venue].mode, ref: verdict.ref, error: verdict.error })], { atLeast: true });
            return { amend: id, order: o.id, venue, ref: verdict.ref ?? target, state: verdict.state, ...(verdict.error ? { error: verdict.error } : {}) };
        },
    };
    return api;
}
