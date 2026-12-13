/**
 * An Android phone or tablet driven through adb (the Android Debug Bridge) over USB or TCP (docs/android-control.md).
 * Pure: it turns one computer-use action (./computer-use.js) into the adb argument lists that do it, and reads adb's
 * answers. It spawns nothing; packages/runtime/local-host/drivers/android-adb.mjs does, and never through a shell.
 *
 * `adb shell <command>` sends <command> as one string to the phone's own shell (sh -c). So every device command is
 * built here as one string with each value quoted for that shell, and the host passes it as one argument.
 *
 * The action's coordinates are already in the units of `input`: pixels of the logical display in its current
 * orientation (./screen-frames.js toInput, with the region the display size). What a touch screen has:
 *   click         → input tap x y
 *   double_click  → input tap x y; input tap x y        (one shell call; `input` starts a process each time)
 *   drag          → input swipe x y toX toY 500          a finger down, moved over 0.5 s, lifted
 *   drag to itself → input swipe x y x y 800             a long press: the finger is held still for 0.8 s
 *   scroll        → input swipe against the scroll, SCROLL_DP density-independent pixels a notch
 *   type          → input text '<text>' (space as %s), \n and \t as the enter and tab keys
 *   key           → input keyevent <code>; a combo → input keycombination <codes> (Android 13 and later)
 *   screenshot    → exec-out screencap -p                PNG bytes on stdout, not through a terminal
 * triple_click, right_click, middle_click, move, mouse_down, mouse_up and mods are refused by name: a touch screen has
 * no hover, no second button and no held modifier. This module never maps them to something that looks close.
 */
import { parseCombo } from './computer-use.js';

export const ADB_VERBS = Object.freeze(['click', 'double_click', 'drag', 'scroll', 'type', 'key', 'wait', 'screenshot']);
/** How long a drag takes, a long press holds and a scroll swipes, in ms; how far one scroll notch moves, in dp. */
export const DRAG_MS = 500;
export const LONG_PRESS_MS = 800;
export const SCROLL_MS = 300;
export const SCROLL_DP = 60;
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };

/**
 * A device serial as `adb devices` prints it: emulator-5554, R58M123ABC, 192.168.1.5:5555,
 * adb-R58M123ABC-x._adb-tls-connect._tcp. Nothing that a shell or adb would read as an option.
 */
export function adbSerial(value) {
    const s = String(value ?? '').trim();
    if (!s)
        return '';
    if (s.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:\-]*$/.test(s))
        fail(`not an adb serial: ${JSON.stringify(s)}`);
    return s;
}

/** The argv that addresses one device: adb -s <serial> … */
export const adbArgs = (serial, ...rest) => [...(serial ? ['-s', adbSerial(serial)] : []), ...rest];

/** One word quoted for the phone's sh: inside single quotes nothing is special but the single quote itself. */
export const shQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** `adb devices` → [{ serial, state }] (state: device, offline, unauthorized, …). */
export function parseDevices(text) {
    return String(text).split(/\r?\n/).slice(1).map(l => l.trim()).filter(Boolean).map(l => {
        const [serial, state] = l.split(/\s+/);
        return { serial, state };
    }).filter(d => d.serial && d.state);
}

/** The one device a session drives: the named serial if it is attached and ready, else the only ready device. */
export function pickDevice(devices, serial = '') {
    const ready = devices.filter(d => d.state === 'device');
    if (serial) {
        const d = devices.find(x => x.serial === serial);
        if (!d)
            fail(`no device ${serial} is attached (adb devices: ${devices.map(x => x.serial).join(', ') || 'none'})`);
        if (d.state !== 'device')
            fail(`device ${serial} is ${d.state}${d.state === 'unauthorized' ? ': accept the USB debugging prompt on the phone' : ''}`);
        return serial;
    }
    if (ready.length === 1)
        return ready[0].serial;
    return fail(ready.length ? `${ready.length} devices are attached (${ready.map(d => d.serial).join(', ')}); name one in the serial setting` : 'no Android device is attached and ready (adb devices); turn on USB debugging or start an emulator');
}

