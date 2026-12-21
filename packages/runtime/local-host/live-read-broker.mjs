/**
 * Shared per-UTC-day cent reservation broker for paid live external reads.
 * Zero external dependencies: uses exclusive lockfile + atomic temp-file rename
 * persistence so concurrent processes share one durable daily budget and pause
 * table without losing reservations or observing half-written JSON.
 */
import { randomBytes } from 'node:crypto';
import {
    closeSync,
    constants as fsConstants,
    fstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const LIVE_READ_LEDGER_FILENAME = 'live-read-ledger.json';
export const RATE_LIMIT_BACKOFF_MS = 15 * 60_000;

const LEDGER_VERSION = 1;
const MAX_EPOCH_MS = 8.64e15;
const MAX_PROVIDER_LENGTH = 128;
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 5_000;
const LOCK_MAX_ATTEMPTS = 250;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Resolve the live-read ledger JSON path inside `dir`. */
export function liveReadLedgerPath(dir) {
    return path.join(dir, LIVE_READ_LEDGER_FILENAME);
}

function lockFilePath(dir) {
    return `${liveReadLedgerPath(dir)}.lock`;
}

function sleepSync(ms) {
    if (ms > 0)
        Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

function withLedgerLock(dir, fn) {
    mkdirSync(dir, { recursive: true });
    const lockPath = lockFilePath(dir);
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    const openFlags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
    let lockIno = null;
    let acquired = false;

    for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt++) {
        let fd;
        try {
            fd = openSync(lockPath, openFlags, 0o600);
            acquired = true;
        }
        catch (err) {
            if (!err || err.code !== 'EEXIST')
                throw err;
            try {
                const st = statSync(lockPath);
                if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
                    try { unlinkSync(lockPath); }
                    catch (unlinkErr) {
                        if (!unlinkErr || unlinkErr.code !== 'ENOENT')
                            throw unlinkErr;
                    }
                    continue;
                }
            }
            catch (statErr) {
                if (statErr && statErr.code === 'ENOENT')
                    continue;
                throw statErr;
            }
            if (Date.now() >= deadline)
                break;
            sleepSync(Math.min(50, 5 + attempt * 5));
            continue;
        }
        try {
            lockIno = fstatSync(fd).ino;
            writeFileSync(fd, `${process.pid} ${Date.now()}\n`, 'utf8');
        }
        finally {
            try { closeSync(fd); } catch { /* ignore close failure */ }
        }
        break;
    }

    if (!acquired)
        throw Object.assign(new Error(`timed out waiting for live-read ledger lock: ${lockPath}`), { code: 'ELOCKTIMEOUT' });

    try {
        return fn();
    }
    finally {
        try {
            if (lockIno === null || statSync(lockPath).ino === lockIno)
                unlinkSync(lockPath);
        }
        catch { /* lock already gone or replaced after stale recovery */ }
    }
}

function isValidEpochMs(ms) {
    return typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= MAX_EPOCH_MS;
}

function utcDayKey(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

function nextUtcMidnightMs(ms) {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonNegativeInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeProvider(provider) {
    if (typeof provider !== 'string')
        return null;
    const trimmed = provider.trim();
    if (!trimmed || trimmed.length > MAX_PROVIDER_LENGTH)
        return null;
    return trimmed.toLowerCase();
}

function normalizeDayEntry(raw) {
    const providers = {};
    if (isPlainObject(raw?.providers)) {
        for (const [key, entry] of Object.entries(raw.providers)) {
            if (isPlainObject(entry)) {
                providers[key] = {
                    reservedCents: nonNegativeInt(entry.reservedCents),
                    requestsCount: nonNegativeInt(entry.requestsCount),
                };
            }
        }
    }
    return {
        reservedCents: nonNegativeInt(raw?.reservedCents),
        requestsCount: nonNegativeInt(raw?.requestsCount),
        providers,
    };
}

function readLedger(dir) {
    const file = liveReadLedgerPath(dir);
    let raw;
    try {
        raw = readFileSync(file, 'utf8');
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return { version: LEDGER_VERSION, updatedAt: null, days: {}, pauses: {} };
        throw err;
    }
    const parsed = JSON.parse(raw);
    return {
        version: LEDGER_VERSION,
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
        days: isPlainObject(parsed?.days) ? { ...parsed.days } : {},
        pauses: isPlainObject(parsed?.pauses) ? { ...parsed.pauses } : {},
    };
}

function writeLedgerAtomic(dir, ledger, nowMs) {
    mkdirSync(dir, { recursive: true });
    const file = liveReadLedgerPath(dir);
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const payload = JSON.stringify({
        version: LEDGER_VERSION,
        updatedAt: new Date(nowMs).toISOString(),
        days: ledger.days,
        pauses: ledger.pauses,
    }, null, 2) + '\n';
    try {
        writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmp, file);
    }
    catch (err) {
        try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
        throw err;
    }
}

function isPauseActive(pause, nowMs) {
    return isPlainObject(pause)
        && typeof pause.pausedUntilMs === 'number'
        && isValidEpochMs(pause.pausedUntilMs)
        && nowMs < pause.pausedUntilMs;
}

function extractHttpStatus(value) {
    if (!value || typeof value !== 'object')
        return null;
    const status = value.status ?? value.statusCode;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599)
        return status;
    return null;
}

