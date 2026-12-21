/**
 * Intent-triggered hover/focus preloading and account-scoped Stale-While-Revalidate (SWR)
 * client cache for top-of-fold read-only listings.
 *
 * Shared across the workbench shell (`app.js`, `apps-tab.js`, `side-list.js`) and bundled
 * React apps (`web-app-worker/src/lib/swrCache.ts`) via `globalThis.__COMMANDAGI_SWR_CACHE`,
 * so a hover prefetch started on the rail or app picker coalesces directly with the page's
 * mount request into a single network round trip.
 */

export const DEFAULT_FRESH_MS = 30_000;
export const DEFAULT_MAX_STALE_MS = 300_000;
export const DEFAULT_DWELL_MS = 60;
export const DEFAULT_THREAD_TAIL = 30;
export const DEFAULT_PREWARM_COUNT = 5;
const THREAD_TAIL_DB_NAME = 'commandagi-thread-tail-v1';
const THREAD_TAIL_STORE_NAME = 'tails';
const DEFAULT_MAX_ENTRIES = 48;
const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const STORAGE_PREFIX = 'cagi-swr:v1:';
const INDEX_KEY = `${STORAGE_PREFIX}__index__`;

/** True when the browser/network asks to avoid speculative background data fetches. */
export function isSaveData(nav = globalThis.navigator) {
    return Boolean(nav?.connection?.saveData);
}

/** Normalize a workbench picker id (`home:threads`, `editor:3d`, `marketplace`) to its app id. */
export function normalizeAppId(pickerId) {
    if (typeof pickerId !== 'string' || !pickerId)
        return null;
    if (pickerId.startsWith('home:'))
        return pickerId.slice(5);
    if (pickerId.startsWith('editor:'))
        return pickerId.slice(7).split(':')[0] || null;
    return pickerId;
}

/**
 * True when `url` is a public, viewer-independent catalog endpoint whose cached snapshot
 * may be keyed under the shared `'public'` scope rather than per account.
 */
export function isPublicCatalogUrl(url) {
    if (typeof url !== 'string')
        return false;
    return url.startsWith('/platform/v1/app/marketplace/')
        || url.startsWith('/platform/v1/marketplace/')
        || url.startsWith('/platform/v1/app/listing-summaries?')
        || url.startsWith('/platform/v1/listing-summaries?');
}

/**
 * True when a GET to `url` is an eligible top-of-fold read-only listing that benefits from
 * SWR caching and in-flight coalescing.
 */
export function isCacheableTopOfFoldUrl(url) {
    if (typeof url !== 'string')
        return false;
    if (isPublicCatalogUrl(url))
        return true;
    // Account-scoped top-of-fold listings: Drive root, Threads, Agents, Sites, Skills, Evals.
    return url === '/platform/v1/app/drive'
        || url.startsWith('/platform/v1/app/drive?')
        || url === '/platform/v1/me/threads'
        || url === '/platform/v1/agents/lineage'
        || url === '/platform/v1/sites'
        || url === '/platform/v1/skills'
        || url === '/platform/v1/evals?official=false';
}

/**
 * Lightweight top-of-fold read-only URLs to warm after hover dwell for ONE hovered app.
 * Never fans out across unrelated apps.
 */
export function topOfFoldUrlsForApp(appId, { signedIn = false } = {}) {
    const id = normalizeAppId(appId);
    if (!id)
        return [];
    if (id === 'marketplace') {
        return [
            '/platform/v1/app/marketplace/entries?path=marketplace',
            '/platform/v1/app/listing-summaries?path=marketplace',
            '/platform/v1/app/marketplace/bytes?path=marketplace%2F.view.json',
        ];
    }
    if (!signedIn)
        return [];
    if (id === 'file-browser' || id === 'files')
        return ['/platform/v1/app/drive'];
    if (id === 'threads')
        return ['/platform/v1/me/threads'];
    if (id === 'agents')
        return ['/platform/v1/agents/lineage'];
    if (id === 'sites')
        return ['/platform/v1/sites'];
    return [];
}

