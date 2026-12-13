/**
 * LinuxCNC 2.9's linuxcncrsh (TCP 5007): a plain-text shell in front of LinuxCNC's command and status channels.
 * Pure grammar after commandagi's linuxcnc.ts / linuxcnc-transport.ts.
 *
 * - Everything is a line: `hello <pw> <client> <version>`, `set <name> [value]`, `get <name>`, CRLF-terminated.
 * - A successful `set` is silent unless verbose is on, so the handshake turns verbose on first (it acknowledges
 *   itself), then echo off (echo is on by default and repeats our own bytes back), then `set enable <pw>`.
 * - In 2.9 `SET … ACK`/`NAK` end in `\n\r`, so the next line starts with a stray `\r`. The reader trims lines and
 *   does not split on `\r\n`.
 * - Replies carry no request id: exactly one question may be outstanding, and the reader matches a reply by its keyword.
 * - commandagi never sends `set estop off` or `set machine on`: energising a mill belongs to the person who can see it.
 *   There is no upload verb either. A program reaches LinuxCNC as a file in a directory that both processes can see.
 *
 * The protocol is cleartext and `get` is not authenticated: reach it over loopback or a tunnel, never expose 5007.
 */
/** `hello <password> <client> <version>`; 2.9 keeps the version in an 8-byte buffer and NAKs anything over 7 chars. */
export function helloLine(password, client = 'commandagi', version = '1.0') {
    if (typeof password !== 'string' || !/^\S+$/.test(password))
        throw Error('the linuxcncrsh connect password must be one word');
    if (!/^\S{1,7}$/.test(version))
        throw Error('linuxcncrsh versions are at most 7 characters');
    return `hello ${password} ${client} ${version}`;
}
/** Per-request matchers: 'ack' | 'error' | null (not ours — an echo or a stray line; keep waiting). */
export const matchHello = line => line.startsWith('HELLO ACK') ? 'ack' : line.startsWith('HELLO NAK') ? 'error' : null;
export function matchSet(name) {
    const kw = name.toUpperCase();
    return line => line === `SET ${kw} ACK` ? 'ack' : line === `SET ${kw} NAK` || line === 'SET NAK' ? 'error' : null;
}
export function matchGet(name) {
    const kw = name.toUpperCase();
    return line => line === `GET ${kw} NAK` || line === 'GET NAK' ? 'error' : line.split(/\s+/)[0] === kw ? 'ack' : null;
}
/** The words after the keyword of a `get` reply: `ESTOP OFF` -> ['OFF']. */
export const words = line => String(line).trim().split(/\s+/).slice(1);
/** The fields commandagi reads each poll, in order. The three operator channels share one queue and are all drained. */
export const POLL = Object.freeze(['estop', 'machine', 'mode', 'program_status', 'program_line', 'abs_act_pos', 'joint_pos', 'feed_override', 'error', 'operator_display', 'operator_text']);
/**
 * Fold `get` replies into { estop, machine, mode, program, line, pos, joint, feedOverride, error? } (`pos` carries the
 * rotary axes the machine is declared to have, `rotary` e.g. 'A': linuxcncrsh answers X Y Z A B C U V W whatever the
 * machine has, so the fold does not report a 3-axis mill's zeros as positions). It is what the remote shell
 * says, which is less than LinuxCNC knows (no exec_state; ESTOP_RESET and OFF both read ESTOP OFF + MACHINE OFF).
 *
 * `pos` is ABS_ACT_POS, the position in the active work frame: with TCP on (M428) it is the tool point, not where the
 * axes are. `joint` is JOINT_POS, the joint coordinates (one value per joint, in joint order; X, Y, Z, then the rotary
 * axes as the machine declares them): what the machine's axes physically are, in every kinematics mode.
 */
