/**
 * An iPhone or iPad driven through WebDriverAgent (WDA), the XCUITest runner that serves HTTP on the phone (port 8100,
 * forwarded to this computer over USB by go-ios: docs/ios-control.md). Pure: it turns one computer-use action
 * (./computer-use.js) into the WDA requests that do it, and reads WDA's answers. It sends nothing;
 * packages/runtime/local-host/drivers/ios-wda.mjs does.
 *
 * The action's coordinates are already in WDA's units: points of the window (./screen-frames.js toInput, with the
 * region the window size in points). What a touch screen has, and what it does not:
 *   click         → POST /session/:id/wda/tap                     { x, y }
 *   double_click  → POST /session/:id/wda/doubleTap               { x, y }
 *   drag          → POST /session/:id/wda/dragfromtoforduration   { fromX, fromY, toX, toY, duration }
 *   scroll        → the same drag: a finger moves against the scroll, SCROLL_POINTS a notch
 *   type          → POST /session/:id/wda/keys                    { value: [text] }
 *   key home      → POST /session/:id/wda/pressButton             { name: 'home' }
 *   key enter, tab, backspace → typed as \n, \t, \b
 * triple_click, right_click, middle_click, move, mods and every other key are refused by name: a touch screen has no
 * hover, no second button and no modifier keys, and this module never maps them to something that looks close.
 */
import { parseCombo } from './computer-use.js';

export const WDA_VERBS = Object.freeze(['click', 'double_click', 'drag', 'scroll', 'type', 'key', 'wait', 'screenshot']);
export const DEFAULT_ADDRESS = 'http://127.0.0.1:8100';
/** How far one scroll notch moves the finger, in points; and how long a drag takes, in seconds. */
export const SCROLL_POINTS = 60;
export const DRAG_SECONDS = 0.5;
const KEY_TEXT = { enter: '\n', tab: '\t', backspace: '\b' };
const BUTTONS = { home: 'home' };
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };

