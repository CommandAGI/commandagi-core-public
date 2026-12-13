/**
 * Host drivers `cdp-tab` and `cdp-screencast`: one tab of a Chrome the person started with
 * --remote-debugging-port, over the Chrome DevTools Protocol (docs/devices.md, format cdp).
 *
 *   records channel (format cdp, duplex): commands { method, params }, replies { id, result | error }, state
 *     { status, url?, title? }. Screenshots and screencast frames go to the page as frames (onFrame), not records.
 *   video channel (format video, transport cdp): the tab's screencast only, as frames the page draws and records.
 *
 * Observing (screenshot, screencast) needs the connect click. Driving (navigate, reload, back, forward, mouse, keys,
 * text) needs arming, like OS input (./arming.mjs). The driver records each call as a command before it sends it. A
 * screenshot is a still frame (`still: true`): whoever records the stream keeps it as run evidence.
 * The driver reaches only 127.0.0.1. The person picks the tab (pickTab refuses to guess). The driver uses Node's
 * WebSocket when present, else the minimal client below.
 */
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { encodeWsFrame, decodeWsFrames, encodeCall, decodeMessage, listPages, pickTab, checkHost, cdpRequest, replyRecord, screencastFrame, screencastAck, historyEntry, SCREENCAST } from '../../../domain/world/protocols/cdp.js';
import { inputCalls } from '../../../domain/world/protocols/cdp.js';
import { computerExpectationMisses } from '../../../domain/world/protocols/computer-use.js';
import { elementLine } from '../../../domain/world/protocols/accessibility.js';
import { createArming } from './arming.mjs';
const CALL_TIMEOUT_MS = 15000;
/**
 * A minimal WebSocket client (text messages, ping/pong, close) over an HTTP upgrade, with the browser API's shape
 * (addEventListener open | message | close | error, send, close, readyState). For runtimes without a global one.
 */
