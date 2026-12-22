/**
 * In-flight ACK command coalescer and asymmetric hardware joint-limit clamping
 * for remote teleoperation streams.
 *
 * Pure, zero-dependency module:
 * - Never overwrites an in-flight (`sent: true`) pending command when high-rate
 *   (e.g. 20 Hz) joystick ticks arrive during a 80-120ms WAN ACK round-trip.
 *   Newer ticks coalesce into `queued` (latest wins) and promote immediately
 *   with refreshed `expectedQ` upon receiving the matching ACK.
 * - Dynamically clamps targets against asymmetric `[min, max]` hardware joint
 *   limits and tolerates small resting encoder sag near hard stops.
 */

export const DEFAULT_ENCODER_SAG_TOLERANCE_RAD = 0.08;
export const DEFAULT_LEAD_CLAMP_RAD = 0.20;

/**
 * Integrate a bounded lead target around `qCur` for smooth continuous remote
 * teleop over ~80-120ms WAN links. Steps from `prevRef` (or `qCur` on first
 * tick / after Stop) by `deltaQ` and clamps each joint within
 * `[qCur[i] - maxLeadRad, qCur[i] + maxLeadRad]`, optionally also clamping to
 * asymmetric hardware `limits`.
 *
 * @param {{
 *   qCur: number[],
 *   prevRef?: number[] | null,
 *   deltaQ: number[],
 *   maxLeadRad?: number,
 *   limits?: Array<[number, number] | { min: number, max: number }> | null,
 * }} params
 * @returns {number[]}
 */
export function integrateBoundedLeadTarget({
    qCur,
    prevRef = null,
    deltaQ,
    maxLeadRad = DEFAULT_LEAD_CLAMP_RAD,
    limits = null,
}) {
    const lead = Math.max(0, Number(maxLeadRad) || 0);
    const base = Array.isArray(prevRef) && prevRef.length === qCur.length ? prevRef : qCur;
    const rawNext = new Array(qCur.length);
    for (let i = 0; i < qCur.length; i++) {
        const cur = Number(qCur[i]) || 0;
        const proposed = (Number(base[i]) || 0) + (Number(deltaQ?.[i]) || 0);
        const lo = cur - lead;
        const hi = cur + lead;
        rawNext[i] = Math.max(lo, Math.min(hi, proposed));
    }
    return limits ? clampAsymmetricJointLimits(rawNext, limits).clampedQ : rawNext;
}

/**
 * Clamp a target joint vector against per-joint asymmetric `[min, max]` limits.
 *
 * @param {number[]} targetQ
 * @param {Array<[number, number] | { min: number, max: number }>} limits
 * @returns {{ clampedQ: number[], clampedIndices: number[] }}
 */
export function clampAsymmetricJointLimits(targetQ, limits) {
    if (!Array.isArray(targetQ) || !Array.isArray(limits))
        return { clampedQ: Array.isArray(targetQ) ? [...targetQ] : [], clampedIndices: [] };
    const clampedQ = new Array(targetQ.length);
    const clampedIndices = [];
    for (let i = 0; i < targetQ.length; i++) {
        const raw = Number(targetQ[i]);
        const lim = limits[i];
        if (!lim) {
            clampedQ[i] = raw;
            continue;
        }
        const lo = Array.isArray(lim) ? Number(lim[0]) : Number(lim.min);
        const hi = Array.isArray(lim) ? Number(lim[1]) : Number(lim.max);
        let val = raw;
        if (Number.isFinite(lo) && val < lo)
            val = lo;
        if (Number.isFinite(hi) && val > hi)
            val = hi;
        if (val !== raw)
            clampedIndices.push(i);
        clampedQ[i] = val;
    }
    return { clampedQ, clampedIndices };
}

/**
 * Check whether a measured resting joint vector is within asymmetric hardware
 * limits allowing a small `toleranceRad` for encoder sag near hard stops.
 *
 * @param {number[]} measuredQ
 * @param {Array<[number, number] | { min: number, max: number }>} limits
 * @param {number} [toleranceRad]
 * @returns {{ ok: boolean, violations: Array<{ index: number, value: number, min: number, max: number }> }}
 */
export function checkMeasuredJointLimits(measuredQ, limits, toleranceRad = DEFAULT_ENCODER_SAG_TOLERANCE_RAD) {
    const tol = Math.max(0, Number(toleranceRad) || 0);
    const violations = [];
    if (!Array.isArray(measuredQ) || !Array.isArray(limits))
        return { ok: true, violations };
    for (let i = 0; i < Math.min(measuredQ.length, limits.length); i++) {
        const val = Number(measuredQ[i]);
        const lim = limits[i];
        if (!lim || !Number.isFinite(val))
            continue;
        const lo = Array.isArray(lim) ? Number(lim[0]) : Number(lim.min);
        const hi = Array.isArray(lim) ? Number(lim[1]) : Number(lim.max);
        if ((Number.isFinite(lo) && val < lo - tol) || (Number.isFinite(hi) && val > hi + tol))
            violations.push({ index: i, value: val, min: lo, max: hi });
    }
    return { ok: violations.length === 0, violations };
}

/**
 * Create a coalescing teleop command state machine that preserves in-flight
 * commands (`pending.sent === true`) and coalesces newer ticks into `queued`.
 *
 * @param {{ nextId?: () => string }} [options]
 */
export function createTeleopCommandCoalescer(options = {}) {
    let seq = 0;
    const nextId = typeof options.nextId === 'function' ? options.nextId : () => `req-${++seq}`;
    let pending = null;
    let queued = null;

    return {
        /**
         * Submit a new teleop command tick.
         * - If no command is in flight, replaces any unsent pending command and
         *   returns `{ action: 'ready', command }`.
         * - If a command is in flight (`pending.sent === true`), leaves `pending`
         *   untouched and coalesces the new tick into `queued`, returning
         *   `{ action: 'coalesced', pendingId: pending.id, queued }`.
         */
        submit(payload) {
            if (pending && pending.sent) {
                queued = { ...payload };
                return { action: 'coalesced', pendingId: pending.id, queued };
            }
            pending = { id: nextId(), sent: false, ...payload };
            return { action: 'ready', command: pending };
        },

        /** Mark the current pending command as dispatched over the wire. */
        markSent(id) {
            if (!pending || pending.id !== id)
                return false;
            pending.sent = true;
            return true;
        },

        /**
         * Handle an incoming ACK for `id`. If it matches the in-flight pending
         * command, clears `pending` and immediately promotes any `queued` tick
         * with refreshed `expectedQ` (if provided).
         */
        ack(id, expectedQ = undefined) {
            if (!pending || !pending.sent || pending.id !== id)
                return { matched: false, promoted: null };
            pending = null;
            if (!queued)
                return { matched: true, promoted: null };
            const nextPayload = queued;
            queued = null;
            pending = {
                id: nextId(),
                sent: false,
                ...nextPayload,
                ...(expectedQ !== undefined ? { expectedQ } : {}),
            };
            return { matched: true, promoted: pending };
        },

        /** Clear both pending and queued state (e.g., on Stop/disarm). */
        clear() {
            pending = null;
            queued = null;
        },

        snapshot() {
            return {
                pending: pending ? { ...pending } : null,
                queued: queued ? { ...queued } : null,
            };
        },
    };
}
