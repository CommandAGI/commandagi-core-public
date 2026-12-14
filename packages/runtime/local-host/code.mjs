/**
 * CODE PARTS, HEADLESS — running a code file (docs/formats.md § code nodes) on this computer without a browser, so an
 * agent evaluates a part from the `commandagi` CLI (`commandagi code eval`) or MCP (`evaluate_code`) the way the
 * workbench's editors do in a Web Worker. docs/code-sandbox.md documents the sandbox.
 *
 * Each run is its own Node process (./code-child.mjs), started with:
 *   --permission --allow-fs-read=<the code sandbox's folder> --allow-fs-read=<code-child.mjs>
 *                                 no file writes, no other reads, no child processes, no worker threads, no addons
 *   --disallow-code-generation-from-strings                    no eval / new Function anywhere in the process
 *   --max-old-space-size=<heapMb>                               the JavaScript heap
 *   an empty environment, the sandbox folder as its working directory
 * The host kills it (SIGKILL) when its CPU time runs out or its resident memory passes `memoryMb` (read from /proc on
 * Linux, `ps` on macOS, `tasklist` on Windows, every 100 ms). Pyodide's WebAssembly memory is outside the JS heap, so
 * the heap flag alone would not bound it. Inside, a TS/JS file runs in a vm context of its own with no Node globals. A Python file runs
 * under Pyodide after the realm is locked down (./code-child.mjs). A Rust file is compiled here first (./rust.mjs), and its
 * WebAssembly runs in the child with no imports. None has a network: the context has no way to
 * reach one, and the child removes the Python realm's network globals and the process's powers before the file runs.
 *
 * This module checks the answer again: one JSON line, at most HEADLESS_LIMITS.maxAnswerBytes (the graph bound and its source map), an op graph of the
 * right shape. It caches nothing on disk and writes nothing. A caller that writes the result (the CLI's --out, MCP's
 * `out` under a files grant) does so itself.
 */
