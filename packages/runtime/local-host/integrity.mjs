/**
 * This host's part in sealed streams and intents (docs/integrity.md).
 *
 * - The host key: an Ed25519 key made on first use and kept in the user level's secret folder
 *   (~/.commandagi/.secrets/host-key.json, 0600). It seals what this host records, signs its receipts, and is the
 *   executor key the command notary records. It is never in a world, a stream or a log line.
 * - The time feed: what every seal names so it was made after a block. The contract log's head, from the platform
 *   (`/public/contract/head`, whose beacon holds a block the platform read: no chain call here), and this host's own
 *   recent block when the settings name a `chain.rpc`. A verifier checks the block on the chain either way.
 * - Anchors: the hash of every seal is handed to the contract in batches (`POST /contract/seals`), so a checkpoint on
 *   the registry bounds when it existed. A device's own seals that this host keeps go there too.
 *   What was queued when a host died is found again in the files at its next start (`createSealRecovery`).
 * - The public route a sealing device fetches from this host (./drivers/host-wire.mjs): the contract log's head, from
 *   the same feed, as the platform gave it (never made up here).
 * - prove: a proof bundle for a window of a stream on this host.
 * - intent: an intent the contract's verdict authorized. This host checks the authority on the chain itself (never the
 *   caller's word), its own standing grant to the contract, and the intent's window; claims it in intents.jsonl, flushed,
 *   before anything is sent; executes it, recorded before it is sent; and signs a receipt. A repeat under the same
 *   agreement gets the receipt it already has, or waits for it, or, when a host stopped holding the claim, `unknown`:
 *   nothing runs twice.
 */
import { readFile, writeFile, mkdir, appendFile, chmod, readdir, rename, stat, open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign as nodeSign } from 'node:crypto';
import path from 'node:path';
import { keyId, sha256, hex, b64u, canonical } from '../../domain/world/seals.js';
import { proveSamples } from '../../domain/world/samples.js';
import { validateIntent, intentId, commandIdHash, inWindow, signReceipt, receiptRoot, contractPrincipal, grantVerb } from '../../domain/world/intents.js';
import { authorityRefusal, rpcAccount, rpcHistory, acceptMessage, recordMessage, rawEd25519, COMMAND_PROGRAM_ID, REGISTRY_PROGRAM_ID } from '../../domain/world/notary.js';
import { parseAddress } from '../../domain/world/addresses.js';
import { parseUnitKey } from '../../domain/world/streams.js';
import { readGrants, authorize } from './grants.mjs';
const refuse = (message, status = 403) => Object.assign(Error(message), { status });
/**
 * The host's Ed25519 key, made on first use. → { alg, key (id), spki, raw, sign(bytes), made }. `made`: this call made
 * it. A host whose key file is gone makes another, and nothing proves that the new key follows the one it lost: each
 * strand it seals from here starts a new chain (strands.mjs sealStrand; docs/integrity.md § one key, one chain).
 */