function recordProviderPause(dir, providerKey, status, nowMs) {
    const nextUntilMs = status === 402 ? nextUtcMidnightMs(nowMs) : nowMs + RATE_LIMIT_BACKOFF_MS;
    const nextReason = status === 402 ? 'payment_required' : 'rate_limited';
    return withLedgerLock(dir, () => {
        const ledger = readLedger(dir);
        const existing = ledger.pauses[providerKey];
        if (isPauseActive(existing, nowMs) && existing.pausedUntilMs >= nextUntilMs) {
            return {
                status: existing.status ?? status,
                reason: existing.reason ?? nextReason,
                pausedAt: existing.pausedAt ?? new Date(nowMs).toISOString(),
                pausedUntilMs: existing.pausedUntilMs,
                pausedUntil: existing.pausedUntil ?? new Date(existing.pausedUntilMs).toISOString(),
            };
        }
        const pause = {
            status,
            reason: nextReason,
            pausedAt: new Date(nowMs).toISOString(),
            pausedUntilMs: nextUntilMs,
            pausedUntil: new Date(nextUntilMs).toISOString(),
        };
        ledger.pauses[providerKey] = pause;
        writeLedgerAtomic(dir, ledger, nowMs);
        return { ...pause };
    });
}

/**
 * Parse a daily cent budget from raw config/env input.
 * Returns a positive integer number of cents if valid, else `0`
 * (absent, invalid, or non-positive disables paid live reads by default).
 */
export function parseDailyLimitCents(raw) {
    if (typeof raw === 'number')
        return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^\d+$/.test(trimmed))
            return 0;
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
    }
    return 0;
}

/**
 * Execute a read through the shared local-first / budgeted live-read broker.
 * - When `live !== true`, invokes `localSearch()` directly with zero reservations
 *   and never blocks on budget exhaustion or provider pauses.
 * - When `live === true`, validates the daily limit and active pause window,
 *   atomically reserves `estimatedCents` BEFORE calling `liveFetch()`, keeps
 *   the reservation even if `liveFetch()` throws or returns an error, and records
 *   provider pause windows on HTTP `402` (next UTC midnight) or `429` (+15 min).
 */
