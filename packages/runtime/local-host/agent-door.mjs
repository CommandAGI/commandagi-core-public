/**
 * The agent door: where an agent's process reaches this host (docs/agent-clis.md § the agent door).
 *
 * The main port serves the page, which carries the window token, and takes the host token. An agent's process must not
 * reach them, and the host can find a caller's process only on Linux (./callers.mjs). So the host opens a second
 * loopback port that serves POST /mcp to an `agent:<name>@<host>` credential and answers 404 to everything else. It has
 * no page, no token of a person's and no /control. The confinement (./agent-sandbox.mjs) keeps the main port from the
 * agent: on macOS the profile refuses it, on Windows an AppContainer has no loopback at all, and its launcher bridges
 * the named pipe `pipe` to this port. On Linux a confinement with a network of its own has no loopback of the host's:
 * the door also listens on a unix socket (`socket`), and `pipe` in agent-door.json names it.
 *
 * agent-door.json says where the door is. It holds no token, so it is the one connection file a confined agent reads
 * (mcp.json holds the launch token). It is written in place and stays when the host stops: a running confinement holds
 * this file, and the next host's port reaches it.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { LOOPBACK_HOST } from './paths.mjs';

export const doorFile = userDir => path.join(userDir, 'agent-door.json');
/** One pipe name per user level: the launchers of one host's agents serve it together, and a host's restart keeps it. */
export const doorPipe = userDir => `\\\\.\\pipe\\commandagi-agent-door-${createHash('sha256').update(path.resolve(userDir)).digest('hex').slice(0, 16)}`;
/**
 * Linux's door for a confinement with a network of its own (./agent-sandbox.mjs): a unix socket in a folder of its own.
 * The confinement binds the folder, not the socket, so the socket a restarted host makes is the one the agent finds.
 */
export const doorSocket = userDir => path.join(userDir, 'agent-door', 'door.sock');

export function createAgentDoor({ mcp, here, userDir, pipe = null, socket = null }) {
    const handler = (req, res) => {
        const refuse = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(text); };
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        if (!LOOPBACK_HOST.test(req.headers.host ?? ''))
            return refuse(403, 'host not permitted');
        here.run(null, () => mcp.handle(req, res, { door: true })).then(handled => { if (!handled) refuse(404, 'this door serves POST /mcp'); }).catch(e => {
            console.error(`[door] ${req.method} ${(req.url ?? '').split('?')[0]}: ${e?.stack ?? e}`);
            if (!res.headersSent)
                refuse(500, 'the host could not answer this request');
            else
                res.destroy();
        });
    };
    const server = http.createServer(handler);
    const local = socket ? http.createServer(handler) : null;
    let listening = null; // the unix socket, once the door listens there
    return {
        port: () => server.address()?.port ?? null,
        async open() {
            await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
            if (local) {
                // A socket a stopped host left behind is not in use: a running confinement reaches this one.
                await mkdir(path.dirname(socket), { recursive: true, mode: 0o700 });
                await rm(socket, { force: true });
                listening = await new Promise(resolve => { local.once('error', e => { console.error(`[door] ${socket}: ${e.message}; a confinement with a network of its own does not reach this host`); resolve(null); }); local.listen(socket, () => resolve(socket)); });
            }
            // `pipe`: where the relay connects first (Windows's named pipe, or Linux's unix socket).
            const at = pipe ?? listening;
            await writeFile(doorFile(userDir), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/mcp`, ...(at ? { pipe: at } : {}) }, null, 2), { mode: 0o600 });
        },
        async close() {
            const closed = [server, ...(listening ? [local] : [])].map(s => new Promise(resolve => s.close(resolve)));
            server.closeAllConnections();
            local?.closeAllConnections();
            await Promise.all(closed);
        },
    };
}
