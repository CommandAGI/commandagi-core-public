/**
 * One WebSocket to a rosbridge server (rosbridge v2, packages/domain/world/protocols/rosbridge.js), with Node's own
 * WebSocket. The host drivers of ROS 2 robots (./ros2-rosbridge.mjs, ./unitree-sdk2-rosbridge.mjs) speak through it.
 *
 * - advertise, publish, subscribe; every message the server sends on a subscribed topic goes to that topic's handler.
 * - A lost link is reported once (`onLost(reason)`): the socket closed or failed, or a watched topic was silent for
 *   longer than its limit. After that every publish throws and nothing reconnects or resends: a new session goes on.
 * - rosbridge does not answer a publish: a sent message says only that it left this host.
 */
import * as rb from '../../../domain/world/protocols/rosbridge.js';
const refuse = (message, extra) => Object.assign(Error(message), extra);

/** A ws:// or wss:// address; a bare host:port gets ws:// and a host alone rosbridge's port 9090. */
export function rosbridgeUrl(value) {
    const named = String(value ?? '').trim();
    if (!named)
        throw refuse('the rosbridge address is required (ws://host:9090)');
    let url;
    try {
        url = new URL(/^[a-z]+:\/\//i.test(named) ? named : `ws://${named}`);
    }
    catch {
        throw refuse(`"${named}" is not a rosbridge address (ws://host:9090)`);
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:')
        throw refuse(`rosbridge speaks over a WebSocket: ws:// or wss://, not ${url.protocol}`);
    if (!url.port && url.protocol === 'ws:')
        url.port = String(rb.DEFAULT_PORT);
    return url.toString();
}

export async function openRosbridge({ url, connectMs = 5000, onLost = () => { }, onLog = () => { }, onStatus = () => { } }) {
    const address = rosbridgeUrl(url);
    const nextId = rb.createIds(), handlers = new Map(), watches = new Map();
    let lost = null, closed = false, watchTimer = null;
    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
        const limit = setTimeout(() => { try {
            socket.close();
        }
        catch { /* never opened */ } reject(refuse(`no rosbridge at ${address} within ${connectMs} ms`)); }, connectMs);
        limit.unref?.();
        socket.addEventListener('open', () => { clearTimeout(limit); resolve(); }, { once: true });
        socket.addEventListener('error', () => { clearTimeout(limit); reject(refuse(`cannot open ${address}: check the address and that rosbridge_server runs there`)); }, { once: true });
    });
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        clearInterval(watchTimer);
        try {
            socket.close();
        }
        catch { /* already closed */ }
        onLost(reason);
    }
    socket.addEventListener('message', event => {
        if (typeof event.data !== 'string')
            return void onLog('! a binary rosbridge message (none was asked for): ignored');
        let m;
        try {
            m = rb.parseIncoming(event.data);
        }
        catch (e) {
            return void onLog(`! not a rosbridge message (${e.message}): ${event.data.slice(0, 80)}`);
        }
        if (m.op === 'publish') {
            const w = watches.get(m.topic);
            if (w)
                w.at = Date.now();
            return void handlers.get(m.topic)?.(m.msg);
        }
        if (m.op === 'status')
            return void onStatus(m);
    });
    socket.addEventListener('close', () => lose('the rosbridge connection closed'));
    socket.addEventListener('error', () => lose('the rosbridge connection failed'));
    function send(message) {
        if (lost)
            throw refuse(`link lost: ${lost}; open a new session to go on (nothing is resent)`, { status: 502 });
        if (closed)
            throw refuse('the session is closed', { status: 502 });
        try {
            socket.send(JSON.stringify(message));
        }
        catch (e) {
            lose(`the send failed (${e.message})`);
            throw refuse(`link lost: ${lost}; open a new session to go on (nothing is resent)`, { status: 502 });
        }
    }
    const link = {
        address,
        get lost() { return lost; },
        advertise(topic, type, qos = rb.COMMAND_QOS) {
            send(rb.advertise({ topic, type, qos, id: nextId('advertise', topic) }));
        },
        publish(topic, msg) {
            send(rb.publish({ topic, msg }));
        },
        subscribe(topic, type, handler, { throttleRate, queueLength } = {}) {
            handlers.set(topic, handler);
            send(rb.subscribe({ topic, type, id: nextId('subscribe', topic), throttleRate, queueLength }));
        },
        /** A topic that must keep coming: silence longer than `silentMs` loses the link. Counted from now. */
        watch(topic, silentMs) {
            watches.set(topic, { at: Date.now(), silentMs });
            if (!watchTimer) {
                watchTimer = setInterval(() => {
                    for (const [t, w] of watches)
                        if (Date.now() - w.at > w.silentMs)
                            return lose(`nothing on ${t} for ${w.silentMs} ms`);
                }, Math.max(10, Math.min(100, Math.floor(silentMs / 4))));
                watchTimer.unref?.();
            }
        },
        close() {
            if (closed)
                return;
            closed = true;
            clearInterval(watchTimer);
            try {
                socket.close();
            }
            catch { /* already closed */ }
        }
    };
    return link;
}