function defaultAccountScope() {
    return globalThis.__COMMANDAGI_ACCOUNT_ID || 'guest';
}

function defaultStorage() {
    try {
        return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    }
    catch {
        return null;
    }
}

function byteLengthOf(text) {
    if (typeof text !== 'string')
        return 0;
    if (typeof TextEncoder !== 'undefined')
        return new TextEncoder().encode(text).byteLength;
    return text.length * 2;
}

function cloneSnapshot(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (typeof structuredClone === 'function') {
        try {
            return structuredClone(value);
        }
        catch {
            // Fall through for non-structured-cloneable values.
        }
    }
    if (Array.isArray(value))
        return value.slice();
    return { ...value };
}

function cloneEntry(entry) {
    return entry ? { ...entry, data: cloneSnapshot(entry.data) } : entry;
}

/**
 * Create an account-scoped SWR cache with in-memory LRU, optional `localStorage` persistence,
 * in-flight Promise coalescing, silent background revalidation, and generation-guarded mutation
 * invalidation.
 */
export function createSwrCache({
    freshMs = DEFAULT_FRESH_MS,
    maxStaleMs = DEFAULT_MAX_STALE_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    storage = defaultStorage(),
    now = () => Date.now(),
    accountScope = defaultAccountScope,
} = {}) {
    /** @type {Map<string, { raw: string, data: unknown, status: number, contentType: string, savedAt: number, bytes: number }>} */
    const memory = new Map();
    /** @type {Map<string, { promise: Promise<any>, generation: number }>} */
    const inFlight = new Map();
    /** @type {Map<string, Set<(entry: any) => void>>} */
    const listeners = new Map();
    let generation = 0;

    function resolveScope(url, scope) {
        if (scope)
            return scope;
        if (isPublicCatalogUrl(url))
            return 'public';
        return String(accountScope() || 'guest');
    }

    function keyFor(url, scope) {
        return `${resolveScope(url, scope)}|${url}`;
    }

    function storageKey(key) {
        return `${STORAGE_PREFIX}${key}`;
    }

    function readIndex() {
        if (!storage)
            return [];
        try {
            const raw = storage.getItem(INDEX_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed.filter(e => e && typeof e.k === 'string') : [];
        }
        catch {
            return [];
        }
    }

    function writeIndex(index) {
        if (!storage)
            return;
        try {
            storage.setItem(INDEX_KEY, JSON.stringify(index));
        }
        catch {
            // Private mode or storage full; in-memory LRU still serves the session.
        }
    }

    function removeFromStorage(key) {
        if (!storage)
            return;
        try {
            storage.removeItem(storageKey(key));
            const next = readIndex().filter(e => e.k !== key);
            writeIndex(next);
        }
        catch {
            // Ignore storage errors.
        }
    }

    function persistEntry(key, entry) {
        if (!storage || entry.bytes > maxEntryBytes)
            return;
        const payload = JSON.stringify({
            raw: entry.raw,
            status: entry.status,
            contentType: entry.contentType,
            savedAt: entry.savedAt,
        });
        const payloadBytes = byteLengthOf(payload);
        if (payloadBytes > maxEntryBytes)
            return;
        try {
            let index = readIndex().filter(e => e.k !== key);
            // Evict oldest persisted entries until total persisted size and count fit within caps.
            let total = index.reduce((sum, e) => sum + (Number(e.b) || 0), 0);
            while (index.length && (index.length >= maxEntries || total + payloadBytes > maxTotalBytes)) {
                const oldest = index.shift();
                total -= Number(oldest.b) || 0;
                try {
                    storage.removeItem(storageKey(oldest.k));
                }
                catch {
                    // ignore
                }
            }
            storage.setItem(storageKey(key), payload);
            index.push({ k: key, b: payloadBytes, t: entry.savedAt });
            writeIndex(index);
        }
        catch {
            // QuotaExceededError or private mode: drop oldest persisted entry and retry once.
            try {
                const index = readIndex();
                while (index.length > 0) {
                    const oldest = index.shift();
                    storage.removeItem(storageKey(oldest.k));
                }
                storage.setItem(storageKey(key), payload);
                writeIndex([{ k: key, b: payloadBytes, t: entry.savedAt }]);
            }
            catch {
                // Storage unavailable; memory LRU stays intact.
            }
        }
    }

    function hydrateFromStorage(key) {
        if (!storage)
            return null;
        try {
            const raw = storage.getItem(storageKey(key));
            if (!raw)
                return null;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed.raw !== 'string' || typeof parsed.savedAt !== 'number') {
                removeFromStorage(key);
                return null;
            }
            let data;
            try {
                data = JSON.parse(parsed.raw);
            }
            catch {
                data = parsed.raw;
            }
            const entry = {
                raw: parsed.raw,
                data,
                status: Number(parsed.status) || 200,
                contentType: typeof parsed.contentType === 'string' ? parsed.contentType : 'application/json',
                savedAt: parsed.savedAt,
                bytes: byteLengthOf(parsed.raw),
            };
            touchMemory(key, entry);
            return entry;
        }
        catch {
            removeFromStorage(key);
            return null;
        }
    }

    function touchMemory(key, entry) {
        if (memory.has(key))
            memory.delete(key);
        memory.set(key, entry);
        while (memory.size > maxEntries) {
            const oldestKey = memory.keys().next().value;
            memory.delete(oldestKey);
        }
    }

    function notify(key, entry) {
        const subs = listeners.get(key);
        if (!subs || subs.size === 0)
            return;
        for (const fn of [...subs]) {
            try {
                fn(cloneEntry(entry));
            }
            catch {
                // Listener errors never break cache updates.
            }
        }
    }

    /**
     * Peek a cached entry synchronously without hitting the network.
     * Evicts and returns null if older than `maxStaleMs`.
     */
    function peek(url, opts = {}) {
        const key = keyFor(url, opts.scope);
        const effFresh = opts.freshMs ?? freshMs;
        const effStale = opts.maxStaleMs ?? maxStaleMs;
        let entry = memory.get(key) ?? null;
        if (entry)
            touchMemory(key, entry);
        else
            entry = hydrateFromStorage(key);
        if (!entry)
            return null;
        const ageMs = Math.max(0, now() - entry.savedAt);
        if (ageMs > effStale) {
            memory.delete(key);
            removeFromStorage(key);
            return null;
        }
        return {
            ...cloneEntry(entry),
            key,
            ageMs,
            fresh: ageMs <= effFresh,
            stale: ageMs > effFresh && ageMs <= effStale,
        };
    }

    /** Store an already-serialized payload in memory LRU and localStorage. */
    function set(url, { raw, data, status = 200, contentType = 'application/json', savedAt = now() }, opts = {}) {
        const key = keyFor(url, opts.scope);
        const serialized = typeof raw === 'string' ? raw : JSON.stringify(data);
        const parsed = data !== undefined ? cloneSnapshot(data) : (() => { try { return JSON.parse(serialized); } catch { return serialized; } })();
        const prevRaw = memory.get(key)?.raw;
        const entry = {
            raw: serialized,
            data: parsed,
            status,
            contentType,
            savedAt,
            bytes: byteLengthOf(serialized),
        };
        touchMemory(key, entry);
        persistEntry(key, entry);
        if (prevRaw !== serialized)
            notify(key, entry);
        return cloneEntry(entry);
    }

    function makeResponse(entry) {
        return new Response(entry.raw, {
            status: entry.status,
            headers: {
                'content-type': entry.contentType || 'application/json',
                'x-commandagi-swr': 'hit',
            },
        });
    }

    /**
     * Execute or coalesce a network fetch for `url`, storing successful 2xx JSON/text responses.
     * Generation-guarded so a read that started before an `invalidate()` never writes stale data back.
     */
    function startNetworkFetch(url, { fetchImpl = globalThis.fetch, init, scope, prevRaw } = {}) {
        const key = keyFor(url, scope);
        const existing = inFlight.get(key);
        if (existing)
            return existing.promise;
        const startGen = generation;
        // Strip caller-specific AbortSignal from the shared request so one component unmounting
        // or a hover cancelling does not abort a coalesced click fetch.
        const sharedInit = init && 'signal' in init ? (({ signal: _s, ...rest }) => Object.keys(rest).length ? rest : undefined)(init) : init;
        let rawFetch;
        try {
            rawFetch = Promise.resolve(fetchImpl(url, sharedInit));
        }
        catch (err) {
            rawFetch = Promise.reject(err);
        }
        const promise = rawFetch
            .then(async res => {
                const raw = await res.text();
                const contentType = res.headers?.get?.('content-type') || 'application/json';
                let data;
                try {
                    data = JSON.parse(raw);
                }
                catch {
                    data = raw;
                }
                const entry = {
                    raw,
                    data,
                    status: res.status,
                    ok: res.ok,
                    contentType,
                    savedAt: now(),
                    bytes: byteLengthOf(raw),
                };
                // Only cache 2xx responses, and never write back if a mutation invalidated while in flight.
                if (res.ok && generation === startGen) {
                    const hadPrev = prevRaw ?? memory.get(key)?.raw;
                    touchMemory(key, entry);
                    persistEntry(key, entry);
                    if (hadPrev !== raw)
                        notify(key, entry);
                }
                return entry;
            })
            .finally(() => {
                if (inFlight.get(key)?.promise === promise)
                    inFlight.delete(key);
            });
        inFlight.set(key, { promise, generation: startGen });
        return promise;
    }

    /**
     * SWR fetch returning a fresh `Response` per caller (coalescing concurrent in-flight requests).
     * - Fresh hit: returns cached Response in 0 ms, zero network requests.
     * - Stale hit: returns cached Response in 0 ms AND triggers silent background revalidation.
     * - Miss / expired: coalesces onto any in-flight request or starts one.
     */
    async function fetchResponse(url, opts = {}) {
        const hit = !opts.force ? peek(url, opts) : null;
        if (hit?.fresh)
            return makeResponse(hit);
        if (hit?.stale) {
            void startNetworkFetch(url, { ...opts, prevRaw: hit.raw })
                .then(fresh => {
                    if (fresh.ok && fresh.raw !== hit.raw)
                        opts.onRevalidate?.(cloneEntry(fresh));
                })
                .catch(() => { });
            return makeResponse(hit);
        }
        const entry = await startNetworkFetch(url, opts);
        return new Response(entry.raw, {
            status: entry.status,
            headers: { 'content-type': entry.contentType || 'application/json' },
        });
    }

    /**
     * SWR fetch returning parsed JSON data directly.
     * Throws on non-2xx responses (matching `platformGet` / JSON API callers).
     */
    async function fetchJson(url, opts = {}) {
        const hit = !opts.force ? peek(url, opts) : null;
        if (hit?.fresh)
            return hit.data;
        if (hit?.stale) {
            void startNetworkFetch(url, { ...opts, prevRaw: hit.raw })
                .then(fresh => {
                    if (fresh.ok && fresh.raw !== hit.raw)
                        opts.onUpdate?.(cloneSnapshot(fresh.data));
                })
                .catch(() => { });
            return hit.data;
        }
        const entry = await startNetworkFetch(url, opts);
        if (!entry.ok)
            throw Error(`${entry.status} ${String(entry.raw ?? '').slice(0, 200)}`);
        return cloneSnapshot(entry.data);
    }

    /** Subscribe to background revalidation updates for `url`. Returns an unsubscribe callback. */
    function subscribe(url, fn, opts = {}) {
        const key = keyFor(url, opts.scope);
        let subs = listeners.get(key);
        if (!subs) {
            subs = new Set();
            listeners.set(key, subs);
        }
        subs.add(fn);
        return () => {
            subs.delete(fn);
            if (subs.size === 0)
                listeners.delete(key);
        };
    }

    /**
     * Invalidate cache entries matching `match`:
     * - string: matches exact URL or URL prefix (across any scope)
     * - RegExp: tests the URL portion of the key
     * - function: `(url, scope, key) => boolean`
     * Bumps the mutation generation so any pre-mutation in-flight read cannot repopulate stale data.
     */
    function invalidate(match) {
        generation++;
        const matches = key => {
            const sep = key.indexOf('|');
            const scope = sep >= 0 ? key.slice(0, sep) : '';
            const url = sep >= 0 ? key.slice(sep + 1) : key;
            if (typeof match === 'function')
                return Boolean(match(url, scope, key));
            if (match instanceof RegExp)
                return match.test(url);
            if (typeof match === 'string')
                return url === match || url.startsWith(match) || key === match;
            return true;
        };
        for (const key of [...memory.keys()]) {
            if (matches(key))
                memory.delete(key);
        }
        for (const key of [...inFlight.keys()]) {
            if (matches(key))
                inFlight.delete(key);
        }
        if (storage) {
            const index = readIndex();
            const kept = [];
            for (const item of index) {
                if (matches(item.k)) {
                    try {
                        storage.removeItem(storageKey(item.k));
                    }
                    catch {
                        // ignore
                    }
                }
                else
                    kept.push(item);
            }
            if (kept.length !== index.length)
                writeIndex(kept);
        }
    }

    /** Drop all private entries belonging to `accountId` (keeps `'public'` catalog entries intact). */
    function invalidateAccount(accountId = accountScope()) {
        const target = String(accountId || 'guest');
        invalidate((_url, scope) => scope === target);
    }

    function clear() {
        invalidate(() => true);
    }

    function hasInFlight(url, opts = {}) {
        return inFlight.has(keyFor(url, opts.scope));
    }

    return {
        keyFor,
        peek,
        set,
        fetchResponse,
        fetchJson,
        subscribe,
        invalidate,
        invalidateAccount,
        clear,
        hasInFlight,
        stats: () => ({ memorySize: memory.size, inFlightSize: inFlight.size, generation }),
    };
}

