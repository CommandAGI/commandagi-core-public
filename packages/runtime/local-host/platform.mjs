/**
 * The platform link: this host dialling out to the CommandAGI platform as old commandagi's computer-host-daemon did
 * (deployments/clients/computer-host-daemon: HostManager → HostClient, capture adapters, input, terminals, the file
 * broker, the port broker, printers, the native-messaging extension bridge). This process embeds
 * that package as it is. So a machine has one host that serves the workbench locally AND is reachable from the
 * platform — and exactly one link: the background service, `workbench:dev` and the desktop app all run it here. The desktop app hands in what only it has (`hooks`: on-screen overlay and presentation windows, the
 * speaker, the display list, clipboard / photo / notification grants) and the module it bundled (`load`); it runs
 * no HostManager of its own.
 *
 * It is TypeScript with native dependencies (sharp, get-windows) and private workspace packages
 * (@commandagi/host-core), so it loads from its esbuild output (`pnpm --filter @commandagi/computer-host-daemon build`
 * → dist/index.js) or, in a checkout with dependencies installed, from source under a TypeScript loader (tsx) — the
 * source first when the sources are newer than the build or differ from what it recorded building from
 * (daemonEntries: a stale build is another link). The desktop app
 * passes its bundled copy. When none loads, the host reports the link `unavailable` with the reason, and the local
 * host runs regardless.
 *
 * The credential is the host's one account (./account.mjs: COMMANDAGI_API_KEY, or host.json `apiKey` — a plain
 * 0600 file, not the OS keychain, so the folder carries the sign-in to another machine). It is the same key the page's
 * platform door forwards with. The other credential is the COMMANDAGI_CONTROL_URL + COMMANDAGI_TOKEN binding that an
 * add-machine flow hands out. A sign-in or sign-out at the page (or the desktop's OAuth flow) reaches the link through
 * the account's change event; the link keeps no second key. The link saves its other settings (availability, name,
 * monetize, mounts, printer …) to host.json. The link never saves a credential.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { updateJsonFile } from './versions.mjs';
import { createAccount } from './account.mjs';
import { SOURCES_DIGEST, sourcesDigest } from './sources-digest.mjs';
const DAEMON = fileURLToPath(new URL('../../../deployments/clients/computer-host-daemon/', import.meta.url));
const NO_CREDENTIAL = 'no platform account: sign in at the workbench (an account key), set COMMANDAGI_API_KEY (a cagi_ key), or COMMANDAGI_CONTROL_URL + COMMANDAGI_TOKEN';
/** The sources a built link (dist/index.js) is bundled from: the daemon's own and host-core's (esbuild.mjs). */
const LINK_SOURCES = [path.join(DAEMON, 'src'), fileURLToPath(new URL('../host-core/src/', import.meta.url))];
/** The newest modification time of a .ts/.mts/.js/.mjs file under `dirs` (tests excluded), or 0. */
function newestSource(dirs) {
    let newest = 0;
    const walk = dir => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (e.name !== 'node_modules')
                    walk(p);
            }
            else if (/\.(m?ts|m?js)$/.test(e.name) && !/\.test\./.test(e.name))
                newest = Math.max(newest, statSync(p).mtimeMs);
        }
    };
    for (const d of dirs)
        walk(d);
    return newest;
}
/** The digest a build recorded beside its bundle, or null when it recorded none (an unreadable or empty file is none). */
function builtFrom(file) {
    try {
        const text = String(readFileSync(file, 'utf8')).trim();
        return /^[0-9a-f]{64}$/.test(text) ? text : null;
    }
    catch {
        return null;
    }
}
/**
 * Which entries to try, in order (pure but for the file system): the build first, unless the checkout's sources
 * differ from what it was built from. A build left from before a `git pull` is a different link (the one of
 * 2026-09-28 registered a new machine at every start: it did not send the host id), and nothing would say so. In
 * that case the source comes first (under tsx), and the stale build is the fallback, named as stale.
 *
 * "Differ" is a newer modification time, or — because a checkout can put the old times back — content other than
 * the digest the build wrote beside itself (`sources-digest.mjs`). A build without that file (one made before it
 * existed, or the staged copy the npm package ships, which carries no sources) is compared by time alone.
 */
