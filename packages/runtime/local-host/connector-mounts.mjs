/**
 * THE CONNECTOR MOUNTS OF THIS HOST (docs/namespace.md § connectors). A `host.mounts` entry `{ name, connector }` offers
 * the drive `local://<host>/<name>`: a connector's tree, listed and read by the same engine the api worker runs
 * (packages/runtime/adapters/connector-source.js), read-only. The connector is an address (`cloud://home/user-commandagi/global/connectors/
 * polyhaven.connector.tsx`, read from this host's copy of global; a `local://` address of this host) or an absolute path
 * of a `.connector.tsx`. Its credential is this computer's service account field, `SVC__<SERVICE>__<ACCOUNT>__<FIELD>`
 * in the host's environment (docs/services.md), never a file. A listing is kept in this process for the connector's
 * `cache` seconds; nothing is written to disk.
 *
 *   createConnectorMounts({ mounts, env })
 *     .list(name, path)              → [{ name, path, kind: 'file' | 'directory', size, provenance }]
 *     .read(name, path, { offset, length }) → { body, size, offset, length, contentType, etag }
 *     .has(name)                     → whether `name` is a connector mount
 */
import { readFile } from 'node:fs/promises';
import { createConnectorSource } from '../adapters/connector-source.js';
import { declaredIn } from './ontology.mjs';

const refuse = (message, status) => Object.assign(Error(message), { status });
const STATUS = { not_found: 404, forbidden: 403, connector: 422, unavailable: 502 };

/** A service account field from the environment: the first account of the service that holds it. */
export function fieldFromEnv(env, service, field) {
    const prefix = `SVC__${service.toUpperCase().replace(/-/g, '_')}__`;
    const name = Object.keys(env).sort().find(k => k.startsWith(prefix) && k.endsWith(`__${field}`) && env[k]);
    return name ? env[name] : null;
}

/** The cache of one process: a key's value until its time. */
function memoryCache(now = Date.now) {
    const held = new Map();
    return {
        get: async k => {
            const h = held.get(k);
            if (!h || h.until <= now()) {
                held.delete(k);
                return null;
            }
            return h.value;
        },
        put: async (k, value, ttl) => {
            held.set(k, { value, until: now() + ttl * 1000 });
            if (held.size > 4096)
                held.delete(held.keys().next().value);
        },
    };
}

/** `mounts`: this host's drives (./mounts.mjs); `fetch` and `env`: this process's (a test gives its own). */
export function createConnectorMounts({ mounts, env = process.env, fetch = globalThis.fetch, now = Date.now, sleep } = {}) {
    const cache = memoryCache(now);
    const sources = new Map(); // `${name}\n${connector}\n${text}` → source
    async function textOf(ref) {
        if (ref.startsWith('/'))
            return readFile(ref, 'utf8');
        return readFile(mounts.pathOf(ref), 'utf8');
    }
    async function sourceOf(name) {
        const m = mounts.connector(name);
        if (!m)
            throw refuse(`this host offers no connector drive ${name}`, 404);
        let text;
        try {
            text = await textOf(m.connector);
        }
        catch (e) {
            throw refuse(`the connector ${m.connector} of drive ${name} cannot be read: ${e.code === 'ENOENT' ? 'no such file' : e.message}`, e.code === 'ENOENT' ? 404 : 422);
        }
        const key = `${name}\n${m.connector}\n${text}`;
        let source = sources.get(key);
        if (!source) {
            let doc;
            try {
                doc = (await declaredIn(m.connector, text)).doc;
            }
            catch (e) {
                throw refuse(`${m.connector}: ${e.message}`, 422);
            }
            source = createConnectorSource(doc, { id: m.connector, fetch, cache, now, ...(sleep ? { sleep } : {}), credential: async c => fieldFromEnv(env, c.service, c.field) });
            for (const k of sources.keys())
                if (k.startsWith(`${name}\n`))
                    sources.delete(k);
            sources.set(key, source);
        }
        return source;
    }
    const statusOf = e => (e.status ? e : refuse(e.message, STATUS[e.code] ?? 502));
    return {
        has: name => !!mounts.connector(name),
        async list(name, rel = '') {
            const source = await sourceOf(name);
            try {
                const at = String(rel).split('/').filter(Boolean).join('/');
                return (await source.list(at)).map(e => ({ name: e.name, path: at ? `${at}/${e.name}` : e.name, kind: e.kind, size: e.size, ...(e.title ? { title: e.title } : {}), ...(Object.keys(e.fields ?? {}).length ? { provenance: e.fields } : {}) }));
            }
            catch (e) {
                throw statusOf(e);
            }
        },
        async read(name, rel, range = {}) {
            const source = await sourceOf(name);
            try {
                return await source.read(rel, range);
            }
            catch (e) {
                throw statusOf(e);
            }
        },
    };
}
