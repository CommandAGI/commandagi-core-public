import { openSerialBytes } from '../../adapters/drivers/serial-bytes.js';
/**
 * A Web Serial-shaped serial port in Node, over the optional `serialport` package, for the byte-framed drivers that were
 * written for a page (servo buses, the drone link: packages/runtime/adapters/drivers/serial-bytes.js). Those drivers take
 * the port through `services.serial` (`requestPort()` → a port with `open({ baudRate })`, `readable`, `writable`,
 * `close()`); this is that object, so a process that holds the machine itself (the bench runner, the background host)
 * opens the same driver code the workbench does, not a second implementation.
 *
 * - The person who wrote the configuration names the port (`path`): that is the explicit act that binds it.
 *   Nothing scans for or guesses a port.
 * - `serialport` is optional. Without it this throws and names what to install; it never pretends a port exists.
 * - A port that closes or errors ends the readable stream (the driver then writes `state: unknown`). Nothing reconnects.
 */
export function nodeWebSerial({ path, load = () => import(/* optional peer */ ['serial', 'port'].join('')) } = {}) {
    if (typeof path !== 'string' || !path.trim())
        throw Error('the serial port path is required (e.g. /dev/ttyUSB0 or COM3)');
    return {
        async requestPort() {
            const mod = await load().catch(() => null);
            if (!mod?.SerialPort)
                throw Error('serial devices need the serialport package on this host (npm install serialport)');
            let port = null, controller = null, ended = false;
            const end = error => { if (ended)
                return; ended = true; try {
                error ? controller?.error(error) : controller?.close();
            }
            catch { } };
            const readable = new ReadableStream({ start(c) { controller = c; }, cancel() { end(); return new Promise(r => port?.isOpen ? port.close(() => r()) : r()); } });
            const writable = new WritableStream({ write: chunk => new Promise((resolve, reject) => port.write(Buffer.from(chunk), e => e ? reject(e) : resolve())) });
            return {
                readable,
                writable,
                async open({ baudRate }) {
                    port = new mod.SerialPort({ path, baudRate: Number(baudRate), autoOpen: false });
                    await new Promise((resolve, reject) => port.open(e => e ? reject(Error(`cannot open ${path}: ${e.message}`)) : resolve()));
                    port.on('data', chunk => { try {
                        controller?.enqueue(new Uint8Array(chunk));
                    }
                    catch { } });
                    port.on('error', e => end(Error(`serial error: ${e.message}`)));
                    port.on('close', () => end());
                },
                close() { return new Promise(resolve => port?.isOpen ? port.close(() => resolve()) : resolve()); }
            };
        }
    };
}
export const CLOSE_MS = 2000;
/**
 * Close a port, but not forever. A close waits on the OS, and a write stuck in the OS can keep it from answering: the
 * session then ends with the port maybe still open, and says so (`onStuck`) instead of holding the host's close.
 */
export async function closeWithin(port, { ms = CLOSE_MS, onStuck = () => { } } = {}) {
    let timer;
    const quit = await Promise.race([port.close().then(() => true, () => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
    clearTimeout(timer);
    if (!quit)
        onStuck(`the serial port did not finish closing in ${ms} ms; it may still be open`);
    return quit;
}
/**
 * The serial port a host driver opens (the Centaur's leg bridge): the host's own `services.serial` when it lends one
 * (a test's fake at the byte edge, or ./machine.mjs's `serialWeb`), else the port at `config.path` that the person
 * named. A Web Serial-shaped link with onData, onClose, write and close (adapters/drivers/serial-bytes.js).
 */
export function openHostSerial({ channel = {}, config = {}, services = {} }) {
    return openSerialBytes({ baudRate: Number(config.baud ?? channel.baud ?? 115200), serial: services.serial ?? nodeWebSerial({ path: config.path }) });
}
/**
 * The serial ports of this computer, as `serialport` lists them ({ path, manufacturer, serialNumber, vendorId,
 * productId }), for a person to pick one by name. Listing binds nothing. Without the package there are none.
 */
export async function listSerialPorts({ load = () => import(/* optional peer */ ['serial', 'port'].join('')) } = {}) {
    const mod = await load().catch(() => null);
    return mod?.SerialPort?.list ? mod.SerialPort.list() : [];
}