import { spawn, execFile } from 'node:child_process';
import { readFile, writeFile, realpath, stat, mkdir, copyFile, readdir, symlink, rename, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { compileRust, RUST_FILE } from './rust.mjs';
import { readableWithin, resolveWithin } from './paths.mjs';
import { staleBuild } from './built-from.mjs';
import { repoRoot } from './paths.mjs';
import { probeMedia } from './media-probe.mjs';
/** The bounds of one headless run. */
export const HEADLESS_LIMITS = Object.freeze({
    /**
     * CPU time (user and system, every thread) a TS / JS run may use, the process's start and the compilation of the
     * file included. Not wall time: a machine loaded far above its cores stretches a run's wall time and not its CPU
     * time, and a part that is merely slow must answer (docs/code-sandbox.md § on the local host).
     */
    timeoutMs: 10_000,
    /** CPU time for a Python run, which includes starting Pyodide (from disk: it is self-hosted). */
    pythonTimeoutMs: 60_000,
    /**
     * Wall time past the CPU bound after which a run is a hang: it uses no I/O and cannot sleep, so only a run that
     * is stuck (or this platform, which does not say a process's CPU time) spends this long without using its CPU.
     */
    wallGraceMs: 60_000,
    /**
     * The JavaScript heap of the run's process. A source at the source bound needs about 1 GB: a 7.6 MB board in code
     * (37,324 nodes) ran in 1.3 GB of resident memory, and the exocortex hub's 2.7 MB board ran out of a 256 MB heap.
     */
    heapMb: 1024,
    /** The run's resident memory, WebAssembly included (Pyodide alone is ~150 MB). */
    memoryMb: 1536,
    /** The source file (CODE_LIMITS.maxSourceBytes, as in the browser). */
    maxSourceBytes: 8_000_000,
    /** The answer: the declared graph (at most CODE_LIMITS.maxGraphBytes, 32 MB, as in the browser) and its source map. */
    maxAnswerBytes: 64_000_000,
    maxLogLines: 200
});
export const CODE_FILE = /\.(tsx?|jsx?|py|rs)$/i;
const CHILD = fileURLToPath(new URL('./code-child.mjs', import.meta.url));
/**
 * The permission model's spelling in this Node: `--permission` from Node 22.13, `--experimental-permission` on an older
 * one (the desktop app's Electron, Node 20). A check of the desktop app's host asks this (code-sandbox.test.mjs).
 */
export const permissionFlag = () => (process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission');
const CHECKOUT = repoRoot;
const BUNDLED = fileURLToPath(new URL('../../appkit/workbench/dist-apps/code/', import.meta.url));
/**
 * Why the checkout's bundled sandbox is not what the checkout builds now (another SDK commit, a changed compiler), or
 * null: current, not bundled yet, or no checkout (an installation carries its own). ./built-from.mjs.
 */
export const staleCodeSandbox = (dir = BUNDLED, root = CHECKOUT) => existsSync(dir) ? staleBuild(dir, root, { what: `the code sandbox (${path.relative(root, dir) || dir})` }) : null;
let verdict = { at: -Infinity, why: null };
/**
 * Where the bundled sandbox is (scripts/workbench/bundle.mjs bundleCodeWorkers). COMMANDAGI_CODE_SANDBOX names another
 * build of it (the tests bundle one into a temporary folder). The checkout's own is refused when it is stale, so no
 * reader (`commandagi check`, a headless run, the MCP's tools) runs an older SDK than the checkout's; the verdict is
 * kept for a second.
 */
export const codeSandboxDir = () => {
    if (process.env.COMMANDAGI_CODE_SANDBOX)
        return process.env.COMMANDAGI_CODE_SANDBOX;
    if (Date.now() - verdict.at > 1000)
        verdict = { at: Date.now(), why: staleCodeSandbox() };
    if (verdict.why)
        throw Error(verdict.why);
    return BUNDLED;
};

// A module of the bundled sandbox is imported under the digest of its bytes and of the bytes of the files it imports
// by relative path, so a rebuilt module is the one the next call runs and an unchanged one is the one already loaded.
// Node cannot unload a module: the replaced one stays in memory until the host restarts, and nothing calls it again.
const digests = new Map();
const moduleLoads = new Map();
const loads = new Set();
const IMPORT_FROM = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g;
// A bundle may name a module only another runtime has: operation-tools.js keeps the api Worker's lazy
// `import("./sandbox-workerd")`, which only workerd loads (the host installs its own sandbox with `useHost`). Such an
// import loads nothing here, so it counts as absent and is not copied.
const ABSENT = { sha: 'absent', imports: [] };
async function fileDigest(file) {
    const s = await stat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (!s)
        return ABSENT;
    const seen = digests.get(file);
    if (seen && seen.mtimeMs === s.mtimeMs && seen.size === s.size)
        return seen;
    const text = await readFile(file, 'utf8');
    const next = { mtimeMs: s.mtimeMs, size: s.size, sha: createHash('sha256').update(text).digest('hex'), imports: [...text.matchAll(IMPORT_FROM)].map(m => path.resolve(path.dirname(file), m[2])) };
    digests.set(file, next);
    return next;
}
/** The digest of `file` and, through its relative imports, of every file it loads; `into` collects those files. */
export async function moduleDigest(file, into = new Set()) {
    const d = await fileDigest(file);
    if (d !== ABSENT)
        into.add(file);
    const parts = [d.sha];
    for (const dep of d.imports) {
        if (!into.has(dep))
            parts.push(await moduleDigest(dep, into));
    }
    return createHash('sha256').update(parts.join('\0')).digest('hex');
}
// A module that imports others cannot be loaded again by its own URL: Node keeps each of those under theirs. So a
// changed one is loaded from a copy of everything it loads, in a folder named by the digest; the folder's other
// entries (the sandbox's assets) are links to the sandbox's own.
const copiesDir = () => path.join(os.tmpdir(), `commandagi-sandbox-${os.userInfo().uid}`);
/** How many copies a host keeps besides the ones in use. */
export const SANDBOX_COPIES_KEPT = 4;
const currentCopy = new Map();
let pruned = false;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/**
 * Removes the copies nothing uses. A copy is in use while it is the current one of a module here, or while a live
 * process (another host of this user) has left its `.pid-<pid>` mark in it. Of the others, the newest `keep` stay.
 */
export async function pruneSandboxCopies(keep = SANDBOX_COPIES_KEPT) {
    const base = copiesDir();
    const mine = new Set(currentCopy.values());
    const idle = [];
    for (const entry of await readdir(base).catch(() => [])) {
        const root = path.join(base, entry);
        const marks = (await readdir(root).catch(() => [])).filter(n => n.startsWith('.pid-')).map(n => Number(n.slice(5)));
        const partial = /\.\d+$/.test(entry);
        if (mine.has(root) || marks.some(p => p !== process.pid && alive(p)) || (partial && alive(Number(entry.split('.').pop()))))
            continue;
        idle.push({ root, at: (await stat(root).catch(() => ({ mtimeMs: 0 }))).mtimeMs });
    }
    idle.sort((a, b) => b.at - a.at);
    for (const { root } of idle.slice(Math.max(0, keep)))
        await rm(root, { recursive: true, force: true }).catch(() => { });
}
async function copyOf(dir, file, files, digest) {
    const root = path.join(copiesDir(), digest);
    if (!pruned) {
        pruned = true;
        await pruneSandboxCopies(0);
    }
    if (!existsSync(root)) {
        const part = `${root}.${process.pid}`;
        await mkdir(part, { recursive: true });
        const copied = new Set();
        for (const f of files) {
            const rel = path.relative(dir, f);
            if (rel.startsWith('..'))
                throw Error(`${f} is not in the sandbox`);
            await mkdir(path.dirname(path.join(part, rel)), { recursive: true });
            await copyFile(f, path.join(part, rel));
            copied.add(rel.split(path.sep)[0]);
        }
        for (const entry of await readdir(dir)) {
            if (!copied.has(entry))
                await symlink(path.join(dir, entry), path.join(part, entry)).catch(() => { });
        }
        await rename(part, root);
    }
    await writeFile(path.join(root, `.pid-${process.pid}`), '').catch(() => { });
    await utimes(root, new Date(), new Date()).catch(() => { });
    currentCopy.set(file, root);
    await pruneSandboxCopies();
    return root;
}
/** The module `name` of the bundled sandbox (or of `dir`), loaded again when it or a file it imports changed. */
export async function sandboxModule(name, dir = codeSandboxDir()) {
    const file = path.join(dir, name);
    const files = new Set();
    const digest = await moduleDigest(file, files);
    const key = `${file}?${digest}`;
    let load = moduleLoads.get(key);
    if (!load) {
        load = (async () => {
            const home = loads.has(file) && files.size > 1 ? await copyOf(dir, file, files, digest) : dir;
            return import(`${pathToFileURL(path.join(home, name)).href}?v=${digest}`);
        })();
        loads.add(file);
        load.catch(() => moduleLoads.delete(key));
        moduleLoads.set(key, load);
    }
    return load;
}
/**
 * The Python SDK the sandbox carries, `{ version, sha256 }` (`python-sdk.json`, written by the bundle), or null for a
 * sandbox with none. A service that runs others' Python names it in its errors (a newer file on an older SDK).
 */
export async function pythonSdkOf(dir = codeSandboxDir()) {
    const text = await readFile(path.join(dir, 'python-sdk.json'), 'utf8').catch(() => null);
    try {
        return text ? JSON.parse(text) : null;
    }
    catch {
        return null;
    }
}
/**
 * A process's resident memory from `tasklist`'s CSV row for it (Windows), in bytes, or null.
 * `"node.exe","1234","Console","1","45,678 K"` — the memory field is grouped by the machine's own locale (`45,678 K`,
 * `45.678 K`), so every character that is not a digit is dropped before the number is read.
 */
export function parseTasklistMemory(stdout) {
    for (const line of String(stdout).split(/\r?\n/)) {
        const m = /^"[^"]*","(\d+)",.*,"([^"]*)"$/.exec(line.trim());
        if (!m)
            continue;
        const digits = m[2].replace(/\D/g, '');
        return digits ? Number(digits) * 1024 : null;
    }
    return null;
}
// A sandbox can reject spawning the platform meter synchronously. Report
// that exactly like a failed meter callback. The wall timer still applies.
function sampleProcess(...args) {
    try {
        execFile(...args);
    } catch (err) {
        if (!['EPERM', 'EACCES', 'ENOENT'].includes(err.code)) throw err;
        args.at(-1)(err, '');
    }
}
/** Resident memory of a process in bytes, or null when it cannot be read. */
async function rssOf(pid) {
    if (process.platform === 'linux') {
        const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => null);
        const m = status && /VmRSS:\s+(\d+)\s+kB/.exec(status);
        return m ? Number(m[1]) * 1024 : null;
    }
    if (process.platform === 'win32')
        return new Promise(resolve => sampleProcess('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, stdout) => resolve(err ? null : parseTasklistMemory(stdout))));
    return new Promise(resolve => sampleProcess('ps', ['-o', 'rss=', '-p', String(pid)], (err, stdout) => resolve(err ? null : Number(stdout.trim()) * 1024 || null)));
}
/** Linux's clock ticks in a second (`getconf CLK_TCK`, 100 on nearly every machine), read once. */
let ticks = null;
const ticksPerSecond = () => (ticks ??= new Promise(resolve => execFile('getconf', ['CLK_TCK'], (e, out) => {
    const n = Number(String(out).trim());
    resolve(!e && Number.isFinite(n) && n > 0 ? n : 100);
})));
/**
 * CPU time (user and system, every thread) a running process has used, in ms, or null where this platform does not
 * say (Windows): there the run's bound stays wall-clock, as it was. A run is bounded by its CPU time so that a
 * machine loaded far above its cores does not refuse a part that is merely slow (docs/code-sandbox.md).
 */
async function cpuMsOf(pid) {
    if (process.platform === 'linux') {
        const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
        if (!stat)
            return null;
        // The fields after the process's own name, which may hold spaces and parentheses: state is the first of
        // them, `utime` the twelfth and `stime` the thirteenth.
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        const used = Number(fields[11]) + Number(fields[12]);
        return Number.isFinite(used) ? used * 1000 / (await ticksPerSecond()) : null;
    }
    return new Promise(resolve => sampleProcess('ps', ['-o', 'time=', '-p', String(pid)], (err, stdout) => {
        // [[dd-]hh:]mm:ss[.ss]
        const m = err ? null : /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(stdout.trim());
        resolve(m ? (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : null);
    }));
}
/**
 * Run one code file headless: { path (relative to the document or project it belongs to), source, inputs } →
 * { graph, params, logs, document? (a document that is not a graph: a workbook, a page, a company, an RFC, a case) }. Rejects with why it did not run (a timeout, the memory bound, a refused import, an
 * invalid graph, the file's own error).
 *
 * @param {{ path: string, source: string, inputs?: Record<string, unknown>, files?: Record<string, string> | null }} spec
 * @param {Record<string, any>} [opts]
 */
export async function runCodeHeadless({ path: file, source, inputs = {}, files }, opts = {}) {
    const limits = { ...HEADLESS_LIMITS, ...opts };
    if (typeof file !== 'string' || !CODE_FILE.test(file))
        throw Error(`${file}: a code file is a .ts, .tsx, .js, .jsx, .py or .rs file`);
    if (typeof source !== 'string')
        throw Error(`${file}: no source`);
    if (Buffer.byteLength(source) > limits.maxSourceBytes)
        throw Error(`${file} is larger than ${limits.maxSourceBytes} bytes`);
    const dir = await realpath(opts.dir ?? codeSandboxDir()).catch(() => null);
    if (!dir || !(await stat(path.join(dir, 'context.js')).then(s => s.isFile(), () => false)))
        throw Error('the code sandbox is bundled with the apps: run pnpm workbench:bundle (with the sdk/typescript and sdk/python submodules checked out)');
    // The files it imports by relative path: given, or gathered through the caller's reader (`opts.read(path)`, paths
    // in the frame of `file`) by the one loader (packages/domain/document/code/imports.ts, bundled beside the runner).
    let imports = files ?? null;
    if (!imports && typeof opts.read === 'function' && /\.(tsx?|jsx?)$/i.test(file)) {
        const { gatherImports } = await sandboxModule('imports.js', dir);
        imports = await gatherImports(file, source, opts.read);
    }
    const python = /\.py$/i.test(file);
    // A Python file sees its own folder: the host copies what is readable there into Pyodide's memory (`opts.folder`,
    // the folder of `file` on this computer). Nothing is written back.
    let note = null;
    if (!imports && python && typeof opts.folder === 'string') {
        const seen = await pythonFolder(opts.folder, file);
        imports = seen.files;
        note = seen.note;
    }
    if (python &&!(await stat(path.join(dir, 'pyodide', 'pyodide.mjs')).then(s => s.isFile(), () => false)))
        throw Error('Pyodide is not in the code sandbox (dist-apps/code/pyodide): run pnpm install, then pnpm workbench:bundle');
    // A Rust file: compiled here (bounded, offline, cached by content), run in the child as WebAssembly with no imports.
    // `opts.rust` holds the compile's own options (./rust.mjs compileRust: its bounds, scratch folder, seed, launcher).
    const rust = RUST_FILE.test(file) ? await compileRust({ path: file, source }, { ...opts.rust, dir }) : null;
    const child = await realpath(CHILD);
    const timeoutMs = python ? limits.pythonTimeoutMs : limits.timeoutMs;
    const wallMs = timeoutMs + limits.wallGraceMs;
    // Node 22.13+ names the permission model --permission; the desktop app's Electron (Node 20) still names it
    // --experimental-permission, and refuses the other spelling.
    const args = [permissionFlag(), `--allow-fs-read=${dir}`, `--allow-fs-read=${child}`, '--disallow-code-generation-from-strings', `--max-old-space-size=${limits.heapMb}`, child, dir];
    // Inside the desktop app the host's executable is Electron's. It runs as plain Node only when told to.
    const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
    const proc = spawn(process.execPath, args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    return new Promise((resolve, reject) => {
        const started = Date.now();
        let out = '', err = '', settled = false, answering = false, watching = null, usedMs = 0, cpuKnown = false;
        const finish = (f) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            clearInterval(watching);
            if (proc.exitCode === null && proc.signalCode === null)
                proc.kill('SIGKILL');
            f();
        };
        const timer = setTimeout(() => finish(() => reject(Error(`${file} ran longer than ${Math.round(wallMs / 1000)} s of wall time while using ${(usedMs / 1000).toFixed(1)} s of its ${Math.round(timeoutMs / 1000)} s of CPU and was stopped`))), wallMs);
        watching = setInterval(() => void Promise.all([rssOf(proc.pid), cpuMsOf(proc.pid)]).then(([rss, cpu]) => {
            if (cpu !== null) {
                usedMs = cpu;
                cpuKnown = true;
            }
            if (cpuKnown ? usedMs >= timeoutMs : Date.now() - started >= timeoutMs)
                return finish(() => reject(Error(cpuKnown
                    ? `${file} used more than ${Math.round(timeoutMs / 1000)} s of CPU and was stopped`
                    : `${file} ran longer than ${Math.round(timeoutMs / 1000)} s and was stopped`)));
            if (rss !== null && rss > limits.memoryMb * 1048576)
                finish(() => reject(Error(`${file} used more than ${limits.memoryMb} MB and was stopped`)));
        }), 100);
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', d => {
            out += d;
            if (out.length > limits.maxAnswerBytes)
                return finish(() => reject(Error(`${file} answered more than ${limits.maxAnswerBytes} bytes`)));
            const nl = out.indexOf('\n');
            if (nl < 0)
                return;
            let msg;
            try {
                msg = JSON.parse(out.slice(0, nl));
            }
            catch {
                return finish(() => reject(Error(`${file}: the sandbox's answer could not be read`)));
            }
            const logs = Array.isArray(msg?.logs) ? msg.logs.filter(l => typeof l === 'string').slice(0, limits.maxLogLines) : [];
            if (msg?.ok === true && isGraph(msg.graph)) {
                // A video's clips name media files; the browser probes them, and so does this host when the caller gave
                // it a byte reader (`opts.readBytes`). The run itself is done: a probe that fails is not a failed run,
                // and the process closing while the files are read is not a failure either (`answering`).
                answering = true;
                const answer = (graph = msg.graph) => ({ graph, params: msg.params && typeof msg.params === 'object' ? msg.params : {}, logs, ...(msg.document && typeof msg.document === 'object' ? { document: msg.document } : {}) });
                if (typeof opts.readBytes === 'function')
                    void hydrateMedia(msg.graph, opts.readBytes, file, dir).then(g => finish(() => resolve(answer(g))), () => finish(() => resolve(answer())));
                else
                    finish(() => resolve(answer()));
            }
            else
                finish(() => reject(Object.assign(Error(typeof msg?.error === 'string' ? msg.error : `${file} declared no op graph`), { logs })));
        });
        proc.stderr.setEncoding('utf8');
        proc.stderr.on('data', d => { if (err.length < 8192)
            err += d; });
        proc.on('error', e => finish(() => reject(Error(`the code sandbox could not start: ${e.message}`))));
        // 'close', not 'exit': a process may exit before its answer has been read from its stdout.
        proc.on('close', (code, signal) => answering ? undefined : finish(() => reject(Error(/heap out of memory|allocation failed/i.test(err)
            ? `${file} ran out of memory (its heap is ${limits.heapMb} MB) and was stopped`
            : `the code sandbox stopped (${signal ?? `exit ${code}`}) before it answered${err.trim() ? `: ${lastLine(err)}` : ''}`))));
        proc.stdin.on('error', () => { });
        proc.stdin.end(JSON.stringify({ path: file, source, inputs, ...(imports ? { files: imports } : {}), ...(note ? { note } : {}), ...(rust ? { wasm: rust.wasm.toString('base64') } : {}) }));
    });
}
const MEDIA_SOURCE = 'video.source';
/**
 * Fill a video's source nodes with the media files' own facts, as the editor's probe does in a browser
 * (packages/applets/video/src/ui/core/hydrate.ts): each clip's `src` is read beside the code and its container's header
 * gives its length, its picture's size and whether it carries sound. `readBytes(path)` reads a file in the frame of the
 * run's folder; a path that is not there, or a container this probe does not know, keeps what the file declared (0),
 * as a browser that cannot decode it does. The graph the run declared is otherwise unchanged.
 */
export async function hydrateMedia(graph, readBytes, file, dir) {
    const sources = Object.values(graph?.nodes ?? {}).filter(n => n?.type === MEDIA_SOURCE && typeof n.inputs?.asset?.path === 'string');
    if (!sources.length)
        return graph;
    let resolveImport;
    try {
        ({ resolveImport } = await sandboxModule('imports.js', dir));
    }
    catch {
        return graph;
    }
    let g = graph;
    for (const node of sources) {
        const asset = node.inputs.asset;
        let bytes = null;
        try {
            bytes = await readBytes(resolveImport(file, asset.path));
        }
        catch {
            continue;
        }
        const facts = bytes ? probeMedia(bytes, asset.name) : null;
        if (!facts)
            continue;
        g = { ...g, nodes: { ...g.nodes, [node.id]: { ...g.nodes[node.id], inputs: { ...g.nodes[node.id].inputs, asset: { ...asset, ...facts } } } } };
    }
    return g;
}
/** What a Python file sees of its folder: text files of these kinds (its modules, its data), read only. */
export const PYTHON_VISIBLE = Object.freeze({ files: 1000, bytes: 16_000_000, names: /\.(py|json|toml|ya?ml|csv|tsv|txt|ini|cfg)$/i, skip: new Set(['node_modules', '__pycache__', 'runs', 'releases', 'dist', 'target']) });
/**
 * The files under `folder` (the folder of `file`), by path in the frame of `file` (`sub/x.py` beside `sub/P.3d.py`),
 * breadth first, without dot entries and the folders a build or a run writes. Past the bound, the rest are left out and
 * `note` says so. A symbolic link is not followed.
 */
async function pythonFolder(folder, file) {
    const { readdir, lstat } = await import('node:fs/promises');
    const frame = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
    const files = {};
    let count = 0, bytes = 0, note = null;
    const queue = [''];
    while (queue.length && !note) {
        const rel = queue.shift();
        const entries = await readdir(path.join(folder, rel), { withFileTypes: true }).catch(() => []);
        for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (e.name.startsWith('.') || PYTHON_VISIBLE.skip.has(e.name))
                continue;
            const at = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) {
                queue.push(at);
                continue;
            }
            if (!e.isFile() || !PYTHON_VISIBLE.names.test(e.name) || `${frame}${at}` === file)
                continue;
            const size = (await lstat(path.join(folder, at))).size;
            if (count + 1 > PYTHON_VISIBLE.files || bytes + size > PYTHON_VISIBLE.bytes) {
                note = `${folder} holds more than ${PYTHON_VISIBLE.files} files or ${PYTHON_VISIBLE.bytes / 1e6} MB a Python file can see; ${at} and the files after it are left out`;
                break;
            }
            files[`${frame}${at}`] = await readFile(path.join(folder, at), 'utf8');
            count++;
            bytes += size;
        }
    }
    return { files, note };
}
/**
 * A reader of the files a code file names (its imports, a library, a data file), by a path relative to the folder
 * `dir`, never outside the folder `base` (the command's --folder). A file that is not there is null; one outside the
 * folder, a symbolic link out of it, or a dotfile throws why (a reader that only said "cannot be read" hid the reason).
 */
export function folderReader(base, dir, { bytes = false } = {}) {
    return async (rel) => {
        const inBase = path.relative(base, path.resolve(dir, rel));
        if (inBase.startsWith('..') || path.isAbsolute(inBase))
            throw Error(`${rel} is outside the folder ${base}: pass --folder with a folder that holds both`);
        let at;
        try {
            at = await readableWithin(base, inBase.split(path.sep).join('/') || '.');
        }
        catch (e) {
            if (e.code === 'ENOENT')
                return null;
            if (e.message === 'path outside permitted directory')
                throw Error(`${rel} is a symbolic link out of the folder ${base}, which is not followed: copy the file into the folder, or pass --folder with a folder that holds its target`);
            throw e;
        }
        const data = await readFile(at).catch(e => { if (e.code === 'ENOENT' || e.code === 'EISDIR') return null; throw e; });
        return data === null ? null : bytes ? new Uint8Array(data) : data.toString('utf8');
    };
}
/**
 * The runs of the operation tools' runner, kept by what was run: a TypeScript or JavaScript file's path, its source,
 * its inputs and the files it imports, as the page keeps its runs (packages/domain/document/code/run.ts). Every check of
 * a design runs its code (the exocortex helmet's 523 KB: 0.8 s a run), and a plan's second quantity, or a plan opened
 * again, asks the same run. A Python file sees its folder and a Rust file is compiled, so neither is kept here. A
 * refusal is not kept, nor an answer over KEPT_RUN_CHARS; each caller gets its own copy. `codeRunCounts`: for the tests.
 */
const KEPT_RUNS = 32, KEPT_RUN_CHARS = 16 * 2 ** 20;
const keptRuns = new Map(); // key → Promise<string>, oldest first
export const codeRunCounts = { ran: 0, kept: 0 };
async function keptRun(input, opts) {
    const dir = /\.(tsx?|jsx?)$/i.test(input?.path ?? '') && typeof input.source === 'string' && !opts.readBytes ? await realpath(codeSandboxDir()).catch(() => null) : null;
    if (!dir || !(await stat(path.join(dir, 'imports.js')).then(s => s.isFile(), () => false))) {
        codeRunCounts.ran++;
        return runCodeHeadless(input, opts);
    }
    const files = input.files ?? (typeof opts.read === 'function' ? await (await sandboxModule('imports.js', dir)).gatherImports(input.path, input.source, opts.read) : null);
    const key = sha256(JSON.stringify([dir, input.path, input.source, input.inputs ?? {}, files]));
    let answer = keptRuns.get(key);
    if (answer) {
        codeRunCounts.kept++;
        keptRuns.delete(key);
    }
    else {
        codeRunCounts.ran++;
        answer = runCodeHeadless({ ...input, ...(files ? { files } : {}) }, opts).then(out => JSON.stringify(out));
        answer.then(text => { if (text.length > KEPT_RUN_CHARS) keptRuns.delete(key); }, () => keptRuns.delete(key));
    }
    keptRuns.set(key, answer);
    while (keptRuns.size > KEPT_RUNS)
        keptRuns.delete(keptRuns.keys().next().value);
    return JSON.parse(await answer);
}
/**
 * The runner the operation tools use on this computer (their `useHost`): each file runs in the sandbox with what it
 * imports gathered through `read` (paths in the frame of the document, whose folder is `folder`), and a Python file
 * sees that folder.
 */
export function hostRunner(read, folder) {
    return {
        run: input => keptRun(input, { ...(read ? { read } : {}), ...(folder ? { folder: path.join(folder, ...input.path.split('/').slice(0, -1)) } : {}) }),
        refusal: file => (CODE_FILE.test(file) ? null : `${file} is not a code file (.ts, .tsx, .js, .jsx, .py, .rs)`),
    };
}
const lastLine = s => s.trim().split('\n').filter(l => l.trim() && !/^\s+at /.test(l)).pop() ?? s.trim();
function isGraph(g) {
    return !!g && typeof g === 'object' && typeof g.id === 'string' && !!g.nodes && typeof g.nodes === 'object' && Object.entries(g.nodes).every(([id, n]) => n && n.id === id && typeof n.type === 'string' && n.inputs && typeof n.inputs === 'object');
}
const sha256 = text => createHash('sha256').update(text).digest('hex');
/** What a run declared, in brief: node counts by type, its terminals, and each parameter with the value it ran with. */
export function summarize(graph, params, inputs) {
    const types = {};
    for (const n of Object.values(graph.nodes))
        types[n.type] = (types[n.type] ?? 0) + 1;
    return {
        id: graph.id,
        domain: graph.meta?.domain ?? null,
        nodes: Object.keys(graph.nodes).length,
        types: Object.fromEntries(Object.entries(types).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
        outputs: graph.outputs ?? [],
        params: Object.fromEntries(Object.entries(params ?? {}).map(([k, p]) => [k, { ...p, value: inputs?.[k] ?? p?.default }]))
    };
}
/** The code nodes of an op graph a run declared: each with its file, its literal inputs and the inputs a wire feeds. */
export function codeRefsOf(graph) {
    const refs = [];
    // `host` is how a host code part runs, not an input of its program.
    const own = k => k !== 'source' && k !== 'host';
    const literal = (inputs) => Object.fromEntries(Object.entries(inputs ?? {}).filter(([k, v]) => own(k) && v !== null && v !== undefined && !(v && typeof v === 'object' && 'wire' in v)));
    const wired = (inputs) => Object.entries(inputs ?? {}).filter(([k, v]) => own(k) && v && typeof v === 'object' && 'wire' in v).map(([k]) => k);
    for (const n of Object.values(graph?.nodes ?? {}))
        if (n?.type === 'code' && typeof n.inputs?.source === 'string')
            refs.push({ id: n.id, source: n.inputs.source, inputs: literal(n.inputs), wired: wired(n.inputs), disabled: !!n.disabled, ...(n.inputs.host && typeof n.inputs.host === 'object' ? { host: n.inputs.host } : {}) });
    return refs;
}
/**
 * Evaluate a code file of a project headless, run with `inputs` (a document is its code file: a `.sch.tsx`, a
 * `.3d.tsx` …). This also runs the code nodes the file declares, each with its own literal inputs and the file's `inputs` over them (at most 8 deep).
 * `read(rel)` reads a project file as text (the caller confines it to the project); what a file imports is read with it.
 * `folder`: the project's folder on this computer, which a Python file sees (its own folder). Returns { path, runs: [...] } where
 * each run is { node?, source, language, hash, ms, summary, params, logs, graph? (with ir), document?, nested?, error? }.
 */
export async function evaluateCodePart({ rel, inputs = {}, read, readBytes, folder, ir = true, run = runCodeHeadless, runOpts = {} }) {
    // What a file imports is read by the same reader (paths in the frame of `rel`); a missing file is null.
    const imports = async p => read(p).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    const optsOf = source => ({ read: imports, ...(readBytes ? { readBytes } : {}), ...(folder ? { folder: path.join(folder, ...source.split('/').slice(0, -1)) } : {}), ...runOpts });
    const one = async (source, ins, depth, node) => {
        const started = Date.now(), entry = { ...(node ? { node } : {}), source, language: source.split('.').pop().toLowerCase() };
        let text;
        try {
            text = await read(source);
        }
        catch (e) {
            return { ...entry, error: `${source} cannot be read: ${e.message}` };
        }
        entry.hash = sha256(text);
        try {
            const r = await run({ path: source, source: text, inputs: ins }, optsOf(source));
            // What the run is (`docs/code-sandbox.md` § what headless evaluation gives an agent): the file's declaration.
            // It says so in its own answer, so a reader of the JSON cannot take the summary for a part that can be made.
            Object.assign(entry, { ms: Date.now() - started, summary: summarize(r.graph, r.params, ins), params: r.params, logs: r.logs, built: false, routed: false });
            if (ir)
                entry.graph = r.graph;
            // A document that is not a graph (a workbook, a page, a company, an RFC, a case) is what it declared.
            if (ir && r.document)
                entry.document = r.document;
            else if (r.document)
                entry.format = r.document.format;
            const nested = [];
            for (const ref of codeRefsOf(r.graph)) {
                if (ref.disabled) {
                    nested.push({ node: ref.id, source: ref.source, skipped: 'disabled' });
                    continue;
                }
                // A host code part runs only on the local host, with the folder's own Python under a code grant, and it
                // writes its outputs (docs/code-sandbox.md § a host code part). An evaluation runs nothing there and
                // writes nothing, so it reports the part and never runs its program in a sandbox.
                if (ref.host) {
                    nested.push({ node: ref.id, source: ref.source, host: ref.host, skipped: 'host', note: 'a host code part: the local host runs it under a code grant (the MCP tool run_host_code, or the 3D editor), not an evaluation' });
                    continue;
                }
                if (depth >= 8) {
                    nested.push({ node: ref.id, source: ref.source, error: 'code nodes nest too deep' });
                    continue;
                }
                // The inputs a file is evaluated with reach the code nodes it declares, over their own (a document's parameters).
                const n = await one(ref.source, depth === 0 ? { ...ref.inputs, ...inputs } : ref.inputs, depth + 1, ref.id);
                if (ref.wired.length)
                    n.wired = ref.wired;
                nested.push(n);
            }
            if (nested.length)
                entry.nested = nested;
        }
        catch (e) {
            Object.assign(entry, { ms: Date.now() - started, error: e.message, ...(e.logs?.length ? { logs: e.logs } : {}) });
        }
        return entry;
    };
    if (!CODE_FILE.test(rel))
        throw Error(`${rel} is not a code file (.ts, .tsx, .js, .jsx, .py, .rs): a document is its code file`);
    return { path: rel, runs: [await one(rel, inputs, 0)] };
}
