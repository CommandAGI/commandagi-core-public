/**
 * A kernel that this host runs on loopback (docs/local-platform.md § kernels): the fea kernel (./fea.mjs) and the slicer
 * (./slicer.mjs). Started on first use, stopped with the host. Which run, first found wins:
 *
 *   configured   `<prefix>_URL` + `<prefix>_TOKEN` of the environment: one run elsewhere, used as it is
 *   native       the kernel's engine is on this computer: its own program runs here (`native(port, token)`)
 *   the image    an image the kernel's install built (`image.tag`): Docker publishes it on an assigned loopback port
 *
 * The bearer is fresh and random each start, held in memory, never written or shown. Nothing here retries.
 *
 * A kernel this host starts ends with it, however the host ends (CORE-55: a crashed CLI left its container running for
 * hours). The kernel runs with `EXIT_WITH_STDIN=1` and a pipe on its standard input that only this process holds: when
 * this process ends (an exit, a crash, kill -9) the pipe closes and the kernel exits; `docker run -i` passes the end to
 * the container, which `--rm` removes. An exit of this process also removes the container by name, as `stop()` does.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/** The kernel's own environment for a native run: this host's, without its credentials. */
export const ownEnv = env => Object.fromEntries(Object.entries(env).filter(([k]) => !/^COMMANDAGI_|KEY|TOKEN|SECRET|PASSWORD/i.test(k)));

/** Build an image (`docker build`), its output to `output` → { tag } or throws. `context`: the build context folder. */
export function buildImage({ tag, context, dockerfile, spawnImpl = spawn, output = process.stdout }) {
    return new Promise((resolve, reject) => {
        const p = spawnImpl('docker', ['build', ...(dockerfile ? ['-f', dockerfile] : []), '-t', tag, context], { stdio: ['ignore', 'pipe', 'pipe'] });
        p.stdout?.on('data', c => output?.write(c));
        p.stderr?.on('data', c => output?.write(c));
        p.on('error', e => reject(Error(`docker could not start: ${e.message}`)));
        p.on('exit', code => code === 0 ? resolve({ tag }) : reject(Error(`docker build ${tag} exited ${code}`)));
    });
}

/**
 * A request with no time limit, answered as `fetch` answers ({ status, ok, json() }). One level of a study can solve
 * for longer than five minutes, and Node's `fetch` gives up on an answer whose headers take longer than that ("fetch
 * failed": a Z plate's second level, 2026-10-15). The answer is read by `answerReader` as it arrives: a kernel's
 * outputs can be larger than one string may be (a 568,000-node level's results are over 512 MB, CORE-55), so each
 * output's `bytes` is a Uint8Array here, never base64 text. An error while reading rejects the promise; it never
 * escapes from an event handler, where it would end the process.
 */
export function untimedFetch(url, init = {}) {
    const { request } = url.startsWith('https:') ? https : http;
    return new Promise((resolve, reject) => {
        const req = request(url, { method: init.method ?? 'GET', headers: init.headers }, res => {
            const reader = answerReader();
            res.on('data', c => {
                try {
                    reader.push(c);
                }
                catch (e) {
                    res.destroy();
                    reject(e);
                }
            });
            res.on('error', reject);
            res.on('end', () => {
                let parsed;
                try {
                    parsed = reader.end();
                }
                catch (e) {
                    parsed = e instanceof Error ? e : Error(String(e));
                }
                resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, json: async () => { if (parsed instanceof Error) throw parsed; return parsed; } });
            });
        });
        req.on('error', reject);
        req.end(init.body);
    });
}

const QUOTE = 0x22, BACKSLASH = 0x5c, COLON = 0x3a;
const BLANK = new Set([0x20, 0x09, 0x0a, 0x0d]);
/** What stands in the answer's text for a decoded output: a JSON string that base64 can never be (it starts with NUL). */
const BLOB = '\u0000blob:';

/**
 * Reads a kernel's JSON answer from its chunks: `push(chunk)`, then `end()` → the value. Every string that is the
 * value of a `bytes` key (the kernel contract's base64 of a file) is decoded as it streams past, into a Uint8Array in
 * its place; the rest of the answer (its result: kilobytes) is parsed as JSON. Base64 holds no quote and no escape, so
 * such a string ends at its next quote.
 */
