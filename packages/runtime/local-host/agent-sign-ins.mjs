/**
 * Named sign-ins of the agent CLIs on this computer (docs/agent-clis.md § named sign-ins). A sign-in is the CLI's own
 * config folder for one account, `~/.commandagi/sign-ins/<harness>/<name>/` (mode 0700): the host starts the CLI with
 * the variable that moves its home there (signInEnv: CLAUDE_CONFIG_DIR, CODEX_HOME, Gemini's HOME). The folder is
 * this host's own state: never listed or served (server.mjs hostPrivate), never synced (only `.commandagi/settings.json`
 * of a level syncs). The person signs in with the CLI's own login, in their own terminal (`commandagi agents signin
 * <name> --cli <harness>`): Claude Code's `/login` with the claude.ai account (`claude auth login --claudeai`), Codex's
 * ChatGPT sign-in (`codex login`), Gemini CLI's API key or Vertex AI (Google refuses its Login with Google for
 * personal accounts since 2026-06-18). The person completes it in their browser; an agent never does (a terminal of
 * an agent of this host carries COMMANDAGI_AGENT, and is refused). Then the CLI itself is asked whether it is signed in
 * (checkSignIn): a login that exits 0 is not yet a sign-in. A sign-in's name is the account's email (one name per
 * account; a CLI whose status names its account must be signed in as that one) or a word.
 *
 * A sign-in kept in the account (docs/agent-clis.md § a sign-in kept in the account): `--save-to-account` sends the
 * CLI's own credential files (CLI_DETAILS `stateFiles`, nothing else of the folder) to the account, where the platform
 * seals them with its secret store's key; `--from-account` restores them on another computer. Both name the sign-in
 * in `agents.accountSignIns`. Then every turn on it takes the sign-in's lease (one writer at a time over every host
 * and sandbox of the account), restores the files, and writes back what the CLI refreshed when the turn ends. These are
 * the only times the host reads a file of the folder.
 */
import { execFile, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { mkdir, chmod, readdir, stat, readFile, writeFile, mkdtemp, rm, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AGENT_CLIS, SIGN_IN_NAME, signInNameProblem, cliOf, cliOfHarness, signInEnv, signInStateProblem, verifySignIn, codexAuthEmail, browserCandidates, expiredSession, isNewerCredential } from '../../domain/world/agent-clis.js';
import { parseJsonc } from '../../domain/world/settings.js';

/** The folder of this host's sign-ins, under its own state (the user level). */
export const SIGN_INS = 'sign-ins';
export const signInsDir = userDir => path.join(userDir, SIGN_INS);
/** One sign-in's folder: the CLI's home for that account. */
export function signInFolder(userDir, cli, name) {
    const problem = signInNameProblem(cli, name);
    if (problem) throw Object.assign(Error(problem), { status: 400 });
    return path.join(signInsDir(userDir), cliOf(cli).principal, name);
}
export const signInExists = (userDir, cli, name) => stat(signInFolder(userDir, cli, name)).then(s => s.isDirectory(), () => false);

/** Every sign-in of this host: [{ name, cli, harness }] (from the folders; nothing in them is read). */
export async function listSignIns(userDir) {
    const out = [];
    for (const h of await readdir(signInsDir(userDir), { withFileTypes: true }).catch(() => [])) {
        const cli = h.isDirectory() ? cliOfHarness(h.name) : null;
        if (!cli) continue;
        for (const n of await readdir(path.join(signInsDir(userDir), h.name), { withFileTypes: true }).catch(() => []))
            if (n.isDirectory() && SIGN_IN_NAME.test(n.name)) out.push({ name: n.name, cli, harness: h.name });
    }
    return out.sort((a, b) => a.harness.localeCompare(b.harness) || a.name.localeCompare(b.name));
}

/** The sign-in's folder, made owner-only (0700) with the folders above it. */
async function privateFolder(userDir, cli, name) {
    const folder = signInFolder(userDir, cli, name);
    for (const dir of [signInsDir(userDir), path.dirname(folder), folder]) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700).catch(() => { });
    }
    return folder;
}
const harnessOf = harness => {
    const cli = cliOfHarness(harness);
    if (!cli) throw Error(`--cli is a CLI harness this host runs: ${Object.values(AGENT_CLIS).map(c => c.principal).join(', ')}`);
    return cli;
};

/** Run a program once, no shell, bounded → { code, stdout, stderr } (never rejects: a CLI that will not run says so). */
export function runOnce(spawnImpl, file, args, { env, timeout = 15000, cwd } = {}) {
    return new Promise(resolve => {
        let out = '', err = '', done = false;
        let child;
        try { child = spawnImpl(file, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
        catch (e) { return resolve({ code: null, stdout: '', stderr: e.message }); }
        const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
        const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { } finish({ code: null, stdout: out, stderr: err + '\n(timed out)' }); }, timeout);
        child.stdout?.on('data', d => { if (out.length < 65536) out += d; });
        child.stderr?.on('data', d => { if (err.length < 65536) err += d; });
        child.on('error', e => finish({ code: null, stdout: out, stderr: e.message }));
        child.on('close', code => finish({ code, stdout: out, stderr: err }));
    });
}

const findBin = async (bin, env, find) => (find ? await find(bin, env) : null) ?? bin;

/**
 * Ask the CLI itself whether a sign-in works, with its home in the sign-in's folder: its status command, or, for a CLI
 * with none, its one minimal headless call (`probe`). → verifySignIn's { signedIn, method?, plan?, refusal? }.
 */