/** Shared singleton SWR cache exposed on `globalThis` so shell and bundled React apps share one cache + in-flight map. */
export function getSharedSwrCache() {
    return globalThis.__COMMANDAGI_SWR_CACHE ??= createSwrCache();
}

/**
 * Prefetch top-of-fold read-only data for a SINGLE hovered/focused app into the shared SWR cache.
 * Respects `navigator.connection?.saveData` and never fans out across multiple apps.
 */
export function prefetchAppData(appId, {
    signedIn = false,
    headers = undefined,
    fetchImpl = globalThis.fetch,
    cache = getSharedSwrCache(),
    nav = globalThis.navigator,
} = {}) {
    if (isSaveData(nav) || typeof fetchImpl !== 'function')
        return [];
    const urls = topOfFoldUrlsForApp(appId, { signedIn });
    if (!urls.length)
        return [];
    return urls.map(url => {
        // Skip if already fresh in cache or already in flight.
        const hit = cache.peek(url);
        if (hit?.fresh || cache.hasInFlight(url))
            return Promise.resolve(hit ?? null);
        const init = !isPublicCatalogUrl(url) && headers && Object.keys(headers).length ? { headers } : undefined;
        return cache.fetchResponse(url, { fetchImpl, init }).catch(() => null);
    });
}

