/**
 * The device network, pure (docs/commandagi.md §3): hosts → worlds → units → channels, the devices app's rows over
 * that tree, pairing links, channel addresses, and which transports this computer can reach. No DOM, no network:
 * the local host (runtime/local-host/network.mjs) reports its state, the workbench (appkit/workbench/network.js,
 * devices-app.js) draws it.
 *
 * Honesty rules of the tree: the local host is online because it answered. A paired host is online only when it
 * answered through the relay just now (its worlds are what it said then); else `online: null`, state unknown. An
 * account machine is live only as far as the platform last said (a recent frame), with the time it said it.
 *
 * Reach (docs/commandagi.md §3, §8.7): hosts dial their thread's Durable Object on the platform
 * (`/v1/rt/run/<thread>`), as old commandagi's hosts did, and declare one control, `host_call` on channel `host`
 * (`HOST_CONTROL`). Another host of the same account reaches it by sending that control to the host's embodiment in
 * that thread. The thread routes it and returns the host's answer to the caller only. `RELAY_METHODS` lists what a call
 * may do: the calls that a page already makes to its own host, and nothing else.
 */
import { channelsOf, parseStreamDir, unitKey } from './streams.js';
import { realWorld } from './catalogs.js';

export const HOST_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CODE = /^[A-Za-z0-9_-]{32,128}$/;
/** A host id from a name and some random hex (the local host makes one once and keeps it in host.json). */
export function hostIdFor(name, randomHex) {
    const base = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'host';
    const id = `${base}-${String(randomHex).toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 8)}`;
    if (!HOST_ID.test(id))
        throw Error(`cannot make a host id from ${name}`);
    return id;
}
/**
 * A pairing link: the shell's one address with the code in the fragment (`/#h=…&n=…&k=…`). A browser never sends the
 * fragment to a server. The shell reads it at start (the devices app's pairing sheet).
 *   h: the offering host's id · n: its name · k: the one-time code
 */
export function pairingLink({ base, host, name, code }) {
    if (!HOST_ID.test(host ?? ''))
        throw Error(`invalid host id ${host}`);
    if (!CODE.test(code ?? ''))
        throw Error('invalid pairing code');
    return `${String(base ?? '').replace(/\/+$/, '')}/#h=${host}&n=${encodeURIComponent(String(name ?? host).slice(0, 80))}&k=${code}`;
}
/** → { host, name, code } from a pairing link (or just its fragment); throws with what is wrong. */
export function parsePairingLink(text) {
    const s = String(text ?? '').trim(), hash = s.includes('#') ? s.slice(s.indexOf('#') + 1) : s;
    const q = new URLSearchParams(hash);
    const host = q.get('h'), code = q.get('k');
    let name = q.get('n') ?? host;
    if (!host || !HOST_ID.test(host))
        throw Error('not a pairing link: it names no host (…#h=<host>&n=<name>&k=<code>)');
    if (!code || !CODE.test(code))
        throw Error('not a pairing link: its code is missing or malformed');
    name = String(name).trim().slice(0, 80) || host;
    return { host, name, code };
}
/**
 * A channel's address: `<host>|<world address>#<uid>/<channel>` (a unit key, docs/addresses.md, and the channel).
 * Inside one host the prefix adds nothing, so the address leaves it out when `host` is `self`.
 */
