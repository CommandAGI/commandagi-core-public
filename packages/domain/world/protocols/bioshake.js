/**
 * QInstruments BioShake shakers (3000 series, 5000, D-30, Q1, Q2) and their HeatPlate and ColdPlate: the RS-232 command
 * set of QInstruments' "Integration Manual", version 010.8 (https://www.qinstruments.com/fileadmin/Article/MANUALS/Integration-manual-en.pdf,
 * retrieved 2026-11-23, sha256 b4b7c76fc078d1a67cb766cb79f877546951caa3cc53ece8f8145884d23f6fb8). Pure grammar: the
 * port is packages/runtime/local-host/drivers/bioshake-serial.mjs. Section numbers below are the manual's.
 *
 * - § 2.1: 9600 baud, no parity, 8 data bits, 1 stop bit, no handshake.
 * - § 3.1: a command ends with <CR>; every answer ends with <CR><LF>. An unknown command answers
 *   `u->'unknown command'`. `e` means the device holds an error OR the command does not fit its state (shakeOn while
 *   it shakes, with the plate lock open, or with no target speed): `e` alone never says which, so the error list
 *   (`getErrorList`) is read after it. The target speed is 0 after any stop and is set again before each start.
 * - § 3.6: setElmLockPos and setElmUnlockPos answer `ok` only once the lock has moved (under 3 s), and the device
 *   buffers what is sent meanwhile.
 * - A value is a decimal with no comma: speed 3 to 4 digits in rpm, acceleration 1 to 2 digits in s, a temperature in
 *   1/10 °C as 3 digits (−200 to 999), a run time 1 to 6 digits in s.
 */
export const SERIAL = Object.freeze({ baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1 });
export const END = '\r';

