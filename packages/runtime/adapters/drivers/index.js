/**
 * Page-side driver modules, by core/drivers.js id. Every module exports the same interface:
 *
 *   open({ channel, unit, config, onRecord(record), onLog(line), services }) → Promise<session>
 *   session: { status, busy, media?, run?(program, { confirmed, unitKey, confirmedUnitKey, signal, onProgress }),
 *              send?(record), arm?({ confirmed, unitKey, confirmedUnitKey }), stop?(), close() }
 *
 * onRecord receives stream records without t/seq ({ src, kind, ... }); the recorder numbers and checks them. `run`
 * executes a program on the device. It must refuse a physical run unless `confirmed` is set and the unit keys match.
 * `stop` is the safing action (feed hold, pause, torque off); it never throws for a device that is already stopped.
 * The page reaches every driver that runs in the local host (runs: 'host') through ./host.js.
 */
import { DRIVERS } from '../../../domain/world/drivers.js';
const PAGE = {
    'grbl-serial': () => import('./grbl-serial.js'),
    'feetech-sts-serial': () => import('./feetech-sts-serial.js'),
    'dynamixel2-serial': () => import('./dynamixel2-serial.js'),
    'deskassistant-body-serial': () => import('./deskassistant-body-serial.js'),
    'wifi8k-drone': () => import('./wifi8k-drone.js'),
    'ble-hid-relay': () => import('./ble-hid-relay.js'),
    'ironos-ble': () => import('./ironos-ble.js'),
    'marlin-serial': () => import('./marlin-serial.js'),
    'smoothie-serial': () => import('./smoothie-serial.js'),
    'display-capture': () => import('./media.js'),
    'uvc-camera': () => import('./media.js'),
    'microphone': () => import('./media.js'),
    'simulate': () => import('./simulate.js')
};
/** The bridge client of every session the local host holds: a host driver's, or a page serial driver's on a named port. */
export const hostBridge = () => import('./host.js');
/** The module for a driver id (or 'simulate'). Host drivers share the bridge client. */
export async function driverModule(id) {
    const row = DRIVERS.find(d => d.id === id);
    if (row?.runs === 'host')
        return hostBridge();
    const load = PAGE[id];
    if (!load)
        throw Error(`no page module for driver ${id}`);
    return load();
}
