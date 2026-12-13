/**
 * The browsers a page adapter's read renders in (docs/scripts.md § approaches; `reader: "page"`, docs/sources.md):
 *
 *   chromeRender   a headless Chrome on this host (`--dump-dom`, the stores' `ctx.page` way, docs/stores.md § 2), in a
 *                  saved profile of this host's profile store (`<user dir>/browser-profiles/<profile>/`, a logged-in
 *                  state; docs/scripts.md § approaches) or a fresh one each call. One render at a time per
 *                  profile: Chrome locks a profile folder.
 *   adbChromeRender  the Chrome of an Android phone or VM over adb: `adb forward` to its DevTools socket
 *                  (`localabstract:chrome_devtools_remote`), a new tab at the page (`/json/new`), the DOM after
 *                  `waitMs` (`Runtime.evaluate` of `document.documentElement.outerHTML`), the tab closed, the forward
 *                  removed. A real browser on a real device, on its own network.
 *   cdpBrowse      a scrolled page (`scroll`) in the person's own Chrome on this host over DevTools, read only: the
 *                  Chrome the person started (`cdp`) or one started in a saved profile; open, read, scroll, close.
 *
 * Each returns render(page) → { url, status, html }. A profile holds a site's cookies: it is never listed, copied or
 * sent; only the rendered page leaves this host.
 */
import { spawn as spawnProcess } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runFile } from './drivers/exec.mjs';
import { MiniWebSocket } from './drivers/cdp-tab.mjs';
import { adbArgs } from '../../domain/world/protocols/android-adb.js';
import { checkHost } from '../../domain/world/protocols/cdp.js';
import { browseCall, guardCall } from '../../domain/world/protocols/read-only-browse.js';

/** The longest a render may take beyond its own wait. */
const RENDER_SLACK_MS = 30000;
export const PROFILE_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const profilesDir = userDir => path.join(userDir, 'browser-profiles');

/** Whether this host holds the named profile. */
export async function hasProfile(userDir, profile) {
    return PROFILE_NAME.test(profile ?? '') && access(path.join(profilesDir(userDir), profile)).then(() => true, () => false);
}

const locks = new Map();
/** Run `work` after the profile's earlier renders (a profile folder is one Chrome's at a time). */
function oneAtATime(key, work) {
    const run = (locks.get(key) ?? Promise.resolve()).then(work, work);
    locks.set(key, run.catch(() => undefined));
    return run;
}

/**
 * render(page) in a headless Chrome of this host. `profile` names a saved profile (it must exist); absent, each render
 * has a fresh profile that is removed after it.
 */
export function chromeRender({ userDir, profile = null, chrome = process.env.CHROME_PATH ?? 'google-chrome', spawn = spawnProcess } = {}) {
    return page => oneAtATime(profile ? `profile:${profile}` : `fresh:${Math.random()}`, async () => {
        const waitMs = page.waitMs ?? 15000;
        const dir = profile ? path.join(profilesDir(userDir), profile) : await mkdtemp(path.join(tmpdir(), 'source-page-'));
        try {
            const html = await new Promise((resolve, reject) => {
                const p = spawn(chrome, ['--headless=new', '--password-store=basic', '--disable-gpu', '--no-first-run', `--user-data-dir=${dir}`, `--virtual-time-budget=${waitMs}`, '--dump-dom', page.url], { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
                let out = '', err = '';
                const timer = setTimeout(() => { p.kill('SIGKILL'); reject(Error(`the browser gave no page in ${(waitMs + RENDER_SLACK_MS) / 1000} s`)); }, waitMs + RENDER_SLACK_MS);
                p.stdout.on('data', d => { out += d; });
                p.stderr.on('data', d => { err += d; });
                p.on('error', e => { clearTimeout(timer); reject(Error(`${chrome}: ${e.message}`)); });
                p.on('exit', code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(Error(`${chrome} exited ${code}: ${err.trim().slice(0, 200)}`)); });
            });
            return { url: page.url, status: 200, html };
        }
        finally {
            if (!profile) await rm(dir, { recursive: true, force: true }).catch(() => { });
        }
    });
}

/** One call over a DevTools page socket → its result. */
function cdpCall(ws, id, method, params) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`${method}: no answer`)), 15000);
        const onMessage = ev => {
            const m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
            if (m.id !== id) return;
            clearTimeout(timer);
            m.error ? reject(Error(`${method}: ${m.error.message}`)) : resolve(m.result);
        };
        ws.addEventListener('message', onMessage);
        ws.send(JSON.stringify({ id, method, params }));
    });
}

