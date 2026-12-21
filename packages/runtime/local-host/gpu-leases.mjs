/**
 * Cooperative JSON file-backed GPU lease board for local hosts.
 * Zero external dependencies: uses atomic temp-file + rename writes so concurrent
 * readers never observe half-written JSON.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const GPU_LEASES_FILENAME = 'gpu-leases.json';
export const DEFAULT_GPU_LEASE_TTL_MS = 30 * 60_000;

const BOARD_VERSION = 1;

/** Resolve the lease board JSON path inside `dir`. */
export function gpuLeaseBoardPath(dir) {
    return path.join(dir, GPU_LEASES_FILENAME);
}

function toEpochMs(value) {
    if (typeof value === 'number')
        return Number.isFinite(value) ? value : null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === 'string' && value.trim()) {
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
    }
    return null;
}

function isValidGpuIndex(gpuIndex) {
    return typeof gpuIndex === 'number' && Number.isInteger(gpuIndex) && gpuIndex >= 0;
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
    if (typeof owner !== 'string' || !owner.trim())
        return { ok: false, reason: 'invalid_args', error: 'owner must be a non-empty string' };
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0)
        return { ok: false, reason: 'invalid_args', error: 'ttlMs must be a positive finite number' };
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a finite number' };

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
            purpose: purpose !== '' ? String(purpose) : (existing.purpose ?? ''),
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
        purpose: typeof purpose === 'string' ? purpose : String(purpose ?? ''),
        acquiredAt: nowIso,
        lastActiveAt: activeMs !== null ? new Date(activeMs).toISOString() : nowIso,
        renewedAt: nowIso,
        expiresAt: new Date(nowMs + ttlMs).toISOString(),
        ttlMs,
    };
    board.leases[key] = lease;
    writeBoardAtomic(dir, board, nowMs);
    return { ok: true, renewed: false, lease: { ...lease } };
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
    if (typeof owner !== 'string' || !owner.trim())
        return { ok: false, reason: 'invalid_args', error: 'owner must be a non-empty string' };
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a finite number' };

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
    if (typeof effectiveTtlMs !== 'number' || !Number.isFinite(effectiveTtlMs) || effectiveTtlMs <= 0)
        return { ok: false, reason: 'invalid_args', error: 'ttlMs must be a positive finite number' };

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
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs))
        return { ok: false, reason: 'invalid_args', error: 'nowMs must be a finite number' };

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
}

/**
 * List `{ active, expired }` leases on the board. When `prune: true` is passed,
 * expired leases are atomically removed from the board file.
 */
export function listGpuLeases(dir, { nowMs = Date.now(), prune = false } = {}) {
    const board = readBoard(dir);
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

    if (prune && expiredKeys.length > 0) {
        for (const key of expiredKeys)
            delete board.leases[key];
        writeBoardAtomic(dir, board, nowMs);
    }

    return {
        active: sortByGpuIndex(active),
        expired: sortByGpuIndex(expired),
    };
}

/** Remove all expired leases from the board file and return `{ reaped, active }`. */
export function reapExpiredGpuLeases(dir, { nowMs = Date.now() } = {}) {
    const { active, expired } = listGpuLeases(dir, { nowMs, prune: true });
    return { reaped: expired, active };
}