/** The commands this driver sends, by their long form (§ 3.2). `value`: the command carries a number after its name. */
export const COMMANDS = Object.freeze({
    version: { reply: 'value' }, getVersion: { reply: 'value' }, getSerial: { reply: 'value' }, getDescription: { reply: 'value' }, getErrorList: { reply: 'value' },
    getShakeState: { reply: 'value' }, getShakeActualSpeed: { reply: 'value' }, getShakeTargetSpeed: { reply: 'value' },
    getShakeMinRpm: { reply: 'value' }, getShakeMaxRpm: { reply: 'value' }, getShakeAccelerationMin: { reply: 'value' }, getShakeAccelerationMax: { reply: 'value' },
    getShakeRemainingTime: { reply: 'value' },
    setShakeTargetSpeed: { reply: 'ok', value: true }, setShakeAcceleration: { reply: 'ok', value: true },
    shakeOn: { reply: 'ok' }, shakeOnWithRuntime: { reply: 'ok', value: true }, shakeOff: { reply: 'ok' }, shakeEmergencyOff: { reply: 'ok' }, shakeGoHome: { reply: 'ok' },
    getTempActual: { reply: 'value' }, getTempTarget: { reply: 'value' }, getTempState: { reply: 'value' }, getTempMin: { reply: 'value' }, getTempMax: { reply: 'value' },
    setTempTarget: { reply: 'ok', value: true }, tempOn: { reply: 'ok' }, tempOff: { reply: 'ok' },
    getElmState: { reply: 'value' }, setElmLockPos: { reply: 'ok', slow: true }, setElmUnlockPos: { reply: 'ok', slow: true }
});
/** The commands that only make the unit safer (§ 3.3): a stop within the deceleration time, the stop at once, and heating off. */
export const SAFING = Object.freeze(['shakeOff', 'shakeEmergencyOff', 'tempOff']);
/** getShakeState (§ 3.3), as the words a state record carries. */
export const SHAKE_STATES = Object.freeze({
    0: 'running', 1: 'stop-detected', 2: 'braking', 3: 'stopped', 4: 'manual', 5: 'accelerating', 6: 'decelerating',
    7: 'decelerating-to-stop', 8: 'decelerating-to-home', 9: 'stopped-unlocked', 90: 'eco', 99: 'booting'
});
/** State 3: stopped at the home position and locked there (on TC devices too). The plate lock opens only then (§ 3.3 setElmUnlockPos). */
export const HOME = 3;
/** getElmState (§ 3.3). */
export const ELM_STATES = Object.freeze({ 0: 'undefined', 1: 'locked', 3: 'unlocked', 9: 'error' });
/** Error codes of the error list (§ 3.4) that the manual names exactly: BS devices, then TC devices. */
export const ERROR_CODES = Object.freeze({
    1011: 'DC motor controller error', 102: 'speed failure (for example mechanical locking)', 103: 'shaker not initialized or wrong initialization parameters',
    1041: 'initialization routine failed', 1051: 'home position not reached at stop', 1061: 'over speed', 2011: 'temperature sensors did not answer or are set wrong',
    2021: 'temperature bus error', 203: 'temperature sensor not found', 204: 'faulty temperature measurement', 2061: 'internal temperature sensor checksum',
    2071: 'main temperature sensor checksum', 2081: 'general checksum', 2091: 'unknown temperature method', 2101: 'overheating', 3001: 'general error',
    3011: 'IC driver error', 303: 'unlock position not verified', 304: 'lock position not reached (timeout)', 305: 'unlock position not reached (timeout)',
    306: 'lock position not reached (over current)', 307: 'unlock position not reached (over current)',
    10002: 'invalid parameter', 10003: 'invalid parameter', 330103: 'device too hot (let it cool before a reset)', 33030: 'emergency temperature sensor validation failed',
    34010: 'FAN-1 supply invalid', 34110: 'FAN-2 supply invalid', 34020: 'FAN-1 stalled', 34120: 'FAN-2 stalled', 34030: 'FAN-1 airway clogged', 34130: 'FAN-2 airway clogged',
    35010: 'TEC supply invalid', 35020: 'TEC supply short circuit', 35030: 'TEC supply open circuit', 37030: 'shaker stalled', 37040: 'solenoid does not unlock',
    37060: 'cannot lock the shaker at home', 37070: 'find-home timeout', 39030: 'solenoid motion timeout', 38030: 'ELM motion timeout', 38090: 'ELM self-test failed'
});
const refuse = message => Object.assign(Error(message), { status: 422, safety: true });
const DIGITS = { setShakeTargetSpeed: [3, 4], setShakeAcceleration: [1, 2], shakeOnWithRuntime: [1, 6] };
/**
 * One command line, `<CR>` included. A value is an integer with no comma, in the manual's digit count: the temperature
 * in tenths, −200 to 999. Throws (422) for anything the manual does not allow, so nothing malformed is ever sent.
 */
export function line(name, value) {
    const spec = COMMANDS[name];
    if (!spec)
        throw refuse(`${String(name).slice(0, 40)} is not a BioShake command this driver sends`);
    if (!spec.value) {
        if (value !== undefined)
            throw refuse(`${name} takes no value`);
        return `${name}${END}`;
    }
    if (!Number.isInteger(value))
        throw refuse(`${name} takes a whole number (got ${value})`);
    if (name === 'setTempTarget') {
        if (value < -200 || value > 999)
            throw refuse(`setTempTarget takes −200..999 tenths of a degree (got ${value})`);
        return `${name}${value}${END}`;
    }
    const [lo, hi] = DIGITS[name], digits = String(value).length;
    if (value < 0 || digits < lo || digits > hi)
        throw refuse(`${name} takes a ${lo === hi ? lo : `${lo} to ${hi}`}-digit value (got ${value})`);
    return `${name}${value}${END}`;
}
/**
 * One answer line (its <CR><LF> stripped) → { kind: 'ok' } | { kind: 'error' } (`e`) | { kind: 'unknown', text }
 * (`u->'unknown command'`; PyLabRobot reads it as `u ->`) | { kind: 'value', text, number? }.
 */