export function channelAddress(host, world, uid, channel, self = null) {
    const local = `${unitKey(world, uid)}/${channel}`;
    return host && host !== self ? `${host}|${local}` : local;
}
/** → { host | null, world (its address), unit, channel } from a channel address. */
export function parseAddress(address) {
    const m = /^(?:([a-z0-9][a-z0-9-]{0,47})\|)?([a-z]+:\/\/[^#|]+)#([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(String(address ?? ''));
    if (!m)
        throw Error(`not a channel address: ${address} (expected [<host>|]<world address>#<unit>/<channel>)`);
    return { host: m[1] ?? null, world: m[2], unit: m[3], channel: m[4] };
}
const LINKS = ['live', 'offline', 'unknown', 'never-connected'];
/**
 * The hosts an account lists (the API's GET /v1/accounts/:id/hosts: { account, hosts: [{ id, name, kind, status, link:
 * live | offline (its last socket closed, or it said it was going) | unknown | never-connected, lastSeenAt, platform?, hostId?, unit, thread, relay }] }), as read-only entries.
 * `hostId` is the workbench host's own id when that machine is a commandagi host (it said so when it connected). The
 * relay finds a paired host by it. The function drops anything malformed and never guesses.
 */
export function accountHosts(body) {
    const list = Array.isArray(body?.hosts) ? body.hosts : [];
    return list.filter(e => e && typeof e.id === 'string' && e.id).map(e => ({
        id: e.id, name: typeof e.name === 'string' && e.name ? e.name : e.id, kind: typeof e.kind === 'string' && e.kind ? e.kind : 'machine',
        link: LINKS.includes(e.link) ? e.link : 'unknown', status: typeof e.status === 'string' ? e.status : null,
        lastSeenAt: typeof e.lastSeenAt === 'string' || (typeof e.lastSeenAt === 'number' && Number.isFinite(e.lastSeenAt)) ? new Date(e.lastSeenAt).toISOString() : null,
        hostId: typeof e.hostId === 'string' && HOST_ID.test(e.hostId) ? e.hostId : null,
        platform: typeof e.platform === 'string' ? e.platform : null,
        thread: typeof e.thread === 'string' && e.thread ? e.thread : null,
        unit: e.unit && typeof e.unit.world === 'string' && typeof e.unit.uid === 'string' ? { world: e.unit.world, uid: e.unit.uid } : null
    }));
}
/**
 * Where to reach a paired host on the relay: the account's most recently seen machine that is that host (by hostId) and
 * has a thread. → { embodimentId, thread, link, lastSeenAt } or null (the host never connected to the relay).
 */
export function relayRoute(hosts, hostId) {
    const mine = (hosts ?? []).filter(h => h.hostId === hostId && h.thread);
    if (!mine.length)
        return null;
    const at = h => h.lastSeenAt ? Date.parse(h.lastSeenAt) : -1, rank = h => h.link === 'live' ? 1 : 0;
    const best = [...mine].sort((a, b) => rank(b) - rank(a) || at(b) - at(a))[0];
    return { embodimentId: best.id, thread: best.thread, link: best.link, lastSeenAt: best.lastSeenAt };
}
/** The one control a host declares on the relay (host-core ControlSpec shape): calls from its account's other hosts. */
export const HOST_CONTROL = Object.freeze({ channelId: 'host', kind: 'host', label: 'this host: files and channels, for the account\'s paired hosts', actions: Object.freeze(['host_call']) });
/**
 * What another host may ask through the relay: the calls a page makes to its own host, and nothing more.
 *   pair { code, back? }                  present the one-time code of this host's pairing link → { key } (the lasting
 *                                         credential; the caller keeps it, this host keeps its hash). `back` is the
 *                                         key the caller made for this host: pairing goes both ways in one act, so
 *                                         either host can call the other from then on
 *   hello                                 → { id, name }
 *   tree { folder? }                      this host's worlds → units → channels (each with the stream it is recording
 *                                         now, when one has not ended), and the channel sessions it holds, along the
 *                                         search path of `folder` (an address on this host; without one, the folder its
 *                                         person focused last)
 *   list                                  the open project's files (/fs/list/project.json)
 *   streams                               the streams this host holds open now (its agents' channel sessions and every
 *                                         open page's): [{ world, unit, channel, run, stream }], as its GET
 *                                         /devices/streams answers. A viewer of that host's files on another machine
 *                                         shows such a stream `open`, never "interrupted: state unknown"
 *   read { path, offset?, length? }       bytes of one project file (≤ 1 MB a call) → { size, offset, data (base64) }
 *   follow { path, offset?, window?, live? }
 *                                         a project file as it grows (a stream's records, its data.bin, its one media
 *                                         file: a remote channel's media) → { stream, size, window }; pushes { kind:
 *                                         bytes, offset, data } as bytes arrive (a binary frame when both ends take
 *                                         them), { kind: truncated, size } when it shrinks. `window` (bytes in flight
 *                                         before an ack; 64 KiB–8 MiB, default 1 MiB). `live` (a media file only, and
 *                                         only .mjpeg): the host moves a caller that falls more than 4 windows behind
 *                                         to a whole frame within the last half window ({ kind: skipped, from, to }).
 *                                         Its view is live; the file on the host keeps every frame
 *   follow { session, after?, from?, window? }
 *                                         a channel session as it goes → { stream, … the session }; pushes { kind:
 *                                         records | output | status } as they happen and { kind: end, end: true } when
 *                                         the session closes
 *   unfollow { stream }                   stop a follow (the platform also stops the follows of a caller that goes away)
 *   unpair                                the caller forgot this host (its person's act): this host forgets the caller too,
 *                                         so neither holds a key for the other. Needs the pairing key, like any call
 *   ack { stream, bytes }                 flow control: the caller has consumed `bytes` in all (cumulative) of the
 *                                         stream's pushes (relay-frames.js pushWeight); the host sends at most `window`
 *                                         beyond that and waits for the next ack — the follow's back-pressure
 *   open { world, reality, unit, channel, config? } · arm / run / send / stop / close / read_channel { session, … }
 *                                         a channel session on this host, as the principal the call's credential
 *                                         proves (an account credential `cagc.…` the cloud signs for the caller's
 *                                         person or agent), under THIS host's grants from that account — a channel
 *                                         this host's page holds (serial, Bluetooth) through that page
 *
 * Two callers: another host of the account (`from: <its host id>`, with the pairing `key`), and the cloud itself
 * (`from: 'cloud'`, api worker `POST /hosts/:hostId/call`: no pairing, the cloud's grants already let the caller reach
 * this host; the credential must be the host's own account's). The pairing key authenticates the host LINK, never a
 * principal. Every call but the link's own (`pair`, `unpair`, `ack`, `unfollow`, `sync_run`: LINK_METHODS) carries the caller's
 * principal `credential`: an account credential (`cagc.…`) for this host only (`aud`), which the cloud signs for the
 * principal in exchange for the principal's own credential (docs/devices.md). A name that a caller types is never a
 * principal. A host credential (`cagp_…`) never crosses: it stays on the host that issued it.
 */
/** `prove`: a proof bundle for a window of a stream here; `intent`: an intent the contract authorized (docs/integrity.md). */
export const RELAY_METHODS = Object.freeze(['pair', 'hello', 'tree', 'list', 'read', 'streams', 'write', 'follow', 'unfollow', 'ack', 'unpair', 'open', 'arm', 'run', 'send', 'stop', 'close', 'read_channel', 'frame', 'prove', 'intent', 'grant', 'grants', 'revoke', 'ingest', 'sync_run', 'code_exec', 'playbook_list', 'playbook_read', 'playbook_run', 'profile_list', 'profile_read']);
/** The methods that act on a channel: each carries the caller's principal credential. */
export const CHANNEL_METHODS = Object.freeze(['open', 'arm', 'run', 'send', 'stop', 'close', 'read_channel', 'frame']);
/**
 * The calls that keep the host link itself (pairing, forgetting, a follow's flow control, `sync_run`): the pairing key
 * suffices. `sync_run` asks for a sync round of a run folder the called host already syncs, so it reads nothing, writes
 * nothing the round would not and grants nothing (docs/agent-clis.md § posts to a member).
 */
export const LINK_METHODS = Object.freeze(['pair', 'unpair', 'ack', 'unfollow', 'sync_run']);
/** Whether a call is made by a principal, and so carries that principal's credential (every call but the link's own). */
export const carriesPrincipal = method => RELAY_METHODS.includes(method) && !LINK_METHODS.includes(method);
/** Whether a call acts on (or reads) a channel session. The host then runs it as the principal under this host's grants. */
export const actsOnChannel = (method, args) => CHANNEL_METHODS.includes(method) || (method === 'follow' && typeof args?.session === 'string');
/** A follow's window: the bytes a host has in flight to its caller before it waits for an ack (`ack`). */
export const FOLLOW_WINDOW_MIN = 64 * 1024, FOLLOW_WINDOW_MAX = 8 * 1024 * 1024, FOLLOW_WINDOW_DEFAULT = 1024 * 1024;
/** A relay stream's id (host-minted; the platform routes its pushes to the caller that followed). */
export const STREAM_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** The `from` of a call the cloud makes (not a host id a host can have: those end in `-<hex>`, hostIdFor). */
export const CLOUD_CALLER = 'cloud';
/** What crosses the relay as a principal: an account credential only (a host credential never leaves its host). */
const CREDENTIAL_RE = /^cagc\.[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,200}$/;
/** A host_call payload, checked: { from: <host id> | 'cloud', method, args, key | code (pair), back?, credential? }. */
export function validateHostCall(payload) {
    const p = payload ?? {};
    if (!HOST_ID.test(p.from ?? ''))
        throw Error('a host call names the calling host (from)');
    if (!RELAY_METHODS.includes(p.method))
        throw Error(`a host call is one of ${RELAY_METHODS.join(', ')}, not ${p.method}`);
    const args = p.args ?? {};
    if (typeof args !== 'object' || Array.isArray(args))
        throw Error('host call args are an object');
    if (p.credential !== undefined && !CREDENTIAL_RE.test(p.credential))
        throw Error('a host call carries a principal credential: an account credential (cagc.…) for the called host — a host credential (cagp_…) never leaves its host');
    if (p.from === CLOUD_CALLER) {
        if (p.method === 'pair' || p.key || p.code)
            throw Error('the cloud does not pair: it calls with an account credential');
        if (!p.credential)
            throw Error('a call from the cloud carries an account credential');
    }
    else if (p.method === 'pair') {
        if (!CODE.test(p.code ?? ''))
            throw Error('pairing presents the code from this host\'s pairing link');
        if (p.back !== undefined && !CODE.test(p.back))
            throw Error('pairing\'s return key (back) is a url-safe key of 32 to 128 characters');
    }
    else if (!CODE.test(p.key ?? ''))
        throw Error('a host call carries the pairing credential (key)');
    if (carriesPrincipal(p.method) && !p.credential)
        throw Error(`${p.method} carries the caller's principal credential (the pairing key is the host link, never a principal; a name is never a principal)`);
    if ((p.method === 'unfollow' || p.method === 'ack') && !STREAM_ID.test(args.stream ?? ''))
        throw Error(`${p.method} names the stream follow answered`);
    if (p.method === 'ack' && !(Number.isSafeInteger(args.bytes) && args.bytes >= 0))
        throw Error('ack carries the bytes consumed so far (a whole number ≥ 0)');
    if (p.method === 'sync_run' && !STREAM_ID.test(args.run ?? ''))
        throw Error('sync_run names a thread\'s run id');
    if (p.method === 'prove' && (typeof args.stream !== 'string' || !args.selector || typeof args.selector !== 'object'))
        throw Error('prove names a stream (its folder\'s address) and a selector ({ from, to, pick })');
    // A monitor's source read on the host (docs/scripts.md § the host path): only the cloud asks it, for the account's own monitors.
    if (p.method === 'ingest' && (p.from !== CLOUD_CALLER || typeof args.adapter !== 'string' || typeof args.caller !== 'string'))
        throw Error('ingest is the cloud\'s call, naming the adapter and its caller (the monitor\'s trigger)');
    if (p.method === 'intent' && (typeof args.agreement !== 'string' || !args.intent || typeof args.intent !== 'object'))
        throw Error('intent carries the agreement and the intent it authorized');
    if (p.method === 'code_exec' && (typeof args.code !== 'string' || !args.code.trim()))
        throw Error('code_exec carries a non-empty code string');
    if ((p.method === 'playbook_read' || p.method === 'playbook_run') && (typeof args.name !== 'string' || !args.name.trim()))
        throw Error(`${p.method} names the playbook (name)`);
    if (p.method === 'profile_read' && (typeof args.id !== 'string' || !args.id.trim()))
        throw Error('profile_read names the profile (id)');
    // A tree asks about a folder of the called host: an address there (local://<its host id>/<drive>/<path>).
    if (p.method === 'tree' && args.folder !== undefined && args.folder !== null && (typeof args.folder !== 'string' || !args.folder.trim()))
        throw Error('tree names the folder it asks about (folder: an address on that host)');
    if (p.method === 'follow' && args.window !== undefined && !(Number.isSafeInteger(args.window) && args.window >= FOLLOW_WINDOW_MIN && args.window <= FOLLOW_WINDOW_MAX))
        throw Error(`a follow's window is ${FOLLOW_WINDOW_MIN} to ${FOLLOW_WINDOW_MAX} bytes`);
    return { from: p.from, method: p.method, args, ...(p.code ? { code: p.code } : {}), ...(p.back ? { back: p.back } : {}), ...(p.key ? { key: p.key } : {}), ...(p.credential ? { credential: p.credential } : {}), ...(typeof p.name === 'string' ? { name: p.name.slice(0, 80) } : {}) };
}
/**
 * The network as a tree the network tab and the devices app share.
 *   state   the local host's /network/state (null on a hosted page, or before the first answer)
 *   worlds  the worlds this page has open (read with their addresses: id = address)
 *   defs    device definitions by address
 *   live(world, uid, channel) → whether a stream is open on that channel here
 *   remote  { [peer host id]: { tree?, at?, error? } } what each paired host last answered to `tree` through the relay
 * → [{ id, name, kind: local | peer | account, online: true | false | null, remote?, note?, worlds: [{ id, name, kind,
 *     units: [{ key, uid, name, device, channels: [{ id, dir, medium, format, transport, live, address }],
 *     note? }] }] }]
 */
export function networkTree({ state = null, worlds = [], defs = {}, live = () => false, remote = {} } = {}) {
    const self = state?.self ?? null, selfId = self?.id ?? 'page';
    const local = {
        id: selfId, name: self?.name ?? 'this page', kind: 'local', online: state ? true : null,
        ...(state ? {} : { note: 'no local host: only the worlds this page holds' }),
        worlds: worlds.map(w => ({
            id: w.id, name: w.name ?? w.id,
            units: (w.units ?? []).map(u => {
                const def = defs[u.deviceAddress ?? u.device];
                let channels = [], note;
                try {
                    channels = channelsOf(def, u);
                }
                catch (e) {
                    note = e.message;
                }
                return {
                    key: unitKey(w.id, u.uid), uid: u.uid, name: u.name ?? u.uid, device: u.deviceAddress ?? u.device,
                    channels: channels.map(c => ({ id: c.id, dir: c.dir, medium: c.medium, format: c.format, ...(c.transport ? { transport: c.transport } : {}), live: !!live(w.id, u.uid, c.id), address: channelAddress(selfId, w.id, u.uid, c.id) })),
                    ...(note ? { note } : {})
                };
            })
        }))
    };
    const peers = (state?.peers ?? []).map(p => {
        const r = remote[p.id], answered = r?.tree && r.at;
        const worlds = answered ? (r.tree.worlds ?? []).map(w => ({ id: w.id, name: w.name ?? w.id, units: (w.units ?? []).map(u => ({ key: unitKey(w.id, u.uid), uid: u.uid, name: u.name ?? u.uid, device: u.device, channels: (u.channels ?? []).map(c => ({ id: c.id, dir: c.dir, medium: c.medium, format: c.format, ...(c.transport ? { transport: c.transport } : {}), live: !!c.live, ...(c.stream?.dir ? { stream: { dir: c.stream.dir, ...(c.stream.file ? { file: c.stream.file } : {}) } } : {}), ...(c.driver !== undefined ? { driver: c.driver, runs: c.runs ?? null, reason: c.reason ?? null } : {}), address: channelAddress(p.id, w.id, u.uid, c.id, selfId) })), ...(u.note ? { note: u.note } : {}) })) })) : [];
        const how = !p.credential ? 'paired, not yet presented to it: the first call through the relay completes the pairing'
            : p.route === null ? 'paired · it has not connected to the relay (no route on your account)' : 'paired';
        return { id: p.id, name: p.name ?? p.id, kind: 'peer', online: answered ? true : null, remote: !!answered, note: answered ? `answered through the relay ${String(r.at).slice(11, 19)} UTC` : `${how}${r?.error ? ` · ${r.error}` : ''} · state unknown`, worlds };
    }).sort((a, b) => a.name.localeCompare(b.name));
    // An account host that is one of the paired hosts is that host, not a second entry.
    const paired = new Set((state?.peers ?? []).map(p => p.id).concat(self?.id ?? []));
    const account = (state?.account?.hosts ?? []).filter(m => !m.hostId || !paired.has(m.hostId)).map(m => ({ id: `account-${m.id}`, name: m.name, kind: 'account', online: m.link === 'live' ? true : m.link === 'offline' ? false : null, note: `${m.kind} · listed by your account${m.link === 'live' ? ' as live' : m.link === 'offline' ? ' · offline (its link closed)' : m.link === 'never-connected' ? ' · never connected' : ' · state unknown'}${m.lastSeenAt ? ` · last seen ${m.lastSeenAt.slice(0, 16).replace('T', ' ')} UTC` : ''}${m.hostId ? ` · commandagi host ${m.hostId} (pair it to reach it)` : ''}`, worlds: [] }))
        .sort((a, b) => a.name.localeCompare(b.name));
    return [local, ...peers, ...account];
}
/**
 * The standing grants (docs/devices.md § standing grants) that cover one unit, of a host's list (pure): a unit grant
 * whose world is the unit's and whose units, when named, include it. Files, market and outreach grants cover no unit.
 */
export function grantsOnUnit(grants, world, uid) {
    return (grants ?? []).filter(g => g && !g.files && !g.venues && !g.apps && g.world === world && (!g.units?.length || g.units.includes(uid)));
}
/**
 * The devices app's rows: every unit with channels of every world across the hosts, plus each account machine.
 * → [{ key, uid?, world?, worldName?, worldKind? (physical, simulation, or design: a `.3d.tsx` shown as a world), name, device?, formats (the channel formats it has), host, hostName, hostKind, online,
 *     reachable (its channels can be opened from this page), live, note? }]
 */
export function deviceRows(tree) {
    const rows = [];
    for (const host of tree) {
        // This host's channels open here; a paired host's open on that host, through the relay.
        const reachable = host.kind === 'local' || !!host.remote;
        for (const w of host.worlds)
            for (const u of w.units.filter(u => u.channels.length))
                rows.push({ key: host.kind === 'local' ? u.key : `${host.id}|${u.key}`, uid: u.uid, world: w.id, worldName: w.name, worldKind: realWorld({ ...w, address: w.address ?? w.id }) ? 'physical' : 'design', name: u.name, device: u.device, formats: [...new Set(u.channels.map(c => c.format))].sort(), host: host.id, hostName: host.name, hostKind: host.kind, online: host.online, reachable, live: u.channels.some(c => c.live), ...(u.note ? { note: u.note } : {}) });
        if (host.kind === 'account')
            rows.push({ key: host.id, name: host.name, formats: [], host: host.id, hostName: host.name, hostKind: 'account', online: host.online, reachable: false, live: false, note: host.note });
    }
    return rows;
}
/**
 * Filter chips: the values a field takes across the rows. Sorted, so that chips never reshuffle as units come and go
 * (hosts keep the tree's order: this host first). A chip row with one value is no choice; the caller hides it.
 */
export function chipsOf(rows, field) {
    const values = [...new Set(rows.flatMap(r => [r[field]].flat()).filter(v => v !== undefined && v !== null))];
    return field === 'host' ? values : values.sort();
}
/** Rows matching every chosen filter ({ device (its definition's address), format (a channel format it has), worldKind, host }; null = any). */
export function filterRows(rows, filters = {}) {
    return rows.filter(r => Object.entries(filters).every(([k, v]) => v === null || v === undefined || (k === 'format' ? r.formats.includes(v) : r[k] === v)));
}
/**
 * Which runs each unit produced: from runs and their stream folder names (`<uid>.<channel>@<replica>`; a channel that
 * several replicas recorded is one channel). A run's world is its
 * `ofAddress` (its `of` ref resolved where its run.json is, as the lister read it): a run that holds a unit's streams is of
 * that unit's world.
 * → Map<unit key (`<world address>#<uid>`), [{ run, channels: [channel] }]> newest run first.
 */
export function unitRunIndex(list) {
    const index = new Map();
    for (const { run, streams } of list) {
        const byUnit = new Map();
        for (const name of streams) {
            let s;
            try {
                s = parseStreamDir(name);
            }
            catch {
                continue;
            }
            if (s.unit === null)
                continue;
            byUnit.set(s.unit, [...new Set([...(byUnit.get(s.unit) ?? []), s.channel])]);
        }
        for (const [uid, channels] of byUnit) {
            const key = unitKey(run.ofAddress, uid);
            index.set(key, [...(index.get(key) ?? []), { run, channels: channels.sort() }]);
        }
    }
    for (const list of index.values())
        list.sort((a, b) => Date.parse(b.run.started) - Date.parse(a.run.started));
    return index;
}
/**
 * What this computer can reach now, per transport of the driver catalog (old commandagi's localDevices.ts probes,
 * prompt-free). env: { serial, bluetooth, media, display, cameras, localHost } — capability checks, never a
 * permission prompt. → [{ transport, drivers: [id], available, why }]
 */
export function reachable(drivers, env = {}) {
    const byTransport = new Map();
    for (const d of drivers)
        byTransport.set(d.transport, [...(byTransport.get(d.transport) ?? []), d]);
    const page = {
        serial: [env.serial, 'Web Serial: a port is picked when a channel connects', 'this browser has no Web Serial (use Chrome or Edge, or the desktop app)'],
        ble: [env.bluetooth, 'Web Bluetooth: a device is picked when a channel connects', 'this browser has no Web Bluetooth'],
        'usb-video': [env.media && env.cameras > 0, `${env.cameras ?? 0} camera(s) present (unlabelled until one is opened)`, env.media ? 'no camera present' : 'this page cannot capture media'],
        microphone: [env.media, 'microphone capture: asks when a channel connects', 'this page cannot capture media'],
        'display-capture': [env.display ?? env.media, 'screen capture: you pick the screen when a channel connects', 'this page cannot capture the screen']
    };
    return [...byTransport].map(([transport, list]) => {
        const ready = list.filter(d => d.status === 'implemented'), ids = list.map(d => d.id);
        if (!ready.length)
            return { transport, drivers: ids, available: false, why: `planned: ${list.map(d => d.label).join(', ')} not implemented yet` };
        if (ready.every(d => d.runs === 'host'))
            return { transport, drivers: ids, available: !!env.localHost, why: env.localHost ? `the local host runs ${ready.map(d => d.id).join(', ')}` : 'needs the local host (the desktop app, or `commandagi daemon`)' };
        const [ok, yes, no] = page[transport] ?? [false, '', `no browser probe for ${transport}`];
        return { transport, drivers: ids, available: !!ok, why: ok ? yes : no };
    });
}