const threadTailRevisions = new WeakMap();

function revisionMapFor(cache) {
    let map = threadTailRevisions.get(cache);
    if (!map) {
        map = new Map();
        threadTailRevisions.set(cache, map);
    }
    return map;
}

function openThreadTailDb(idb = globalThis.indexedDB) {
    if (!idb || typeof idb.open !== 'function')
        return Promise.resolve(null);
    return new Promise(resolve => {
        let settled = false;
        const done = value => {
            if (settled)
                return;
            settled = true;
            resolve(value);
        };
        try {
            const req = idb.open(THREAD_TAIL_DB_NAME, 1);
            req.onupgradeneeded = () => {
                try {
                    const db = req.result;
                    if (db && !db.objectStoreNames?.contains?.(THREAD_TAIL_STORE_NAME))
                        db.createObjectStore(THREAD_TAIL_STORE_NAME);
                }
                catch {
                    // Best-effort schema creation.
                }
            };
            req.onsuccess = () => done(req.result ?? null);
            req.onerror = () => done(null);
            req.onblocked = () => done(null);
        }
        catch {
            done(null);
        }
    });
}

function readThreadTailIdb(key, idb) {
    return openThreadTailDb(idb).then(db => {
        if (!db)
            return null;
        return new Promise(resolve => {
            let settled = false;
            const finish = value => {
                if (settled)
                    return;
                settled = true;
                try {
                    db.close?.();
                }
                catch {
                    // ignore
                }
                resolve(value);
            };
            try {
                const tx = db.transaction(THREAD_TAIL_STORE_NAME, 'readonly');
                const store = tx.objectStore(THREAD_TAIL_STORE_NAME);
                const req = store.get(key);
                req.onsuccess = () => finish(req.result ?? null);
                req.onerror = () => finish(null);
                tx.onerror = () => finish(null);
                tx.onabort = () => finish(null);
            }
            catch {
                finish(null);
            }
        });
    });
}

