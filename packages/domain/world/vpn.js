/**
 * The VPN overlay's rules (docs/vpn.md): overlay addresses, nodes, the ACL, exit use and exit choice, netmaps, the
 * WireGuard and nftables command plans, the egress token, blacklists. Pure: the api worker (the coordinator), the
 * local host, the exit node and the shell read one implementation. WebCrypto is the only platform API it uses.
 */

export const OVERLAY_CIDR = '100.64.0.0/10';
export const NODE_KINDS = ['host', 'vm', 'exit', 'thread'];
export const OPERATORS = ['commandagi', 'account'];
export const EXIT_SETTING = /^(off|auto|[a-z0-9][a-z0-9-]{0,47})$/;
export const WG_PORT = 51820;
export const PROXY_PORT = 8443;
/** A paid exit admits a node one block at a time: hold, use, settle, hold the next (docs/vpn.md § billing). */
export const BLOCK_BYTES = 1_000_000_000;
/** The unit a paid exit charges in: used bytes round up to whole megabytes (1 GB = 1000 MB, as the price catalog's `gb`). */
export const MB_BYTES = 1_000_000;
export const TOKEN_TTL_MS = 5 * 60_000;
export const ABUSE_DROPS_PER_HOUR = 100;
export const KEEPALIVE_S = 25;
/** The exit's resolver, reached only through the tunnel while the exit is on. */
export const EXIT_DNS = '1.1.1.1';
/** An exit heard from within this window is up (online for `auto`, usable for a script's read). */
export const EXIT_ONLINE_MS = 120_000;

const refuse = (message, code = 'invalid') => Object.assign(new Error(message), { code, refused: true });

// ─── addresses ───────────────────────────────────────────────────────────────────────────────────

export function ipv4ToInt(ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
    if (!m) return null;
    const o = m.slice(1).map(Number);
    if (o.some(x => x > 255)) return null;
    return ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
}
export const intToIpv4 = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function inCidr(ip, cidr) {
    const [net, bits] = cidr.split('/');
    const a = ipv4ToInt(ip), b = ipv4ToInt(net), n = Number(bits);
    if (a === null || b === null || !(n >= 0 && n <= 32)) return false;
    const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
    return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

/** The n-th overlay address (n ≥ 1). Addresses are unique across accounts so one exit serves many accounts. */
export function overlayAddress(n) {
    const base = ipv4ToInt(OVERLAY_CIDR.split('/')[0]);
    if (!Number.isInteger(n) || n < 1 || n >= 2 ** 22 - 1) throw refuse('the overlay is full', 'overlay_full');
    return intToIpv4(base + n);
}

// ─── nodes ───────────────────────────────────────────────────────────────────────────────────────

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
const KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const ENDPOINT = /^(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]{2,45}\]|[a-z0-9.-]{1,253}):(\d{1,5})$/;
const OSES = ['linux', 'macos', 'windows'];

export const isPublicKey = k => typeof k === 'string' && KEY.test(k);
export function isEndpoint(e) {
    const m = typeof e === 'string' && ENDPOINT.exec(e);
    return !!m && Number(m[2]) > 0 && Number(m[2]) < 65536;
}

/**
 * A node as a caller registers it; throws a refusal that names the field. An exit may register with no public key:
 * it makes its key on the box and claims the node with it (docs/vpn.md § credentials of an exit).
 */
export function nodeInput(body) {
    const b = body && typeof body === 'object' ? body : {};
    if (!NAME.test(b.name ?? '')) throw refuse('name: lower-case letters, digits and -, at most 48');
    if (!NODE_KINDS.includes(b.kind)) throw refuse(`kind: one of ${NODE_KINDS.join(', ')}`);
    if (!isPublicKey(b.publicKey) && !(b.publicKey == null && b.kind === 'exit'))
        throw refuse('publicKey: a WireGuard public key (44 characters of base64)');
    const os = b.os ?? 'linux';
    if (!OSES.includes(os)) throw refuse(`os: one of ${OSES.join(', ')}`);
    const endpoints = b.endpoints ?? [];
    if (!Array.isArray(endpoints) || endpoints.length > 8 || !endpoints.every(isEndpoint)) throw refuse('endpoints: at most 8 of host:port');
    const listenPort = b.listenPort ?? WG_PORT;
    if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) throw refuse('listenPort: 1–65535');
    return { name: b.name, kind: b.kind, publicKey: b.publicKey ?? null, os, endpoints, listenPort };
}

