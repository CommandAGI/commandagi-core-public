/**
 * Helpers for verifying the packaged desktop app on a headless Linux machine: a throwaway HOME, an Xvfb display, the app
 * launched with a DevTools port it writes itself, and a tiny DevTools client (Node's global WebSocket, no dependencies).
 * Used by verify-updater.mjs and verify-deeplinks.mjs; it starts only processes it can name and stops only those.
 *
 *   const s = await session({ label: 'updater' });      // { home, env, display, dir } — a throwaway world
 *   const app = await launch(s, [exe, ...args]);         // { child, log(), page(), stop() }
 *   const cdp = await app.page();                        // { eval(js), screenshotTo(file) , close() }
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { openSync, existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function until(fn, { timeout = 30000, every = 250, what = 'condition' } = {}) {
    const end = Date.now() + timeout;
    let last;
    for (;;) {
        try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
        if (Date.now() > end) throw Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ''}`);
        await sleep(every);
    }
}

/** A free X display number: the first :N with no socket. */
function freeDisplay() {
    for (let n = 90; n < 200; n++) if (!existsSync(`/tmp/.X11-unix/X${n}`) && !existsSync(`/tmp/.X${n}-lock`)) return n;
    throw Error('no free X display');
}

/**
 * A throwaway HOME and Xvfb. `stop()` ends the Xvfb this started. COMMANDAGI_TEST_DISPLAY=:N runs on an Xvfb the caller
 * started instead (never a person's display), and COMMANDAGI_TEST_BUS=<address> gives the app that private session bus
 * (a tray host, no service activation); without it the app gets no session bus address at all.
 */
export async function session({ label = 'app', base = tmpdir() } = {}) {
    const dir = await mkdtemp(path.join(base, `commandagi-${label}-`));
    const home = path.join(dir, 'home');
    for (const d of ['home/.config', 'home/.cache', 'home/.local/share']) await mkdir(path.join(dir, d), { recursive: true });
    const given = process.env.COMMANDAGI_TEST_DISPLAY;
    const n = given ? Number(given.replace(/^:/, '')) : freeDisplay(), display = `:${n}`;
    const xvfb = given ? null : spawn('Xvfb', [display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    await until(() => existsSync(`/tmp/.X11-unix/X${n}`), { what: 'Xvfb' });
    const env = {
        ...(process.env.COMMANDAGI_TEST_BUS ? { DBUS_SESSION_BUS_ADDRESS: process.env.COMMANDAGI_TEST_BUS } : {}),
        PATH: process.env.PATH, LANG: 'C.UTF-8', DISPLAY: display, HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_DATA_HOME: path.join(home, '.local/share')
    };
    return { dir, home, env, display, xvfb, stop() { try { xvfb?.kill('SIGTERM'); } catch { /* already gone */ } } };
}

/** Every DevToolsActivePort under the session's config dir, newest first: [{ port, file, mtime }]. */
export async function devtoolsPorts(s) {
    const found = [];
    const walk = async d => {
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
            const p = path.join(d, e.name);
            if (e.isDirectory() && e.name !== 'node_modules') await walk(p);
            else if (e.name === 'DevToolsActivePort') {
                const [port] = (await readFile(p, 'utf8')).split('\n');
                found.push({ port: Number(port), file: p, mtime: (await stat(p)).mtimeMs });
            }
        }
    };
    await walk(path.join(s.home, '.config'));
    return found.sort((a, b) => b.mtime - a.mtime);
}

/** Minimal DevTools client for one page target. */
export async function connect(port) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const t = targets.find(x => x.type === 'page' && /^http:\/\/127\.0\.0\.1/.test(x.url)) ?? targets.find(x => x.type === 'page');
    if (!t) throw Error('no page target yet');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(Error('devtools socket failed')); });
    let id = 0;
    const pending = new Map();
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.error ? rej(Error(d.error.message)) : res(d.result); } };
    const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
    return {
        url: t.url, title: t.title,
        /** A DevTools method on this page (Input.*, Page.*, Accessibility.*): the journey's own input and inspection. */
        send,
        /** Evaluate in the page (awaits promises) and return the JSON value. */
        async eval(expression) {
            // A page that is still navigating has no execution context yet: wait for it (bounded), nothing else is retried.
            let r;
            for (let i = 0; ; i++) {
                try { r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); break; }
                catch (e) { if (!/execution context/.test(e.message) || i >= 60) throw e; await sleep(500); }
            }
            if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
            return r.result.value;
        },
        async screenshotTo(file) { const r = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(file, Buffer.from(r.data, 'base64')); return file; },
        close() { try { ws.close(); } catch { /* closed */ } }
    };
}