function writeThreadTailIdb(key, entry, idb) {
    return openThreadTailDb(idb).then(db => {
        if (!db)
            return false;
        return new Promise(resolve => {
            let settled = false;
            const finish = ok => {
                if (settled)
                    return;
                settled = true;
                try {
                    db.close?.();
                }
                catch {
                    // ignore
                }
                resolve(ok);
            };
            try {
                const tx = db.transaction(THREAD_TAIL_STORE_NAME, 'readwrite');
                const store = tx.objectStore(THREAD_TAIL_STORE_NAME);
                const req = store.put({ ...entry, data: cloneSnapshot(entry?.data) }, key);
                tx.oncomplete = () => finish(true);
                req.onerror = () => finish(false);
                tx.onerror = () => finish(false);
                tx.onabort = () => finish(false);
            }
            catch {
                finish(false);
            }
        });
    });
}

/**
 * Build the canonical slim thread-tail URL shared across prefetch and cache reads.
 */
export function threadTailUrl(threadId, tail = DEFAULT_THREAD_TAIL) {
    const rawTail = Number(tail);
    const tailCount = Number.isFinite(rawTail) && rawTail > 0 ? Math.floor(rawTail) : DEFAULT_THREAD_TAIL;
    return `/platform/v1/threads/${encodeURIComponent(threadId)}/chat?slim=1&tail=${tailCount}`;
}

