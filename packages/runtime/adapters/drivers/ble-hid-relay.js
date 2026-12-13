/**
 * The BLE HID relay (ESP32 paired to a phone as its mouse + keyboard) over Web Bluetooth: the person picks the relay in
 * the browser's own chooser, filtered to the relay's service (an explicit action). Intents: world/protocols/hid-relay.js.
 * Records (docs/devices.md, format hid-control): command { verb: moveTo | move | down | up | click | scroll | type |
 * key, … }, state { status: paired | not paired | unknown } from the relay's STATUS characteristic.
 *
 * A phone is a computer, so the same rule applies: a command needs an armed session, and only an explicit
 * confirmation for this exact unit arms it. stop releases every button and disarms (never throws). The driver never
 * repeats a failed write. A write the relay received never shows that the phone acted. This file does not implement
 * Wi-Fi or account provisioning.
 */
import { safetyError } from '../../../domain/world/errors.js';
import * as relay from '../../../domain/world/protocols/hid-relay.js';
export async function open({ unit, onRecord = () => { }, onLog = () => { }, services = {} }) {
    const bluetooth = services.bluetooth ?? globalThis.navigator?.bluetooth;
    if (!bluetooth)
        throw Error('Web Bluetooth requires desktop Chrome or Edge and HTTPS or localhost');
    const record = r => { try {
        onRecord(r);
    }
    catch (e) {
        onLog('! not recorded: ' + e.message);
    } };
    const device = await bluetooth.requestDevice({ filters: [{ services: [relay.SERVICE] }] });
    const state = { status: 'connecting' };
    let armed = false, closed = false, lost = false, queue = Promise.resolve();
    const onGone = () => {
        if (closed)
            return;
        lost = true;
        armed = false;
        state.status = 'disconnected · phone state unknown';
        onLog('! relay disconnected; any held button or key is unknown');
        record({ src: 'device', kind: 'state', status: 'unknown' });
    };
    device.addEventListener?.('gattserverdisconnected', onGone);
    let hid, statusChar;
    try {
        const server = await device.gatt.connect();
        const service = await server.getPrimaryService(relay.SERVICE);
        hid = await service.getCharacteristic(relay.CHAR_HID);
        statusChar = await service.getCharacteristic(relay.CHAR_STATUS);
        const show = value => {
            const s = relay.parseRelayStatus(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            state.paired = s.status === 'paired';
            if (!armed && !lost)
                state.status = `connected · ${s.status}`;
            record({ src: 'device', kind: 'state', status: s.status, ...(s.error ? { error: s.error } : {}) });
        };
        statusChar.addEventListener('characteristicvaluechanged', e => show(e.target.value));
        await statusChar.startNotifications();
        show(await statusChar.readValue());
    }
    catch (e) {
        closed = true;
        device.gatt?.disconnect?.();
        throw e;
    }
    /** Write one command's bytes in order, never interleaved with another command. Write with response, so a lost write fails loudly. */
    const write = writes => { const run = queue.then(async () => { for (const w of writes)
        await hid.writeValueWithResponse(w); }); queue = run.catch(() => { }); return run; };
    const session = {
        identity: () => device.id ? { bluetooth: device.id } : null,
        get status() { return state.status; },
        busy: false,
        get armed() { return armed; },
        async arm({ confirmed, unitKey, confirmedUnitKey } = {}) {
            if (!confirmed || !unitKey || unitKey !== confirmedUnitKey)
                throw safetyError('driving the paired phone needs an explicit confirmation for this exact unit');
            if (lost || closed)
                throw safetyError('relay disconnected; reconnect first');
            armed = true;
            state.status = `armed · ${state.paired ? 'paired' : 'not paired (input goes nowhere until the phone pairs)'}`;
            onLog(`> armed ${unit?.uid ?? ''}: commands drive the paired phone`);
        },
        async send(r) {
            const writes = relay.encodeCommand(r);
            if (!armed)
                throw safetyError('not armed: arm this unit (explicit confirmation) before driving the phone');
            if (lost || closed)
                throw safetyError('relay disconnected; phone state unknown');
            const { kind, t, seq, src, ...fields } = r;
            record({ src: 'operator', kind: 'command', ...fields });
            try {
                await write(writes);
            }
            catch (e) {
                armed = false;
                state.status = 'write failed · disarmed';
                throw safetyError(`relay write failed (${e.message}); not repeated, disarmed; phone state unknown`);
            }
        },
        /** Release every button, disarm. Never throws. */
        async stop() {
            armed = false;
            if (lost || closed)
                return;
            for (const button of relay.BUTTONS)
                record({ src: 'operator', kind: 'command', verb: 'up', button });
            try {
                await write(relay.releaseAll());
                state.status = 'connected · disarmed';
            }
            catch (e) {
                onLog('! release failed: ' + e.message);
                record({ src: 'device', kind: 'state', status: 'unknown' });
            }
        },
        async close() {
            if (closed)
                return;
            await session.stop();
            closed = true;
            try {
                await statusChar?.stopNotifications?.();
            }
            catch { }
            device.gatt?.disconnect?.();
            state.status = 'closed';
        }
    };
    return session;
}