export function answerReader() {
    const text = [], blobs = [];
    let state = 'json', key = null, colon = false, collected = null, escaped = false, carry = '', pieces = [];
    const decode = (chunk, last) => {
        const s = carry + chunk.toString('latin1'), whole = last ? s.length : s.length - (s.length % 4);
        if (whole)
            pieces.push(Buffer.from(s.slice(0, whole), 'base64'));
        carry = s.slice(whole);
    };
    return {
        push(chunk) {
            let i = 0, from = 0;
            while (i < chunk.length) {
                if (state === 'blob') {
                    const q = chunk.indexOf(QUOTE, i);
                    if (q < 0) {
                        decode(chunk.subarray(i), false);
                        return;
                    }
                    decode(chunk.subarray(i, q), true);
                    const all = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
                    blobs.push(new Uint8Array(all.buffer, all.byteOffset, all.byteLength));
                    pieces = [];
                    carry = '';
                    text.push(Buffer.from(`${JSON.stringify(`${BLOB}${blobs.length - 1}`).slice(1)}`));
                    state = 'json';
                    i = from = q + 1;
                    continue;
                }
                const b = chunk[i++];
                if (state === 'string') {
                    if (escaped)
                        escaped = false;
                    else if (b === BACKSLASH)
                        escaped = true;
                    else if (b === QUOTE) {
                        state = 'json';
                        key = collected?.length === 5 ? Buffer.from(collected).toString('latin1') : null;
                        collected = null;
                        continue;
                    }
                    if (collected && collected.length < 6)
                        collected.push(b);
                    continue;
                }
                if (b === QUOTE && key === 'bytes' && colon) {
                    // The opening quote is kept; the placeholder and the closing quote are written where the string ends.
                    text.push(chunk.subarray(from, i));
                    state = 'blob';
                    key = null;
                    colon = false;
                    continue;
                }
                if (b === QUOTE) {
                    state = 'string';
                    collected = [];
                    escaped = false;
                    key = null;
                    colon = false;
                }
                else if (b === COLON)
                    colon = key !== null;
                else if (!BLANK.has(b)) {
                    key = null;
                    colon = false;
                }
            }
            if (state !== 'blob' && from < chunk.length)
                text.push(chunk.subarray(from));
        },
        end() {
            if (state !== 'json')
                throw Error('the kernel\'s answer ended inside a string');
            return JSON.parse(Buffer.concat(text).toString('utf8'), (k, v) => k === 'bytes' && typeof v === 'string' && v.startsWith(BLOB) ? blobs[Number(v.slice(BLOB.length))] : v);
        },
    };
}

/** An output's bytes as a Buffer: decoded by `answerReader`, or base64 text (an answer from elsewhere). */
export const outputBuffer = f => f.bytes instanceof Uint8Array ? Buffer.from(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength) : Buffer.from(f.bytes, 'base64');