export async function checkSignIn({ userDir, cli, name, env = process.env, find, spawnImpl = spawn }) {
    const c = AGENT_CLIS[cli], folder = signInFolder(userDir, cli, name);
    const bin = await findBin(c.bin, env, find);
    const r = await runOnce(spawnImpl, bin, c.status ?? c.probe, { env: { ...env, ...signInEnv(cli, folder) }, timeout: c.status ? 20_000 : 120_000 });
    // Codex's status names no account: whose it is is read from its id token, in this process only, never kept.
    const accountEmail = cli === 'codex' ? codexAuthEmail(await readFile(path.join(folder, 'auth.json'), 'utf8').catch(() => '')) : null;
    return verifySignIn(cli, r, name, { accountEmail });
}

const shq = w => `'${String(w).replace(/'/g, `'\\''`)}'`;
/**
 * The environment that makes a CLI's login open `browser` (agents.signInBrowser or --browser), and a folder to remove
 * after it. Each CLI opens its sign-in page its own way: Codex (Rust `webbrowser`) reads BROWSER; Claude Code and
 * Gemini CLI (Node `open`) run `xdg-open` on Linux and `open` on macOS, which a desktop's own opener answers with its
 * default browser. So the login gets BROWSER and, first on its PATH, an `xdg-open` (Linux) or `open` (macOS) that opens
 * the URL in that browser. → { env, cleanup }; no browser: the system's default, nothing changed.
 */
export async function browserEnv(browser, { env = process.env, find, platform = process.platform } = {}) {
    if (!browser) return { env: {}, cleanup: async () => { } };
    const names = browserCandidates(browser, platform);
    const opener = async (file, line, browserVar) => {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'commandagi-browser-'));
        await writeFile(path.join(dir, file), `#!/bin/sh\nexec ${line} "$@"\n`, { mode: 0o700 });
        return { env: { BROWSER: browserVar, PATH: [dir, env.PATH ?? env.Path ?? ''].join(path.delimiter) }, cleanup: () => rm(dir, { recursive: true, force: true }) };
    };
    if (platform === 'darwin') return opener('open', `/usr/bin/open -a ${shq(names[0])}`, `open -a ${shq(names[0])}`);
    let program = null;
    for (const n of names) {
        program = path.isAbsolute(n) ? (await stat(n).then(x => x.isFile(), () => false) ? n : null) : find ? await find(n, env) : null;
        if (program) break;
    }
    if (!program) throw Error(`no browser ${browser} on this computer (looked for ${names.join(', ')}): name another with --browser, or set agents.signInBrowser`);
    if (platform === 'win32') return { env: { BROWSER: program }, cleanup: async () => { } };
    return opener('xdg-open', shq(program), program);
}

/**
 * Sign a CLI in to a named sign-in: make its folder (0700) and run the CLI's own login with its home there, in this
 * terminal (stdio inherited: the person answers the CLI and completes the sign-in in their browser; nothing passes
 * through this process). `harness` is a CLI harness's id (`claude-code`, `codex`, `gemini-cli`); `browser` the browser
 * its login opens (none: the system's default). A login that exits 0 is not yet a sign-in: the CLI itself is asked
 * after it (checkSignIn), and only its answer says whether the sign-in works.
 *
 * When the login works and the account keeps this sign-in (`agents.accountSignIns`, or the account's own list, with
 * `client`), the new files go to the account at once: every turn restores the account's copy before it runs, so a copy
 * left older than the login would put the old credential back at the next turn (`account`).
 * → { name, harness, folder, code, signedIn, method?, plan?, refusal?, account? }.
 */
export async function signIn({ userDir, name, harness, browser = null, client = null, env = process.env, find, spawnImpl = spawn, say = () => { } }) {
    if (env.COMMANDAGI_AGENT) throw Error(`a sign-in uses this computer's person's token, so it would be recorded as theirs: this terminal is the agent ${env.COMMANDAGI_AGENT}'s (COMMANDAGI_AGENT); sign in from a terminal of your own`);
    const cli = harnessOf(harness);
    // A login rewrites the credential a turn or a terminal may be refreshing: refused while either holds the sign-in.
    return withSignInLock(userDir, cli, name, loginHolder(), () => login({ userDir, cli, name, harness, browser, client, env, find, spawnImpl, say }));
}
async function login({ userDir, cli, name, harness, browser, client, env, find, spawnImpl, say }) {
    const folder = await privateFolder(userDir, cli, name);
    if (AGENT_CLIS[cli].refuses) say(AGENT_CLIS[cli].refuses);
    const bin = await findBin(AGENT_CLIS[cli].bin, env, find);
    const opener = await browserEnv(browser, { env, find });
    let code;
    try {
        code = await new Promise((resolve, reject) => {
            const child = spawnImpl(bin, AGENT_CLIS[cli].loginArgs, { env: { ...env, ...opener.env, ...signInEnv(cli, folder) }, stdio: 'inherit' });
            child.on('error', e => reject(Error(`${AGENT_CLIS[cli].label} did not start: ${e.message}`)));
            child.on('close', c => resolve(c));
        });
    }
    finally { await opener.cleanup(); }
    const checked = await checkSignIn({ userDir, cli, name, env, find, spawnImpl });
    const account = checked.signedIn === true && client ? await keepNewLogin({ userDir, cli, name, client }) : undefined;
    return { name, harness, folder, code, ...checked, ...(account ? { account } : {}) };
}

// ── the CLI's own credential files, and the account that keeps them ──

/**
 * The credential files of a sign-in that hold something: { relative path → base64 }. A file of zero bytes is not a
 * credential: a CLI truncates its file before it writes the new one, so a read in that moment sees nothing, and keeping
 * that emptiness is what emptied a sign-in's tokens (docs/agent-clis.md § a sign-in kept in the account).
 */