/**
 * Normalize a thread row or raw thread id (`thread:<id>` → `<id>`).
 */
export function threadIdOfRow(row) {
    if (!row || typeof row.id !== 'string' || !row.id)
        return null;
    return row.id.startsWith('thread:') ? (row.id.slice(7) || null) : row.id;
}

/**
 * Extract the cloud/live thread-tail prefetch target (`{ id, revision }`) from a
 * "My Threads" Home row, or `null` for local-only runs with no platform chat tail.
 */
export function threadTailTarget(row) {
    if (!row || typeof row.id !== 'string' || !row.id)
        return null;
    const id = row.id.startsWith('thread:')
        ? (row.id.slice(7) || null)
        : row.live
            ? row.id
            : null;
    if (!id)
        return null;
    const revision = row.revision ?? row.lastAt ?? row.updatedAt ?? row.updated ?? row.t ?? undefined;
    return { id, revision };
}

/**
 * Read a previously prefetched slim thread tail from the SWR cache (or IndexedDB if cold),
 * returning `null` when absent, expired, or mismatched on `revision`.
 */
export async function readPrefetchedThreadTail(threadId, {
    revision = undefined,
    tail = DEFAULT_THREAD_TAIL,
    cache = getSharedSwrCache(),
    idb = globalThis.indexedDB,
    scope = undefined,
    maxStaleMs = DEFAULT_MAX_STALE_MS,
    now = () => Date.now(),
} = {}) {
    if (typeof threadId !== 'string' || !threadId)
        return null;
    const url = threadTailUrl(threadId, tail);
    const key = cache.keyFor(url, scope);
    const revisions = revisionMapFor(cache);
    const revisionMatches = rev => revision === undefined || rev === revision;
    const swrHit = cache.peek(url, { scope, maxStaleMs });
    if (swrHit && revisionMatches(revisions.get(key)))
        return swrHit.data;
    const idbEntry = await readThreadTailIdb(key, idb);
    if (idbEntry && typeof idbEntry.savedAt === 'number' && Math.max(0, now() - idbEntry.savedAt) <= maxStaleMs && revisionMatches(idbEntry.revision)) {
        const data = idbEntry.data !== undefined ? idbEntry.data : (() => {
            try { return JSON.parse(idbEntry.raw); } catch { return idbEntry.raw; }
        })();
        cache.set(url, { raw: idbEntry.raw, data, status: 200, contentType: 'application/json', savedAt: idbEntry.savedAt }, { scope });
        if (idbEntry.revision !== undefined)
            revisions.set(key, idbEntry.revision);
        return cloneSnapshot(data);
    }
    return null;
}

