/**
 * Host driver `ios-wda`: an iPhone or iPad on a USB cable of this computer, driven through WebDriverAgent
 * (docs/ios-control.md). The person sets the phone up once (Developer Mode, a WDA build signed with their team, then
 * `ios runwda` and `ios forward 8100 8100` from go-ios); this driver speaks to WDA at the address in its config
 * (default http://127.0.0.1:8100). It takes the computer-use vocabulary and coordinate rule of the `computer` driver:
 * x, y are pixels of the latest frame, mapped to the window's points. Not run against a real iPhone: verified none.
 *
 * Safety is the computer driver's: the session opens disarmed and a grant holder arms it (./arming.mjs); every action
 * is recorded before it is sent and sent once; a request that fails or gets no answer is recorded as unknown (the tap
 * may or may not have landed) and never retried; a lost link reports `state unknown`. stop() disarms and cuts the
 * request in flight; a touch holds nothing, so nothing is released.
 */
import { inflateSync, deflateSync } from 'node:zlib';
import { validateAction, inInputUnits, coordinateRule, actionSchemas } from '../../../domain/world/protocols/computer-use.js';
import { decodePng, encodePng, frameSize, resize, thumbnail, changedRegion, frameId, toInput, toBase64, MAX_EDGE } from '../../../domain/world/protocols/screen-frames.js';
import { WDA_VERBS, wdaAddress, sessionRequest, sessionIdOf, windowSizeOf, screenshotOf, wdaError, wdaRequests } from '../../../domain/world/protocols/ios-wda.js';
import { createArming } from './arming.mjs';

const TIMEOUT_MS = 15000;
const sleeper = ms => new Promise(r => setTimeout(r, ms));
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 409, ...extra });

