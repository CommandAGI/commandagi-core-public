/**
 * Universal Robots e-Series controllers (UR5e, UR7e …): RTDE for state, URScript on the secondary client interface for
 * motion and stops, one Dashboard Server line for arm power. Pure framing and text, no socket, no Buffer.
 *
 * Sources (read 2026-11-08; every layout below is cited at its function):
 *   [RTDE]   "Real-Time Data Exchange (RTDE) Guide", https://docs.universal-robots.com/tutorials/communication-protocol-tutorials/rtde-guide.html
 *            (no document version; field tables "valid for software 10.12.0 / 5.25.0 and later"; "Network byte order")
 *   [RTDEPY] UR's RTDE_Python_Client_Library at commit 28db033e2cde98f782431452eb810fb76ebad17c (2026-10-02):
 *            https://raw.githubusercontent.com/UniversalRobots/RTDE_Python_Client_Library/28db033e2cde98f782431452eb810fb76ebad17c/rtde/rtde.py
 *            and …/rtde/serialize.py (struct formats ">HB", ">H", ">d", ">IIII", WIRE_TYPE_FORMAT)
 *   [PRIM]   "Primary and Secondary Interfaces", https://docs.universal-robots.com/tutorials/communication-protocol-tutorials/primary-secondary-guide.html
 *            (no document version; covers PolyScope 5.x and X) and UR's Universal_Robots_Client_Library at commit
 *            7766977b39915f6c851c26e4c8cb22d0f640ccaa (include/ur_client_library/primary/primary_parser.h, package_header.h,
 *            comm/bin_parser.h: be32toh, i.e. big-endian; comm/stream.h: the size counts its own 4 bytes)
 *   [SCRIPT] URScript manual, e-Series SW 5.23: https://www.universal-robots.com/manuals/EN/HTML/SW5_23/Content/prod-scriptmanual/all_scripts/
 *            movej_qa14v105t0r.htm, stopj_a.htm, protective_stop.htm, powerdown.htm
 *   [REMOTE] "Remote Control Via TCP/IP", https://www.universal-robots.com/articles/ur-articles/remote-control-via-tcpip/ (modified 2025-12-15):
 *            "In e-Series, there are remote and local modes. When the robot is in the local mode, it is not allowed to receive
 *            URScript commands and the connection to the ports 30001, 30002, and 30003 will be lost."
 *   [DASH]   "Dashboard Server Remote Control Interface e-Series" (© 2009–2022), https://s3-eu-west-1.amazonaws.com/ur-support-site/42728/DashboardServer_e-Series_2022.pdf
 *            (linked from https://www.universal-robots.com/articles/ur/interface-communication/dashboard-server-e-series-port-29999/, modified 2026-03-31)
 *
 * Nothing here was run against a controller. Tests run it against a software fake (tests/workbench/ur-fake.mjs):
 * `verified: loopback`.
 */
/** [RTDE] "The RTDE interface is by default available on TCP port 30004". [PRIM] 30002 is the secondary interface. [DASH] 29999. */
export const RTDE_PORT = 30004;
export const SECONDARY_PORT = 30002;
export const DASHBOARD_PORT = 29999;
/** [RTDEPY] rtde.py class Command: the package type is one ASCII letter. */
export const RTDE = Object.freeze({
    REQUEST_PROTOCOL_VERSION: 86, // 'V'
    GET_URCONTROL_VERSION: 118, // 'v'
    TEXT_MESSAGE: 77, // 'M'
    DATA_PACKAGE: 85, // 'U'
    SETUP_OUTPUTS: 79, // 'O'
    SETUP_INPUTS: 73, // 'I'
    START: 83, // 'S'
    PAUSE: 80 // 'P'
});
export const PROTOCOL_VERSION = 2;
/** [RTDEPY] serialize.py WIRE_TYPE_FORMAT: wire type → [bytes per item, items]. [RTDE] lists the same names. */
const WIRE = Object.freeze({
    BOOL: [1, 1], UINT8: [1, 1], INT32: [4, 1], UINT32: [4, 1], UINT64: [8, 1], DOUBLE: [8, 1],
    VECTOR3D: [8, 3], VECTOR6D: [8, 6], VECTOR6INT32: [4, 6], VECTOR6UINT32: [4, 6]
});
export const WIRE_TYPES = Object.freeze(Object.keys(WIRE));
/** The outputs this driver asks for. Types per [RTDE]'s output table. The guide points from safety_mode to
 * safety_status, but safety_status's table is for 5.25.0 and later; safety_mode and safety_status_bits are on the
 * controllers before it too. */
