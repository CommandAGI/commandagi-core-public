#!/usr/bin/env node
/**
 * The host's half of the relay (docs/vpn.md § NAT traversal): the WireGuard datagrams of peers that cannot be reached
 * directly go to the relay over one WebSocket and come back the same way. The relay sees ciphertext and the peer's
 * public key; the ticket in the URL says which key this side is.
 *
 * One loopback UDP socket per relayed peer: `wg set` names it as that peer's endpoint, so a datagram arrives on the
 * socket that says whom it is for, and a frame from the relay leaves from the socket that peer's endpoint names (so
 * WireGuard does not roam to a port nothing listens on).
 *
 *   vpn-relay.mjs --config <file>
 *
 * The config is `{ url, ticket, peers: [<public key>…], wgPort, readyFile }`. The program writes `{ endpoints, pid }`
 * to `readyFile` once every socket is bound, then runs until SIGTERM.
 */
import dgram from 'node:dgram';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { relayFrame, relayDatagram, relayRefreshFrame, RELAY_REFRESH_MS } from '../../domain/world/vpn-relay.js';
import { WG_PORT } from '../../domain/world/vpn.js';

const RECONNECT_MS = [500, 1000, 2000, 4000, 8000, 15000];
const OPEN = 1;

/**
 * Carry `peers` (public keys) through the relay at `url` with `ticket`. Returns `{ endpoints, close, stats }`, where
 * `endpoints` maps a peer's public key to the loopback `host:port` its `wg set` endpoint must name. Nothing is
 * retried for a datagram: a relayed frame that is lost is WireGuard's to retransmit.
 *
 * `refresh()` returns a fresh ticket; the shuttle sends it on the open socket every `refreshMs`, so the session
 * continues past one lease. A refresh the coordinator refuses (the node was removed) ends the shuttle's refreshing
 * and the relay ends the session at its lease. The newest ticket is also the one a reconnect carries.
 */
export async function startRelayShuttle({ url, ticket, peers = [], wgPort = WG_PORT, WebSocketImpl = globalThis.WebSocket, refresh = null, refreshMs = RELAY_REFRESH_MS, log = () => {} }) {
    const sockets = [];
    const byKey = new Map();
    const byPort = new Map();
    const stats = { sent: 0, received: 0, dropped: 0, refreshed: 0 };
    for (const key of peers) {
        const sock = dgram.createSocket('udp4');
        sockets.push(sock);
        await new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(0, '127.0.0.1', resolve); });
        byKey.set(key, sock);
        byPort.set(sock.address().port, key);
    }
    const endpoints = Object.fromEntries([...byKey].map(([key, sock]) => [key, `127.0.0.1:${sock.address().port}`]));

    let ws = null, closed = false, attempt = 0, timer = null;
    let current = ticket;
    const target = () => `${url}${url.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(current)}`;

    // What WireGuard sends to a relayed peer's endpoint the shuttle put in the plan: forward it to the relay.
    for (const [key, sock] of byKey) {
        sock.on('message', buf => {
            if (!ws || ws.readyState !== OPEN) { stats.dropped++; return; }
            try { ws.send(relayFrame(key, buf)); stats.sent++; } catch { stats.dropped++; }
        });
        sock.on('error', e => log(`[vpn] relay socket: ${e.message}`));
    }

    const connect = () => {
        if (closed) return;
        const sock = new WebSocketImpl(target());
        ws = sock;
        sock.onopen = () => { attempt = 0; log('[vpn] relay connected'); };
        sock.onmessage = event => {
            const d = relayDatagram(typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data));
            if (!d.ok) { stats.dropped++; return; }
            const dest = byKey.get(d.from ?? d.to);
            if (!dest) { stats.dropped++; return; }
            dest.send(d.bytes, wgPort, '127.0.0.1');
            stats.received++;
        };
        sock.onclose = () => {
            if (closed) return;
            const wait = RECONNECT_MS[Math.min(attempt++, RECONNECT_MS.length - 1)];
            log(`[vpn] relay closed; reconnecting in ${wait} ms`);
            timer = setTimeout(connect, wait);
        };
        sock.onerror = () => { /* onclose follows and schedules the retry */ };
    };
    if (peers.length) connect();

    let refresher = null;
    if (refresh && peers.length) {
        refresher = setInterval(async () => {
            try {
                current = await refresh();
                if (ws && ws.readyState === OPEN) ws.send(relayRefreshFrame(current));
                stats.refreshed++;
            } catch (e) { log(`[vpn] relay ticket refresh: ${e.message}`); }
        }, refreshMs);
        refresher.unref?.();
    }

    const close = async () => {
        closed = true;
        if (refresher) clearInterval(refresher);
        if (timer) clearTimeout(timer);
        try { ws?.close(); } catch { /* gone */ }
        await Promise.all(sockets.map(sock => new Promise(r => sock.close(r))));
    };
    return { endpoints, close, stats, get connected() { return ws?.readyState === OPEN; } };
}

// The program the host starts: bind, say where, run until told to stop.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const i = process.argv.indexOf('--config');
    if (i < 0) { process.stderr.write('usage: vpn-relay.mjs --config <file>\n'); process.exit(2); }
    const config = JSON.parse(readFileSync(process.argv[i + 1], 'utf8'));
    const log = line => process.stderr.write(line + '\n');
    const refresh = config.refresh ? async () => {
        const r = await fetch(`${config.refresh.api}/v1/vpn/relay/ticket`, { method: 'POST', headers: { authorization: `Bearer ${config.refresh.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ nodeId: config.refresh.nodeId }), signal: AbortSignal.timeout(15000) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ticket) throw Error(j.message ?? j.error ?? `the coordinator answered ${r.status}`);
        return j.ticket;
    } : null;
    const shuttle = await startRelayShuttle({ url: config.url, ticket: config.ticket, refresh, peers: config.peers ?? [], wgPort: config.wgPort ?? WG_PORT, log });
    if (config.readyFile) {
        writeFileSync(`${config.readyFile}.part`, JSON.stringify({ endpoints: shuttle.endpoints, pid: process.pid }) + '\n', { mode: 0o600 });
        renameSync(`${config.readyFile}.part`, config.readyFile);
    }
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { void shuttle.close().then(() => process.exit(0)); });
}
