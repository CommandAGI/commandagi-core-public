/** GRBL 1.1 over WebSerial. Opening the port reboots most GRBL boards, so the driver waits for the banner first. */
import { GrblDriver } from '../gcode-drivers.js';
import { openSerial } from './serial.js';
export const open = args => openSerial(GrblDriver, args, { bootMs: 2500 });
