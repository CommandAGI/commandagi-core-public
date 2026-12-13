/**
 * FluidNC / grblHAL over TCP port 23: the GRBL 1.1 byte stream on a socket (packages/runtime/adapters/gcode-drivers.js
 * GrblDriver with `network: true`). What the pipe changes, and only that:
 * - a fresh `?` must say Idle before a program streams: a socket lands on a controller in whatever state the last
 *   client (its web UI, its SD card, another sender) left it;
 * - the idle `?` poll keeps running and a link watchdog declares the link lost after 5 silent polls;
 * - a lost link mid-program is an error naming the line the stream reached, and the state becomes unknown. The
 *   controller does not stop with the socket; nothing reconnects or resumes behind the person.
 * The driver does not use the FluidNC WebSocket (three different endpoints across versions, binary and text frames mixed).
 */
import { connectLines } from './tcp.mjs';
import { GrblDriver, sessionOf } from '../../adapters/gcode-drivers.js';
import { networkIdentity, askLine } from './identity.mjs';
/** Its address's MAC and its `$I` version line, on a connection of its own. `$I` only reads. */
export async function identity({ config = {} }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? 23 : Number(config.port);
    const [firmware, machine] = await Promise.all([connectLines({ host, port, connectTimeoutMs: 2000 }).then(t => askLine(t, '$I', l => /^\[VER:/.test(l))).catch(() => null), networkIdentity(23)({ config }).catch(() => null)]);
    return { ...machine, firmware };
}
export async function open({ channel, config = {}, onRecord, onLog, onStatus }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? 23 : Number(config.port);
    if (!host)
        throw Error('the controller address is required');
    const transport = await connectLines({ host, port });
    const driver = new GrblDriver(transport, { channel, onRecord, onLog, onStatus, network: true, pollMs: config.pollMs ?? 1000, linkTimeoutMs: config.linkTimeoutMs, timeoutMs: config.timeoutMs });
    try {
        const identity = await driver.identify();
        onLog?.(`identified: ${identity}`);
    }
    catch (e) {
        driver.dispose();
        transport.close();
        throw e;
    }
    return sessionOf(driver, () => transport.close());
}
