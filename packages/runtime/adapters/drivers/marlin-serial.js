/** Marlin over WebSerial (e.g. Creality Ender-3 V3 SE). M115 must say FIRMWARE_NAME:Marlin before anything runs. */
import { MarlinDriver } from '../gcode-drivers.js';
import { openSerial } from './serial.js';
export const open = args => openSerial(MarlinDriver, args, { bootMs: 2000 });