export function readState(replies, { rotary = '' } = {}) {
    rotary = String(rotary).toLowerCase();
    const s = {};
    const w = k => replies[k] ? words(replies[k]) : null;
    if (w('estop'))
        s.estop = w('estop')[0] === 'ON';
    if (w('machine'))
        s.machine = w('machine')[0] === 'ON';
    if (w('mode') && ['MANUAL', 'AUTO', 'MDI'].includes(w('mode')[0]))
        s.mode = w('mode')[0].toLowerCase();
    if (w('program_status') && ['IDLE', 'RUNNING', 'PAUSED'].includes(w('program_status')[0]))
        s.program = w('program_status')[0].toLowerCase();
    const n = w('program_line') ? Number(w('program_line')[0]) : NaN;
    if (Number.isFinite(n))
        s.line = n;
    const pos = w('abs_act_pos')?.map(Number);
    if (pos && pos.length >= 3 && pos.slice(0, 3).every(Number.isFinite))
        s.pos = { x: pos[0], y: pos[1], z: pos[2], ...Object.fromEntries(['a', 'b', 'c'].filter(k => rotary.includes(k)).map(k => [k, pos[3 + 'abc'.indexOf(k)]]).filter(([, v]) => Number.isFinite(v))) };
    // JOINT_POS is one value per joint, not per axis: a machine that declares A and C has five joints (X Y Z A C), so
    // the rotary axes follow X Y Z in the order the machine declares them, never at A's and C's alphabetical places.
    const joint = w('joint_pos')?.map(Number);
    if (joint && joint.length >= 3 && joint.slice(0, 3).every(Number.isFinite))
        s.joint = { x: joint[0], y: joint[1], z: joint[2], ...Object.fromEntries([...rotary].map((k, i) => [k, joint[3 + i]]).filter(([, v]) => Number.isFinite(v))) };
    const fo = w('feed_override') ? Number(w('feed_override')[0]) : NaN;
    if (Number.isFinite(fo))
        s.feedOverride = fo;
    const err = replies.error ? String(replies.error).trim().replace(/^ERROR\s*/, '') : '';
    if (err && err !== 'OK')
        s.error = err.slice(0, 500);
    return s;
}
/**
 * The state record's fields. status says what is true in the order it matters: `estop`, `machine off` (which also
 * covers ESTOP_RESET, indistinguishable on this wire), then the program state (`idle` | `running` | `paused`), with
 * the mode appended (`idle · manual`). Anything not reported is `unknown`. Positions are LinuxCNC's machine units;
 * this module never converts them. `x … c` are the work-frame position (ABS_ACT_POS) and `jx … jc` the joints
 * (JOINT_POS): a model's links bind the joints, because those are where its axes are in every kinematics mode.
 */
export function stateRecord(s) {
    const status = s.estop === true ? 'estop' : s.machine === false ? 'machine off' : s.program ? `${s.program}${s.mode ? ' · ' + s.mode : ''}` : 'unknown';
    const values = { ...(s.pos ?? {}), ...Object.fromEntries(Object.entries(s.joint ?? {}).map(([k, v]) => [`j${k}`, v])) };
    if (s.feedOverride !== undefined)
        values.feedOverride = s.feedOverride;
    if (s.line !== undefined)
        values.line = s.line;
    return { status, values };
}
/**
 * Where the tool is in the frame a word means, from `get rel_act_pos` and `get program_codes`: { at: [x, y, z] in mm,
 * frame, modes }, or null. The task status subtracts its offsets (G5x, G92, tool) from REL_ACT_POS, and linuxcncrsh
 * answers in the program's units unless a person set `linear_unit_conversion`.
 */
export function placeOf(position, codes) {
    const at = position ? words(position).slice(0, 3).map(Number) : [], active = codes ? words(codes) : [];
    const frame = active.find(w => /^G5[4-9](?:\.\d)?$/.test(w)), units = active.find(w => /^G2[01]$/.test(w)), distance = active.find(w => /^G9[01]$/.test(w));
    if (at.length !== 3 || !at.every(Number.isFinite) || !frame || !units || !distance)
        return null;
    return { at: at.map(v => units === 'G20' ? v * 25.4 : v), frame, modes: `${units} ${distance}` };
}
const normal = line => String(line).trim().toLowerCase().replace(/\s+/g, ' ');
/** A line that only makes the machine safer: the one kind a poisoned link still carries. */
export const isSafingLine = line => ['set estop on', 'set pause', 'set abort'].includes(normal(line));
/** Lines a person may send through the chat. Refuses the handshake's own commands and the two that energise the machine. */
export function sendProblem(line) {
    const l = normal(line);
    if (!/^(get|set) \S/.test(l))
        return 'linuxcncrsh takes get and set commands';
    if (/^set (estop off|machine on)\b/.test(l))
        return 'commandagi never clears an E-stop or powers a machine on; do that at the machine';
    if (/^(hello|set (enable|echo|verbose|timeout)\b)/.test(l))
        return 'the connection handshake is the driver\'s; reconnect instead';
    return null;
}
/** A program file name: letters, digits, dot, dash, underscore; `.ngc`. */
export function programName(stamp) {
    const base = String(stamp).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60) || 'program';
    return `commandagi-${base}.ngc`;
}
