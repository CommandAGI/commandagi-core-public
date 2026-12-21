/**
 * Cooperative JSON file-backed GPU lease board for local hosts.
 * Zero external dependencies: uses atomic temp-file + rename writes so concurrent
 * readers never observe half-written JSON.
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

export const GPU_LEASES_FILENAME = 'gpu-leases.json';
export const DEFAULT_GPU_LEASE_TTL_MS = 30 * 60_000;
export const MAX_GPU_LEASE_TTL_MS = 7 * 24 * 60 * 60_000;

const BOARD_VERSION = 1;
const MAX_EPOCH_MS = 8.64e15;
const MAX_OWNER_LENGTH = 256;
const MAX_JOB_ID_LENGTH = 256;
const MAX_PURPOSE_LENGTH = 1024;
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 5_000;
const LOCK_MAX_ATTEMPTS = 250;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Resolve the lease board JSON path inside `dir`. */
export function gpuLeaseBoardPath(dir) {
    return path.join(dir, GPU_LEASES_FILENAME);
}

function lockFilePath(dir) {
    return `${gpuLeaseBoardPath(dir)}.lock`;
}

function sleepSync(ms) {
    if (ms > 0)
        Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

function withBoardLock(dir, fn) {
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
        throw Object.assign(new Error(`timed out waiting for GPU lease board lock: ${lockPath}`), { code: 'ELOCKTIMEOUT' });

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

function toEpochMs(value) {
    if (typeof value === 'number')
        return isValidEpochMs(value) ? value : null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return isValidEpochMs(ms) ? ms : null;
    }
    if (typeof value === 'string' && value.trim()) {
        const ms = Date.parse(value);
        return isValidEpochMs(ms) ? ms : null;
    }
    return null;
}

function isValidGpuIndex(gpuIndex) {
    return typeof gpuIndex === 'number' && Number.isInteger(gpuIndex) && gpuIndex >= 0;
}

function validateOwner(owner) {
    if (typeof owner !== 'string' || !owner.trim())
        return 'owner must be a non-empty string';
    if (owner.length > MAX_OWNER_LENGTH)
        return `owner must be at most ${MAX_OWNER_LENGTH} characters`;
    return null;
}

function validateJobId(jobId) {
    if (jobId == null)
        return null;
    if (String(jobId).length > MAX_JOB_ID_LENGTH)
        return `jobId must be at most ${MAX_JOB_ID_LENGTH} characters`;
    return null;
}

function validatePurpose(purpose) {
    if (String(purpose ?? '').length > MAX_PURPOSE_LENGTH)
        return `purpose must be at most ${MAX_PURPOSE_LENGTH} characters`;
    return null;
}

function validateTtlMs(ttlMs, nowMs) {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs < 1 || ttlMs > MAX_GPU_LEASE_TTL_MS)
        return `ttlMs must be a finite number between 1 and ${MAX_GPU_LEASE_TTL_MS}`;
    const expiresAtMs = nowMs + ttlMs;
    if (!isValidEpochMs(expiresAtMs))
        return 'nowMs + ttlMs must be a valid timestamp';
    return null;
}

function normalizeJobId(jobId) {
    return jobId == null ? null : String(jobId);
}

function isLeaseExpired(lease, nowMs) {
    const expiresAtMs = toEpochMs(lease?.expiresAt);
    if (expiresAtMs === null)
        return true;
    return nowMs >= expiresAtMs;
}

function isSameHolder(lease, owner, jobId) {
    return lease?.owner === owner && normalizeJobId(lease?.jobId) === normalizeJobId(jobId);
}

function sortByGpuIndex(leases) {
    return leases.sort((a, b) => (a.gpuIndex ?? 0) - (b.gpuIndex ?? 0));
}

function readBoard(dir) {
    const file = gpuLeaseBoardPath(dir);
    let raw;
    try {
        raw = readFileSync(file, 'utf8');
    }
    catch (err) {
        if (err && err.code === 'ENOENT')
            return { version: BOARD_VERSION, updatedAt: null, leases: {} };
        throw err;
    }
    const parsed = JSON.parse(raw);
    const leases = parsed && typeof parsed.leases === 'object' && parsed.leases !== null && !Array.isArray(parsed.leases)
        ? { ...parsed.leases }
        : {};
    return {
        version: BOARD_VERSION,
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
        leases,
    };
}

