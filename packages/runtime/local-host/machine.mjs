/**
 * One machine channel opened in Node, with no page in between: how a process that holds the connection itself (the
 * background host and the desktop app, deployments/clients/computer-host-daemon) drives a fabricator through the SAME
 * driver implementations the workbench uses (docs/devices.md § drivers, § from old commandagi). There is one
 * implementation per protocol: the host drivers in ./drivers/*.mjs, and the line-oriented G-code drivers
 * (adapters/gcode-drivers.js) over a Node serial port instead of Web Serial.
 *
 *   openMachine({ driver, channel, unit, config, onRecord, onLog?, onStatus?, serial? }) → session
 *
 * The session is the driver's own (run, send, stop, close; docs/devices.md). The configuration that the person wrote
 * (the driver id, the address or port path) binds the machine. Nothing here scans, guesses a protocol or retries.
 */
import { DRIVERS } from '../../domain/world/drivers.js';
import { GrblDriver, MarlinDriver, SmoothieDriver, sessionOf } from '../adapters/gcode-drivers.js';
import { HOST_DRIVER_MODULES, HOST_SERIAL_DRIVERS } from './devices.mjs';
import { openSerialLines } from './drivers/serial-lines.mjs';
import { nodeWebSerial } from './drivers/node-serial.mjs';
/**
 * The page's USB-serial G-code drivers, as Node can open them: the driver class and its options from the config
 * (bootMs: how long the driver waits for a board that reboots when its port opens before it sends anything).
 */
const SERIAL_GCODE = {
    'grbl-serial': [GrblDriver, config => ({ bootMs: config.bootMs ?? 2500, ...(Array.isArray(config.travelMm) ? { travelMm: config.travelMm } : {}) })],
    'marlin-serial': [MarlinDriver, config => ({ bootMs: config.bootMs })],
    'smoothie-serial': [SmoothieDriver, config => ({ ...SmoothieDriver.config(config), bootMs: config.bootMs })]
};
/**
 * The byte-framed page drivers (servo buses, the body port, the drone link), written against Web Serial's shape, opened in Node through
 * `services.serial` (./drivers/node-serial.mjs over the optional serialport package). The driver code is the same;
 * `config.path` names the port. `serialWeb` is injectable (tests, or another transport with Web Serial's shape); a host
 * driver that opens a serial port (the Centaur's leg bridge) gets it as `services.serial`.
 */
const SERIAL_BYTES = {
    ...HOST_SERIAL_DRIVERS,
    'wifi8k-drone': () => import('../adapters/drivers/wifi8k-drone.js')
};
/** Driver ids this module can open (host drivers, serial G-code, byte-framed serial). */
export const NODE_DRIVERS = Object.freeze([...Object.keys(HOST_DRIVER_MODULES), ...Object.keys(SERIAL_GCODE), ...Object.keys(SERIAL_BYTES)]);
export async function openMachine({ driver, channel, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, onBytes, onFrame, host, serial = openSerialLines, serialWeb }) {
    const row = DRIVERS.find(d => d.id === driver);
    if (!row)
        throw Error(`no driver ${driver} in the catalog`);
    if (row.status !== 'implemented')
        throw Error(`${row.label}: not implemented yet`);
    if (row.format !== channel?.format || row.transport !== channel?.transport || (row.dialect !== undefined && row.dialect !== channel?.dialect))
        throw Error(`${row.label} does not speak ${channel?.format}${channel?.dialect ? ' · ' + channel.dialect : ''} over ${channel?.transport}`);
    if (row.runs === 'host') {
        const load = HOST_DRIVER_MODULES[driver];
        if (!load)
            throw Error(`${row.label}: no host module`);
        return (await load()).open({ channel, unit, config, onRecord, onLog, onStatus, ...(onBytes ? { onBytes } : {}), ...(onFrame ? { onFrame } : {}), ...(host ? { host } : {}), services: serialWeb ? { serial: serialWeb } : {} });
    }
    if (SERIAL_BYTES[driver] && !SERIAL_GCODE[driver])
        return (await SERIAL_BYTES[driver]()).open({ channel, unit, config, onRecord, onLog, services: { serial: serialWeb ?? nodeWebSerial({ path: config.path }) } });
    const serialDriver = SERIAL_GCODE[driver];
    if (!serialDriver)
        throw Error(`${row.label} runs in a page (${row.transport}); this host cannot open it`);
    const [Driver, options] = serialDriver;
    const opts = options(config);
    const transport = await serial({ path: config.path, baud: channel.baud ?? config.baud ?? 115200 });
    let d;
    try {
        d = new Driver(transport, { ...opts, channel, onRecord, onLog, onStatus });
        onLog(`identified: ${await d.identify()}`);
        return sessionOf(d, () => transport.close());
    }
    catch (e) {
        d?.dispose();
        await Promise.resolve(transport.close()).catch(() => { });
        throw e;
    }
}
