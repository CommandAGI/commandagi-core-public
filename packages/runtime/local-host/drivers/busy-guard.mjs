/**
 * Zero-dependency external-process busy guard and canonical driver lifecycle states.
 *
 * Inspects Linux procfs (`/proc/<pid>/fd` and `/proc/net/tcp`) to detect whether another
 * process already holds an exclusive device path or an established TCP connection to a
 * single-client controller port before a driver opens it. Degrades gracefully to
 * `{ busy: false }` on non-Linux hosts or when procfs paths are absent/unreadable.
 */
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** Canonical host driver lifecycle states. */
export const DRIVER_STATES = Object.freeze([
    'streaming',
    'sleeping',
    'reconnecting',
    'missing_hardware',
    'config_disabled'
]);

const TCP_ESTABLISHED = '01';
const DELETED_SUFFIX = / \(deleted\)$/;

function decodeIpv4Hex(hex) {
    if (hex.length !== 8 || !/^[0-9a-fA-F]{8}$/.test(hex))
        return hex;
    const octets = [];
    for (let i = 6; i >= 0; i -= 2)
        octets.push(parseInt(hex.slice(i, i + 2), 16));
    return octets.join('.');
}

function parseProcAddr(field) {
    if (typeof field !== 'string')
        return null;
    const sep = field.lastIndexOf(':');
    if (sep <= 0)
        return null;
    const addrHex = field.slice(0, sep);
    const portHex = field.slice(sep + 1);
    const port = parseInt(portHex, 16);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        return null;
    return { address: decodeIpv4Hex(addrHex), port };
}

/**
 * Check whether another process holds an open file descriptor pointing to `devicePath`.
 * Returns `{ busy: false }` on non-Linux systems or when `procRoot` cannot be read.
 */
export function checkDevicePathBusy(devicePath, { procRoot = '/proc', selfPid = process.pid } = {}) {
    if (!devicePath || typeof devicePath !== 'string')
        return { busy: false };
    const targets = new Set([devicePath]);
    try {
        const real = realpathSync(devicePath);
        if (real)
            targets.add(real);
    }
    catch { /* device path may not exist locally (or mock procfs) */ }
    let entries;
    try {
        entries = readdirSync(procRoot);
    }
    catch {
        return { busy: false };
    }
    const holders = [];
    for (const entry of entries) {
        if (!/^\d+$/.test(entry))
            continue;
        const pid = Number(entry);
        if (pid === selfPid)
            continue;
        const fdDir = path.join(procRoot, entry, 'fd');
        let fds;
        try {
            fds = readdirSync(fdDir);
        }
        catch {
            continue;
        }
        let comm = '';
        let matched = false;
        for (const fd of fds) {
            let link;
            try {
                link = readlinkSync(path.join(fdDir, fd));
            }
            catch {
                continue;
            }
            const cleaned = link.replace(DELETED_SUFFIX, '');
            if (!targets.has(link) && !targets.has(cleaned))
                continue;
            if (!matched) {
                matched = true;
                try {
                    comm = readFileSync(path.join(procRoot, entry, 'comm'), 'utf8').trim();
                }
                catch { /* unreadable comm */ }
            }
            holders.push({ pid, fd, target: link, ...(comm ? { comm } : {}) });
        }
    }
    if (!holders.length)
        return { busy: false };
    const first = holders[0];
    return { busy: true, devicePath, pid: first.pid, ...(first.comm ? { comm: first.comm } : {}), holders };
}

/**
 * Check `/proc/net/tcp` for active ESTABLISHED sockets involving `port`
 * (either remote controller port or local listener port on a single-client controller).
 * Returns `{ busy: false }` on non-Linux systems or when `procNetTcp` cannot be read.
 */
export function checkTcpPortBusy(port, { procNetTcp = '/proc/net/tcp' } = {}) {
    const targetPort = Number(port);
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535)
        return { busy: false };
    let text;
    try {
        text = readFileSync(procNetTcp, 'utf8');
    }
    catch {
        return { busy: false };
    }
    const lines = text.split('\n');
    const connections = [];
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line)
            continue;
        const parts = line.split(/\s+/);
        if (parts.length < 4)
            continue;
        const state = parts[3].toUpperCase();
        if (state !== TCP_ESTABLISHED)
            continue;
        const local = parseProcAddr(parts[1]);
        const remote = parseProcAddr(parts[2]);
        if (!local || !remote)
            continue;
        if (local.port !== targetPort && remote.port !== targetPort)
            continue;
        connections.push({
            localAddress: local.address,
            localPort: local.port,
            remoteAddress: remote.address,
            remotePort: remote.port,
            state: 'ESTABLISHED',
            ...(parts[9] !== undefined ? { inode: parts[9] } : {})
        });
    }
    if (!connections.length)
        return { busy: false };
    return { busy: true, port: targetPort, count: connections.length, connections };
}
