/**
 * A WebSocket's server side (RFC 6455) on a request Node's http server upgraded, with no dependency: the LAN relay's
 * device sockets (./drivers/lan-relay.mjs), a live session's page socket (./realtime.mjs), the G1 bridge, and the 3D
 * design service's document sessions (packages/applets/3d-design/eval/src/session.ts) speak it.
 */
import { createHash } from 'node:crypto';
/** The largest message read by default: a realtime base64 frame of a camera (about 100 KB) fits many times over. */
const MAX_MESSAGE = 16 * 1024 * 1024;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/**
 * The server side of one WebSocket (RFC 6455) on an upgraded request: text and binary messages in and out, ping
 * answered, close. → { onText(fn), onBinary(fn), onClose(fn), send(object), sendText(text), sendBinary(bytes),
 * close(code), open } or null (not a WebSocket).
 *
 * `protocol`: the subprotocol this server speaks. A browser that offers subprotocols fails a socket whose answer names
 * none, so it is named in the answer when the client offered it. `maxMessage`: the largest message read (bytes).
 *
 * @param {any} req
 * @param {any} socket
 * @param {any} head
 * @param {{ protocol?: string | null, maxMessage?: number }} [options]
 */
export function acceptSocket(req, socket, head, options = {}) {
    const { protocol = null, maxMessage = MAX_MESSAGE } = options;
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return null;
    }
    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(s => s.trim());
    const named = protocol && offered.includes(protocol) ? [`Sec-WebSocket-Protocol: ${protocol}`] : [];
    socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${createHash('sha1').update(key + WS_GUID).digest('base64')}`, ...named, '', ''].join('\r\n'));
    socket.setNoDelay(true);
    const texts = new Set(), binaries = new Set(), closes = new Set();
    let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0), parts = [], partsLen = 0, partOp = 0, closed = false;
    const frame = (op, payload) => {
        const n = payload.length, h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.alloc(10);
        if (n >= 65536) {
            h[0] = 0x80 | op;
            h[1] = 127;
            h.writeBigUInt64BE(BigInt(n), 2);
        }
        socket.write(Buffer.concat([h, payload]));
    };
    const gone = code => {
        if (closed)
            return;
        closed = true;
        for (const f of closes)
            f(code);
    };
    const end = (code = 1000) => {
        if (closed)
            return;
        try {
            const p = Buffer.alloc(2);
            p.writeUInt16BE(code);
            frame(8, p);
        }
        catch { /* the socket is already gone */ }
        socket.end();
        gone(code);
    };
    function parse() {
        while (!closed && buf.length >= 2) {
            const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
            let len = buf[1] & 0x7f, at = 2;
            if (len === 126) {
                if (buf.length < 4)
                    return;
                len = buf.readUInt16BE(2);
                at = 4;
            }
            else if (len === 127) {
                if (buf.length < 10)
                    return;
                const big = buf.readBigUInt64BE(2);
                if (big > BigInt(maxMessage))
                    return end(1009);
                len = Number(big);
                at = 10;
            }
            // A client masks every frame it sends (RFC 6455 § 5.1).
            if (!masked)
                return end(1002);
            if (len > maxMessage)
                return end(1009);
            if (buf.length < at + 4 + len)
                return;
            const mask = buf.subarray(at, at + 4), payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
            for (let i = 0; i < payload.length; i++)
                payload[i] ^= mask[i & 3];
            buf = buf.subarray(at + 4 + len);
            if (op === 8)
                return end(1000);
            if (op === 9) {
                frame(10, payload);
                continue;
            }
            if (op === 10)
                continue;
            if (op === 1 || op === 2) {
                partOp = op;
                parts = [payload];
                partsLen = len;
            }
            else if (op === 0 && partOp) {
                parts.push(payload);
                partsLen += len;
            }
            else
                return end(1002);
            if (partsLen > maxMessage)
                return end(1009);
            if (!fin)
                continue;
            const message = Buffer.concat(parts), text = partOp === 1;
            parts = [];
            partsLen = 0;
            partOp = 0;
            if (text)
                for (const f of texts)
                    f(message.toString('utf8'));
            else
                for (const f of binaries)
                    f(message);
        }
    }
    socket.on('data', chunk => { buf = buf.length ? Buffer.concat([buf, chunk]) : chunk; parse(); });
    socket.on('close', () => gone(1006));
    socket.on('error', () => socket.destroy());
    // What came with the upgrade is read once the caller has its listeners on.
    queueMicrotask(parse);
    return {
        onText(fn) { texts.add(fn); },
        onBinary(fn) { binaries.add(fn); },
        onClose(fn) { closes.add(fn); },
        send(message) {
            if (!closed)
                frame(1, Buffer.from(JSON.stringify(message)));
        },
        sendText(text) {
            if (!closed)
                frame(1, Buffer.from(text));
        },
        sendBinary(bytes) {
            if (!closed)
                frame(2, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        },
        close: end,
        get open() { return !closed; }
    };
}