export function daemonEntries({ dir = DAEMON, sources = LINK_SOURCES } = {}) {
    const dist = path.join(dir, 'dist', 'index.js'), src = path.join(dir, 'src', 'index.ts');
    const built = (() => { try {
        return statSync(dist).mtimeMs;
    }
    catch {
        return null;
    } })();
    const hasSource = existsSync(src);
    let stale = false;
    if (built !== null && hasSource) {
        stale = newestSource(sources) > built;
        if (!stale) {
            const recorded = builtFrom(path.join(dir, 'dist', SOURCES_DIGEST));
            stale = recorded !== null && recorded !== sourcesDigest(sources);
        }
    }
    const entries = [];
    if (built !== null && !stale)
        entries.push({ entry: dist, kind: 'build' });
    if (hasSource)
        entries.push({ entry: src, kind: 'source' });
    if (stale)
        entries.push({ entry: dist, kind: 'stale build' });
    return entries;
}
/**
 * Import one entry: a build as it is; the TypeScript source through tsx's loader (tsImport, from the daemon's own
 * devDependencies in a checkout with dependencies installed).
 */
async function importEntry({ entry, kind }, dir) {
    if (kind !== 'source')
        return import(pathToFileURL(entry).href);
    const resolveTsx = from => { try {
        return createRequire(from).resolve('tsx/esm/api');
    }
    catch {
        return null;
    } };
    const api = resolveTsx(path.join(dir, 'package.json')) ?? resolveTsx(import.meta.url);
    if (!api)
        throw Object.assign(Error('no TypeScript loader (tsx) to run the source with'), { code: 'NO_TSX' });
    const { tsImport } = await import(pathToFileURL(api).href);
    return tsImport(pathToFileURL(entry).href, import.meta.url);
}
export async function loadDaemon({ dir = DAEMON, sources = LINK_SOURCES, log = console.log, importer = importEntry } = {}) {
    const tried = [], entries = daemonEntries({ dir, sources }), stale = entries.some(c => c.kind === 'stale build');
    for (const candidate of entries)
        try {
            const mod = await importer(candidate, dir);
            if (candidate.kind === 'stale build')
                log(`[platform] the link's build (${path.relative(dir, candidate.entry)}) is older than its sources and the sources did not load: running the old build — rebuild it with \`pnpm --filter @commandagi/computer-host-daemon build\``);
            else if (candidate.kind === 'source' && stale)
                log(`[platform] the link's build is older than its sources: running the sources`);
            return mod;
        }
        catch (e) {
            tried.push(`${path.relative(dir, candidate.entry)} (${candidate.kind}): ${e.code ?? e.message.split('\n')[0]}`);
        }
    throw Error(`the platform link (deployments/clients/computer-host-daemon) did not load (${tried.join('; ') || 'no build and no source'}); build it with \`pnpm install && pnpm --filter @commandagi/computer-host-daemon build\``);
}
/**
 * Save the link's own choices into host.json as it is on disk now. Keep other writers' keys as they are (the
 * account's key, the device network's host id and paired hosts). Never save a credential or a binding.
 */
async function saveChoices(file, patch) {
    // host.json is shared with the account and the network: change these keys on the file as it is (versions.mjs).
    await updateJsonFile(file, current => ({ ...current, ...choicesPatch(patch) }), { mode: 0o600 });
}
/** A config patch as the link takes it: credentials change only through the account, never through apply (pure). */
export function choicesPatch(patch) {
    const { apiKey: _k, connect: _c, ...rest } = patch ?? {};
    return rest;
}
/**
 * → { state: 'linked' | 'off' | 'unavailable', reason?, getState(), config(), apply(patch), onChange(fn),
 *     refreshOutputs(), stop(), close() }
 * `name` and `monetize` are the old `commandagi daemon run --name/--monetize` flags; `available` (default: true for the
 * background service, the saved choice when the embedder passes null) is whether this machine shares itself.
 */
