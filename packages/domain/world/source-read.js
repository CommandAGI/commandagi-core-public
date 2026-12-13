/**
 * One read of a source adapter (docs/sources.md § request contract), the same on every path: the api worker
 * (`via: worker`) and a host (`via: host`) both call it, each with its own fetch, secrets and pacer. It makes no call
 * itself: `fetch` is given.
 *
 *   plan  → the adapter's requests, or why it cannot read (a secret it needs is not held: blocked; a throw: failed)
 *   read  → each request fetched (`method`, `body`, `as: "bytes"`, `unzip`), the adapter's `more` rounds, then `parse`
 *           (it may be async); a failed request ends the read (nothing is retried inside it)
 *
 * The two are apart so that a pacer can admit the read's requests between them (./pacer.js); a `more` round asks the
 * pacer again for its own requests.
 */
import { readZip } from './zip.js';
import { heldTerms, termsOf } from './terms.js';
import { chooseAccount, fieldsFor, parseNeed, runWithAccounts, servicesOf, unavailableText } from './services.js';

/**
 * The user agent of a read whose adapter names none. A publisher may refuse a request without one: FRED resets the
 * connection (2026-10-12, from a local worker), and SEC EDGAR asks every request to declare who reads.
 */
export { READER_USER_AGENT } from './source-user-agent.js';
import { READER_USER_AGENT } from './source-user-agent.js';
/** How long one request of a read may take; a request that hangs fails the read, and the next tick tries again. */
export const REQUEST_TIMEOUT_MS = 30000;
/**
 * A cancellable timeout signal: unlike `AbortSignal.timeout(ms)` (whose timer in Cloudflare workerd stays attached to
 * the Durable Object's IoContext until expiry, keeping the DO billed for the full timeout after a fast fetch), calling
 * `clear()` in `finally` releases the timer immediately once the request and its body read complete.
 */
export function timeoutSignal(ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        const err = typeof DOMException === 'function'
            ? new DOMException('The operation was aborted due to timeout', 'TimeoutError')
            : Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
        controller.abort(err);
    }, ms);
    return { signal: controller.signal, clear: () => clearTimeout(timer) };
}
/** Run `fn(signal)` under a cancellable timeout whose timer is always cleared in `finally`. */
export async function withTimeout(ms, fn) {
    const { signal, clear } = timeoutSignal(ms);
    try {
        return await fn(signal);
    }
    finally {
        clear();
    }
}
/** The most `more` rounds one read runs: a follow-up is a few named files, never a crawl. */
export const MORE_ROUNDS = 3;
const METHODS = new Set(['GET', 'POST', 'HEAD']);

/** `text` with each secret's value written as `<NAME>`: a record's provenance and an error are shown, a key is not. */
export function withoutSecrets(text, secrets = {}) {
    let out = String(text);
    for (const [name, value] of Object.entries(secrets))
        if (typeof value === 'string' && value)
            for (const v of new Set([value, encodeURIComponent(value)])) out = out.split(v).join(`<${name}>`);
    return out;
}

/** The secrets an adapter takes from `secrets`: those it needs and the optional ones held. */
export function secretsOf(adapter, secrets = {}) {
    const held = name => typeof secrets[name] === 'string' && secrets[name] !== '';
    return Object.fromEntries([...(adapter.needs ?? []), ...(adapter.optional ?? [])].filter(held).map(name => [name, secrets[name]]));
}

const errorText = e => (e instanceof Error ? e.message : String(e));
/** One request's identity: a `more` round that names only what was fetched names nothing new. */
const signature = r => JSON.stringify([r.method ?? 'GET', r.url, r.body ?? null]);