export function parseReply(raw) {
    const text = String(raw).replace(/\r?\n?$/, '').replace(/\r$/, '').trim();
    if (text === 'ok')
        return { kind: 'ok' };
    if (text === 'e')
        return { kind: 'error' };
    if (/^u\s*->/.test(text))
        return { kind: 'unknown', text };
    const number = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : undefined;
    return number === undefined ? { kind: 'value', text } : { kind: 'value', text, number };
}
/** `{22150; 32022}` → [22150, 32022]; `{}` → []. Throws on a reply that is not a list. */
export function parseErrorList(text) {
    const m = /^\{(.*)\}$/.exec(String(text).trim());
    if (!m)
        throw Error(`not an error list: "${String(text).slice(0, 80)}"`);
    return m[1].split(';').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean).map(s => Number.isFinite(Number(s)) ? Number(s) : s);
}
export const describeError = code => ERROR_CODES[code] ?? `error ${code} (see the integration manual § 3.4)`;
/** `version`'s answer, `Q.MTP-BIOSHAKE 3000 v1.8.00` → { model, firmware }; null for anything else (boot text, a value). */
export function parseVersion(text) {
    const m = /^(.*\S)\s+v(\d+(?:\.\d+)+)$/.exec(String(text).trim());
    return m ? { model: m[1], firmware: m[2] } : null;
}
/** A getShakeState answer as its word, or `state <n>` for a number the manual does not name. */
export const shakeState = n => SHAKE_STATES[n] ?? `state ${n}`;
export const elmState = n => ELM_STATES[n] ?? `state ${n}`;
/** A number inside [lo, hi] (each bound may be undefined), or a refusal that names the range and where it comes from. */
function within(value, [lo, hi], what, unit, from) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        throw refuse(`${what}: type a number in ${unit}`);
    if ((lo !== undefined && value < lo) || (hi !== undefined && value > hi))
        throw refuse(`${what} ${value} ${unit} is outside ${lo ?? '…'}..${hi ?? '…'} ${unit} (${from}): not sent`);
    return value;
}
/** The narrower of the device's own range and the channel's declared one. */
export function narrow(device = [], declared) {
    if (!Array.isArray(declared))
        return [device[0], device[1]];
    const lo = [device[0], declared[0]].filter(Number.isFinite), hi = [device[1], declared[1]].filter(Number.isFinite);
    return [lo.length ? Math.max(...lo) : undefined, hi.length ? Math.min(...hi) : undefined];
}
/**
 * The lines that start shaking at `rpm` (and, with `seconds`, for that long): the target speed, then the acceleration
 * time when one is given, then shakeOn or shakeOnWithRuntime. Speeds are whole rpm inside `range` (the device's
 * getShakeMinRpm..getShakeMaxRpm narrowed by the channel's `limits.rpm`); refused, never clamped.
 */
export function shakeLines({ rpm, seconds, accelSeconds }, { range = [], accel = [] } = {}) {
    within(rpm, range, 'shake speed', 'rpm', 'the device\'s range and the channel\'s limits.rpm');
    if (!Number.isInteger(rpm))
        throw refuse(`shake speed: whole rpm (got ${rpm})`);
    const lines = [line('setShakeTargetSpeed', rpm)];
    if (accelSeconds !== undefined) {
        within(accelSeconds, accel, 'acceleration time', 's', 'getShakeAccelerationMin..Max');
        lines.push(line('setShakeAcceleration', accelSeconds));
    }
    lines.push(seconds === undefined ? line('shakeOn') : line('shakeOnWithRuntime', within(seconds, [1, 999999], 'shake time', 's', 'the manual: 0–999999')));
    return lines;
}
/** The lines that set the temperature to `celsius` and switch control on: tenths of a degree, inside `range`. */
export function tempLines(celsius, { range = [] } = {}) {
    within(celsius, range, 'temperature', '°C', 'the device\'s getTempMin..getTempMax and the channel\'s limits.celsius');
    const tenths = Math.round(celsius * 10);
    if (Math.abs(tenths - celsius * 10) > 1e-6)
        throw refuse(`temperature: a tenth of a degree at most (got ${celsius})`);
    return [line('setTempTarget', tenths), line('tempOn')];
}