function writeBoardAtomic(dir, board, nowMs) {
    mkdirSync(dir, { recursive: true });
    const file = gpuLeaseBoardPath(dir);
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const payload = JSON.stringify({
        version: BOARD_VERSION,
        updatedAt: new Date(nowMs).toISOString(),
        leases: board.leases,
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

/**
 * Atomically acquire a cooperative lease on `gpuIndex` if unleased or expired,
 * or renew in place if already held by the same `owner` and `jobId`.
 * Returns `{ ok: false, reason: 'already_leased', holder }` if held by another live owner.
 */
export function acquireGpuLease(dir, {
    gpuIndex,
    owner,
    jobId = null,
    purpose = '',
    ttlMs = DEFAULT_GPU_LEASE_TTL_MS,
    nowMs = Date.now(),
    lastActiveAt,
} = {}) {
    if (!isValidGpuIndex(gpuIndex))
        return { ok: false, reason: 'invalid_args', error: 'gpuIndex must be a non-negative integer' };
    const ownerErr = validateOwner(owner);
    if (ownerErr)
        return { ok: false, reason: 'invalid_args', error: ownerErr };
    const jobErr = validateJobId(jobId);
    if (jobErr)
        return { ok: false, reason: 'invalid_args', error: jobErr };
    const purposeErr = validatePurpose(purpose);
    if (purposeErr)
        return { ok: false, reason: 'invalid_args', error: purposeErr };
    if (!isValidEpochMs(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a valid finite timestamp' };
    const ttlErr = validateTtlMs(ttlMs, nowMs);
    if (ttlErr)
        return { ok: false, reason: 'invalid_args', error: ttlErr };

    const normalizedPurpose = typeof purpose === 'string' ? purpose : String(purpose ?? '');
    return withBoardLock(dir, () => {
        const board = readBoard(dir);
        const key = String(gpuIndex);
        const existing = board.leases[key];
        const nowIso = new Date(nowMs).toISOString();
        const activeMs = lastActiveAt === undefined ? null : toEpochMs(lastActiveAt);

        if (existing && !isLeaseExpired(existing, nowMs)) {
            if (!isSameHolder(existing, owner, jobId))
                return { ok: false, reason: 'already_leased', holder: { ...existing } };

            const renewed = {
                ...existing,
                gpuIndex,
                owner,
                jobId: normalizeJobId(jobId),
                purpose: normalizedPurpose !== '' ? normalizedPurpose : (existing.purpose ?? ''),
                lastActiveAt: activeMs !== null ? new Date(activeMs).toISOString() : (existing.lastActiveAt ?? existing.acquiredAt ?? nowIso),
                renewedAt: nowIso,
                expiresAt: new Date(nowMs + ttlMs).toISOString(),
                ttlMs,
            };
            board.leases[key] = renewed;
            writeBoardAtomic(dir, board, nowMs);
            return { ok: true, renewed: true, lease: { ...renewed } };
        }

        const lease = {
            gpuIndex,
            owner,
            jobId: normalizeJobId(jobId),
            purpose: normalizedPurpose,
            acquiredAt: nowIso,
            lastActiveAt: activeMs !== null ? new Date(activeMs).toISOString() : nowIso,
            renewedAt: nowIso,
            expiresAt: new Date(nowMs + ttlMs).toISOString(),
            ttlMs,
        };
        board.leases[key] = lease;
        writeBoardAtomic(dir, board, nowMs);
        return { ok: true, renewed: false, lease: { ...lease } };
    });
}

/**
 * Extend the expiry of an active lease held by `owner` and `jobId`.
 * Leaves `lastActiveAt` unchanged unless explicitly provided so renewals do not
 * mask a zero-utilization stuck job.
 */
export function renewGpuLease(dir, {
    gpuIndex,
    owner,
    jobId = null,
    ttlMs,
    nowMs = Date.now(),
    lastActiveAt,
} = {}) {
    if (!isValidGpuIndex(gpuIndex))
        return { ok: false, reason: 'invalid_args', error: 'gpuIndex must be a non-negative integer' };
    const ownerErr = validateOwner(owner);
    if (ownerErr)
        return { ok: false, reason: 'invalid_args', error: ownerErr };
    const jobErr = validateJobId(jobId);
    if (jobErr)
        return { ok: false, reason: 'invalid_args', error: jobErr };
    if (!isValidEpochMs(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a valid finite timestamp' };
    if (ttlMs !== undefined) {
        const ttlErr = validateTtlMs(ttlMs, nowMs);
        if (ttlErr)
            return { ok: false, reason: 'invalid_args', error: ttlErr };
    }

    return withBoardLock(dir, () => {
        const board = readBoard(dir);
        const key = String(gpuIndex);
        const existing = board.leases[key];
        if (!existing)
            return { ok: false, reason: 'not_leased' };
        if (isLeaseExpired(existing, nowMs))
            return { ok: false, reason: 'expired', holder: { ...existing } };
        if (!isSameHolder(existing, owner, jobId))
            return { ok: false, reason: 'not_owner', holder: { ...existing } };

        const effectiveTtlMs = ttlMs === undefined ? (existing.ttlMs ?? DEFAULT_GPU_LEASE_TTL_MS) : ttlMs;
        const effectiveTtlErr = validateTtlMs(effectiveTtlMs, nowMs);
        if (effectiveTtlErr)
            return { ok: false, reason: 'invalid_args', error: effectiveTtlErr };

        const nowIso = new Date(nowMs).toISOString();
        const activeMs = lastActiveAt === undefined ? null : toEpochMs(lastActiveAt);
        const updated = {
            ...existing,
            lastActiveAt: activeMs !== null ? new Date(activeMs).toISOString() : (existing.lastActiveAt ?? existing.acquiredAt ?? nowIso),
            renewedAt: nowIso,
            expiresAt: new Date(nowMs + effectiveTtlMs).toISOString(),
            ttlMs: effectiveTtlMs,
        };
        board.leases[key] = updated;
        writeBoardAtomic(dir, board, nowMs);
        return { ok: true, lease: { ...updated } };
    });
}

/**
 * Release the lease on `gpuIndex`. Idempotent when already absent or expired.
 * Refuses with `{ ok: false, reason: 'not_owner', holder }` if held by a different live owner/job.
 */
export function releaseGpuLease(dir, {
    gpuIndex,
    owner,
    jobId = null,
    nowMs = Date.now(),
} = {}) {
    if (!isValidGpuIndex(gpuIndex))
        return { ok: false, reason: 'invalid_args', error: 'gpuIndex must be a non-negative integer' };
    if (owner !== undefined) {
        const ownerErr = validateOwner(owner);
        if (ownerErr)
            return { ok: false, reason: 'invalid_args', error: ownerErr };
    }
    const jobErr = validateJobId(jobId);
    if (jobErr)
        return { ok: false, reason: 'invalid_args', error: jobErr };
    if (!isValidEpochMs(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a valid finite timestamp' };

    return withBoardLock(dir, () => {
        const board = readBoard(dir);
        const key = String(gpuIndex);
        const existing = board.leases[key];
        if (!existing)
            return { ok: true, released: false, reason: 'not_leased' };

        if (isLeaseExpired(existing, nowMs)) {
            delete board.leases[key];
            writeBoardAtomic(dir, board, nowMs);
            return { ok: true, released: true, expired: true, lease: { ...existing } };
        }

        if (owner !== undefined && !isSameHolder(existing, owner, jobId))
            return { ok: false, reason: 'not_owner', holder: { ...existing } };

        delete board.leases[key];
        writeBoardAtomic(dir, board, nowMs);
        return { ok: true, released: true, lease: { ...existing } };
    });
}

function listLeasesFromBoard(board, nowMs) {
    const active = [];
    const expired = [];
    const expiredKeys = [];

    for (const [key, lease] of Object.entries(board.leases)) {
        if (!lease || typeof lease !== 'object') {
            expiredKeys.push(key);
            continue;
        }
        if (isLeaseExpired(lease, nowMs)) {
            expired.push({ ...lease });
            expiredKeys.push(key);
        }
        else {
            active.push({ ...lease });
        }
    }
    return { active, expired, expiredKeys };
}

/**
 * List `{ active, expired }` leases on the board. When `prune: true` is passed,
 * expired leases are atomically removed from the board file.
 */
export function listGpuLeases(dir, { nowMs = Date.now(), prune = false } = {}) {
    if (!prune) {
        const { active, expired } = listLeasesFromBoard(readBoard(dir), nowMs);
        return {
            active: sortByGpuIndex(active),
            expired: sortByGpuIndex(expired),
        };
    }

    return withBoardLock(dir, () => {
        const board = readBoard(dir);
        const { active, expired, expiredKeys } = listLeasesFromBoard(board, nowMs);
        if (expiredKeys.length > 0) {
            for (const key of expiredKeys)
                delete board.leases[key];
            writeBoardAtomic(dir, board, nowMs);
        }
        return {
            active: sortByGpuIndex(active),
            expired: sortByGpuIndex(expired),
        };
    });
}

/** Remove all expired leases from the board file and return `{ reaped, active }`. */
export function reapExpiredGpuLeases(dir, { nowMs = Date.now() } = {}) {
    const { active, expired } = listGpuLeases(dir, { nowMs, prune: true });
    return { reaped: expired, active };
}
