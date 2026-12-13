/**
 * The rosbridge protocol v2 (rosbridge_suite, JSON over a WebSocket), as its own specification writes it:
 * ROSBRIDGE_PROTOCOL.md at RobotWebTools/rosbridge_suite@beb8018cf7bf39f3802d24b68d6cf35337dc79b9 (branch ros2,
 * "rosbridge v2.1.0 Protocol Specification"). Pure: envelopes, ids and the check of what the server sends; no socket.
 *
 * - §1: a message is an object with a string `op`; an optional string `id` names an interaction, not one message.
 * - §4.3: the topic ops this host uses: advertise, unadvertise, publish (both ways), subscribe, unsubscribe.
 * - §4.2: `qos` on advertise and subscribe (v2.1.0). A server before 2.1.0 ignores it and reads
 *   `latch`, which 2.1.0 still takes, so a command topic's advertise carries both: `latch: false` keeps such a server's publisher volatile.
 *   Without either, rosbridge's own publishers are transient local (§4.2.2): a subscriber that joins late would get
 *   the last command again. A velocity or joint command must never be delivered late, so command topics are volatile.
 * - §3.1: the server sends uint8[] and char[] fields (fixed arrays too: rosbridge_library message_conversion.py
 *   `ros_binary_types_list_braces` at the same commit) as base64 strings; a client may send a list of numbers.
 * - `status` (level, msg, id) is the server's log op of the ROS 1 era (ROSBRIDGE_PROTOCOL.md at tag 1.3.2, § 3.2.2);
 *   the ROS 2 server at the commit above logs to its node instead (protocol.py `log`). It is read when it comes.
 * - The server does not answer a publish. Nothing in this protocol says a message reached a subscriber.
 */
export const SPEC = 'rosbridge v2.1.0 (RobotWebTools/rosbridge_suite@beb8018cf7bf39f3802d24b68d6cf35337dc79b9, ROSBRIDGE_PROTOCOL.md)';
export const DEFAULT_PORT = 9090;
/** The QoS of a command topic: only the newest message, reliable, never kept for a late subscriber (§4.2.1). */
export const COMMAND_QOS = Object.freeze({ history: 'keep_last', depth: 1, reliability: 'reliable', durability: 'volatile' });
const TOKEN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_]*\/(?:(?:msg|srv|action)\/)?[A-Za-z][A-Za-z0-9_]*$/;

/**
 * An absolute topic name from a robot namespace and a relative name (`platform/joint_states`). A strict subset of ROS 2
 * names: tokens of letters, digits and underscores that do not start with a digit, joined by single slashes.
 */
export function topicName(namespace, relative) {
    const parts = [...String(namespace ?? '').split('/'), ...String(relative ?? '').split('/')].filter(Boolean);
    if (!parts.length || !parts.every(p => TOKEN.test(p)))
        throw Error(`"${[namespace, relative].filter(Boolean).join('/')}" is not a ROS 2 topic name this host sends (letters, digits and underscores between slashes)`);
    return `/${parts.join('/')}`;
}
function checkTopic(topic) {
    if (typeof topic !== 'string' || !/^(\/[A-Za-z_][A-Za-z0-9_]*)+$/.test(topic))
        throw Error(`"${topic}" is not an absolute ROS 2 topic name`);
    return topic;
}
function checkType(type) {
    if (typeof type !== 'string' || !TYPE.test(type))
        throw Error(`"${type}" is not a ROS interface type (package/msg/Name, §4.1)`);
    return type;
}

/** Ids for the interactions of one client: `<op>:<topic>:<n>`, unique per connection. */
export function createIds() {
    let n = 0;
    return (op, topic) => `${op}:${topic}:${++n}`;
}

/** §4.3.1. `qos` is §4.2.1's object; `latch: false` is the same choice for a server older than v2.1.0. */
export function advertise({ topic, type, id, qos }) {
    return { op: 'advertise', ...(id ? { id } : {}), topic: checkTopic(topic), type: checkType(type), ...(qos ? { qos, latch: qos.durability === 'transient_local' } : {}) };
}
/** §4.3.2 */
export function unadvertise({ topic, id }) {
    return { op: 'unadvertise', ...(id ? { id } : {}), topic: checkTopic(topic) };
}
/** §4.3.3, client to server, on a topic this client advertised. */
export function publish({ topic, msg, id }) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg))
        throw Error('publish carries a message object (§4.3.3 msg)');
    return { op: 'publish', ...(id ? { id } : {}), topic: checkTopic(topic), msg };
}
/** §4.3.4. `throttle_rate` (ms between messages) and `queue_length` keep a fast topic to what the host can read. */
export function subscribe({ topic, type, id, throttleRate, queueLength, qos }) {
    const ints = { throttle_rate: throttleRate, queue_length: queueLength };
    for (const [k, v] of Object.entries(ints))
        if (v !== undefined && !(Number.isInteger(v) && v >= 0))
            throw Error(`${k} is a whole number of ${k === 'throttle_rate' ? 'ms' : 'messages'} (§4.3.4)`);
    return {
        op: 'subscribe', ...(id ? { id } : {}), topic: checkTopic(topic), type: checkType(type),
        ...(throttleRate !== undefined ? { throttle_rate: throttleRate } : {}), ...(queueLength !== undefined ? { queue_length: queueLength } : {}), ...(qos ? { qos } : {})
    };
}
/** §4.3.5 */
export function unsubscribe({ topic, id }) {
    return { op: 'unsubscribe', ...(id ? { id } : {}), topic: checkTopic(topic) };
}

/**
 * One text message from the server → `{ op, … }`, checked as far as this host reads it. Throws with the reason for
 * text that is not a rosbridge message (§1), a publish without a topic or message object (§4.3.3), or a status without
 * its level and text (1.3.2 § 3.2.2). Other ops come back as they are: the caller ignores what it did not ask for.
 */
export function parseIncoming(text) {
    let m;
    try {
        m = JSON.parse(text);
    }
    catch {
        throw Error('not JSON');
    }
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.op !== 'string')
        throw Error('not a rosbridge message: no string "op" (§1)');
    if (m.id !== undefined && typeof m.id !== 'string')
        throw Error('a rosbridge "id" is a string (§1)');
    if (m.op === 'publish' && (typeof m.topic !== 'string' || !m.msg || typeof m.msg !== 'object' || Array.isArray(m.msg)))
        throw Error('a publish without a topic or a message object (§4.3.3)');
    if (m.op === 'status' && (typeof m.level !== 'string' || typeof m.msg !== 'string'))
        throw Error('a status without its level and text');
    return m;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** A uint8[] field as rosbridge sends it (§3.1: a base64 string) or as a client may (a list of numbers) → Uint8Array. */
export function bytesOf(value) {
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
        if (![...value].every(v => Number.isInteger(v) && v >= 0 && v <= 255))
            throw Error('a uint8[] list holds whole numbers 0..255');
        return Uint8Array.from(value);
    }
    if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value))
        throw Error('a uint8[] field is base64 or a list of numbers (§3.1)');
    const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0, all = new Uint8Array(value.length / 4 * 3);
    for (let i = 0; i < value.length; i += 4) {
        const n = [0, 1, 2, 3].reduce((acc, k) => (acc << 6) | (value[i + k] === '=' ? 0 : B64.indexOf(value[i + k])), 0);
        all.set([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff], i / 4 * 3);
    }
    return all.subarray(0, all.length - pad);
}
/** Uint8Array → base64, as the server writes a uint8[] field (§3.1). */
export function base64Of(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
        s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
    }
    return s;
}
