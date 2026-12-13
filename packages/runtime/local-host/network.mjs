/**
 * The device network on the local host (docs/commandagi.md §3): this host's name and id, the hosts it paired
 * with, its open pairing offers, the channel sessions it runs, and — when the page asks — the machines the account
 * this host is signed in with lists. The page reads it as /network/state and changes it with /network/offer, /accept
 * and /forget (page token required; server.mjs).
 *
 * Files:
 *   ~/.commandagi/host.json             0600 `hostId` (made once), `peers: [{ id, name, pairedAt }]`, `devices: [{ id,
 *                                            name, kind, pairedAt }]` (the devices that presented a code here, by their
 *                                            machine id on the account) and `relay` (true
 *                                            when the person made this host reachable through the relay), beside the
 *                                            platform link's own keys (its `embodimentName` is this host's name) and
 *                                            the account key (`apiKey`), so every write is owner-only
 *   ~/.commandagi/.secrets/network.json 0600 per peer: the pairing code (until it is presented) or the lasting key this
 *                                            host presents to it, and the hash of the key it presents here; the hashes of
 *                                            open offers; the relay binding (this host's thread, embodiment and socket
 *                                            token on the platform)
 *
 * Pairing is explicit (a link or its QR, made here and pasted on the other host). The first call through the relay
 * (./relay.mjs) presents the code. The offering host checks it (one use, 10 minutes), makes a lasting key, keeps its
 * hash and answers the key. The caller keeps the key in place of the code. ./relay.mjs does the reaching. Nothing here
 * binds a channel or sends anything to a device.
 *
 * A device that is not a host (the Chrome extension's browser, its robot page) presents the same code at this host's
 * device door (`POST /network/pair-device`, server.mjs; docs/devices.md § a browser as a device). The code is its only
 * credential. This host checks it the same way, puts the device on its account as a machine of its own
 * (relay-platform.mjs registerMachine), uses the code only then, and answers that machine's runtime binding once: the device's own credential,
 * good for its one socket and nothing else. This host keeps none of it, and the device never sees the account key.
 * A device joining grants nothing: no grant, no principal credential, no peer key.
 */
import { readFile } from 'node:fs/promises';
import { updateJsonFile } from './versions.mjs';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { HOST_ID, hostIdFor, pairingLink, parsePairingLink, relayRoute } from '../../domain/world/network.js';
import { accountHosts as listAccountHosts, registerMachine } from './relay-platform.mjs';

/** host.json holds the account key (docs/devices.md § the account key): owner-only, whoever writes it. */
const HOST_FILE_MODE = 0o600;
const OFFER_MS = 10 * 60 * 1000, ACCOUNT_MS = 30 * 1000, MAX_PEERS = 64, MAX_OFFERS = 8, MAX_DEVICES = 64;
/** What a paired device may be on the account: a browser is a computer whose reach stops at its tabs; a wired arm. */
const DEVICE_KINDS = ['desktop', 'robot'];
/** The clients a paired device may name: `chrome`, a browser with the extension (the account's hosts list says so). */
const DEVICE_CLIENTS = ['chrome'];
const DEVICE_HWID = /^[A-Za-z0-9_-]{8,64}$/;
const hash = code => createHash('sha256').update(code).digest('base64url');
async function readJson(file) { return readFile(file, 'utf8').then(JSON.parse, () => ({})); }
/**
 * host.json is shared with the platform link and the account door: apply each change to the file as it is
 * (versions.mjs).
 */
// Every file the network writes is the owner's alone (host.json holds the account key): 0600 on every write.
const change = (file, fn, mode = HOST_FILE_MODE) => updateJsonFile(file, fn, { mode });
const refuse = (message, status = 400) => Object.assign(Error(message), { status });

