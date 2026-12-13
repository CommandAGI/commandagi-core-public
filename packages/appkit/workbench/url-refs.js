/**
 * Deterministic, collision-safe short URL reference registry (`#f/<id>` and `#d/<id>`).
 *
 * Maps canonical file/folder addresses (e.g. `local://…`, `cloud://…`, `browser://…`) and
 * address-backed `/app/files/at/…` routes to compact 8-character base36 IDs (or caller-supplied
 * Drive node IDs), persisted in `localStorage` under a bounded LRU (`cagi:url-refs:v1`).
 * Synchronous and zero-latency so boot/popstate/hashchange restore works immediately.
 */
import { isAddress } from '../../domain/world/addresses.js';

export const URL_REFS_STORAGE_KEY = 'cagi:url-refs:v1';
export const DEFAULT_MAX_REFS = 2000;
export const SHORT_REF_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const BASE36_8_MOD = 36n ** 8n;

/** Compute a deterministic 8-character base36 hash of `target` (FNV-1a 64-bit + SplitMix64 avalanche). */
export function hashRefId(target, salt = '') {
    const text = salt ? `${target}\0${salt}` : String(target);
    let h = FNV64_OFFSET;
    for (let i = 0; i < text.length; i++) {
        h ^= BigInt(text.charCodeAt(i));
        h = (h * FNV64_PRIME) & MASK64;
    }
    h ^= h >> 30n;
    h = (h * 0xbf58476d1ce4e5b9n) & MASK64;
    h ^= h >> 27n;
    h = (h * 0x94d049bb133111ebn) & MASK64;
    h ^= h >> 31n;
    return (h % BASE36_8_MOD).toString(36).padStart(8, '0');
}

/** Whether a URL target should be shortened automatically by `urlSync` (addresses and `/app/files/at/…` paths). */
export function isShortenableTarget(target) {
    if (typeof target !== 'string')
        return false;
    const t = target.trim();
    if (!t)
        return false;
    return isAddress(t) || t.startsWith('/app/files/at/');
}

function safeDefaultStorage() {
    try {
        return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
    }
    catch {
        return null;
    }
}

function normalizeTarget(target) {
    if (typeof target !== 'string')
        return null;
    const t = target.trim();
    return t ? t : null;
}

function normalizeId(id) {
    if (typeof id !== 'string')
        return null;
    const t = id.trim();
    return t && SHORT_REF_ID_RE.test(t) ? t : null;
}

/**
 * Create a bounded-LRU `shortId <-> target` registry backed by `storage` (defaults to `localStorage`).
 */
export function createUrlRefs({
    storage = safeDefaultStorage(),
    storageKey = URL_REFS_STORAGE_KEY,
    maxEntries = DEFAULT_MAX_REFS,
} = {}) {
    const cap = Math.max(1, Number.isFinite(maxEntries) ? Math.floor(maxEntries) : DEFAULT_MAX_REFS);
    /** Ordered oldest → newest (`id -> target`). */
    const idToTarget = new Map();
    /** Reverse index (`target -> preferred id`). */
    const targetToId = new Map();

    function evictIfNeeded() {
        while (idToTarget.size > cap) {
            const oldestKey = idToTarget.keys().next().value;
            if (oldestKey === undefined)
                break;
            const oldestTarget = idToTarget.get(oldestKey);
            idToTarget.delete(oldestKey);
            if (oldestTarget !== undefined && targetToId.get(oldestTarget) === oldestKey)
                targetToId.delete(oldestTarget);
        }
    }

    function touch(id, target) {
        idToTarget.delete(id);
        idToTarget.set(id, target);
        targetToId.set(target, id);
    }

    function readFromStorage() {
        if (!storage || typeof storage.getItem !== 'function')
            return;
        let raw = null;
        try {
            raw = storage.getItem(storageKey);
        }
        catch {
            return;
        }
        if (!raw)
            return;
        let parsed = null;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            return;
        }
        const entries = Array.isArray(parsed?.entries) ? parsed.entries : null;
        if (!entries)
            return;
        for (const pair of entries) {
            if (!Array.isArray(pair) || pair.length < 2)
                continue;
            const id = normalizeId(pair[0]);
            const target = normalizeTarget(pair[1]);
            if (!id || !target)
                continue;
            if (!idToTarget.has(id)) {
                idToTarget.set(id, target);
                if (!targetToId.has(target))
                    targetToId.set(target, id);
            }
        }
        evictIfNeeded();
    }

    function writeToStorage() {
        if (!storage || typeof storage.setItem !== 'function')
            return;
        try {
            storage.setItem(storageKey, JSON.stringify({ v: 1, entries: [...idToTarget.entries()] }));
        }
        catch {
            // Quota or private-browsing error — keep in-memory registry working.
        }
    }

    readFromStorage();

    /**
     * Register `target` (optionally with a caller-provided Drive node ID `preferredId`) and return its short ID.
     * Collisions against a different target automatically probe deterministic salted hashes.
     */
    function register(target, preferredId = null) {
        const clean = normalizeTarget(target);
        if (!clean)
            return null;

        const pref = normalizeId(preferredId);
        if (pref) {
            const existingForPref = idToTarget.get(pref);
            if (existingForPref === clean) {
                touch(pref, clean);
                return pref;
            }
            if (existingForPref === undefined) {
                readFromStorage();
                const afterSync = idToTarget.get(pref);
                if (afterSync === undefined || afterSync === clean) {
                    touch(pref, clean);
                    evictIfNeeded();
                    writeToStorage();
                    return pref;
                }
            }
        }

        const existingId = targetToId.get(clean);
        if (existingId && idToTarget.get(existingId) === clean) {
            touch(existingId, clean);
            return existingId;
        }

        readFromStorage();
        const syncedId = targetToId.get(clean);
        if (syncedId && idToTarget.get(syncedId) === clean) {
            touch(syncedId, clean);
            return syncedId;
        }

        let id = hashRefId(clean);
        for (let attempt = 1; idToTarget.has(id) && idToTarget.get(id) !== clean; attempt++) {
            id = hashRefId(clean, String(attempt));
        }

        touch(id, clean);
        evictIfNeeded();
        writeToStorage();
        return id;
    }

    /** Shorten any non-empty target string to its deterministic short ID. */
    function shorten(target, preferredId = null) {
        return register(target, preferredId);
    }

    /** Shorten only canonical addresses (`local://…`, `cloud://…`, `browser://…`, …) and `/app/files/at/…` routes. */
    function shortenAddress(target) {
        return isShortenableTarget(target) ? register(target) : null;
    }

    /** Resolve a short ID back to its canonical target string, or `null` if unknown. */
    function resolve(id) {
        const cleanId = normalizeId(id);
        if (!cleanId)
            return null;
        let target = idToTarget.get(cleanId);
        if (target === undefined) {
            readFromStorage();
            target = idToTarget.get(cleanId);
        }
        if (target === undefined)
            return null;
        touch(cleanId, target);
        return target;
    }

    function has(id) {
        return resolve(id) !== null;
    }

    function size() {
        return idToTarget.size;
    }

    function clear() {
        idToTarget.clear();
        targetToId.clear();
        if (storage && typeof storage.removeItem === 'function') {
            try {
                storage.removeItem(storageKey);
            }
            catch {
                // Ignore storage errors on clear.
            }
        }
    }

    return { shorten, shortenAddress, register, resolve, has, size, clear };
}
