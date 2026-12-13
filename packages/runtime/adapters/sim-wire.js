/**
 * THE SIMULATION SESSION OVER A SOCKET (docs/formats.md § where a session runs): the host's messages (sim-host.js) as
 * WebSocket messages, for a session whose host is a server place: a Durable Object, a container. The session
 * (sim-session.js) does not change: `socketPort(url)` is the port it takes, and `serveSimHost(socket, …)` is the host's
 * side. Same messages, same commands, same save.
 *
 * One message is one binary WebSocket message: a u32 (little-endian) length, that many bytes of JSON, then the message's
 * typed arrays one after another, each at a multiple of 8 bytes. In the JSON each array is { $a: <index>, t: <its
 * type> }. A frame's arrays are copied onto the socket (it shares no memory), so the port drops what a worker's port
 * would hand back (`took`'s buffer).
 */
const TYPES = { Float64Array, Float32Array, Int32Array, Uint32Array, Uint8Array, Int16Array, Uint16Array, Int8Array, Uint8ClampedArray };
const enc = new TextEncoder(), dec = new TextDecoder();
/** A message → the bytes of one WebSocket message. */
export function encodeMessage(m) {
    const arrays = [];
    const json = JSON.stringify(m, (_, v) => {
        if (ArrayBuffer.isView(v) && TYPES[v.constructor.name]) {
            arrays.push(v);
            return { $a: arrays.length - 1, t: v.constructor.name, n: v.length };
        }
        return v instanceof ArrayBuffer ? undefined : v;
    });
    const head = enc.encode(json), at = [];
    let n = pad(4 + head.length);
    for (const a of arrays) {
        at.push(n);
        n += pad(a.byteLength);
    }
    const out = new Uint8Array(n);
    new DataView(out.buffer).setUint32(0, head.length, true);
    out.set(head, 4);
    arrays.forEach((a, i) => out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at[i]));
    return out;
}
const pad = n => Math.ceil(n / 8) * 8;
/** The bytes of one WebSocket message → the message, its arrays their own copies. */
export function decodeMessage(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data), len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
    const raw = JSON.parse(dec.decode(bytes.subarray(4, 4 + len))), list = [];
    const isArray = v => v && typeof v === 'object' && typeof v.$a === 'number' && typeof v.t === 'string' && Number.isInteger(v.n);
    (function walk(v) {
        if (isArray(v))
            list[v.$a] = v;
        else if (v && typeof v === 'object')
            Object.values(v).forEach(walk);
    })(raw);
    // The arrays follow the JSON in their index order, each at a multiple of 8 bytes.
    const made = [];
    let at = pad(4 + len);
    for (let i = 0; i < list.length; i++) {
        const a = list[i], T = TYPES[a?.t];
        if (!T)
            throw Error('a simulation message names an array it does not carry');
        const size = a.n * T.BYTES_PER_ELEMENT;
        if (at + size > bytes.byteLength)
            throw Error('a simulation message is shorter than the arrays it names');
        made.push(new T(bytes.slice(at, at + size).buffer));
        at += pad(size);
    }
    const revive = v => isArray(v) ? made[v.$a] : Array.isArray(v) ? v.map(revive) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])) : v;
    return revive(raw);
}
/**
 * The port a session takes (`openSimSession({ port: () => socketPort(url) })`) when its host is a server place.
 * `connect(url)` → a WebSocket (the platform's global by default; a Worker passes its own). Messages sent before the
 * socket opens wait for it, in order.
 */
export function socketPort(url, { connect = u => new WebSocket(u) } = {}) {
    const ws = connect(url), waiting = [];
    let ended = false;
    ws.binaryType = 'arraybuffer';
    const port = {
        onmessage: null, onerror: null, socket: ws,
        postMessage(m) {
            const out = m.type === 'took' ? { type: 'took' } : m;
            if (ws.readyState === 1)
                ws.send(encodeMessage(out));
            else if (ws.readyState === 0)
                waiting.push(out);
        },
        terminate() { ended = true; if (ws.readyState <= 1) ws.close(1000, 'session closed'); }
    };
    ws.addEventListener('open', () => { for (const m of waiting.splice(0)) ws.send(encodeMessage(m)); });
    ws.addEventListener('message', e => {
        let m;
        try {
            m = decodeMessage(e.data);
        }
        catch (err) {
            port.onerror?.({ message: `the simulation host sent what this session cannot read: ${err.message}` });
            return;
        }
        port.onmessage?.({ data: m });
    });
    ws.addEventListener('error', () => !ended && port.onerror?.({ message: `the simulation host at ${String(url).replace(/\?.*$/, '')} could not be reached` }));
    ws.addEventListener('close', e => { if (!ended && e.code !== 1000) port.onerror?.({ message: `the simulation host closed the session: ${e.reason || e.code}` }); });
    return port;
}