export async function startPlatform({ env = process.env, userDir, account = null, name, monetize = false, available = true, hooks = {}, log = console.log, load = loadDaemon } = {}) {
    account ??= createAccount({ env, userDir });
    const off = (state, reason) => ({ state, reason, getState: () => ({ platform: state, platformReason: reason }), config: () => null, async apply() { throw Object.assign(Error(`the platform link is ${state}: ${reason}`), { status: 409 }); }, onChange: () => () => { }, async refreshOutputs() { }, stop() { }, close() { } });
    let mod;
    try {
        mod = await load({ log });
    }
    catch (e) {
        return off('unavailable', e.message);
    }
    try {
        return await link(mod);
    }
    catch (e) {
        return off('unavailable', e.message);
    }
    async function link(mod) {
        const file = mod.configPath?.() ?? path.join(env.COMMANDAGI_CONFIG_DIR || userDir, 'host.json');
        const loaded = mod.loadConfig(), cred = await account.credential();
        let cfg = { ...loaded, apiKey: cred.apiKey ?? undefined };
        const chosen = { ...(available !== null ? { available } : {}), ...(monetize ? { monetize: true } : {}), ...(name ? { embodimentName: name } : {}) };
        cfg = { ...cfg, ...chosen };
        if (Object.keys(chosen).length)
            await saveChoices(file, chosen);
        // One platform identity per machine: the device network's host id goes with the registration (the platform lands
        // a host registering again on the machine it already is), and the relay's calls ride this link's socket
        // (setHostCalls, from ./relay.mjs useLink) instead of a second one.
        const hostId = await readFile(file, 'utf8').then(t => JSON.parse(t).hostId, () => undefined);
        const manager = new mod.HostManager(cfg, { ...hooks, ...(typeof hostId === 'string' && hostId ? { hostId } : {}) });
        const credentialed = () => !!(cfg.apiKey || cfg.connect);
        let timer = null, closed = false, generation = 0, lastShare = null;
        // The link reports the same state at every frame, and a refused frame is reported as an error each time: a host
        // with no graphical session cannot share its screen, and saying so once is enough. Log a state line only when
        // the state or the error changes.
        manager.onChange(s => {
            const share = `share=${s.direct} rentals=${s.rentalState}(${s.activeRentals})${s.lastError ? ` err=${s.lastError}` : ''}`;
            if (share === lastShare)
                return;
            lastShare = share;
            log(`[platform] ${new Date().toISOString()} ${share}`);
        });
        // A background host outlives network loss. It logs a failed connect (visible in /state as lastError) and tries
        // again with backoff. This reconnects a link; it never re-sends a device command. A newer credential starts a
        // new attempt chain; an older chain stops at its next step.
        const connect = async (step, attempt = 0, gen = ++generation) => {
            clearTimeout(timer);
            if (closed || gen !== generation)
                return;
            try {
                await step();
                // The link is up. A key this host trusts for its own account follows a rotation of that key
                // (account.mjs refreshOwnKey).
                void account.refreshOwnKey?.().catch(() => { });
            }
            catch (e) {
                if (closed || gen !== generation || !credentialed())
                    return;
                const delay = Math.min(60000, 5000 * 2 ** attempt);
                log(`[platform] ${new Date().toISOString()} connect failed: ${e?.message ?? e} — retrying in ${delay / 1000}s`);
                timer = setTimeout(() => void connect(() => manager.reconcile(), attempt + 1, gen), delay);
                timer.unref?.();
            }
        };
        if (credentialed())
            void connect(() => manager.reconcile());
        // The account is the one credential: a sign-in, sign-out or token refresh reaches the running link here.
        const unsubscribe = account.onChange(async c => {
            if (closed || (c.apiKey ?? null) === (cfg.apiKey ?? null))
                return;
            cfg = { ...cfg, apiKey: c.apiKey ?? undefined };
            await connect(() => manager.apply({ apiKey: c.apiKey ?? undefined }));
        });
        return {
            get state() { return credentialed() ? 'linked' : 'off'; },
            get reason() { return credentialed() ? undefined : NO_CREDENTIAL; },
            getState: () => ({ platform: credentialed() ? 'linked' : 'off', ...(credentialed() ? {} : { platformReason: NO_CREDENTIAL }), ...manager.getState() }),
            /** The link's settings, never its secrets. */
            config: () => ({ ...cfg, apiKey: cfg.apiKey ? '***' : undefined, pollToken: undefined, connect: cfg.connect ? { ...cfg.connect, token: '***' } : undefined }),
            /** A settings change (availability, name, monetize, mounts, printer …): save it, then reconcile. */
            async apply(patch) {
                const choices = choicesPatch(patch);
                cfg = { ...cfg, ...choices };
                await saveChoices(file, choices);
                await manager.apply(choices);
            },
            onChange: fn => manager.onChange(fn),
            // The device network's calls on this link's one socket (./relay.mjs).
            setHostCalls: provider => manager.setHostCalls(provider),
            relayCarrier: () => manager.relayCarrier(),
            refreshOutputs: () => manager.refreshOutputs(),
            stop: () => manager.stop(),
            close() { closed = true; clearTimeout(timer); unsubscribe(); manager.stop(); }
        };
    }
}