export class MiniWebSocket {
    constructor(url) {
        this.readyState = 0;
        this.listeners = { open: [], message: [], close: [], error: [] };
        const u = new URL(url), key = randomBytes(16).toString('base64');
        const req = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key } });
        req.on('upgrade', (res, socket, head) => {
            const expect = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
            if (res.headers['sec-websocket-accept'] !== expect) {
                socket.destroy();
                return this.fail('bad WebSocket handshake');
            }
            this.socket = socket;
            this.readyState = 1;
            let buf = new Uint8Array(head), parts = [];
            socket.on('data', chunk => {
                const all = new Uint8Array(buf.length + chunk.length);
                all.set(buf);
                all.set(chunk, buf.length);
                const { frames, rest } = decodeWsFrames(all);
                buf = rest;
                for (const f of frames) {
                    if (f.opcode === 9)
                        this.write(f.payload, 10);
                    else if (f.opcode === 8) {
                        if (this.readyState === 1)
                            this.write(f.payload.slice(0, 2), 8);
                        socket.end();
                    }
                    else if (f.opcode === 1 || f.opcode === 0) {
                        parts.push(f.payload);
                        if (f.fin) {
                            const data = new TextDecoder().decode(Buffer.concat(parts));
                            parts = [];
                            this.emit('message', { data });
                        }
                    }
                }
            });
            socket.on('close', () => { this.readyState = 3; this.emit('close', {}); });
            socket.on('error', e => this.emit('error', { message: e.message }));
            this.emit('open', {});
        });
        req.on('response', res => { res.resume(); this.fail(`WebSocket refused: HTTP ${res.statusCode}`); });
        req.on('error', e => this.fail(e.message));
        req.end();
    }
    fail(message) { this.readyState = 3; this.emit('error', { message }); this.emit('close', {}); }
    emit(type, ev) { for (const f of this.listeners[type] ?? [])
        f(ev); }
    addEventListener(type, f) { this.listeners[type]?.push(f); }
    write(payload, opcode) { this.socket?.write(encodeWsFrame(payload, { opcode, mask: randomBytes(4) })); }
    send(text) { if (this.readyState !== 1)
        throw Error('WebSocket is not open'); this.write(text, 1); }
    close() { if (this.readyState === 1) {
        this.readyState = 2;
        this.write(new Uint8Array([0x03, 0xe8]), 8);
        setTimeout(() => this.socket?.destroy(), 1000).unref?.();
    } }
}
const portOf = config => {
    const port = Number(config?.port ?? 9222);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw Object.assign(Error(`invalid port ${config?.port}`), { status: 422 });
    return port;
};
export function createCdpTab({ fetch: get = globalThis.fetch, WebSocket: WS = globalThis.WebSocket ?? MiniWebSocket, now = Date.now, idleMs } = {}) {
    async function pages(config = {}) {
        const host = checkHost(config.host), port = portOf(config);
        let targets;
        try {
            const r = await get(`http://${host}:${port}/json/list`);
            if (!r.ok)
                throw Error(`HTTP ${r.status}`);
            targets = await r.json();
        }
        catch (e) {
            throw Error(`no browser with remote debugging at ${host}:${port} (${e.message}). Start Chrome yourself with --remote-debugging-port=${port} and its own --user-data-dir`);
        }
        return { host, port, pages: listPages(targets) };
    }
    return {
        /** Choices for a connection field: the tabs the person can pick from. */
        async choices({ key, config }) {
            if (key !== 'tab')
                return [];
            return (await pages(config)).pages.map(p => ({ value: p.id, label: `${p.title || '(untitled)'} · ${p.url}` }));
        },
        async open({ channel, unit, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, onFrame = () => { } }) {
            const { host, port, pages: list } = await pages(config);
            const tab = pickTab(list, config.tab);
            const records = channel?.medium === 'records';
            const put = r => { if (records)
                onRecord(r); };
            const ws = new WS(`ws://${host}:${port}${tab.path}`);
            await new Promise((resolve, reject) => {
                ws.addEventListener('open', () => resolve());
                ws.addEventListener('error', e => reject(Error(`cannot attach to tab ${tab.id}: ${e?.message ?? 'WebSocket error'}`)));
            });
            let nextId = 1, closing = false, url = tab.url, casting = false, table = null;
            const pending = new Map();
            const gate = createArming({ unitKey: unit?.key ?? unit?.uid, onRecord: put, onStatus, now, idleMs, record: records, label: 'tab input' });
            ws.addEventListener('message', ev => {
                const m = decodeMessage(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
                if (m.type === 'reply') {
                    const p = pending.get(m.id);
                    if (!p)
                        return;
                    pending.delete(m.id);
                    clearTimeout(p.timer);
                    if (p.recorded)
                        put(replyRecord(m));
                    if (m.error)
                        p.reject(Object.assign(Error(`${p.method}: ${m.error.message}`), { status: 502 }));
                    else
                        p.resolve(m.result);
                }
                else if (m.type === 'event' && m.method === 'Page.screencastFrame') {
                    const frame = screencastFrame(m.params);
                    if (!frame)
                        return;
                    const { ack, ...rest } = frame;
                    if (ws.readyState === 1)
                        ws.send(encodeCall(nextId++, ...screencastAck(frame)));
                    onFrame(rest);
                }
                else if (m.type === 'event' && m.method === 'Page.frameNavigated' && !m.params?.frame?.parentId) {
                    url = String(m.params?.frame?.url ?? url);
                    put({ src: 'device', kind: 'state', status: 'connected', url });
                }
                else if (m.type === 'event' && m.method === 'Inspector.detached') {
                    onLog(`! tab detached: ${m.params?.reason ?? 'unknown reason'}`);
                }
            });
            ws.addEventListener('close', () => {
                gate.close();
                for (const p of pending.values()) {
                    clearTimeout(p.timer);
                    p.reject(Error(`${p.method}: tab connection closed; result unknown`));
                }
                pending.clear();
                if (!closing) {
                    put({ src: 'device', kind: 'state', status: 'unknown' });
                    onLog('! tab connection lost; tab state unknown');
                    onStatus('disconnected · state unknown', false);
                }
            });
            /** One CDP call, sent once. A recorded call writes the command before it sends and the reply when it comes. */
            function call(method, params = {}, { recorded = true } = {}) {
                if (ws.readyState !== 1)
                    return Promise.reject(Error('tab connection is closed'));
                const id = nextId++;
                if (recorded)
                    put({ src: 'operator', kind: 'command', method, params });
                return new Promise((resolve, reject) => {
                    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method}: no reply in ${CALL_TIMEOUT_MS / 1000} s; result unknown`)); }, CALL_TIMEOUT_MS);
                    timer.unref?.();
                    pending.set(id, { method, resolve, reject, recorded, timer });
                    ws.send(encodeCall(id, method, params));
                });
            }
            await call('Page.enable', {}, { recorded: false });
            put({ src: 'device', kind: 'state', status: 'connected', url, title: tab.title });
            onLog(`attached to tab ${tab.id} · ${tab.title || '(untitled)'} · ${tab.url}${records ? ' · input disarmed' : ''}`);
            if (!records) {
                await call('Page.startScreencast', { ...SCREENCAST }, { recorded: false });
                casting = true;
            }
            async function observe(calls) {
                const out = [];
                for (const c of calls) {
                    const result = await call(c.method, c.params);
                    if (c.method === 'Page.captureScreenshot' && typeof result?.data === 'string')
                        onFrame({ type: 'frame', format: c.params.format ?? 'png', data: result.data, still: true, t: new Date(now()).toISOString() });
                    if (c.method === 'Page.startScreencast')
                        casting = true;
                    if (c.method === 'Page.stopScreencast')
                        casting = false;
                    out.push(c.method);
                }
                return { status: 'sent', calls: out };
            }
            async function browserTable() {
                const [{ frameTree }, { nodes = [] }] = await Promise.all([call('Page.getFrameTree'), call('Accessibility.getFullAXTree')]);
                url = frameTree?.frame?.url ?? url;
                const elements = [];
                for (const node of nodes.filter(n => !n.ignored && n.backendDOMNodeId).slice(0, 400)) {
                    const role = node.role?.value ?? '', name = String(node.name?.value ?? '').slice(0, 200), value = String(node.value?.value ?? '').slice(0, 500);
                    if (!name && !value && !['textbox', 'searchbox'].includes(role)) continue;
                    const properties = Object.fromEntries((node.properties ?? []).map(p => [p.name, p.value?.value]));
                    const actions = properties.disabled ? [] : ['textbox', 'searchbox'].includes(role) && !properties.readonly ? ['set_text'] : ['button', 'link', 'checkbox', 'radio', 'menuitem', 'tab'].includes(role) ? ['press'] : [];
                    let rect;
                    if (actions.length) {
                        const { quads = [] } = await call('DOM.getContentQuads', { backendNodeId: node.backendDOMNodeId }).catch(() => ({}));
                        const q = quads[0];
                        if (q?.length === 8) {
                            const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
                            rect = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
                        }
                    }
                    elements.push({ id: `e-${node.backendDOMNodeId}`, backendNodeId: node.backendDOMNodeId, role, name, value, actions: rect?.width > 0 && rect?.height > 0 ? actions : [], ...(rect ? { rect } : {}) });
                }
                const root = nodes.find(n => n.role?.value === 'RootWebArea');
                // A background tab retains descendant focus; only root focus identifies the active page.
                const active = root?.properties?.some(p => p.name === 'focused' && p.value?.value === true) === true;
                const basis = 'f-' + createHash('sha256').update(JSON.stringify({ url, active, elements })).digest('hex').slice(0, 8);
                const title = root?.name?.value ?? tab.title;
                const text = elements.map(e => [e.name, e.value].filter(Boolean).join(' ')).join('\n');
                table = { status: 'observed', active, title, focused: title, url, basis, elements, text, outline: `URL: ${url}\n${elements.map(elementLine).join('\n')}` };
                return table;
            }
            async function browserElement(record, action) {
                if (!table) throw Object.assign(Error('observe the browser before using an element id'), { status: 409 });
                const prior = table, target = prior.elements.find(e => e.id === action.element);
                const verb = action.verb === 'click' ? 'press' : action.verb;
                if (!target?.actions.includes(verb)) throw Object.assign(Error('the browser element does not take this action'), { status: 422 });
                const current = await browserTable();
                if ((record.basis && record.basis !== prior.basis) || prior.basis !== current.basis) throw Object.assign(Error('stale browser observation; nothing sent'), { stale: true, status: 409 });
                if (verb === 'set_text') {
                    await call('DOM.focus', { backendNodeId: target.backendNodeId });
                    for (const c of inputCalls({ verb: 'key', key: 'ctrl+a' })) await call(c.method, c.params);
                    // Input.insertText accepts the empty string, but selecting then Backspace is what clears a field.
                    for (const c of inputCalls(action.text ? { verb: 'type', text: action.text } : { verb: 'key', key: 'backspace' })) await call(c.method, c.params);
                } else {
                    for (const c of inputCalls({ verb: 'click', x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 })) await call(c.method, c.params);
                }
                const seen = await browserTable();
                const changed = prior.basis !== seen.basis;
                const missed = record.expect ? computerExpectationMisses(record.expect, seen, changed) : [];
                return { status: 'sent', ok: missed.length === 0, changed, basis: seen.basis, seen, ...(record.expect ? { expectation: { ok: missed.length === 0, missed } } : {}) };
            }
            return {
                get status() { return records ? gate.status : 'live'; },
                get busy() { return gate.busy; },
                tab: { id: tab.id, title: tab.title, url: tab.url },
                async send(record) {
                    if (!records)
                        throw Object.assign(Error('this is the tab\'s video; send commands on its cdp channel'), { status: 405 });
                    const req = cdpRequest(record);
                    if (req.kind === 'tree') return browserTable();
                    if (req.kind === 'element') return gate.act(() => browserElement(record, req.action));
                    if (req.kind === 'arm')
                        return gate.arm(record);
                    if (req.kind === 'disarm')
                        return { armed: false, changed: gate.disarm('by the person') };
                    if (req.kind === 'observe')
                        return observe(req.calls);
                    if (req.kind === 'history')
                        return gate.act(async () => {
                            // Read where the tab is in its own history, then go one entry back or forward: no script.
                            const entryId = historyEntry(await call('Page.getNavigationHistory'), req.delta);
                            await call('Page.navigateToHistoryEntry', { entryId });
                            return { status: 'sent', calls: 2 };
                        });
                    return gate.act(async () => {
                        for (const c of req.calls)
                            await call(c.method, c.params);
                        return { status: 'sent', calls: req.calls.length };
                    });
                },
                async stop() { gate.disarm('stop'); return { stopped: true, armed: false }; },
                async close() {
                    closing = true;
                    gate.close();
                    if (casting)
                        await call('Page.stopScreencast', {}, { recorded: false }).catch(() => { });
                    ws.close();
                }
            };
        }
    };
}
const driver = createCdpTab();
export const open = args => driver.open(args);
export const choices = args => driver.choices(args);