export async function readSignInState(userDir, cli, name) {
    const folder = signInFolder(userDir, cli, name), out = {};
    for (const rel of AGENT_CLIS[cli].stateFiles) {
        const bytes = await readFile(path.join(folder, rel)).catch(() => null);
        if (bytes?.length) out[rel] = bytes.toString('base64');
    }
    return out;
}
/**
 * The token history (docs/agent-clis.md § the token history): before a write replaces or removes a sign-in's non-empty
 * credential files, and at the end of a turn (the credential the CLI left), their bytes are kept as one snapshot,
 * `<folder>/credential-history/<time>-<n>/<file>`, owner-only, the newest HISTORY_KEEP. A snapshot is never logged,
 * listed in a record or sent anywhere; a record may name it (`signInEvent`'s `restored`).
 */
const HISTORY = 'credential-history', HISTORY_KEEP = 8, RECOVERY_TRIES = 3;
let snapshots = 0;
async function keepSnapshot(folder, replaced) {
    if (!Object.keys(replaced).length) return;
    const dir = path.join(folder, HISTORY, `${String(Date.now()).padStart(15, '0')}-${String(snapshots++).padStart(6, '0')}`);
    for (const [rel, bytes] of Object.entries(replaced)) {
        const file = path.join(dir, rel);
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, bytes, { mode: 0o600 });
        await chmod(file, 0o600).catch(() => { });
    }
    const all = (await readdir(path.join(folder, HISTORY)).catch(() => [])).sort();
    for (const old of all.slice(0, -HISTORY_KEEP)) await rm(path.join(folder, HISTORY, old), { recursive: true, force: true });
}
/**
 * Asks the CLI again with each kept snapshot of a sign-in the CLI says is not signed in, newest first (the last
 * RECOVERY_TRIES), until one is accepted. The one that worked stays in the folder; the others go back to their history.
 * → the snapshot's name that worked, or null (the sign-in as it was). Only the name is returned: never its bytes.
 */
export async function recoverFromHistory({ userDir, cli, name, signedIn }) {
    const folder = signInFolder(userDir, cli, name), dir = path.join(folder, HISTORY);
    const current = await readSignInState(userDir, cli, name);
    const kept = (await readdir(dir).catch(() => [])).sort().reverse().slice(0, RECOVERY_TRIES);
    for (const snap of kept) {
        const files = {};
        for (const rel of AGENT_CLIS[cli].stateFiles) {
            const bytes = await readFile(path.join(dir, snap, rel)).catch(() => null);
            if (bytes?.length) files[rel] = bytes.toString('base64');
        }
        if (signInStateProblem(cli, files)) continue;
        await writeSignInState(userDir, cli, name, files);
        if (await signedIn()) return snap;
    }
    // Nothing worked: the sign-in stays as the CLI left it, so the next check reads the same fact. A copy that is not a
    // sign-in (a file the CLI emptied or half-wrote) is never written back over the folder.
    if (Object.keys(current).length) {
        if (!signInStateProblem(cli, current)) await writeSignInState(userDir, cli, name, current);
    }
    else for (const rel of AGENT_CLIS[cli].stateFiles) await rm(path.join(folder, rel), { force: true }).catch(() => { });
    return null;
}

/**
 * Write a sign-in's credential files (owner-only), each where its CLI keeps it, and remove the CLI's other credential
 * files: the set given is the whole sign-in, so a file this computer kept from an earlier login of another account is
 * not left for the CLI to read beside it. A set that is not a sign-in is refused.
 */
export async function writeSignInState(userDir, cli, name, files) {
    const problem = signInStateProblem(cli, files);
    if (problem) throw Error(`${name} was not written over this computer's copy: ${problem}`);
    const folder = await privateFolder(userDir, cli, name);
    // What this write replaces or removes is kept first (§ the token history), so a write that loses a credential loses none.
    const replaced = {};
    for (const rel of AGENT_CLIS[cli].stateFiles) {
        const bytes = await readFile(path.join(folder, rel)).catch(() => null);
        if (bytes?.length && (!(rel in (files ?? {})) || !bytes.equals(Buffer.from(files[rel], 'base64')))) replaced[rel] = bytes;
    }
    await keepSnapshot(folder, replaced);
    for (const [rel, b64] of Object.entries(files ?? {})) {
        if (!AGENT_CLIS[cli].stateFiles.includes(rel)) throw Error(`${AGENT_CLIS[cli].label} keeps its sign-in in ${AGENT_CLIS[cli].stateFiles.join(', ')}, not ${rel}`);
        const file = path.join(folder, rel);
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, Buffer.from(b64, 'base64'), { mode: 0o600 });
        await chmod(file, 0o600).catch(() => { });
    }
    for (const rel of AGENT_CLIS[cli].stateFiles) if (!(rel in (files ?? {}))) await rm(path.join(folder, rel), { force: true }).catch(() => { });
}
const digest = files => createHash('sha256').update(JSON.stringify(Object.entries(files).sort())).digest('hex');

// ── the sign-in's lock file: one writer per sign-in across the processes of this computer ──

/**
 * `sign-ins/<harness>/<name>.lock`, beside the sign-in's folder (not in it: the folder is the CLI's home). It holds
 * { by, holder, pid, start, at, token }: `by` is what holds it (a turn of this host, a terminal's launcher, a login), `pid`
 * and `start` the process that took it and when that process started. A file whose process is gone, or whose process id
 * now names a process with another start time, is stale and is taken over; the host's own turns are serialized in
 * its memory first (createSignInSync), so the file is the line between processes: the host, a terminal's
 * `commandagi agents launch`, and `commandagi agents signin`.
 */
