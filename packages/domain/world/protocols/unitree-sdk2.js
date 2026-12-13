/**
 * Unitree SDK2's low-level messages, LowCmd and LowState, in their two dialects. Pure: field lists, the C layout the
 * robot checks its CRC over, the CRC, LowCmd building from bounded targets, and LowState reading. No socket, no DDS.
 *
 *   unitree-go  (Go2)  unitree_go::msg::dds_::LowCmd_ / LowState_, 20 MotorCmd_ slots, 12 of them legs
 *   unitree-hg  (G1)   unitree_hg::msg::dds_::LowCmd_ / LowState_, 35 MotorCmd_ slots, 29 of them the body
 *
 * The robot reads them on DDS as rt/lowcmd and rt/lowstate. unitree_ros2 builds ROS 2 messages from the same IDL
 * (unitree_go/msg/LowCmd …), so on a ROS 2 computer of the robot's network they are the topics /lowcmd and /lowstate,
 * and rosbridge carries them as JSON with the .msg field names. This file is the messages; the host reaches them only
 * through rosbridge (packages/runtime/local-host/drivers/unitree-sdk2-rosbridge.mjs): no DDS participant runs here.
 *
 * Sources (each fetched, none from memory):
 *   SDK2  unitreerobotics/unitree_sdk2@8e1b927586712edd6a4c29d50dd52dff1e163439
 *         include/unitree/idl/go2/{LowCmd_,MotorCmd_,LowState_,MotorState_}.hpp,
 *         include/unitree/idl/hg/{LowCmd_,MotorCmd_,LowState_,MotorState_}.hpp,
 *         include/unitree/dds_wrapper/common/crc.h (crc32_core), example/go2/go2_low_level.cpp,
 *         example/g1/low_level/g1_ankle_swing_example.cpp
 *   ROS 2 unitreerobotics/unitree_ros2@668d1ec5a05d1c38d3306bdca7d59f2ba3581a88
 *         cyclonedds_ws/src/unitree/unitree_{go,hg}/msg/{LowCmd,MotorCmd,BmsCmd,LowState,MotorState}.msg,
 *         example/src/include/common/motor_crc{,_hg}.h, example/src/src/common/motor_crc{,_hg}.cpp (get_crc),
 *         example/src/src/low_level_ctrl.cpp, example/src/src/g1/lowlevel/g1_low_level_example.cpp
 */
import { bytesOf } from './rosbridge.js';

/** motor_crc.h: "PosStopF" and "VelStopF", the values a slot carries when its position and velocity loops are off. */
export const POS_STOP_F = Math.fround(2.146e9);
export const VEL_STOP_F = 16000;
/** go2_low_level.cpp InitLowCmd: head 0xFE 0xEF, level_flag 0xFF (motor_crc.h LOWLEVEL). */
export const GO_HEAD = Object.freeze([0xfe, 0xef]);
export const GO_LEVEL_FLAG = 0xff;
/** g1_ankle_swing_example.cpp `enum class Mode { PR = 0, AB = 1 }`: PR drives the ankles as pitch and roll joints. */
export const HG_MODE_PR = 0;

/**
 * Go2 motor slots, motor_crc.h: FR_0..FR_2 = 0..2, FL 3..5, RR 6..8, RL 9..11 (0 hip, 1 thigh, 2 calf: the example's
 * mid pose {0.0, 1.2, -2.0} on slots 0..2 is a hip, a thigh and a calf). The device definition lists FL first; a
 * joint goes to its slot by name, never by its place in the definition.
 */
export const GO2_MOTORS = Object.freeze(['FR', 'FL', 'RR', 'RL'].flatMap(leg => ['hip', 'thigh', 'calf'].map(part => `${leg}_${part}_joint`)));
/**
 * G1 motor slots 0..28, g1_ankle_swing_example.cpp `enum G1JointIndex` (LeftHipPitch = 0 … RightWristYaw = 28), in
 * the definition's joint names. Slots 13 and 14 (waist roll and pitch) and the wrists' pitch and yaw do nothing on a
 * G1 whose waist is locked or that has 23 DoF (the enum's notes).
 */
