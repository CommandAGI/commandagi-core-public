/**
 * The arming gate shared by the host drivers that drive a computer or move a machine (os-input, cdp-tab, host-relay,
 * xarm-tcp). A session opens disarmed. A principal that holds a standing grant on the unit arms it for the exact unit
 * by sending { verb: 'arm', confirmed: true, confirmedUnitKey, by? }. That principal is the person at the commandagi
 * page (../devices.mjs `send` checks the grant's arm verb and writes `by`) or an agent (../control.mjs does the same, for
 * its arm and for an arm sent as a command). `by` names the principal in the note. Arming lapses after `idleMs` without an action, and stop() disarms at once. The gate
 * paces input actions (one at a time, a minimum gap, a per-minute cap; machine drivers pass no gap and no cap). It
 * never queues or retries a refused action.
 */
export const MIN_GAP_MS = 30;
export const PER_MINUTE = 300;
export const IDLE_MS = 5 * 60000;
export const DEFAULT_DEADMAN_MS = 400;
export const MAX_DEADMAN_MS = 500;
const refuse = (message, extra) => Object.assign(Error(message), extra);
/** Deep-clone and freeze a release posture snapshot so callers cannot mutate the latched pose. */
function freezePose(pose) {
    if (pose === undefined)
        return undefined;
    if (pose === null || typeof pose !== 'object')
        return pose;
    if (Array.isArray(pose))
        return Object.freeze(pose.map(freezePose));
    const proto = Object.getPrototypeOf(pose);
    if (proto !== Object.prototype && proto !== null)
        return Object.freeze(pose);
    const out = {};
    for (const [k, v] of Object.entries(pose))
        out[k] = freezePose(v);
    return Object.freeze(out);
}
export function createArming({ unitKey, onRecord, onStatus, now = Date.now, idleMs = IDLE_MS, minGapMs = MIN_GAP_MS, perMinute = PER_MINUTE, record = true, label = 'input', deadman = false, deadmanMs = DEFAULT_DEADMAN_MS, onDeadmanTimeout = null }) {
    const deadmanEnabled = Boolean(deadman || typeof onDeadmanTimeout === 'function');
    const rawDeadman = Number(deadmanMs);
    const deadmanLimit = Number.isFinite(rawDeadman) && rawDeadman > 0 ? Math.min(MAX_DEADMAN_MS, rawDeadman) : DEFAULT_DEADMAN_MS;
    let armed = false, busy = false, timer = null, last = -Infinity;
    let deadmanTimer = null, deadmanLive = false, deadmanHalted = false, lastReleasePose = undefined, latchedPose = null;
    const recent = [];
    const note = text => { if (record)
        onRecord({ src: 'operator', kind: 'note', text }); };
    const status = () => {
        if (!armed)
            return 'connected · disarmed';
        if (busy)
            return 'armed · sending';
        if (deadmanEnabled && deadmanHalted)
            return 'armed · deadman halt';
        return 'armed';
    };
    const report = () => onStatus?.(status(), busy);
    function clearDeadman() {
        clearTimeout(deadmanTimer);
        deadmanTimer = null;
    }
    function haltDeadman(why) {
        clearDeadman();
        if (!armed)
            return false;
        const wasLive = deadmanLive;
        deadmanLive = false;
        deadmanHalted = true;
        if (lastReleasePose !== undefined)
            latchedPose = lastReleasePose;
        if (!wasLive)
            return false;
        note(`${label} deadman halt: ${why} (session remains armed)`);
        report();
        try {
            onDeadmanTimeout?.({ unitKey, latchedPose, deadmanMs: deadmanLimit, armed });
        }
        catch { /* a listener failure must not break gate state */ }
        return true;
    }
    function resetDeadmanState() {
        clearDeadman();
        deadmanLive = false;
        deadmanHalted = false;
        latchedPose = null;
        lastReleasePose = undefined;
    }
    function disarm(why) {
        clearTimeout(timer);
        timer = null;
        resetDeadmanState();
        if (!armed)
            return false;
        armed = false;
        note(`${label} disarmed: ${why}`);
        report();
        return true;
    }
    function touch() {
        clearTimeout(timer);
        timer = setTimeout(() => disarm(`idle for ${Math.round(idleMs / 60000)} min`), idleMs);
        timer.unref?.();
    }
    function close() {
        clearTimeout(timer);
        timer = null;
        resetDeadmanState();
        armed = false;
    }
    return {
        get armed() { return armed; },
        get busy() { return busy; },
        get status() { return status(); },
        get deadmanLive() { return deadmanLive; },
        get latchedPose() { return latchedPose; },
        /** { verb: 'arm', confirmed: true, confirmedUnitKey, by } from a grant holder (the page or ../control.mjs). */
        arm(req) {
            if (req?.confirmed !== true || req.confirmedUnitKey !== unitKey)
                throw refuse(`arming ${label} takes confirmation of this exact unit (${unitKey}): a principal holding a standing grant on it`, { safety: true });
            if (!armed)
                note(`${label} armed for ${unitKey} by ${req.by ?? 'the person at the page'}`);
            armed = true;
            touch();
            report();
            return { armed: true };
        },
        /**
         * Sub-second deadman supervision, distinct from the idleMs disarm timer.
         * Passing { deadman: true, releasePose } refreshes the deadman window without disarming or resetting idleMs.
         * Passing { deadman: false, releasePose } halts immediately and freezes releasePose while staying armed.
         */
        heartbeat({ deadman: live = true, releasePose } = {}) {
            if (!armed)
                return { armed: false, deadmanLive: false, latchedPose };
            if (releasePose !== undefined)
                lastReleasePose = freezePose(releasePose);
            if (!deadmanEnabled)
                return { armed, deadmanLive: false, latchedPose };
            if (!live) {
                haltDeadman('deadman released');
                return { armed, deadmanLive, latchedPose };
            }
            const resumed = !deadmanLive;
            deadmanLive = true;
            deadmanHalted = false;
            latchedPose = null;
            clearDeadman();
            deadmanTimer = setTimeout(() => haltDeadman(`no heartbeat for ${deadmanLimit} ms`), deadmanLimit);
            deadmanTimer.unref?.();
            if (resumed)
                report();
            return { armed, deadmanLive, latchedPose };
        },
        disarm,
        /** Run one action under the gate: refuse unless armed (and deadman live when enabled); one at a time and paced. */
        async act(fn) {
            if (!armed)
                throw refuse(`${label} is disarmed: arm it first (the commandagi page, or arm under a standing grant)`, { safety: true });
            if (deadmanEnabled && !deadmanLive)
                throw refuse(`${label} deadman halt: no live heartbeat within ${deadmanLimit} ms (session remains armed)`, { safety: true, deadman: false });
            if (busy)
                throw refuse(`one ${label} action at a time; the previous one is still running`, { status: 429 });
            const t = now();
            while (recent.length && recent[0] <= t - 60000)
                recent.shift();
            if (t - last < minGapMs || recent.length >= perMinute)
                throw refuse(`${label}: too fast (at most one action per ${minGapMs} ms and ${perMinute} per minute); not sent`, { status: 429 });
            last = t;
            recent.push(t);
            busy = true;
            touch();
            report();
            try {
                return await fn();
            }
            finally {
                busy = false;
                report();
            }
        },
        close,
        dispose: close
    };
}
