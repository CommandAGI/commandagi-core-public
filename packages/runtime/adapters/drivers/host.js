/**
 * The page side of a driver that runs in the local host (TCP, UDP, LAN HTTP, OS input: what a browser cannot open).
 * The host holds the connection. Records, log lines and status come back over one streamed response, and the page's
 * recorder takes them like any other driver's. Every request carries the page token (packages/runtime/local-host/devices.mjs).
 * The page sends connection settings (host, port, API key) at open. The host keeps them in memory only, never in a file.
 */
import { frameSink } from '../frames.js';
const call = async (services, path, body, { keepalive = false } = {}) => {
    const r = await fetch(path, { method: 'POST', keepalive, headers: { 'content-type': 'application/json', 'x-commandagi-window': services.token }, body: JSON.stringify(body ?? {}) });
    if (!r.ok)
        throw Object.assign(Error((await r.text()) || `${path}: ${r.status}`), { status: r.status, safety: r.status === 409 });
    return r.json();
};
/**
 * A driver that yields frames (type 'frame': base64 JPEG/PNG) hands each to `onFrame`. On a video channel the session
 * also draws the frames into a canvas. The canvas's MediaStream is the session's `media`; the page records it like a camera.
 * A raw channel's output (type 'bytes', base64: a terminal's) goes to `onBytes` as bytes, in order. A channel its device
 * seals sends `stands` (where its stream stands) at open, and gets what the device sealed exactly as sent: `onMedia`
 * (bytes) and `onLines` (lines), and its device's link (`onLink('lost' | 'back')`). An audio clip a device posts comes
 * the same way, with its arrival time: `onMedia(bytes, t)`. A drawing an agent put on a
 * computer's screen as code goes to `onDrawing({ code, frame, t })`: the page keeps it as a .draw.tsx in the run.
 */
export async function open({ driver, channel, unit, config, stands, onRecord, onLog, onFrame, onBytes, onLines, onMedia, onLink, onDrawing, services }) {
    if (!services?.token)
        throw Error('this driver runs in the local commandagi host; open commandagi with npm run dev or the desktop app');
    // A unit's calibration (calibration.js appliedCalibration, as the page read it) goes with it: the host's driver
    // applies its zeros and ranges as a page driver would.
    const { session, status } = await call(services, '/devices/open', { driver, channel, unit: { uid: unit.uid, device: unit.device, key: unit.key, ...(unit.calibration ? { calibration: unit.calibration } : {}) }, config, ...(stands ? { stands } : {}) });
    const state = { status, busy: false, closed: false };
    const frames = channel.medium === 'video' ? frameSink() : null;
    const abort = new AbortController();
    // The session reads one streamed response of newline-delimited JSON events for its whole life.
    void (async () => {
        try {
            const r = await fetch(`/devices/${session}/events`, { headers: { 'x-commandagi-window': services.token }, signal: abort.signal });
            const reader = r.body.getReader(), decoder = new TextDecoder();
            let buffer = '';
            for (;;) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                buffer += decoder.decode(value, { stream: true });
                let i;
                while ((i = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, i);
                    buffer = buffer.slice(i + 1);
                    if (!line.trim())
                        continue;
                    const e = JSON.parse(line);
                    if (e.type === 'record')
                        onRecord(e.record);
                    else if (e.type === 'log')
                        onLog?.(e.line);
                    else if (e.type === 'status')
                        Object.assign(state, { status: e.status, busy: !!e.busy });
                    else if (e.type === 'bytes')
                        onBytes?.(Uint8Array.from(atob(e.data), c => c.charCodeAt(0)));
                    else if (e.type === 'media')
                        onMedia?.(Uint8Array.from(atob(e.data), c => c.charCodeAt(0)), e.t);
                    else if (e.type === 'lines')
                        onLines?.(e.lines);
                    else if (e.type === 'link')
                        onLink?.(e.state);
                    else if (e.type === 'drawing')
                        onDrawing?.(e);
                    else if (e.type === 'frame') {
                        void frames?.draw(e);
                        onFrame?.(e);
                    }
                }
            }
        }
        catch (e) {
            if (!state.closed)
                onLog?.(`! host connection lost: ${e.message}; device state unknown`);
        }
        if (!state.closed)
            Object.assign(state, { status: 'disconnected · state unknown', busy: false });
    })();
    return {
        // The host's name for this session: a page's other routes about it (a screen's learned task) name it too.
        id: session,
        get status() { return state.status; },
        get busy() { return state.busy; },
        ...(frames ? { media: frames.stream(), frames } : {}),
        run: (program, { confirmed, unitKey, confirmedUnitKey, name } = {}) => call(services, `/devices/${session}/run`, { program, confirmed, unitKey, confirmedUnitKey, ...(name ? { name } : {}) }),
        // keepalive: a closing page's safing outlives the page (devices.js safeBindingNow).
        stop: async () => { state.armed = false; return call(services, `/devices/${session}/stop`, {}, { keepalive: true }); },
        // Every joint read now (a servo bus the host holds on a named port): its state record comes back on the events.
        read: () => call(services, `/devices/${session}/read`, {}),
        recalibrate: applied => call(services, `/devices/${session}/recalibrate`, { calibration: applied ?? null }),
        setOffset: (id, change, { confirmed } = {}) => call(services, `/devices/${session}/offset`, { id, change, confirmed: confirmed === true }),
        // An answer that says whether the session is armed (take_over, hand_back, disarm) is what the page shows.
        send: async (record, { keepalive } = {}) => { const r = await call(services, `/devices/${session}/send`, { record }, { keepalive }); if (typeof r?.armed === 'boolean')
            state.armed = r.armed; return r; },
        /** Arming, for host drivers that drive (computer, cdp-tab): the host checks the unit key and holds the state. */
        get armed() { return state.armed ?? /^armed/.test(state.status ?? ''); },
        arm: async ({ confirmed, confirmedUnitKey } = {}) => { const r = await call(services, `/devices/${session}/send`, { record: { kind: 'command', verb: 'arm', confirmed, confirmedUnitKey } }); state.armed = !!r.armed; return r; },
        // A frame now from a camera this device session holds (devices.mjs: POST /devices/<id>/frame, /anchor): the `ask`
        // and `anchor` of the page's askFrame (frame-requests.js), which records the request first and checks the seal. A
        // 409 is a driver that takes no frame request: nothing was sent, so it is refused, not unknown.
        ...(channel.medium === 'video' ? { frameRequest: ({ requestId, expedite = false }) => call(services, `/devices/${session}/frame`, { requestId, expedite }).catch(e => { if (e.status === 409)
                return { refused: e.message }; throw e; }), anchor: hash => call(services, `/devices/${session}/anchor`, { hash }) } : {}),
        close: async () => { state.closed = true; abort.abort(); await call(services, `/devices/${session}/close`, {}, { keepalive: true }).catch(() => { }); }
    };
}