/** Why a request is not one the runtime sends, or null. */
function requestProblem(r) {
    if (!r || typeof r !== 'object' || typeof r.url !== 'string' || !/^https?:\/\//.test(r.url)) return 'a request is { url: "http(s)://…" }';
    if (r.method !== undefined && !METHODS.has(r.method)) return `a request's method is GET, POST or HEAD, not ${JSON.stringify(r.method)}`;
    if (r.body !== undefined && typeof r.body !== 'string') return 'a request\'s body is a string';
    if (r.body !== undefined && (r.method ?? 'GET') === 'GET') return 'a request with a body says method: "POST"';
    if (r.as !== undefined && r.as !== 'text' && r.as !== 'bytes') return `a request's as is "text" or "bytes", not ${JSON.stringify(r.as)}`;
    if (r.missing !== undefined && r.missing !== true) return 'a request\'s missing is true: a 404 is an answer (the source holds no such thing)';
    if (r.optional !== undefined && r.optional !== true) return 'a request\'s optional is true: a failure is that request\'s answer, not the read\'s';
    if (r.socket !== undefined && r.socket !== true) return 'a request\'s socket is true: the worker sends it over a TLS socket, not fetch()';
    return null;
}

/**
 * What a read knows besides the params: the newest `at` it read (`since`), the newest source position it read fully
 * (`watermark`, a string the adapter gave), and the observer (`vantage`, docs/mirrors.md § 2) when the source names one.
 */
const contextOf = ({ since, watermark, vantage } = {}) => ({
    ...(since ? { since } : {}),
    ...(watermark ? { watermark } : {}),
    ...(vantage ? { vantage } : {}),
});

/** How an adapter is read: `requests` and `parse` (polled), `stream` (a host's open connection), `mailbox`, `drive` or `session`. */
export function kindOf(adapter) {
    if (adapter?.stream) return 'stream';
    if (adapter?.mailbox) return 'mailbox';
    if (adapter?.drive) return 'drive';
    if (adapter?.session) return 'session';
    return 'poll';
}

/** The four states of a read that saw nothing (docs/mirrors.md § 1). */
export const GAP_STATES = Object.freeze(['confirmed_empty', 'not_observed', 'sync_failed', 'access_denied']);

/**
 * A parse's answer as the runtime takes it. `parse` gives a list of records, or `{ records, empty, gap, watermark }`:
 * `empty: true` says the source answered that there is nothing (an inbox with no new message: `confirmed_empty`), never
 * implied by an empty list; `gap: { state: "not_observed" | "access_denied", reason }` says what the read could not see
 * (a chat list that shows each conversation's last message only; a login page); `watermark` is the newest source
 * position the read saw fully (an update id, a mail's id), given back to the next read.
 */
export function parsedOf(out) {
    if (Array.isArray(out)) return { records: out };
    if (!out || typeof out !== 'object' || !Array.isArray(out.records)) throw new Error('parse gave no list');
    const gap = out.gap;
    if (gap !== undefined && !(gap && ['not_observed', 'access_denied'].includes(gap.state) && typeof gap.reason === 'string'))
        throw new Error('parse: a gap is { state: "not_observed" | "access_denied", reason }');
    if (out.watermark !== undefined && (typeof out.watermark !== 'string' || !out.watermark)) throw new Error('parse: a watermark is a string');
    return {
        records: out.records,
        ...(out.empty === true ? { empty: true } : {}),
        ...(gap ? { gap: { state: gap.state, reason: gap.reason.slice(0, 300) } } : {}),
        ...(out.watermark ? { watermark: out.watermark } : {}),
    };
}

/**
 * The state of a read that failed (docs/mirrors.md § 1): `access_denied` when the source refused (HTTP 401, 403, 429; a
 * login page), else `sync_failed`.
 */
export const failedGapState = status => ([401, 403, 407, 429].includes(Number(status)) ? 'access_denied' : 'sync_failed');

/** The longest a page may render before its DOM is read (a page's `waitMs`). */
export const PAGE_WAIT_MAX_MS = 60000;
/** The paths with a browser, on which a page adapter (`reader: "page"`) reads. */
export const PAGE_VIAS = Object.freeze(['browser', 'vm', 'android-vm', 'phone']);
/**
 * Whether an adapter reads rendered pages (`reader: "page"`, `pages` and `extract`) rather than HTTP answers. An adapter
 * that also fetches says `rendered(params)`: a source asks for the rendered read by a param (program-page's `rendered`).
 */
export const readsPages = (adapter, params) => adapter?.reader === 'page' || (typeof adapter?.rendered === 'function' && adapter.rendered(params ?? {}) === true);

/** Why a page to render is not one, or null. */
function pageProblem(p) {
    if (!p || typeof p !== 'object' || typeof p.url !== 'string' || !/^https?:\/\//.test(p.url)) return 'a page is { url: "http(s)://…", waitMs? }';
    if (p.waitMs !== undefined && !(Number.isInteger(p.waitMs) && p.waitMs >= 0 && p.waitMs <= PAGE_WAIT_MAX_MS)) return `a page's waitMs is whole milliseconds from 0 to ${PAGE_WAIT_MAX_MS}`;
    if (p.scroll !== undefined) {
        const s = p.scroll;
        if (!s || typeof s !== 'object' || typeof s.pick !== 'string' || !s.pick) return 'a scrolled page is { scroll: { pick: <CSS selector>, max?, deltaY?, pauseMs? } }';
        if (s.max !== undefined && !(Number.isInteger(s.max) && s.max >= 0 && s.max <= 2000)) return 'a scrolled page turns the wheel 0 to 2000 times (scroll.max)';
        if (s.pauseMs !== undefined && !(Number.isInteger(s.pauseMs) && s.pauseMs >= 0 && s.pauseMs <= 10000)) return 'a scrolled page waits 0 to 10000 ms after a turn (scroll.pauseMs)';
    }
    return null;
}

/** The adapter's requests (a page adapter's pages) for `params`, with the secrets it needs and the optional ones held. */
export function planSource(adapter, params, { secrets = {}, since, watermark, vantage, now } = {}) {
    // A written promise holds the read before anything else: no request, no page, no session runs until the holder
    // answers and their term's `reads` changes (docs/records.md § 5).
    const held = heldTerms(adapter, params);
    if (held.length) return { kind: 'blocked', needs: `consent:${held.join(',')}` };
    const given = secretsOf(adapter, secrets);
    const missing = (adapter.needs ?? []).filter(name => !Object.hasOwn(given, name));
    if (missing.length) return { kind: 'blocked', needs: missing.join(',') };
    if (readsPages(adapter, params)) {
        try {
            const pages = adapter.pages(params, { secrets: given, ...contextOf({ since, watermark, vantage }) });
            const problem = pages.map(pageProblem).find(Boolean);
            if (problem) return { kind: 'failed', status: null, error: `pages: ${problem}` };
            return { kind: 'requests', requests: pages, pages: true };
        }
        catch (e) {
            return { kind: 'failed', status: null, error: withoutSecrets(`pages: ${errorText(e)}`, given) };
        }
    }
    if (typeof adapter.requests !== 'function') return { kind: 'failed', status: null, error: `${adapter.id} is read as a ${kindOf(adapter)}, not polled` };
    try {
        const requests = adapter.requests(params, { secrets: given, ...contextOf({ since, watermark, vantage }), ...(now ? { now: new Date(now) } : {}) });
        const problem = requests.map(requestProblem).find(Boolean);
        if (problem) return { kind: 'failed', status: null, error: `requests: ${problem}` };
        return { kind: 'requests', requests };
    }
    catch (e) {
        return { kind: 'failed', status: null, error: withoutSecrets(`requests: ${errorText(e)}`, given) };
    }
}

/**
 * A refused request's body as its error. An HTML page is named by its title: its first characters are markup (the Bank
 * of England's 28 KB "Sorry" page, HTTP 500 to the api worker on 2026-10-13, said nothing in its first 300).
 */
function failureText(text, status) {
    if (!/^\s*<(!doctype html|html)/i.test(text.replace(/^\ufeff/, ''))) return text.slice(0, 300);
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1]?.replace(/\s+/g, ' ').trim();
    return `HTTP ${status}: an HTML page${title ? ` titled "${title.slice(0, 200)}"` : ''}`;
}

/** Fetch one request → { response } as `parse` takes it, or { failed }. */
async function fetchOne(request, fetch, given, refused) {
    let response;
    let bytes;
    let base;
    const { signal, clear } = timeoutSignal(REQUEST_TIMEOUT_MS);
    try {
        try {
            const headers = request.headers ?? {};
            const named = Object.keys(headers).some(h => h.toLowerCase() === 'user-agent');
            response = await fetch(request.url, {
                method: request.method ?? 'GET',
                headers: named ? headers : { ...headers, 'user-agent': READER_USER_AGENT },
                ...(request.body !== undefined ? { body: request.body } : {}),
                // The worker's fetcher sends it over a TLS socket (a publisher whose TLS the Worker's fetch() never
                // completes: HTTP 525); a host's fetch has no such limit and ignores it.
                ...(request.socket ? { socket: true } : {}),
                signal,
            });
        }
        catch (e) {
            return { failed: { kind: 'failed', status: null, error: withoutSecrets(errorText(e), given) } };
        }
        // A request that says `missing` takes a 404 as the source's answer that it holds no such thing (OSV and a CVE it
        // does not hold), passed to parse; any other failure is a failure.
        if (!response.ok && !(request.missing === true && response.status === 404)) {
            const text = await response.text().catch(() => '');
            // What the refusal says of the account that asked (./services.js `signalOf`): its status, headers and body.
            refused?.({ status: response.status, headers: Object.fromEntries(response.headers), body: text.slice(0, 4000) });
            return { failed: { kind: 'failed', status: response.status, error: withoutSecrets(failureText(text, response.status), given) || response.statusText || `HTTP ${response.status}` } };
        }
        base = { url: request.url, status: response.status, headers: Object.fromEntries(response.headers) };
        // A missing file's 404 is a page, not an archive: it is never unzipped.
        if ((request.as !== 'bytes' && !request.unzip) || !response.ok) return { response: { ...base, text: await response.text().catch(() => '') } };
        bytes = new Uint8Array(await response.arrayBuffer());
    }
    finally {
        clear();
    }
    if (request.unzip) {
        try {
            const files = [...readZip(bytes).values()];
            if (files.length !== 1) throw new Error(`the archive holds ${files.length} files, not one`);
            bytes = await files[0].read();
        }
        catch (e) {
            return { failed: { kind: 'failed', status: null, error: `unzip: ${errorText(e)}` } };
        }
    }
    return { response: { ...base, text: new TextDecoder().decode(bytes), ...(request.as === 'bytes' ? { bytes } : {}) } };
}

/**
 * Fetch `requests`, run the adapter's `more` rounds, and parse every answer. `url` is what provenance shows: the first
 * request's `shownUrl` (its URL without the key) when it has one, and any secret left in it written as its name;
 * `body` likewise its `shownBody`. `pace(n)` asks the pacer for a `more` round of n requests: null to go on, or the
 * read's outcome (paced, failed). With `paceEach`, every request is paced alone just before it is sent (`pace(1)`, the
 * first ones too) and a `more` round asks nothing more: the bucket counts each send when it is sent, so a key of ten a
 * second reads a Form D page's seventeen filings at ten a second, and the publisher never sees more than the key's limit.
 * Each record gets the adapter's terms unless it names its own. `refused(answer)` is
 * told a refused request's `{ status, headers, body }`, so the caller can read what it says of the account.
 *
 * `fetchedAt` is when the read had the answer (after its last fetch and parse), so a record's latency
 * (`docs/records.md` § 3.1, what the ingest writes) counts the read and not only its start.
 */
export async function readSource(adapter, params, requests, { fetch, render, now, secrets = {}, since, watermark, vantage, pace = async () => null, refused, paceEach = false }) {
    const given = secretsOf(adapter, secrets);
    if (readsPages(adapter, params)) return readPages(adapter, params, requests, { fetch, render, refused, given, fetchedAt: new Date(now()).toISOString(), now, ctx: contextOf({ since, watermark, vantage }) });
    const responses = [];
    const seen = new Set();
    const fetchAll = async list => {
        for (const request of list) {
            seen.add(signature(request));
            if (paceEach) {
                const stop = await pace(1);
                if (stop) return stop;
            }
            // An optional request (a banner's image) that failed is that request's answer, not the read's: its response
            // says the status and what the refusal said (`error`, without a secret) and holds no body, and a refusal of
            // it never marks the account (docs/sources.md).
            const got = await fetchOne(request, fetch, given, request.optional ? undefined : refused);
            if (got.failed) {
                if (!request.optional) return got.failed;
                responses.push({ url: request.url, status: got.failed.status ?? 0, headers: {}, text: '', error: got.failed.error });
                continue;
            }
            responses.push(got.response);
        }
        return null;
    };
    const failed = await fetchAll(requests);
    if (failed) return failed;
    for (let round = 0; round < MORE_ROUNDS && typeof adapter.more === 'function'; round++) {
        let next;
        try {
            next = (adapter.more(params, responses, { secrets: given, ...contextOf({ since, watermark, vantage }) }) ?? []).filter(r => !seen.has(signature(r)));
        }
        catch (e) {
            return { kind: 'failed', status: null, error: withoutSecrets(`more: ${errorText(e)}`, given) };
        }
        const problem = next.map(requestProblem).find(Boolean);
        if (problem) return { kind: 'failed', status: null, error: `more: ${problem}` };
        if (!next.length) break;
        if (!paceEach) {
            const stop = await pace(next.length);
            if (stop) return stop;
        }
        const failedMore = await fetchAll(next);
        if (failedMore) return failedMore;
    }
    let parsed;
    try {
        parsed = parsedOf(await adapter.parse(params, responses, contextOf({ since, watermark, vantage })));
    }
    catch (e) {
        return { kind: 'failed', status: null, error: withoutSecrets(`parse: ${errorText(e)}`, given) };
    }
    const first = requests[0];
    const body = first?.shownBody ?? first?.body;
    return {
        ...withTerms(adapter, params, parsed),
        url: withoutSecrets(first?.shownUrl ?? first?.url ?? '', given),
        ...(body !== undefined ? { body: withoutSecrets(body, given) } : {}),
        fetchedAt: new Date(now()).toISOString(),
    };
}

/**
 * One read made with an account of the service its adapter needs (./services.js, docs/services.md § sources). The
 * runtime gives `read(secrets, account, refused)`: its own plan, pacer and `readSource` with these secrets (`refused`
 * goes to `readSource`). This function chooses the account and, when the source refuses it (429, 402, 401, 403),
 * marks it and reads again with the next one: a read is repeatable, so it may move. A read that the account's own
 * bucket has no room for (`paced`) goes to the next account too, without a mark: a second account is a second
 * bucket, so it adds its limit to the first one's.
 *
 *   accountsOf(service) → Account[]   the accounts this runtime holds
 *   marks                             their states (`memoryMarks`, a KV)
 *   spread                            what spreads equal accounts (the trigger that asks)
 *   onMove(move)                      each move, as it happens
 *
 * An adapter moves between the accounts of one service: the first that its `needs` names. A field of another service
 * (an optional token) comes from that service's first free account. An adapter that needs nothing reads once.
 * → the read's outcome, with `account` (the id of the one that served, or was refused last) and `moves` when there
 *   were any. When every account is held, nothing is read: `{ kind: "failed", status, error, retryAt }` says which
 *   account is held, in which state, until when.
 */
export async function readWithAccount(adapter, { accountsOf, marks, now, spread, read, onMove }) {
    const needs = adapter.needs ?? [];
    const all = [...needs, ...(adapter.optional ?? [])];
    const [service] = servicesOf(needs);
    const extra = {};
    for (const other of servicesOf(all).filter(s => s !== service)) {
        const accounts = accountsOf(other);
        const pick = chooseAccount({ service: other, accounts, marks: await marks.get(accounts.map(a => a.id)), purpose: 'source', now: now(), spread });
        if (pick.account) Object.assign(extra, fieldsFor(pick.account, all));
    }
    if (!service) return read(extra, null, undefined);
    const mine = needs.filter(n => parseNeed(n)?.service === service);
    const run = await runWithAccounts({
        service, accounts: accountsOf(service), marks, purpose: 'source', needs: mine, now, spread, repeatable: true, onMove,
        call: async account => {
            let answer;
            const value = await read({ ...extra, ...fieldsFor(account, all) }, account, a => { answer = a; });
            if (value.kind === 'paced') return { value, signal: { state: 'paced', status: null, until: null, given: false } };
            return { value, ...(value.kind === 'failed' && answer ? { answer } : {}) };
        },
    });
    if (run.unavailable) {
        // No account holds the fields: the plan says which are missing, as it does for any secret not held.
        if (run.unavailable.none) return read(extra, null, undefined);
        return { kind: 'failed', status: run.unavailable.held[0]?.status ?? null, error: unavailableText(run.unavailable), retryAt: run.unavailable.retryAt };
    }
    return { ...run.value, account: run.account.id, ...(run.moves.length ? { moves: run.moves } : {}) };
}

/** A read's answer: `{ kind: "records", records, empty?, gap?, watermark? }`, each record with its adapter's terms unless it names its own. */
function withTerms(adapter, params, parsed) {
    const terms = termsOf(adapter, params).map(t => t.id);
    return {
        kind: 'records',
        ...parsed,
        records: terms.length ? parsed.records.map(r => (r && r.terms === undefined ? { ...r, terms } : r)) : parsed.records,
    };
}

/** The most messages one mailbox read takes; the rest wait for the next read (its watermark). */
export const MAILBOX_LIMIT = 200;

/**
 * One read of a mailbox adapter (docs/sources.md § mailbox adapters): the account's own mailbox, never a fetch. The
 * adapter's `mailbox.query(params, { since, watermark })` says which mail it reads (`{ from: [domains] }`); `list` is the
 * runtime's reader of the thread owner's mailbox, which answers the inbound mail from those domains after the watermark,
 * oldest first: `[{ id, address, from, fromName, subject, date, messageId, text, html }]`. `parse` makes the records;
 * the newest mail read is the watermark unless the adapter gives one.
 */
export async function readMailbox(adapter, params, { list, now, since, watermark, vantage }) {
    const fetchedAt = new Date(now()).toISOString();
    let query;
    try {
        query = adapter.mailbox.query(params, contextOf({ since, watermark }));
        if (!query || !Array.isArray(query.from) || !query.from.length || !query.from.every(d => typeof d === 'string' && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)))
            throw new Error('a mailbox query names the sender domains it reads ({ from: ["ebay.com"] })');
    }
    catch (e) {
        return { kind: 'failed', status: null, error: `query: ${errorText(e)}` };
    }
    let messages;
    try {
        messages = await list({ from: query.from, after: watermark ?? null, since: since ?? null, limit: MAILBOX_LIMIT });
    }
    catch (e) {
        return { kind: 'failed', status: e?.status ?? null, error: `mailbox: ${errorText(e)}` };
    }
    let parsed;
    try {
        parsed = parsedOf(await adapter.mailbox.parse(params, messages, contextOf({ since, watermark, vantage })));
    }
    catch (e) {
        return { kind: 'failed', status: null, error: `parse: ${errorText(e)}` };
    }
    const newest = messages.at(-1)?.id;
    // No new mail is not an empty platform inbox (notifications may be off): only the adapter may say `empty`.
    return {
        ...withTerms(adapter, params, { ...parsed, ...(parsed.watermark || !newest ? {} : { watermark: String(newest) }) }),
        url: `mailbox:?from=${query.from.join(',')}`,
        fetchedAt,
    };
}

