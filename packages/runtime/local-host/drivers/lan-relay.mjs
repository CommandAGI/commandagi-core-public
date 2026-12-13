/**
 * The LAN side of old commandagi's device API, served by the local host for devices on this network that dial in over
 * HTTP(S): the CommandAGI cameras (registration, the microphone's clips and the realtime socket) and the ESP32 SO-101
 * arm (control polling). The firmware
 * (deployments/clients/firmware in old commandagi) is unchanged. Provisioning gives it this host's address as its
 * `apiBaseUrl` and a key the person typed into both:
 *
 *   POST /worlds                                  { title }            → { sessionId }
 *   POST /sessions/:sid/connect-device            { kind, name }       → { deviceId, token }
 *   POST /v1/streams/:sid/:did/frame?channel&kind&intervalMs   audio/wav (a camera's microphone clip) → { ok, intervalMs, sensors }
 *   GET  /v1/streams/:sid/:did/control                                  → camera { sensors, intervalMs } | arm { action? }
 *   GET  /rt/run/:sid?device=:did&token=:token   a WebSocket: the realtime socket a device that seals its own
 *                                                streams speaks (./host-wire.mjs); the token is the one connect-device
 *                                                gave for this key's session
 *   GET  /v1/firmware/:sid/:did/:sha256          → the bytes of a firmware image (application/octet-stream): only one
 *                                                the host offers now (a rollout under way), only while the device's
 *                                                firmware channel is open (./host-wire-firmware.mjs); else 404
 *   GET  /public/contract/head                   the contract log's head, which a sealing device names in its seals
 *                                                (./host-wire.mjs); public, as on the platform, so it takes no key
 *
 * Every other request carries `Authorization: Bearer <key>`. The key picks the one open session (one unit) it belongs to.
 * An unknown key gets 401. A session or device id that is not the current one gets 404; the firmware reads that as
 * "registration gone" and registers again. A listener opens only when a session binds (the person's connect, or an
 * agent under a standing grant) and closes with its last session. A page cannot reach anything here: the local host's
 * own port stays on 127.0.0.1.
 *
 * TLS: both firmwares use WiFiClientSecure with setInsecure() (any certificate, no verification), so they need TLS
 * but accept a self-signed certificate. `tls: 'self-signed'` (the default) makes one once with the system `openssl`
 * (spawned without a shell) under ~/.commandagi/lan-relay/; `tls: 'none'` serves plain HTTP for other clients and tests.
 */