export async function hostKey(userDir) {
    const dir = path.join(userDir, '.secrets'), file = path.join(dir, 'host-key.json');
    let pkcs8, made = false;
    try {
        pkcs8 = JSON.parse(await readFile(file, 'utf8')).pkcs8;
    }
    catch (e) {
        if (e.code !== 'ENOENT')
            throw e;
        const { privateKey } = generateKeyPairSync('ed25519');
        pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
        await mkdir(dir, { recursive: true, mode: 0o700 });
        made = await writeFile(file, JSON.stringify({ alg: 'ed25519', pkcs8 }) + '\n', { mode: 0o600, flag: 'wx' }).then(() => true, async (err) => {
            // Another start made it first: use that one.
            if (err.code !== 'EEXIST')
                throw err;
            pkcs8 = JSON.parse(await readFile(file, 'utf8')).pkcs8;
            return false;
        });
        await chmod(file, 0o600).catch(() => { });
    }
    const priv = createPrivateKey({ key: Buffer.from(pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
    const spki = new Uint8Array(createPublicKey(priv).export({ format: 'der', type: 'spki' }));
    return { alg: 'ed25519', key: await keyId(spki), spki, raw: rawEd25519(spki), sign: async (bytes) => new Uint8Array(nodeSign(null, Buffer.from(bytes), priv)), made };
}
/** A log head as the platform gives it: { seq, hash, at (ms), beacon: { seq, chain, slot, hash } | null }. */
const isHead = h => Number.isInteger(h?.seq) && h.seq > 0 && /^[0-9a-f]{64}$/.test(h.hash ?? '') && Number.isFinite(h.at) && (h.beacon === null || h.beacon === undefined || (Number.isInteger(h.beacon.seq) && typeof h.beacon.chain === 'string' && Number.isInteger(h.beacon.slot) && typeof h.beacon.hash === 'string'));
/**
 * What a seal names so it was made after a block, for this host's seals and for the devices that seal on this host.
 * One fetcher and one cache per source, each kept `ttlMs` (the platform caches the head for 5 s too):
 * - `head()` → { seq, hash, at, beacon }: the contract log's head (`GET /public/contract/head` of the platform). Its
 *   beacon is a block the platform logged; one chain read a minute serves every host and device.
 * - `log()` → { seq, head }: that head as a seal names it.
 * - `block()` → { chain, slot, hash }: a recent block from this host's own `chain.rpc`, when its settings name one.
 * Each is null until its source has answered once. When the source does not answer, the last answer stays: a stale
 * head still bounds, only more loosely. Nothing is made up. A source is read once at a time, each read is cut at 5 s,
 * and after a failure it is asked again only after a wait that doubles from 1 s up to 5 min: a network that does not
 * answer (DNS down: each lookup holds one of libuv's four threads for many seconds) must not be asked at each seal
 * (the CI of 2026-10-23). `{ wait: true }` (to `head`, `log`, `block`) waits for the first answer when none is held yet:
 * for a caller that must have the head, never a seal. `why()` says why the head is missing. With neither, a seal names nothing, and says so by the
 * absence. `settings()` → { 'chain.rpc'?, 'chain.network'? }; `platform()` → { api }.
 *
 * A call never waits for the network: it gives what its source holds at once (null before the first answer), and
 * when that is older than `ttlMs`, or missing, one read starts behind it. An older block bounds a seal's time from
 * below as truly, only more loosely. The host starts the first reads when it starts (server.mjs), so its first seals
 * find them held. Why: every stream's close seals it, and a unit's stop answers after the agent's stream closed; the
 * block read is two round trips to the chain (`chain.rpc` is devnet by default, 0.2 to 5 s each), and each stop
 * waited for them: about 330 ms, over 5 s under load (2026-11-08, docs/integrity.md § time).
 */
export function createBlockFeed({ settings, platform, fetchImpl = fetch, ttlMs = 5_000, retryMaxMs = 300_000 }) {
    const source = () => ({ value: null, at: 0, error: null, reading: null, failures: 0, retryAt: 0 });
    const cache = { block: source(), head: source() };
    const cached = (name, read) => async ({ wait = false } = {}) => {
        const c = cache[name];
        if (!(c.value && Date.now() - c.at < ttlMs) && !c.reading && Date.now() >= c.retryAt)
            c.reading = refresh(c, read);
        if (wait && !c.value && c.reading)
            await c.reading;
        return c.value;
    };
    const refresh = async (c, read) => {
        try {
            const v = await read();
            c.failures = 0;
            c.retryAt = 0;
            if (v)
                Object.assign(c, { value: v, at: Date.now(), error: null });
        }
        catch (e) {
            c.error = e.message;
            c.failures += 1;
            c.retryAt = Date.now() + Math.min(1000 * 2 ** (c.failures - 1), retryMaxMs);
        }
        finally {
            c.reading = null;
        }
    };
    async function fromRpc(url, network) {
        const rpc = async (method, params) => (await (await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(5000) })).json()).result;
        const slot = await rpc('getSlot', [{ commitment: 'confirmed' }]);
        const b = await rpc('getBlock', [slot, { commitment: 'confirmed', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0 }]);
        return b?.blockhash ? { chain: network, slot, hash: b.blockhash } : null;
    }
    const head = cached('head', async () => {
        const { api } = await platform().catch(() => ({}));
        if (!api)
            throw Error('this host is not linked to the platform, so it has no contract head to give');
        let r;
        try {
            r = await fetchImpl(`${api.replace(/\/+$/, '')}/public/contract/head`, { signal: AbortSignal.timeout(5000) });
        }
        catch (e) {
            throw Error(`the platform did not answer: ${e.message}`);
        }
        const j = await r.json().catch(() => null);
        if (!r.ok)
            throw Error(`the platform answered ${r.status}${j?.error ? `: ${String(j.error).slice(0, 200)}` : ''}`);
        if (!isHead(j))
            throw Error('the platform\'s answer is not a contract head');
        return { seq: j.seq, hash: j.hash, at: j.at, beacon: j.beacon ?? null };
    });
    return {
        head,
        why: () => cache.head.error,
        async log(opts) {
            const h = await head(opts);
            return h ? { seq: h.seq, head: h.hash } : null;
        },
        block: cached('block', async () => {
            const s = await settings().catch(() => ({}));
            return s['chain.rpc'] ? fromRpc(s['chain.rpc'], s['chain.network'] ?? 'solana:devnet') : null;
        }),
    };
}
/**
 * The public route a device that seals fetches from this host (./drivers/host-wire.mjs; its firmware's logHead): the
 * contract log's head from the feed, as the platform gave it. → (pathname) → [status, body], or null for another path.
 */
export function publicChain(feed) {
    return async (pathname) => {
        if (pathname !== '/public/contract/head')
            return null;
        const h = await feed.head({ wait: true });
        return h ? [200, h] : [503, { error: feed.why() ?? 'this host has no contract head to give' }];
    };
}
/**
 * Seal hashes handed to the contract in batches of at most 1000 (the route's limit). `flush` sends batches until the
 * queue is empty or one is refused. A refused batch stays queued and nothing is dropped; the next try waits `everyMs`,
 * doubled for each refusal in a row, at most an hour (handing in a hash twice does no harm; a seal is not a command).
 */
export function createAnchors({ platform, fetchImpl = fetch, everyMs = 60_000, log = () => { }, now = () => Date.now() }) {
    const queue = [];
    let timer = null;
    let refusals = 0;
    let retryAt = 0;
    let flushing = null;
    /** One flush at a time: two would send one batch twice, then take it off the queue twice and drop the next one. */
    const flush = () => flushing ??= send().finally(() => { flushing = null; });
    const hasKey = async () => {
        const { api, apiKey } = await platform().catch(() => ({}));
        return !!(api && apiKey);
    };
    const start = () => {
        timer ??= setInterval(() => void flush(), everyMs);
        timer.unref?.();
    };
    async function send() {
        if (!queue.length || now() < retryAt)
            return null;
        const { api, apiKey } = await platform().catch(() => ({}));
        if (!api || !apiKey)
            return null;
        let last = null;
        while (queue.length) {
            const batch = queue.slice(0, 1000);
            try {
                const r = await fetchImpl(`${api.replace(/\/+$/, '')}/contract/seals`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ seals: batch }) });
                if (!r.ok)
                    throw Error(`${r.status} ${await r.text().catch(() => '')}`.trim());
                queue.splice(0, batch.length);
                refusals = 0;
                last = await r.json().catch(() => null);
            }
            catch (e) {
                refusals++;
                retryAt = now() + Math.min(everyMs * 2 ** (refusals - 1), 60 * 60_000);
                log(`[seals] ${batch.length} seal hash(es) not handed in yet, next try in ${Math.round((retryAt - now()) / 1000)}s: ${e.message}`);
                return last;
            }
        }
        return last;
    }
    return {
        async add(line) {
            queue.push(hex(await sha256(line)));
            start();
        },
        flush,
        hasKey,
        /** Queue `hashes` that are not queued already. */
        requeue(hashes) {
            const queued = new Set(queue);
            queue.push(...hashes.filter(h => !queued.has(h)));
            if (queue.length)
                start();
        },
        /** Whether any of `hashes` still waits here to be handed in. */
        waiting(hashes) {
            const queued = new Set(queue);
            return hashes.some(h => queued.has(h));
        },
        /** Which of `hashes` the log holds (`POST /contract/seals/held`, a read that spends nothing). Throws when it was not asked or not answered. */
        async held(hashes) {
            const { api, apiKey } = await platform().catch(() => ({}));
            if (!api || !apiKey)
                throw Error('this host is not signed in to the platform');
            const out = new Set();
            for (let at = 0; at < hashes.length; at += 1000) {
                const r = await fetchImpl(`${api.replace(/\/+$/, '')}/contract/seals/held`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ seals: hashes.slice(at, at + 1000) }) });
                if (!r.ok)
                    throw Error(`${r.status} ${await r.text().catch(() => '')}`.trim());
                for (const h of (await r.json()).held)
                    out.add(h);
            }
            return out;
        },
        /**
         * Hand `hashes` in now and have the log checkpointed on chain at once (`POST /contract/seals` with expedite): the
         * platform pays the fee, within the account's hourly limit. → { checkpoint, proofs } or { refused, limit? } (`limit: 'expedite-limit'` when the account's hourly limit refused it).
         */
        async expedite(hashes) {
            const { api, apiKey } = await platform().catch(() => ({}));
            if (!api || !apiKey)
                return { refused: 'this host is not signed in to the platform' };
            try {
                const r = await fetchImpl(`${api.replace(/\/+$/, '')}/contract/seals`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ seals: hashes, expedite: true }) });
                const j = await r.json().catch(() => ({}));
                return r.ok ? { checkpoint: j.checkpoint ?? null, proofs: j.proofs ?? {} } : { refused: j.detail ?? `${r.status}`, ...(j.error === 'rate_limited' ? { limit: 'expedite-limit' } : {}) };
            }
            catch (e) {
                return { refused: `the platform did not answer: ${e.message}` };
            }
        },
        stop() { clearInterval(timer); timer = null; },
        /** Beacon proofs for the log heads seals name ({ seq, head }), from the contract, keyed by head. */
        async beacons(logs) {
            const { api } = await platform().catch(() => ({}));
            const out = {};
            if (!api)
                return out;
            for (const l of logs) {
                if (out[l.head])
                    continue;
                const r = await fetchImpl(`${api.replace(/\/+$/, '')}/public/contract/beacon/${l.seq}`).catch(() => null);
                const p = r?.ok ? await r.json().catch(() => null) : null;
                if (p?.entries?.at(-1)?.hash === l.head)
                    out[l.head] = p;
            }
            return out;
        },
        /** Anchor proofs for seal hashes, from the contract (what a bundle carries). */
        async proofs(hashes) {
            const { api } = await platform().catch(() => ({}));
            const out = {};
            if (!api)
                return out;
            for (const h of hashes) {
                const r = await fetchImpl(`${api.replace(/\/+$/, '')}/public/contract/seals/${h}`).catch(() => null);
                if (r?.ok)
                    out[h] = await r.json();
            }
            return out;
        },
    };
}
/** Margin on the file times a scan compares: a file's clock is coarser than `Date.now()`. */
const MTIME_SLACK_MS = 5_000;
/** Folders with no runs of ours in them. A dot-folder is walked only when it is a level (`.commandagi`). */
const NOT_RUNS = new Set(['node_modules']);
/** The hash of every seal line in the stream files under `root` that changed since `after`. `found`: a Set it adds to. */
async function scanSeals(root, after, found, { skip, stopped }) {
    const seals = async (file) => {
        const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
        for await (const line of lines) {
            if (!line.includes('"seal"'))
                continue;
            let rec = null;
            try {
                rec = JSON.parse(line);
            }
            catch { /* a torn last line: its seal was never whole */ }
            if (rec?.kind === 'seal')
                found.add(hex(await sha256(line)));
        }
    };
    async function walk(dir) {
        const inRun = path.basename(dir) === 'streams' && path.basename(path.dirname(path.dirname(dir))) === 'runs';
        for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (stopped() || !e.isDirectory() || NOT_RUNS.has(e.name) || (e.name.startsWith('.') && e.name !== '.commandagi'))
                continue;
            const at = path.join(dir, e.name);
            if (skip(at))
                continue;
            if (!inRun) {
                await walk(at);
                continue;
            }
            const file = path.join(at, 'records.jsonl'), s = await stat(file).catch(() => null);
            if (s && s.mtimeMs >= after - MTIME_SLACK_MS)
                await seals(file).catch(() => { });
        }
    }
    await walk(root);
}
/**
 * What a host that died had queued, found again at its next start (docs/integrity.md § not after). The queue is only in
 * memory, so at each start this reads the seal lines of the stream files changed since `from`, asks the log which it
 * holds, and hands in the others. `stateFile` ({ from: ms }) moves on only once all of them are handed in, so a host
 * that dies during this, or a platform that refuses it, leaves the same work for the next try. A host with no file
 * starts it at now: what it sealed before that is sent only if a person sets `from` back. `roots()`: folders to walk;
 * `skip(dir)`: the folders not to enter. Tries again after `everyMs`, doubled up to an hour, while it runs.
 */
