/**
 * The DeskAssistant body port: JSON lines both ways over USB serial. Pure. Two boards speak it, and a state line names
 * which (`board`):
 *
 *   base  UpperBody-001's base board, USB port 1 (Centaur-001). Its firmware's body_port.c and README § the body port
 *         are the specification (hardware/modules/UpperBody-001/firmware/).
 *   desk  CommandAGI-DeskAssistant-002's controller: an Adafruit Feather RP2040 (4884) that dims the head's lamp
 *         through a MOSFET driver (5648) and reads the base's four LED buttons through a seesaw breakout (5296).
 *         Its firmware's code.py and README are the specification (hardware/CommandAGI-DeskAssistant-002/firmware/).
 *
 *   out  {"kind":"state","status":"…","values":{…},"missing":[…],"fw":"…","board":"base|desk"}
 *   out  {"kind":"event","what":"estop","pressed":bool}   {"kind":"event","what":"lamp over-temperature","on":bool}   (base)
 *   out  {"kind":"event","what":"button","name":"talk|lamp|mute|sleep","pressed":bool}                                (desk)
 *   out  {"kind":"ack","verb":…,"watts"?,"cap_w"?,"text"?}   {"kind":"reply","text":"error: …"}
 *   in   {"verb":"status"}
 *   in   {"verb":"led","r","g","b"}  {"verb":"lamp","warm","cool"}  {"verb":"audio","amp"}                            (base)
 *   in   {"verb":"lamp","level"}  {"verb":"leds","talk"?,"lamp"?,"mute"?,"sleep"?}                                    (desk)
 *
 * A board sends a state line once a second and at each change it reports as an event. An ack says the firmware set
 * its output, never that the lamp is lit.
 */
export const VERBS = Object.freeze(['status', 'led', 'lamp', 'audio', 'leds', 'stop']);
/** The base board's lamp cap (body/src/lamp_cap.h): two channels of 4.5 W at full duty, dimmed linearly, 8 W in total. */
export const LAMP_CHANNEL_W = 4.5;
export const LAMP_CAP_W = 8.0;
export const lampWatts = (warm, cool) => (warm + cool) * LAMP_CHANNEL_W;
/** The firmware's own test (lamp_allowed): each duty 0..1 and the total within the cap; NaN fails. */
export const lampAllowed = (warm, cool) => warm >= 0 && warm <= 1 && cool >= 0 && cool <= 1 && lampWatts(warm, cool) <= LAMP_CAP_W;
/** The desk controller's buttons, in the order of the seesaw breakout's four ports. */
export const BUTTONS = Object.freeze(['talk', 'lamp', 'mute', 'sleep']);
const byte = v => Number.isInteger(v) && v >= 0 && v <= 255;
const duty = v => typeof v === 'number' && v >= 0 && v <= 1;
/** What each board takes, what stop sends it, and which of its commands only make it safer. */
export const BOARDS = Object.freeze({
    base: Object.freeze({
        label: "UpperBody-001's base board",
        verbs: Object.freeze(['status', 'led', 'lamp', 'audio', 'stop']),
        stop: Object.freeze([{ verb: 'lamp', warm: 0, cool: 0 }, { verb: 'audio', amp: false }]),
        stopped: 'lamp and amplifier off',
        safe: r => (r?.verb === 'lamp' && r.warm === 0 && r.cool === 0) || (r?.verb === 'audio' && r.amp === false),
        line(r) {
            switch (r.verb) {
                case 'led':
                    if (![r.r, r.g, r.b].every(byte))
                        throw Error('led needs r, g, b: integers 0..255');
                    return { verb: 'led', r: r.r, g: r.g, b: r.b };
                case 'lamp':
                    if (typeof r.warm !== 'number' || typeof r.cool !== 'number')
                        throw Error('lamp needs warm and cool: numbers 0..1');
                    if (!lampAllowed(r.warm, r.cool))
                        throw Error(`lamp refused: warm and cool must each be 0..1 and take at most ${LAMP_CAP_W.toFixed(1)} W together (${LAMP_CHANNEL_W.toFixed(1)} W per channel at full duty); asked ${lampWatts(r.warm, r.cool).toFixed(2)} W`);
                    return { verb: 'lamp', warm: r.warm, cool: r.cool };
                case 'audio':
                    if (typeof r.amp !== 'boolean')
                        throw Error('audio needs amp: true or false');
                    return { verb: 'audio', amp: r.amp };
            }
        }
    }),
    desk: Object.freeze({
        label: "DeskAssistant-002's controller",
        verbs: Object.freeze(['status', 'lamp', 'leds', 'stop']),
        stop: Object.freeze([{ verb: 'lamp', level: 0 }]),
        stopped: 'lamp off',
        safe: r => (r?.verb === 'lamp' && r.level === 0) || (r?.verb === 'leds' && BUTTONS.every(b => r[b] === undefined || r[b] === 0)),
        line(r) {
            switch (r.verb) {
                case 'lamp':
                    if (!duty(r.level))
                        throw Error('lamp needs level: a number 0..1 (the duty of the one lamp channel)');
                    return { verb: 'lamp', level: r.level };
                case 'leds': {
                    const set = BUTTONS.filter(b => r[b] !== undefined);
                    if (!set.length || !set.every(b => duty(r[b])))
                        throw Error(`leds needs one or more of ${BUTTONS.join(', ')}: numbers 0..1`);
                    return { verb: 'leds', ...Object.fromEntries(set.map(b => [b, r[b]])) };
                }
            }
        }
    })
});
/**
 * The firmware line for one command record to a board (`base` when not named), or a thrown refusal that says why.
 * `stop` is not a line: it is the board's `stop` commands. Nothing out of range is clamped or guessed.
 */
