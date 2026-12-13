/**
 * One agent thread's sandbox behind a VPN exit (docs/vpn.md § agent threads). On Linux, without root:
 *
 *   host network namespace                     the thread's namespaces (user + net + mount, made by `unshare`)
 *   ────────────────────────                   ──────────────────────────────────────────────────────────────
 *   datagram shuttle  ◄── unix socket A ──►    127.0.0.1:<shuttle>  ◄── UDP ──►  wg0 (default route, nothing else)
 *     └─ UDP to the exit's endpoint
 *   127.0.0.1:<door port> ◄── unix socket B ── 127.0.0.1:<door port>  (the control link: the MCP relay reaches the agent door)
 *
 * A Unix socket path crosses network namespaces, so the namespace needs no link of its own; WireGuard's packets are
 * already encrypted, and the shuttle only carries them. The CLI runs in a nested user namespace with the person's
 * own uid: it cannot change wg0 or the routes, and the files it writes are the person's.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LAUNCHER = fileURLToPath(new URL('./vpn-thread-ns.mjs', import.meta.url));

/** Length-prefixed frames over a stream socket (Node has no Unix datagram sockets). */
export function framer(onFrame) {
    let buf = Buffer.alloc(0);
    return chunk => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
            const n = buf.readUInt16BE(0);
            if (buf.length < 2 + n) break;
            onFrame(buf.subarray(2, 2 + n));
            buf = buf.subarray(2 + n);
        }
    };
}
export const frame = b => Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);

/** What this machine can do: `unshare` with --map-user, the kernel's WireGuard in a user namespace, `wg` and `ip`. */
export function threadSupport({ wg = 'wg', platform = process.platform } = {}) {
    if (platform !== 'linux') return { ok: false, reason: `a thread's own network namespace needs Linux; on ${platform} the proxy mode is not built (docs/next.md § VPN)` };
    for (const [bin, args] of [['unshare', ['--help']], ['ip', ['-V']], [wg, ['--version']]]) {
        const r = spawnSync(bin, args, { encoding: 'utf8' });
        if (r.error) return { ok: false, reason: `${bin} is not installed${bin === wg ? ' (wireguard-tools)' : ''}` };
        if (bin === 'unshare' && !/--map-user/.test(r.stdout)) return { ok: false, reason: 'unshare is too old (util-linux 2.38 or later has --map-user)' };
    }
    const probe = spawnSync('unshare', ['--user', '--map-root-user', '--net', 'ip', 'link', 'add', 'wgprobe', 'type', 'wireguard'], { encoding: 'utf8' });
    if (probe.status !== 0) return { ok: false, reason: `the kernel's WireGuard is not available in a user namespace: ${probe.stderr.trim()}` };
    return { ok: true };
}

/**
 * Start the host half for one thread: the datagram shuttle to `exitEndpoint` and the control-link forwarder to
 * `doorPort`. → { wrap(file, args, options) → [file, args, options], close() }. `privateKey` is the thread node's
 * key (base64); it goes to a 0600 file in a 0700 folder and is removed at close.
 */
export async function startThreadRoute({ address, privateKey, exit, doorPort, wg = 'wg', dns = exit.dns, uid = process.getuid?.(), gid = process.getgid?.() }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'commandagi-vpn-'));
    const keyFile = path.join(dir, 'key');
    await writeFile(keyFile, privateKey + '\n', { mode: 0o600 });
    const [host, port] = [exit.endpoint.slice(0, exit.endpoint.lastIndexOf(':')).replace(/^\[|\]$/g, ''), Number(exit.endpoint.slice(exit.endpoint.lastIndexOf(':') + 1))];
    const servers = [], sockets = new Set();
    const listen = (name, onConn) => new Promise((resolve, reject) => {
        const s = net.createServer(c => { sockets.add(c); c.on('close', () => sockets.delete(c)); c.on('error', () => {}); onConn(c); });
        s.once('error', reject);
        s.listen(path.join(dir, name), () => { servers.push(s); resolve(); });
    });
    await listen('udp.sock', conn => {
        const udp = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
        udp.on('message', msg => conn.write(frame(msg)));
        udp.on('error', () => conn.destroy());
        conn.on('data', framer(f => udp.send(f, port, host)));
        conn.on('close', () => udp.close());
    });
    await listen('control.sock', conn => {
        const up = net.connect(doorPort, '127.0.0.1');
        // The host opens this connection for the agent: the host finds its caller by this note (./callers.mjs).
        up.on('error', () => conn.destroy());
        conn.pipe(up);
        up.pipe(conn);
        conn.on('close', () => up.destroy());
    });
    const config = path.join(dir, 'thread.json');
    await writeFile(config, JSON.stringify({ address, keyFile, exit: { publicKey: exit.publicKey }, dns, doorPort, udp: path.join(dir, 'udp.sock'), control: path.join(dir, 'control.sock'), uid, gid, wg }), { mode: 0o600 });
    return {
        dir,
        // In the desktop app process.execPath is Electron: the launcher runs as Node, and takes the switch away again
        // before the CLI starts.
        wrap: (file, args, options = {}) => ['unshare', ['--user', '--map-root-user', '--net', '--mount', '--', process.execPath, LAUNCHER, config, '--', file, ...args], process.versions.electron ? { ...options, env: { ...(options.env ?? process.env), ELECTRON_RUN_AS_NODE: '1', COMMANDAGI_VPN_ELECTRON: '1' } } : options],
        async close() {
            for (const c of sockets) c.destroy();
            await Promise.all(servers.map(s => new Promise(r => s.close(() => r()))));
            await rm(dir, { recursive: true, force: true });
        },
    };
}