export const OUTPUTS = Object.freeze(['timestamp', 'actual_q', 'actual_qd', 'robot_mode', 'safety_mode', 'runtime_state', 'safety_status_bits']);
/** [RTDE] robot_mode (INT32), as listed for 10.12.0 / 5.25.0 and later. */
export const ROBOT_MODES = Object.freeze({ 0: 'disconnected', 1: 'confirm safety', 2: 'booting', 3: 'power off', 4: 'power on', 5: 'idle', 6: 'backdrive', 7: 'running', 8: 'updating', 9: 'powering off', 10: 'arm booting', 11: 'arm updating' });
/** [RTDE] runtime_state (UINT32). */
export const RUNTIME_STATES = Object.freeze({ 0: 'stopping', 1: 'stopped', 2: 'running', 3: 'pausing', 4: 'paused', 5: 'resuming', 6: 'retracting' });
/** [RTDE] safety_status_bits, bits 0–11 in the order the guide lists them (it gives no number per bit; this is that order). */
export const SAFETY_BITS = Object.freeze(['normal mode', 'reduced mode', 'protective stopped', 'recovery mode', 'safeguard stopped', 'system emergency stopped', 'robot emergency stopped', 'emergency stopped', 'violation', 'fault', 'stopped due to safety', '3PE input active']);
export const safetyFlags = bits => SAFETY_BITS.filter((_, i) => (bits >>> i) & 1);
const text = new TextEncoder(), untext = new TextDecoder('utf-8');
const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
/**
 * One RTDE package. [RTDE] "All packages use the header": package size (uint16_t), package type (uint8_t); [RTDEPY]
 * rtde.py __sendall: size = calcsize(">HB") + len(payload), so the size counts the 3 header bytes.
 */
export function encodeRtde(type, payload = new Uint8Array(0)) {
    const size = 3 + payload.length;
    if (size > 0xffff)
        throw Error('an RTDE package is at most 65535 bytes');
    const out = new Uint8Array(size);
    view(out).setUint16(0, size);
    out[2] = type;
    out.set(payload, 3);
    return out;
}
/** Split whole RTDE packages off a buffer → { packages: [{ type, payload }], rest }. A size below 3 cannot be a package. */
export function decodeRtde(buffer) {
    const packages = [];
    let at = 0;
    while (buffer.length - at >= 3) {
        const size = (buffer[at] << 8) | buffer[at + 1];
        if (size < 3)
            throw Error(`RTDE package declares size ${size}; the header alone is 3 bytes`);
        if (buffer.length - at < size)
            break;
        packages.push({ type: buffer[at + 2], payload: buffer.slice(at + 3, at + size) });
        at += size;
    }
    return { packages, rest: buffer.slice(at) };
}
/** [RTDE] RTDE_REQUEST_PROTOCOL_VERSION, client → controller: protocol version (uint16_t). [RTDEPY] struct.pack(">H", version). */
export function requestProtocolVersion(version = PROTOCOL_VERSION) {
    const p = new Uint8Array(2);
    view(p).setUint16(0, version);
    return encodeRtde(RTDE.REQUEST_PROTOCOL_VERSION, p);
}
/** [RTDE] RTDE_GET_URCONTROL_VERSION, START and PAUSE: the header only. */
export const getControllerVersion = () => encodeRtde(RTDE.GET_URCONTROL_VERSION);
export const start = () => encodeRtde(RTDE.START);
export const pause = () => encodeRtde(RTDE.PAUSE);
/**
 * [RTDE] RTDE_CONTROL_PACKAGE_SETUP_OUTPUTS (protocol 2), client → controller: output frequency (double), variable names
 * (string). [RTDEPY] struct.pack(">d", frequency) + ",".join(variables). [RTDE] "the frequency must be between 1 and 500 Hz".
 */