/**
 * render(page) in the Chrome of the Android device `serial` (a phone, or an Android VM as adb sees it). `adb` is spawned
 * with an argument list, never a shell (`run` stands in for it in a test).
 */
export function adbChromeRender({ serial, adb = 'adb', run = runFile, fetch = globalThis.fetch, WebSocket = MiniWebSocket, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    return page => oneAtATime(`adb:${serial}`, async () => {
        const { stdout } = await run(adb, adbArgs(serial, 'forward', 'tcp:0', 'localabstract:chrome_devtools_remote'));
        const port = Number(String(stdout).trim());
        if (!Number.isInteger(port) || port <= 0) throw Error(`adb forward gave no port (${String(stdout).trim().slice(0, 80)})`);
        const base = `http://127.0.0.1:${port}`;
        let tab = null, ws = null;
        try {
            const r = await fetch(`${base}/json/new?${encodeURIComponent(page.url)}`, { method: 'PUT' });
            if (!r.ok) throw Error(`the device's Chrome refused a new tab (HTTP ${r.status}): is Chrome open with USB debugging on?`);
            tab = await r.json();
            ws = new WebSocket(tab.webSocketDebuggerUrl);
            await new Promise((resolve, reject) => {
                ws.addEventListener('open', () => resolve());
                ws.addEventListener('error', e => reject(Error(`cannot attach to the device's tab: ${e?.message ?? 'WebSocket error'}`)));
            });
            await sleep(page.waitMs ?? 15000);
            const got = await cdpCall(ws, 1, 'Runtime.evaluate', { expression: 'document.documentElement.outerHTML', returnByValue: true });
            const html = got?.result?.value;
            if (typeof html !== 'string') throw Error('the device\'s tab gave no page');
            return { url: page.url, status: 200, html };
        }
        finally {
            try { ws?.close(); } catch { }
            if (tab?.id) await fetch(`${base}/json/close/${tab.id}`).catch(() => { });
            await run(adb, adbArgs(serial, 'forward', '--remove', `tcp:${port}`)).catch(() => { });
        }
    });
}

/**
 * One DevTools socket's calls: send(method, params, sessionId) → its result, every call through the read-only guard
 * first (`limits`: the page's address, the selector, the tab this browse opened). One listener answers every call.
 */
function guardedSocket(ws, limits, timeoutMs = 30000) {
    const waiting = new Map();
    let id = 0;
    ws.addEventListener('message', ev => {
        const m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
        const w = waiting.get(m.id);
        if (!w) return;
        waiting.delete(m.id);
        clearTimeout(w.timer);
        m.error ? w.reject(Error(`${w.method}: ${m.error.message}`)) : w.resolve(m.result);
    });
    return (method, params, sessionId) => {
        guardCall({ method, params }, limits);
        const n = ++id;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { waiting.delete(n); reject(Error(`${method}: no answer`)); }, timeoutMs);
            waiting.set(n, { method, resolve, reject, timer });
            ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
    };
}

/** The DevTools port a Chrome started on `dir` wrote (its DevToolsActivePort file), waited for up to 20 s. */
async function devtoolsPort(dir, { read, sleep }) {
    for (let waited = 0; waited < 20000; waited += 250) {
        const port = Number(String(await read(path.join(dir, 'DevToolsActivePort')).catch(() => '')).split('\n')[0]);
        if (Number.isInteger(port) && port > 0) return port;
        await sleep(250);
    }
    return null;
}

