/**
 * A serial line transport in Node (the LineLink transport shape: write, onLine, onClose, close) over the optional
 * `serialport` package, for hosts that hold a USB serial controller themselves: the background host and the desktop
 * app (deployments/clients/computer-host-daemon). The page opens the same controllers through Web Serial
 * (adapters/devices.js WebSerialTransport); the G-code drivers are the same either way.
 *
 * - The host's configuration (`path`), which the person wrote, names the port: that is the explicit act that binds
 *   it. Nothing scans for or guesses a port.
 * - latin1 both ways: one character is one byte, so GRBL's realtime override bytes 0x90–0x94 go out as themselves.
 * - When a port closes or errors, onClose gets the reason once. A close that we make is not a loss.
 *   Nothing reconnects.
 * - `serialport` is optional. Without it this throws and names what to install; it never pretends a port exists.
 */
import { LineDecoder } from '../../adapters/devices.js';
export async function openSerialLines({ path, baud = 115200, load = () => import(/* optional peer */ ['serial', 'port'].join('')) }) {
    if (typeof path !== 'string' || !path.trim())
        throw Error('the serial port path is required (e.g. /dev/ttyUSB0 or COM3)');
    const mod = await load().catch(() => null);
    if (!mod?.SerialPort)
        throw Error('serial controllers need the serialport package on this host (npm install serialport)');
    const port = new mod.SerialPort({ path, baudRate: Number(baud), autoOpen: false });
    await new Promise((resolve, reject) => port.open(e => e ? reject(Error(`cannot open ${path}: ${e.message}`)) : resolve()));
    const lines = new Set(), closers = new Set();
    let deliberate = false, lost = false;
    const decoder = new LineDecoder(line => { for (const f of [...lines])
        f(line); });
    const lose = reason => {
        if (deliberate || lost)
            return;
        lost = true;
        for (const f of [...closers])
            f(reason);
    };
    port.on('data', chunk => {
        try {
            decoder.push(Buffer.from(chunk).toString('latin1'));
        }
        catch (e) {
            lose(e.message);
            port.close(() => { });
        }
    });
    port.on('error', e => lose(`serial error: ${e.message}`));
    port.on('close', () => lose('serial port closed'));
    return {
        write(text) {
            for (let i = 0; i < text.length; i++)
                if (text.charCodeAt(i) > 0xff)
                    throw Error('only single bytes can be written to a serial controller');
            return new Promise((resolve, reject) => port.write(Buffer.from(text, 'latin1'), e => e ? reject(e) : resolve()));
        },
        onLine(fn) { lines.add(fn); return () => lines.delete(fn); },
        onClose(fn) { closers.add(fn); return () => closers.delete(fn); },
        close() { deliberate = true; return new Promise(resolve => port.isOpen ? port.close(() => resolve()) : resolve()); }
    };
}
