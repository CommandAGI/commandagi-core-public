/**
 * A browser tab over the Chrome DevTools Protocol (docs/devices.md, format cdp). Pure: the WebSocket framing CDP
 * rides on, CDP message encoding, picking the tab the person named, turning computer-use input actions into Input.* calls,
 * which methods this driver sends at all, and screencast frame metadata. The host driver
 * (packages/runtime/local-host/drivers/cdp-tab.mjs) holds the socket.
 *
 * Authority splits the methods: observing (screenshots, screencast) takes the connect click; driving (navigate,
 * reload, back, forward, mouse, keys, text) takes arming, like OS input. Back and forward are the tab's own history
 * (Page.getNavigationHistory, then Page.navigateToHistoryEntry), never script. This driver sends nothing else
 * (Runtime.evaluate, file access, downloads).
 */
import { validateAction, parseCombo, parseMods, INPUT_VERBS, MAX_TEXT } from './computer-use.js';
export const OBSERVE_METHODS = Object.freeze(['Page.captureScreenshot', 'Page.startScreencast', 'Page.stopScreencast', 'Page.getFrameTree', 'Accessibility.getFullAXTree', 'DOM.getContentQuads']);
export const DRIVE_METHODS = Object.freeze(['Page.navigate', 'Page.reload', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry', 'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'DOM.focus']);
/**
 * The history entry one step back (-1) or forward (+1) from Page.getNavigationHistory's `{ currentIndex, entries }`,
 * or a refusal when there is none (then the driver navigates nothing). → entryId
 */
export function historyEntry(history, delta) {
    const i = history?.currentIndex, entries = history?.entries;
    if (!Number.isInteger(i) || !Array.isArray(entries))
        fail('the tab did not report its history', 502);
    const e = entries[i + delta];
    if (!e || !Number.isInteger(e.id))
        fail(delta < 0 ? 'the tab has no earlier page to go back to' : 'the tab has no later page to go forward to', 409);
    return e.id;
}
/**
 * A still (a screenshot) kept as run evidence: the file name under `runs/<run>/evidence/` and the evidence record
 * the stream gets. The time is the capture's; the name says which unit and channel took it.
 */