/** The most files one read of a drive adapter names, and the most bytes of one of them. */
export const DRIVE_FILES_LIMIT = 4;
export const DRIVE_FILE_BYTES = 4 * 1024 * 1024;

/**
 * A file's path in its Drive from a ref relative to `folder` (the folder of the script that names it), or null when
 * the ref is no relative path or leaves the Drive. Pure.
 */
export function drivePathOf(folder, ref) {
    if (typeof ref !== 'string' || !ref || ref.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.includes('\\')) return null;
    const parts = folder ? String(folder).split('/').filter(Boolean) : [];
    for (const part of ref.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(part);
    }
    return parts.length ? parts.join('/') : null;
}

/**
 * One read of a drive adapter on the api worker (docs/sources.md § drive adapters): files of the thread owner's own
 * Drive, named by refs relative to the folder of the script that declares the source. The adapter stays pure:
 * `drive.files(params)` names the files (`[{ path, optional? }]`, at most DRIVE_FILES_LIMIT), and
 * `drive.parse(params, files, ctx)` makes the records from `[{ path, text }]` (`text` null for an optional file that
 * is not there). `ctx.now` is the read's time as an ISO string: an adapter reads no clock. With `drive.questions`, the
 * runtime also gives `ctx.questions`, the questions of the thread's own run (docs/questions.md), from `questions()`.
 *
 * `read(path)` is the runtime's reader, as the thread's owner: `{ text }`, `{ tooLarge: bytes }`, or null when the
 * Drive holds no such file. A file that is not there (and not optional), or one over DRIVE_FILE_BYTES, is a gap
 * (`not_observed`) and no records: the read never answers "nothing" over a file it did not read.
 */