// ─── ACL and exit use ────────────────────────────────────────────────────────────────────────────

export const DEFAULT_ACL = Object.freeze({ peering: [{ src: '*', dst: '*' }] });

export function aclInput(body) {
    const peering = body?.peering;
    if (!Array.isArray(peering) || peering.length > 256) throw refuse('peering: a list of { src, dst } (at most 256)');
    for (const r of peering) {
        if (!r || typeof r !== 'object' || ![r.src, r.dst].every(x => x === '*' || NAME.test(x ?? ''))) throw refuse('peering: src and dst are a node name or *');
    }
    return { peering: peering.map(r => ({ src: r.src, dst: r.dst })) };
}

const matches = (pattern, node) => pattern === '*' || pattern === node.name;
/** Whether a peering rule lets traffic flow from `from` to `to` (docs/vpn.md § ACL). */
export function reaches(acl, from, to) {
    if (from.id === to.id || from.account !== to.account) return false;
    if (from.kind === 'thread' || to.kind === 'thread') return false;
    return (acl ?? DEFAULT_ACL).peering.some(r => matches(r.src, from) && matches(r.dst, to));
}
/**
 * Whether two nodes of one account peer at all: a rule either way puts the peer in both netmaps. The rule's direction
 * is `reaches`, carried in each netmap entry and enforced by the host's firewall (§ peerNft).
 */
export function peers(acl, a, b) {
    return reaches(acl, a, b) || reaches(acl, b, a);
}

const isPerson = principal => typeof principal === 'string' && principal.startsWith('person:');
// A script's trigger reads as the account that applied the script, whose source names the exit (docs/vpn.md § the platform's own reads).
const isTrigger = principal => typeof principal === 'string' && principal.startsWith('trigger:');
const live = (g, now) => !g.revokedAt && (!g.expiresAt || g.expiresAt > now);

/**
 * Whether `principal` of `account` may use `exit`. A person of the account, and a script's trigger (the account's own
 * read), may use the account's own exits and CommandAGI's; any other principal needs a live exit grant naming the exit or `auto`, under its byte bound.
 */
export function mayUseExit({ exit, account, principal, grants = [], usedToday = 0, now = Date.now() }) {
    if (!exit || exit.kind !== 'exit' || !exit.offersExit || exit.revokedAt) return { ok: false, reason: 'not_an_exit' };
    const ours = exit.operator === 'commandagi';
    if (!ours && exit.account !== account) return { ok: false, reason: 'exit_not_offered_to_account' };
    if (isPerson(principal) || isTrigger(principal)) return { ok: true, paid: ours };
    const grant = grants.find(g => g.account === account && g.principal === principal && live(g, now) && (g.exits.includes('auto') || g.exits.includes(exit.id)));
    if (!grant) return { ok: false, reason: 'no_exit_grant' };
    if (grant.bytesPerDay != null && usedToday >= grant.bytesPerDay) return { ok: false, reason: 'grant_bound_reached', grant: grant.id };
    return { ok: true, paid: ours, grant: grant.id };
}

/**
 * `auto`: the account's own online exits first (free), then CommandAGI's nearest (country, then continent), each
 * tier by measured round trip, then load. Returns null when none is usable.
 */
export function chooseExit(exits, { account, country = null, continent = null, rtts = {}, now = Date.now(), onlineWithinMs = EXIT_ONLINE_MS } = {}) {
    const online = exits.filter(e => e.kind === 'exit' && e.offersExit && !e.revokedAt && e.lastSeen && now - e.lastSeen <= onlineWithinMs);
    const tier = e => (e.operator !== 'commandagi' && e.account === account ? 0 : e.operator === 'commandagi' ? (e.country && e.country === country ? 1 : e.continent && e.continent === continent ? 2 : 3) : 9);
    const rank = online.filter(e => tier(e) < 9).sort((a, b) =>
        tier(a) - tier(b) || (rtts[a.id] ?? Infinity) - (rtts[b.id] ?? Infinity) || (a.load ?? 0) - (b.load ?? 0) || a.id.localeCompare(b.id));
    return rank[0] ?? null;
}

/**
 * Whether an exit answers to a selector: `auto` (any), two capital letters (an exit country: `DE`), or the exit's id or
 * name (`fsn-1`). A script's `via: vpn` source names its exit this way (docs/scripts.md § the ingest effect).
 */