export const G1_MOTORS = Object.freeze([
    'left_hip_pitch_joint', 'left_hip_roll_joint', 'left_hip_yaw_joint', 'left_knee_joint', 'left_ankle_pitch_joint', 'left_ankle_roll_joint',
    'right_hip_pitch_joint', 'right_hip_roll_joint', 'right_hip_yaw_joint', 'right_knee_joint', 'right_ankle_pitch_joint', 'right_ankle_roll_joint',
    'waist_yaw_joint', 'waist_roll_joint', 'waist_pitch_joint',
    'left_shoulder_pitch_joint', 'left_shoulder_roll_joint', 'left_shoulder_yaw_joint', 'left_elbow_joint', 'left_wrist_roll_joint', 'left_wrist_pitch_joint', 'left_wrist_yaw_joint',
    'right_shoulder_pitch_joint', 'right_shoulder_roll_joint', 'right_shoulder_yaw_joint', 'right_elbow_joint', 'right_wrist_roll_joint', 'right_wrist_pitch_joint', 'right_wrist_yaw_joint'
]);
/** g1_ankle_swing_example.cpp "Damping for all G1 Joints" (Kd per slot): the damping command uses these. */
export const G1_DAMPING_KD = Object.freeze([1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
/** go2_low_level.cpp: the Kd its legs move with (Kd[0..2] = 1.0); the Go2 damping command uses it. */
export const GO2_DAMPING_KD = 1;

/**
 * The C layout of LowCmd as the robot's CRC sees it: natural alignment (float and uint32 on 4, uint16 on 2), little-
 * endian, as the SDK's classes and motor_crc{,_hg}.h's structs lay out on the robot's ARM computers and on x86-64.
 * Offsets in bytes.
 *
 * unitree-go (motor_crc.h `LowCmd`, 812 bytes):
 *   0 head[2] u8 · 2 levelFlag u8 · 3 frameReserve u8 · 4 SN[2] u32 · 12 version[2] u32 · 20 bandWidth u16 · 22 pad 2
 *   24 motorCmd[20] (36 each: 0 mode u8 · 1 pad 3 · 4 q f32 · 8 dq · 12 tau · 16 Kp · 20 Kd · 24 reserve[3] u32)
 *   744 bms {off u8, reserve[3] u8} · 748 wirelessRemote[40] · 788 led[12] · 800 fan[2] · 802 gpio u8 · 803 pad 1
 *   804 reserve u32 · 808 crc u32
 * unitree-hg (motor_crc_hg.h `LowCmd`, 1004 bytes):
 *   0 modePr u8 · 1 modeMachine u8 · 2 pad 2
 *   4 motorCmd[35] (28 each: 0 mode u8 · 1 pad 3 · 4 q f32 · 8 dq · 12 tau · 16 Kp · 20 Kd · 24 reserve u32)
 *   984 reserve[4] u32 · 1000 crc u32
 * Padding is zero: get_crc packs into a value-initialised struct (`LowCmd raw{}`).
 */
export const LAYOUT = Object.freeze({
    'unitree-go': Object.freeze({ size: 812, motors: 24, stride: 36, slots: 20, bms: 744, wireless: 748, led: 788, fan: 800, gpio: 802, reserve: 804, crc: 808 }),
    'unitree-hg': Object.freeze({ size: 1004, motors: 4, stride: 28, slots: 35, reserve: 984, crc: 1000 })
});

export const DIALECTS = Object.freeze({
    'unitree-go': Object.freeze({ id: 'unitree-go', robot: 'Go2', lowCmd: 'unitree_go/msg/LowCmd', lowState: 'unitree_go/msg/LowState', motors: GO2_MOTORS, slots: 20 }),
    'unitree-hg': Object.freeze({ id: 'unitree-hg', robot: 'G1', lowCmd: 'unitree_hg/msg/LowCmd', lowState: 'unitree_hg/msg/LowState', motors: G1_MOTORS, slots: 35 })
});
export function dialectOf(channel) {
    const d = DIALECTS[channel?.dialect];
    if (!d)
        throw Error(`the channel's dialect must be unitree-go (Go2) or unitree-hg (G1), not ${JSON.stringify(channel?.dialect ?? null)}`);
    return d;
}

const POLY = 0x04c11db7;
/**
 * unitree_sdk2 crc.h `crc32_core(uint32_t* ptr, uint32_t len)`: CRC-32 over 32-bit words, each from its top bit down,
 * polynomial 0x04C11DB7, initial 0xFFFFFFFF, no reflection, no final XOR. That is CRC-32/MPEG-2 over each word's bytes
 * taken most significant first (the test shows the equivalence against the catalogue's check value).
 */
export function crc32Core(words) {
    let crc = 0xffffffff;
    for (const word of words) {
        for (let bit = 31; bit >= 0; bit--) {
            const top = crc >>> 31;
            crc = (crc << 1) >>> 0;
            if (top)
                crc = (crc ^ POLY) >>> 0;
            if ((word >>> bit) & 1)
                crc = (crc ^ POLY) >>> 0;
        }
    }
    return crc >>> 0;
}
/** The words a little-endian computer reads from `bytes` as uint32_t* (the SDK's cast). */
export function wordsOf(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Array(bytes.byteLength >>> 2);
    for (let i = 0; i < out.length; i++)
        out[i] = view.getUint32(i * 4, true);
    return out;
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const u32s = (v, n) => Array.from({ length: n }, (_, i) => num(Array.isArray(v) ? v[i] : 0) >>> 0);
function putMotor(view, at, m, reserveWords) {
    view.setUint8(at, num(m?.mode) & 0xff);
    view.setFloat32(at + 4, num(m?.q), true);
    view.setFloat32(at + 8, num(m?.dq), true);
    view.setFloat32(at + 12, num(m?.tau), true);
    view.setFloat32(at + 16, num(m?.kp), true);
    view.setFloat32(at + 20, num(m?.kd), true);
    const reserve = reserveWords === 1 ? [num(m?.reserve) >>> 0] : u32s(m?.reserve, reserveWords);
    reserve.forEach((w, i) => view.setUint32(at + 24 + i * 4, w, true));
}
function putBytes(out, at, value, length) {
    const b = value === undefined ? new Uint8Array(length) : bytesOf(value);
    if (b.length !== length)
        throw Error(`a uint8[${length}] field has ${b.length} bytes`);
    out.set(b, at);
}
/** A LowCmd message (the .msg field names, as rosbridge carries it) → its C layout's bytes, crc included as given. */
export function packLowCmd(dialect, msg) {
    const L = LAYOUT[dialect];
    if (!L)
        throw Error(`no LowCmd layout for dialect ${dialect}`);
    const out = new Uint8Array(L.size), view = new DataView(out.buffer);
    const motors = msg?.motor_cmd ?? [];
    if (motors.length !== L.slots)
        throw Error(`a ${dialect} LowCmd carries ${L.slots} motor_cmd slots, not ${motors.length}`);
    if (dialect === 'unitree-go') {
        putBytes(out, 0, msg.head, 2);
        view.setUint8(2, num(msg.level_flag) & 0xff);
        view.setUint8(3, num(msg.frame_reserve) & 0xff);
        u32s(msg.sn, 2).forEach((w, i) => view.setUint32(4 + i * 4, w, true));
        u32s(msg.version, 2).forEach((w, i) => view.setUint32(12 + i * 4, w, true));
        view.setUint16(20, num(msg.bandwidth) & 0xffff, true);
        motors.forEach((m, i) => putMotor(view, L.motors + i * L.stride, m, 3));
        view.setUint8(L.bms, num(msg.bms_cmd?.off) & 0xff);
        putBytes(out, L.bms + 1, msg.bms_cmd?.reserve, 3);
        putBytes(out, L.wireless, msg.wireless_remote, 40);
        putBytes(out, L.led, msg.led, 12);
        putBytes(out, L.fan, msg.fan, 2);
        view.setUint8(L.gpio, num(msg.gpio) & 0xff);
        view.setUint32(L.reserve, num(msg.reserve) >>> 0, true);
    }
    else {
        view.setUint8(0, num(msg.mode_pr) & 0xff);
        view.setUint8(1, num(msg.mode_machine) & 0xff);
        motors.forEach((m, i) => putMotor(view, L.motors + i * L.stride, m, 1));
        // motor_crc_hg.cpp copies only the first 4 bytes of reserve[4] (memcpy(..., 4)); the SDK's DDS example sums the
        // whole class. They agree only while reserve[1..3] are 0, which every LowCmd built here keeps.
        u32s(msg.reserve, 4).forEach((w, i) => view.setUint32(L.reserve + i * 4, w, true));
    }
    view.setUint32(L.crc, num(msg?.crc) >>> 0, true);
    return out;
}
/** get_crc: crc32_core over the layout's words but the last (the crc itself): `(sizeof(LowCmd) >> 2) - 1`. */
export function lowCmdCrc(dialect, msg) {
    return crc32Core(wordsOf(packLowCmd(dialect, msg)).slice(0, (LAYOUT[dialect].size >>> 2) - 1));
}
/** The message with its crc field set, as unitree_ros2's get_crc(msg) does before publish. */
export const sealed = (dialect, msg) => ({ ...msg, crc: lowCmdCrc(dialect, msg) });

const f32 = Math.fround;
const motorOf = (dialect, m) => dialect === 'unitree-go'
    ? { mode: m.mode, q: f32(m.q), dq: f32(m.dq), tau: f32(m.tau), kp: f32(m.kp), kd: f32(m.kd), reserve: [0, 0, 0] }
    : { mode: m.mode, q: f32(m.q), dq: f32(m.dq), tau: f32(m.tau), kp: f32(m.kp), kd: f32(m.kd), reserve: 0 };
/** go2_low_level.cpp InitLowCmd: a slot in servo mode (0x01) with its position and velocity loops off and no torque. */
const GO_IDLE_SLOT = Object.freeze({ mode: 1, q: POS_STOP_F, dq: VEL_STOP_F, tau: 0, kp: 0, kd: 0 });
/**
 * low_level_ctrl.cpp init_cmd: "0x00 is passive mode" (Go2); g1_ankle_swing_example.cpp: "1:Enable, 0:Disable" (G1).
 * The G1 example leaves slots 29..34 as LowCmd_'s defaults: all zero, mode 0.
 */
const OFF_SLOT = Object.freeze({ mode: 0, q: 0, dq: 0, tau: 0, kp: 0, kd: 0 });

/** A whole LowCmd with `slot(i)` → the i-th motor command, its header as Unitree's examples set it, and its CRC. */
function lowCmd(dialect, slot, { modeMachine = 0 } = {}) {
    const d = DIALECTS[dialect];
    const motor_cmd = Array.from({ length: d.slots }, (_, i) => motorOf(dialect, slot(i)));
    const msg = dialect === 'unitree-go'
        ? { head: [...GO_HEAD], level_flag: GO_LEVEL_FLAG, frame_reserve: 0, sn: [0, 0], version: [0, 0], bandwidth: 0, motor_cmd, bms_cmd: { off: 0, reserve: [0, 0, 0] }, wireless_remote: new Array(40).fill(0), led: new Array(12).fill(0), fan: [0, 0], gpio: 0, reserve: 0, crc: 0 }
        : { mode_pr: HG_MODE_PR, mode_machine: modeMachine & 0xff, motor_cmd, reserve: [0, 0, 0, 0], crc: 0 };
    return sealed(dialect, msg);
}
const unused = (dialect, i) => i >= DIALECTS[dialect].motors.length;
const idleSlot = dialect => (dialect === 'unitree-go' ? GO_IDLE_SLOT : OFF_SLOT);

/**
 * The damping command: every motor of the body in servo mode with kp 0, a kd and no torque, so the joints resist
 * motion and nothing holds a position. Unitree's examples' kd (G1 per slot, Go2 1.0), never above the channel's kd.
 */
export function dampingLowCmd(dialect, { modeMachine, kdLimit = Infinity } = {}) {
    return lowCmd(dialect, i => unused(dialect, i) ? idleSlot(dialect)
        : { mode: 1, q: dialect === 'unitree-go' ? POS_STOP_F : 0, dq: 0, tau: 0, kp: 0, kd: Math.min(dialect === 'unitree-go' ? GO2_DAMPING_KD : G1_DAMPING_KD[i], kdLimit) }, { modeMachine });
}
/** Torque off: every slot in mode 0 (Go2 "passive", G1 "Disable"). A robot that stands falls. */
export function torqueOffLowCmd(dialect, { modeMachine } = {}) {
    return lowCmd(dialect, () => OFF_SLOT, { modeMachine });
}

/**
 * The channel's joints against the dialect's motor slots: `slotOf` (name → slot) for every motor; `extra`, joints of
 * the channel that are no LowCmd slot (the G1-Dex3's hand joints travel on Dex3's own topics); `missing`, motors the
 * channel does not name (refused at open: a LowCmd carries every motor).
 */
export function slotsOf(dialect, joints = []) {
    const motors = DIALECTS[dialect].motors, names = new Set(joints.map(j => j?.name));
    return {
        slotOf: new Map(motors.map((n, i) => [n, i])),
        missing: motors.filter(n => !names.has(n)),
        extra: [...names].filter(n => !motors.includes(n))
    };
}

const FIELDS = ['q', 'dq', 'kp', 'kd', 'tau'];
const finite = v => typeof v === 'number' && Number.isFinite(v);
/**
 * Bounds before anything is recorded or sent; refused, never clamped. Every motor of the dialect named once, each with
 * q, dq, kp, kd and tau; q inside the joint's declared min..max; 0 ≤ kp ≤ limits.kp, 0 ≤ kd ≤ limits.kd,
 * |tau| ≤ limits.tau, |dq| ≤ limits.dq. → { targets } (the record's form, float32) or { refusal } (text).
 */
export function admitTargets(dialect, channel, targets) {
    const d = DIALECTS[dialect], limits = channel?.limits ?? {}, joints = new Map((channel?.joints ?? []).map(j => [j.name, j]));
    for (const k of ['kp', 'kd', 'tau', 'dq'])
        if (!finite(limits[k]) || limits[k] < 0)
            return { refusal: `the channel declares no limits.${k}: no joint target goes out without that bound` };
    if (!targets || typeof targets !== 'object' || Array.isArray(targets))
        return { refusal: 'targets is an object: { <joint>: { q, dq, kp, kd, tau } } for every joint' };
    const unknown = Object.keys(targets).filter(n => !d.motors.includes(n));
    if (unknown.length)
        return { refusal: `${unknown.slice(0, 4).join(', ')}: not a ${d.robot} LowCmd motor${unknown.some(n => /hand/.test(n)) ? ' (Dex3 hand joints travel on its own topics, rt/dex3/*/cmd, which this driver does not speak)' : ''}` };
    const out = {};
    for (const name of d.motors) {
        const t = targets[name], j = joints.get(name);
        if (!t || typeof t !== 'object')
            return { refusal: `${name}: missing; one LowCmd carries every motor, so every joint needs q, dq, kp, kd and tau` };
        for (const f of FIELDS)
            if (!finite(t[f]))
                return { refusal: `${name}.${f}: not a finite number` };
        if (!j || !finite(j.min) || !finite(j.max))
            return { refusal: `${name}: the channel declares no range for it` };
        if (t.q < j.min || t.q > j.max)
            return { refusal: `${name}.q ${t.q} rad is outside its range ${j.min}..${j.max}` };
        if (t.kp < 0 || t.kp > limits.kp)
            return { refusal: `${name}.kp ${t.kp} is outside 0..${limits.kp} (limits.kp)` };
        if (t.kd < 0 || t.kd > limits.kd)
            return { refusal: `${name}.kd ${t.kd} is outside 0..${limits.kd} (limits.kd)` };
        if (Math.abs(t.tau) > limits.tau)
            return { refusal: `${name}.tau ${t.tau} N·m is above ${limits.tau} (limits.tau)` };
        if (Math.abs(t.dq) > limits.dq)
            return { refusal: `${name}.dq ${t.dq} rad/s is above ${limits.dq} (limits.dq)` };
        out[name] = Object.fromEntries(FIELDS.map(f => [f, f32(t[f])]));
    }
    return { targets: out };
}
/** One LowCmd from admitted targets: each body motor in servo mode (1) with its target; the rest as Unitree leaves them. */
export function targetsLowCmd(dialect, targets, { modeMachine } = {}) {
    const motors = DIALECTS[dialect].motors;
    return lowCmd(dialect, i => unused(dialect, i) ? idleSlot(dialect) : { mode: 1, ...targets[motors[i]] }, { modeMachine });
}

/**
 * A LowState message (as rosbridge carries it) → `{ joints: { <name>: { q, dq, tau } }, modeMachine? , tick? }`.
 * unitree_go/msg/MotorState and unitree_hg/msg/MotorState both carry q, dq and tau_est; a value rosbridge sent as null
 * (NaN or infinity: message_conversion.py) is null here. `mode_machine` is the G1's type, which its LowCmd repeats.
 */
export function readLowState(dialect, msg) {
    const d = DIALECTS[dialect], states = Array.isArray(msg?.motor_state) ? msg.motor_state : [];
    if (states.length !== (dialect === 'unitree-go' ? 20 : 35))
        throw Error(`a ${dialect} LowState carries ${dialect === 'unitree-go' ? 20 : 35} motor_state slots, not ${states.length}`);
    const val = v => (finite(v) ? v : null);
    const joints = Object.fromEntries(d.motors.map((name, i) => [name, { q: val(states[i]?.q), dq: val(states[i]?.dq), tau: val(states[i]?.tau_est) }]));
    return {
        joints,
        ...(dialect === 'unitree-hg' ? { modeMachine: Number.isInteger(msg.mode_machine) ? msg.mode_machine : 0 } : {}),
        ...(Number.isInteger(msg.tick) ? { tick: msg.tick } : {})
    };
}