/**
 * `wm size` → { width, height } of the logical display in its natural orientation: the override when one is set
 * ("Override size: 720x1280"), else the physical size ("Physical size: 1080x2400").
 */
export function parseWmSize(text) {
    const grab = re => {
        const m = String(text).match(re);
        return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
    };
    const size = grab(/Override size:\s*(\d+)x(\d+)/) ?? grab(/Physical size:\s*(\d+)x(\d+)/);
    if (!size || !(size.width > 0 && size.height > 0))
        fail(`adb did not say the display size (wm size: ${JSON.stringify(String(text).trim().slice(0, 120))})`);
    return size;
}

/** `wm density` → dots per inch of the logical display (the override when one is set). */
export function parseDensity(text) {
    const m = String(text).match(/Override density:\s*(\d+)/) ?? String(text).match(/Physical density:\s*(\d+)/);
    if (!m || !(Number(m[1]) > 0))
        fail(`adb did not say the display density (wm density: ${JSON.stringify(String(text).trim().slice(0, 120))})`);
    return Number(m[1]);
}

/**
 * The display in the orientation a screenshot shows: `wm size` is the natural (portrait on a phone) size, and
 * `input` takes points in the rotated display, which is the screenshot's orientation.
 */
export function displayFor(size, captured) {
    const landscape = captured.width > captured.height, wide = size.width > size.height;
    return landscape === wide ? { width: size.width, height: size.height } : { width: size.height, height: size.width };
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The PNG `exec-out screencap -p` wrote, or an error that says what came instead. */
export function screencapPng(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    if (b.length < 8 || PNG.some((v, i) => b[i] !== v))
        fail(`screencap sent no PNG (${b.length} bytes${b.length ? `: ${JSON.stringify(new TextDecoder().decode(b.slice(0, 80)))}` : ''})`);
    return b;
}

/** Android KeyEvent codes (android.view.KeyEvent) of the computer-use key names. */
const KEYCODES = {
    enter: 66, tab: 61, escape: 111, backspace: 67, delete: 112, space: 62, up: 19, down: 20, left: 21, right: 22,
    // On a phone `home` is the home button (KEYCODE_HOME), as for ios-wda; the text cursor keys are end, pageup …
    home: 3, back: 4, end: 123, pageup: 92, pagedown: 93, insert: 124,
    '-': 69, '=': 70, '[': 71, ']': 72, '\\': 73, ';': 74, "'": 75, ',': 55, '.': 56, '/': 76, '`': 68,
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 131 + i])),
    ...Object.fromEntries(Array.from({ length: 26 }, (_, i) => [String.fromCharCode(97 + i), 29 + i])),
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i), 7 + i]))
};
const MOD_CODES = { ctrl: 113, shift: 59, alt: 57, super: 117 };
/** The KeyEvent code of one computer-use key name. */
export function keycode(key) {
    const code = KEYCODES[key] ?? MOD_CODES[key];
    if (code === undefined)
        fail(`key ${key}: no Android key code`);
    return code;
}

/**
 * The `input text` commands that type `text`. `input text` types printable ASCII only (the virtual keyboard's
 * character map) and reads %s as a space; so a space is sent as %s, a literal "%s" is split between two calls so it
 * is typed as written, and a newline or tab is its key. Other characters are refused by name: never typed as
 * something close.
 */
export function typeCommands(text) {
    const bad = [...text].find(c => !/[\x20-\x7e\n\t]/.test(c));
    if (bad !== undefined)
        fail(`type: adb input text types printable ASCII only, not ${JSON.stringify(bad)} (U+${bad.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`);
    const out = [];
    for (const part of text.split(/([\n\t])/)) {
        if (part === '\n')
            out.push('input keyevent 66');
        else if (part === '\t')
            out.push('input keyevent 61');
        else if (part)
            for (const chunk of part.split(/(?<=%)(?=s)/))
                out.push(`input text ${shQuote(chunk.replace(/ /g, '%s'))}`);
    }
    return out;
}