export function exitMatches(exit, selector) {
    if (!exit || !selector) return false;
    if (selector === 'auto') return true;
    if (/^[A-Z]{2}$/.test(selector)) return exit.country === selector;
    return exit.id === selector || exit.name === selector;
}

// ─── netmaps ─────────────────────────────────────────────────────────────────────────────────────

const peerOf = (n, direction = null) => ({ id: n.id, name: n.name, publicKey: n.publicKey, allowedIps: [`${n.address}/32`], endpoints: n.endpoints ?? [], persistentKeepalive: KEEPALIVE_S, ...(direction ?? {}) });

/**
 * A node's netmap: itself, the account's nodes the ACL allows, and its exit (or null). `allowIn` says the peer may
 * reach this node and `allowOut` says this node may reach the peer: both are true unless a rule narrows the direction,
 * and the host's firewall enforces them (§ peerNft). A node with no key yet (an exit that has not claimed) is no peer.
 */
export function netmap({ node, nodes, acl, exit = null, failClosed = true, allowLan = false }) {
    return {
        self: { id: node.id, name: node.name, address: node.address, listenPort: node.listenPort ?? WG_PORT },
        peers: nodes.filter(n => !n.revokedAt && n.publicKey && peers(acl, node, n)).map(n => peerOf(n, { allowIn: reaches(acl, n, node), allowOut: reaches(acl, node, n) })),
        exit: exit ? { id: exit.id, name: exit.name, publicKey: exit.publicKey, endpoint: exit.endpoints?.[0] ?? null, allowedIps: ['0.0.0.0/0'], persistentKeepalive: KEEPALIVE_S, dns: EXIT_DNS, failClosed, allowLan, operator: exit.operator } : null,
    };
}

/** An exit's netmap: every node admitted to it, each allowed only its own overlay address. */
export function exitNetmap({ exit, users }) {
    return { self: { id: exit.id, name: exit.name, address: exit.address, listenPort: exit.listenPort ?? WG_PORT }, peers: users.filter(u => u.publicKey).map(n => peerOf(n)), exit: null };
}

/**
 * The peers this node carries through the relay (docs/vpn.md § NAT traversal): those with no handshake since the
 * interface came up, because their endpoints do not answer. Two nodes behind changing NATs both decide this way, so
 * both send through the relay at the same time and neither has to learn where the other is. An exit is never relayed:
 * an exit is a public endpoint by definition.
 */
export function relayPeers(map, { handshakes = {}, since = 0 } = {}) {
    return (map.peers ?? []).filter(p => !((handshakes[p.publicKey] ?? 0) >= since)).map(p => p.publicKey);
}

// ─── WireGuard and routes (argv lists; the caller runs them) ─────────────────────────────────────

/** `wg set` for a netmap: the interface key and port, every wanted peer, and the removal of every other peer. */
export function wgSet(iface, map, { privateKeyPath, current = [], endpointOverride = null } = {}) {
    const args = ['wg', 'set', iface, 'listen-port', String(map.self.listenPort)];
    if (privateKeyPath) args.push('private-key', privateKeyPath);
    const wanted = [...map.peers, ...(map.exit ? [map.exit] : [])];
    for (const p of wanted) {
        args.push('peer', p.publicKey, 'allowed-ips', p.allowedIps.join(','), 'persistent-keepalive', String(p.persistentKeepalive ?? KEEPALIVE_S));
        const ep = endpointOverride?.[p.publicKey] ?? p.endpoint ?? p.endpoints?.[0];
        if (ep) args.push('endpoint', ep);
    }
    const keep = new Set(wanted.map(p => p.publicKey));
    for (const k of current) if (!keep.has(k)) args.push('peer', k, 'remove');
    return args;
}

/**
 * Routes the interface made for peers that the netmap no longer admits. An exit deletes them: a leftover /32 into a
 * tunnel with no peer blackholes that overlay address, and shadows the real route when the address is given again.
 */
export function routeDrops(map, routed = []) {
    const keep = new Set(map.peers.map(p => p.allowedIps[0]));
    return routed.filter(addr => !keep.has(addr));
}

