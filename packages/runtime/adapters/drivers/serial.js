/**
 * The page side of every USB-serial G-code driver. The person picks the port in the browser's own chooser (the
 * explicit action). The driver identifies the firmware before it sends anything else, and the session is the driver's.
 * The driver closes a port that does not identify as the declared firmware. It never fakes one dialect with another.
 */
import { WebSerialTransport } from '../devices.js';
import { sessionOf } from '../gcode-drivers.js';
export async function openSerial(Driver, { channel, onRecord, onLog, services = {} }, options = {}) {
    // `services.serial`: the port the local host holds when the person named one (local-host/devices.mjs HOST_SERIAL_DRIVERS).
    const transport = await WebSerialTransport.connect({ baudRate: channel.baud ?? 115200, serial: services.serial });
    let driver;
    try {
        driver = new Driver(transport, { ...options, channel, onLog, onRecord });
        const identity = await driver.identify();
        onLog?.(`identified: ${identity}`);
        return Object.assign(sessionOf(driver, () => transport.close()), { identity: () => transport.identity() });
    }
    catch (e) {
        driver?.dispose();
        await transport.close().catch(() => { });
        throw e;
    }
}