/** A kernel's answer as JSON text again, for the page (the host's kernel routes): each output's bytes as base64. */
export const answerJson = body => JSON.stringify(body, (k, v) => k === 'bytes' && v instanceof Uint8Array ? Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') : v);

/**
 * A service of createKernelService as a transport of the kernel contract (packages/domain/world/kernels.js): started
 * on first use; one that is not installed is absent, so the next place runs.
 */
export function kernelTransport(service, name, fetchImpl = untimedFetch) {
    return async (route, request) => {
        let t;
        try {
            t = await service.ensure();
        }
        catch (e) {
            if (e.status === 503)
                throw Object.assign(Error(e.message), { absent: true });
            throw e;
        }
        const r = await fetchImpl(`${t.url}${route}`, request ? { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` }, body: JSON.stringify(request) } : { headers: { authorization: `Bearer ${t.token}` } });
        return { status: r.status, body: await r.json().catch(() => ({ error: `the ${name} kernel answered ${r.status} with no JSON` })) };
    };
}

/**
 * { describe(), ensure() → { url, token }, running(), refresh(), stop(), close() }.
 *
 *   name           the kernel's name, in what it says
 *   configured     { url, token } of a run elsewhere, or null
 *   runtime()      → { via: 'native' | 'image', tag? } or { via: null, reason }: how this computer can run it
 *   native(port, token) → { command, args, cwd?, env }   the native run's program
 *   image          { port, env(token) → { NAME: value }, options? → [docker run options] }   the port the image
 *                  listens on, its environment, and options of its container (a memory limit)
 */
export function createKernelService({ name, configured = null, runtime, native, image, spawnImpl = spawn, spawnSyncImpl = spawnSync, fetchImpl = fetch, startTimeoutMs = 60000, log = () => { }, output }) {
    let child = null, container = null, starting = null, running = null, closed = false, known = null;
    const found = () => (known ??= runtime());
    function describe() {
        if (configured)
            return { available: true, via: 'configured' };
        const r = found();
        return r.via ? { available: true, via: r.via } : { available: false, reason: r.reason };
    }
    async function start() {
        const r = found(), token = randomBytes(32).toString('hex');
        let url = null;
        let lastWords = '', exited = null;
        const keep = c => { lastWords = (lastWords + c).slice(-2000); output?.write(c); };
        let proc;
        if (r.via === 'native') {
            const run = native(0, token);
            proc = spawnImpl(run.command, run.args, { cwd: run.cwd, env: { ...run.env, EXIT_WITH_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
        }
        else {
            container = `commandagi-${name}-${process.pid}-${randomBytes(4).toString('hex')}`;
            const env = Object.entries({ ...image.env(token), EXIT_WITH_STDIN: '1' }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
            proc = spawnImpl('docker', ['run', '-i', '--rm', '--name', container, '-p', `127.0.0.1::${image.port}`, ...(image.options?.() ?? []), ...env, r.tag], { stdio: ['pipe', 'pipe', 'pipe'] });
        }
        child = proc;
        process.off('exit', stop).on('exit', stop);
        // Nothing is written to the kernel's input: it is only held open, and its end is this process's end.
        proc.stdin?.on('error', () => { });
        const reportPort = c => {
            keep(c);
            const match = r.via === 'native' && /COMMANDAGI_KERNEL_PORT=(\d+)/.exec(lastWords);
            if (match && Number(match[1]) > 0)
                url = `http://127.0.0.1:${Number(match[1])}`;
        };
        proc.stdout?.on('data', reportPort);
        proc.stderr?.on('data', reportPort);
        proc.on('exit', code => {
            exited = code ?? 'signal';
            if (child === proc) {
                process.off('exit', stop);
                child = null;
                running = null;
                container = null;
                log(`${name} kernel exited (${exited})`);
            }
        });
        const deadline = Date.now() + startTimeoutMs;
        while (Date.now() < deadline) {
            if (exited !== null) {
                // Its last words may still be in the pipes.
                await new Promise(res => setTimeout(res, 100));
                throw Object.assign(Error(`the ${name} kernel exited while starting (${exited}): ${lastWords.trim().split('\n').slice(-3).join(' ') || 'no output'}`), { status: 502 });
            }
            if (r.via === 'image' && !url) {
                const mapped = spawnSyncImpl('docker', ['port', container, `${image.port}/tcp`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 });
                const match = mapped.status === 0 && /:(\d+)\s*$/.exec(String(mapped.stdout ?? '').trim());
                if (match && Number(match[1]) > 0)
                    url = `http://127.0.0.1:${Number(match[1])}`;
            }
            if (url && await fetchImpl(`${url}/healthz`, { signal: AbortSignal.timeout(2000) }).then(x => x.ok, () => false)) {
                log(`${name} kernel on ${url} (${r.via})`);
                return { url, token };
            }
            await new Promise(res => setTimeout(res, 250));
        }
        stop();
        throw Object.assign(Error(`the ${name} kernel did not answer within ${Math.round(startTimeoutMs / 1000)} s`), { status: 504 });
    }
    function stop() {
        const c = child, at = container;
        process.off('exit', stop);
        child = null;
        running = null;
        container = null;
        c?.kill();
        // A container outlives the docker client that started it: remove it by name.
        if (at)
            spawnSyncImpl('docker', ['rm', '-f', at], { stdio: 'ignore', timeout: 20000 });
    }
    return {
        describe,
        async ensure() {
            if (configured)
                return configured;
            const d = describe();
            if (!d.available)
                throw Object.assign(Error(d.reason), { status: 503 });
            if (closed)
                throw Object.assign(Error('the host is closing'), { status: 503 });
            if (running)
                return running;
            starting ??= start().then(s => (running = s)).finally(() => { starting = null; });
            return starting;
        },
        running: () => !!running,
        /** Forget what was found (after an install). */
        refresh() { known = null; },
        stop,
        close() {
            closed = true;
            stop();
        },
    };
}