export function createIosWda({ fetch: http = globalThis.fetch, now = Date.now, sleep = sleeper, idleMs, settleMs = 500 } = {}) {
    return {
        async open({ unit, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onFrame = () => { } }) {
            const base = wdaAddress(config), maxEdge = Number(config.maxEdge) || MAX_EDGE;
            let inflight = null, lost = false;
            const gate = createArming({ unitKey: unit?.key ?? unit?.uid, onRecord, onStatus, now, idleMs, label: 'phone input' });
            /** One WDA request, once. Throws { unknown: true } when no answer came (what the phone did is unknown). */
            async function call({ method, path, body }) {
                inflight = new AbortController();
                const timer = setTimeout(() => inflight?.abort(), TIMEOUT_MS);
                let res;
                try {
                    res = await http(base + path, { method, signal: inflight.signal, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
                }
                catch (e) {
                    lost = true;
                    onStatus('link lost · state unknown', false);
                    throw Object.assign(Error(`no answer from WebDriverAgent at ${base} (${e.name === 'AbortError' ? 'cut short' : e.message})`), { unknown: true, status: 502 });
                }
                finally {
                    clearTimeout(timer);
                    inflight = null;
                }
                const json = await res.json().catch(() => null);
                const err = wdaError(json);
                if (!res.ok || err)
                    throw Object.assign(Error(`WebDriverAgent refused ${method} ${path}: ${err ?? `HTTP ${res.status}`}`), { status: 502 });
                if (lost) {
                    lost = false;
                    onStatus(gate.status, gate.busy);
                }
                return json;
            }
            await call({ method: 'GET', path: '/status' }).catch(e => { throw Object.assign(Error(`${e.message}. Start WebDriverAgent on the phone and forward its port (docs/ios-control.md): ios runwda, then ios forward 8100 8100`), { status: 502 }); });
            const session = sessionIdOf(await call(sessionRequest()));
            const window = windowSizeOf(await call({ method: 'GET', path: `/session/${encodeURIComponent(session)}/window/size` }));
            onLog(`ios-wda: WebDriverAgent at ${base}, session ${session}, window ${window.width}×${window.height} points · disarmed`);
            const recent = new Map();
            let last = null;
            async function shoot() {
                const img = decodePng(new Uint8Array(Buffer.from(screenshotOf(await call({ method: 'GET', path: '/screenshot' })), 'base64')), inflateSync);
                const size = frameSize(img.width, img.height, { maxEdge }), image = resize(img, size.width, size.height), thumb = thumbnail(img);
                let png = null;
                const f = { id: frameId(image), width: size.width, height: size.height, region: { x: 0, y: 0, width: window.width, height: window.height }, captured: { width: img.width, height: img.height }, image, thumb, at: new Date(now()).toISOString(), png: () => png ??= encodePng(image, deflateSync) };
                last = f;
                recent.set(f.id, f);
                while (recent.size > 16)
                    recent.delete(recent.keys().next().value);
                onFrame({ data: toBase64(f.png()), format: 'png', width: f.width, height: f.height, frame: f.id, t: f.at });
                return f;
            }
            const meta = f => ({ id: f.id, width: f.width, height: f.height, region: f.region, captured: f.captured, at: f.at });
            async function drive(action) {
                if (action.x !== undefined && !last)
                    throw refuse('take a screenshot first: coordinates are pixels of the latest frame', { status: 422 });
                const reference = action.basis ? recent.get(action.basis) : last;
                if (action.basis && !reference)
                    throw refuse(`frame ${action.basis} is not one of the last 16 frames of this session; take a screenshot`, { stale: true });
                const before = reference ?? await shoot();
                const mapped = inInputUnits(action, reference, toInput);
                const requests = wdaRequests(mapped, { session, window });
                onRecord({ src: 'operator', kind: 'command', ...action, ...(reference ? { frame: reference.id } : {}), ...(mapped.x !== undefined ? { input: { x: mapped.x, y: mapped.y } } : {}) });
                try {
                    for (const r of requests)
                        await call(r);
                }
                catch (e) {
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} ${e.unknown ? 'got no answer' : 'failed'} (${e.message}); what reached the phone is unknown, not retried` });
                    if (e.unknown)
                        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
                    throw Object.assign(Error(`${action.verb} failed: ${e.message}; not retried`), { status: 502 });
                }
                await sleep(settleMs);
                const after = await shoot();
                const region = changedRegion(before.image, after.image);
                onRecord({ src: 'device', kind: 'reply', verb: action.verb, changed: !!region, ...(region ? { region: { x: region.x, y: region.y, width: region.width, height: region.height } } : {}), frame: after.id });
                return { status: 'sent', changed: !!region, region, frame: meta(after) };
            }
            return {
                get status() { return lost ? 'link lost · state unknown' : gate.status; },
                get busy() { return gate.busy; },
                get frame() { return last ? meta(last) : null; },
                controls() {
                    const f = last ? { width: last.width, height: last.height } : null, all = actionSchemas(f);
                    return { verbs: WDA_VERBS, schemas: Object.fromEntries(WDA_VERBS.map(v => [v, all[v]])), rule: coordinateRule(f), frame: last ? meta(last) : null };
                },
                async png({ fresh = false } = {}) {
                    const f = fresh || !last ? await shoot() : last;
                    return { frame: meta(f), png: toBase64(f.png()) };
                },
                async send(record) {
                    if (record?.verb === 'arm')
                        return gate.arm(record);
                    if (record?.verb === 'disarm')
                        return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
                    const action = validateAction(record, { frame: last ? { width: last.width, height: last.height } : null, verbs: WDA_VERBS });
                    if (action.verb === 'screenshot') {
                        const f = await shoot();
                        return { status: 'captured', frame: meta(f), png: toBase64(f.png()), rule: coordinateRule(f) };
                    }
                    if (action.verb === 'wait') {
                        await sleep(action.ms);
                        return { status: 'waited', frame: meta(await shoot()) };
                    }
                    // What a phone does not take (a combo, a key it has no button for) is refused before it is paced.
                    wdaRequests(action, { session: 'check', window: { width: 1, height: 1 } });
                    return gate.act(() => drive(action));
                },
                /** Safing: disarm now and cut the request in flight (its outcome is then unknown). A touch holds nothing. */
                async stop() {
                    const cut = !!inflight;
                    inflight?.abort();
                    gate.disarm(cut ? 'stop · a request was cut short; whether it reached the phone is unknown' : 'stop');
                    return { stopped: true, armed: false };
                },
                async close() {
                    inflight?.abort();
                    gate.close();
                    await call({ method: 'DELETE', path: `/session/${encodeURIComponent(session)}` }).catch(() => { });
                }
            };
        }
    };
}
export const { open } = createIosWda();