export async function readDriveFiles(adapter, params, { read, questions, folder = '', now, since, watermark, vantage }) {
    const nowMs = now();
    const fetchedAt = new Date(nowMs).toISOString();
    let named;
    try {
        named = adapter.drive.files(params, contextOf({ since, watermark }));
        if (!Array.isArray(named) || !named.length || named.length > DRIVE_FILES_LIMIT) throw new Error(`a drive adapter names 1 to ${DRIVE_FILES_LIMIT} files`);
    }
    catch (e) {
        return { kind: 'failed', status: null, error: `files: ${errorText(e)}` };
    }
    const files = [];
    const url = () => `drive:${files.map(f => f.path).join(',')}`;
    const gap = reason => ({ kind: 'records', records: [], gap: { state: 'not_observed', reason: reason.slice(0, 300) }, url: url(), fetchedAt });
    for (const f of named) {
        const path = drivePathOf(folder, f?.path);
        if (!path) return { kind: 'failed', status: null, error: `files: ${JSON.stringify(f?.path)} is not a path in the Drive, relative to the script's folder` };
        files.push({ path, text: null });
        let got;
        try {
            got = await read(path);
        }
        catch (e) {
            return { kind: 'failed', status: e?.status ?? null, error: `drive: ${path}: ${errorText(e)}` };
        }
        if (!got) {
            if (f.optional === true) continue;
            return gap(`the Drive holds no file ${path}`);
        }
        if (got.tooLarge !== undefined) return gap(`${path} is ${got.tooLarge} bytes: more than the ${DRIVE_FILE_BYTES} a read takes`);
        files.at(-1).text = got.text;
    }
    let asked;
    if (adapter.drive.questions === true) {
        try {
            asked = questions ? await questions() : [];
        }
        catch (e) {
            return { kind: 'failed', status: e?.status ?? null, error: `questions: ${errorText(e)}` };
        }
    }
    let parsed;
    try {
        parsed = parsedOf(await adapter.drive.parse(params, files, { ...contextOf({ since, watermark, vantage }), now: fetchedAt, ...(asked ? { questions: asked } : {}) }));
    }
    catch (e) {
        return { kind: 'failed', status: null, error: `parse: ${errorText(e)}` };
    }
    return { ...withTerms(adapter, params, parsed), url: url(), fetchedAt };
}

