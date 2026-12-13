/**
 * Franka Control Interface (FCI) as libfranka speaks it to a Franka Research 3's Control unit. Pure framing and the
 * joint motion generator, no socket (the host driver is packages/runtime/local-host/drivers/franka-fci.mjs).
 *
 * Source, read byte by byte, not written from memory:
 *   libfranka 0.21.3, commit 85912fe02258d8cb811d3eff1f11e52ce89e3217 (github.com/frankarobotics/libfranka)
 *   its `common` submodule libfranka-common at 2e090a65e51c94a98f9fc82b6ec3d1aa54d0f85f, which holds
 *     include/research_interface/robot/service_types.h   the TCP commands; `kVersion = 10`, `kCommandPort = 1337`
 *     include/research_interface/robot/rbk_types.h       RobotState and RobotCommand (the UDP loop)
 *     include/research_interface/robot/error.h           the 41 error flags, in order
 *   libfranka src/network.h, src/network.cpp            framing, the UDP port, where commands go
 *   libfranka src/robot_impl.cpp, src/control_loop.h    the Move flow, kDefaultDeviation, motion_generation_finished
 * Both headers are `#pragma pack(push, 1)`: no padding. x86-64 and aarch64 are little-endian, so every field here is
 * little-endian. The robot's research interface must also be version 10: Connect refuses another and names the robot's.
 * Which FR3 system images speak version 10 is Franka's compatibility table (frankarobotics.github.io/docs,
 * compatibility); it was not read here.
 *
 * TCP (port 1337): a message is CommandHeader { command u32, command_id u32, size u32 } (size counts the header) and
 * then the request or response struct. A response struct starts with `status` u8.
 * UDP: the library binds a port and names it in Connect. The robot sends RobotState (1377 bytes) to it at 1 kHz; the
 * library answers each with RobotCommand (371 bytes) to the address the state came from (network.h udpBlockingReceive
 * keeps `udp_server_address_` from receiveFrom; udpSend sends there). It sends no command while no motion runs
 * (robot_impl.cpp sendRobotCommand returns when both commands are empty).
 *
 * verified: loopback. Tests run this against a software fake of the Control unit (tests/workbench/franka-fake.mjs),
 * never a robot.
 */