export function setupOutputs(frequency, names) {
    if (typeof frequency !== 'number' || !(frequency >= 1 && frequency <= 500))
        throw Error('the RTDE output frequency is 1..500 Hz');
    if (!names.length || names.some(n => !/^[a-z0-9_]+$/.test(n)))
        throw Error('RTDE output names are lower-case words');
    const words = text.encode(names.join(',')), p = new Uint8Array(8 + words.length);
    view(p).setFloat64(0, frequency);
    p.set(words, 8);
    return encodeRtde(RTDE.SETUP_OUTPUTS, p);
}
/** [RTDE] the controller's answer to REQUEST_PROTOCOL_VERSION, START and PAUSE: accepted (uint8_t), 1 success, 0 failed. [RTDEPY] payload must be 1 byte. */
export function readAccepted(payload) {
    if (payload.length !== 1)
        throw Error(`an RTDE accepted answer is 1 byte, not ${payload.length}`);
    return payload[0] === 1;
}
/** [RTDE] RTDE_GET_URCONTROL_VERSION, controller → client: major, minor, bugfix, build (uint32_t each). [RTDEPY] ">IIII", 16 bytes. */
export function readControllerVersion(payload) {
    if (payload.length !== 16)
        throw Error(`the controller version is 16 bytes, not ${payload.length}`);
    const v = view(payload), [major, minor, bugfix, build] = [0, 4, 8, 12].map(i => v.getUint32(i));
    return { major, minor, bugfix, build, text: `${major}.${minor}.${bugfix}.${build}` };
}
/**
 * [RTDE] SETUP_OUTPUTS, controller → client: output recipe id (uint8_t), variable types (string, comma separated).
 * "If a variable is not available, then the variable type will be "NOT_FOUND"" and the recipe id is 0; IN_USE is the
 * inputs' refusal. A recipe with any of them, or with another count of types than names asked, is refused here.
 */
export function readRecipe(payload, names) {
    if (payload.length < 1)
        throw Error('the RTDE recipe answer is empty');
    const id = payload[0], types = untext.decode(payload.subarray(1)).split(',');
    const bad = types.map((t, i) => [names[i], t]).filter(([, t]) => !WIRE[t]);
    if (bad.length)
        throw Error(`the controller refused the RTDE outputs: ${bad.map(([n, t]) => `${n ?? '?'} ${t}`).join(', ')}`);
    if (types.length !== names.length)
        throw Error(`the controller answered ${types.length} types for ${names.length} outputs`);
    if (id === 0)
        throw Error('the controller answered recipe id 0 (not valid)');
    return { id, names: [...names], types, size: 1 + types.reduce((s, t) => s + WIRE[t][0] * WIRE[t][1], 0) };
}
const readItem = (v, at, type) => {
    switch (type) {
        case 'BOOL': return v.getUint8(at) !== 0;
        case 'UINT8': return v.getUint8(at);
        case 'INT32': case 'VECTOR6INT32': return v.getInt32(at);
        case 'UINT32': case 'VECTOR6UINT32': return v.getUint32(at);
        case 'UINT64': { const n = v.getBigUint64(at); return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : String(n); }
        default: return v.getFloat64(at);
    }
};
/**
 * [RTDE] RTDE_DATA_PACKAGE: recipe id (uint8_t), then the variables in the types SETUP_OUTPUTS returned, network byte
 * order. [RTDEPY] DataConfig.unpack_recipe builds fmt ">B" + one struct char per item. A package of another recipe or
 * size is refused: it would be read as the wrong values.
 */
