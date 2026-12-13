/**
 * Smoothieware over WebSerial. The person declares the fitted tool (laser | spindle | fdm) and a laser's
 * laser_module_maximum_s_value at connect (core/drivers.js config). The driver checks them before the port chooser
 * opens, because M115 reports the build and grbl_mode, never which tool is fitted.
 */
import { SmoothieDriver } from '../gcode-drivers.js';
import { openSerial } from './serial.js';
export const open = async args => openSerial(SmoothieDriver, args, SmoothieDriver.config(args.config));