/**
 * Prefetch the slim tail of a thread's chat transcript into an IndexedDB-backed cache,
 * falling back cleanly to the in-memory/SWR cache when `indexedDB` is unavailable.
 * Respects `navigator.connection?.saveData`.
 */
export async function prefetchThreadTail(threadId, {
    revision = undefined,
    tail = DEFAULT_THREAD_TAIL,
    headers = undefined,
    fetchImpl = globalThis.fetch,
    cache = getSharedSwrCache(),
    nav = globalThis.navigator,
    idb = globalThis.indexedDB,
    scope = undefined,
    maxStaleMs = DEFAULT_MAX_STALE_MS,
    now = () => Date.now(),
} = {}) {
    if (typeof threadId !== 'string' || !threadId || isSaveData(nav))
        return null;
    const url = threadTailUrl(threadId, tail);
    const key = cache.keyFor(url, scope);
    const revisions = revisionMapFor(cache);
    const swrHit = cache.peek(url, { scope, maxStaleMs });
    const cachedRevision = revisions.get(key);
    const revisionMatches = rev => revision === undefined || rev === revision;

    if (swrHit && swrHit.fresh && revisionMatches(cachedRevision))
        return swrHit.data;

    // Try IndexedDB before hitting the network when available.
    const idbEntry = await readThreadTailIdb(key, idb);
    if (idbEntry && typeof idbEntry.savedAt === 'number' && Math.max(0, now() - idbEntry.savedAt) <= maxStaleMs && revisionMatches(idbEntry.revision)) {
        const data = idbEntry.data !== undefined ? idbEntry.data : (() => {
            try { return JSON.parse(idbEntry.raw); } catch { return idbEntry.raw; }
        })();
        cache.set(url, { raw: idbEntry.raw, data, status: 200, contentType: 'application/json', savedAt: idbEntry.savedAt }, { scope });
        if (idbEntry.revision !== undefined)
            revisions.set(key, idbEntry.revision);
        return cloneSnapshot(data);
    }

    if (typeof fetchImpl !== 'function')
        return null;
    const force = revision !== undefined && swrHit !== null && cachedRevision !== revision;
    const init = headers && Object.keys(headers).length ? { headers } : undefined;
    try {
        const res = await cache.fetchResponse(url, { fetchImpl, init, scope, force });
        if (!res.ok)
            return null;
        const raw = await res.text();
        let data;
        try {
            data = JSON.parse(raw);
        }
        catch {
            data = raw;
        }
        const savedAt = now();
        if (revision !== undefined)
            revisions.set(key, revision);
        else
            revisions.delete(key);
        await writeThreadTailIdb(key, { raw, data, revision, savedAt }, idb);
        return data;
    }
    catch {
        return null;
    }
}

/**
 * Schedule an idle prewarm of the top `limit` (default 5) threads' slim tails.
 * Uses `requestIdleCallback` when available with a `setTimeout` fallback,
 * skips when `Save-Data` is active, dedups per list snapshot when `seenKeys` is provided,
 * and returns a `cancel()` function.
 */
