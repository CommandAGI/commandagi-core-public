/**
 * This computer in the VPN overlay (docs/vpn.md): its node at the coordinator, its exit, host-wide mode, the relay
 * that carries a peer this computer cannot reach directly (./vpn-relay.mjs), and the per-thread exits that agent CLIs
 * run behind (./vpn-thread.mjs).
 *
 * State: `<user dir>/vpn/` (0700) holds the node's id and public key (node.json) and its private key (host.key,
 * 0600). The private key never leaves this computer. Preferences are settings (`vpn.exit`, `vpn.scope`,
 * `vpn.failClosed`, `vpn.allowLan`, `vpn.relay`); the user level holds them, never a folder.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_SETTING, WG_PORT, hostWidePlan, platformDown, platformPlan, relayPeers, wgQuickConfig, wgSet } from '../../domain/world/vpn.js';
import { startThreadRoute, threadSupport } from './vpn-thread.mjs';

const refuse = (message, status = 409) => Object.assign(Error(message), { status });

/** How long a peer's endpoint may stay silent before its datagrams go through the relay instead. */
const RELAY_TRY_MS = Number(process.env.COMMANDAGI_VPN_RELAY_TRY_MS ?? 5000);
const RELAY_PROGRAM = fileURLToPath(new URL('./vpn-relay.mjs', import.meta.url));

const waitForFile = async (file, ms) => {
    const end = Date.now() + ms;
    for (;;) {
        const text = await readFile(file, 'utf8').catch(() => null);
        if (text) return text;
        if (Date.now() > end) return null;
        await new Promise(r => setTimeout(r, 100));
    }
};

/** A WireGuard key pair (X25519, base64), made here; only the public half is ever sent. */
export function wgKeyPair() {
    const { publicKey, privateKey } = generateKeyPairSync('x25519');
    return {
        publicKey: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64'),
        privateKey: Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url').toString('base64'),
    };
}

const nodeName = (s = os.hostname()) => (String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'host').slice(0, 40);
const osName = (p = process.platform) => (p === 'darwin' ? 'macos' : p === 'win32' ? 'windows' : 'linux');
const localEndpoints = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `${i.address}:${WG_PORT}`).slice(0, 6);
const runCmd = argv => new Promise((resolve, reject) => {
    execFile(argv[0], argv.slice(1), (e, out, err) => (e ? reject(Error(`${argv.join(' ')}: ${err || e.message}`)) : resolve(out)));
});

/**
 * `credential()` → { api, apiKey } (account.mjs); `settings()` → the merged settings; `doorPort()` → this host's agent
 * door (a thread's control link). `run(argv)` runs a command; injectable with `fetch` for tests.
 */
