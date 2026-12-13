/**
 * A simulation session in a container (docs/formats.md § where a session runs): the session's host
 * (packages/runtime/adapters/sim-serve.js) in Node, behind one WebSocket, for a scene over a Durable Object's memory.
 * One session a container.
 *
 *   GET /healthz       200 once it listens
 *   GET /session       WebSocket: the session's messages (sim-wire.js); `x-sim-allows` names what the caller's key allows
 *
 * PORT (default 8080).
 * COMMANDAGI_DESIGN_SCENE (optional): path or file:// URL to a bundled 3D document scene module; falls back to
 * `./design-scene.mjs` beside this file, or null when absent.
 */
import http from 'node:http';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import RAPIER from '@dimforge/rapier3d-compat';
import { serveSimHost } from '../../../../packages/runtime/adapters/sim-serve.js';
import { acceptSocket } from '../../../../packages/runtime/local-host/websocket.mjs';
import { PLACES } from '../../../../packages/domain/world/sim-needs.js';

/** Optional 3D document scene module, loaded from COMMANDAGI_DESIGN_SCENE or sibling ./design-scene.mjs. */
async function loadDesignScene() {
    const configured = process.env.COMMANDAGI_DESIGN_SCENE;
    const candidates = [
        configured ? (configured.startsWith('file://') ? configured : pathToFileURL(path.resolve(configured)).href) : null,
        './design-scene.mjs',
    ].filter(Boolean);
    for (const target of candidates) {
        try {
            return await import(target);
        }
        catch {
            // Optional module not present at this path.
        }
    }
    return null;
}
const designScene = await loadDesignScene();
const MODULES = designScene ? { 'design-scene': { ...designScene, keptStore: () => null } } : {};

/** The memory a session here holds: the container's, less Node and the page of the process (2 GiB of 6). */
const MEMORY = PLACES.find(p => p.size === 'standard-2').memory - 2 * 2 ** 30;

/** Listen on `port` → { url, close() }. One socket a session; a second while one is open is refused. */
export async function startSimContainer({ port = 8080, host = '0.0.0.0' } = {}) {
    let busy = false;
    const server = http.createServer((req, res) => {
        res.writeHead(req.url === '/healthz' ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(req.url === '/healthz' ? { ok: true } : { error: 'no_such_route' }));
    });
    const sockets = new Set();
    server.on('upgrade', (req, socket, head) => {
        if (new URL(req.url ?? '/', 'http://x').pathname !== '/session' || busy)
            return socket.end(`HTTP/1.1 ${busy ? '409 Conflict' : '404 Not Found'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        // What the caller's key allows, named by the api worker through the simulation worker (routes/sim-sessions.ts).
        const allows = req.headers['x-sim-allows'];
        if (typeof allows !== 'string')
            return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        const ws = acceptSocket(req, socket, head);
        if (!ws)
            return;
        busy = true;
        sockets.add(socket);
        const listeners = { message: [], close: [] };
        ws.onBinary(bytes => { for (const f of listeners.message) f({ data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) }); });
        ws.onClose(code => { busy = false; sockets.delete(socket); for (const f of listeners.close) f({ code }); });
        serveSimHost({ send: b => ws.sendBinary(b), addEventListener: (name, fn) => listeners[name]?.push(fn) }, { rapier: RAPIER, modules: MODULES, allows: allows.split(',').filter(Boolean), memoryBytes: MEMORY, beyond: 'it needs a larger place', memory: () => process.memoryUsage().rss });
    });
    await new Promise(resolve => server.listen(port, host, resolve));
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { for (const s of sockets) s.destroy(); server.close(r); }) };
}

if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
    const s = await startSimContainer({ port: Number(process.env.PORT ?? 8080) });
    console.log(`sim-session listening at ${s.url}`);
}