/** The programs a session adapter may ask a host to run (docs/sources.md § session adapters). */
export const SESSION_TOOLS = Object.freeze(['signal-cli', 'tdjson', 'adb']);

/**
 * One read of a session adapter on a host (docs/sources.md § session adapters): a program the host runs with the
 * account's logged-in session (signal-cli as a linked device, a TDLib JSON client, adb to a phone with the app). The
 * adapter stays pure: `session.commands(params, ctx)` gives `[{ args, stdin?, env? }]` for its `tool`, `session.more`
 * may name more after the outputs (at most three rounds), `session.parse(params, outputs, ctx)` makes the records.
 * `run({ tool, args, stdin, env })` is the host's: it spawns the tool with an argument list, never a shell, and answers
 * `{ code, stdout, stderr }`. A command that exits other than 0 fails the read; its stderr is shown without secrets.
 */
export async function readSession(adapter, params, { run, now, secrets = {}, since, watermark, vantage }) {
    const given = secretsOf(adapter, secrets);
    const missing = (adapter.needs ?? []).filter(name => !Object.hasOwn(given, name));
    if (missing.length) return { kind: 'blocked', needs: missing.join(',') };
    const s = adapter.session;
    if (!SESSION_TOOLS.includes(s?.tool)) return { kind: 'failed', status: null, error: `${adapter.id}: a session names its tool (${SESSION_TOOLS.join(', ')})` };
    const ctx = { secrets: given, ...contextOf({ since, watermark, vantage }) };
    const fetchedAt = new Date(now()).toISOString();
    const outputs = [];
    const commandProblem = c => (!c || !Array.isArray(c.args) || !c.args.every(a => typeof a === 'string') ? 'a command is { args: [strings] }'
        : c.stdin !== undefined && typeof c.stdin !== 'string' ? 'a command\'s stdin is a string' : null);
    const runAll = async list => {
        for (const c of list) {
            const problem = commandProblem(c);
            if (problem) return { kind: 'failed', status: null, error: `commands: ${problem}` };
            let out;
            try {
                out = await run({ tool: s.tool, args: c.args, ...(c.stdin !== undefined ? { stdin: c.stdin } : {}), ...(c.env ? { env: c.env } : {}) });
            }
            catch (e) {
                return { kind: 'failed', status: e?.status ?? null, error: withoutSecrets(`${s.tool}: ${errorText(e)}`, given) };
            }
            if (out.code !== 0) return { kind: 'failed', status: out.status ?? null, error: withoutSecrets(`${s.tool} ${c.args[0] ?? ''} exited ${out.code}: ${String(out.stderr ?? '').slice(0, 300)}`, given) };
            outputs.push({ args: c.args, code: out.code, stdout: String(out.stdout ?? ''), stderr: String(out.stderr ?? '') });
        }
        return null;
    };
    let commands;
    try {
        commands = s.commands(params, ctx);
    }
    catch (e) {
        return { kind: 'failed', status: null, error: withoutSecrets(`commands: ${errorText(e)}`, given) };
    }
    const failed = await runAll(commands);
    if (failed) return failed;
    for (let round = 0; round < MORE_ROUNDS && typeof s.more === 'function'; round++) {
        let next;
        try {
            next = s.more(params, outputs, ctx) ?? [];
        }
        catch (e) {
            return { kind: 'failed', status: null, error: withoutSecrets(`more: ${errorText(e)}`, given) };
        }
        if (!next.length) break;
        const failedMore = await runAll(next);
        if (failedMore) return failedMore;
    }
    let parsed;
    try {
        parsed = parsedOf(await s.parse(params, outputs, contextOf({ since, watermark, vantage })));
    }
    catch (e) {
        return { kind: 'failed', status: null, error: withoutSecrets(`parse: ${errorText(e)}`, given) };
    }
    return { ...withTerms(adapter, params, parsed), url: withoutSecrets(`${s.tool}:${commands[0]?.args.join(' ') ?? ''}`, given), fetchedAt };
}

