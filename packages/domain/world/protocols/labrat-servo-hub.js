/**
 * The LabRat servo hub's JSON-lines protocol (ESP32 + PCA9685). Pure. The specification is JacobFV/labrat
 * firmware/servo-hub/README.md (§ protocol examples, § behaviour details) and docs/protocol.md § 4; its examples are
 * this module's tests (tests/workbench/labrat-servo-hub.test.mjs).
 *
 *   in   {"id":n,"cmd":"hello"|"read"|"stop"}   {"id":n,"cmd":"servo","ch","deg","ms"?}
 *        {"id":n,"cmd":"pulse","ch","us","ms"?,"until"?}   {"id":n,"cmd":"off","ch"?}
 *        {"id":n,"cmd":"cfg","ch","kind"?,"min_us"?,"max_us"?,"rest_us"?,"reset"?}   {"cmd":"ping"} (no id, no reply)
 *   out  {"id":n,"ok":true,…} | {"id":n,"ok":false,"err":"…"}   {"ev":"boot"|"in"|"estop"|"wd",…}
 *
 * A command record names the command by `verb` (the record shape every channel shares); the line names it `cmd`.
 * The firmware knows nothing of pipettes: what LabRat wires to ch0 (a syringe plunger) is the channel's `syringe`
 * (validateSyringe), and the plunger model below is labrat cloud/src/devices/pipette.ts's dead reckoning.
 */
export const COMMANDS = Object.freeze(['hello', 'servo', 'pulse', 'off', 'stop', 'cfg', 'read', 'ping']);
/** Errors the firmware names (README § behaviour details). */
export const ERRORS = Object.freeze(['json', 'too_long', 'unknown_cmd', 'ch', 'args', 'range', 'input', 'kind', 'nvs', 'until_needs_ms', 'preempted', 'stopped', 'watchdog', 'estop', 'pwm']);
/** The firmware's line limit, bytes including the newline. */
export const MAX_LINE = 256;
export const CHANNELS = 16;
export const MAX_MS = 60000;
/** The inputs the firmware reports (`hello`'s `inputs`). */
export const INPUTS = Object.freeze(['syr_home', 'estop', 'in1', 'in2']);
/** Channel defaults until `cfg` changes them: ch0 continuous 700..2300 rest 1500 (the FS90R syringe), the rest positional 500..2500 = 0..180°, rest 0 (off). */
export const defaultCfg = ch => ch === 0 ? { ch, min_us: 700, max_us: 2300, rest_us: 1500, kind: 'cont' } : { ch, min_us: 500, max_us: 2500, rest_us: 0, kind: 'pos' };
/** `deg` maps linearly over min_us..max_us. */
export const degToUs = (deg, cfg) => Math.round(cfg.min_us + (cfg.max_us - cfg.min_us) * deg / 180);
export const usToDeg = (us, cfg) => (us - cfg.min_us) * 180 / (cfg.max_us - cfg.min_us);

const int = v => Number.isInteger(v);
const refuse = (err, why) => Object.assign(Error(`${err}: ${why}`), { err });
const channel = ch => { if (!int(ch) || ch < 0 || ch >= CHANNELS) throw refuse('ch', `ch is an integer 0..${CHANNELS - 1}`); return ch; };
const ms = v => { if (!int(v) || v < 0 || v > MAX_MS) throw refuse('range', `ms is an integer 0..${MAX_MS}`); return v; };

/**
 * A command record → the request object the hub takes (without its id), or a thrown refusal that names the firmware's
 * error word (`err`). What the firmware checks against a channel's configuration (a pulse outside min_us..max_us,
 * `servo` on a continuous channel) is checked here too when `cfg` is given: nothing out of range is clamped.
 */
export function request(r, cfg = null) {
    const verb = r?.verb;
    switch (verb) {
        case 'hello': case 'read': case 'stop': case 'ping': return { cmd: verb };
        case 'servo': {
            const ch = channel(r.ch);
            if (typeof r.deg !== 'number' || !Number.isFinite(r.deg) || r.deg < 0 || r.deg > 180)
                throw refuse('range', 'servo needs deg 0..180');
            if (cfg?.kind === 'cont')
                throw refuse('kind', `ch${ch} is a continuous servo: it takes pulse, not servo`);
            return { cmd: 'servo', ch, deg: r.deg, ...(r.ms !== undefined ? { ms: ms(r.ms) } : {}) };
        }
        case 'pulse': {
            const ch = channel(r.ch);
            if (!int(r.us) || r.us < 0)
                throw refuse('args', 'pulse needs us: an integer, 0 (off) or within the channel\'s min_us..max_us');
            if (cfg && r.us !== 0 && (r.us < cfg.min_us || r.us > cfg.max_us))
                throw refuse('range', `ch${ch} takes us 0 or ${cfg.min_us}..${cfg.max_us}`);
            if (r.until !== undefined && r.ms === undefined)
                throw refuse('until_needs_ms', 'until needs ms, so no drive is unbounded');
            if (r.until !== undefined && !INPUTS.includes(r.until))
                throw refuse('input', `until names an input: ${INPUTS.join(', ')}`);
            return { cmd: 'pulse', ch, us: r.us, ...(r.ms !== undefined ? { ms: ms(r.ms) } : {}), ...(r.until !== undefined ? { until: r.until } : {}) };
        }
        case 'off': return r.ch === undefined ? { cmd: 'off' } : { cmd: 'off', ch: channel(r.ch) };
        case 'cfg': {
            const out = { cmd: 'cfg', ch: channel(r.ch) };
            if (r.kind !== undefined && !['pos', 'cont'].includes(r.kind))
                throw refuse('kind', 'kind is pos or cont');
            for (const k of ['min_us', 'max_us', 'rest_us'])
                if (r[k] !== undefined && (!int(r[k]) || r[k] < 0 || r[k] > 3000))
                    throw refuse('range', `${k} is an integer 0..3000`);
            for (const k of ['kind', 'min_us', 'max_us', 'rest_us'])
                if (r[k] !== undefined)
                    out[k] = r[k];
            if (r.reset !== undefined)
                out.reset = r.reset === true;
            return out;
        }
        default: throw refuse('unknown_cmd', `the hub takes ${COMMANDS.join(', ')} (asked ${verb ?? 'nothing'})`);
    }
}
/** The line sent for a command record with request id `id` (ping has none: it is never answered). Over 256 bytes is the firmware's `too_long`. */
export function requestLine(r, id, cfg = null) {
    const q = request(r, cfg);
    const line = JSON.stringify(q.cmd === 'ping' ? q : { id, ...q });
    if (new TextEncoder().encode(line).length + 1 > MAX_LINE)
        throw refuse('too_long', `a line is at most ${MAX_LINE} bytes`);
    return line;
}
/**
 * One line from the hub as a record without t/seq/src: a reply { kind: 'reply', id, ok, err?, … the reply's fields },
 * an event { kind: 'event', ev, … }, or a reply that holds the raw text when the line is neither.
 */
