/**
 * What a device says it is, read without opening a session (docs/devices.md § standing grants, the device is the
 * person's too): `{ serial?, usb?, mac?, firmware?, sysid?, bluetooth? }`, strings, each only when it was read. `serial`
 * is the number the device itself reports. A driver module exports `identity({ channel, config, services })`;
 * ./devices.mjs's reader bounds it and takes a failure as nothing read, its message as why. It moves nothing and records
 * nothing: the network form opens a TCP connection and closes it, sending no byte, and a serial port is only looked up,
 * since opening one reboots most boards.
 */
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
const CONNECT_MS = 2000;
const MAC = /^(?:[0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2}$/i;
/** One spelling of an address: an IPv6 address has many, and a table's is the system's. */
const spelled = address => net.isIPv6(address) ? new URL(`tcp://[${address}]`).hostname : address;
/**
 * The MAC address beside `ip` in a neighbour table (Linux's /proc/net/arp and `ip -6 neigh`, `arp -n`, `ndp -an`,
 * Windows' `arp -a` and `netsh interface ipv6 show neighbors`), or null. A zone (`fe80::1%en0`) says which link has a
 * link-local address: a line that names it comes first, since one address can be on two links.
 */
export function macIn(table, ip) {
    const [address, zone] = String(ip).split('%'), wanted = spelled(address);
    const lines = String(table).split(/\r?\n/).map(l => l.split(/[\s()]+/).filter(Boolean)).filter(words => words.some(w => spelled(w.split('%')[0]) === wanted));
    const line = lines.find(words => zone && words.some(w => w === zone || w.endsWith(`%${zone}`))) ?? lines[0];
    const mac = line?.find(w => MAC.test(w))?.toLowerCase().replaceAll('-', ':').split(':').map(b => b.padStart(2, '0')).join(':');
    return mac && mac !== '00:00:00:00:00:00' ? mac : null;
}
const ran = (command, args) => new Promise((resolve, reject) => execFile(command, args, { timeout: CONNECT_MS }, (e, out) => e ? reject(e) : resolve(out)));
const neighbourTable = ip => {
    const windows = process.platform === 'win32';
    if (net.isIPv6(ip))
        return process.platform === 'linux' ? ran('ip', ['-6', 'neigh', 'show']) : windows ? ran('netsh', ['interface', 'ipv6', 'show', 'neighbors']) : ran('ndp', ['-an']);
    return process.platform === 'linux' ? readFile('/proc/net/arp', 'utf8') : ran('arp', [windows ? '-a' : '-n', ip]);
};
/** A host name, an IP or an http:// URL and its port, as the network drivers take them; loopback has no MAC address. */
function peer(config, port) {
    const named = String(config.url ?? config.host ?? config.ip ?? '').trim();
    if (!named)
        return null;
    if (net.isIPv6(named))
        return { host: named, port: Number(config.port || port) };
    const url = new URL(/^[a-z]+:\/\//i.test(named) ? named : `tcp://${named}`);
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(config.port || url.port || port) };
}
const reachable = ({ ip, port }) => new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: ip, port }), timer = setTimeout(() => done(Error(`no connection within ${CONNECT_MS} ms`)), CONNECT_MS);
    function done(e) { clearTimeout(timer); socket.destroy(); e ? reject(e) : resolve(); }
    socket.once('connect', () => done());
    socket.once('error', done);
});
/**
 * A network device's `{ mac }`, IPv4 or IPv6, or a refusal that says why it has none here (behind a router, on this
 * computer). The connection comes first: a neighbour table keeps a machine that left, so only an entry that just
 * answered says who has the address now. `resolve`, `connect` and `table` are this computer's unless a test stands in.
 */
export const networkIdentity = (port, { resolve = lookup, connect = reachable, table = neighbourTable } = {}) => async ({ config = {} }) => {
    const at = peer(config, port);
    if (!at)
        throw Error('the open names no address');
    const { address } = await resolve(at.host), ip = address.replace(/^::ffff:(?=\d+\.)/i, '');
    if (ip === '::1' || ip.startsWith('127.'))
        throw Error(`${ip} is this computer: a loopback peer has no MAC address`);
    await connect({ ip, port: at.port });
    const mac = macIn(await table(ip), ip);
    if (!mac)
        throw Error(`no MAC address for ${ip} in this computer's neighbour table: a device behind a router has none here`);
    return { mac };
};
/** Ask once on a line transport, keep the first answering line, close: a read of the device's own name, never a command that moves it. */
export function askLine(transport, line, wanted, ms = CONNECT_MS) {
    return new Promise((resolve, reject) => {
        const done = (fn, value) => { clearTimeout(timer); off(); transport.close(); fn(value); };
        const timer = setTimeout(() => done(reject, Error(`no answer to ${line} within ${ms} ms`)), ms);
        const off = transport.onLine(l => { if (wanted(l))
            done(resolve, l.trim()); });
        transport.write(`${line}\n`);
    });
}
/** The USB identity of the serial port at `path`, from the host's port list (the optional `serialport` package), or null. */
export async function usbIdentity(path, { load = () => import(/* optional peer */ ['serial', 'port'].join('')) } = {}) {
    const ports = await (await load()).SerialPort.list();
    const real = await realpath(path).catch(() => path);
    const port = ports.find(p => p.path === path || p.path === real);
    if (!port?.vendorId)
        return null;
    return { ...(port.serialNumber ? { serial: String(port.serialNumber) } : {}), usb: `${port.vendorId}:${port.productId}`.toLowerCase() };
}
export const serialIdentity = ({ config = {} }) => usbIdentity(config.path);
