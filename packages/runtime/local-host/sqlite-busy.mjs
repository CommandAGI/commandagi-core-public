/**
 * SQLite concurrency hardening helpers for the local host (zero external dependencies).
 *
 * Ensures connections configure `PRAGMA busy_timeout` to at least 5000ms and retries transient
 * `SQLITE_BUSY` / `SQLITE_LOCKED` contention with bounded exponential backoff and jitter.
 */

export const MIN_SQLITE_BUSY_TIMEOUT_MS = 5000;
export const DEFAULT_SQLITE_RETRY_ATTEMPTS = 5;
export const DEFAULT_SQLITE_RETRY_BASE_MS = 25;
export const DEFAULT_SQLITE_RETRY_MAX_MS = 400;

const SQLITE_BUSY_CODE_RE = /^SQLITE_(?:BUSY|LOCKED)(?:_|$)/i;
const SQLITE_BUSY_MESSAGE_RE = /\bSQLITE_(?:BUSY|LOCKED)\b|database(?:\s+table)?\s+is\s+locked/i;
const SQLITE_PRIMARY_BUSY = 5;
const SQLITE_PRIMARY_LOCKED = 6;

const SYNC_SLEEP_STATE = new Int32Array(new SharedArrayBuffer(4));

function clampTimeoutMs(timeoutMs) {
    const value = Number(timeoutMs);
    if (!Number.isFinite(value))
        return MIN_SQLITE_BUSY_TIMEOUT_MS;
    return Math.max(MIN_SQLITE_BUSY_TIMEOUT_MS, Math.ceil(value));
}

function normalizeRetryOptions(opts = {}) {
    const rawAttempts = Number(opts.attempts ?? DEFAULT_SQLITE_RETRY_ATTEMPTS);
    const attempts = Number.isFinite(rawAttempts) ? Math.max(1, Math.floor(rawAttempts)) : DEFAULT_SQLITE_RETRY_ATTEMPTS;

    const rawBase = Number(opts.baseMs ?? DEFAULT_SQLITE_RETRY_BASE_MS);
    const baseMs = Number.isFinite(rawBase) && rawBase >= 0 ? rawBase : DEFAULT_SQLITE_RETRY_BASE_MS;

    const rawMax = Number(opts.maxMs ?? DEFAULT_SQLITE_RETRY_MAX_MS);
    const maxMs = Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : DEFAULT_SQLITE_RETRY_MAX_MS;

    const random = typeof opts.random === 'function' ? opts.random : Math.random;
    const sleep = typeof opts.sleep === 'function' ? opts.sleep : null;
    return { attempts, baseMs, maxMs, random, sleep };
}

function computeBackoffDelayMs(attempt, baseMs, maxMs, random) {
    const cap = Math.min(maxMs, baseMs * (2 ** attempt));
    if (cap <= 0)
        return 0;
    const rawRand = Number(random());
    const r = Number.isFinite(rawRand) ? Math.min(1, Math.max(0, rawRand)) : 0;
    return Math.min(maxMs, Math.round(cap * (0.5 + 0.5 * r)));
}

function defaultAsyncSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultSyncSleep(ms) {
    if (ms > 0)
        Atomics.wait(SYNC_SLEEP_STATE, 0, 0, ms);
}

/**
 * Apply `PRAGMA busy_timeout` to a SQLite database handle, clamping values below 5000ms up to
 * `MIN_SQLITE_BUSY_TIMEOUT_MS`. Supports both `db.pragma(...)` (e.g. better-sqlite3) and
 * `db.exec(...)` (e.g. `node:sqlite` `DatabaseSync`).
 *
 * @returns {number} The applied busy timeout in milliseconds.
 */
export function configureSqliteBusyTimeout(db, timeoutMs = MIN_SQLITE_BUSY_TIMEOUT_MS) {
    if (!db || (typeof db.pragma !== 'function' && typeof db.exec !== 'function'))
        throw new TypeError('SQLite database handle must expose exec() or pragma()');
    const appliedMs = clampTimeoutMs(timeoutMs);
    if (typeof db.pragma === 'function')
        db.pragma(`busy_timeout = ${appliedMs}`);
    else
        db.exec(`PRAGMA busy_timeout = ${appliedMs};`);
    return appliedMs;
}

/**
 * Return true if `err` (or any nested `err.cause`) represents a transient SQLite busy or locked error.
 */
export function isSqliteBusyError(err) {
    const seen = new Set();
    let current = err;
    while (current !== null && current !== undefined) {
        if (typeof current === 'string')
            return SQLITE_BUSY_MESSAGE_RE.test(current);
        if (typeof current !== 'object' || seen.has(current))
            return false;
        seen.add(current);
        if (typeof current.code === 'string' && SQLITE_BUSY_CODE_RE.test(current.code))
            return true;
        if (Number.isInteger(current.errcode) && (current.code === 'ERR_SQLITE_ERROR' || typeof current.errstr === 'string')) {
            const primary = current.errcode & 0xff;
            if (primary === SQLITE_PRIMARY_BUSY || primary === SQLITE_PRIMARY_LOCKED)
                return true;
        }
        if (typeof current.errstr === 'string' && SQLITE_BUSY_MESSAGE_RE.test(current.errstr))
            return true;
        if (typeof current.message === 'string' && SQLITE_BUSY_MESSAGE_RE.test(current.message))
            return true;
        current = current.cause;
    }
    return false;
}

/**
 * Run an async (or sync) operation, retrying transient `SQLITE_BUSY` / `SQLITE_LOCKED` errors with
 * bounded exponential backoff and jitter. Non-busy errors are rethrown immediately without sleeping.
 */
export async function withSqliteBusyRetry(fn, opts = {}) {
    const { attempts, baseMs, maxMs, random, sleep } = normalizeRetryOptions(opts);
    const wait = sleep ?? defaultAsyncSleep;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            return await fn(attempt);
        }
        catch (err) {
            if (!isSqliteBusyError(err) || attempt + 1 >= attempts)
                throw err;
            const delayMs = computeBackoffDelayMs(attempt, baseMs, maxMs, random);
            if (delayMs > 0)
                await wait(delayMs);
        }
    }
    throw new Error('withSqliteBusyRetry exhausted attempts unexpectedly');
}

/**
 * Run a synchronous operation, retrying transient `SQLITE_BUSY` / `SQLITE_LOCKED` errors with
 * bounded exponential backoff and jitter (using bounded `Atomics.wait` by default).
 * Non-busy errors are rethrown immediately without sleeping.
 */
export function withSqliteBusyRetrySync(fn, opts = {}) {
    const { attempts, baseMs, maxMs, random, sleep } = normalizeRetryOptions(opts);
    const wait = sleep ?? defaultSyncSleep;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
            return fn(attempt);
        }
        catch (err) {
            if (!isSqliteBusyError(err) || attempt + 1 >= attempts)
                throw err;
            const delayMs = computeBackoffDelayMs(attempt, baseMs, maxMs, random);
            if (delayMs > 0)
                wait(delayMs);
        }
    }
    throw new Error('withSqliteBusyRetrySync exhausted attempts unexpectedly');
}