export function createSealRecovery({ anchors, roots, skip = () => false, stateFile, everyMs = 60_000, log = () => { }, now = () => Date.now() }) {
    let timer = null, running = null, stopped = false, tries = 0;
    let from = null, begun = 0, found = null, missing = null;
    async function attempt() {
        if (!await anchors.hasKey())
            return false;
        if (!found) {
            begun = now();
            const hashes = new Set();
            for (const root of new Set(roots()))
                await scanSeals(root, from, hashes, { skip, stopped: () => stopped });
            if (stopped)
                return false;
            found = [...hashes];
        }
        if (!missing) {
            const held = await anchors.held(found);
            missing = found.filter(h => !held.has(h));
            anchors.requeue(missing);
            if (missing.length)
                log(`[seals] ${missing.length} of ${found.length} seal hash(es) changed since the last start are not in the log: handing them in`);
        }
        await anchors.flush();
        if (anchors.waiting(missing))
            return false;
        await writeState(stateFile, begun);
        return true;
    }
    const writeState = async (file, ms) => {
        await writeFile(`${file}.tmp`, JSON.stringify({ from: ms }) + '\n');
        await rename(`${file}.tmp`, file);
    };
    function run() {
        running = attempt().catch((e) => { log(`[seals] the hashes of the last start are not checked yet: ${e.message}`); return false; }).then((done) => {
            running = null;
            if (done || stopped)
                return;
            timer = setTimeout(run, Math.min(everyMs * 2 ** tries++, 60 * 60_000));
            timer.unref?.();
        });
    }
    return {
        /** Reads where the last start got to, or sets it to now; the rest goes on behind the host's start. */
        async start() {
            from = await readFile(stateFile, 'utf8').then(t => JSON.parse(t).from).catch(() => null);
            if (!Number.isFinite(from)) {
                await writeState(stateFile, now());
                return;
            }
            run();
        },
        /** Stops here and waits for what is under way. What was not finished is the next start's. */
        async stop() {
            stopped = true;
            clearTimeout(timer);
            await running;
        },
    };
}
/**
 * prove and intent, for the relay (./relay.mjs) and the CLI. `here` maps addresses to this host's files; `control` acts
 * on channels; `writeDoor(who, args, extra)` is the host's one write door (mcp.mjs write_file) and `messageDoor` its append
 * to a run's conversation; `settings()` gives `chain.rpc`, `chain.registry`, `chain.command`.
 */
