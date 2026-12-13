/** Dynamixel Protocol 2.0 over WebSerial (U2D2 / OpenRB-150: Koch v1.1, WidowX). Framing: world/protocols/dynamixel.js. */
import * as dxl from '../../../domain/world/protocols/dynamixel.js';
import { openServoBus } from './servo-bus.js';
export const codec = {
    label: 'Dynamixel 2.0 bus',
    baud: 1000000,
    units: 'dxl-steps',
    speed: 80,
    positionBytes: 4,
    position: p => p.params.length === 4 ? dxl.int32(p.params) : null,
    torque: dxl.torque,
    broadcastOff: () => dxl.torque(dxl.BROADCAST, false),
    speedPacket: dxl.profileVelocity,
    goals: dxl.syncGoals,
    readPosition: dxl.readPosition,
    parse: bytes => dxl.parseStatus(bytes),
    errorText: dxl.errorText
};
/** channel: { joints, baud? (1 000 000), speed? (profile velocity), poll?, timeoutMs?, units?, release? ('torque-off' | 'hold') } */
export const open = opts => openServoBus(opts, codec);
