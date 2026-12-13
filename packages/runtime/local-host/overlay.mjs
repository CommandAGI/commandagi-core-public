/**
 * The screen overlay of this computer (docs/computer-use.md § the overlay): what an agent draws on the person's screen
 * — a highlight on the target, a label, an arrow, "what I am about to click". The drawing is code (an op graph of a
 * `<drawing>`); packages/domain/world/protocols/drawing-overlay.js makes it an SVG, and this module shows that SVG in a
 * transparent, click-through, always-on-top window on every script. Off by default: settings.json `computer.overlay`
 * turns it on for this host, and a run's open config `overlay` turns it on or off for that run.
 *
 * Where it is shown, per OS:
 *   - the desktop app: its own overlay windows (the embedder hands `show`; deployments/clients/electron-desktop-app)
 *   - Linux (X11): overlay/linux.py, GTK and librsvg (python3-gi, gir1.2-rsvg-2.0); with no compositor its windows
 *     are cut to the drawn pixels, so the overlay works on a plain X server too
 *   - macOS: overlay/macos.swift (the Swift toolchain), a WKWebView per screen
 *   - Windows: overlay/windows.ps1, WebView2 per screen
 * A helper that is missing or crashes is reported, and every later show fails with that reason: an agent is never told
 * a drawing is on the screen when it is not. A show resolves once the helper says every window shows it.
 */
import { spawn as spawnChild } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('./overlay/', import.meta.url));
const SHOW_TIMEOUT_MS = 5000;

/** How to run this platform's helper: { file, args } or null. */
export function helperCommand(platform = process.platform, dir = HERE) {
    if (platform === 'linux')
        return { file: 'python3', args: [`${dir}linux.py`] };
    if (platform === 'darwin')
        return { file: 'swift', args: [`${dir}macos.swift`, `${dir}page.html`] };
    if (platform === 'win32')
        return { file: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${dir}windows.ps1`, `${dir}page.html`] };
    return null;
}

/**
 * → { show({ svg, region, ttlMs? }), clear(), close(), status() }. `embedder` (the desktop app) is
 * { show({ svg, x, y, w, h } | { clear: true }) → Promise<boolean> }; without one the platform helper runs.
 */
export function createOverlay({ platform = process.platform, env = process.env, embedder = null, spawn = spawnChild, log = () => { } } = {}) {
    let proc = null, failure = null, seq = 0, ready = null, ttl = null;
    const waiting = new Map();
    let buffer = '';
    function start() {
        if (failure)
            throw Error(failure);
        if (proc)
            return ready;
        const cmd = helperCommand(platform);
        if (!cmd) {
            failure = `no screen overlay for ${platform}`;
            throw Error(failure);
        }
        let stderr = '';
        proc = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true });
        ready = new Promise((resolve, reject) => {
            proc.stdout.on('data', chunk => {
                buffer += chunk.toString('utf8');
                let nl;
                while ((nl = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, nl).trim();
                    buffer = buffer.slice(nl + 1);
                    let msg;
                    try {
                        msg = JSON.parse(line);
                    }
                    catch {
                        continue;
                    }
                    if (msg.ready) {
                        log(`overlay: ${msg.monitors} window(s)${msg.composited === false ? ', no compositor: windows cut to the drawing' : ''}`);
                        resolve();
                    }
                    else if (waiting.has(msg.seq)) {
                        waiting.get(msg.seq)(msg);
                        waiting.delete(msg.seq);
                    }
                }
            });
            proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
            const mine = proc;
            const end = why => {
                // A helper this module closed ends quietly; the next show starts another.
                if (mine.closed) {
                    if (proc === mine)
                        proc = null;
                    return reject(Error('the overlay closed'));
                }
                failure = why;
                proc = null;
                reject(Error(why));
                for (const [, done] of waiting)
                    done({ ok: false, error: why });
                waiting.clear();
            };
            proc.on('error', e => end(`the screen overlay helper (${cmd.file}) did not start: ${e.message}`));
            proc.on('exit', (code, signal) => end(`the screen overlay helper (${cmd.file}) exited ${code ?? signal}${stderr ? `: ${stderr.trim().split('\n').slice(-2).join(' ')}` : ''}`));
        });
        ready.catch(() => { });
        return ready;
    }
    async function send(payload) {
        if (embedder) {
            if (!(await embedder.show(payload)))
                throw Error('the desktop app did not show the overlay');
            return;
        }
        await start();
        const n = ++seq;
        const answer = await new Promise(resolve => {
            waiting.set(n, resolve);
            proc.stdin.write(JSON.stringify({ seq: n, ...payload }) + '\n');
            setTimeout(() => { if (waiting.delete(n))
                resolve({ ok: false, error: `no answer from the overlay helper in ${SHOW_TIMEOUT_MS / 1000} s` }); }, SHOW_TIMEOUT_MS).unref?.();
        });
        if (!answer.ok)
            throw Error(answer.error ?? 'the overlay helper did not show the drawing');
    }
    return {
        /** Show `svg` over `region` (the input tool's units: the screen); clears itself after `ttlMs`. */
        async show({ svg, region, ttlMs }) {
            clearTimeout(ttl);
            await send({ svg, x: region.x, y: region.y, w: region.width, h: region.height });
            if (ttlMs) {
                ttl = setTimeout(() => void send({ clear: true }).catch(() => { }), ttlMs);
                ttl.unref?.();
            }
        },
        async clear() {
            clearTimeout(ttl);
            if (embedder || proc)
                await send({ clear: true });
        },
        status: () => failure ? { state: 'unavailable', reason: failure } : { state: proc || embedder ? 'running' : 'idle' },
        close() {
            clearTimeout(ttl);
            if (proc) {
                proc.closed = true;
                try {
                    proc.stdin.end();
                    proc.kill();
                }
                catch { }
            }
            proc = null;
        }
    };
}