/**
 * A page adapter's read: each page rendered by `render(page)` (the browser of the path: a host's headless Chrome, a
 * VM's, a phone's) → `{ url, status, html }`, then the adapter's pure `extract(params, pages)` (each page with `at`, when
 * it was read). A path with no browser
 * gives no `render`: the read fails with why, and nothing is fetched another way. A page that does not render ends
 * the read. A scrolled page (`scroll`) is read by a browser that scrolls (docs/sources.md § page adapters): it keeps
 * what `scroll.pick` selects after each turn of the wheel and stops when the adapter's `enough(params, parts, ctx)`
 * says so, at `scroll.max` turns, or at the list's end; its `html` is the parts it kept.
 */
async function readPages(adapter, params, pages, { fetch, render, refused, given, fetchedAt, now, ctx = {} }) {
    if (typeof render !== 'function')
        return { kind: 'failed', status: null, error: `${adapter.id} reads pages in a browser: its source says via="${PAGE_VIAS.join('", "')}"` };
    // A `gate` is fetched before any page renders (program-page's robots.txt) and says which pages may: a page it holds back
    // is never requested. The answers go to `extract` as `ctx.gate`.
    if (adapter.gate) {
        const answers = [];
        for (const request of adapter.gate.requests(params)) {
            const got = await fetchOne(request, fetch, given, request.optional ? undefined : refused);
            if (got.failed && !request.optional) return got.failed;
            answers.push(got.response ?? { url: request.url, status: got.failed.status ?? 0, headers: {}, text: '' });
        }
        ctx = { ...ctx, gate: answers };
        pages = adapter.gate.admit(params, answers, pages);
    }
    const rendered = [];
    for (const page of pages) {
        let got;
        try {
            got = await render(page, page.scroll && typeof adapter.enough === 'function' ? { enough: parts => adapter.enough(params, parts, ctx) } : {});
        }
        catch (e) {
            return { kind: 'failed', status: e?.status ?? null, error: withoutSecrets(`render ${page.url}: ${errorText(e)}`, given) };
        }
        if (!got || typeof got.html !== 'string') return { kind: 'failed', status: null, error: `render ${page.url}: the browser gave no page` };
        if (got.status && (got.status < 200 || got.status > 299)) return { kind: 'failed', status: got.status, error: `render ${page.url}: HTTP ${got.status}` };
        // `at`: when the browser read it; a listing has no time of its own, so its records are dated by the read.
        rendered.push({ url: got.url ?? page.url, status: got.status ?? 200, html: got.html, at: new Date(now()).toISOString() });
    }
    // `extract` gives records, or what a parse may say beside them (a login page: `gap: access_denied`).
    let parsed;
    try {
        parsed = parsedOf(await adapter.extract(params, rendered, ctx));
    }
    catch (e) {
        return { kind: 'failed', status: null, error: withoutSecrets(`extract: ${errorText(e).replace('parse gave no list', 'extract gave no list')}`, given) };
    }
    return { ...withTerms(adapter, params, parsed), url: withoutSecrets(pages[0]?.url ?? '', given), fetchedAt };
}
