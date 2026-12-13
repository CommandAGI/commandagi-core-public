/**
 * A phone's network as a path out (channel `net`, format `http-fetch`, transport `usb-tether`; docs/sources.md § fetch
 * paths): the phone shares its cellular connection over USB (Android's USB tethering, an iPhone's Personal Hotspot
 * over USB), the host sees it as a network interface (`usb0`, `rndis0`, `enx…`), and a request bound to that
 * interface's address leaves from the carrier's address, never from the host's own route.
 *
 * - The interface is named in the unit's binding (`iface`); nothing guesses it. An interface that is not up, or has
 *   no IPv4 address, is a lost tether: the fetch throws `TETHER_LOST` and nothing is sent another way.
 * - `exitAddress` asks an echo service through the same interface for the address the request left from; a read
 *   records it, or `unknown` when it could not be read.
 * - A request is sent once. Nothing retries it.
 */
import os from 'node:os';
import { guardedFetch, localAddress } from '../agent-sandbox.mjs';

export const TETHER_LOST = 'tether-lost';
/** The echo service that answers the caller's public address as text. */
export const ECHO_URL = 'https://api.ipify.org';
const TIMEOUT_MS = 30000;

/** The IPv4 address of `iface` now, or null when it is not up. */
export function interfaceAddress(iface, interfaces = os.networkInterfaces()) {
    const found = (interfaces[iface] ?? []).find(a => a.family === 'IPv4' || a.family === 4);
    return found && !found.internal ? found.address : null;
}

/**
 * A fetch whose requests leave through `iface` only -> (url, init) -> Response. `local` (a function giving agent-sandbox.mjs
 * `localAddress` for an agent's request, null for a person's, read at each call) refuses an address of the local network, of
 * this computer or loopback, at connect time. A redirect answer is returned, never followed. `interfaces` and `request`
 * stand in for the operating system's in a test.
 */
export function tetherFetch({ iface, interfaces = () => os.networkInterfaces(), request, local = () => null } = {}) {
    if (!iface) throw Object.assign(Error('a tether names its interface (iface)'), { code: TETHER_LOST });
    return async (url, init = {}) => {
        const localAddress = interfaceAddress(iface, interfaces());
        if (!localAddress)
            throw Object.assign(Error(`the phone's tether ${iface} is not up`), { code: TETHER_LOST });
        const r = await guardedFetch(new URL(String(url)), {
            local: local(), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body, localAddress, idleMs: TIMEOUT_MS, signal: init.signal, request,
            fail: (kind, detail) => Object.assign(Error(kind === 'local' ? 'an agent\'s fetch does not reach the local network, this computer or loopback; nothing was fetched' : kind === 'failed' ? String(detail) : `the fetch was refused (${kind})`), { status: 422 })
        });
        const headers = new Headers();
        for (const [k, v] of Object.entries(r.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        return new Response(r.status === 204 || r.status === 304 ? null : r.bytes, { status: r.status, statusText: r.statusText, headers });
    };
}

/** The public address a request through `fetch` leaves from (the echo service's answer), or `unknown`. */
export async function exitAddress(fetch, echo = ECHO_URL) {
    try {
        const r = await fetch(echo, { headers: { accept: 'text/plain' } });
        const text = (await r.text()).trim();
        return r.ok && /^[0-9a-fA-F:.]{3,45}$/.test(text) ? text : 'unknown';
    }
    catch {
        return 'unknown';
    }
}

/**
 * The `net` channel as a device session: `send({ url, method?, headers?, body? })` fetches through the tether once and
 * records the reply (status, the exit address and the body's length), never the body. An agent's url may not reach the
 * local network, this computer or loopback (docs/devices.md § usb-tether).
 */
export async function open({ config = {}, onRecord, onStatus, actor = () => undefined, interfaces, request, echo = ECHO_URL }) {
    // An agent's fetch may not reach the local network, this computer or loopback; a person's may (the speaker's rule).
    const fetch = tetherFetch({ iface: String(config.iface ?? '').trim(), local: () => String(actor() ?? '').startsWith('agent:') ? localAddress : null, ...(interfaces ? { interfaces } : {}), ...(request ? { request } : {}) });
    onStatus?.({ state: 'open', iface: config.iface });
    return {
        status: { state: 'open', iface: config.iface },
        async send(record) {
            if (record?.verb !== undefined)
                throw Object.assign(Error(`this channel takes a fetch, not ${String(record.verb).slice(0, 40)}: nothing was sent`), { status: 422 });
            const url = String(record?.url ?? '');
            if (!/^https?:\/\//.test(url)) throw Error('a fetch names an http(s) url');
            const exit = await exitAddress(fetch, echo);
            const r = await fetch(url, { method: record.method ?? 'GET', headers: record.headers ?? {}, ...(record.body !== undefined ? { body: record.body } : {}) });
            const bytes = (await r.arrayBuffer()).byteLength;
            const reply = { kind: 'reply', url, status: r.status, exit, bytes };
            onRecord?.(reply);
            return reply;
        },
        stop() { },
        close() { },
    };
}
