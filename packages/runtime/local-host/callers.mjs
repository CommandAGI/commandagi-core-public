/**
 * Who is at the other end of a loopback call (docs/agent-clis.md § the host knows who calls it).
 *
 * An agent's process runs as the same computer user as the person, so file modes cannot keep daemon.json's host token
 * or the page's window token from it. The host instead finds the process that made the call: the TCP connection's
 * socket in /proc/net/tcp{,6}, the process that holds that socket in its fds, then that process and its parents up to
 * the host. A process in that line whose environment (as it was started) carries COMMANDAGI_AGENT is an agent this
 * host, or `commandagi agents launch`, started (./agent-clis.mjs): the call is that agent's. Clearing the variable in a
 * child does not help: the parent that was started with it is still in the line.
 *
 * An agent's process runs in the host's confinement (./agent-sandbox.mjs): on Linux a PID namespace whose root is the
 * bwrap process the host started with COMMANDAGI_AGENT. A process that forks twice and calls setsid is adopted by that
 * namespace's init, so it never leaves the line. This walk is the second layer: the first is that the agent cannot
 * read the host token or get the page's token at all.
 *
 * On Linux a caller whose process is not found (its socket or fds are not readable by this user: another computer user,
 * a container, `hidepid`) is `unknown`, and the host does not take it as the person. Elsewhere (no /proc) every caller is
 * unknown and is taken as the token's holder: the confinement there keeps the main port from agents (./agent-door.mjs).
 *
 *   caller(socket) → { pid, agent, unknown }   agent: the principal (`agent:<name>@<host>`), or null
 */
import { readFile, readdir, readlink } from 'node:fs/promises';

const MARK = 'COMMANDAGI_AGENT=';
const PRINCIPAL = /^agent:[^\s\0]+$/;
const MAX_DEPTH = 64;
const BATCH = 64;

/** The inode of the client's end of a loopback connection (its local port is `client`, its peer's `server`), or null. */
async function socketInode(procRoot, client, server) {
    const hex = n => n.toString(16).toUpperCase().padStart(4, '0');
    for (const table of ['tcp', 'tcp6']) {
        const text = await readFile(`${procRoot}/net/${table}`, 'utf8').catch(() => '');
        for (const line of text.split('\n').slice(1)) {
            const f = line.trim().split(/\s+/);
            if (f.length < 10)
                continue;
            if (f[1].endsWith(`:${hex(client)}`) && f[2].endsWith(`:${hex(server)}`) && f[9] !== '0')
                return f[9];
        }
    }
    return null;
}
/**
 * The process that holds `socket:[inode]`: the host's own process first, then the newest processes, since a caller is
 * most often a recent one. The host itself is a caller of its own port wherever it runs a page in its process (the DOM
 * tests' page, its own requests); scanned last, as one of the oldest processes, each of its new connections read the
 * fds of every process on the computer. Under a gate's load those reads were a quarter of the host process's time
 * (a CPU profile, 2026-11-03), and a page's device connect waited out 90 s (pane-live-run-dom, connect-failed-dom).
 */
async function holderOf(procRoot, inode, first) {
    const want = `socket:[${inode}]`;
    const holds = async pid => {
        const fds = await readdir(`${procRoot}/${pid}/fd`).catch(() => []);
        const links = await Promise.all(fds.map(fd => readlink(`${procRoot}/${pid}/fd/${fd}`).catch(() => null)));
        return links.includes(want);
    };
    if (first && await holds(first))
        return first;
    const pids = (await readdir(procRoot).catch(() => [])).filter(n => /^\d+$/.test(n)).map(Number).filter(p => p !== first).sort((a, b) => b - a);
    // In batches: a computer runs about a thousand processes, and one read at a time took 200 ms.
    for (let i = 0; i < pids.length; i += BATCH) {
        const batch = pids.slice(i, i + BATCH), hit = await Promise.all(batch.map(holds));
        const at = hit.indexOf(true);
        if (at >= 0)
            return batch[at];
    }
    return null;
}
async function markOf(procRoot, pid) {
    const env = await readFile(`${procRoot}/${pid}/environ`, 'latin1').catch(() => '');
    const v = env.split('\0').find(e => e.startsWith(MARK))?.slice(MARK.length);
    return v && PRINCIPAL.test(v) ? v : null;
}
async function parentOf(procRoot, pid) {
    const status = await readFile(`${procRoot}/${pid}/status`, 'utf8').catch(() => '');
    const m = /^PPid:\s*(\d+)/m.exec(status);
    return m ? Number(m[1]) : 0;
}
/**
 * `hostPid`: the host's own process; the walk up stops there (what started the host is not its caller).
 * `hostAgent`: the agent this host itself runs as (a host an agent started in its own confinement, its journeys' page
 * included): a caller in that agent's line is this host's own person. Default: the first mark in the host's own line.
 * `procRoot`, `platform`: injectable for a test.
 */
export function createCallers({ hostPid = process.pid, hostAgent, procRoot = '/proc', platform = process.platform } = {}) {
    const seen = new WeakMap(); // socket → Promise<caller>: a kept-alive connection is one process's
    const linux = platform === 'linux';
    const unknown = { pid: null, agent: null, unknown: linux };
    // Pid 1 is walked too: in a confinement it is the sandbox's init, which carries the mark; the computer's init is
    // root's, and its environment is not readable.
    const markIn = async (from, stop) => {
        for (let p = from, depth = 0; p >= 1 && p !== stop && depth < MAX_DEPTH; p = await parentOf(procRoot, p), depth++) {
            const agent = await markOf(procRoot, p);
            if (agent)
                return agent;
        }
        return null;
    };
    let own = hostAgent !== undefined ? Promise.resolve(hostAgent) : null;
    const ownAgent = () => own ??= (linux ? markIn(hostPid, 0) : Promise.resolve(process.env.COMMANDAGI_AGENT ?? null)).catch(() => null);
    async function find(socket) {
        if (!socket?.remotePort || !socket.localPort)
            return unknown;
        if (!linux)
            return unknown;
        const inode = await socketInode(procRoot, socket.remotePort, socket.localPort);
        const pid = inode && await holderOf(procRoot, inode, hostPid);
        if (!pid)
            return unknown;
        const agent = await markIn(pid, hostPid);
        return { pid, agent: agent && agent !== await ownAgent() ? agent : null, unknown: false };
    }
    return {
        caller(socket) {
            if (!socket)
                return Promise.resolve(unknown);
            let found = seen.get(socket);
            if (!found) {
                found = find(socket).catch(() => unknown);
                seen.set(socket, found);
            }
            return found;
        },
    };
}
