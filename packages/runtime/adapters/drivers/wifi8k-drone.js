/**
 * A WIFI_8K / E99 toy drone through an ESP32 serial link (esp32_drone_link firmware) over WebSerial. Framing and the
 * hold / decay rule: world/protocols/wifi8k.js. Records (docs/devices.md, format drone-rc):
 *   command { verb: sticks | takeoff | land | emergency | stop, sticks?: { roll, pitch, throttle, yaw } in -1..1 }
 *   reply { text } from the link        state { status } of the link, never the aircraft's position
 *
 * Safety:
 * - Opening joins the access point only. The page sends no control packet until the session is armed, and arming
 *   needs an explicit confirmation for this exact unit.
 * - While armed the page streams control packets at 25 Hz. Sticks decay to centre when commands stop (deadman,
 *   channel.deadmanMs, default 500 ms); takeoff and land are momentary pulses; nothing latches except stop.
 * - stop / emergency / close: emergency flag with throttle 0, then throttle 0 until re-armed. stop never throws.
 *   A session that was never armed sends the emergency pulse only, and a closing one ends its stream when the pulse
 *   ends: the throttle-0 hold is a control stream, and only an armed session streams.
 * - The link going down stops the stream; nothing rejoins or resends on its own.
 */
import { safetyError } from '../../../domain/world/errors.js';
import * as rc from '../../../domain/world/protocols/wifi8k.js';
import { openSerialBytes } from './serial-bytes.js';
const VERBS = ['sticks', 'takeoff', 'land', 'emergency', 'stop'];
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
export async function open({ channel, unit, config = {}, onRecord = () => { }, onLog = () => { }, services = {} }) {
    const payload = rc.configPayload({ ssid: config.ssid, password: config.password ?? '', ip: config.ip ?? '192.168.1.1', port: config.port ?? 7099 });
    const record = r => { try {
        onRecord(r);
    }
    catch (e) {
        onLog('! not recorded: ' + e.message);
    } };
    const link = await openSerialBytes({ baudRate: channel.baud ?? rc.BAUD, serial: services.serial });
    const now = services.now ?? (() => Date.now());
    const deadmanMs = channel.deadmanMs ?? 500, joinMs = channel.joinTimeoutMs ?? 15000;
    let rx = new Uint8Array(), seq = 0, ready = false, joining = null, closed = false, closing = null, ticker = null, armed = false;
    // holdZero: the stop came to an armed session, which streams throttle 0 after the pulse until it is armed again.
    const hold = { sticks: rc.NEUTRAL, sticksUntil: 0, pulse: null, stopped: false, holdZero: false };
    const endStream = () => { clearInterval(ticker); ticker = null; closing?.(); };
    const state = { status: 'joining' };
    const frame = (type, body) => link.write(rc.encodeFrame(type, seq++ & 0xffff, body));
    const linkDown = why => {
        ready = false;
        armed = false;
        clearInterval(ticker);
        ticker = null;
        state.status = `link down (${why}) · aircraft state unknown`;
        record({ src: 'device', kind: 'state', status: 'unknown' });
    };
    link.onData(chunk => {
        const { frames, rest } = rc.parseFrames(concat(rx, chunk));
        rx = rest.length > 8192 ? new Uint8Array() : rest;
        for (const f of frames) {
            const text = new TextDecoder().decode(f.payload);
            if (f.type === rc.MSG.STATUS || f.type === rc.MSG.ERROR)
                record({ src: 'device', kind: 'reply', text: f.type === rc.MSG.ERROR ? `ERROR ${text}` : text });
            onLog(`< ${f.type === rc.MSG.ERROR ? 'ERROR ' : ''}${text}`);
            if (f.type === rc.MSG.STATUS && rc.parseLinkStatus(text).kind === 'ready') {
                ready = true;
                joining?.resolve(text);
            }
            else if (f.type === rc.MSG.ERROR) {
                if (joining)
                    joining.reject(safetyError(`drone link: ${text}`));
                else if (/not ready|disconnected/.test(text) && ready)
                    linkDown(text);
            }
            else if (f.type === rc.MSG.STATUS && text === 'BOOT' && ready)
                linkDown('the ESP32 rebooted');
        }
    });
    link.onClose(reason => { if (!closed)
        linkDown(reason); });
    const tick = () => {
        if (!ready)
            return;
        const a = rc.rcAt(hold, now());
        // Decided here, at the packet, so no timer can let a frame past the pulse's end slip onto the wire.
        if (hold.stopped && !a.emergency && (!hold.holdZero || closing))
            return endStream();
        frame(rc.MSG.SEND, rc.controlPacket(a)).catch(e => { onLog('! send failed: ' + e.message); linkDown('write failed'); });
    };
    const stream = () => { if (!ticker && ready)
        ticker = setInterval(tick, 1000 / rc.HZ); };
    const session = {
        get status() { return state.status; },
        busy: false,
        get armed() { return armed; },
        async arm({ confirmed, unitKey, confirmedUnitKey } = {}) {
            if (!confirmed || !unitKey || unitKey !== confirmedUnitKey)
                throw safetyError('arming needs an explicit confirmation for this exact unit');
            if (!ready)
                throw safetyError('drone link not ready; reconnect first');
            Object.assign(hold, { sticks: rc.NEUTRAL, sticksUntil: 0, pulse: null, stopped: false, holdZero: false });
            armed = true;
            state.status = 'armed · streaming neutral';
            stream();
            onLog(`> armed ${unit?.uid ?? ''}: streaming control packets at ${rc.HZ} Hz`);
        },
        async send(r) {
            if (!VERBS.includes(r?.verb))
                throw Error(`unknown drone-rc verb ${r?.verb} (${VERBS.join(', ')})`);
            if (r.verb === 'stop' || r.verb === 'emergency') {
                record({ src: 'operator', kind: 'command', verb: r.verb });
                return session.stop({ recorded: true });
            }
            if (!armed)
                throw safetyError('not armed: arm this unit (explicit confirmation) before any flight command');
            const t = now();
            if (r.verb === 'sticks') {
                const bytes = rc.sticksToBytes(r.sticks ?? {}, channel.span ?? 80);
                record({ src: 'operator', kind: 'command', verb: 'sticks', sticks: { roll: r.sticks?.roll ?? 0, pitch: r.sticks?.pitch ?? 0, throttle: r.sticks?.throttle ?? 0, yaw: r.sticks?.yaw ?? 0 } });
                Object.assign(hold, { sticks: bytes, sticksUntil: t + deadmanMs });
            }
            else {
                record({ src: 'operator', kind: 'command', verb: r.verb });
                hold.pulse = { verb: r.verb, until: t + rc.PULSE_MS[r.verb] };
            }
        },
        /** Safing: emergency pulse, then throttle 0 until re-armed. Never throws. */
        async stop({ recorded = false } = {}) {
            try {
                if (!recorded)
                    record({ src: 'operator', kind: 'command', verb: 'stop' });
                hold.holdZero ||= armed;
                armed = false;
                Object.assign(hold, { stopped: true, pulse: { verb: 'emergency', until: now() + rc.PULSE_MS.emergency } });
                if (ready) {
                    tick();
                    stream();
                    state.status = 'stopped · throttle 0';
                }
            }
            catch (e) {
                onLog('! stop: ' + e.message);
            }
        },
        async close() {
            if (closed)
                return;
            if (ticker) {
                // The stream ends at the pulse's end (tick); the timer only bounds a link that stopped ticking.
                const ended = new Promise(r => { closing = r; setTimeout(r, rc.PULSE_MS.emergency + 200); });
                await session.stop();
                await ended;
            }
            closed = true;
            clearInterval(ticker);
            ticker = null;
            await link.close().catch(e => onLog('! close: ' + e.message));
            state.status = 'closed';
        }
    };
    let joinTimer;
    const joined = new Promise((resolve, reject) => { joining = { resolve, reject }; joinTimer = setTimeout(() => reject(safetyError(`drone link: no READY within ${joinMs} ms`)), joinMs); });
    joined.catch(() => { });
    try {
        onLog(`> CONFIG join ${config.ssid}`);
        await frame(rc.MSG.CONFIG, payload);
        await joined;
        clearTimeout(joinTimer);
        joining = null;
        state.status = rc.looksLikeDrone(config.ssid) ? `link ready · ${config.ssid}` : `link ready · ${config.ssid} (not a known drone access point name)`;
        record({ src: 'device', kind: 'state', status: 'link ready' });
        return session;
    }
    catch (e) {
        clearTimeout(joinTimer);
        joining = null;
        closed = true;
        await link.close().catch(() => { });
        throw e;
    }
}