/** The WDA address a config names: http(s), host and port only. */
export function wdaAddress(config = {}) {
    const raw = String(config.address || DEFAULT_ADDRESS).trim();
    let u;
    try {
        u = new URL(raw);
    }
    catch {
        fail(`not an address: ${JSON.stringify(raw)}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
        fail(`WebDriverAgent is reached over http(s), not ${u.protocol}`);
    return `${u.protocol}//${u.host}`;
}

/** WDA's MJPEG server: port 9100 on the phone (`ios forward 9100 9100`); on a simulator it listens on this Mac. */
export const DEFAULT_MJPEG_ADDRESS = 'http://127.0.0.1:9100';
/** The MJPEG address a config names (`mjpeg`), http(s), host and port only. */
export const wdaMjpegAddress = (config = {}) => wdaAddress({ address: config.mjpeg || DEFAULT_MJPEG_ADDRESS });

/**
 * A reader of WDA's MJPEG body (FBMjpegServer.m): after its HTTP/1.0 header, each frame is
 * `--BoundaryString\r\nContent-type: image/jpeg\r\nContent-Length: <n>\r\n\r\n` + n bytes of JPEG + `\r\n\r\n`.
 * The declared boundary (`boundary=--BoundaryString`) does not match the delimiter by RFC 2046, so the reader goes by
 * each part's Content-Length, not the boundary. push(chunk) → the whole JPEGs it completes. A part with no length, or
 * one that is not a JPEG, throws: the stream is not WDA's.
 */
export function readMjpegParts({ max = 32 << 20 } = {}) {
    let buf = new Uint8Array(0);
    const dec = new TextDecoder('latin1');
    const headEnd = b => { for (let i = 0; i + 3 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i; return -1; };
    return {
        push(chunk) {
            const c = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            const next = new Uint8Array(buf.length + c.length);
            next.set(buf, 0);
            next.set(c, buf.length);
            buf = next;
            const out = [];
            for (;;) {
                // Skip the blank lines between parts.
                let i = 0;
                while (i < buf.length && (buf[i] === 13 || buf[i] === 10))
                    i++;
                buf = buf.subarray(i);
                const end = headEnd(buf);
                if (end < 0) {
                    if (buf.length > 4096)
                        fail('MJPEG part header longer than 4 KiB: not WebDriverAgent\'s stream');
                    break;
                }
                const head = dec.decode(buf.subarray(0, end));
                const m = /^content-length:\s*(\d+)\s*$/im.exec(head);
                if (!m)
                    fail(`MJPEG part without Content-Length: ${JSON.stringify(head.slice(0, 120))}`);
                const n = Number(m[1]);
                if (!n || n > max)
                    fail(`MJPEG part of ${n} bytes`);
                if (buf.length < end + 4 + n)
                    break;
                const jpeg = buf.slice(end + 4, end + 4 + n);
                if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8)
                    fail('MJPEG part is not a JPEG');
                out.push(jpeg);
                buf = buf.subarray(end + 4 + n);
            }
            return out;
        }
    };
}

/** The request that opens a WDA session. */
export const sessionRequest = () => ({ method: 'POST', path: '/session', body: { capabilities: { alwaysMatch: {} } } });

/** The session id in WDA's answer to POST /session (W3C `value.sessionId`, or the older top-level `sessionId`). */
export function sessionIdOf(json) {
    const id = json?.value?.sessionId ?? json?.sessionId;
    if (typeof id !== 'string' || !id)
        fail('WebDriverAgent opened no session (no sessionId in its answer)');
    return id;
}

/** GET /window/size → { width, height } in points. */
export function windowSizeOf(json) {
    const v = json?.value ?? {};
    if (!(v.width > 0 && v.height > 0))
        fail('WebDriverAgent did not say the window size');
    return { width: Math.round(v.width), height: Math.round(v.height) };
}

/** GET /screenshot → the PNG's base64. */
export function screenshotOf(json) {
    const v = json?.value;
    if (typeof v !== 'string' || !v)
        fail('WebDriverAgent sent no screenshot');
    return v;
}

/** An error WDA answered with (`value.error`, `value.message`), or null. */
export const wdaError = json => json?.value && typeof json.value === 'object' && typeof json.value.error === 'string' ? `${json.value.error}: ${json.value.message ?? ''}`.trim() : null;

/**
 * The WDA requests ({ method, path, body }) for one validated action whose coordinates are in points. `window` is
 * the window size in points (a scroll with no point scrolls at its centre).
 */
export function wdaRequests(a, { session, window }) {
    if (!session)
        fail('no WebDriverAgent session');
    const at = p => `/session/${encodeURIComponent(session)}${p}`;
    if (a.mods)
        fail(`${a.verb}: a touch screen holds no modifier keys`);
    switch (a.verb) {
        case 'click': return [{ method: 'POST', path: at('/wda/tap'), body: { x: a.x, y: a.y } }];
        case 'double_click': return [{ method: 'POST', path: at('/wda/doubleTap'), body: { x: a.x, y: a.y } }];
        case 'drag': return [{ method: 'POST', path: at('/wda/dragfromtoforduration'), body: { fromX: a.x, fromY: a.y, toX: a.toX, toY: a.toY, duration: DRAG_SECONDS } }];
        case 'scroll': {
            const x = a.x ?? Math.round(window.width / 2), y = a.y ?? Math.round(window.height / 2);
            // Scrolling down shows what is below: the finger moves up.
            const clamp = (v, max) => Math.max(1, Math.min(max - 1, v));
            const toX = clamp(x - a.dx * SCROLL_POINTS, window.width), toY = clamp(y - a.dy * SCROLL_POINTS, window.height);
            return [{ method: 'POST', path: at('/wda/dragfromtoforduration'), body: { fromX: x, fromY: y, toX, toY, duration: DRAG_SECONDS } }];
        }
        case 'type': return [{ method: 'POST', path: at('/wda/keys'), body: { value: [a.text] } }];
        case 'key': {
            const { mods, key } = parseCombo(a.key);
            if (mods.length)
                fail(`key ${a.key}: a phone takes no key combos`);
            if (BUTTONS[key])
                return [{ method: 'POST', path: at('/wda/pressButton'), body: { name: BUTTONS[key] } }];
            if (KEY_TEXT[key])
                return [{ method: 'POST', path: at('/wda/keys'), body: { value: [KEY_TEXT[key]] } }];
            return fail(`key ${a.key}: a phone takes home, enter, tab and backspace; type text with type`);
        }
        default: return fail(`${a.verb} is not done on a touch screen (${WDA_VERBS.join(', ')})`);
    }
}