export function screenshotEvidence({ uid, channel, t, format = 'jpeg', width, height }) {
    const safe = v => String(v ?? '').replace(/[^\w.-]+/g, '-');
    const ext = format === 'png' ? 'png' : 'jpg', when = new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.(\d+)Z$/, '$1Z');
    const name = `${safe(uid)}.${safe(channel)}-${when}.${ext}`;
    return { name, record: { src: 'device', kind: 'evidence', what: 'screenshot', file: `evidence/${name}`, mime: ext === 'png' ? 'image/png' : 'image/jpeg', ...(width > 0 && height > 0 ? { width, height } : {}) } };
}
export const SCREENCAST = Object.freeze({ format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 });
const fail = (message, status = 422) => { throw Object.assign(Error(message), { status }); };
// ─── WebSocket framing (RFC 6455), as much as CDP needs: text, close, ping/pong; clients mask ──────────────────
/** One frame. `mask` (4 bytes) is required from a client and absent from a server. */
export function encodeWsFrame(payload, { opcode = 1, mask = null } = {}) {
    const data = typeof payload === 'string' ? new TextEncoder().encode(payload) : new Uint8Array(payload ?? []);
    const n = data.length, ext = n < 126 ? 0 : n < 65536 ? 2 : 8;
    const out = new Uint8Array(2 + ext + (mask ? 4 : 0) + n);
    out[0] = 0x80 | opcode;
    out[1] = (mask ? 0x80 : 0) | (ext === 0 ? n : ext === 2 ? 126 : 127);
    if (ext === 2) {
        out[2] = n >> 8;
        out[3] = n & 0xff;
    }
    else if (ext === 8) {
        let v = n;
        for (let i = 9; i >= 2; i--) {
            out[i] = v % 256;
            v = Math.floor(v / 256);
        }
    }
    let at = 2 + ext;
    if (mask) {
        out.set(mask, at);
        at += 4;
    }
    for (let i = 0; i < n; i++)
        out[at + i] = mask ? data[i] ^ mask[i & 3] : data[i];
    return out;
}
/** Every complete frame at the front of `buf`, unmasked: { frames: [{ fin, opcode, payload }], rest }. */
export function decodeWsFrames(buf) {
    const frames = [];
    let at = 0;
    for (;;) {
        if (buf.length - at < 2)
            break;
        const b0 = buf[at], b1 = buf[at + 1], masked = !!(b1 & 0x80);
        let n = b1 & 0x7f, head = 2;
        if (n === 126) {
            if (buf.length - at < 4)
                break;
            n = (buf[at + 2] << 8) | buf[at + 3];
            head = 4;
        }
        else if (n === 127) {
            if (buf.length - at < 10)
                break;
            n = 0;
            for (let i = 2; i < 10; i++)
                n = n * 256 + buf[at + i];
            head = 10;
        }
        const maskAt = at + head, start = maskAt + (masked ? 4 : 0);
        if (buf.length < start + n)
            break;
        const payload = buf.slice(start, start + n);
        if (masked)
            for (let i = 0; i < n; i++)
                payload[i] ^= buf[maskAt + (i & 3)];
        frames.push({ fin: !!(b0 & 0x80), opcode: b0 & 0x0f, payload });
        at = start + n;
    }
    return { frames, rest: buf.slice(at) };
}
// ─── CDP messages ───────────────────────────────────────────────────────────────────────────────────────────────
export const encodeCall = (id, method, params = {}) => JSON.stringify({ id, method, params });
/** A message from the browser: { type: 'reply', id, result | error } or { type: 'event', method, params, sessionId? }. */
export function decodeMessage(text) {
    let m;
    try {
        m = JSON.parse(text);
    }
    catch {
        return { type: 'invalid', text: String(text).slice(0, 200) };
    }
    if (Number.isInteger(m?.id))
        return m.error ? { type: 'reply', id: m.id, error: { code: m.error.code, message: String(m.error.message ?? 'error') } } : { type: 'reply', id: m.id, result: m.result ?? {} };
    if (typeof m?.method === 'string')
        return { type: 'event', method: m.method, params: m.params ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) };
    return { type: 'invalid', text: String(text).slice(0, 200) };
}
/** Pages a person can pick from /json/list: { id, title, url, path } where path is the socket's path on that port. */
export function listPages(targets) {
    return (Array.isArray(targets) ? targets : []).filter(t => t?.type === 'page' && typeof t.webSocketDebuggerUrl === 'string').map(t => ({ id: String(t.id), title: String(t.title ?? ''), url: String(t.url ?? ''), path: new URL(t.webSocketDebuggerUrl).pathname }));
}
const describe = pages => pages.map(p => `${p.id} · ${p.title || '(untitled)'} · ${p.url}`).join('\n');
/**
 * The one tab the person named: an exact target id, else the only page whose title or url contains `query`.
 * Refuses no query, no match or several matches, with the list, so that the person picks. Nothing guesses.
 */
export function pickTab(pages, query) {
    const q = String(query ?? '').trim();
    if (!pages.length)
        fail('the browser lists no tabs; open one first');
    if (!q)
        fail(`pick a tab (its id, or part of its title or address):\n${describe(pages)}`);
    const exact = pages.find(p => p.id === q);
    if (exact)
        return exact;
    const hits = pages.filter(p => p.title.toLowerCase().includes(q.toLowerCase()) || p.url.toLowerCase().includes(q.toLowerCase()));
    if (hits.length === 1)
        return hits[0];
    fail(hits.length ? `${hits.length} tabs match ${JSON.stringify(q)}; pick one by id:\n${describe(hits)}` : `no tab matches ${JSON.stringify(q)}:\n${describe(pages)}`);
}
/** CDP only on this computer: a remote browser is later work, not a typo away. */
export function checkHost(host) {
    const h = String(host ?? '127.0.0.1');
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h))
        fail(`CDP connects to a browser on this computer only (127.0.0.1), not ${h}`);
    return h === 'localhost' ? '127.0.0.1' : h;
}
// ─── computer-use input → Input.* ─────────────────────────────────────────────────────────────────────────────────────
const MOD_BIT = { alt: 1, ctrl: 2, super: 4, shift: 8 };
const NAMED = { enter: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39], home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34], insert: ['Insert', 'Insert', 45], ctrl: ['Control', 'ControlLeft', 17], shift: ['Shift', 'ShiftLeft', 16], alt: ['Alt', 'AltLeft', 18], super: ['Meta', 'MetaLeft', 91] };
for (let i = 1; i <= 12; i++)
    NAMED[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];