const shell = (serial, commands) => adbArgs(serial, 'shell', commands.join('; '));

/** The argv that takes a screenshot (PNG on stdout). exec-out: the bytes do not pass a terminal that mangles \n. */
export const screencapArgs = serial => adbArgs(serial, 'exec-out', 'screencap', '-p');
export const wmSizeArgs = serial => adbArgs(serial, 'shell', 'wm size');
export const wmDensityArgs = serial => adbArgs(serial, 'shell', 'wm density');
export const devicesArgs = () => ['devices'];
/** Safing: lift a finger that a cut-short swipe may leave down (`input motionevent CANCEL`, Android 12 and later). */
export const cancelTouchArgs = (serial, x, y) => shell(serial, [`input motionevent CANCEL ${x} ${y}`]);

/** The argv that prints the screen's view hierarchy as XML (uiautomator; the file /dev/tty is stdout). */
export const uiDumpArgs = serial => adbArgs(serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty');
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = s => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e.toLowerCase()]);
/**
 * uiautomator's view hierarchy → [{ text, desc, id, cls, clickable, scrollable, bounds: { x, y, width, height } }] in
 * display pixels, in document order. A node reads `<node index="0" text="Display" resource-id="android:id/title"
 * class="android.widget.TextView" content-desc="" clickable="false" … bounds="[42,1010][1038,1080]" />`.
 */
export function parseUiNodes(xml) {
    const out = [];
    for (const [, attrs] of String(xml).matchAll(/<node\b([^>]*?)\/?>/g)) {
        const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, unxml(v)]));
        const b = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(a.bounds ?? '');
        if (!b)
            continue;
        const [x1, y1, x2, y2] = b.slice(1).map(Number);
        out.push({ text: a.text ?? '', desc: a['content-desc'] ?? '', id: a['resource-id'] ?? '', cls: a.class ?? '', clickable: a.clickable === 'true', scrollable: a.scrollable === 'true', bounds: { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } });
    }
    return out;
}

/**
 * The adb argv lists for one validated action whose coordinates are in display pixels. `display` is the display size
 * in its current orientation (a scroll with no point scrolls at its centre), `density` its dpi.
 */
export function adbCommands(a, { serial, display, density = 160 }) {
    if (a.mods)
        fail(`${a.verb}: a touch screen holds no modifier keys`);
    const pt = (x, y) => `${Math.round(x)} ${Math.round(y)}`;
    switch (a.verb) {
        case 'click': return [shell(serial, [`input tap ${pt(a.x, a.y)}`])];
        case 'double_click': return [shell(serial, [`input tap ${pt(a.x, a.y)}`, `input tap ${pt(a.x, a.y)}`])];
        case 'drag': {
            const still = a.x === a.toX && a.y === a.toY;
            return [shell(serial, [`input swipe ${pt(a.x, a.y)} ${pt(a.toX, a.toY)} ${still ? LONG_PRESS_MS : DRAG_MS}`])];
        }
        case 'scroll': {
            const x = a.x ?? Math.round(display.width / 2), y = a.y ?? Math.round(display.height / 2);
            const notch = Math.round(SCROLL_DP * density / 160);
            // Scrolling down shows what is below: the finger moves up.
            const clamp = (v, max) => Math.max(1, Math.min(max - 1, v));
            return [shell(serial, [`input swipe ${pt(x, y)} ${pt(clamp(x - a.dx * notch, display.width), clamp(y - a.dy * notch, display.height))} ${SCROLL_MS}`])];
        }
        case 'type': return [shell(serial, typeCommands(a.text))];
        case 'key': {
            const { mods, key } = parseCombo(a.key);
            if (!mods.length)
                return [shell(serial, [`input keyevent ${keycode(key)}`])];
            return [shell(serial, [`input keycombination ${[...mods.map(m => MOD_CODES[m]), keycode(key)].join(' ')}`])];
        }
        default: return fail(`${a.verb} is not done on a touch screen (${ADB_VERBS.join(', ')})`);
    }
}
