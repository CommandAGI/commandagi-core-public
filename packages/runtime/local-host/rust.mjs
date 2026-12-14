/**
 * RUST FILES, COMPILED ON THIS COMPUTER — a document's `.rs` file of any family (docs/formats.md § a schematic in Rust) becomes a
 * WebAssembly module here, because a browser cannot compile Rust. The page asks for it (`POST /code/rust`), and so
 * does a headless run (./code.mjs); the module then runs with NO imports in the code sandbox (the page's Web Worker,
 * ./code-child.mjs), so it can reach nothing outside its own memory. docs/code-sandbox.md § Rust documents the bounds.
 *
 * What the compile is held to:
 *   - the file compiles against the SDK crate (sdk/rust, crate `commandagi`) alone: one generated package, whose only
 *     dependency is that crate by path. The crate has no dependencies, no build script and no proc-macro, so nothing
 *     runs at build time but the compiler. Cargo runs `--offline` (CARGO_NET_OFFLINE): it fetches nothing.
 *   - before it compiles, the file is read by the source map (`syn`, the bundled rs-map.wasm): a macro that reads this
 *     computer while the file compiles (`include_str!`, `env!`, …) or any macro of its own, a module in another file
 *     (`mod x;`, `#[path]`), `extern crate` and `extern` blocks are refused by name and line.
 *   - cargo runs with an environment of its own (PATH, HOME, the toolchain's homes) in its own process group, killed
 *     when its time (`compileTimeoutMs`) or the group's resident memory (`memoryMb`) runs out.
 *   - one compile at a time, in one scratch folder (its target folder keeps the SDK built: a change compiles only the
 *     file), across processes too: a compile holds the folder's lock (`lock/`, made by one mkdir) from writing
 *     `user.rs` until its module is read, so two hosts or two tests that share the folder never read each other's
 *     module. Each module is kept by the SHA-256 of the SDK's sources and the file's text, so the same text compiles
 *     once.
 *   - a caller may start cargo through a launcher (`opts.launcher`: the 3D service's, which takes the network, every
 *     file but the toolchain and the scratch folder, and the right to signal other processes before cargo starts).
 *
 * The scratch folder is COMMANDAGI_RUST_CACHE, else `commandagi-rust-<uid>` in the system's temporary folder (owner-only).
 * It is a cargo workspace that holds its own copy of the SDK crate (`sdk/`), so cargo names the crate by its path inside
 * the folder and a built folder can move: COMMANDAGI_RUST_SEED (`opts.seed`) names one built already (the 3D service
 * image ships it), copied into an empty scratch folder before the first compile, so that compile builds only the file.
 */
