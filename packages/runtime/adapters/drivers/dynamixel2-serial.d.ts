/** Types for dynamixel2-serial.js: the Dynamixel Protocol 2.0 servo-bus session (servo-bus.js) over Web Serial. */
export type { ServoOpenOptions, ServoSession, ServoRecord, SerialPortChooser } from './feetech-sts-serial.js';
import type { ServoOpenOptions, ServoSession } from './feetech-sts-serial.js';
export declare function open(opts: ServoOpenOptions): Promise<ServoSession>;