/**
 * A host's rules for the directions an ACL does not allow (docs/vpn.md § ACL): a peer that may not reach this node is
 * dropped on its way in, and one this node may not reach is dropped on its way out. WireGuard's session is symmetric,
 * so without them a one-way rule is two-way. A session the allowed direction opens keeps its replies (`ct state
 * established`): a rule allows a connection, not every packet. Null when every direction is allowed.
 */
export function peerNft({ iface = 'wg0', peers }) {
    const inbound = peers.filter(p => p.allowIn === false).map(p => `\n        iifname "${iface}" ip saddr ${p.allowedIps[0]} drop`);
    const outbound = peers.filter(p => p.allowOut === false).map(p => `\n        oifname "${iface}" ip daddr ${p.allowedIps[0]} drop`);
    if (!inbound.length && !outbound.length) return null;
    const chain = (hook, rules) => `
    chain ${hook} {
        type filter hook ${hook === 'in' ? 'input' : 'output'} priority filter; policy accept;
        ct state established,related accept${rules.join('')}
    }`;
    return `table inet commandagi_peers
delete table inet commandagi_peers
table inet commandagi_peers {${inbound.length ? chain('in', inbound) : ''}${outbound.length ? chain('out', outbound) : ''}
}
`;
}

/**
 * The Linux host-wide plan (as wg-quick and Tailscale's table 52): wg0 is the default route through table 51820;
 * WireGuard's own packets and the host service's sockets carry the bypass mark and use the main table, so the control
 * link never enters the tunnel. With failClosed, nothing else leaves outside wg0, and DNS goes only to the exit's
 * resolver. A direction the ACL narrows is dropped by `peerNft`, exit or no exit.
 */
export function hostWidePlan({ iface = 'wg0', map, privateKeyPath, serviceCgroup = 'system.slice/commandagi.service', lanCidrs = [] }) {
    const mark = String(WG_PORT);
    const cmds = [
        ['ip', 'link', 'add', iface, 'type', 'wireguard'],
        wgSet(iface, map, { privateKeyPath }),
        ['wg', 'set', iface, 'fwmark', mark],
        ['ip', 'address', 'add', `${map.self.address}/32`, 'dev', iface],
        ['ip', 'link', 'set', iface, 'up'],
        ...map.peers.map(p => ['ip', 'route', 'replace', p.allowedIps[0], 'dev', iface]),
    ];
    const peerRules = peerNft({ iface, peers: map.peers });
    if (peerRules) cmds.push(['nft', '-f', { file: peerRules }]);
    if (!map.exit) return cmds;
    cmds.push(
        ['ip', 'route', 'replace', 'default', 'dev', iface, 'table', mark],
        ['ip', 'rule', 'add', 'not', 'fwmark', mark, 'table', mark, 'priority', '5230'],
        ['ip', 'rule', 'add', 'table', 'main', 'suppress_prefixlength', '0', 'priority', '5220'],
        ['nft', '-f', { file: hostNft({ iface, mark, serviceCgroup, exit: map.exit, lanCidrs }) }],
    );
    return cmds;
}

export function hostNft({ iface, mark, serviceCgroup, exit, lanCidrs }) {
    const lan = exit.allowLan && lanCidrs.length ? `\n        ip daddr { ${lanCidrs.join(', ')} } accept` : '';
    const closed = exit.failClosed ? `
        oifname "${iface}" accept
        meta mark ${mark} accept${lan}
        oifname "lo" accept
        drop` : '';
    return `table inet commandagi_vpn
delete table inet commandagi_vpn
table inet commandagi_vpn {
    chain mark_control {
        type route hook output priority mangle; policy accept;
        socket cgroupv2 level 2 "${serviceCgroup}" meta mark set ${mark}
    }
    chain out {
        type filter hook output priority filter; policy accept;
        udp dport 53 ip daddr != ${exit.dns} oifname != "${iface}" drop
        tcp dport 53 ip daddr != ${exit.dns} oifname != "${iface}" drop${closed}
    }
}
`;
}

/** wg-quick's file for macOS (wireguard-go + utun) and Windows (the WireGuard service). The private key is the caller's. */
export function wgQuickConfig(map, privateKey) {
    const lines = ['[Interface]', `PrivateKey = ${privateKey}`, `Address = ${map.self.address}/32`, `ListenPort = ${map.self.listenPort}`];
    if (map.exit) lines.push(`DNS = ${map.exit.dns}`);
    for (const p of [...map.peers, ...(map.exit ? [map.exit] : [])]) {
        lines.push('', '[Peer]', `PublicKey = ${p.publicKey}`, `AllowedIPs = ${p.allowedIps.join(', ')}`, `PersistentKeepalive = ${p.persistentKeepalive ?? KEEPALIVE_S}`);
        const ep = p.endpoint ?? p.endpoints?.[0];
        if (ep) lines.push(`Endpoint = ${ep}`);
    }
    return lines.join('\n') + '\n';
}