const PUNCT = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192] };
/** { key, code, windowsVirtualKeyCode, text? } for a canonical key name (computer-use parseCombo). */
export function cdpKey(k) {
    if (NAMED[k]) {
        const [key, code, vk, text] = NAMED[k];
        return { key, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) };
    }
    if (/^[a-z]$/.test(k))
        return { key: k, code: `Key${k.toUpperCase()}`, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), text: k };
    if (/^[0-9]$/.test(k))
        return { key: k, code: `Digit${k}`, windowsVirtualKeyCode: k.charCodeAt(0), text: k };
    if (PUNCT[k])
        return { key: k, code: PUNCT[k][0], windowsVirtualKeyCode: PUNCT[k][1], text: k };
    return fail(`no CDP key for ${k}`);
}
const DRAG_STEPS = 12;
/** Which button a click verb presses and how many times (computer-use.js). */
const CLICK_VERBS = { click: ['left', 1], double_click: ['left', 2], triple_click: ['left', 3], right_click: ['right', 1], middle_click: ['middle', 1] };
/** The Input.* calls ({ method, params }) for one computer-use input action, in tab viewport CSS pixels. */
export function inputCalls(record) {
    const a = validateAction(record, { verbs: INPUT_VERBS });
    const modifiers = parseMods(a.mods).reduce((m, k) => m | MOD_BIT[k], 0);
    const mouse = (type, x, y, extra = {}) => ({ method: 'Input.dispatchMouseEvent', params: { type, x, y, ...(modifiers ? { modifiers } : {}), ...extra } });
    if (CLICK_VERBS[a.verb]) {
        const [button, count] = CLICK_VERBS[a.verb];
        return [mouse('mouseMoved', a.x, a.y), ...Array.from({ length: count }, (_, i) => [mouse('mousePressed', a.x, a.y, { button, clickCount: i + 1 }), mouse('mouseReleased', a.x, a.y, { button, clickCount: i + 1 })]).flat()];
    }
    switch (a.verb) {
        case 'type': return [{ method: 'Input.insertText', params: { text: a.text } }];
        case 'key': {
            const { mods, key } = parseCombo(a.key), keyMods = mods.reduce((m, k) => m | MOD_BIT[k], 0), p = cdpKey(key);
            // A bare printable key is text: a raw key event without the platform's keycode would not produce it.
            if (!keyMods && p.text && p.text.length === 1 && key !== 'space' && key !== 'enter')
                return [{ method: 'Input.insertText', params: { text: p.text } }];
            // Text only where it is certain: no modifiers, or shift on a letter. Shifted punctuation depends on layout.
            const { text, ...rest } = p, upper = keyMods === MOD_BIT.shift && /^[a-z]$/.test(key);
            const typed = !keyMods ? text : upper ? key.toUpperCase() : undefined;
            if (upper)
                rest.key = key.toUpperCase();
            return [{ method: 'Input.dispatchKeyEvent', params: { type: typed ? 'keyDown' : 'rawKeyDown', modifiers: keyMods, ...rest, ...(typed ? { text: typed } : {}) } }, { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', modifiers: keyMods, ...rest } }];
        }
        case 'move': return [mouse('mouseMoved', a.x, a.y)];
        case 'scroll': {
            if (a.x === undefined)
                fail('scroll in a tab needs x and y (where the wheel turns)');
            return [mouse('mouseWheel', a.x, a.y, { deltaX: a.dx * 100, deltaY: a.dy * 100 })];
        }
        case 'drag': {
            const pts = Array.from({ length: DRAG_STEPS }, (_, i) => [Math.round(a.x + (a.toX - a.x) * (i + 1) / DRAG_STEPS), Math.round(a.y + (a.toY - a.y) * (i + 1) / DRAG_STEPS)]);
            return [mouse('mouseMoved', a.x, a.y), mouse('mousePressed', a.x, a.y, { button: 'left', clickCount: 1 }), ...pts.map(([x, y]) => mouse('mouseMoved', x, y, { button: 'left', buttons: 1 })), mouse('mouseReleased', a.toX, a.toY, { button: 'left', clickCount: 1 })];
        }
    }
}
/** The driver navigates only to http(s) addresses (no javascript:, file:, chrome:, data:). */
export function checkUrl(url) {
    let u;
    try {
        u = new URL(String(url));
    }
    catch {
        fail(`not an address: ${JSON.stringify(url)}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
        fail(`only http and https addresses are navigated to, not ${u.protocol}`);
    return u.href;
}
/**
 * What a record the page sent asks for:
 *   { verb: 'arm' | 'disarm' }                               → { kind: 'arm' | 'disarm' }
 *   { verb: an input verb of computer-use.js, ... }       → { kind: 'drive', calls }
 *   { verb: 'navigate', url } | { verb: 'reload' }           → { kind: 'drive', calls }
 *   { verb: 'back' | 'forward' }                             → { kind: 'history', delta: -1 | 1 } (read, then navigate)
 *   { verb: 'screenshot' } | { verb: 'screencast', on }      → { kind: 'observe', calls }
 *   { method, params }                                       → by method, only the methods listed above
 */
export function cdpRequest(record) {
    if (!record || typeof record !== 'object')
        fail('a CDP request is an object');
    if (record.verb === 'observe') return { kind: 'tree' };
    if (['press', 'set_text'].includes(record.verb) || (record.verb === 'click' && record.element !== undefined)) return { kind: 'element', action: validateAction(record) };
    if (record.verb === 'arm' || record.verb === 'disarm')
        return { kind: record.verb };
    if (record.verb === 'navigate')
        return { kind: 'drive', calls: [{ method: 'Page.navigate', params: { url: checkUrl(record.url) } }] };
    if (record.verb === 'reload')
        return { kind: 'drive', calls: [{ method: 'Page.reload', params: {} }] };
    if (record.verb === 'back' || record.verb === 'forward')
        return { kind: 'history', delta: record.verb === 'back' ? -1 : 1 };
    if (record.verb === 'screenshot')
        return { kind: 'observe', calls: [{ method: 'Page.captureScreenshot', params: { format: 'jpeg', quality: 80 } }] };
    if (record.verb === 'screencast')
        return { kind: 'observe', calls: [record.on === false ? { method: 'Page.stopScreencast', params: {} } : { method: 'Page.startScreencast', params: { ...SCREENCAST } }] };
    if (record.verb !== undefined)
        return { kind: 'drive', calls: inputCalls(record) };
    const { method, params = {} } = record;
    if (OBSERVE_METHODS.includes(method))
        return { kind: 'observe', calls: [{ method, params }] };
    if (!DRIVE_METHODS.includes(method))
        fail(`${JSON.stringify(method)} is not sent by this driver (${[...OBSERVE_METHODS, ...DRIVE_METHODS].join(', ')})`);
    if (method === 'Page.navigate')
        return { kind: 'drive', calls: [{ method, params: { ...params, url: checkUrl(params.url) } }] };
    if (method === 'Input.insertText' && (typeof params.text !== 'string' || [...params.text].length > MAX_TEXT))
        fail(`Input.insertText takes text of at most ${MAX_TEXT} characters`);
    return { kind: 'drive', calls: [{ method, params }] };
}
/**
 * A reply as a record: results that carry bulk data (a screenshot) keep its size, not the bytes; the image goes to
 * the page as a frame.
 */
export function replyRecord(reply) {
    if (reply.error)
        return { src: 'device', kind: 'reply', id: reply.id, error: reply.error };
    const { data, ...rest } = reply.result ?? {};
    return { src: 'device', kind: 'reply', id: reply.id, result: typeof data === 'string' ? { ...rest, bytes: Math.floor(data.length * 3 / 4) } : rest };
}
/**
 * Page.screencastFrame params → the frame event the host bridge forwards: { type: 'frame', format, data, width, height,
 * t, ack }. Both readers of a tab's screencast (the cdp-tab driver, the cdp-screencast capture source) read frames here
 * and send `screencastAck(frame)`, which lets the tab send the next one.
 */
export function screencastFrame(params) {
    const m = params?.metadata ?? {};
    if (typeof params?.data !== 'string' || !Number.isInteger(params.sessionId))
        return null;
    return { type: 'frame', format: 'jpeg', data: params.data, width: Math.round(m.deviceWidth ?? 0), height: Math.round(m.deviceHeight ?? 0), ...(Number.isFinite(m.timestamp) ? { t: new Date(m.timestamp * 1000).toISOString() } : {}), ack: params.sessionId };
}
/** The call that acknowledges a screencast frame: [method, params]. It is flow control, not a command: never recorded. */
export const screencastAck = frame => ['Page.screencastFrameAck', { sessionId: frame.ack }];
