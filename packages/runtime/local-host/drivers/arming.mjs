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
const refuse = (message, extra) => Object.assign(Error(message), extra);
export function createArming({ unitKey, onRecord, onStatus, now = Date.now, idleMs = IDLE_MS, minGapMs = MIN_GAP_MS, perMinute = PER_MINUTE, record = true, label = 'input' }) {
    let armed = false, busy = false, timer = null, last = -Infinity;
    const recent = [];
    const note = text => { if (record)
        onRecord({ src: 'operator', kind: 'note', text }); };
    const status = () => armed ? (busy ? 'armed · sending' : 'armed') : 'connected · disarmed';
    const report = () => onStatus?.(status(), busy);
    function disarm(why) {
        clearTimeout(timer);
        timer = null;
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
    return {
        get armed() { return armed; },
        get busy() { return busy; },
        get status() { return status(); },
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
        disarm,
        /** Run one action under the gate: refuse unless armed; one at a time and paced. */
        async act(fn) {
            if (!armed)
                throw refuse(`${label} is disarmed: arm it first (the commandagi page, or arm under a standing grant)`, { safety: true });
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
        close() { clearTimeout(timer); timer = null; armed = false; }
    };
}