/** The command plans for macOS and Windows. They ran on no machine (verified: none). */
export const platformPlan = (os, confPath, iface = 'commandagi') => os === 'macos'
    ? [['wg-quick', 'up', confPath]]
    : os === 'windows'
        ? [['wireguard.exe', '/installtunnelservice', confPath]]
        : null;
export const platformDown = (os, confPath, iface = 'commandagi') => os === 'macos'
    ? [['wg-quick', 'down', confPath]]
    : os === 'windows'
        ? [['wireguard.exe', '/uninstalltunnelservice', iface]]
        : [['ip', 'link', 'del', 'wg0']];

// ─── exit nodes: nftables, blacklists, abuse ─────────────────────────────────────────────────────

/** Ranges an exit never forwards to: its own LAN, the provider's metadata service, and the overlay itself. */
export const PRIVATE_V4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3'];
export const MAIL_PORTS = [25, 465, 587];

/** Spamhaus DROP/EDROP (`1.2.3.0/24 ; SBL123`), FireHOL netsets (`# comment`, one CIDR or address a line). */
export function parseBlocklist(text) {
    const v4 = [];
    for (const raw of String(text).split('\n')) {
        const line = raw.replace(/[;#].*$/, '').trim();
        if (!line) continue;
        const [ip, bits = '32'] = line.split('/');
        if (ipv4ToInt(ip) === null || !(Number(bits) >= 0 && Number(bits) <= 32)) continue;
        v4.push(`${ip}/${Number(bits)}`);
    }
    return [...new Set(v4)];
}

export const blocked = (ip, cidrs) => [...PRIVATE_V4, ...cidrs].some(c => inCidr(ip, c));

/**
 * The exit's ruleset: forward only from wg to the uplink (never wg → wg), drop private ranges, the blacklist and mail
 * ports, masquerade on the uplink. No `log` rule: named counters are the only record.
 */
export function exitNft({ wg = 'wg0', wan, overlay = OVERLAY_CIDR, blocklist = [], blockMail = true }) {
    const set = cidrs => cidrs.length ? `elements = { ${cidrs.join(', ')} }` : '';
    return `table inet commandagi_exit
delete table inet commandagi_exit
table inet commandagi_exit {
    counter forwarded {}
    counter blacklist_drops {}
    set private4 { type ipv4_addr; flags interval; auto-merge; ${set(PRIVATE_V4)} }
    set blocked4 { type ipv4_addr; flags interval; auto-merge; ${set(blocklist)} }
    set drops { type ipv4_addr; size 65535; flags dynamic,timeout; timeout 1h; counter; }
    chain forward {
        type filter hook forward priority filter; policy drop;
        ct state established,related accept
        iifname "${wg}" oifname "${wg}" drop
        iifname "${wg}" ip daddr @private4 drop
        iifname "${wg}" ip daddr @blocked4 update @drops { ip saddr } counter name blacklist_drops drop${blockMail ? `
        iifname "${wg}" tcp dport { ${MAIL_PORTS.join(', ')} } drop` : ''}
        iifname "${wg}" ip saddr ${overlay} oifname "${wan}" counter name forwarded accept
    }
    chain postrouting {
        type nat hook postrouting priority srcnat; policy accept;
        iifname "${wg}" oifname "${wan}" masquerade
    }
}
`;
}

/** Peers over the hourly blacklist-drop threshold, by public key (docs/vpn.md § blacklists and abuse). */
export const abusers = (dropsByPeer, threshold = ABUSE_DROPS_PER_HOUR) =>
    Object.entries(dropsByPeer).filter(([, n]) => n > threshold).map(([k]) => k).sort();

// ─── billing blocks ──────────────────────────────────────────────────────────────────────────────

/** Bytes a block's hold still covers; a node is admitted to a paid exit while this is positive. */
export const blockLeft = (block, used) => (block ? block.bytes - used : 0);

// ─── egress token (Ed25519; docs/vpn.md § Durable Objects) ───────────────────────────────────────

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob((s = s.replace(/=+$/, '')).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const DEST = /^[a-z0-9.-]{1,253}:\d{1,5}$/;

export async function signEgressToken(privateKey, { account, principal, exit, dest, now = Date.now(), ttlMs = TOKEN_TTL_MS, nonce }) {
    if (!DEST.test(dest)) throw refuse('dest: host:port');
    const payload = { account, principal, exit, dest, exp: now + ttlMs, nonce: nonce ?? b64u(crypto.getRandomValues(new Uint8Array(12))) };
    const body = b64u(new TextEncoder().encode(JSON.stringify(payload)));
    const sig = await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(body));
    return `${body}.${b64u(sig)}`;
}

/** The exit's check: a good signature, not expired, this exit, this destination. Returns the payload or a reason. */
export async function verifyEgressToken(publicKey, token, { exit, dest, now = Date.now() }) {
    const [body, sig, extra] = String(token ?? '').split('.');
    if (!body || !sig || extra !== undefined) return { ok: false, reason: 'malformed' };
    let good = false;
    try { good = await crypto.subtle.verify('Ed25519', publicKey, unb64u(sig), new TextEncoder().encode(body)); } catch { good = false; }
    if (!good) return { ok: false, reason: 'bad_signature' };
    let p;
    try { p = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch { return { ok: false, reason: 'malformed' }; }
    if (!(p.exp > now)) return { ok: false, reason: 'expired' };
    if (p.exit !== exit) return { ok: false, reason: 'wrong_exit' };
    if (p.dest !== String(dest).toLowerCase()) return { ok: false, reason: 'wrong_dest' };
    return { ok: true, payload: p };
}

/**
 * A relay ticket (docs/vpn.md § NAT traversal): the coordinator states that `key` is `account`'s node `node` for a
 * while. The relay's WebSocket carries it in the URL, because a client with no browser cannot set a header on one, so
 * it is short-lived and names one key: a ticket found in a log opens a socket as that key and nothing else. It is a
 * MAC with the coordinator's own secret, because the relay is the coordinator's own process, not another party's.
 */
export const RELAY_TOKEN_TTL_MS = 12 * 3600_000;

const ticketKey = async (secret, usage) => crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
const ticketSigned = body => new TextEncoder().encode(`vpn-relay\n${body}`);

export async function signRelayTicket(secret, { account, node, key, now = Date.now(), ttlMs = RELAY_TOKEN_TTL_MS, nonce }) {
    if (!isPublicKey(key)) throw refuse('key: a WireGuard public key');
    const payload = { kind: 'relay', account, node, key, exp: now + ttlMs, nonce: nonce ?? b64u(crypto.getRandomValues(new Uint8Array(12))) };
    const body = b64u(new TextEncoder().encode(JSON.stringify(payload)));
    const sig = await crypto.subtle.sign('HMAC', await ticketKey(secret, 'sign'), ticketSigned(body));
    return `${body}.${b64u(sig)}`;
}

/** The relay's check: the MAC holds, the ticket has not expired, and its account and key are usable. */
export async function verifyRelayTicket(secret, ticket, { now = Date.now() } = {}) {
    const [body, sig, extra] = String(ticket ?? '').split('.');
    if (!body || !sig || extra !== undefined) return { ok: false, reason: 'malformed' };
    let good = false;
    try { good = await crypto.subtle.verify('HMAC', await ticketKey(secret, 'verify'), unb64u(sig), ticketSigned(body)); } catch { good = false; }
    if (!good) return { ok: false, reason: 'bad_signature' };
    let p;
    try { p = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch { return { ok: false, reason: 'malformed' }; }
    if (p.kind !== 'relay') return { ok: false, reason: 'wrong_kind' };
    if (!(p.exp > now)) return { ok: false, reason: 'expired' };
    if (!isPublicKey(p.key) || typeof p.account !== 'string' || !p.account) return { ok: false, reason: 'malformed' };
    return { ok: true, payload: p };
}

export const importSigningKey = async pkcs8B64 => crypto.subtle.importKey('pkcs8', unb64u(pkcs8B64), { name: 'Ed25519' }, false, ['sign']);
export const importVerifyKey = async rawB64 => crypto.subtle.importKey('raw', unb64u(rawB64), { name: 'Ed25519' }, false, ['verify']);