export function decodeData(payload, recipe) {
    if (payload.length !== recipe.size)
        throw Error(`an RTDE data package of this recipe is ${recipe.size} bytes, not ${payload.length}`);
    if (payload[0] !== recipe.id)
        throw Error(`RTDE data package of recipe ${payload[0]}, expected ${recipe.id}`);
    const v = view(payload), values = {};
    let at = 1;
    recipe.types.forEach((type, i) => {
        const [bytes, n] = WIRE[type], items = Array.from({ length: n }, (_, k) => readItem(v, at + k * bytes, type));
        values[recipe.names[i]] = n === 1 ? items[0] : items;
        at += bytes * n;
    });
    return values;
}
/** [RTDE] RTDE_TEXT_MESSAGE (protocol 2): message length (uint8_t), message, source length (uint8_t), source, warning level (uint8_t). [RTDEPY] serialize.Message levels. */
export const MESSAGE_LEVELS = Object.freeze({ 0: 'exception', 1: 'error', 2: 'warning', 3: 'info' });
export function readTextMessage(payload) {
    const n = payload[0];
    if (payload.length < 1 || payload.length < 1 + n + 1)
        throw Error('RTDE text message shorter than its declared message');
    const m = payload[1 + n];
    if (payload.length !== 1 + n + 1 + m + 1)
        throw Error('RTDE text message length does not add up');
    return { message: untext.decode(payload.subarray(1, 1 + n)), source: untext.decode(payload.subarray(2 + n, 2 + n + m)), level: MESSAGE_LEVELS[payload[2 + n + m]] ?? `level ${payload[2 + n + m]}` };
}
/** [PRIM] message types. */
export const PRIMARY = Object.freeze({ ROBOT_STATE: 16, ROBOT_MESSAGE: 20, VERSION: 3 });
/** Larger than any primary message seen in practice; a bigger size is a broken stream, not a message to wait for. */
const PRIMARY_MAX = 1 << 20;
/**
 * Split whole primary/secondary-interface messages off a buffer → { messages: [{ type, body }], rest }.
 * [PRIM] "All messages and sub-packages contain a length field at the beginning, followed by a type field":
 * messageSize (uint32_t), messageType (uint8_t). The size counts its own 4 bytes ([PRIM] client library comm/stream.h
 * reads the size, then size − 4 more bytes) and is big-endian (bin_parser.h be32toh; the guide does not say).
 */
export function decodePrimary(buffer) {
    const messages = [];
    let at = 0;
    while (buffer.length - at >= 5) {
        const size = view(buffer.subarray(at)).getUint32(0);
        if (size < 5 || size > PRIMARY_MAX)
            throw Error(`secondary interface message declares size ${size}`);
        if (buffer.length - at < size)
            break;
        messages.push({ type: buffer[at + 4], body: buffer.slice(at + 5, at + size) });
        at += size;
    }
    return { messages, rest: buffer.slice(at) };
}
/**
 * [PRIM] Version Message, "the first package sent on both the primary and secondary client interfaces": after the
 * header (type 20), timestamp (uint64_t), source (int8_t), robotMessageType (char, 3), projectNameSize (char),
 * projectName, majorVersion (uint8_t), minorVersion (uint8_t), bugfixVersion (int32_t), buildNumber (int32_t),
 * buildDate (the rest). The client library's version_message.cpp parses the same order. → null for another message.
 */
export function readVersionMessage({ type, body }) {
    if (type !== PRIMARY.ROBOT_MESSAGE || body.length < 10 || body[9] !== PRIMARY.VERSION)
        return null;
    const n = body[10];
    if (body.length < 11 + n + 10)
        throw Error('version message shorter than its project name and numbers');
    const v = view(body), at = 11 + n;
    return {
        project: untext.decode(body.subarray(11, at)),
        major: body[at], minor: body[at + 1], bugfix: v.getInt32(at + 2), build: v.getInt32(at + 6),
        date: untext.decode(body.subarray(at + 10)).replace(/\0+$/, '')
    };
}
/** A number as URScript reads it: plain decimals, at most 6 places (a µrad), never an exponent. */
export function num(x) {
    if (typeof x !== 'number' || !Number.isFinite(x))
        throw Error('URScript numbers must be finite');
    const r = Math.round(x * 1e6) / 1e6;
    return String(Object.is(r, -0) ? 0 : r);
}
/**
 * [SCRIPT] movej(q, a=1.4, v=1.05, t=0, r=0): q joint positions, a "joint acceleration of leading axis [rad/s^2]",
 * v "joint speed of leading axis [rad/s]"; t=0 so a and v hold, r=0 so the arm stops at the point. The manual's
 * example: `movej([0,1.57,-1.57,3.14,-1.57,1.57], a=1.4, v=1.05, t=0, r=0)`. One line ending in "\n": UR's socket
 * tutorial (https://docs.universal-robots.com/tutorials/urscript-tutorials/socket-communication.html) says the command
 * "will not execute without" it.
 */
