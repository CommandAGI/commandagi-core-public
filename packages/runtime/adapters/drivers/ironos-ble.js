/**
 * IronOS over Web Bluetooth (a Pinecil V2 soldering iron): its live data, read-only. The person picks the iron in the
 * browser's own chooser, filtered to the service the iron advertises (an explicit action). Readings, units and the
 * firmware's two enums: world/protocols/ironos.js. Records (docs/devices.md, format state): one `state` record every
 * poll (the channel's `poll` in milliseconds, else 2000) with the operating mode as its status.
 *
 * Read-only on purpose: IronOS can take settings over BLE, but nobody heats an iron that no person holds. This session
 * therefore has no send, no arm and no stop: the iron heats from its own button, in a person's hand.
 *
 * A failed reading is a lost link: the session records `state: unknown` once, stops polling, and neither reconnects nor
 * retries a read by itself (the rule every driver keeps; another open() is the only way back).
 */
import * as ironos from '../../../domain/world/protocols/ironos.js';

export async function open({ channel, onRecord = () => { }, onLog = () => { }, services = {} }) {
    const bluetooth = services.bluetooth ?? globalThis.navigator?.bluetooth;
    if (!bluetooth)
        throw Error('Web Bluetooth requires desktop Chrome or Edge and HTTPS or localhost');
    const record = r => { try {
        onRecord(r);
    }
    catch (e) {
        onLog('! not recorded: ' + e.message);
    } };
    const pollMs = Number(channel?.poll ?? 2000);
    const device = await bluetooth.requestDevice({ filters: [{ services: [ironos.SERVICE_BULK] }] });
    const state = { status: 'connecting' };
    let closed = false, lost = false, timer = null, identity = null, serial = null;
    const onGone = () => {
        if (closed || lost)
            return;
        lost = true;
        clearTimeout(timer);
        state.status = 'disconnected · iron state unknown';
        onLog('! iron disconnected; its tip temperature is unknown');
        record({ src: 'device', kind: 'state', status: 'unknown' });
    };
    device.addEventListener?.('gattserverdisconnected', onGone);
    let chars, sourceChar, modeChar;
    try {
        const server = await device.gatt.connect();
        const live = await server.getPrimaryService(ironos.SERVICE_LIVE);
        chars = [];
        for (const r of ironos.READINGS)
            chars.push([r, await live.getCharacteristic(r.char)]);
        sourceChar = await live.getCharacteristic(ironos.CHAR_POWER);
        modeChar = await live.getCharacteristic(ironos.CHAR_MODE);
        // The bulk service names the iron: its build and the serial number it reports. Best effort, because the live
        // readings are what this channel is for and the iron answers both on the same link.
        const bulk = await server.getPrimaryService(ironos.SERVICE_BULK);
        try {
            identity = new TextDecoder().decode(await (await bulk.getCharacteristic(ironos.CHAR_BUILD)).readValue()).replace(/\0[\s\S]*$/, '').trim() || null;
        }
        catch (e) {
            onLog('! the iron did not answer with its build: ' + e.message);
        }
        try {
            serial = ironos.serial(await (await bulk.getCharacteristic(ironos.CHAR_SERIAL)).readValue());
        }
        catch (e) {
            onLog('! the iron did not answer with its serial: ' + e.message);
        }
    }
    catch (e) {
        closed = true;
        device.gatt?.disconnect?.();
        throw e;
    }
    const readAll = async () => {
        const raw = {};
        for (const [r, char] of chars)
            raw[r.key] = ironos.reading(await char.readValue());
        raw.source = ironos.reading(await sourceChar.readValue());
        raw.mode = ironos.reading(await modeChar.readValue());
        return raw;
    };
    const poll = async () => {
        if (closed || lost)
            return;
        let raw;
        try {
            raw = await readAll();
        }
        catch (e) {
            lost = true;
            clearTimeout(timer);
            state.status = 'disconnected · iron state unknown';
            onLog(`! a reading failed (${e.message}); the iron's state is unknown, and this session does not reconnect by itself`);
            record({ src: 'device', kind: 'state', status: 'unknown' });
            return;
        }
        const s = ironos.stateOf(raw);
        state.status = s.status;
        record({ src: 'device', kind: 'state', status: s.status, values: s.values, source: s.source, ...(identity ? { identity } : {}), ...(serial ? { serial } : {}) });
        if (!closed && !lost && pollMs > 0)
            timer = setTimeout(poll, pollMs);
    };
    void poll();
    return {
        identity: () => device.id ? { bluetooth: device.id } : null,
        get status() { return state.status; },
        busy: false,
        get armed() { return false; },
        async close() {
            if (closed)
                return;
            closed = true;
            clearTimeout(timer);
            try {
                device.gatt?.disconnect?.();
            }
            catch { }
            state.status = 'closed';
        }
    };
}