export function createVpn({ userDir, credential, settings, doorPort, wg = process.env.COMMANDAGI_WG || 'wg', hostname = os.hostname(), run = runCmd, fetch: doFetch = globalThis.fetch, platform = process.platform, uid = process.getuid?.() ?? -1, log = () => {} }) {
    const dir = path.join(userDir, 'vpn');
    const nodeFile = path.join(dir, 'node.json'), keyFile = path.join(dir, 'host.key');
    const relayFile = path.join(dir, 'relay.json'), relayConfigFile = path.join(dir, 'relay-config.json');
    let hostWide = null; // { exit, plan } once applied
    let support = null;

    async function api(method, route, body) {
        const { api: origin, apiKey } = await credential();
        if (!apiKey) throw refuse('this host is not signed in to the platform: the VPN coordinator needs the account', 401);
        const r = await doFetch(`${origin}/v1${route}`, { method, headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(Error(json.message ?? json.error ?? `the coordinator answered ${r.status}`), { status: r.status, code: json.error, ...(json.topUp ? { topUp: json.topUp } : {}) });
        return json;
    }
    const prefs = async () => {
        const s = await settings();
        return { exit: s.get('vpn.exit') ?? 'auto', scope: s.get('vpn.scope') ?? 'threads', failClosed: s.get('vpn.failClosed') !== false, allowLan: s.get('vpn.allowLan') === true };
    };
    const saved = () => readFile(nodeFile, 'utf8').then(JSON.parse, () => null);

    /** This host's node, registered once (kind host). */
    async function ensureNode() {
        const known = await saved();
        if (known) return known;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const keys = wgKeyPair();
        await writeFile(keyFile, keys.privateKey + '\n', { mode: 0o600 });
        const { node } = await api('POST', '/vpn/nodes', { name: nodeName(hostname), kind: 'host', publicKey: keys.publicKey, os: osName(platform), endpoints: localEndpoints() });
        const value = { id: node.id, name: node.name, address: node.address, publicKey: keys.publicKey };
        await writeFile(`${nodeFile}.part`, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
        await rename(`${nodeFile}.part`, nodeFile);
        return value;
    }

    /** The handshake time per peer's public key, as `wg show latest-handshakes` reports it (0 = never). */
    async function handshakes(iface = 'wg0') {
        const out = await run([wg, 'show', iface, 'latest-handshakes']).catch(() => '');
        return Object.fromEntries(String(out).trim().split('\n').filter(Boolean).map(l => l.split('\t')).map(([k, t]) => [k, Number(t)]));
    }

    /**
     * Carry the peers whose endpoints do not answer through the relay (docs/vpn.md § NAT traversal): after
     * `RELAY_TRY_MS`, every peer without a handshake gets a loopback endpoint the shuttle answers on, and the shuttle
     * carries its datagrams to the relay. Null when every peer answered, when `vpn.relay` is off, or when the
     * coordinator has no relay — the direct plan then stands, as it does today.
     */
    async function startRelay(map, sinceSeconds) {
        if (!map.peers?.length) return null;
        if ((await settings()).get('vpn.relay') === 'off') return null;
        await new Promise(r => setTimeout(r, RELAY_TRY_MS));
        const keys = relayPeers(map, { handshakes: await handshakes(), since: sinceSeconds });
        if (!keys.length) return null;
        const node = await ensureNode();
        let ticket;
        try {
            ticket = await api('POST', '/vpn/relay/ticket', { nodeId: node.id });
        } catch (e) {
            log(`[vpn] ${keys.length} peer(s) do not answer and no relay is available: ${e.message}`);
            return null;
        }
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const readyFile = `${relayFile}.ready`;
        await rm(readyFile, { force: true });
        const { api: origin, apiKey } = await credential();
        await writeFile(relayConfigFile, JSON.stringify({ url: ticket.url, ticket: ticket.ticket, peers: keys, wgPort: WG_PORT, readyFile, refresh: { api: origin, apiKey, nodeId: node.id } }, null, 2) + '\n', { mode: 0o600 });
        const child = spawn(process.execPath, [RELAY_PROGRAM, '--config', relayConfigFile], { detached: true, stdio: 'ignore' });
        child.unref();
        const ready = await waitForFile(readyFile, 10000);
        if (!ready) {
            log('[vpn] the relay shuttle did not come up; the peers stay on their direct endpoints');
            return null;
        }
        const { endpoints, pid } = JSON.parse(ready);
        await run(wgSet('wg0', map, { privateKeyPath: keyFile, endpointOverride: endpoints }).map(x => (x === 'wg' ? wg : x)));
        await writeFile(relayFile, JSON.stringify({ pid, peers: keys, endpoints }, null, 2) + '\n', { mode: 0o600 });
        return { peers: keys.length };
    }

    async function stopRelay() {
        const known = await readFile(relayFile, 'utf8').then(JSON.parse, () => null);
        await rm(relayFile, { force: true });
        await rm(`${relayFile}.ready`, { force: true });
        if (!known?.pid) return false;
        try { process.kill(known.pid, 'SIGTERM'); } catch { /* already gone */ }
        return true;
    }

    async function status() {
        const p = await prefs();
        support ??= threadSupport({ wg, platform });
        const relay = await readFile(relayFile, 'utf8').then(JSON.parse, () => null);
        const base = { settings: p, threads: support, hostWide: hostWide ? { applied: true, exit: hostWide.exit } : { applied: false, needsRoot: platform === 'linux' && uid !== 0 }, relay: relay ? { applied: true, peers: relay.peers?.length ?? 0 } : { applied: false }, verified: { linux: 'loopback (network namespaces on one machine)', macos: 'none', windows: 'none' } };
        const { apiKey } = await credential();
        if (!apiKey) return { ...base, signedIn: false };
        try {
            const node = await saved();
            const [overview, map] = await Promise.all([api('GET', '/vpn/nodes'), node ? api('GET', `/vpn/nodes/${node.id}/netmap?failClosed=${p.failClosed}&allowLan=${p.allowLan}`) : null]);
            return { ...base, signedIn: true, node, netmap: map, nodes: overview.nodes, exits: overview.exits, grants: overview.grants };
        } catch (e) {
            return { ...base, signedIn: true, error: e.message };
        }
    }

    /** `vpn.exit` at the user level. A settings.json with comments is left for the person to edit. */
    async function writeExitSetting(choice) {
        const file = path.join(userDir, 'settings.json');
        const text = await readFile(file, 'utf8').catch(() => '{}');
        let value;
        try { value = JSON.parse(text || '{}'); } catch { throw refuse(`${file} has comments; set "vpn.exit": "${choice}" there yourself`); }
        value['vpn.exit'] = choice;
        await writeFile(`${file}.part`, JSON.stringify(value, null, 2) + '\n');
        await rename(`${file}.part`, file);
    }

    /** Choose the exit: off, auto, or an exit's name. Host-wide, the coordinator is told at once; for threads, at each turn. */
    async function setExit(choice) {
        if (typeof choice !== 'string' || !EXIT_SETTING.test(choice)) throw refuse('the exit is off, auto, or an exit\'s name', 400);
        const p = await prefs();
        if (choice !== 'off' && (choice !== 'auto' || p.scope === 'host')) {
            const node = await ensureNode();
            await api('POST', `/vpn/nodes/${node.id}/exit`, { choice });
        }
        await writeExitSetting(choice);
        return status();
    }

    /** Host-wide: the whole computer through the exit. Needs root on Linux; macOS and Windows plans are unverified. */
    async function up() {
        const p = await prefs();
        if (p.scope !== 'host') return { applied: false, scope: p.scope, reason: 'vpn.scope is threads: each agent thread gets its exit when it runs; nothing to bring up host-wide' };
        const node = await ensureNode();
        await stopRelay();
        if (p.exit !== 'off') await api('POST', `/vpn/nodes/${node.id}/exit`, { choice: p.exit });
        const map = await api('GET', `/vpn/nodes/${node.id}/netmap?failClosed=${p.failClosed}&allowLan=${p.allowLan}`);
        if (platform === 'linux') {
            const startedAt = Date.now();
            const plan = hostWidePlan({ map, privateKeyPath: keyFile });
            if (uid !== 0) return { applied: false, reason: 'host-wide mode changes the routes of the whole computer: run `sudo commandagi vpn up`', plan: plan.map(c => c.map(x => (typeof x === 'string' ? x : '<nftables rules file>'))) };
            for (const cmd of plan) {
                const argv = [];
                for (const x of cmd) {
                    if (typeof x === 'string') argv.push(x === 'wg' ? wg : x);
                    else { const f = path.join(dir, 'rules.nft'); await writeFile(f, x.file, { mode: 0o600 }); argv.push(f); }
                }
                await run(argv);
            }
            hostWide = { exit: map.exit?.name ?? null, plan };
            const relay = await startRelay(map, Math.floor(startedAt / 1000));
            hostWide.relay = relay;
            return { applied: true, exit: hostWide.exit, relay };
        }
        const conf = path.join(dir, 'commandagi.conf');
        await writeFile(conf, wgQuickConfig(map, (await readFile(keyFile, 'utf8')).trim()), { mode: 0o600 });
        const plan = platformPlan(osName(platform), conf);
        for (const cmd of plan) await run(cmd);
        hostWide = { exit: map.exit?.name ?? null, plan };
        return { applied: true, exit: hostWide.exit, verified: 'none' };
    }

    async function down() {
        const node = await saved();
        await stopRelay();
        if (hostWide) {
            for (const cmd of platformDown(osName(platform), path.join(dir, 'commandagi.conf'))) await run(cmd).catch(e => log(`[vpn] ${e.message}`));
            hostWide = null;
        }
        if (node) await api('POST', `/vpn/nodes/${node.id}/exit`, { choice: 'off' }).catch(e => log(`[vpn] ${e.message}`));
        return { down: true };
    }

    /**
     * Make this computer an exit of the account: a node of kind exit, offered to the account's own principals. The
     * node registers with no key; install.sh makes the key pair on the box and claims the node with it, and the
     * coordinator answers the node token there (docs/vpn.md § credentials of an exit). This host keeps only the
     * single-use claim token, which the box spends, and prints what to install.
     */
    async function offerExit({ name = `${nodeName(hostname)}-exit` } = {}) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const { node, claim } = await api('POST', '/vpn/nodes', { name, kind: 'exit', os: osName(platform), endpoints: localEndpoints() });
        const claimFile = path.join(dir, 'exit.claim');
        await writeFile(claimFile, claim + '\n', { mode: 0o600 });
        await api('POST', `/vpn/nodes/${node.id}/offer-exit`, {});
        return { node, claimFile, next: `as root: deployments/platform/control/vpn-exit/install.sh <api> ${node.id} <uplink interface>, with ${claimFile} copied to /etc/commandagi-exit/claim-token (install.sh makes the key, claims the node and writes its token)` };
    }

    /**
     * The route for one agent thread's turn, or null when the thread uses this computer's own route. It registers a
     * thread node, asks the coordinator for the exit, and starts the sandbox's host half.
     *
     * `auto` (the default) uses an exit where one can be had: a signed-in host that can sandbox a thread, and an exit
     * the account may use. Where none can be had, the thread uses this computer's route and its prompt record names no
     * exit. Fails closed: once an exit is chosen (by name, or by `auto`), a thread that cannot get it does not run
     * under `vpn.failClosed`. A paid exit the credits do not cover is such a refusal (insufficient_credits): the turn
     * never starts, so it has no network, rather than leaving by another route.
     */
    async function threadRoute({ principal }) {
        const p = await prefs();
        if (p.exit === 'off') return null;
        const auto = p.exit === 'auto';
        const none = message => { log(`[vpn] ${principal}: no exit for auto: ${message}`); return null; };
        const closed = (message, code) => {
            if (p.failClosed) throw Object.assign(refuse(`vpn.exit is ${p.exit} and vpn.failClosed is on, so the turn does not run: ${code ? `${code}: ` : ''}${message}`), { code: code ?? 'exit_unavailable' });
            log(`[vpn] ${principal} runs without its exit: ${message}`);
            return null;
        };
        if (!(await credential()).apiKey) return (auto ? none : closed)('this host is not signed in to the platform: the VPN coordinator needs the account');
        support ??= threadSupport({ wg, platform });
        if (!support.ok) return (auto ? none : closed)(support.reason);
        const keys = wgKeyPair();
        let node;
        try {
            ({ node } = await api('POST', '/vpn/nodes', { name: `thread-${randomBytes(4).toString('hex')}`, kind: 'thread', publicKey: keys.publicKey, os: 'linux' }));
            await api('POST', `/vpn/nodes/${node.id}/exit`, { choice: p.exit });
            const map = await api('GET', `/vpn/nodes/${node.id}/netmap?failClosed=true`);
            if (!map.exit?.endpoint) throw Error('the coordinator gave the thread no exit');
            const route = await startThreadRoute({ address: node.address, privateKey: keys.privateKey, exit: map.exit, doorPort: doorPort(), wg });
            return {
                exit: { id: map.exit.id, name: map.exit.name },
                wrap: route.wrap,
                close: async () => {
                    await route.close();
                    await api('DELETE', `/vpn/nodes/${node.id}`).catch(e => log(`[vpn] thread node ${node.id}: ${e.message}`));
                },
            };
        } catch (e) {
            if (node) await api('DELETE', `/vpn/nodes/${node.id}`).catch(() => {});
            if (auto && e.code === 'no_exit_available') return none(e.message);
            return closed(e.message, e.code);
        }
    }

    return { status, setExit, up, down, offerExit, threadRoute, ensureNode };
}