export const movejLine = (q, a, v) => `movej([${q.map(num).join(',')}], a=${num(a)}, v=${num(v)}, t=0, r=0)\n`;
/** [SCRIPT] stopj(a): "Decelerate joint speeds to zero", a "joint acceleration [rad/s^2] (of leading axis)"; example `stopj(2)`. Not a safety-rated stop. */
export const stopjLine = a => `stopj(${num(a)})\n`;
/** [SCRIPT] protective_stop(): "Trigger a protective stop, pausing the program and stopping motion on the planned trajectory." */
export const PROTECTIVE_STOP_LINE = 'protective_stop()\n';
/**
 * URScript has no torque-off. Its only power function, [SCRIPT] powerdown(), would "Shut down the robot, and power off
 * the robot and controller": more than torque off, and nothing could answer afterwards. The nearest documented act is
 * [DASH] `power off` ("Powers off the robot arm", reply "Powering off", only in remote control, since 5.0.0): the arm's
 * motors are no longer powered and its brakes hold. "Each command should be terminated by a '\n'" (the 29999 article).
 */
export const DASHBOARD_POWER_OFF = 'power off\n';
export const DASHBOARD_POWERING_OFF = 'Powering off';
/** [SCRIPT] stopj's example deceleration, 2 rad/s². */
export const STOP_ACCELERATION = 2;
/** [SCRIPT] movej's default speed and acceleration: used when a command names none and the channel's caps allow them. */
export const DEFAULT_SPEED = 1.05, DEFAULT_ACCELERATION = 1.4;
/**
 * The URScript line for a `joints` record, checked against the channel's declared bounds and never clamped:
 *   channel.joints  [{ name, min, max }] in UR's order (base … wrist 3), radians; six, as movej takes six
 *   channel.limits  { speed (rad/s), acceleration (rad/s²) }: both required for any move
 *   record          { verb: 'joints', joints: { <name>: rad, … every joint }, speed?, acceleration? }
 * → { line, q, speed, acceleration, label }. Each refusal names what was wrong and that nothing was sent.
 */
export function commandFor(record, channel = {}) {
    if (record?.verb !== 'joints')
        throw Error(`unknown UR verb ${record?.verb}; use joints, stop, protective-stop, torque (on: false)`);
    const joints = channel.joints ?? [], limits = channel.limits ?? {};
    if (joints.length !== 6)
        throw Error(`this channel declares ${joints.length} joints; a UR arm's movej takes 6. Not sent`);
    const asked = record.joints;
    if (!asked || typeof asked !== 'object' || Array.isArray(asked))
        throw Error('joints is an object of joint name → radians. Not sent');
    const unknown = Object.keys(asked).filter(k => !joints.some(j => j.name === k));
    if (unknown.length)
        throw Error(`unknown joint ${unknown.join(', ')}; this channel has ${joints.map(j => j.name).join(', ')}. Not sent`);
    const q = joints.map(j => {
        const x = asked[j.name];
        if (x === undefined)
            throw Error(`joint ${j.name} is missing: a move names every joint. Not sent`);
        if (typeof x !== 'number' || !Number.isFinite(x))
            throw Error(`joint ${j.name}: ${x} is not a number of radians. Not sent`);
        if ((typeof j.min === 'number' && x < j.min) || (typeof j.max === 'number' && x > j.max))
            throw Error(`joint ${j.name}: ${x} rad is outside the declared ${j.min}..${j.max} rad. Not sent`);
        return x;
    });
    const capped = (value, cap, fallback, what, unit) => {
        if (typeof cap !== 'number' || !(cap > 0))
            throw Error(`this channel declares no limits.${what}; a move needs one. Not sent`);
        const x = value ?? Math.min(cap, fallback);
        if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0)
            throw Error(`${what} must be a positive number (${unit}). Not sent`);
        if (x > cap)
            throw Error(`${what} ${x} ${unit} is above this channel's cap of ${cap} ${unit}. Not sent`);
        return x;
    };
    const speed = capped(record.speed, limits.speed, DEFAULT_SPEED, 'speed', 'rad/s');
    const acceleration = capped(record.acceleration, limits.acceleration, DEFAULT_ACCELERATION, 'acceleration', 'rad/s²');
    return { line: movejLine(q, acceleration, speed), q, speed, acceleration, label: `movej ${q.map(num).join(' ')} @ ${num(speed)} rad/s, ${num(acceleration)} rad/s²` };
}
