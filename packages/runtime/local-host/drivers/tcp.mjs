/**
 * A TCP line transport for host drivers (FluidNC / grblHAL on 23, linuxcncrsh on 5007): the LineLink transport shape
 * over node:net. TCP_NODELAY (a realtime byte held back by Nagle is a feed hold that arrives late), keepalive (a
 * half-open socket otherwise accepts writes forever), latin1 both ways (one character is one byte; FluidNC treats
 * every byte ≥ 0x80 as realtime). No telnet negotiation: "telnet" here is only the port number. When a socket closes
 * or errors, onClose hears it once. A close that we make is not a loss. Nothing reconnects.
 */
import net from 'node:net';
export function connectLines({ host, port, keepAliveMs = 10000, connectTimeoutMs = 5000 }) {
    if (typeof host !== 'string' || !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        return Promise.reject(Error('controller address must be a host name or IP address'));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return Promise.reject(Error('port must be 1..65535'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const lines = new Set(), closers = new Set();
        let buffer = '', connected = false, deliberate = false, lost = false;
        const lose = reason => {
            if (deliberate || lost || !connected)
                return;
            lost = true;
            for (const f of [...closers])
                f(reason);
        };
        const timer = setTimeout(() => { socket.destroy(); reject(Error(`no connection to ${host}:${port} within ${connectTimeoutMs} ms`)); }, connectTimeoutMs);
        socket.once('connect', () => {
            clearTimeout(timer);
            connected = true;
            socket.setNoDelay(true);
            socket.setKeepAlive(true, keepAliveMs);
            resolve(transport);
        });
        socket.on('error', e => { if (!connected) {
            clearTimeout(timer);
            reject(Error(`cannot reach ${host}:${port}: ${e.code ?? e.message}`));
        }
        else
            lose(`socket error ${e.code ?? e.message}`); });
        socket.on('close', () => lose('socket closed'));
        socket.on('data', chunk => {
            buffer += chunk.toString('latin1');
            let i;
            while ((i = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, i);
                buffer = buffer.slice(i + 1);
                for (const f of [...lines])
                    f(line);
            }
            if (buffer.length > 65536) {
                lose('line buffer overflow (no newline in 64 KiB)');
                socket.destroy();
            }
        });
        const transport = {
            write(text) {
                if (!socket.writable)
                    throw Error('socket is not writable');
                socket.write(Buffer.from(text, 'latin1'));
            },
            onLine(fn) { lines.add(fn); return () => lines.delete(fn); },
            onClose(fn) { closers.add(fn); return () => closers.delete(fn); },
            close() { deliberate = true; socket.destroy(); }
        };
    });
}

/**
 * A byte transport for a host driver whose device speaks in binary frames, not lines (the Brother QL's 32-byte status):
 * the socket rules of `connectLines` (no reconnect, keepalive, one loss reported once), and `write(bytes)` sends a
 * Uint8Array as it is.
 */
export function connectBytes({ host, port, keepAliveMs = 10000, connectTimeoutMs = 5000 }) {
    if (typeof host !== 'string' || !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        return Promise.reject(Error('controller address must be a host name or IP address'));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return Promise.reject(Error('port must be 1..65535'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const readers = new Set(), closers = new Set();
        let connected = false, deliberate = false, lost = false;
        const lose = reason => {
            if (deliberate || lost || !connected)
                return;
            lost = true;
            for (const f of [...closers])
                f(reason);
        };
        const timer = setTimeout(() => { socket.destroy(); reject(Error(`no connection to ${host}:${port} within ${connectTimeoutMs} ms`)); }, connectTimeoutMs);
        socket.once('connect', () => {
            clearTimeout(timer);
            connected = true;
            socket.setNoDelay(true);
            socket.setKeepAlive(true, keepAliveMs);
            resolve(transport);
        });
        socket.on('error', e => { if (!connected) {
            clearTimeout(timer);
            reject(Error(`cannot reach ${host}:${port}: ${e.code ?? e.message}`));
        }
        else
            lose(`socket error ${e.code ?? e.message}`); });
        socket.on('close', () => lose('socket closed'));
        socket.on('data', chunk => { for (const f of [...readers]) f(new Uint8Array(chunk)); });
        const transport = {
            write(bytes) {
                if (!socket.writable)
                    throw Error('socket is not writable');
                socket.write(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []));
            },
            onData(fn) { readers.add(fn); return () => readers.delete(fn); },
            onClose(fn) { closers.add(fn); return () => closers.delete(fn); },
            close() { deliberate = true; socket.destroy(); }
        };
    });
}
