/**
 * The local platform: the api worker under workerd on this machine (docs/local-platform.md), run by this host as a
 * child process, like the 3D design service. The launcher is its own package outside the host's packages
 * (packages/runtime/platform: Miniflare and workerd are its dependencies; the host has none). `commandagi platform
 * install` installs and builds it; `commandagi platform start|stop|status` asks the running host.
 *
 *   state        <user dir>/platform/ (the launcher's folder: D1, R2, KV, the Durable Objects, the worker's log and
 *                its own secrets)
 *   the door     while it runs, the page's platform door (/platform/v1/*, account.mjs) goes to it in place of the cloud
 *   identity     a signed-in host gives it the account's id and its key's prefix and hash, never the key, so the key
 *                the host holds is accepted there too; a host never signed in gets the local user and its local key
 *   cloud out    the identity's email, name and handle are the last the cloud gave. The restart mark holds the id, the
 *                key's prefix and hash, the api and the bindings, not those words: a cloud out of reach, or a link that
 *                flaps, restarts nothing. A rotated key or another account id restarts at the next tick
 *   model keys   each service account of this host's secret store (./secrets.mjs `accountsHeld`) goes to the child
 *                as one `SVC__<SERVICE>__<ACCOUNT>` binding through the IPC channel, held in memory. Never a file, an
 *                argument or an environment variable. A change to the store restarts the platform at the next tick
 *   replica      the platform writes its strands as `platform-<host id>` (`REPLICA`), not as the cloud's `cloud`: a
 *                folder synced with both never holds two writers of one strand (docs/sync.md § rule 2)
 *   the tick     this host's timer calls the worker's scheduled handler each minute; the worker runs only the duties
 *                its `TICK_DUTIES` names (the threads', packages/runtime/platform/vars.mjs)
 *   memory       workerd has no isolate limit here, and its resident memory grows with use and does not fall when
 *                idle. Above `memoryLimitMiB` at a tick the platform restarts, at most once in `restartFloorMs`. A
 *                restart keeps all state (it is in the folder); a request in flight at that moment fails
 *
 * One tick runs at a time and waits at most `tickTimeoutMs`; a tick with no answer is recorded in `lastTick` and the
 * log, and `unansweredRestart` of them in a row restart the platform, under the same floor.
 * Nothing here retries a request. A child that ends by itself is reported, and the next tick starts it again.
 */
import { fork as forkChild } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { accountsHeld } from './secrets.mjs';
import { bindingName, bindingValue } from '../../domain/world/services.js';

export const platformPackageDir = root => path.join(root, 'packages', 'runtime', 'platform');
export const platformStateDir = userDir => path.join(userDir, 'platform');
/** What an installed launcher has: its dependency and a whole build. */
export const platformInstalled = dir => existsSync(path.join(dir, 'node_modules', 'miniflare', 'package.json')) && ['build.json', 'options.json', 'migrations.json', 'bundle/index.js', 'd1'].every(f => existsSync(path.join(dir, 'dist', f)));

/** The local platform's replica id on the host `hostId` (sync.js `REPLICA`: at most 63 characters). */
export const platformReplica = hostId => `platform-${hostId}`.slice(0, 63).replace(/-+$/, '');