export function commandLine(r, board = 'base') {
    const b = BOARDS[board];
    if (!b)
        throw Error(`unknown deskassistant-body board ${board} (${Object.keys(BOARDS).join(', ')})`);
    if (r?.verb === 'status')
        return JSON.stringify({ verb: 'status' });
    const line = r?.verb !== 'stop' && b.verbs.includes(r?.verb) ? b.line(r) : null;
    if (!line)
        throw Error(`unknown deskassistant-body verb ${r?.verb} (${b.verbs.join(', ')})`);
    return JSON.stringify(line);
}
/** What stop sends the base board: lamp off, amplifier off. */
export const STOP = BOARDS.base.stop;
/** Whether a command only makes the body safer (an output off, a status read): it needs no arming. */
export const safe = (r, board = 'base') => r?.verb === 'status' || r?.verb === 'stop' || !!BOARDS[board]?.safe(r);
const finite = v => typeof v === 'number' && Number.isFinite(v);
/**
 * One line from the board as a record without t/seq/src, or a reply that holds the raw text when the line is not one
 * of the shapes above. Values that are not finite numbers are dropped and named in `missing`.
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
    switch (o.kind) {
        case 'state': {
            const values = {}, missing = Array.isArray(o.missing) ? o.missing.filter(m => typeof m === 'string') : [];
            for (const [k, v] of Object.entries(o.values && typeof o.values === 'object' ? o.values : {}))
                finite(v) ? values[k] = v : missing.push(k);
            return { kind: 'state', status: typeof o.status === 'string' ? o.status : 'unknown', values, ...(missing.length ? { missing } : {}), ...(typeof o.fw === 'string' ? { fw: o.fw } : {}), ...(typeof o.board === 'string' ? { board: o.board } : {}) };
        }
        case 'event':
            if (o.what === 'estop' && typeof o.pressed === 'boolean')
                return { kind: 'event', what: 'estop', pressed: o.pressed };
            if (o.what === 'lamp over-temperature' && typeof o.on === 'boolean')
                return { kind: 'event', what: o.what, on: o.on };
            if (o.what === 'button' && BUTTONS.includes(o.name) && typeof o.pressed === 'boolean')
                return { kind: 'event', what: 'button', name: o.name, pressed: o.pressed };
            return { kind: 'reply', text: String(line) };
        case 'ack':
            return { kind: 'ack', verb: String(o.verb ?? ''), ...(finite(o.watts) ? { watts: o.watts } : {}), ...(finite(o.cap_w) ? { cap_w: o.cap_w } : {}), ...(typeof o.text === 'string' ? { text: o.text } : {}) };
        case 'reply':
            return { kind: 'reply', text: String(o.text ?? '') };
        default:
            return { kind: 'reply', text: String(line) };
    }
}