export function createIntegrity({ here, control, grantsFile, userDir, key, settings, writeDoor, messageDoor, anchors = null, now = () => Date.now() }) {
    const executedFile = path.join(userDir, 'intents.jsonl');
    /** The deliveries under way here, by command id. Only one host runs per machine, so this is the one holder of a claim. */
    const holding = new Map();
    /** What intents.jsonl says of this intent under this agreement. → { answer } | { claimed: true } | {} */
    async function ledger(agreement, id) {
        const text = await readFile(executedFile, 'utf8').catch(() => '');
        let claimed = false;
        for (const line of text.split('\n'))
            if (line.includes(id))
                try {
                    const r = JSON.parse(line);
                    if (r.intent === id && r.agreement === agreement) {
                        if (r.answer)
                            return { answer: r.answer };
                        claimed = true;
                    }
                }
                catch { /* a torn last line says nothing: its writer had not acted on it */ }
        return claimed ? { claimed } : {};
    }
    /**
     * One line, on disk when this returns. It starts on a line of its own: a host that died mid-line leaves no newline,
     * and a claim joined to that tail would parse as nothing and the intent would run again.
     */
    async function record(line) {
        await mkdir(userDir, { recursive: true });
        const file = await open(executedFile, 'a+');
        try {
            const { size } = await file.stat();
            const { buffer } = size ? await file.read(Buffer.alloc(1), 0, 1, size - 1) : { buffer: Buffer.from('\n') };
            await file.write(`${buffer[0] === 10 ? '' : '\n'}${JSON.stringify(line)}\n`);
            await file.sync();
            // A file made just now must also be in its folder after a power loss. A folder does not sync on Windows.
            if (!size) {
                const folder = await open(userDir, 'r');
                await folder.sync().catch(() => { }).finally(() => folder.close());
            }
        }
        finally {
            await file.close();
        }
    }
    /** A proof bundle for a window of a stream folder on this host. */
    async function prove(who, { stream, selector }) {
        const a = String(stream).replace(/\/+$/, '');
        if (parseAddress(a).scheme !== 'local')
            throw refuse('prove reads a stream on this host (local://…)', 400);
        const text = await readFile(here.pathOf(`${a}/records.jsonl`), 'utf8').catch(() => null);
        if (text === null)
            throw refuse(`no stream at ${a}`, 404);
        const runAddress = `${a.slice(0, a.lastIndexOf('/streams/'))}/run.json`;
        const run = a.includes('/streams/') ? await readFile(here.pathOf(runAddress), 'utf8').catch(e => {
            if (e.code === 'ENOENT') return null;
            throw e;
        }) : null;
        const bundle = await proveSamples(text, selector, { stream: a, run, signer: key });
        if (anchors) {
            const hashes = await Promise.all(bundle.seals.map(async (l) => hex(await sha256(l))));
            const found = await anchors.proofs(hashes);
            if (Object.keys(found).length)
                bundle.anchors = found;
            const heads = bundle.seals.map(l => JSON.parse(l).seal.log).filter(Boolean);
            const beacons = heads.length ? await anchors.beacons(heads) : {};
            if (Object.keys(beacons).length)
                bundle.beacons = beacons;
        }
        return bundle;
    }
    /** The receipt and the executor's signatures the notary records. */
    async function answer(cid, receiptBody) {
        const receipt = await signReceipt(receiptBody, key);
        const { root } = await receiptRoot([receipt]);
        return {
            receipt, spki: Buffer.from(key.spki).toString('base64'), root,
            accept: Buffer.from(await key.sign(acceptMessage(cid, key.raw))).toString('base64'),
            record: Buffer.from(await key.sign(recordMessage(cid, root))).toString('base64'),
        };
    }
    async function intent(who, delivery) {
        const s = await settings().catch(() => ({}));
        const registry = s['chain.registry'] ?? REGISTRY_PROGRAM_ID;
        if (who?.principal !== contractPrincipal(registry))
            throw refuse(`an intent is executed for the contract (${contractPrincipal(registry)}), not ${who?.principal}`);
        const i = validateIntent(delivery.intent), id = await intentId(i), cid = await commandIdHash(delivery.agreement, id);
        // The contract records only a receipt under the key the intent names, so a host whose key is another one acts on
        // nothing: a physical act with no receipt on chain is worse than none.
        if (i.executor && i.executor !== key.key)
            throw refuse(`this intent names executor ${i.executor}, and this host's seal key is ${key.key}: it is not this host's to execute`, 409);
        // No await between the look and the set: this is the lock. The answer of the delivery that holds it is everyone's.
        if (holding.has(cid))
            return holding.get(cid);
        const held = execute(who, s, delivery, i, id, cid).finally(() => holding.delete(cid));
        holding.set(cid, held);
        return held;
    }
    async function execute(who, s, { agreement, bytes }, i, id, cid) {
        const { answer: done, claimed } = await ledger(agreement, id);
        if (done)
            return done;
        const t = () => new Date(now()).toISOString();
        const finish = async (body) => {
            const out = await answer(cid, { intent: id, command: cid, t: t(), ...body });
            await record({ t: t(), intent: id, agreement, answer: out });
            return out;
        };
        // Before the window and the chain: a host held this claim and stopped, so the action may have gone out, and a
        // refusal would say it did not. Nothing here can say more, and nothing retries it.
        if (claimed)
            return finish({ outcome: 'unknown', reason: 'this host stopped after it claimed this intent and before it answered: the action may or may not have gone out' });
        const late = inWindow(i, now());
        if (late)
            return finish({ outcome: 'refused', reason: late });
        // The authority, from the chain itself.
        if (!s['chain.rpc'])
            return finish({ outcome: 'refused', reason: 'this host checks an intent\'s authority on the chain itself: set chain.rpc in its settings' });
        const why = await authorityRefusal({ cid, intentId: id, nowSec: Math.floor(now() / 1000), programId: s['chain.command'] ?? COMMAND_PROGRAM_ID, account: rpcAccount(s['chain.rpc']), history: rpcHistory(s['chain.rpc']) });
        if (why)
            return finish({ outcome: 'refused', reason: why });
        // The last step before the action. A host that stops before this leaves no claim: nothing was sent, and the next
        // delivery decides as this one did.
        await record({ t: t(), intent: id, agreement, claim: true });
        const as = { ...who, intent: id };
        try {
            if (i.kind === 'command') {
                const { world, uid } = parseUnitKey(i.unit);
                // The grant first, so a refusal names it before a channel opens.
                authorize(await readGrants(grantsFile), { principal: who.principal, account: who.account, world, unit: uid, channel: i.channel, verb: grantVerb(i) });
                // An intent acts on the real machine its unit names: a physical run, never inferred.
                const session = await control.open(as, { world, unit: uid, channel: i.channel, reality: 'physical' });
                try {
                    // A frame request: its receipt names the seal the device made, in the file this host kept.
                    if (i.verb === 'frame') {
                        const f = await control.frame(as, { session: session.session, expedite: i.expedite === true });
                        return finish({ outcome: 'sent', record: { stream: f.stream, seq: f.seal.seq }, reason: `the device sealed a frame: seal ${f.seal.hash}` });
                    }
                    const r = i.verb === 'arm' ? await control.arm(as, { session: session.session })
                        : i.verb === 'run' ? await control.run(as, { session: session.session, program: i.program, path: i.file })
                            : i.verb === 'send' ? await control.send(as, { session: session.session, record: i.record })
                                : await control.stop(as, { session: session.session });
                    // Sent is all a host can say: a reply or an ack never implies the commanded state. The stream's
                    // note (by the contract, naming this intent) was written before it was sent.
                    if (r?.sent === 'unknown' || r?.sent === false)
                        return finish({ outcome: r.sent === false ? 'refused' : 'unknown', reason: r.error ?? r.said });
                    return finish({ outcome: 'sent', ...(r?.status === 'running' ? { reason: 'the program is still running' } : {}) });
                }
                finally {
                    if (i.verb !== 'run')
                        await control.close(as, { session: session.session }).catch(() => { });
                }
            }
            if (i.kind === 'write') {
                const data = Buffer.from(String(bytes ?? ''), 'base64');
                if (data.length !== i.size || hex(await sha256(data)) !== i.sha256)
                    return finish({ outcome: 'refused', reason: 'the bytes delivered are not the ones the intent names' });
                // The host's one write door (mcp.mjs write_file): the contract is not a person, so a run's record and
                // members, an action file, a task's approval and a physical world's units are refused here as there.
                const { versionAt } = await import('./versions.mjs');
                await writeDoor(who, { path: i.file, base64: data.toString('base64'), expect: await versionAt(here.pathOf(i.file)) }, { intent: id });
                return finish({ outcome: 'written' });
            }
            // A message in a run's conversation, as the contract: the write door's append, in this host's own strand
            // (docs/sync.md § rule 2). The line names the contract and this intent; the receipt names the strand.
            return finish({ outcome: 'said', record: await messageDoor(who, { run: i.run, text: i.text }, { intent: id }) });
        }
        catch (e) {
            // Refused before anything was sent (a grant, a session that would not open): say so; nothing is retried.
            // A frame request answers 409 when the host or the device did not take it (nothing captured), 504 when the
            // device did not answer (unknown).
            // A write or a message the door refused (4xx) wrote nothing.
            const refused = i.kind !== 'command' ? e.status >= 400 && e.status < 500
                : (i.verb === 'frame' ? [401, 403, 404, 409] : [401, 403, 404]).includes(e.status);
            return finish({ outcome: refused ? 'refused' : 'unknown', reason: e.message });
        }
    }
    return { prove, intent };
}
export { canonical, b64u };
