/**
 * The BLE HID relay (an ESP32 the phone has paired as a Bluetooth mouse + keyboard): the control path only, pure.
 * The page is a BLE central that writes HidControl intents as compact UTF-8 JSON to the relay's HID characteristic. The
 * firmware turns each into HID reports for the paired phone. The STATUS characteristic notifies
 * `{ "state": "idle" | "streaming", "error"? }`; streaming means that a phone is bonded and receives input.
 *
 *   intents  { t: moveTo, x, y }        absolute, 0..1 of the screen (digitizer report)
 *            { t: move, dx, dy }        relative, HID mouse units
 *            { t: down | up, button }   left | right | middle
 *            { t: click, button, count } count 1..3
 *            { t: scroll, dx, dy }      wheel detents, +dy scrolls down
 *            { t: type, text }          printable ASCII, tab, newline
 *            { t: key, key }            chord: modifiers + one key ("ctrl+shift+t", "Return", "a")
 *
 * The firmware silently drops what it cannot map, so this module validates everything first: a dropped tap must be
 * loud. Wi-Fi / account provisioning (the PROVISION characteristic, sealed credentials) is not implemented.
 */
export const SERVICE = 'c0a1d61c-0001-4a17-9c0a-1d61cab00001';
export const CHAR_INFO = 'c0a1d61c-0002-4a17-9c0a-1d61cab00001';
export const CHAR_STATUS = 'c0a1d61c-0003-4a17-9c0a-1d61cab00001';
export const CHAR_HID = 'c0a1d61c-0006-4a17-9c0a-1d61cab00001';
/** Bytes per characteristic write (the relay's attribute holds 512; long writes carry it). */
export const MAX_WRITE = 500;
export const BUTTONS = Object.freeze(['left', 'right', 'middle']);
export const VERBS = Object.freeze(['moveTo', 'move', 'down', 'up', 'click', 'scroll', 'type', 'key']);
const MODIFIERS = new Set(['ctrl', 'control', 'shift', 'alt', 'option', 'opt', 'cmd', 'command', 'super', 'meta', 'win', 'gui']);
const NAMED = new Set(['return', 'enter', 'escape', 'esc', 'backspace', 'bksp', 'tab', 'space', 'delete', 'del', 'insert', 'ins', 'home', 'end', 'pageup', 'prior', 'pagedown', 'next', 'right', 'left', 'up', 'down', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)]);
/** Characters the relay's keymap can type (US layout): printable ASCII, tab, CR, LF. */
export const typable = c => /^[\x20-\x7e\t\r\n]$/.test(c);
/** Whether the relay's keymap knows a chord (modifiers joined by '+', then one named key or one printable char). */
export function validChord(key) {
    if (typeof key !== 'string' || !key.trim())
        return false;
    const tokens = key.split('+');
    const last = tokens.pop().trim();
    if (!tokens.every(t => MODIFIERS.has(t.toLowerCase())))
        return false;
    return NAMED.has(last.toLowerCase()) || (last.length === 1 && typable(last)) || (last === '' && tokens.length > 0);
}
const finite = (v, name) => { if (typeof v !== 'number' || !Number.isFinite(v))
    throw Error(`${name} must be a finite number`); return v; };
const button = b => { if (b === undefined)
    return 'left'; if (!BUTTONS.includes(b))
    throw Error(`unknown button ${b}`); return b; };
/** A hid-control command record ({ verb, … }) to its intent. Throws on anything the relay would drop. */
export function intentOf(r) {
    switch (r?.verb) {
        case 'moveTo': {
            const x = finite(r.x, 'x'), y = finite(r.y, 'y');
            if (x < 0 || x > 1 || y < 0 || y > 1)
                throw Error('moveTo takes x and y in 0..1 of the screen');
            return { t: 'moveTo', x, y };
        }
        case 'move': return { t: 'move', dx: Math.round(finite(r.dx, 'dx')), dy: Math.round(finite(r.dy, 'dy')) };
        case 'down':
        case 'up': return { t: r.verb, button: button(r.button) };
        case 'click': {
            const count = r.count ?? 1;
            if (![1, 2, 3].includes(count))
                throw Error('click count must be 1, 2 or 3');
            return { t: 'click', button: button(r.button), count };
        }
        case 'scroll': return { t: 'scroll', dx: Math.round(finite(r.dx ?? 0, 'dx')), dy: Math.round(finite(r.dy ?? 0, 'dy')) };
        case 'type': {
            if (typeof r.text !== 'string' || !r.text)
                throw Error('type needs text');
            const bad = [...r.text].find(c => !typable(c));
            if (bad !== undefined)
                throw Error(`the relay cannot type ${JSON.stringify(bad)} (printable ASCII, tab and newline only)`);
            return { t: 'type', text: r.text };
        }
        case 'key':
            if (!validChord(r.key))
                throw Error(`the relay does not know the key ${JSON.stringify(r.key)}`);
            return { t: 'key', key: r.key };
        default: throw Error(`unknown hid verb ${r?.verb} (${VERBS.join(', ')})`);
    }
}
const enc = new TextEncoder();
/**
 * The characteristic writes for one command: usually one. Long text splits into several `type` intents, each within
 * MAX_WRITE bytes, typed in order.
 */
export function encodeCommand(r) {
    const intent = intentOf(r);
    if (intent.t !== 'type')
        return [enc.encode(JSON.stringify(intent))];
    const writes = [];
    let chunk = '';
    for (const c of intent.text) {
        if (enc.encode(JSON.stringify({ t: 'type', text: chunk + c })).length > MAX_WRITE) {
            writes.push(enc.encode(JSON.stringify({ t: 'type', text: chunk })));
            chunk = '';
        }
        chunk += c;
    }
    writes.push(enc.encode(JSON.stringify({ t: 'type', text: chunk })));
    return writes;
}
/** Decode an intent write (what the firmware parses), for tests and fakes. */
export const decodeIntent = bytes => JSON.parse(new TextDecoder().decode(bytes));
/** Release every button: the safing writes for stop. */
export const releaseAll = () => BUTTONS.map(b => enc.encode(JSON.stringify({ t: 'up', button: b })));
/** The STATUS characteristic's value -> { status: paired | not paired | unknown, error? }. */
export function parseRelayStatus(bytes) {
    try {
        const s = JSON.parse(new TextDecoder().decode(bytes));
        const status = s.state === 'streaming' ? 'paired' : s.state === 'idle' ? 'not paired' : 'unknown';
        return s.error ? { status, error: String(s.error) } : { status };
    }
    catch {
        return { status: 'unknown' };
    }
}