import { spawn, execFile, execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from './paths.mjs';

export const RUST_LIMITS = Object.freeze({
    /** Wall-clock time for one compile (a first one builds the SDK crate too). */
    compileTimeoutMs: 120_000,
    /** Resident memory of cargo and the compiler together. */
    memoryMb: 4096,
    /** The source file (CODE_LIMITS.maxSourceBytes, as in the browser). */
    maxSourceBytes: 8_000_000,
    /** The compiled module. */
    maxWasmBytes: 32 * 1048576,
    /** Compiled modules kept. */
    keep: 256
});
export const RUST_FILE = /\.rs$/i;
export const RUST_TARGET = 'wasm32-unknown-unknown';
export const rustSdkDir = () => process.env.COMMANDAGI_RUST_SDK || path.join(repoRoot, 'sdk/rust/');
export const rustCacheDir = () => process.env.COMMANDAGI_RUST_CACHE || path.join(os.tmpdir(), `commandagi-rust-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`);
const MAP_CRATE = () => path.join(rustSdkDir(), 'map');

/** Cargo's environment: the toolchain, and nothing else of this process's. */
function cargoEnv(extra = {}) {
    // The toolchain is the account's (rustup's homes under its own home folder), even when this host runs with another
    // HOME (a test's throwaway one).
    let home = os.homedir();
    try {
        home = os.userInfo().homedir || home;
    }
    catch { }
    const cargoHome = process.env.CARGO_HOME || path.join(home, '.cargo');
    const env = {
        PATH: [path.join(cargoHome, 'bin'), process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'].join(path.delimiter),
        HOME: home,
        CARGO_HOME: cargoHome,
        RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(home, '.rustup'),
        CARGO_NET_OFFLINE: 'true',
        CARGO_TERM_COLOR: 'never',
        ...extra
    };
    for (const k of ['RUSTUP_TOOLCHAIN', 'SYSTEMROOT', 'TMPDIR', 'TEMP', 'TMP'])
        if (process.env[k])
            env[k] = process.env[k];
    return env;
}

/** Whether cargo answers in the environment a compile uses: the toolchain, wherever rustup put it (not only on PATH). */
export function cargoInstalled() {
    try {
        execFileSync('cargo', ['--version'], { env: cargoEnv(), stdio: 'ignore', timeout: 20_000 });
        return true;
    }
    catch {
        return false;
    }
}

/** Resident memory of a process group in bytes (`ps`), or null when it cannot be read. */
function groupRss(pgid) {
    if (process.platform === 'win32')
        return Promise.resolve(null);
    return new Promise(resolve => execFile('ps', ['-eo', 'pgid=,rss='], (err, stdout) => {
        if (err)
            return resolve(null);
        let kb = 0;
        for (const line of stdout.split('\n')) {
            const [g, r] = line.trim().split(/\s+/).map(Number);
            if (g === pgid)
                kb += r || 0;
        }
        resolve(kb * 1024);
    })).catch(error => {
        // A denied spawn can reject before ps has a callback. Keep the
        // same unavailable reading as a callback error on these platforms.
        if (['EPERM', 'EACCES', 'ENOENT'].includes(error.code))
            return null;
        throw error;
    });
}

/**
 * Run cargo in `cwd` within the bounds. → { stdout, stderr } when it succeeds; rejects with its output when not.
 * `launcher` (argv) starts it instead: `<launcher…> <scratch folder> cargo <args…>`.
 */
function cargo(args, { cwd, env, timeoutMs, memoryMb, launcher = null, scratch = null }) {
    return new Promise((resolve, reject) => {
        const [cmd, ...argv] = launcher ? [...launcher, scratch, 'cargo', ...args] : ['cargo', ...args];
        const proc = spawn(cmd, argv, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '', err = '', settled = false;
        const kill = () => { try {
            process.platform === 'win32' ? proc.kill('SIGKILL') : process.kill(-proc.pid, 'SIGKILL');
        }
        catch { } };
        const finish = f => { if (settled)
            return; settled = true; clearTimeout(timer); clearInterval(watch); f(); };
        const timer = setTimeout(() => finish(() => { kill(); reject(Object.assign(Error(`the compile ran longer than ${Math.round(timeoutMs / 1000)} s and was stopped`), { status: 422 })); }), timeoutMs);
        const watch = setInterval(() => void groupRss(proc.pid).then(rss => {
            if (rss !== null && rss > memoryMb * 1048576)
                finish(() => { kill(); reject(Object.assign(Error(`the compile used more than ${memoryMb} MB and was stopped`), { status: 422 })); });
        }), 250);
        proc.stdout.setEncoding('utf8').on('data', d => { if (out.length < 1e6)
            out += d; });
        proc.stderr.setEncoding('utf8').on('data', d => { if (err.length < 1e6)
            err += d; });
        proc.on('error', e => finish(() => reject(Object.assign(Error(e.code === 'ENOENT' ? (launcher ? `the compile's launcher (${cmd}) is not installed, so a Rust file cannot be compiled` : 'cargo is not installed on this computer (https://rustup.rs), so a Rust file cannot be compiled') : `cargo could not start: ${e.message}`), { status: 503 }))));
        proc.on('close', code => finish(() => code === 0 ? resolve({ stdout: out, stderr: err }) : reject(Object.assign(Error(err || out || `cargo exited ${code}`), { cargo: true, stderr: err }))));
    });
}

/**
 * The compiler's flags for the source map (pure): its panic messages name source files, so the staged sources and the
 * toolchain's homes are written as fixed names (the last matching prefix wins, so the stage comes after the target
 * folder that holds it).
 */
export const mapRustFlags = ({ stage, target, cargoHome, rustupHome }) => [`--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${rustupHome}=/rustup`, `--remap-path-prefix=${target}=/target`, `--remap-path-prefix=${stage}=/map`].join('\x1f');

/** The map crate's dependency on the SDK, as its Cargo.toml writes it, and as the stage writes it. */
const SDK_DEPENDENCY = 'commandagi = { path = ".." }';
/**
 * The files of the source map's stage (pure over `read`): the map crate at the top and the SDK crate in `sdk/`, one
 * workspace. Why: cargo names a path crate outside the workspace by a hash of its absolute folder, and that hash
 * steers the optimizer, so two checkouts of one commit built two modules (2,281 and 2,284 functions) and two
 * engineering images (docs/deploy.md § a reproducible bundle). Inside the workspace the folder is relative.
 * → Map<path in the stage, bytes>.
 */
export function mapStage({ sdk, list, read }) {
    const out = new Map();
    for (const f of list(path.join(sdk, 'map')))
        if (f !== 'target' && !f.startsWith('target/'))
            out.set(f, read(path.join(sdk, 'map', f)));
    for (const f of ['Cargo.toml', ...list(path.join(sdk, 'src')).map(f => `src/${f}`)])
        out.set(`sdk/${f}`, read(path.join(sdk, f)));
    const toml = out.get('Cargo.toml').toString('utf8');
    if (!toml.includes(SDK_DEPENDENCY))
        throw Error(`sdk/rust/map/Cargo.toml no longer says ${SDK_DEPENDENCY}: the source map's stage must be updated (packages/runtime/local-host/rust.mjs mapStage)`);
    out.set('Cargo.toml', Buffer.from(toml.replace(SDK_DEPENDENCY, 'commandagi = { path = "sdk" }')));
    // A member of the stage's workspace, not a workspace of its own.
    out.set('sdk/Cargo.toml', Buffer.from(out.get('sdk/Cargo.toml').toString('utf8').replace(/^\[workspace\]\s*$/m, '')));
    return out;
}

/** Write the stage, touching only the files whose bytes changed, so cargo's fingerprints (file times) hold. */
async function writeStage(stage, files) {
    const filesIn = async dir => (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).map(e => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'));
    for (const f of await filesIn(stage))
        if (!files.has(f))
            await rm(path.join(stage, f), { force: true });
    for (const [f, bytes] of files) {
        const to = path.join(stage, f);
        const now = await readFile(to).catch(() => null);
        if (now && now.equals(bytes))
            continue;
        await mkdir(path.dirname(to), { recursive: true });
        await writeFile(to, bytes);
    }
}

/**
 * Build the source map module (sdk/rust/map → rs-map.wasm): what the bundle ships beside the code workers and what
 * this host reads a file with before it compiles it. It builds from a stage (mapStage) under the crate's target
 * folder, so its bytes do not depend on where the checkout is. → the module's path.
 */
export async function buildRustMap({ timeoutMs = 600_000 } = {}) {
    const sdk = rustSdkDir(), target = path.join(MAP_CRATE(), 'target'), stage = path.join(target, 'stage');
    const list = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'));
    await writeStage(stage, mapStage({ sdk, list, read: f => readFileSync(f) }));
    const env = cargoEnv({ CARGO_TARGET_DIR: target });
    env.CARGO_ENCODED_RUSTFLAGS = mapRustFlags({ stage, target, cargoHome: env.CARGO_HOME, rustupHome: env.RUSTUP_HOME });
    await cargo(['build', '--offline', '--release', '--target', RUST_TARGET], { cwd: stage, env, timeoutMs, memoryMb: RUST_LIMITS.memoryMb })
        .catch(e => { throw Error(`the Rust source map did not build: ${lastLines(e.message, 4)}`); });
    return path.join(target, RUST_TARGET, 'release', 'commandagi_map.wasm');
}

/** The sandbox's Rust module (`dist-apps/code/rust.js`: the map reader and the refusals, ./rust.ts in the document package). */
async function sandboxRust(dir) {
    const file = path.join(dir, 'rust.js'), map = path.join(dir, 'rs-map.wasm');
    const isFile = p => stat(p).then(s => s.isFile(), () => false);
    if (!(await isFile(file)))
        throw Object.assign(Error('the Rust sandbox is bundled with the apps: run pnpm workbench:bundle (with the sdk/rust submodule checked out)'), { status: 503 });
    if (!(await isFile(map)))
        await buildMapInto(dir);
    if (!(await isFile(map)))
        throw Object.assign(Error('the code sandbox has no Rust source map (rs-map.wasm): install cargo with its wasm32-unknown-unknown target (https://rustup.rs), then run pnpm workbench:bundle or use the sandbox again'), { status: 503 });
    return { rust: await import(pathToFileURL(file).href), map: await readFile(map) };
}
/**
 * Build the Rust source map into a sandbox folder that has none. A bundle builds it only when cargo answers, and a
 * headless sandbox's folder is named by its sources, not by the toolchain: one built before this machine had cargo
 * would answer every `.rs` file with 503 for good. Building it here heals that folder wherever it is, at first use.
 */
async function buildMapInto(dir) {
    if (!(await stat(path.join(MAP_CRATE(), 'Cargo.toml')).then(s => s.isFile(), () => false)))
        return;
    const built = await buildRustMap().catch(() => null);
    if (!built)
        return;
    // Another process may build the same map meanwhile: a rename puts one whole file there either way.
    const map = path.join(dir, 'rs-map.wasm'), part = `${map}.${process.pid}.part`;
    try {
        await cp(built, part);
        await rename(part, map);
    }
    catch {
        await rm(part, { force: true });
    }
}

/** A fingerprint of the SDK crate's sources (its .rs files and the .json they include): a change to the crate compiles every file again. */
async function sdkFingerprint(dir) {
    const h = createHash('sha256');
    const walk = async (rel) => {
        for (const e of (await readdir(path.join(dir, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            const r = path.join(rel, e.name);
            if (e.isDirectory())
                await walk(r);
            else if (e.name.endsWith('.rs') || e.name.endsWith('.json'))
                h.update(r).update('\0').update(await readFile(path.join(dir, r))).update('\0');
        }
    };
    h.update(await readFile(path.join(dir, 'Cargo.toml')));
    await walk('src');
    return h.digest('hex');
}

const WRAPPER = `// Generated by the CommandAGI local host (packages/runtime/local-host/rust.mjs): the file, and the sandbox's interface.
#![allow(warnings)]
include!("user.rs");
#[no_mangle] pub extern "C" fn commandagi_run() -> u32 { ::commandagi::abi::run(document) }
#[no_mangle] pub extern "C" fn commandagi_out_ptr() -> u32 { ::commandagi::abi::out_ptr() }
#[no_mangle] pub extern "C" fn commandagi_out_len() -> u32 { ::commandagi::abi::out_len() }
#[no_mangle] pub extern "C" fn commandagi_stem_alloc(len: u32) -> u32 { ::commandagi::abi::stem_alloc(len) }
#[no_mangle] pub extern "C" fn commandagi_input_alloc(len: u32) -> u32 { ::commandagi::abi::input_alloc(len) }
`;
/** The scratch folder's workspace: the file's package; the SDK's copy beside it, excluded so it stays its own crate. */
const WORKSPACE = `[workspace]
members = ["build"]
exclude = ["sdk"]
resolver = "2"

[profile.dev]
debug = false
panic = "abort"
`;
const PACKAGE = `[package]
name = "commandagi-document"
version = "0.0.0"
edition = "2021"
publish = false

[lib]
crate-type = ["cdylib"]
path = "src/lib.rs"

[dependencies]
commandagi = { path = "../sdk" }
`;

let queue = Promise.resolve();
/**
 * Compile one `.rs` file: { path, source } → { wasm (bytes), cached, ms, built (the crates cargo compiled) }. Rejects
 * with why (a refusal by name and line, the compiler's first error with its line in the file, a bound), with `status`
 * for the page's answer. `opts` may set the bounds (RUST_LIMITS), `cache`, `seed`, `sdk` and `launcher`.
 */
export async function compileRust({ path: file, source }, opts = {}) {
    const limits = { ...RUST_LIMITS, ...opts };
    if (typeof file !== 'string' || !RUST_FILE.test(file))
        throw Object.assign(Error(`${file}: not a .rs file`), { status: 400 });
    if (typeof source !== 'string')
        throw Object.assign(Error(`${file}: no source`), { status: 400 });
    if (Buffer.byteLength(source) > limits.maxSourceBytes)
        throw Object.assign(Error(`${file} is larger than ${limits.maxSourceBytes} bytes`), { status: 413 });
    // The map reader and its module: the bundled sandbox's, or (`opts.sandbox`) the caller's own (a test's).
    const sandbox = opts.sandbox ?? await sandboxRust(opts.dir ?? (await import('./code.mjs')).codeSandboxDir());
    const refused = sandbox.rust.rustRefusal(file, sandbox.rust.rustSourceMap(sandbox.map, source));
    if (refused)
        throw Object.assign(Error(refused), { status: 422 });
    const sdk = opts.sdk ?? rustSdkDir();
    const cache = opts.cache ?? rustCacheDir();
    const seed = opts.seed ?? process.env.COMMANDAGI_RUST_SEED ?? null;
    const sdkKey = await sdkFingerprint(sdk);
    const key = createHash('sha256').update(sdkKey).update('\0').update(source).digest('hex');
    const kept = path.join(cache, 'wasm', `${key}.wasm`);
    const hit = await readFile(kept).catch(() => null);
    if (hit)
        return { wasm: hit, cached: true, ms: 0, built: [] };
    // Another process may have compiled the same text while this one waited for the lock.
    const run = queue.then(() => locked(cache, limits, async () => (await readFile(kept).then(wasm => ({ wasm, cached: true, ms: 0, built: [] }), () => null))
        ?? build({ file, source, sdk, sdkKey, cache, seed, kept, limits, launcher: opts.launcher ?? null })));
    queue = run.catch(() => { });
    return run;
}

const exists = (p) => stat(p).then(() => true, () => false);

/**
 * Run `fn` holding the scratch folder's lock. A lock is free when its holder is gone: a process of this computer that
 * no longer runs, or a lock older than a compile may take (a holder in another process namespace, a killed host).
 */
async function locked(cache, limits, fn) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const lock = path.join(cache, 'lock');
    const stale = limits.compileTimeoutMs + 60_000;
    const until = Date.now() + 2 * stale;
    for (;;) {
        try {
            await mkdir(lock);
            break;
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
        }
        const holder = await readFile(path.join(lock, 'holder'), 'utf8').then(t => t.split(' '), () => null);
        const since = (await stat(lock).catch(() => null))?.mtimeMs ?? Date.now();
        const gone = holder?.[1] === os.hostname() && !alive(Number(holder[0]));
        if (gone || Date.now() - since > stale)
            await rm(lock, { recursive: true, force: true });
        else if (Date.now() > until)
            throw Object.assign(Error(`the Rust scratch folder ${cache} stayed locked by another compile`), { status: 503 });
        else
            await new Promise(r => setTimeout(r, 100));
    }
    try {
        await writeFile(path.join(lock, 'holder'), `${process.pid} ${os.hostname()}`);
        return await fn();
    }
    finally {
        await rm(lock, { recursive: true, force: true });
    }
}
function alive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e.code === 'EPERM';
    }
}

/**
 * The scratch folder, ready for a compile: seeded when it is empty, with the SDK's copy current. A copy made from a
 * changed SDK takes this moment as its files' time, so cargo sees them newer than what it built and builds the crate
 * again; a seed keeps its files' times, so what it built stays current.
 */
async function prepareScratch({ sdk, sdkKey, cache, seed }) {
    await mkdir(cache, { recursive: true, mode: 0o700 });
    if (seed && !(await exists(path.join(cache, 'Cargo.toml'))) && (await exists(path.join(seed, 'Cargo.toml'))))
        await cp(seed, cache, { recursive: true, preserveTimestamps: true });
    const copy = path.join(cache, 'sdk');
    if ((await readFile(path.join(copy, '.fingerprint'), 'utf8').catch(() => null)) !== sdkKey) {
        await rm(copy, { recursive: true, force: true });
        await mkdir(copy, { recursive: true });
        await cp(path.join(sdk, 'Cargo.toml'), path.join(copy, 'Cargo.toml'));
        await cp(path.join(sdk, 'src'), path.join(copy, 'src'), { recursive: true });
        await writeFile(path.join(copy, '.fingerprint'), sdkKey);
    }
    const dir = path.join(cache, 'build');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(cache, 'wasm'), { recursive: true });
    for (const [at, text] of [[path.join(cache, 'Cargo.toml'), WORKSPACE], [path.join(dir, 'Cargo.toml'), PACKAGE], [path.join(dir, 'src', 'lib.rs'), WRAPPER]])
        if ((await readFile(at, 'utf8').catch(() => null)) !== text)
            await writeFile(at, text);
    return dir;
}

async function build({ file, source, sdk, sdkKey, cache, seed, kept, limits, launcher }) {
    const started = Date.now();
    const dir = await prepareScratch({ sdk, sdkKey, cache, seed });
    await writeFile(path.join(dir, 'src', 'user.rs'), source);
    let built;
    try {
        const { stderr } = await cargo(['build', '--offline', '--target', RUST_TARGET, '--message-format=short'], { cwd: dir, env: cargoEnv({ CARGO_TARGET_DIR: path.join(cache, 'target') }), timeoutMs: limits.compileTimeoutMs, memoryMb: limits.memoryMb, launcher, scratch: cache });
        built = [...stderr.matchAll(/^\s*Compiling (\S+) v/gm)].map(m => m[1]);
    }
    catch (e) {
        throw e.cargo ? Object.assign(Error(compilerError(file, e.stderr ?? e.message)), { status: 422 }) : e;
    }
    const out = path.join(cache, 'target', RUST_TARGET, 'debug', 'commandagi_document.wasm');
    const wasm = await readFile(out);
    if (wasm.length > limits.maxWasmBytes)
        throw Object.assign(Error(`${file} compiled to ${wasm.length} bytes (the limit is ${limits.maxWasmBytes})`), { status: 422 });
    const tmp = `${kept}.${process.pid}.part`;
    await writeFile(tmp, wasm);
    await rename(tmp, kept);
    await prune(path.join(cache, 'wasm'), limits.keep);
    return { wasm, cached: false, ms: Date.now() - started, built };
}

/** Keep the `keep` most recent modules. */
async function prune(dir, keep) {
    const names = (await readdir(dir).catch(() => [])).filter(n => n.endsWith('.wasm'));
    if (names.length <= keep)
        return;
    const dated = await Promise.all(names.map(async (n) => ({ n, t: (await stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
    for (const { n } of dated.sort((a, b) => a.t - b.t).slice(0, names.length - keep))
        await rm(path.join(dir, n), { force: true });
}

/** The compiler's first error, in the file's words: `Divider.sch.rs: line 12: cannot find function `resistr``. */
export function compilerError(file, stderr) {
    const lines = String(stderr).split('\n');
    for (const l of lines) {
        const m = /^(?:build[\\/])?src[\\/]user\.rs:(\d+):(\d+): error(?:\[E\d+\])?: (.*)$/.exec(l.trim());
        if (m)
            return `${file}: line ${m[1]}: ${m[3]}`;
    }
    for (const l of lines) {
        const m = /^(?:build[\\/])?src[\\/]lib\.rs:\d+:\d+: error(?:\[E\d+\])?: (.*)$/.exec(l.trim());
        if (m)
            return /`document`/.test(m[1]) && /cannot find|not found/.test(m[1])
                ? `${file} declares no \`fn document()\`: the file's result is \`fn document() -> El { … }\`, its root element (\`group("Name", [ … ])\` for a schematic)`
                : `${file}: ${m[1]}`;
    }
    if (/rustup could not choose a version|no default is configured/.test(stderr))
        return 'no Rust toolchain is set up for this account: run `rustup default stable`';
    if (/target may not be installed|can't find crate for `(core|std)`/.test(stderr))
        return `the ${RUST_TARGET} target is not installed: run \`rustup target add ${RUST_TARGET}\``;
    return `${file} did not compile: ${lastLines(stderr, 3)}`;
}

const lastLines = (s, n) => String(s).trim().split('\n').filter(l => l.trim()).slice(-n).join(' ');