export async function executeLiveRead(dir, {
    provider,
    live = false,
    estimatedCents = 0,
    dailyLimitCents = 0,
    nowMs = Date.now(),
    localSearch,
    liveFetch,
} = {}) {
    if (live !== true) {
        if (typeof localSearch !== 'function')
            return { ok: false, mode: 'local', code: 'missing_local_search', error: 'localSearch must be a function', reservedCents: 0 };
        const result = await localSearch();
        return { ok: true, mode: 'local', reservedCents: 0, result };
    }

    const limitCents = parseDailyLimitCents(dailyLimitCents);
    if (limitCents <= 0) {
        return {
            ok: false,
            mode: 'live',
            code: 'live_reads_disabled',
            error: 'paid live reads are disabled (dailyLimitCents must be a positive integer)',
            reservedCents: 0,
        };
    }

    const providerKey = normalizeProvider(provider);
    if (!providerKey)
        return { ok: false, mode: 'live', code: 'invalid_args', error: `provider must be a non-empty string up to ${MAX_PROVIDER_LENGTH} characters`, reservedCents: 0 };
    if (!isValidEpochMs(nowMs))
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'nowMs must be a valid finite timestamp', reservedCents: 0 };
    if (typeof estimatedCents !== 'number' || !Number.isSafeInteger(estimatedCents) || estimatedCents < 0)
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'estimatedCents must be a non-negative safe integer', reservedCents: 0 };
    if (typeof liveFetch !== 'function')
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'liveFetch must be a function', reservedCents: 0 };

    const dayKey = utcDayKey(nowMs);
    const reservation = withLedgerLock(dir, () => {
        const ledger = readLedger(dir);
        const existingPause = ledger.pauses[providerKey];
        if (isPauseActive(existingPause, nowMs)) {
            return {
                ok: false,
                mode: 'live',
                code: 'provider_paused',
                provider: providerKey,
                status: existingPause.status ?? null,
                reason: existingPause.reason ?? null,
                pausedUntilMs: existingPause.pausedUntilMs,
                pausedUntil: existingPause.pausedUntil ?? new Date(existingPause.pausedUntilMs).toISOString(),
                reservedCents: 0,
            };
        }

        const dayEntry = normalizeDayEntry(ledger.days[dayKey]);
        if (dayEntry.reservedCents + estimatedCents > limitCents) {
            return {
                ok: false,
                mode: 'live',
                code: 'daily_limit_exceeded',
                provider: providerKey,
                date: dayKey,
                dailyLimitCents: limitCents,
                reservedCents: 0,
                dayReservedCents: dayEntry.reservedCents,
                estimatedCents,
                remainingCents: Math.max(0, limitCents - dayEntry.reservedCents),
            };
        }

        dayEntry.reservedCents += estimatedCents;
        dayEntry.requestsCount += 1;
        const providerEntry = dayEntry.providers[providerKey] ?? { reservedCents: 0, requestsCount: 0 };
        providerEntry.reservedCents += estimatedCents;
        providerEntry.requestsCount += 1;
        dayEntry.providers[providerKey] = providerEntry;
        ledger.days[dayKey] = dayEntry;

        if (existingPause && !isPauseActive(existingPause, nowMs))
            delete ledger.pauses[providerKey];

        writeLedgerAtomic(dir, ledger, nowMs);
        return {
            ok: true,
            dayReservedCents: dayEntry.reservedCents,
            requestsCount: dayEntry.requestsCount,
        };
    });

    if (!reservation.ok)
        return reservation;

    const remainingCents = Math.max(0, limitCents - reservation.dayReservedCents);
    let result;
    try {
        result = await liveFetch();
    }
    catch (err) {
        const status = extractHttpStatus(err);
        const paused = (status === 402 || status === 429)
            ? recordProviderPause(dir, providerKey, status, nowMs)
            : null;
        return {
            ok: false,
            mode: 'live',
            code: paused ? 'provider_paused' : 'live_fetch_error',
            provider: providerKey,
            date: dayKey,
            reservedCents: estimatedCents,
            dayReservedCents: reservation.dayReservedCents,
            remainingCents,
            status,
            ...(paused ? {
                reason: paused.reason,
                pausedUntilMs: paused.pausedUntilMs,
                pausedUntil: paused.pausedUntil,
            } : {}),
            error: err?.message ?? String(err),
        };
    }

    const status = extractHttpStatus(result);
    if (status === 402 || status === 429) {
        const paused = recordProviderPause(dir, providerKey, status, nowMs);
        return {
            ok: false,
            mode: 'live',
            code: 'provider_paused',
            provider: providerKey,
            date: dayKey,
            reservedCents: estimatedCents,
            dayReservedCents: reservation.dayReservedCents,
            remainingCents,
            status,
            reason: paused.reason,
            pausedUntilMs: paused.pausedUntilMs,
            pausedUntil: paused.pausedUntil,
            result,
        };
    }

    return {
        ok: true,
        mode: 'live',
        provider: providerKey,
        date: dayKey,
        reservedCents: estimatedCents,
        dayReservedCents: reservation.dayReservedCents,
        remainingCents,
        status,
        result,
    };
}

/**
 * Read current UTC-day reservation totals and active provider pauses.
 */
export function liveReadStats(dir, { dailyLimitCents = 0, nowMs = Date.now() } = {}) {
    if (!isValidEpochMs(nowMs))
        throw new RangeError('nowMs must be a valid finite timestamp');

    const limitCents = parseDailyLimitCents(dailyLimitCents);
    const ledger = readLedger(dir);
    const date = utcDayKey(nowMs);
    const dayEntry = normalizeDayEntry(ledger.days[date]);
    const pauses = {};

    for (const [provider, pause] of Object.entries(ledger.pauses)) {
        if (isPauseActive(pause, nowMs)) {
            pauses[provider] = {
                status: pause.status ?? null,
                reason: pause.reason ?? null,
                pausedAt: pause.pausedAt ?? null,
                pausedUntilMs: pause.pausedUntilMs,
                pausedUntil: pause.pausedUntil ?? new Date(pause.pausedUntilMs).toISOString(),
            };
        }
    }

    return {
        date,
        dailyLimitCents: limitCents,
        enabled: limitCents > 0,
        reservedCents: dayEntry.reservedCents,
        remainingCents: Math.max(0, limitCents - dayEntry.reservedCents),
        requestsCount: dayEntry.requestsCount,
        providers: dayEntry.providers,
        pauses,
    };
}
