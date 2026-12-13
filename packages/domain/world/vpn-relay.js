/**
 * The VPN relay's rules (docs/vpn.md § NAT traversal): two hosts that cannot reach each other directly send their
 * WireGuard datagrams through a relay, which sees only ciphertext and the destination's public key. Pure: the
 * coordinator's relay (a Durable Object), the local host's shuttle and a local stand-in read one implementation.
 *
 * A session is anything with `send(text)` and `close(reason)`: the Durable Object adapts a WebSocket to it, the
 * host's shuttle a socket. The relay never parses a datagram; it moves one text frame from one key to another.
 */
import { isPublicKey } from './vpn.js';

/** A WireGuard MTU's packet fits; a larger frame is not WireGuard and the relay refuses it. */
export const RELAY_MAX_DATAGRAM = 2048;
/** Bytes a session may send in a minute. A busy tunnel is about 1 MB/s; the relay is not a bulk proxy. */
export const RELAY_MAX_BYTES_PER_MINUTE = 64_000_000;
export const RELAY_MAX_SESSIONS = 4096;
/** A session lives one lease past its last good ticket check, so a removed node's session ends within this bound. */
export const RELAY_LEASE_MS = 5 * 60_000;
/** The host sends a fresh ticket three times a lease; one lost refresh does not end a live session. */
export const RELAY_REFRESH_MS = RELAY_LEASE_MS / 3;

const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

/** One frame: `{ to, data }` from a sender, `{ from, data }` to a receiver; `data` is base64. */
export const relayFrame = (to, bytes) => JSON.stringify({ to, data: b64(bytes) });
export const relayReply = (from, bytes) => JSON.stringify({ from, data: b64(bytes) });

/** The frame's fields, or a refusal that names why. A frame names its destination (`to`, a sender's) or its source
 *  (`from`, the relay's). */
export function relayDatagram(text, { maxDatagram = RELAY_MAX_DATAGRAM } = {}) {
    let f;
    try { f = JSON.parse(String(text)); } catch { return { ok: false, reason: 'malformed' }; }
    const key = f?.to ?? f?.from;
    if (!isPublicKey(key)) return { ok: false, reason: 'no_key' };
    if (typeof f.data !== 'string') return { ok: false, reason: 'no_data' };
    let bytes;
    try { bytes = unb64(f.data); } catch { return { ok: false, reason: 'no_data' }; }
    // Nothing to carry, or more than a WireGuard packet: not a datagram this relay carries.
    if (!bytes.length || bytes.length > maxDatagram) return { ok: false, reason: 'size' };
    return { ok: true, to: f.to, from: f.from, key, bytes };
}

/**
 * Who has a live session, by WireGuard public key, and the one rule between them: a frame goes to a session of the
 * same account only. A relay carries the accounts whose nodes it serves; one account never reaches another's.
 */
export class RelayHub {
    #sessions = new Map();
    #rates = new Map();

    constructor({ maxSessions = RELAY_MAX_SESSIONS, maxBytesPerMinute = RELAY_MAX_BYTES_PER_MINUTE, now = Date.now } = {}) {
        this.maxSessions = maxSessions;
        this.maxBytesPerMinute = maxBytesPerMinute;
        this.now = now;
    }

    /** A key holds one session at a time: a node that reconnects replaces its own. Another account's key is refused. */
    join({ key, account, send, close = () => {} }) {
        const previous = this.#sessions.get(key);
        if (previous && previous.account !== account) return null;
        if (!previous && this.#sessions.size >= this.maxSessions) return null;
        const session = { key, account, send, close };
        this.#sessions.set(key, session);
        if (previous) previous.close('replaced');
        return session;
    }

    leave(session) {
        if (session && this.#sessions.get(session.key) === session) this.#sessions.delete(session.key);
        this.#rates.delete(session?.key);
    }

    /** One frame from `session` to the session it names. The relay keeps no record of it beyond the minute's bytes. */
    deliver(session, text) {
        const d = relayDatagram(text);
        if (!d.ok) return d;
        const window = Math.floor(this.now() / 60_000);
        const r = this.#rates.get(session.key);
        const used = r && r.window === window ? r.bytes : 0;
        if (used + d.bytes.length > this.maxBytesPerMinute) return { ok: false, reason: 'rate' };
        this.#rates.set(session.key, { window, bytes: used + d.bytes.length });
        const to = this.#sessions.get(d.to);
        if (!to || to === session) return { ok: true, delivered: false, reason: 'no_peer' };
        if (to.account !== session.account) return { ok: true, delivered: false, reason: 'other_account' };
        to.send(relayReply(session.key, d.bytes));
        return { ok: true, delivered: true };
    }

    get keys() {
        return [...this.#sessions.keys()];
    }
    get size() {
        return this.#sessions.size;
    }
}

/** The in-band refresh: a session sends a fresh ticket as `{ refresh }`; the relay checks it against the registry. */
export const relayRefreshFrame = ticket => JSON.stringify({ refresh: ticket });
export function relayRefreshTicket(text) {
    try { const f = JSON.parse(String(text)); return typeof f?.refresh === 'string' ? f.refresh : null; } catch { return null; }
}

/**
 * How long a session may live: a lease past the last ticket the registry accepted, never past that ticket's own
 * expiry. A refresh the registry refuses extends nothing, so the session ends at its deadline.
 */
export class RelayLease {
    constructor({ now = Date.now(), ticketExp, leaseMs = RELAY_LEASE_MS }) {
        this.leaseMs = leaseMs;
        this.deadline = Math.min(now + leaseMs, ticketExp);
    }

    extend({ now = Date.now(), ticketExp }) {
        this.deadline = Math.max(this.deadline, Math.min(now + this.leaseMs, ticketExp));
        return this.deadline;
    }

    over(now = Date.now()) { return now >= this.deadline; }
}