/**
 * Start `argv` in the session. `page()` waits for the newest DevTools port newer than this launch and connects.
 * These flags reach only the process this starts: the copy electron-updater relaunches after an install gets no arguments,
 * and an AppImage's FUSE mount cannot carry the root-owned setuid helper Chromium then needs, so on a host that also
 * restricts unprivileged user namespaces (Ubuntu 24.04's AppArmor default) that copy aborts before its page loads.
 */
export const APP_FLAGS = ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=0'];
export async function launch(s, argv, { extraEnv = {} } = {}) {
    const started = Date.now();
    const logFile = path.join(s.dir, `app-${started}.log`);
    const fd = openSync(logFile, 'a');
    const child = spawn(argv[0], argv.slice(1), { env: { ...s.env, ...extraEnv }, stdio: ['ignore', fd, fd], detached: false });
    return {
        child, logFile, started,
        async log() { return readFile(logFile, 'utf8').catch(() => ''); },
        async page({ timeout = 60000, after = started - 1000 } = {}) {
            return until(async () => {
                const p = (await devtoolsPorts(s)).find(x => x.mtime >= after);
                return p ? await connect(p.port) : null;
            }, { timeout, what: 'the app window over DevTools' });
        },
        stop() { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    };
}

/** TCP ports on 127.0.0.1 that this session's processes listen on (the local host's HTTP port among them). */
export function listeningPorts(s) {
    const mine = new Set(sessionPids(s)), out = [];
    let text = '';
    try { text = execFileSync('ss', ['-ltnpH'], { encoding: 'utf8' }); } catch { return out; }
    for (const line of text.split('\n')) {
        const m = /127\.0\.0\.1:(\d+)\s/.exec(line);
        if (m && [...line.matchAll(/pid=(\d+)/g)].some(x => mine.has(Number(x[1])))) out.push(Number(m[1]));
    }
    return [...new Set(out)];
}

/**
 * PIDs of the processes this session started. The AppImage runtime processes keep this session's HOME in their environment;
 * Electron rewrites its own environment area (so /proc/<pid>/environ of `commandagi` is empty), so its main process is found
 * as the parent of the helper processes, whose command lines carry --user-data-dir=<this session's HOME>/….
 */
export function sessionPids(s) {
    const mark = `HOME=${s.home}\0`, out = new Set();
    for (const p of readdirSync('/proc')) {
        if (!/^\d+$/.test(p) || Number(p) === process.pid) continue;
        try {
            if (readFileSync(`/proc/${p}/environ`, 'latin1').includes(mark)) out.add(Number(p));
            else {
                const cmd = readFileSync(`/proc/${p}/cmdline`, 'latin1');
                if (cmd.includes(`--user-data-dir=${s.home}`)) {
                    // Up the chain while the parent is the same program: helper → zygote → main (not the systemd that adopted main).
                    const exe = readlinkSync(`/proc/${p}/exe`);
                    for (let q = Number(p); q > 1 && !out.has(q);) {
                        out.add(q);
                        const parent = Number(/^\d+ \(.*\) \S (\d+)/.exec(readFileSync(`/proc/${q}/stat`, 'utf8'))?.[1]);
                        if (!(parent > 1) || readlinkSync(`/proc/${parent}/exe`) !== exe) break;
                        q = parent;
                    }
                }
            }
        } catch { /* not ours to read, or gone */ }
    }
    return [...out];
}
