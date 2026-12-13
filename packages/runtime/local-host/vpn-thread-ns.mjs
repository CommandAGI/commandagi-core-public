#!/usr/bin/env node
/**
 * The inside half of a thread's VPN sandbox (./vpn-thread.mjs). `unshare --user --map-root-user --net --mount` starts
 * it with a network namespace that has only `lo`. It makes wg0 the only route, points DNS at the exit's resolver,
 * starts the two shuttles, then runs the command in a nested user namespace as the person's uid. If wg0 cannot be
 * made, the command does not run: the sandbox fails closed.
 *
 *   vpn-thread-ns.mjs <thread.json> -- <command> [args…]
 */
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { frame, framer } from './vpn-thread.mjs';

const WG_PORT = 51820, SHUTTLE_PORT = 51821;
const [configFile, dash, file, ...args] = process.argv.slice(2);
if (dash !== '--' || !file) {
    process.stderr.write('usage: vpn-thread-ns.mjs <thread.json> -- <command> [args…]\n');
    process.exit(2);
}
const c = JSON.parse(readFileSync(configFile, 'utf8'));
const sh = argv => execFileSync(argv[0], argv.slice(1), { stdio: ['ignore', 'ignore', 'pipe'] });

try {
    sh(['ip', 'link', 'set', 'lo', 'up']);
    sh(['ip', 'link', 'add', 'wg0', 'type', 'wireguard']);
    sh([c.wg, 'set', 'wg0', 'private-key', c.keyFile, 'listen-port', String(WG_PORT)]);
    sh(['ip', 'address', 'add', `${c.address}/32`, 'dev', 'wg0']);
    sh(['ip', 'link', 'set', 'wg0', 'up']);
    sh(['ip', 'route', 'add', 'default', 'dev', 'wg0']);
    // DNS only to the exit's resolver, which only wg0 reaches. The mount is this namespace's alone.
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'commandagi-ns-'));
    writeFileSync(path.join(tmp, 'resolv.conf'), `nameserver ${c.dns}\n`);
    sh(['mount', '--bind', path.join(tmp, 'resolv.conf'), '/etc/resolv.conf']);
} catch (e) {
    process.stderr.write(`commandagi vpn: the thread's tunnel could not be made, so the command does not run: ${e.stderr?.toString().trim() || e.message}\n`);
    process.exit(70);
}

// The datagram shuttle: wg0 ⇄ 127.0.0.1:SHUTTLE_PORT ⇄ unix socket ⇄ the host ⇄ the exit. It is up before the peer is
// set, so the first handshake is not lost (WireGuard would wait 5 s to try again).
const udp = dgram.createSocket('udp4');
const toHost = net.connect(c.udp);
await new Promise((resolve, reject) => { toHost.once('connect', resolve); toHost.once('error', reject); });
toHost.on('data', framer(f => udp.send(f, WG_PORT, '127.0.0.1')));
toHost.on('error', () => {});
udp.on('message', msg => toHost.write(frame(msg)));
await new Promise(r => udp.bind(SHUTTLE_PORT, '127.0.0.1', r));
try {
    sh([c.wg, 'set', 'wg0', 'peer', c.exit.publicKey, 'allowed-ips', '0.0.0.0/0', 'endpoint', `127.0.0.1:${SHUTTLE_PORT}`, 'persistent-keepalive', '25']);
} catch (e) {
    process.stderr.write(`commandagi vpn: the exit could not be set as the thread's peer, so the command does not run: ${e.stderr?.toString().trim() || e.message}\n`);
    process.exit(70);
}

// The control link: the host's own port, reached over a unix socket, never through the tunnel.
const control = net.createServer(conn => {
    const up = net.connect(c.control);
    up.on('error', () => conn.destroy());
    conn.on('error', () => up.destroy());
    conn.pipe(up);
    up.pipe(conn);
});
await new Promise(r => control.listen(c.doorPort, '127.0.0.1', r));

if (process.env.COMMANDAGI_VPN_ELECTRON) {
    delete process.env.ELECTRON_RUN_AS_NODE;
    delete process.env.COMMANDAGI_VPN_ELECTRON;
}
const child = spawn('unshare', ['--user', `--map-user=${c.uid}`, `--map-group=${c.gid}`, '--', file, ...args], { stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => {
    udp.close();
    control.close();
    toHost.destroy();
    process.exit(code ?? (signal ? 128 + os.constants.signals[signal] : 1));
});