export const LIBFRANKA = Object.freeze({ release: '0.21.3', commit: '85912fe02258d8cb811d3eff1f11e52ce89e3217', common: '2e090a65e51c94a98f9fc82b6ec3d1aa54d0f85f' });
/** service_types.h `constexpr Version kVersion = 10;` (Version is uint16_t). */
export const VERSION = 10;
/** service_types.h `constexpr uint16_t kCommandPort = 1337;` */
export const COMMAND_PORT = 1337;
/** service_types.h `enum class Command : uint32_t`, in order. */
export const COMMAND = Object.freeze({ CONNECT: 0, MOVE: 1, STOP_MOVE: 2, SET_COLLISION_BEHAVIOR: 3, SET_JOINT_IMPEDANCE: 4, SET_CARTESIAN_IMPEDANCE: 5, SET_GUIDING_MODE: 6, SET_EE_TO_K: 7, SET_NE_TO_EE: 8, SET_LOAD: 9, AUTOMATIC_ERROR_RECOVERY: 10, GET_ROBOT_MODEL: 11 });
export const COMMAND_NAMES = Object.freeze(Object.fromEntries(Object.entries(COMMAND).map(([k, v]) => [v, k])));
/** CommandHeader: command u32 @0, command_id u32 @4, size u32 @8. */
export const HEADER_SIZE = 12;
/** Each command's `enum class Status : uint8_t`, in order (service_types.h). */
export const STATUS = Object.freeze({
    [COMMAND.CONNECT]: ['success', 'incompatible library version'],
    [COMMAND.MOVE]: ['success', 'motion started', 'preempted', 'preempted due to activated safety functions', 'rejected due to activated safety functions', 'command not possible', 'start at singular pose rejected', 'invalid argument', 'reflex aborted', 'emergency aborted', 'input error aborted', 'aborted'],
    [COMMAND.STOP_MOVE]: ['success', 'command not possible', 'rejected due to activated safety functions', 'emergency aborted', 'reflex aborted', 'aborted'],
    [COMMAND.AUTOMATIC_ERROR_RECOVERY]: ['success', 'command not possible', 'rejected due to activated safety functions', 'manual error recovery required', 'reflex aborted', 'emergency aborted', 'aborted']
});
export const MOVE_STATUS = Object.freeze({ SUCCESS: 0, MOTION_STARTED: 1 });
/** Move::ControllerMode (u32) and Move::MotionGeneratorMode (u32) of the Move request: not the state's u8 enums. */
export const MOVE_CONTROLLER = Object.freeze({ JOINT_IMPEDANCE: 0, CARTESIAN_IMPEDANCE: 1, EXTERNAL: 2 });
export const MOVE_GENERATOR = Object.freeze({ JOINT_POSITION: 0, JOINT_VELOCITY: 1, CARTESIAN_POSITION: 2, CARTESIAN_VELOCITY: 3, NONE: 4 });
/** control_loop.h `kDefaultDeviation{10.0, 3.12, 2 * M_PI}` (translation, rotation, elbow): libfranka passes it as both deviations. */
export const DEFAULT_DEVIATION = Object.freeze({ translation: 10.0, rotation: 3.12, elbow: 2 * Math.PI });
/** rbk_types.h: the state's u8 enums. */
export const GENERATOR_MODES = Object.freeze(['idle', 'joint position', 'joint velocity', 'cartesian position', 'cartesian velocity', 'none']);
export const CONTROLLER_MODES = Object.freeze(['joint impedance', 'cartesian impedance', 'external controller', 'other']);
export const ROBOT_MODES = Object.freeze(['other', 'idle', 'move', 'guiding', 'reflex', 'user stopped', 'automatic error recovery']);
export const ROBOT_MODE = Object.freeze({ OTHER: 0, IDLE: 1, MOVE: 2, GUIDING: 3, REFLEX: 4, USER_STOPPED: 5, AUTOMATIC_ERROR_RECOVERY: 6 });
export const GENERATOR_MODE = Object.freeze({ IDLE: 0, JOINT_POSITION: 1 });
export const CONTROLLER_MODE = Object.freeze({ JOINT_IMPEDANCE: 0, OTHER: 3 });
/** error.h `enum class Error : size_t`, in order: the meaning of RobotState.errors[i] and reflex_reason[i]. */
export const ERRORS = Object.freeze(['joint position limits violation', 'cartesian position limits violation', 'self-collision avoidance violation', 'joint velocity violation', 'cartesian velocity violation', 'force control safety violation', 'joint reflex', 'cartesian reflex', 'max goal pose deviation violation', 'max path pose deviation violation', 'cartesian velocity profile safety violation', 'joint position motion generator start pose invalid', 'joint motion generator position limits violation', 'joint motion generator velocity limits violation', 'joint motion generator velocity discontinuity', 'joint motion generator acceleration discontinuity', 'cartesian position motion generator start pose invalid', 'cartesian motion generator elbow limit violation', 'cartesian motion generator velocity limits violation', 'cartesian motion generator velocity discontinuity', 'cartesian motion generator acceleration discontinuity', 'cartesian motion generator elbow sign inconsistent', 'cartesian motion generator start elbow invalid', 'force controller desired force tolerance violation', 'start elbow sign inconsistent', 'communication constraints violation', 'power limit violation', 'cartesian motion generator joint position limits violation', 'cartesian motion generator joint velocity limits violation', 'cartesian motion generator joint velocity discontinuity', 'cartesian motion generator joint acceleration discontinuity', 'cartesian position motion generator invalid frame', 'controller torque discontinuity', 'joint P2P insufficient torque for planning', 'tau J range violation', 'instability detection', 'joint move in wrong direction', 'cartesian spline violation', 'joint via plan limit violation', 'base acceleration initialization timeout', 'base acceleration invalid reading']);
const SIZE = { u8: 1, bool: 1, u16: 2, u32: 4, u64: 8, f32: 4, f64: 8 };
/** A packed struct from [name, type, count] in the header's order → { fields: { name: { offset, type, count } }, size }. */
export function layout(spec) {
    let offset = 0;
    const fields = {};
    for (const [name, type, count = 1] of spec) {
        fields[name] = { offset, type, count };
        offset += SIZE[type] * count;
    }
    return Object.freeze({ fields: Object.freeze(fields), size: offset });
}
/** rbk_types.h `struct RobotState` (floatarray<N> is std::array<float, N>; accelerometer_* are 6×3 floats). */
export const ROBOT_STATE = layout([
    ['message_id', 'u64'], ['O_T_EE', 'f32', 16], ['O_T_EE_d', 'f32', 16], ['F_T_EE', 'f32', 16], ['EE_T_K', 'f32', 16], ['F_T_NE', 'f32', 16], ['NE_T_EE', 'f32', 16],
    ['m_ee', 'f32'], ['I_ee', 'f32', 9], ['F_x_Cee', 'f32', 3], ['m_load', 'f32'], ['I_load', 'f32', 9], ['F_x_Cload', 'f32', 3], ['elbow', 'f32', 2], ['elbow_d', 'f32', 2],
    ['tau_J', 'f32', 7], ['tau_J_d', 'f32', 7], ['dtau_J', 'f32', 7], ['q', 'f32', 7], ['q_d', 'f32', 7], ['dq', 'f32', 7], ['dq_d', 'f32', 7], ['ddq_d', 'f32', 7],
    ['joint_contact', 'f32', 7], ['cartesian_contact', 'f32', 6], ['joint_collision', 'f32', 7], ['cartesian_collision', 'f32', 6], ['tau_ext_hat_filtered', 'f32', 7],
    ['O_F_ext_hat_K', 'f32', 6], ['K_F_ext_hat_K', 'f32', 6], ['O_dP_EE_d', 'f32', 6], ['O_ddP_O', 'f32', 3], ['elbow_c', 'f32', 2], ['delbow_c', 'f32', 2], ['ddelbow_c', 'f32', 2],
    ['O_T_EE_c', 'f32', 16], ['O_dP_EE_c', 'f32', 6], ['O_ddP_EE_c', 'f32', 6], ['theta', 'f32', 7], ['dtheta', 'f32', 7], ['accelerometer_top', 'f32', 18], ['accelerometer_bottom', 'f32', 18],
    ['motion_generator_mode', 'u8'], ['controller_mode', 'u8'], ['errors', 'bool', 41], ['reflex_reason', 'bool', 41], ['robot_mode', 'u8'], ['control_command_success_rate', 'f32']
]);
/** rbk_types.h `struct RobotCommand { message_id; MotionGeneratorCommand motion; ControllerCommand control; }`, flattened. */
export const ROBOT_COMMAND = layout([
    ['message_id', 'u64'], ['q_c', 'f64', 7], ['dq_c', 'f64', 7], ['O_T_EE_c', 'f64', 16], ['O_dP_EE_c', 'f64', 6], ['elbow_c', 'f64', 2], ['valid_elbow', 'bool'], ['motion_generation_finished', 'bool'],
    ['tau_J_d', 'f64', 7], ['torque_command_finished', 'bool']
]);
/** service_types.h Move::Request: two u32 modes, two Deviation {f64 ×3}, use_async_motion_generator bool, maximum_velocity f64 ×7. */
export const MOVE_REQUEST = layout([['controller_mode', 'u32'], ['motion_generator_mode', 'u32'], ['maximum_path_deviation', 'f64', 3], ['maximum_goal_pose_deviation', 'f64', 3], ['use_async_motion_generator', 'bool'], ['maximum_velocity', 'f64', 7]]);
/** Connect::Request { version u16, udp_port u16 }; Connect::Response { status u8, version u16 }; every other response { status u8 }. */
export const CONNECT_REQUEST = layout([['version', 'u16'], ['udp_port', 'u16']]);
export const CONNECT_RESPONSE = layout([['status', 'u8'], ['version', 'u16']]);
export const STATUS_RESPONSE = layout([['status', 'u8']]);
function read(view, { offset, type, count }) {
    const one = at => type === 'u8' ? view.getUint8(at) : type === 'bool' ? view.getUint8(at) !== 0 : type === 'u16' ? view.getUint16(at, true) : type === 'u32' ? view.getUint32(at, true)
        : type === 'u64' ? Number(view.getBigUint64(at, true)) : type === 'f32' ? view.getFloat32(at, true) : view.getFloat64(at, true);
    return count === 1 ? one(offset) : Array.from({ length: count }, (_, i) => one(offset + i * SIZE[type]));
}
function write(view, { offset, type, count }, value, name) {
    const values = count === 1 ? [value ?? 0] : value ?? [];
    if (values.length > count)
        throw Error(`${name}: ${values.length} values, the struct holds ${count}`);
    for (let i = 0; i < count; i++) {
        const v = values[i] ?? 0, at = offset + i * SIZE[type];
        if (type === 'bool')
            view.setUint8(at, v ? 1 : 0);
        else if (type === 'f32' || type === 'f64') {
            if (typeof v !== 'number' || !Number.isFinite(v))
                throw Error(`${name}: every value must be a finite number`);
            type === 'f32' ? view.setFloat32(at, v, true) : view.setFloat64(at, v, true);
        }
        else if (type === 'u64')
            view.setBigUint64(at, BigInt(v), true);
        else
            type === 'u8' ? view.setUint8(at, v) : type === 'u16' ? view.setUint16(at, v, true) : view.setUint32(at, v, true);
    }
}
/** Bytes of a packed struct; absent fields are zero, as `RobotCommand robot_command{}` zero-initialises. */
export function encodeStruct(struct, values = {}) {
    const out = new Uint8Array(struct.size), view = new DataView(out.buffer);
    for (const [name, field] of Object.entries(struct.fields))
        write(view, field, values[name], name);
    return out;
}
export function decodeStruct(struct, bytes) {
    if (bytes.length !== struct.size)
        throw Error(`expected ${struct.size} bytes, got ${bytes.length}`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return Object.fromEntries(Object.entries(struct.fields).map(([name, field]) => [name, read(view, field)]));
}
/** One TCP message: header then payload (network.h tcpSendRequest: size = sizeof(Message<Request>)). */
export function encodeMessage(command, commandId, payload = new Uint8Array(0)) {
    const out = new Uint8Array(HEADER_SIZE + payload.length), view = new DataView(out.buffer);
    view.setUint32(0, command, true);
    view.setUint32(4, commandId >>> 0, true);
    view.setUint32(8, out.length, true);
    out.set(payload, HEADER_SIZE);
    return out;
}
export const encodeConnect = (commandId, udpPort) => encodeMessage(COMMAND.CONNECT, commandId, encodeStruct(CONNECT_REQUEST, { version: VERSION, udp_port: udpPort }));
/** Move for a joint position motion under the joint impedance controller, as libfranka's ControlLoop starts it. */
export const encodeJointPositionMove = commandId => encodeMessage(COMMAND.MOVE, commandId, encodeStruct(MOVE_REQUEST, {
    controller_mode: MOVE_CONTROLLER.JOINT_IMPEDANCE, motion_generator_mode: MOVE_GENERATOR.JOINT_POSITION,
    maximum_path_deviation: Object.values(DEFAULT_DEVIATION), maximum_goal_pose_deviation: Object.values(DEFAULT_DEVIATION), use_async_motion_generator: false
}));
/** StopMove and AutomaticErrorRecovery carry no request struct (CommandMessage<RequestBase<T>> is the header alone). */
export const encodeEmpty = (command, commandId) => encodeMessage(command, commandId);
/**
 * Split whole TCP messages off a buffer → { messages: [{ command, commandId, size, payload }], rest }. A size below the
 * header is the protocol error network.h throws on ("Incorrect TCP message size").
 */
export function splitMessages(buffer) {
    const messages = [];
    let at = 0;
    while (buffer.length - at >= HEADER_SIZE) {
        const view = new DataView(buffer.buffer, buffer.byteOffset + at, HEADER_SIZE);
        const command = view.getUint32(0, true), commandId = view.getUint32(4, true), size = view.getUint32(8, true);
        if (size < HEADER_SIZE)
            throw Error(`FCI message declares size ${size}, below its ${HEADER_SIZE}-byte header`);
        if (buffer.length - at < size)
            break;
        messages.push({ command, commandId, size, payload: buffer.slice(at + HEADER_SIZE, at + size) });
        at += size;
    }
    return { messages, rest: buffer.slice(at) };
}
/** A response's status (and Connect's version), named. Throws on a payload of the wrong size. */
export function decodeResponse(command, payload) {
    const struct = command === COMMAND.CONNECT ? CONNECT_RESPONSE : STATUS_RESPONSE;
    const r = decodeStruct(struct, payload);
    return { ...r, statusName: STATUS[command]?.[r.status] ?? `status ${r.status}` };
}
const names = (flags) => flags.flatMap((on, i) => on ? [ERRORS[i] ?? `error ${i}`] : []);
/** The parts of a RobotState the driver uses, named. Throws unless it is exactly ROBOT_STATE.size bytes. */
export function decodeRobotState(bytes) {
    const s = decodeStruct(ROBOT_STATE, bytes);
    return {
        message_id: s.message_id, q: s.q, q_d: s.q_d, dq: s.dq, tau_J: s.tau_J, robot_mode: s.robot_mode, motion_generator_mode: s.motion_generator_mode, controller_mode: s.controller_mode,
        errors: names(s.errors), reflex_reason: names(s.reflex_reason), control_command_success_rate: s.control_command_success_rate,
        robotModeName: ROBOT_MODES[s.robot_mode] ?? `mode ${s.robot_mode}`
    };
}
/** A RobotCommand for a joint position motion: q_c, and motion_generation_finished on the last ones. */
export const encodeJointCommand = (messageId, q, finished = false) => encodeStruct(ROBOT_COMMAND, { message_id: messageId, q_c: q, motion_generation_finished: finished });
/**
 * The joint motion generator, pure: a minimum-jerk (quintic) profile s(τ) = 10τ³ − 15τ⁴ + 6τ⁵ from `from` to `to`, every
 * joint on one clock. Its peaks are speed 1.875·d/T, acceleration 5.7735·d/T² (at τ = ½ ± √3/6) and jerk 60·d/T³ (at the
 * ends). T is the shortest whole number of milliseconds that keeps every joint inside `speed`, `acceleration` and
 * `jerk`; velocity and acceleration are zero at both ends, so the start and the stop have no step the robot would refuse
 * as a discontinuity. Sample it at t = message_id − the first message_id (the robot's message_id counts milliseconds:
 * libfranka's RobotState.time is Duration(message_id)).
 */
export function planJointMove({ from, to, speed, acceleration, jerk }) {
    if (!Array.isArray(from) || !Array.isArray(to) || from.length !== to.length)
        throw Error('a joint move needs as many start angles as targets');
    for (const [k, v] of Object.entries({ speed, acceleration, jerk }))
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
            throw Error(`${k} must be a positive number`);
    const d = to.map((x, i) => x - from[i]), most = Math.max(0, ...d.map(Math.abs));
    const seconds = Math.max(1.875 * most / speed, Math.sqrt(5.773502691896258 * most / acceleration), Math.cbrt(60 * most / jerk));
    const durationMs = Math.max(1, Math.ceil(seconds * 1000));
    const T = durationMs / 1000;
    return {
        durationMs,
        peak: { speed: 1.875 * most / T, acceleration: 5.773502691896258 * most / T ** 2, jerk: 60 * most / T ** 3 },
        /** Joint angles at `ms` after the start, held at the target from durationMs on. */
        at(ms) {
            const tau = Math.min(1, Math.max(0, ms / durationMs)), s = tau ** 3 * (10 - 15 * tau + 6 * tau ** 2);
            if (tau === 1)
                return [...to];
            return from.map((x, i) => x + d[i] * s);
        }
    };
}
const finiteIn = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
/**
 * A joint move record, checked against the channel; never clamped. → { target: [rad ×7 in channel order], speed,
 * acceleration, jerk }. `channel.joints` is [{ name, min, max }] in the robot's order (joint 1 first);
 * `channel.limits.speed` (rad/s) and `.acceleration` (rad/s²) are required caps; `.jerk` (rad/s³) defaults to 500,
 * a tenth of FR3's published 5000.
 */
export function jointMoveFor(record, channel = {}) {
    const joints = channel.joints ?? [], limits = channel.limits ?? {};
    if (joints.length !== 7)
        throw Error(`a Franka arm has 7 joints; this channel declares ${joints.length}`);
    if (!(limits.speed > 0) || !(limits.acceleration > 0))
        throw Error('this channel declares no limits.speed and limits.acceleration; no joint move is sent without them');
    const wanted = record?.joints;
    if (!wanted || typeof wanted !== 'object' || Array.isArray(wanted))
        throw Error(`joints needs { ${joints.map(j => j.name).join(', ')} } in rad`);
    const unknown = Object.keys(wanted).filter(k => !joints.some(j => j.name === k));
    if (unknown.length)
        throw Error(`unknown joint ${unknown.join(', ')}; this arm has ${joints.map(j => j.name).join(', ')}`);
    const target = joints.map(j => {
        const v = wanted[j.name];
        if (v === undefined)
            throw Error(`joint ${j.name} is missing: a move names every joint`);
        if (!finiteIn(v, j.min ?? -Infinity, j.max ?? Infinity))
            throw Error(`joint ${j.name}: ${v} rad is outside the declared ${j.min}..${j.max} rad; not sent`);
        return v;
    });
    const cap = (value, max, what, unit) => {
        const v = value ?? max;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
            throw Error(`${what} must be a positive number (${unit})`);
        if (v > max)
            throw Error(`${what} ${v} ${unit} is above this channel's limit of ${max} ${unit}; not sent`);
        return v;
    };
    return {
        target,
        speed: cap(record.speed, limits.speed, 'speed', 'rad/s'),
        acceleration: cap(record.acceleration, limits.acceleration, 'acceleration', 'rad/s²'),
        jerk: limits.jerk ?? 500
    };
}
