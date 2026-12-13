/**
 * A SERVER PLACE'S HOST (docs/formats.md § where a session runs): the session's host (sim-host.js) behind one WebSocket
 * (sim-wire.js), for a Durable Object or a container. The place gives the engine's Rapier and its own limits; the client
 * names no code to run here. A load whose scene this place cannot hold is refused with what it needs (`admit`), and the
 * session's planner moves it to a place that can.
 *
 * Besides the host's messages, the socket answers `usage { id }` with `used { id, memoryBytes?, steps, t }`: what the
 * place reads of its own memory (`memory()`), for a measurement.
 */
import { createSimHost } from './sim-host.js';
import { decodeMessage, encodeMessage } from './sim-wire.js';
import { sceneNeeds } from '../../domain/world/sim-needs.js';
/**
 * The scope of a key each message needs (routes/sim-sessions.ts gives the place what the key holds): watching needs
 * `view`, saving `snapshot`, and everything that changes the simulation `drive`.
 */
const NEEDS = { open: 'view', took: 'view', inspect: 'view', usage: 'view', close: 'view', save: 'snapshot' };

/**
 * `modules`: the scene modules this place holds, by name (`design-scene`: the 3D document's): a session names one by
 * its URL's file name, and a load of a source is compiled by it here. `socket`: an accepted WebSocket, `{ send(bytes), addEventListener('message' | 'close', fn) }` (a Worker's, or the
 * container's, server.mjs). `allows`: the scopes the caller's key holds (`view`, `drive`, `snapshot`). `rapier`: the engine's Rapier, initialised or not.
 * `memoryBytes`: the most this place holds for one scene (its estimate, sim-needs.js), or Infinity. `memory()`: what it
 * holds now, when the place can read it. → the host, for a test.
 */
export function serveSimHost(socket, { rapier, modules = {}, allows = ['view', 'drive', 'snapshot'], memoryBytes = Infinity, beyond = 'run it in a container', memory = () => undefined, onClose = () => { } }) {
    const send = m => { try { socket.send(encodeMessage(m)); } catch { /* the socket closed: the session hears its close */ } };
    // The modules this place holds, by name: the client names one (its URL's file name), and nothing else runs.
    const moduleOf = url => modules[/([\w-]+)(\.[mc]?js)?$/.exec(String(url).replace(/[?#].*$/, ''))?.[1] ?? ''];
    const host = createSimHost({ post: m => send(m), importModule: async url => {
            if (url === 'rapier')
                return { default: rapier };
            const mod = moduleOf(url);
            if (!mod)
                throw Error(`this place runs no module ${url}`);
            return mod;
        } });
    socket.addEventListener('message', e => {
        let m;
        try {
            m = decodeMessage(e.data);
        }
        catch (err) {
            send({ type: 'error', message: `the session sent what this place cannot read: ${err.message}` });
            return;
        }
        const need = NEEDS[m.type] ?? 'drive';
        if (!allows.includes(need)) {
            const error = `this session's key may not ${need === 'snapshot' ? 'save' : 'act'} here (it needs the ${need} scope; it holds ${allows.join(', ') || 'none'})`;
            return send(m.id !== undefined || m.type === 'bench' ? { type: 'rejected', id: m.type === 'bench' ? 'bench' : m.id, error } : { type: 'error', ...(m.epoch !== undefined ? { epoch: m.epoch } : {}), message: error });
        }
        if (m.type === 'open') {
            if (m.moduleUrl && !moduleOf(m.moduleUrl))
                return send({ type: 'error', message: `this place holds no scene module ${m.moduleUrl} (it holds ${Object.keys(modules).join(', ') || 'none'})`, fatal: true });
            m = { ...m, rapierUrl: 'rapier' };
        }
        else if (m.type === 'load' && m.compiled) {
            const need = sceneNeeds(m.compiled?.scene ?? {}, { devices: m.devices ?? {} });
            if (need.memoryBytes > memoryBytes)
                return send({ type: 'error', epoch: m.epoch, message: `this scene needs about ${Math.round(need.memoryBytes / 1e6)} MB and this place holds ${Math.round(memoryBytes / 1e6)}: ${beyond}` });
        }
        else if (m.type === 'usage') {
            const s = host.state();
            return send({ type: 'used', id: m.id, memoryBytes: memory(), steps: s.steps, t: s.t });
        }
        host.receive(m);
    });
    socket.addEventListener('close', () => { host.receive({ type: 'close' }); onClose(); });
    return host;
}
