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
const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/;
const FORBIDDEN_PROVIDER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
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

function isNonNegativeSafeInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function corruptLedgerError(message) {
    return Object.assign(new Error(`corrupt live-read ledger: ${message}`), { code: 'corrupt_ledger' });
}

function normalizeProvider(provider) {
    if (typeof provider !== 'string')
        return null;
    const normalized = provider.trim().toLowerCase();
    if (!normalized || normalized.length > MAX_PROVIDER_LENGTH)
        return null;
    if (FORBIDDEN_PROVIDER_KEYS.has(normalized) || !PROVIDER_PATTERN.test(normalized))
        return null;
    return normalized;
}

function toNullProtoMap(raw) {
    const map = Object.create(null);
    if (!isPlainObject(raw))
        return map;
    for (const [key, value] of Object.entries(raw)) {
        if (FORBIDDEN_PROVIDER_KEYS.has(key))
            continue;
        map[key] = value;
    }
    return map;
}

function normalizeDayEntry(raw) {
    if (raw === undefined) {
        return {
            reservedCents: 0,
            requestsCount: 0,
            providers: Object.create(null),
        };
    }
    if (!isPlainObject(raw))
        throw corruptLedgerError('day entry must be an object');
    if (!isNonNegativeSafeInt(raw.reservedCents))
        throw corruptLedgerError('day reservedCents must be a non-negative safe integer');
    if (raw.requestsCount !== undefined && !isNonNegativeSafeInt(raw.requestsCount))
        throw corruptLedgerError('day requestsCount must be a non-negative safe integer');
    if (raw.providers !== undefined && !isPlainObject(raw.providers))
        throw corruptLedgerError('day providers must be an object');

    const providers = Object.create(null);
    if (isPlainObject(raw.providers)) {
        for (const [key, entry] of Object.entries(raw.providers)) {
            const normalizedKey = normalizeProvider(key);
            if (!normalizedKey)
                continue;
            if (!isPlainObject(entry))
                throw corruptLedgerError(`provider entry "${normalizedKey}" must be an object`);
            if (!isNonNegativeSafeInt(entry.reservedCents))
                throw corruptLedgerError(`provider "${normalizedKey}" reservedCents must be a non-negative safe integer`);
            if (entry.requestsCount !== undefined && !isNonNegativeSafeInt(entry.requestsCount))
                throw corruptLedgerError(`provider "${normalizedKey}" requestsCount must be a non-negative safe integer`);
            providers[normalizedKey] = {
                reservedCents: entry.reservedCents,
                requestsCount: entry.requestsCount ?? 0,
            };
        }
    }
    return {
        reservedCents: raw.reservedCents,
        requestsCount: raw.requestsCount ?? 0,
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
            return { version: LEDGER_VERSION, updatedAt: null, days: Object.create(null), pauses: Object.create(null) };
        throw err;
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (err) {
        throw corruptLedgerError(`invalid JSON (${err?.message ?? String(err)})`);
    }
    if (!isPlainObject(parsed))
        throw corruptLedgerError('root value must be an object');
    if (parsed.days !== undefined && !isPlainObject(parsed.days))
        throw corruptLedgerError('days must be an object');
    if (parsed.pauses !== undefined && !isPlainObject(parsed.pauses))
        throw corruptLedgerError('pauses must be an object');
    return {
        version: LEDGER_VERSION,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        days: toNullProtoMap(parsed.days),
        pauses: toNullProtoMap(parsed.pauses),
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

function recordProviderPause(dir, providerKey, status, readClock) {
    const nextReason = status === 402 ? 'payment_required' : 'rate_limited';
    return withLedgerLock(dir, () => {
        const pauseNowMs = readClock();
        if (!isValidEpochMs(pauseNowMs))
            throw new RangeError('clock must return a valid finite timestamp');
        const nextUntilMs = status === 402 ? nextUtcMidnightMs(pauseNowMs) : pauseNowMs + RATE_LIMIT_BACKOFF_MS;
        const ledger = readLedger(dir);
        const existing = Object.prototype.hasOwnProperty.call(ledger.pauses, providerKey)
            ? ledger.pauses[providerKey]
            : undefined;
        if (isPauseActive(existing, pauseNowMs) && existing.pausedUntilMs >= nextUntilMs) {
            return {
                status: existing.status ?? status,
                reason: existing.reason ?? nextReason,
                pausedAt: existing.pausedAt ?? new Date(pauseNowMs).toISOString(),
                pausedUntilMs: existing.pausedUntilMs,
                pausedUntil: existing.pausedUntil ?? new Date(existing.pausedUntilMs).toISOString(),
            };
        }
        const pause = {
            status,
            reason: nextReason,
            pausedAt: new Date(pauseNowMs).toISOString(),
            pausedUntilMs: nextUntilMs,
            pausedUntil: new Date(nextUntilMs).toISOString(),
        };
        ledger.pauses[providerKey] = pause;
        writeLedgerAtomic(dir, ledger, pauseNowMs);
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
    nowMs,
    clock,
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
        return { ok: false, mode: 'live', code: 'invalid_args', error: `provider must match ${PROVIDER_PATTERN} and not be a reserved key`, reservedCents: 0 };
    if (clock !== undefined && typeof clock !== 'function')
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'clock must be a function', reservedCents: 0 };
    if (clock === undefined && nowMs !== undefined && !isValidEpochMs(nowMs))
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'nowMs must be a valid finite timestamp', reservedCents: 0 };
    if (typeof estimatedCents !== 'number' || !Number.isSafeInteger(estimatedCents) || estimatedCents < 0)
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'estimatedCents must be a non-negative safe integer', reservedCents: 0 };
    if (typeof liveFetch !== 'function')
        return { ok: false, mode: 'live', code: 'invalid_args', error: 'liveFetch must be a function', reservedCents: 0 };

    const readClock = typeof clock === 'function'
        ? clock
        : (nowMs !== undefined ? () => nowMs : () => Date.now());

    const reservation = withLedgerLock(dir, () => {
        const reserveNowMs = readClock();
        if (!isValidEpochMs(reserveNowMs)) {
            return {
                ok: false,
                mode: 'live',
                code: 'invalid_args',
                error: 'clock must return a valid finite timestamp',
                reservedCents: 0,
            };
        }
        const dayKey = utcDayKey(reserveNowMs);
        let ledger;
        let dayEntry;
        try {
            ledger = readLedger(dir);
            const rawDayEntry = Object.prototype.hasOwnProperty.call(ledger.days, dayKey)
                ? ledger.days[dayKey]
                : undefined;
            dayEntry = normalizeDayEntry(rawDayEntry);
        }
        catch (err) {
            if (err && err.code === 'corrupt_ledger') {
                return {
                    ok: false,
                    mode: 'live',
                    code: 'corrupt_ledger',
                    provider: providerKey,
                    date: dayKey,
                    error: err.message,
                    reservedCents: 0,
                };
            }
            throw err;
        }

        const existingPause = Object.prototype.hasOwnProperty.call(ledger.pauses, providerKey)
            ? ledger.pauses[providerKey]
            : undefined;
        if (isPauseActive(existingPause, reserveNowMs)) {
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

        if (limitCents - dayEntry.reservedCents < estimatedCents) {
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

        const providerEntry = Object.prototype.hasOwnProperty.call(dayEntry.providers, providerKey)
            ? dayEntry.providers[providerKey]
            : { reservedCents: 0, requestsCount: 0 };
        if (Number.MAX_SAFE_INTEGER - providerEntry.reservedCents < estimatedCents) {
            return {
                ok: false,
                mode: 'live',
                code: 'corrupt_ledger',
                provider: providerKey,
                date: dayKey,
                error: 'corrupt live-read ledger: provider reservedCents overflow',
                reservedCents: 0,
            };
        }

        dayEntry.reservedCents += estimatedCents;
        dayEntry.requestsCount += 1;
        providerEntry.reservedCents += estimatedCents;
        providerEntry.requestsCount += 1;
        dayEntry.providers[providerKey] = providerEntry;
        ledger.days[dayKey] = dayEntry;

        if (existingPause && !isPauseActive(existingPause, reserveNowMs))
            delete ledger.pauses[providerKey];

        writeLedgerAtomic(dir, ledger, reserveNowMs);
        return {
            ok: true,
            date: dayKey,
            dayReservedCents: dayEntry.reservedCents,
            requestsCount: dayEntry.requestsCount,
        };
    });

    if (!reservation.ok)
        return reservation;

    const dayKey = reservation.date;
    const remainingCents = Math.max(0, limitCents - reservation.dayReservedCents);
    let result;
    try {
        result = await liveFetch();
    }
    catch (err) {
        const status = extractHttpStatus(err);
        const paused = (status === 402 || status === 429)
            ? recordProviderPause(dir, providerKey, status, readClock)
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
        const paused = recordProviderPause(dir, providerKey, status, readClock);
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
    const rawDayEntry = Object.prototype.hasOwnProperty.call(ledger.days, date)
        ? ledger.days[date]
        : undefined;
    const dayEntry = normalizeDayEntry(rawDayEntry);
    const providers = {};
    for (const [provider, entry] of Object.entries(dayEntry.providers)) {
        if (FORBIDDEN_PROVIDER_KEYS.has(provider))
            continue;
        providers[provider] = { ...entry };
    }
    const pauses = {};

    for (const [provider, pause] of Object.entries(ledger.pauses)) {
        if (FORBIDDEN_PROVIDER_KEYS.has(provider))
            continue;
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
        providers,
        pauses,
    };
}