const escapeText = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * render(page, { enough }) of a scrolled page (`page.scroll`, docs/sources.md § page adapters) in a person's own
 * Chrome on this host, read only (docs/computer-use.md § read-only browsing). It attaches to the Chrome at `cdp` (an
 * http://127.0.0.1:<port> the person started with --remote-debugging-port), or starts Chrome in the saved profile
 * `profile` with a DevTools port of its own (headful when `headless` is false, so the person sees it read). Then one
 * new tab at the page; after `waitMs` it reads what `scroll.pick` selects, asks `enough(parts)`, turns the wheel, waits
 * `scroll.pauseMs` and reads again, until enough, `scroll.max` turns, or four turns that showed nothing new (the list's
 * end). The tab is closed and a Chrome it started is stopped.
 *
 * Every call passes the read-only guard before it is sent (../../domain/world/protocols/read-only-browse.js): open,
 * read, scroll and close only; a click, a key, typed text or a navigation is refused and never sent. `html` is the
 * page's title and address and the parts kept, each once, in the order first seen.
 */
export function cdpBrowse({ userDir, profile = null, cdp = null, headless = true, chrome = process.env.CHROME_PATH ?? 'google-chrome', spawn = spawnProcess, fetch = globalThis.fetch, WebSocket = MiniWebSocket, sleep = ms => new Promise(r => setTimeout(r, ms)), readFile: read = file => readFile(file, 'utf8') } = {}) {
    return (page, { enough } = {}) => oneAtATime(cdp ? `cdp:${cdp}` : `profile:${profile}`, async () => {
        const scroll = page.scroll ?? { pick: 'body', max: 0 };
        const limits = { url: page.url, pick: scroll.pick, targetId: null };
        let child = null, ws = null, send = null;
        try {
            let base;
            if (cdp) {
                const u = new URL(cdp);
                base = `http://${checkHost(u.hostname)}:${u.port || 80}`;
            }
            else {
                if (!profile) throw Error('a browse of a signed-in page runs in a saved profile of this host (profile)');
                const dir = path.join(profilesDir(userDir), profile);
                await rm(path.join(dir, 'DevToolsActivePort'), { force: true }).catch(() => { });
                child = spawn(chrome, [...(headless ? ['--headless=new', '--disable-gpu'] : []), '--no-first-run', '--no-default-browser-check', `--user-data-dir=${dir}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore', shell: false });
                const port = await devtoolsPort(dir, { read, sleep });
                if (!port) throw Error(`${chrome} opened no DevTools port in 20 s`);
                base = `http://127.0.0.1:${port}`;
            }
            const version = await (await fetch(`${base}/json/version`)).json();
            if (typeof version?.webSocketDebuggerUrl !== 'string') throw Error('the browser gave no DevTools socket');
            ws = new WebSocket(version.webSocketDebuggerUrl);
            await new Promise((resolve, reject) => {
                ws.addEventListener('open', () => resolve());
                ws.addEventListener('error', e => reject(Error(`cannot reach the browser's DevTools socket: ${e?.message ?? 'WebSocket error'}`)));
            });
            send = guardedSocket(ws, limits);
            const call = (c, sessionId) => send(c.method, c.params, sessionId);
            limits.targetId = (await call(browseCall('open', { url: page.url }))).targetId;
            const { sessionId } = await send('Target.attachToTarget', { targetId: limits.targetId, flatten: true });
            await sleep(page.waitMs ?? 8000);
            const kept = [], seen = new Set();
            let href = page.url, title = '', stale = 0;
            for (let turn = 0; ; turn++) {
                const got = await call(browseCall('read', { pick: scroll.pick }), sessionId);
                const read = JSON.parse(got?.result?.value ?? 'null');
                if (!read || !Array.isArray(read.parts)) throw Error('the tab gave no page');
                href = String(read.href ?? href);
                title = String(read.title ?? title);
                const before = kept.length;
                for (const part of read.parts) if (typeof part === 'string' && !seen.has(part)) { seen.add(part); kept.push(part); }
                stale = kept.length === before ? stale + 1 : 0;
                if (turn >= (scroll.max ?? 0) || stale >= 4 || (enough && enough(kept))) break;
                await call(browseCall('scroll', { deltaY: scroll.deltaY ?? 800 }), sessionId);
                await sleep(scroll.pauseMs ?? 1000);
            }
            return { url: page.url, status: 200, html: `<html><head><title>${escapeText(title)}</title></head><body data-href="${escapeText(href)}">\n${kept.join('\n')}\n</body></html>` };
        }
        finally {
            if (send && limits.targetId) await send('Target.closeTarget', { targetId: limits.targetId }).catch(() => { });
            try { ws?.close(); } catch { }
            child?.kill('SIGTERM');
        }
    });
}