/**
 * createNetwork({ userDir, env, account, linkBase, sessions(), platform(), relay(), fetchImpl, now }) → { ready, state({ account }),
 * offer(), accept({ link }), forget({ id }), verifyOffer(code), … the relay's pairing store (admitPeer, checkPeer,
 * peerSecret, setPeerKey, relayOn, setRelay, relayBinding, setRelayBinding, accountHosts) }
 *   linkBase    where pairing links point (the hosted commandagi's origin; the code stays in the fragment)
 *   sessions()  the channel sessions this host runs (control.mjs sessions())
 *   platform()  → { state, reason? } of the platform link, or null
 *   relay()     → this host's relay link state ({ state, reason?, thread? }), or null
 */
export function createNetwork({ userDir, env = process.env, account: hostAccount = null, linkBase, sessions = () => [], platform = async () => null, relay = () => null, fetchImpl = fetch, now = () => Date.now() }) {
    const configDir = env.COMMANDAGI_CONFIG_DIR || userDir;
    const hostFile = path.join(configDir, 'host.json'), secretFile = path.join(userDir, '.secrets', 'network.json');
    let queue = Promise.resolve();
    /** One change at a time (read-modify-write of host.json and the secret file). */
    const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => { }); return next; };
    /** host.json, with this host's id made once (the name is the platform link's, else this computer's). */
    const identity = () => serial(async () => {
        const saved = await readJson(hostFile);
        if (HOST_ID.test(saved.hostId ?? ''))
            return saved;
        return change(hostFile, now => HOST_ID.test(now.hostId ?? '') ? undefined : { ...now, hostId: hostIdFor(now.embodimentName || os.hostname(), randomBytes(4).toString('hex')) }).then(r => HOST_ID.test(r.hostId ?? '') ? r : readJson(hostFile));
    });
    const ready = identity();
    const self = saved => ({ id: saved.hostId, name: (typeof saved.embodimentName === 'string' && saved.embodimentName) || os.hostname() || saved.hostId });
    const tidy = s => ({ ...s, peers: s.peers && typeof s.peers === 'object' ? s.peers : {}, offers: Array.isArray(s.offers) ? s.offers.filter(o => Date.parse(o.expires) > now()) : [] });
    const secrets = async () => tidy(await readJson(secretFile));
    /** Change the secret file by `fn(secrets)` (it mutates; returning false writes nothing). */
    const changeSecrets = fn => change(secretFile, raw => { const s = tidy(raw); return fn(s) === false ? undefined : s; }, 0o600);
    let account = { at: 0, value: null };
    /** The platform origin and the account key this host holds (never sent to the page). */
    // The host's one account (./account.mjs) when the server hands it in. Alone (tests), this reads the same rule here.
    const credential = async saved => hostAccount ? hostAccount.credential().then(({ api, apiKey }) => ({ api, apiKey })) : ({ apiKey: env.COMMANDAGI_API_KEY || (typeof saved.apiKey === 'string' ? saved.apiKey : '') || null, api: String(env.COMMANDAGI_BASE_URL || saved.baseUrl || 'https://api.commandagi.com').replace(/\/+$/, '') });
    /** The account's hosts (GET /v1/accounts/me/hosts), read with the credential the platform link uses. */
    async function accountState(saved, { fresh = false } = {}) {
        if (!fresh && account.value && now() - account.at < ACCOUNT_MS)
            return account.value;
        const { apiKey, api } = await credential(saved);
        let value;
        if (!apiKey)
            value = { state: 'no credential', reason: 'this host is not signed in to an account (COMMANDAGI_API_KEY, or the desktop app\'s sign-in)', hosts: [] };
        else
            try {
                value = { state: 'listed', hosts: await listAccountHosts({ api, apiKey, fetchImpl }), from: api };
            }
            catch (e) {
                value = e.upstream ? { state: 'refused', reason: e.message, hosts: [] } : { state: 'unreachable', reason: `the account host listing did not answer: ${e.message}`, hosts: [] };
            }
        account = { at: now(), value };
        return value;
    }
    const offerAt = (offers, h) => { const want = Buffer.from(h); return offers.findIndex(o => { const b = Buffer.from(o.hash); return b.length === want.length && timingSafeEqual(b, want); }); };
    /** Hashes of the codes a device is using now: each offer stays in the file, closed to everyone else, until its machine exists. */
    const held = new Set();
    /** Whether `code` answers one of this host's open offers. A match uses the offer up. */
    const verifyOffer = code => serial(async () => {
        const h = hash(String(code ?? ''));
        if (held.has(h))
            return false;
        let used = false;
        await changeSecrets(s => {
            const i = offerAt(s.offers, h);
            used = i >= 0;
            if (!used)
                return false;
            s.offers.splice(i, 1);
        });
        return used;
    });
    /** Close an open offer to every other use while a device is admitted, without using it up. → its hash, or null */
    const holdOffer = code => serial(async () => {
        const h = hash(String(code ?? ''));
        if (held.has(h) || offerAt((await secrets()).offers, h) < 0)
            return null;
        held.add(h);
        return h;
    });
    return {
        ready,
        /** → { self: { id, name, platform }, peers, offers: [{ expires }], devices: [{ id, name, kind, pairedAt }], sessions, account } */
        async state({ account: wantAccount = false } = {}) {
            const saved = await identity(), s = await secrets();
            const link = await Promise.resolve(platform()).catch(() => null);
            const acct = wantAccount ? await accountState(saved) : { state: 'not asked', hosts: [] };
            return {
                self: { ...self(saved), ...(link ? { platform: link } : {}), relay: { on: saved.relay === true, ...(relay() ?? { state: saved.relay === true ? 'starting' : 'off' }) } },
                // credential: this host holds a lasting key for it (a code alone means the pairing is not yet presented).
                peers: (Array.isArray(saved.peers) ? saved.peers : []).filter(p => HOST_ID.test(p?.id ?? '')).map(p => ({ id: p.id, name: String(p.name ?? p.id), pairedAt: p.pairedAt ?? null, credential: !!s.peers[p.id]?.key, ...(acct.state === 'listed' ? { route: relayRoute(acct.hosts, p.id) } : {}) })),
                offers: s.offers.map(o => ({ expires: o.expires })),
                devices: (Array.isArray(saved.devices) ? saved.devices : []).filter(d => typeof d?.id === 'string').map(d => ({ id: d.id, name: String(d.name ?? d.id), kind: d.kind ?? 'desktop', pairedAt: d.pairedAt ?? null })),
                sessions: (sessions() ?? []).map(c => ({ world: c.world, unit: c.unit, channel: c.channel, driver: c.driver, status: c.status, by: c.openedBy, stream: c.stream })),
                account: acct
            };
        },
        /** A one-time pairing link for this host (10 minutes). The host keeps only the code's hash. */
        offer: () => serial(async () => {
            const saved = await readJson(hostFile), code = randomBytes(32).toString('base64url');
            const expires = new Date(now() + OFFER_MS).toISOString();
            await changeSecrets(s => { s.offers = [...s.offers, { hash: hash(code), expires }].slice(-MAX_OFFERS); });
            const me = self(saved);
            return { link: pairingLink({ base: typeof linkBase === 'function' ? linkBase() : linkBase, host: me.id, name: me.name, code }), expires };
        }),
        /** Accept another host's link: it becomes a peer; its code goes to the secret file, nowhere else. */
        accept: ({ link } = {}) => serial(async () => {
            const { host, name, code } = parsePairingLink(link);
            const saved = await readJson(hostFile);
            if (host === saved.hostId)
                throw refuse('this link is this host\'s own: open it on the other host');
            const peers = (Array.isArray(saved.peers) ? saved.peers : []).filter(p => p?.id !== host);
            if (peers.length >= MAX_PEERS)
                throw refuse(`at most ${MAX_PEERS} paired hosts; forget one first`, 409);
            const peer = { id: host, name, pairedAt: new Date(now()).toISOString() };
            await changeSecrets(x => { x.peers[host] = { ...(x.peers[host]?.keyHash ? { keyHash: x.peers[host].keyHash } : {}), code }; });
            await change(hostFile, h => ({ ...h, peers: [...(Array.isArray(h.peers) ? h.peers : []).filter(p => p?.id !== host), peer] }));
            return peer;
        }),
        /** Forget a paired host: its entry and its code go. */
        forget: ({ id } = {}) => serial(async () => {
            if (!HOST_ID.test(id ?? ''))
                throw refuse(`invalid host id ${id}`);
            const saved = await readJson(hostFile), s = await secrets();
            const had = (saved.peers ?? []).some(p => p?.id === id) || id in s.peers;
            await changeSecrets(x => { if (!(id in x.peers))
                return false; delete x.peers[id]; });
            await change(hostFile, h => (h.peers ?? []).some(p => p?.id === id) ? { ...h, peers: h.peers.filter(p => p?.id !== id) } : undefined);
            if (!had)
                throw refuse(`no paired host ${id}`, 404);
            return { forgotten: id };
        }),
        /** The relay calls this when another host presents a code; the device door, when a device does. */
        verifyOffer,
        /**
         * A device presented one of this host's pairing codes (server.mjs `POST /network/pair-device`). It becomes a
         * machine of this host's account, and the answer carries that machine's runtime binding — its own credential,
         * which this host does not keep. The pairing is written to host.json before the answer leaves. No grant is made:
         * what the device may be asked to do is the account's grants' to say, like any machine's.
         * → { device: { id, name, kind }, host: { id, name }, connect: { controlUrl, token, embodimentId } }
         */
        async admitDevice({ code, name, kind = 'desktop', hwid, client } = {}) {
            if (client !== undefined && !DEVICE_CLIENTS.includes(client))
                throw refuse(`a paired device's client is one of ${DEVICE_CLIENTS.join(', ')}, not ${client}`);
            if (!DEVICE_KINDS.includes(kind))
                throw refuse(`a paired device is one of ${DEVICE_KINDS.join(', ')}, not ${kind}`);
            const label = String(name ?? '').trim().slice(0, 80);
            if (!label)
                throw refuse('a device names itself when it pairs');
            if (hwid !== undefined && !DEVICE_HWID.test(hwid))
                throw refuse('a device\'s id is 8 to 64 url-safe characters');
            const saved = await identity(), { api, apiKey } = await credential(saved);
            // The code is used only once the machine exists, so a host that cannot place the device leaves the person's
            // link usable, with the expiry it had. Pairing goes wrong exactly when the network is bad.
            if (!apiKey)
                throw refuse('this host is not signed in to an account, so it has no account to put the device on: sign in here, then pair again', 409);
            const offer = await holdOffer(code);
            if (!offer)
                throw refuse('this pairing code is not one of this host\'s open offers (used, expired or never made): make a new pairing link here', 403);
            let machine, device;
            try {
                machine = await registerMachine({ api, apiKey, name: label, kind, ...(hwid ? { hwid } : {}), ...(client ? { client } : {}), fetchImpl });
                device = { id: machine.embodimentId, name: label, kind, pairedAt: new Date(now()).toISOString() };
                await serial(async () => {
                    await change(hostFile, h => ({ ...h, devices: [...(Array.isArray(h.devices) ? h.devices : []).filter(d => d?.id !== device.id), device].slice(-MAX_DEVICES) }));
                    await changeSecrets(s => { const i = offerAt(s.offers, offer); if (i < 0)
                        return false; s.offers.splice(i, 1); });
                });
            }
            finally {
                held.delete(offer);
            }
            return { device: { id: device.id, name: label, kind }, host: self(saved), connect: { controlUrl: machine.controlUrl, token: machine.token, embodimentId: machine.embodimentId } };
        },
        // ── the relay's pairing store (./relay.mjs) ──────────────────────────────────────────────────────────────
        /**
         * A host that presented one of this host's pairing codes becomes a peer. This makes a lasting key, keeps its hash
         * here and answers the key itself once (the caller keeps it). `back` is the key the caller made for this host
         * (pairing goes both ways); this host keeps it as what it presents to the caller. → key
         */
        admitPeer: ({ id, name, back = null }) => serial(async () => {
            if (!HOST_ID.test(id ?? ''))
                throw refuse(`invalid host id ${id}`);
            const key = randomBytes(32).toString('base64url');
            await change(hostFile, saved => {
                const peers = (Array.isArray(saved.peers) ? saved.peers : []).filter(p => p?.id !== id);
                if (peers.length >= MAX_PEERS)
                    throw refuse(`at most ${MAX_PEERS} paired hosts`, 409);
                const was = (saved.peers ?? []).find(p => p?.id === id);
                return { ...saved, peers: [...peers, { id, name: String(name || was?.name || id).slice(0, 80), pairedAt: was?.pairedAt ?? new Date(now()).toISOString() }] };
            });
            await changeSecrets(s => {
                const { code: _used, ...rest } = s.peers[id] ?? {};
                s.peers[id] = { ...(back ? rest : s.peers[id]), keyHash: hash(key), ...(back ? { key: back } : {}) };
            });
            return key;
        }),
        /**
         * Before presenting a pairing code: make the key the other host will present here. Keep its hash; send the key
         * once in the pairing call as `back`. So the pairing works both ways. → key
         */
        returnKey: id => serial(async () => {
            const key = randomBytes(32).toString('base64url');
            await changeSecrets(s => {
                if (!s.peers[id])
                    throw refuse(`no paired host ${id}`, 404);
                s.peers[id] = { ...s.peers[id], keyHash: hash(key) };
            });
            return key;
        }),
        /** Whether `key` is the one this host gave peer `id` (its hash matches). */
        async checkPeer(id, key) {
            const s = await secrets(), want = s.peers[id]?.keyHash;
            if (typeof want !== 'string' || typeof key !== 'string')
                return false;
            const a = Buffer.from(want), b = Buffer.from(hash(key));
            return a.length === b.length && timingSafeEqual(a, b);
        },
        /** What this host presents to peer `id`: { key } once paired through the relay, { code } before, or null. */
        async peerSecret(id) { const p = (await secrets()).peers[id]; return p?.key ? { key: p.key } : p?.code ? { code: p.code } : null; },
        /** The lasting key peer `id` answered for our code: it replaces the code. */
        setPeerKey: (id, key) => serial(async () => {
            await changeSecrets(s => {
                if (!s.peers[id])
                    throw refuse(`no paired host ${id}`, 404);
                const { code: _used, ...rest } = s.peers[id];
                s.peers[id] = { ...rest, key };
            });
        }),
        /** Whether the person made this host reachable through the relay (host.json `relay`). */
        async relayOn() { return (await readJson(hostFile)).relay === true; },
        setRelay: on => serial(async () => (await change(hostFile, saved => ({ ...saved, relay: !!on }))).relay),
        async relayBinding() { const b = (await secrets()).relay; return b && typeof b === 'object' ? b : null; },
        setRelayBinding: binding => serial(async () => { await changeSecrets(s => { if (binding)
            s.relay = binding;
        else
            delete s.relay; }); }),
        /** This host's identity and the credential it holds for the platform (for ./relay.mjs; never for the page). */
        async platformCredential() { const saved = await identity(); return { ...await credential(saved), self: self(saved) }; },
        /** The account's hosts now (a fresh listing when asked). */
        async accountHosts({ fresh = false } = {}) { return accountState(await identity(), { fresh }); }
    };
}