import http from 'node:http';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { readFile, mkdir, access } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { acceptSocket } from '../websocket.mjs';
import os from 'node:os';
import path from 'node:path';
const MAX_BODY = 8 * 1024 * 1024;
/** listeners by "bind:port" → { server, sessions: Map(key → session), url } */
const listeners = new Map();
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
/** A self-signed certificate for the LAN listener, made once with openssl (ECDSA P-256, which the ESP32's mbedTLS speaks). */
export async function selfSignedCert(dir = path.join(os.homedir(), '.commandagi', 'lan-relay')) {
    const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
    if (!(await access(key).then(() => true, () => false)) || !(await access(cert).then(() => true, () => false))) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await new Promise((resolve, reject) => execFile('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=commandagi-local-host'], { timeout: 20000, windowsHide: true }, (err, _o, stderr) => err ? reject(Error(`openssl could not make the LAN certificate (${String(stderr || err.message).trim().slice(0, 200)}); install openssl or connect with tls none`)) : resolve()));
    }
    return { key: await readFile(key), cert: await readFile(cert) };
}
async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY)
            throw Object.assign(Error('frame_too_large'), { status: 413 });
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}
function handler(entry) {
    return async (req, res) => {
        const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
        try {
            const url = new URL(req.url ?? '/', 'http://lan');
            if (req.method === 'GET' && url.pathname.startsWith('/public/')) {
                const s = [...entry.sessions.values()].find(x => x.public);
                const answer = s ? await s.public(url.pathname) : null;
                return answer ? send(...answer) : send(404, { error: 'not_found' });
            }
            const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
            const s = bearer && [...entry.sessions.values()].find(s => same(s.key, bearer));
            if (!s)
                return send(401, { error: 'unknown key' });
            s.seen(req.socket.remoteAddress);
            if (req.method === 'POST' && url.pathname === '/worlds') {
                await readBody(req);
                return send(200, { sessionId: s.sessionId });
            }
            let m = /^\/sessions\/([^/]+)\/connect-device$/.exec(url.pathname);
            if (req.method === 'POST' && m) {
                if (m[1] !== s.sessionId)
                    return send(404, { error: 'not_found' });
                let body = {};
                try {
                    body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
                }
                catch {
                    return send(400, { error: 'bad json' });
                }
                if (s.kind && body.kind !== s.kind)
                    return send(409, { error: `this key belongs to a ${s.kind} (${s.unit}); the device says it is a ${body.kind}` });
                s.registered(String(body.name ?? '').slice(0, 80));
                return send(200, { deviceId: s.deviceId, token: s.token });
            }
            m = /^\/v1\/firmware\/([^/]+)\/([^/]+)\/([0-9a-f]{64})$/.exec(url.pathname);
            if (m && req.method === 'GET') {
                const bytes = m[1] === s.sessionId && m[2] === s.deviceId ? s.firmware?.(m[3]) ?? null : null;
                if (!bytes)
                    return send(404, { error: 'no image with this digest is offered to this device now' });
                res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'no-store' });
                return res.end(Buffer.from(bytes));
            }
            m = /^\/v1\/streams\/([^/]+)\/([^/]+)\/(frame|control)$/.exec(url.pathname);
            if (!m)
                return send(404, { error: 'not_found' });
            if (m[1] !== s.sessionId || m[2] !== s.deviceId)
                return send(404, { error: 'not_found' });
            if (m[3] === 'control' && req.method === 'GET')
                return send(200, await s.control());
            if (m[3] === 'frame' && req.method === 'POST') {
                if (!s.frame)
                    return send(405, { error: `${s.unit} is a ${s.kind}; it takes control, it does not stream frames here` });
                const bytes = await readBody(req);
                const [code, body] = await s.frame({ bytes, type: String(req.headers['content-type'] ?? '').split(';')[0].trim(), channel: url.searchParams.get('channel'), kind: url.searchParams.get('kind'), intervalMs: Number(url.searchParams.get('intervalMs')) || null });
                return send(code, body);
            }
            return send(405, { error: 'method not allowed' });
        }
        catch (e) {
            if (!res.headersSent)
                send(e.status ?? 500, { error: e.message });
        }
    };
}
/** A WebSocket upgrade on the listener: the realtime socket of the session whose ids and token it names. */
function upgrader(entry) {
    return (req, socket, head) => {
        const url = new URL(req.url ?? '/', 'http://lan');
        const m = /^\/rt\/run\/([^/]+)$/.exec(url.pathname);
        const s = m && [...entry.sessions.values()].find(x => x.sessionId === m[1] && x.deviceId === url.searchParams.get('device') && same(x.token, url.searchParams.get('token') ?? ''));
        if (!s || !s.socket) {
            socket.end(`HTTP/1.1 ${s ? '404 Not Found' : '401 Unauthorized'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
            return;
        }
        s.seen(req.socket.remoteAddress);
        const ws = acceptSocket(req, socket, head);
        if (ws)
            s.socket(ws);
    };
}
/**
 * Attach one session to the listener on bind:port (opening it if needed). `session` carries kind ('camera' | 'robot';
 * null takes any kind the device says), key, unit, and the callbacks control() and, for cameras, frame() (a posted clip); socket(ws) for
 * a device on the realtime socket, firmware(sha256) → bytes | null for the image route, public(pathname) → [code, body] | null for the public routes. Returns { url,
 * detach(), sessionId, deviceId }.
 */
export async function attach({ bind = '0.0.0.0', port = 8787, tls = 'self-signed', certDir, key, kind, unit, control, frame, socket = null, firmware = null, public: publicRoute = null, onSeen = () => { }, onRegistered = () => { } }) {
    if (typeof key !== 'string' || key.length < 16)
        throw Error('the device key must be at least 16 characters (the key the device was provisioned with)');
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw Error('port must be 0..65535');
    if (tls !== 'self-signed' && tls !== 'none')
        throw Error('tls must be self-signed or none');
    const id = `${bind}:${port}`;
    let entry = listeners.get(id);
    if (entry && entry.tls !== tls)
        throw Error(`the LAN listener on ${id} already serves ${entry.tls === 'none' ? 'plain HTTP' : 'TLS'}; use the same setting or another port`);
    if (!entry) {
        entry = { sessions: new Map(), tls, server: null, url: null, opening: null };
        listeners.set(id, entry);
        entry.opening = (async () => {
            const h = handler(entry);
            entry.server = tls === 'none' ? http.createServer(h) : https.createServer(await selfSignedCert(certDir), h);
            entry.server.on('upgrade', upgrader(entry));
            await new Promise((resolve, reject) => { entry.server.once('error', reject); entry.server.listen(port, bind, resolve); });
            entry.url = `${tls === 'none' ? 'http' : 'https'}://${bind}:${entry.server.address().port}`;
        })().catch(e => { listeners.delete(id); throw Error(`cannot listen on ${id}: ${e.code ?? e.message}`); });
    }
    await entry.opening;
    if ([...entry.sessions.values()].some(s => same(s.key, key)))
        throw Error('another open session already uses this key; each device gets its own');
    const s = { key, kind, unit, control, frame, socket, firmware, public: publicRoute, sessionId: `s-${randomBytes(8).toString('hex')}`, deviceId: `d-${randomBytes(8).toString('hex')}`, token: randomBytes(16).toString('hex'), seen: onSeen, registered: onRegistered };
    const sid = randomBytes(8).toString('hex');
    entry.sessions.set(sid, s);
    return {
        url: entry.url,
        port: entry.server.address().port,
        sessionId: s.sessionId,
        deviceId: s.deviceId,
        async detach() {
            entry.sessions.delete(sid);
            if (!entry.sessions.size && listeners.get(id) === entry) {
                listeners.delete(id);
                await new Promise(r => { entry.server.close(() => r()); entry.server.closeAllConnections?.(); });
            }
        }
    };
}
/** The LAN connection fields (drivers.js LAN_CONFIG, typed at connect time, kept in memory only) as attach options. */
export const lanOptions = config => ({ key: config.key, port: config.port === undefined || config.port === '' ? 8787 : Number(config.port), bind: String(config.bind || '0.0.0.0'), tls: String(config.tls || 'self-signed'), certDir: config.certDir });