/** This host's service accounts as worker bindings: { SVC__<SERVICE>__<ACCOUNT>: <JSON> }. */
export async function serviceBindings(secretsFile, env = process.env) {
    const out = {};
    for (const [service, accounts] of Object.entries(await accountsHeld(secretsFile, env)))
        for (const a of accounts) out[bindingName(service, a.name)] = bindingValue(a);
    return out;
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * → { describe(), start(), stop(), tick(), door(), close() }.
 *   replica      the platform's replica id in sync ({@link platformReplica} of this host)
 *   account      ./account.mjs createAccount(): the cloud's origin, the account key and who it is
 *   appOrigin    () → this host's URL (the worker writes links to the workbench with it)
 *   kernels      () → the kernels' bindings: the host's kernel door for each kernel and its bearer, and where each runs
 *                (docs/local-platform.md § kernels). Held in memory, as the accounts are
 *   fork         child_process.fork, for tests
 */
export function createLocalPlatform({ replica, root, userDir, globalDir, account, secretsFile, appOrigin = () => null, kernels = async () => ({}), env = process.env, fork = forkChild, dir = platformPackageDir(root), tickMs = 60_000, memoryLimitMiB = 1024, restartFloorMs = 10 * 60_000, startTimeoutMs = 300_000, tickTimeoutMs = 180_000, unansweredRestart = 3, log = () => { }, versions = process.versions } = {}) {
    const stateDir = platformStateDir(userDir);
    let child = null, running = null, starting = null, keyed = null, knownWho = null, lastWords = '', failed = null, timer = null, closed = false;
    let restarts = 0, lastRestart = 0, memoryMiB = null, lastTick = null, tickId = 0, ticking = false, unanswered = 0;
    const waiting = new Map();

    function describe() {
        const installed = platformInstalled(dir);
        return {
            installed,
            state: running ? 'running' : starting ? 'starting' : failed ? 'failed' : 'off',
            ...(running ? { url: running.base, startedAt: running.startedAt, migrated: running.migrated } : {}),
            ...(failed && !running ? { reason: failed } : {}),
            ...(!installed ? { reason: `the local platform is not installed: run \`commandagi platform install\` (${dir})` } : {}),
            stateDir, restarts, memoryMiB, lastTick, memoryLimitMiB,
        };
    }

    /** What the child is started with: the person's accounts, who the platform knows, and the door's key. */
    async function inputs() {
        const { api, apiKey } = await account.credential();
        // The kernels' bindings (`KERNEL_3D_URL`, its bearer, `KERNEL_3D_PLACE`) ride with the accounts: a change of
        // `kernels.3d.place` restarts the platform at the next tick, as a change of the accounts does.
        const bindings = { ...await serviceBindings(secretsFile, env), ...await kernels(), ...(replica ? { REPLICA: replica } : {}) };
        let identity = null;
        const name = apiKey ? await account.localAccount() : null;
        if (apiKey && name?.startsWith('acct:user:')) {
            const s = await account.status().catch(() => null);
            const userId = name.slice('acct:user:'.length);
            // The words are the last the cloud gave for this account; an outage or a refusal keeps them.
            if (s?.state === 'linked') knownWho = { userId, email: s.account?.email, name: s.account?.name, handle: s.account?.handle };
            const who = knownWho?.userId === userId ? knownWho : {};
            identity = { userId, email: who.email ?? undefined, name: who.name ?? undefined, handle: who.handle ?? undefined, prefix: apiKey.slice(0, 17), hash: createHash('sha256').update(apiKey).digest('hex') };
        }
        // The mark holds what identifies the account, not what the cloud says about it: a cloud out of reach restarts nothing.
        const ids = identity ? { userId: identity.userId, prefix: identity.prefix, hash: identity.hash } : null;
        return { api, apiKey: identity ? apiKey : null, bindings, identity, mark: digest({ api, identity: ids, bindings }) };
    }

    function launch(given) {
        // The child's environment holds none of this host's credentials (it gets what it needs over IPC).
        const own = Object.fromEntries(Object.entries(env).filter(([k]) => !/^COMMANDAGI_|^SVC__|KEY|TOKEN|SECRET|PASSWORD/i.test(k)));
        const proc = fork(path.join(dir, 'child.mjs'), [], { cwd: dir, env: { ...own, ...(versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        child = proc;
        lastWords = '';
        const keep = chunk => { lastWords = (lastWords + chunk).slice(-2000); };
        proc.stdout?.on('data', keep);
        proc.stderr?.on('data', keep);
        return new Promise((resolve, reject) => {
            const limit = setTimeout(() => { proc.kill(); reject(Error(`the local platform did not start within ${Math.round(startTimeoutMs / 1000)} s`)); }, startTimeoutMs);
            proc.on('message', m => {
                if (m?.op === 'ready') {
                    clearTimeout(limit);
                    resolve(m);
                } else if (m?.op === 'failed') {
                    clearTimeout(limit);
                    reject(Error(m.message));
                } else if (m?.op === 'ticked') {
                    waiting.get(m.id)?.(m);
                    waiting.delete(m.id);
                }
            });
            proc.on('exit', code => {
                clearTimeout(limit);
                reject(Error(`the local platform exited while starting (${code ?? 'signal'}): ${lastWords.trim().split('\n').slice(-3).join(' ') || 'no output'}`));
                if (child !== proc) return;
                child = null;
                if (running) {
                    failed = `the local platform exited (${code ?? 'signal'}): ${lastWords.trim().split('\n').slice(-3).join(' ') || 'no output'}`;
                    log(failed);
                }
                running = null;
                for (const done of waiting.values()) done({ error: 'the local platform exited' });
                waiting.clear();
            });
            proc.send({ op: 'start', options: { dir: stateDir, globalDir, cloud: given.api, app: appOrigin(), bindings: given.bindings, identity: given.identity } });
        });
    }

    async function start() {
        if (closed) throw Object.assign(Error('the host is closing'), { status: 503 });
        if (running) return describe();
        if (!platformInstalled(dir)) throw Object.assign(Error(describe().reason), { status: 503 });
        starting ??= (async () => {
            const given = await inputs();
            const ready = await launch(given);
            running = { base: ready.base, startedAt: Date.now(), migrated: ready.migrated, mark: given.mark };
            keyed = given.apiKey ?? ready.key;
            failed = null;
            log(`local platform on ${ready.base} (${ready.migrated} migrations applied, ready in ${ready.startMs} ms)`);
            // The platform put the same line in the account's notifications; the host's log says it too.
            if (ready.adopted?.notMoved) log(`local platform: ${ready.adopted.notMoved} grants, shares and mounts made signed out were not moved; make them again`);
            timer ??= setInterval(() => void tick().catch(e => log(`local platform tick: ${e.message}`)), tickMs);
            timer.unref?.();
        })().catch(e => { failed = e.message; throw Object.assign(e, { status: e.status ?? 502 }); }).finally(() => { starting = null; });
        await starting;
        return describe();
    }

    async function halt() {
        const proc = child;
        running = null;
        keyed = null;
        if (!proc) return;
        const gone = new Promise(r => proc.once('exit', r));
        try { proc.send({ op: 'stop' }); } catch { proc.kill(); }
        const hard = setTimeout(() => proc.kill('SIGKILL'), 10_000);
        await gone;
        clearTimeout(hard);
    }

    async function stop() {
        clearInterval(timer);
        timer = null;
        failed = null;
        await starting?.catch(() => { });
        await halt();
        return describe();
    }

    async function restart(why) {
        log(`local platform: restarting (${why})`);
        restarts++;
        lastRestart = Date.now();
        await halt();
        await start();
    }

    /** One minute of the platform's clock: run the scheduled handler, then keep the bounds. */
    async function tick(at = new Date()) {
        if (!running) {
            // It ended by itself: start it again once a tick, and say so.
            if (failed && timer && !starting) await start().catch(() => { });
            return describe();
        }
        const given = await inputs();
        if (given.mark !== running.mark) {
            await restart('the accounts or the account changed');
            return describe();
        }
        // One tick at a time: a stuck worker must not pile ticks up behind it.
        if (ticking) return describe();
        ticking = true;
        try {
            const proc = child, id = ++tickId;
            const answer = await new Promise(resolve => {
                const limit = setTimeout(() => { waiting.delete(id); resolve({ unanswered: true, error: `the local platform did not answer a tick within ${Math.round(tickTimeoutMs / 1000)} s` }); }, tickTimeoutMs);
                waiting.set(id, a => { clearTimeout(limit); resolve(a); });
                try {
                    proc.send({ op: 'tick', id, at: at.toISOString() });
                } catch (e) {
                    clearTimeout(limit);
                    waiting.delete(id);
                    resolve({ error: `the local platform could not be asked to tick: ${e.message}` });
                }
            });
            lastTick = { at: at.toISOString(), ...(answer.error ? { error: answer.error } : {}) };
            if (answer.error) log(`local platform tick: ${answer.error}`);
            unanswered = answer.unanswered ? unanswered + 1 : 0;
            memoryMiB = answer.memoryMiB ?? null;
            const floorPassed = Date.now() - lastRestart > restartFloorMs;
            if (unanswered >= unansweredRestart && floorPassed) {
                unanswered = 0;
                await restart(`${unansweredRestart} ticks in a row got no answer`);
            } else if (memoryMiB !== null && memoryMiB > memoryLimitMiB && floorPassed) {
                await restart(`workerd holds ${memoryMiB} MiB, over ${memoryLimitMiB} MiB`);
            }
        } finally {
            ticking = false;
        }
        return describe();
    }

    return {
        describe, start, stop, tick,
        /**
         * Where the page's platform door goes while the platform runs, with which key, and the replica id the platform
         * writes as; null when it does not run.
         */
        door: () => running && keyed ? { api: running.base, apiKey: keyed, replica: replica ?? 'platform' } : null,
        async close() {
            closed = true;
            await stop();
        },
    };
}