export function parseLine(line) {
    let o;
    try {
        o = JSON.parse(line);
    }
    catch {
        return { kind: 'reply', text: String(line) };
    }
    if (!o || typeof o !== 'object' || Array.isArray(o))
        return { kind: 'reply', text: String(line) };
    if (typeof o.ev === 'string')
        return { kind: 'event', ...o };
    if (typeof o.ok === 'boolean') {
        const { id, ok, ...rest } = o;
        return { kind: 'reply', ...(int(id) ? { id } : {}), ok, ...rest };
    }
    return { kind: 'reply', text: String(line) };
}

/**
 * The syringe on a continuous channel (labrat cloud/src/devices/pipette.ts PIPETTE_DEFAULTS, the defaults labrat
 * ships; not measured on this bench): an FS90R turns a 12:1 gear train and rack. The pulse width sets the plunger's
 * speed, not its place: |us - neutral_us| below deadband_us does not turn it; above, the speed grows linearly to
 * span_us, and mm_per_s_up / mm_per_s_down are the speeds measured at move_speed (a fraction of the span). dir +1:
 * a pulse above neutral raises the plunger (draws in). `ul_per_mm` is the barrel's volume per mm of plunger travel
 * (π/4 · bore², labrat apps/console/models/syringe_rig.json); `ready_mm` the air cushion an aspirate starts from.
 */
const SYRINGE_KEYS = ['ch', 'neutral_us', 'deadband_us', 'span_us', 'dir', 'move_speed', 'mm_per_s_up', 'mm_per_s_down', 'stroke_mm', 'ul_per_mm', 'ready_mm', 'max_ul', 'home_input', 'source'];
export function validateSyringe(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s))
        throw Error('syringe is an object');
    for (const k of Object.keys(s))
        if (!SYRINGE_KEYS.includes(k))
            throw Error(`syringe: unknown field ${k} (${SYRINGE_KEYS.join(', ')})`);
    const pos = k => { if (!(typeof s[k] === 'number' && Number.isFinite(s[k]) && s[k] > 0)) throw Error(`syringe: ${k} is a number above 0`); };
    channel(s.ch);
    ['neutral_us', 'span_us', 'move_speed', 'mm_per_s_up', 'mm_per_s_down', 'stroke_mm', 'ul_per_mm'].forEach(pos);
    if (!(s.deadband_us >= 0) || !(s.ready_mm >= 0) || s.ready_mm > s.stroke_mm)
        throw Error('syringe: deadband_us is 0 or more, ready_mm 0..stroke_mm');
    if (s.dir !== 1 && s.dir !== -1)
        throw Error('syringe: dir is 1 or -1');
    if (s.max_ul !== undefined)
        pos('max_ul');
    if (s.home_input !== undefined && !INPUTS.includes(s.home_input))
        throw Error(`syringe: home_input is one of ${INPUTS.join(', ')}`);
    return s;
}
/** The plunger's speed (mm/s, + up: drawing in) for pulse width `us` (0: no pulse, the servo stops). */
export function plungerSpeed(us, s) {
    const off = us === 0 ? 0 : (us - s.neutral_us) * s.dir;
    if (Math.abs(off) <= s.deadband_us)
        return 0;
    const speed = Math.min(1, (Math.abs(off) - s.deadband_us) / s.span_us);
    return Math.sign(off) * (off > 0 ? s.mm_per_s_up : s.mm_per_s_down) * speed / s.move_speed;
}
/** The pulse and time that move the plunger by `mm` at `move_speed` (what labrat's pipette sends), never past the stroke. */
export function plungerDrive(mm, s) {
    const sign = Math.sign(mm), us = Math.round(s.neutral_us + s.dir * sign * (s.deadband_us + s.span_us * s.move_speed));
    return { us, ms: Math.round(Math.abs(mm) / Math.abs(plungerSpeed(us, s)) * 1000) };
}
/** µL of barrel above the stopper at plunger height `mm`. */
export const barrelUl = (mm, s) => mm * s.ul_per_mm;