export function scheduleThreadTailPrewarm(threads, {
    limit = DEFAULT_PREWARM_COUNT,
    timeoutMs = 1500,
    fallbackDelayMs = 150,
    nav = globalThis.navigator,
    seenKeys = null,
    prefetch = (id, opts) => prefetchThreadTail(id, opts),
    requestIdle = typeof globalThis.requestIdleCallback === 'function'
        ? (cb, opts) => globalThis.requestIdleCallback(cb, opts)
        : null,
    cancelIdle = typeof globalThis.cancelIdleCallback === 'function'
        ? id => globalThis.cancelIdleCallback(id)
        : null,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = id => clearTimeout(id),
    prefetchOpts = undefined,
} = {}) {
    const noop = () => { };
    if (isSaveData(nav))
        return noop;
    const rawLimit = Number(limit);
    const cap = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_PREWARM_COUNT;
    const seen = new Set();
    const targets = [];
    for (const t of Array.isArray(threads) ? threads : []) {
        if (targets.length >= cap)
            break;
        const id = threadIdOfRow(t);
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        targets.push({ id, revision: t.revision ?? t.lastAt ?? t.updatedAt ?? t.updated ?? t.t ?? undefined });
    }
    if (!targets.length)
        return noop;
    const snapshotKey = targets.map(t => `${t.id}@${t.revision ?? ''}`).join('|');
    if (seenKeys) {
        if (seenKeys.has(snapshotKey))
            return noop;
        seenKeys.add(snapshotKey);
    }
    let cancelled = false;
    const run = () => {
        if (cancelled || isSaveData(nav))
            return;
        for (const t of targets)
            void prefetch(t.id, { ...prefetchOpts, revision: t.revision });
    };
    if (requestIdle) {
        const idleId = requestIdle(run, { timeout: timeoutMs });
        return () => {
            cancelled = true;
            cancelIdle?.(idleId);
        };
    }
    const timer = setTimer(run, fallbackDelayMs);
    return () => {
        cancelled = true;
        clearTimer(timer);
    };
}

/**
 * Hover/focus intent controller:
 * - On `enter(id)`: immediately calls `preload()` (modulepreload JS closure + CSS), cancels any
 *   prior button's dwell timer, and schedules `prefetch()` after `dwellMs` (default 60 ms) unless
 *   `Save-Data` is active.
 * - On `leave(id)`: cancels the pending dwell timer so fast pointer sweeps across rail/picker
 *   buttons fire ZERO speculative data fetches.
 */
export function createHoverPrefetcher({
    dwellMs = DEFAULT_DWELL_MS,
    nav = globalThis.navigator,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = id => clearTimeout(id),
} = {}) {
    let activeId = null;
    let timer = null;

    function cancel(id) {
        if (id !== undefined && activeId !== id)
            return;
        if (timer !== null) {
            clearTimer(timer);
            timer = null;
        }
        activeId = null;
    }

    function enter(id, { preload, prefetch } = {}) {
        if (!id || (activeId === id && timer !== null))
            return;
        try {
            preload?.();
        }
        catch {
            // Preload errors are best-effort.
        }
        // Moving onto a different target immediately cancels any pending dwell from the previous one.
        cancel();
        if (typeof prefetch !== 'function' || isSaveData(nav))
            return;
        activeId = id;
        timer = setTimer(() => {
            timer = null;
            const current = activeId;
            activeId = null;
            if (current === id && !isSaveData(nav)) {
                try {
                    prefetch();
                }
                catch {
                    // Best-effort speculative prefetch.
                }
            }
        }, dwellMs);
    }

    function attrs(id, handlers = {}) {
        const onEnter = () => enter(id, handlers);
        const onLeave = () => cancel(id);
        return {
            onPointerenter: onEnter,
            onPointerleave: onLeave,
            onPointercancel: onLeave,
            onMouseenter: onEnter,
            onMouseleave: onLeave,
            onFocus: onEnter,
            onBlur: onLeave,
        };
    }

    return { enter, leave: cancel, cancel, attrs };
}
