/**
 * A binary WebSerial port for the byte-framed page drivers (servo buses, the drone link). The person chooses the port
 * in the browser's own chooser (an explicit action). A caller may inject `serial` (a fake in tests); the default is
 * navigator.serial. One reader loop gives every chunk to every listener. `onClose` fires once when the link ends for
 * any reason, so a driver can write `state: unknown`.
 */
import { safetyError } from '../../../domain/world/errors.js';
const claimed = new Set();
/**
 * What a picked port says it is, in the form the host's port list has (`local-host/drivers/identity.mjs`), or null: a
 * Bluetooth serial port has no USB ids, and getInfo says nothing else about a device (no serial number).
 */
export function portIdentity(port) {
    const { usbVendorId: vendor, usbProductId: product } = port.getInfo?.() ?? {};
    const id = n => n.toString(16).padStart(4, '0');
    return vendor === undefined || product === undefined ? null : { usb: `${id(vendor)}:${id(product)}` };
}
export async function openSerialBytes({ baudRate, filters, serial = globalThis.navigator?.serial }) {
    if (!serial)
        throw safetyError('Web Serial requires desktop Chrome and HTTPS or localhost');
    const port = await serial.requestPort(filters?.length ? { filters } : undefined);
    if (claimed.has(port))
        throw safetyError('port already assigned to another device');
    claimed.add(port);
    try {
        await port.open({ baudRate });
    }
    catch (e) {
        claimed.delete(port);
        throw e;
    }
    const reader = port.readable.getReader(), writer = port.writable.getWriter();
    const listeners = new Set(), closers = new Set();
    let closed = false, ended = false;
    const end = reason => { if (ended)
        return; ended = true; for (const f of closers)
        try {
            f(reason);
        }
        catch { } };
    const reading = (async () => {
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                for (const f of listeners)
                    f(value);
            }
            end(closed ? 'closed' : 'port ended');
        }
        catch (e) {
            end(`port lost: ${e.message}`);
        }
        finally {
            reader.releaseLock();
        }
    })();
    return {
        identity: () => portIdentity(port),
        get closed() { return ended; },
        onData(f) { listeners.add(f); return () => listeners.delete(f); },
        onClose(f) { closers.add(f); return () => closers.delete(f); },
        async write(bytes) { if (ended)
            throw safetyError('serial link closed; physical state unknown'); await writer.write(bytes); },
        async close() {
            if (closed)
                return;
            closed = true;
            try {
                await reader.cancel();
                await reading;
            }
            finally {
                writer.releaseLock();
                try {
                    await port.close();
                }
                finally {
                    claimed.delete(port);
                    end('closed');
                }
            }
        }
    };
}