export const signInLockFile = (userDir, cli, name) => `${signInFolder(userDir, cli, name)}.lock`;
const LOCK_POLL_MS = 250;
// A lock file read empty is one being written: after this long with no content its writer is taken as gone.
const LOCK_UNWRITTEN_MS = 10_000;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/**
 * When a process started, as this system says it, or null (the process is gone, or the system has no such reading: then
 * a lock file is judged by its process id only). `ps` prints local time in the locale's words, so the holder and a reader
 * in another time zone or locale read one process alike only with both fixed.
 */
export async function processStart(pid) {
    if (process.platform === 'linux') {
        // /proc/<pid>/stat field 22 (starttime); the command name, field 2, may hold spaces and parentheses.
        return (await procStat(pid))?.[19] ?? null;
    }
    if (process.platform !== 'darwin') return null;
    return ps(pid, 'lstart=');
}
const procStat = async pid => {
    const line = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
    return line?.slice(line.lastIndexOf(')') + 2).split(' ') ?? null;
};
const ps = (pid, field) => new Promise(resolve => execFile('ps', ['-o', field, '-p', String(pid)], { timeout: 2000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (e, out) => resolve(e ? null : out.trim() || null)));
/** A process that died and that no parent has reaped: its id still answers, and its start time is still its own. */
const zombie = async pid => process.platform === 'linux' ? (await procStat(pid))?.[0] === 'Z' : process.platform === 'darwin' ? (await ps(pid, 'stat='))?.startsWith('Z') === true : false;
/**
 * Whether `pid` still is the process that started at `start`: a process id is used again after its owner died. A start
 * this system cannot read judges by the process id alone, so a reading that fails ends nothing.
 */
export async function processLives({ pid, start }) {
    if (!alive(pid) || await zombie(pid)) return false;
    const now = await processStart(pid);
    return !start || !now || now === start;
}
/** Who holds the sign-in in words a person reads: "a turn of host:abc (process 412, since …)". */
export const describeLockHolder = h => `${h.by === 'turn' ? 'a turn of' : h.by === 'terminal' ? 'a terminal of' : h.by === 'login' ? 'a login on' : `${h.by} of`} ${h.holder} (process ${h.pid}, since ${h.at})`;
/** The lock file's text and its live holder (null: none, or its process is gone). */
async function readLock(file) {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return { text, holder: null };
    let h = null;
    try { h = JSON.parse(text); } catch { }
    if (h && Number.isInteger(h.pid)) return { text, holder: await processLives(h) ? h : null };
    const age = await stat(file).then(s => Date.now() - s.mtimeMs, () => Infinity);
    return { text, holder: age < LOCK_UNWRITTEN_MS ? { by: 'a process', holder: 'this computer', pid: '?', at: 'now' } : null };
}
/** The live holder of a sign-in's lock file, or null (none, or its process is gone). */
export const signInLockHolder = async (userDir, cli, name) => (await readLock(signInLockFile(userDir, cli, name))).holder;
/**
 * Take the sign-in's lock file for `who` ({ by, holder }). → { release } when taken; null when another live process
 * holds it and `wait` is false. With `wait`, polls until it is free, calling `onWait(holder)` once; `signal` ends the
 * wait (an AbortError), and past `until` (a time) it throws with the code 'sign-in-wait', naming the holder.
 */
export async function lockSignIn(userDir, cli, name, who, { wait = false, onWait = null, signal = null, until = Infinity } = {}) {
    const file = signInLockFile(userDir, cli, name);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const mine = { by: who.by, holder: who.holder, pid: process.pid, start: await processStart(process.pid), at: new Date().toISOString(), token: createHash('sha256').update(`${Math.random()}${process.hrtime.bigint()}`).digest('hex').slice(0, 16) };
    let told = false;
    for (;;) {
        signal?.throwIfAborted();
        try {
            await writeFile(file, JSON.stringify(mine), { flag: 'wx', mode: 0o600 });
            return {
                file,
                async release() {
                    const cur = await readFile(file, 'utf8').then(JSON.parse, () => null);
                    if (cur?.token === mine.token) await rm(file, { force: true });
                },
            };
        }
        catch (e) { if (e.code !== 'EEXIST') throw e; }
        const { text, holder: held } = await readLock(file);
        if (!held) {
            // Stale (its process is gone): removed only while it is still the file read as stale.
            if (text !== null && await readFile(file, 'utf8').catch(() => null) === text) await rm(file, { force: true });
            continue;
        }
        if (!wait) return null;
        if (Date.now() >= until) throw Object.assign(Error(`waiting for ${describeLockHolder(held)}`), { code: 'sign-in-wait', holder: held });
        if (!told && onWait) { told = true; onWait(held); }
        await sleep(LOCK_POLL_MS, undefined, signal ? { signal } : {});
    }
}
/** Run `fn` holding the sign-in's lock file; refused at once, naming the holder, while another process holds it. */
async function withSignInLock(userDir, cli, name, who, fn) {
    const lock = await lockSignIn(userDir, cli, name, who);
    if (!lock) {
        const h = await signInLockHolder(userDir, cli, name);
        throw Object.assign(Error(`the sign-in ${name} is in use by ${h ? describeLockHolder(h) : 'another process of this computer'}: try again when it ends`), { status: 409, holder: h });
    }
    try { return await fn(); }
    finally { await lock.release(); }
}
const loginHolder = () => ({ by: 'login', holder: `${(() => { try { return os.userInfo().username; } catch { return 'person'; } })()}@${os.hostname()}` });
/** Whether this computer's settings name a sign-in in `agents.accountSignIns` (the account keeps it). */
async function keptInTheAccount(userDir, cli, name) {
    const s = await readFile(path.join(userDir, 'settings.json'), 'utf8').then(parseJsonc, () => ({}));
    return Array.isArray(s['agents.accountSignIns']) && s['agents.accountSignIns'].includes(accountSignInName(cli, name));
}
/**
 * A login that just worked, into an account that keeps this sign-in: put the new files there now. The account is asked
 * only when it may hold this sign-in: this computer kept it there, or the account lists it (another computer did).
 * Without the lease the account refuses while another host's turn holds it — that turn's write-back is newer than this
 * login's files, so the refusal is reported, not forced. → { kept: true, version } | { kept: false, why } | undefined.
 */
async function keepNewLogin({ userDir, cli, name, client }) {
    const kept = await keptInTheAccount(userDir, cli, name)
        || await client.list().then(l => (l.signIns ?? []).some(x => x.harness === cliOf(cli).principal && x.name === name), () => false);
    if (!kept) return undefined;
    const files = await readSignInState(userDir, cli, name);
    const problem = signInStateProblem(cli, files);
    if (problem) return { kept: false, why: problem };
    try { const saved = await client.save(cli, name, files); return { kept: true, version: saved.version }; }
    catch (e) { return { kept: false, why: e.message }; }
}
/** `agents.accountSignIns`'s word for a sign-in: `<harness>/<name>`. */
export const accountSignInName = (cli, name) => `${cliOf(cli).principal}/${name}`;

/** The account's sign-in routes (api-worker src/routes/agent-sign-ins.ts) with the account's key. */
export function accountSignInsClient({ credential, fetch: doFetch = globalThis.fetch }) {
    async function call(method, route, body) {
        const { api, apiKey } = await credential();
        if (!apiKey) throw Object.assign(Error('this computer is not signed in to a CommandAGI account (commandagi platform login)'), { status: 409 });
        const r = await doFetch(`${api}/v1${route}`, { method, headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(Error(b.error ?? `the platform answered ${r.status}`), { status: r.status, detail: b });
        return b;
    }
    // An email's @ and + go percent-encoded in the path; the route decodes them.
    const at = (cli, name) => `/agent-sign-ins/${cliOf(cli).principal}/${encodeURIComponent(name)}`;
    return {
        list: () => call('GET', '/agent-sign-ins'),
        save: (cli, name, files, extra = {}) => call('PUT', at(cli, name), { files, ...extra }),
        restore: (cli, name) => call('GET', at(cli, name)),
        lease: (cli, name, holder, seconds) => call('POST', `${at(cli, name)}/lease`, { holder, ...(seconds ? { seconds } : {}) }),
        release: (cli, name, lease) => call('POST', `${at(cli, name)}/release`, { lease }),
        rename: (cli, name, to) => call('POST', `${at(cli, name)}/rename`, { to }),
        takeOver: (cli, name, holder) => call('POST', `${at(cli, name)}/take-over`, { holder }),
        forget: (cli, name) => call('DELETE', at(cli, name)),
    };
}
/** Name a sign-in in this computer's `agents.accountSignIns` (user level). */
async function keepInSettings(userDir, cli, name, updateJsonFile) {
    const word = accountSignInName(cli, name);
    await updateJsonFile(path.join(userDir, 'settings.json'), s => {
        const list = Array.isArray(s['agents.accountSignIns']) ? s['agents.accountSignIns'] : [];
        return list.includes(word) ? undefined : { ...s, 'agents.accountSignIns': [...list, word].sort() };
    });
}
/** `commandagi agents signin <name> --cli <harness> --save-to-account`: this computer's sign-in, kept in the account once its CLI says it works. */
export async function saveToAccount({ userDir, name, harness, client, updateJsonFile, env = process.env, find, spawnImpl = spawn }) {
    const cli = harnessOf(harness);
    if (!(await signInExists(userDir, cli, name))) throw Error(`this computer has no sign-in ${name} of ${AGENT_CLIS[cli].label}: run \`commandagi agents signin ${name} --cli ${harness}\` first`);
    return withSignInLock(userDir, cli, name, loginHolder(), () => saveHeld({ userDir, cli, name, harness, client, updateJsonFile, env, find, spawnImpl }));
}
async function saveHeld({ userDir, cli, name, harness, client, updateJsonFile, env, find, spawnImpl }) {
    // The account keeps only a sign-in that the CLI itself says works.
    const verdict = await checkSignIn({ userDir, cli, name, env, find, spawnImpl });
    if (verdict.signedIn !== true) throw Object.assign(Error(`${AGENT_CLIS[cli].label} says ${name} is not signed in, so the account does not keep it: ${verdict.refusal}`), { status: 409, refusal: verdict.refusal });
    const files = await readSignInState(userDir, cli, name);
    const problem = signInStateProblem(cli, files);
    if (problem) throw Error(`${name} is not kept in the account: ${problem}`);
    const saved = await client.save(cli, name, files);
    await keepInSettings(userDir, cli, name, updateJsonFile);
    return { signIn: name, harness, files: saved.files, version: saved.version };
}
/**
 * `commandagi agents signin <name> --rename <to> --cli <harness>`: a sign-in renamed with no new login — its folder on
 * this computer, the account's copy when the account keeps one (its version kept), and the names in this computer's
 * settings (agents.signIns, agents.accountSignIns, agents.concurrency). When the folder here is already at `to` (moved
 * by hand), only the account's copy and the settings move. The account's copy moves first: a refusal there (its lease
 * is held, or `to` is taken) leaves everything as it was.
 */
export async function renameSignIn({ userDir, name, to, harness, client, updateJsonFile }) {
    const cli = harnessOf(harness);
    if (name === to) throw Error(`the sign-in is already named ${to}`);
    // Its folder moves under the CLI that a turn or a terminal may be running in it: refused while either holds it.
    return withSignInLock(userDir, cli, name, loginHolder(), () => withSignInLock(userDir, cli, to, loginHolder(), () => renameHeld({ userDir, cli, name, to, harness, client, updateJsonFile })));
}
async function renameHeld({ userDir, cli, name, to, harness, client, updateJsonFile }) {
    const from = signInFolder(userDir, cli, name), dest = signInFolder(userDir, cli, to);
    const here = await signInExists(userDir, cli, name), there = await signInExists(userDir, cli, to);
    if (here && there) throw Error(`this computer already has a sign-in ${to} of ${AGENT_CLIS[cli].label}`);
    const settingsFile = path.join(userDir, 'settings.json');
    const s = await readFile(settingsFile, 'utf8').then(JSON.parse).catch(() => ({}));
    const word = accountSignInName(cli, name);
    // The account is asked only when it may hold this sign-in: this computer kept it there, or the account lists it.
    let account = false;
    if (client) {
        const listed = Array.isArray(s['agents.accountSignIns']) && s['agents.accountSignIns'].includes(word)
            || (await client.list().catch(e => { if (e.status === 409) return {}; throw e; })).signIns?.some(x => x.harness === cliOf(cli).principal && x.name === name);
        if (listed) { await client.rename(cli, name, to); account = true; }
    }
    if (!here && !account) throw Error(`neither this computer nor the account has a sign-in ${name} of ${AGENT_CLIS[cli].label}`);
    if (here) await rename(from, dest);
    await updateJsonFile(settingsFile, cur => {
        const next = { ...cur };
        if (cur['agents.signIns'] && typeof cur['agents.signIns'] === 'object')
            next['agents.signIns'] = Object.fromEntries(Object.entries(cur['agents.signIns']).map(([k, v]) => [k, v === name ? to : v]));
        if (Array.isArray(cur['agents.accountSignIns']))
            next['agents.accountSignIns'] = cur['agents.accountSignIns'].map(x => (x === word ? accountSignInName(cli, to) : x)).sort();
        if (cur['agents.concurrency'] && typeof cur['agents.concurrency'] === 'object' && name in cur['agents.concurrency'])
            next['agents.concurrency'] = Object.fromEntries(Object.entries(cur['agents.concurrency']).map(([k, v]) => [k === name ? to : k, v]));
        return JSON.stringify(next) === JSON.stringify(cur) ? undefined : next;
    });
    return { signIn: to, was: name, harness, folder: here || there ? dest : null, account };
}
/**
 * `commandagi agents signin <name> --cli <harness> --delete-from-account`: the account forgets its copy of a sign-in
 * (its sealed files), and this computer's `agents.accountSignIns` no longer names it. This computer's folder stays.
 */
export async function deleteFromAccount({ userDir, name, harness, client, updateJsonFile }) {
    const cli = harnessOf(harness);
    signInFolder(userDir, cli, name);
    await client.forget(cli, name);
    const word = accountSignInName(cli, name);
    await updateJsonFile(path.join(userDir, 'settings.json'), s => Array.isArray(s['agents.accountSignIns']) && s['agents.accountSignIns'].includes(word) ? { ...s, 'agents.accountSignIns': s['agents.accountSignIns'].filter(x => x !== word) } : undefined);
    return { signIn: name, harness, deletedFromAccount: true };
}
/**
 * `commandagi agents signin <name> --cli <harness> --take-over-lease`: end the lease that a host which stopped in a turn
 * still holds (it would block the sign-in until it expires). The person's act; it takes over from the holder the
 * account names now, so a lease taken by another turn meanwhile is not broken.
 */
export async function takeOverLease({ userDir, name, harness, client }) {
    const cli = harnessOf(harness);
    signInFolder(userDir, cli, name);
    const held = (await client.list()).signIns?.find(x => x.harness === cliOf(cli).principal && x.name === name);
    if (!held) throw Error(`the account keeps no sign-in ${name} of ${AGENT_CLIS[cli].label}`);
    if (!held.lease) return { signIn: name, harness, takenOver: false, why: 'no lease is held' };
    return { signIn: name, harness, ...(await client.takeOver(cli, name, held.lease.holder)) };
}
/** `--from-account`: the account's sign-in, restored into this computer's folder for it. A copy that is not a sign-in is refused, not half-restored; a copy that holds some of the CLI's files is whole (Gemini CLI's API key keeps no `google_accounts.json`). */
export async function restoreFromAccount({ userDir, name, harness, client, updateJsonFile }) {
    const cli = harnessOf(harness);
    return withSignInLock(userDir, cli, name, loginHolder(), () => restoreHeld({ userDir, cli, name, harness, client, updateJsonFile }));
}
async function restoreHeld({ userDir, cli, name, harness, client, updateJsonFile }) {
    const got = await client.restore(cli, name);
    const problem = signInStateProblem(cli, got.state);
    if (problem) throw Error(`${name} was not restored from the account: ${problem}`);
    const local = await readSignInState(userDir, cli, name);
    if (Object.keys(local).length && isNewerCredential(local, got.state)) throw Error(`${name} was not restored from the account: this computer's login is newer than the account's copy (\`--save-to-account\` keeps it there)`);
    await writeSignInState(userDir, cli, name, got.state);
    await keepInSettings(userDir, cli, name, updateJsonFile);
    return { signIn: name, harness, files: got.files, version: got.version };
}

/** The turn ahead's end, or the AbortError of `signal` if that comes first. */
function queued(done, signal) {
    if (!signal) return done;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        done.then(() => { signal.removeEventListener('abort', stop); resolve(); });
    });
}

/**
 * The turns of this host on its named sign-ins: one writer per sign-in (docs/agent-clis.md § one writer per sign-in).
 * A sign-in's CLI runs one at a time: `begin` waits for the turn that holds it, and `end` lets the next one in only
 * after its write-back. A refresh token is spent once, so two CLIs refreshing one sign-in at once spend it twice. On a
 * sign-in the account keeps (`kept(cli, name)`), the turn takes its lease and restores its files first (a restore never
 * replaces a newer credential with an older one), and the last writes back what the CLI changed, under the lease, or
 * lets the lease go. `begin(…, { wait: false })` answers 'busy' instead of waiting: a status check or a usage reading
 * never runs its CLI beside a turn. `signal` ends a wait of either kind; `waitMs` bounds the wait for the lock file (a
 * terminal stays open for hours) from the call on, while the queue here is bounded by the turns ahead. `whenIdle` says (or waits to say) that no turn of this host holds the sign-in now;
 * a CLI rewrites its credential file during a turn, so a check beside a turn can read the file mid-rewrite. Every named
 * sign-in's CLI run is held here, not only one the account keeps, because its CLI rewrites the folder's file too. After
 * this memory's queue a run takes the sign-in's lock file (lockSignIn), the line to the other processes of this computer:
 * a terminal's launcher (`by: 'terminal'`, which uses this same sync for its session) and a login.
 *
 * `works(cli, name)` says whether the credential in the sign-in's folder still works (the CLI's cheapest call that
 * spends a refresh token): `end(…, { said })` uses it on the kept copies when the CLI's own words say its session
 * expired, or when it left the folder with no credential at all, so a turn whose refresh token was already spent brings
 * a working copy back instead of ending signed out. `end` answers `{ recovered: { restored, at } }` then: which kept
 * copy stood in (never the credential), for the turn's record.
 */
export function createSignInSync({ userDir, client, holder, kept, works = null, log = () => { }, by = 'turn' }) {
    const open = new Map(); // `<cli>/<name>` → { lease, sent, given, account, ready, done, finished, lock }
    async function takeLease(cli, name) {
        for (let attempt = 0; ; attempt++) {
            try { return await client.lease(cli, name, holder); }
            catch (e) {
                // A lost lease response is safe to read again: the same holder gets its existing lease id back.
                // Do not turn an account refusal (such as another holder's lease) into a retry loop.
                if (attempt >= 2 || (!(e instanceof TypeError) && !(e.status >= 500))) throw e;
                await new Promise(resolve => setTimeout(resolve, 100 * (2 ** attempt)));
            }
        }
    }
    /**
     * Holds the sign-in for one CLI run: true when held (and restored, when the account keeps it), 'busy' when another
     * run holds it and `wait` is false, false for no name (the CLI's default home). Throws when the account refuses, an
     * AbortError at `signal`, and the code 'sign-in-wait' when another process holds the lock file past `waitMs`.
     */
    async function begin(cli, name, { wait = true, onWait = null, signal = null, waitMs = Infinity } = {}) {
        if (!name) return false;
        const key = `${cli}/${name}`;
        const until = Date.now() + waitMs;
        while (open.has(key)) {
            if (!wait) return 'busy';
            await queued(open.get(key).done, signal);
        }
        const s = { lease: null, sent: null, given: {}, account: false, lock: null };
        s.done = new Promise(resolve => { s.finished = resolve; });
        open.set(key, s);
        // Then the lock file: another process of this computer (a terminal's launcher, a login, another host) may hold
        // the sign-in. A turn waits for it; a check (`wait: false`) answers 'busy'.
        try { s.lock = await lockSignIn(userDir, cli, name, { by, holder }, { wait, onWait, signal, until }); }
        catch (e) { open.delete(key); s.finished(); throw e; }
        if (!s.lock) { open.delete(key); s.finished(); return 'busy'; }
        s.ready = (async () => {
            if (!(await kept(cli, name))) return;
            s.account = true;
            const got = await takeLease(cli, name);
            s.lease = got.lease;
            const problem = signInStateProblem(cli, got.state);
            // The account's copy is not a sign-in: the turn must not run on it, and this computer's copy stays as it is.
            if (problem) throw Error(`the account's copy of ${name} is not a sign-in: ${problem}`);
            const local = await readSignInState(userDir, cli, name);
            if (Object.keys(local).length && isNewerCredential(local, got.state)) {
                // This computer's login is newer than the account's copy: it stays, and the account gets it at the end.
                log(`[sign-ins] ${key}: this computer's credential is newer than the account's; the account keeps the newer one`);
                s.given = local;
                s.sent = digest(got.state);
                return;
            }
            // A copy the account already has is not restored: a check of a sign-in is repeated every round, and writing
            // the same bytes back each time makes the file look rewritten to every reader of it.
            if (digest(local) === digest(got.state)) {
                s.given = local;
                s.sent = digest(local);
                return;
            }
            await writeSignInState(userDir, cli, name, got.state);
            s.given = await readSignInState(userDir, cli, name);
            s.sent = digest(s.given);
        })();
        try { await s.ready; }
        catch (e) {
            if (s.lease) await client.release(cli, name, s.lease).catch(err => log(`[sign-ins] ${key}: the lease was not let go: ${err.message}`));
            await s.lock.release().catch(err => log(`[sign-ins] ${key}: the lock file was not let go: ${err.message}`));
            open.delete(key);
            s.finished();
            throw e;
        }
        return true;
    }
    async function end(cli, name, { said = '' } = {}) {
        const key = `${cli}/${name}`;
        const s = open.get(key);
        if (!s) return null;
        try { return await writeBack(cli, name, s, key, said); }
        finally {
            await s.lock.release().catch(e => log(`[sign-ins] ${key}: the lock file was not let go: ${e.message}`));
            open.delete(key);
            s.finished();
        }
    }
    async function writeBack(cli, name, s, key, said = '') {
        const folder = signInFolder(userDir, cli, name);
        const usableOf = files => Object.fromEntries(Object.entries(files).filter(([rel, b64]) => !signInStateProblem(cli, { [rel]: b64 })));
        const bytesOf = files => Object.fromEntries(Object.entries(files).map(([rel, b64]) => [rel, Buffer.from(b64, 'base64')]));
        let files = await readSignInState(userDir, cli, name);
        // What the CLI replaced this turn is kept: the token it was given stays in this computer's history.
        if (s.account) {
            const usable = usableOf(files), replaced = {};
            for (const rel of Object.keys(s.given)) if (usable[rel] !== s.given[rel]) replaced[rel] = Buffer.from(s.given[rel], 'base64');
            await keepSnapshot(folder, replaced).catch(e => log(`[sign-ins] ${key}: the token history was not kept: ${e.message}`));
        }
        // The credential the CLI left is the next wipe's best copy (a successful refresh rotated the one before it); kept
        // for every named sign-in, because a local CLI empties its file the same way and has no account copy to fall back on.
        await keepSnapshot(folder, bytesOf(usableOf(files))).catch(e => log(`[sign-ins] ${key}: the token history was not kept: ${e.message}`));
        // A spent refresh token (the CLI's own words) or a credential the CLI emptied, half-wrote or removed: the kept
        // copies are tried, newest first, before the sign-in is called signed out.
        let recovered = null;
        if (works && (expiredSession(said) || !Object.keys(usableOf(files)).length)) {
            const snap = await recoverFromHistory({ userDir, cli, name, signedIn: () => works(cli, name) })
                .catch(e => { log(`[sign-ins] ${key}: the token history was not read: ${e.message}`); return null; });
            if (snap) {
                const keptAt = Number(String(snap).split('-')[0]);
                recovered = { restored: `${HISTORY}/${snap}`, ...(Number.isFinite(keptAt) && keptAt > 0 ? { at: new Date(keptAt).toISOString() } : {}) };
                log(`[sign-ins] ${key}: ${expiredSession(said) ? 'its session had expired' : 'its credential was gone'}; the kept copy ${snap} still works and is in place`);
                files = await readSignInState(userDir, cli, name);
            }
        }
        const out = recovered ? { recovered } : null;
        if (!s.account) return out;
        const letGo = () => client.release(cli, name, s.lease).catch(e => log(`[sign-ins] ${key}: the lease was not let go: ${e.message}`));
        // A file the CLI emptied, was rewriting when the turn ended, or left half-written is not what it left: the
        // account keeps the bytes it gave this turn for it, and this computer keeps those bytes too. Left on disk, the
        // empty file of a rewrite makes the next check of the sign-in, or the CLI run by hand, read it as gone.
        const usable = usableOf(files);
        const gone = Object.keys(s.given).filter(rel => !(rel in usable));
        if (gone.length) log(`[sign-ins] ${key}: the CLI left ${gone.join(', ')} empty; the account keeps what it gave the turn`);
        const back = { ...s.given, ...usable };
        if (gone.length) await writeSignInState(userDir, cli, name, back).catch(e => log(`[sign-ins] ${key}: this computer's copy was not put back: ${e.message}`));
        // Nothing changed: the account's working copy stays as it is.
        if (!Object.keys(back).length || digest(back) === s.sent) { await letGo(); return out; }
        // A file that holds bytes but is not the credential (a JSON the CLI half-wrote) is not written back either.
        const problem = signInStateProblem(cli, back);
        if (problem) {
            log(`[sign-ins] ${key}: not written back to the account: ${problem}`);
            await letGo();
            return out;
        }
        // A write-back the account refuses (a lost answer, a take-over, the store's rule) must not keep the sign-in leased
        // for its hours: the account keeps the copy it had and the lease is let go where this turn still holds it.
        await client.save(cli, name, back, { lease: s.lease }).catch(async e => {
            log(`[sign-ins] ${key}: the write-back was refused (${e.message}); the account keeps its copy`);
            await letGo();
        });
        return out;
    }
    /**
     * Whether this host has no turn open on the sign-in now; if one is open, waits for it to end, at most `ms`. False:
     * a turn still runs, and its CLI may be rewriting a credential file at any moment.
     */
    async function whenIdle(cli, name, ms) {
        const key = `${cli}/${name}`;
        const until = Date.now() + ms;
        for (;;) {
            const left = until - Date.now();
            if (open.has(key)) {
                if (left <= 0) return false;
                let timer;
                await Promise.race([open.get(key).done, new Promise(resolve => { timer = setTimeout(resolve, left); })]);
                clearTimeout(timer);
                continue;
            }
            // Another process of this computer (a terminal, a login) holds the sign-in's lock file.
            if (!(await signInLockHolder(userDir, cli, name))) return true;
            if (left <= 0) return false;
            await new Promise(resolve => setTimeout(resolve, Math.min(LOCK_POLL_MS, left)));
        }
    }
    return { begin, end, whenIdle };
}
