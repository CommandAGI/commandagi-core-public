/** Feetech STS/SCS servo bus over WebSerial (SO-100 / SO-101). Framing: world/protocols/feetech.js; session: ./servo-bus.js. */
import * as sts from '../../../domain/world/protocols/feetech.js';
import { openServoBus } from './servo-bus.js';
export function codec(order = 'le') {
    return {
        label: 'Feetech STS bus',
        baud: sts.BAUD,
        units: 'sts-steps',
        speed: 800,
        positionBytes: 2,
        position: p => p.params.length === 2 ? sts.position(p.params[0], p.params[1], order) : null,
        torque: sts.torque,
        broadcastOff: () => sts.torque(sts.BROADCAST, false),
        speedPacket: (id, v) => sts.goalSpeed(id, v, order),
        goals: goals => sts.syncGoals(goals, order),
        readPosition: sts.readPosition,
        // The servo's position offset (EEPROM; feetech.js OFFSET, LOCK): what a guided calibration writes to move the
        // 4095 → 0 seam out of a joint's travel.
        offset: { maxSteps: sts.MAX_OFFSET, read: sts.readOffset, value: p => p.params.length === 2 ? sts.offsetOf(p.params[0], p.params[1], order) : null, writes: (id, steps) => sts.offsetWrites(id, steps, order) },
        parse: sts.parseStatus,
        errorText: err => sts.errorNames(err).join(', ')
    };
}
/** channel: { joints, baud? (1 000 000), order? ('le' STS/SMS, 'be' SCS), speed?, poll?, timeoutMs?, units?, release? ('torque-off' | 'hold') } */
export const open = opts => openServoBus(opts, codec(opts.channel.order === 'be' ? 'be' : 'le'));
