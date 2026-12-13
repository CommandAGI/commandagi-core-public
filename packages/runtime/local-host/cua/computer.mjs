/**
 * The computer a harness drives in the computer-use bake-off (README.md here): the one computer driver
 * (drivers/computer.mjs) on a private Xvfb, never a person's display. Every action goes through the driver's session:
 * its arming gate, record-before-send and stale-frame rules. This file adds only what the contract asks on top:
 * observe() (the driver's accessibility elements, then OCR of the frame), a Chrome tab over CDP, and a shell.
 *
 *   const desk = await startDesktop();                  // Xvfb + a private session bus with AT-SPI
 *   const chrome = await startChrome(desk.env, url);    // when the task has a web page
 *   const computer = await openComputer({ env: desk.env, chrome, shell: { cwd } });
 *   … harness.run({ computer, … }) …
 *   await computer.close(); await chrome?.close(); await desk.close();
 */
import { spawn, execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createComputer } from '../drivers/computer.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** The driver paces input: at most one action per 30 ms. */
const INPUT_GAP_MS = 40;
/**
 * How long a start waits for Chrome's DevTools port and for a page's first load. A loaded machine — the eval shares
 * its cores with other work — takes longer than a quiet one, and a wait cut short is a run that never happened,
 * counted as the harness's miss. Only a start that never comes spends the whole wait.
 */
const START_WAIT_MS = 60000;
const has = (tool) => { try { execFileSync('sh', ['-c', `command -v ${tool}`], { stdio: 'ignore' }); return true; } catch { return false; } };

/**
 * Start Xvfb (`size` like 1920x1080x24) → { display, env, proc, close() }. `-displayfd` picks a free display. A
 * start that does not answer is killed and tried again: on a machine shared with other work a real start can miss
 * its wait, and that is not a result about a harness (the eval counts a task whose display never came as that task's
 * failed run).
 */
export async function startXvfb({ size = '1920x1080x24', attempts = 3 } = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await startOneXvfb(size);
        }
        catch (e) {
            if (attempt >= attempts)
                throw e;
        }
    }
}

async function startOneXvfb(size) {
    const proc = spawn('Xvfb', ['-displayfd', '1', '-screen', '0', size, '-nolisten', 'tcp', '-noreset'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const n = await new Promise((resolve, reject) => {
        let out = '';
        // A server that never answers is killed here: a start that fails must not leave one holding a display. The cap
        // bounds a hang, so it is a minute: an X server took more than 10 s to come up on a machine at load 50, and
        // that is a loaded machine, not a broken one.
        const timer = setTimeout(() => { proc.kill(); reject(Error('Xvfb did not start in 60 s')); }, 60000);
        proc.stdout.on('data', (d) => { out += d; if (out.includes('\n')) { clearTimeout(timer); resolve(out.trim()); } });
        proc.on('exit', (code) => { clearTimeout(timer); reject(Error(`Xvfb exited ${code}`)); });
    });
    const display = `:${n}`;
    // A plain Xvfb has no accessibility bus, so a GTK app started on it must not reach the person's own session: the
    // address names nothing, and startDesktop (or a test's own bus) replaces it.
    const env = { ...process.env, DISPLAY: display, XDG_SESSION_TYPE: 'x11', GTK_MODULES: undefined, NO_AT_BRIDGE: '1', AT_SPI_BUS_ADDRESS: `unix:path=/tmp/commandagi-xvfb-${process.pid}-${n}-no-a11y` };
    delete env.WAYLAND_DISPLAY;
    return { display, env, proc, close: () => stopProc(proc) };
}

/**
 * Stop a child: SIGTERM, then SIGKILL after `graceMs`. A process the kernel will not take input for (a loaded
 * machine, an X server waiting on a socket) never exits, and a close that waits on it hangs the caller forever.
 */
const stopProc = (proc, graceMs = 5000) => new Promise((r) => {
    if (!proc || proc.exitCode !== null || proc.signalCode) return r();
    const timer = setTimeout(() => { proc.kill('SIGKILL'); r(); }, graceMs);
    proc.once('exit', () => { clearTimeout(timer); r(); });
    proc.kill();
});

/**
 * A private desktop: Xvfb and, when dbus-daemon is here, a private session bus, so the GTK apps and Chrome publish
 * their accessibility tree to it (GTK_MODULES) and the driver's helper reads it there, not the person's session. It has
 * no window manager: the input tests address a bare window where they put it (2026-10-28: a manager started here,
 * openbox on the gate machine, failed every router and drag test there). The eval's KiCad task starts its own.
 * → { display, env, a11y: true | why not, close() }
 */
export async function startDesktop({ size } = {}) {
    const x = await startXvfb({ size });
    const env = { ...x.env };
    let bus = null, a11yProc = null, a11y = true, busDir = null;
    const launcher = ['/usr/libexec/at-spi-bus-launcher', '/usr/lib/at-spi2-core/at-spi-bus-launcher'].find((f) => { try { execFileSync('test', ['-x', f]); return true; } catch { return false; } });
    if (!has('dbus-daemon'))
        a11y = 'dbus-daemon is not installed';
    else if (!launcher)
        a11y = 'at-spi2-core is not installed (its bus launcher is missing)';
    else {
        // A bus that starts nothing on demand: with the session's own services (portals, keyrings …) a GTK 4 app such
        // as zenity waits ~25 s for each one that cannot start here before it shows its window. The accessibility bus
        // is not started on demand either: the launcher below is the only one. With a service file for it, the first
        // GetAddress, asked before that launcher owned org.a11y.Bus, started a second launcher from this bus's own
        // environment. Under load the second one won the name; its registry never came up, every app waited 120 s for
        // it, and it outlived the desktop (2026-10-26 gate; reproduced here in 2 of 48 desktops started 8 at a time).
        busDir = await mkdtemp(path.join(os.tmpdir(), 'cua-bus-'));
        await mkdir(path.join(busDir, 'services'));
        await writeFile(path.join(busDir, 'bus.conf'), `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=${busDir}</listen><auth>EXTERNAL</auth><servicedir>${path.join(busDir, 'services')}</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
        // Its own XDG_RUNTIME_DIR: the accessibility bus launcher puts its socket in $XDG_RUNTIME_DIR/at-spi, so the
        // person's own bus (bus_1 under the session's runtime dir) is neither reused nor read, and this desktop's
        // apps never publish there. Leaving the person's runtime dir here would unlink their live bus socket.
        env.XDG_RUNTIME_DIR = busDir;
        // The environment is final before the first process that passes it on starts.
        env.GTK_MODULES = 'gail:atk-bridge';
        delete env.NO_AT_BRIDGE;
        delete env.AT_SPI_BUS_ADDRESS;
        delete env.DBUS_SESSION_BUS_ADDRESS;
        bus = spawn('dbus-daemon', [`--config-file=${path.join(busDir, 'bus.conf')}`, '--print-address=1', '--nofork'], { stdio: ['ignore', 'pipe', 'ignore'], env });
        const address = await new Promise((resolve, reject) => {
            let out = '';
            bus.stdout.on('data', (d) => { out += d; if (out.includes('\n')) resolve(out.split('\n')[0].trim()); });
            setTimeout(() => reject(Error('dbus-daemon printed no address in 20 s')), 20000).unref();
        }).catch((e) => { a11y = `the desktop's session bus did not start: ${e.message}`; return null; });
        // A desktop without a bus still has its X server and its pixels; the accessibility tree is what is missing.
        if (!address) {
            await stopProc(bus).catch(() => { });
            bus = null;
            await rm(busDir, { recursive: true, force: true }).catch(() => { });
            busDir = null;
            return { display: x.display, env: { ...x.env }, a11y, close: async () => { await x.close(); } };
        }
        env.DBUS_SESSION_BUS_ADDRESS = address;
        // Start the accessibility bus now, once, and name it to every app and helper (busAddress waits for it to own
        // its name).
        a11yProc = spawn(launcher, ['--launch-immediately'], { env: { ...env }, stdio: 'ignore' });
        const a11yAddress = await busAddress(address, a11yProc);
        if (a11yAddress) {
            env.AT_SPI_BUS_ADDRESS = a11yAddress;
            // Start the registry now, before any app: D-Bus starts it on demand, and on a loaded machine that
            // activation waited tens of seconds. The first app's registration queued behind it, so a reader gave up
            // with "the target did not register on its private accessibility bus" (measured: 17-34 s, against 0.5 s
            // with the registry up).
            await startRegistry(a11yAddress);
        }
        else
            a11y = 'the accessibility bus did not answer';
    }
    return { display: x.display, env, a11y, close: async () => { await stopProc(a11yProc); await stopProc(bus); await x.close(); if (busDir) await rm(busDir, { recursive: true, force: true }).catch(() => { }); } };
}

/**
 * Start the accessibility registry on a private bus, so the first app that joins does not wait for its activation.
 * `--print-reply` is what waits for the answer: without it the call returns before the registry owns its name.
 */
async function startRegistry(address) {
    if (!has('dbus-send'))
        return;
    await new Promise((resolve) => execFile('dbus-send', ['--bus=' + address, '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.StartServiceByName', 'string:org.a11y.atspi.Registry', 'uint32:0'], { timeout: 10000 }, () => resolve()));
}

/**
 * The address org.a11y.Bus answers on a session bus once `launcher` owns that name, or null when the launcher exits or
 * 30 s pass (nothing on the bus starts it on demand, so until it owns the name each call is refused at once). The
 * wait is generous on purpose: a bus that does not answer leaves every observation without a tree, which a harness
 * reads as a screen with no controls, so a loaded machine must not turn a readable screen into a blind one.
 */
async function busAddress(session, launcher) {
    if (!has('dbus-send'))
        return null;
    for (const until = Date.now() + 30000; Date.now() < until && launcher.exitCode === null && !launcher.signalCode;) {
        const out = await new Promise((resolve) => execFile('dbus-send', ['--session', '--print-reply', '--dest=org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus.GetAddress'], { env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: session }, timeout: 3000, encoding: 'utf8' }, (err, stdout) => resolve(err ? '' : stdout)));
        const found = /string "([^"]+)"/.exec(out);
        if (found)
            return found[1];
        await pause(200);
    }
    return null;
}

const freePort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
});

/**
 * Google Chrome (or Chromium) on the private display with a DevTools port and its accessibility tree on, opened at
 * `url`, its window filling the screen. → { port, close() }
 *
 * `CHROME_PATH` names the binary, as it does in the browser journeys: a host's own Chromium may be a snap, whose
 * confinement keeps the DevTools port closed even with `--no-sandbox`. `--no-sandbox` is what lets the page tasks run
 * where Chromium's sandbox has no unprivileged user namespaces (a restricted container); the profile here is a
 * throwaway directory and the display is private to the run, so no person's browser state or session is under the
 * sandbox.
 *
 * `args`: more switches. A realtime task plays a song, whose transport is an AudioContext's clock: Chrome starts that
 * context suspended until the page has a user gesture, so a harness whose own input is the gesture's simulation (a
 * scheduled key) passes `--autoplay-policy=no-user-gesture-required`. The clock then runs, and the app's recording is
 * the verdict.
 */
export async function startChrome(env, url, { width = 1920, height = 1080, args = [] } = {}) {
    // Chrome on Linux joins the accessibility bus only when the session asks for it (a desktop sets QT_ACCESSIBILITY):
    // a clean environment (a gate job) left the page's elements out of the tree, so an agent could not name them.
    env = { ...env, ACCESSIBILITY_ENABLED: '1', QT_ACCESSIBILITY: '1' };
    const bin = process.env.CHROME_PATH || ['google-chrome', 'chromium', 'chromium-browser'].find(has);
    if (!bin)
        throw Error('no Chrome or Chromium is installed');
    const port = await freePort(), profile = await mkdtemp(path.join(os.tmpdir(), 'cua-chrome-'));
    const proc = spawn(bin, ['--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', '--password-store=basic', '--disable-features=Translate,OptimizationHints,MediaRouter', '--force-renderer-accessibility', '--window-position=0,0', `--window-size=${width},${height}`, '--test-type', ...args, url], { env, stdio: 'ignore' });
    const t0 = Date.now();
    let exited = null;
    proc.once('exit', (code, signal) => { exited = signal ?? code; });
    // The wait is for the DevTools port to list a page, whatever that page shows yet: a tab still on about:blank is sent
    // to `url` below, as a tab that never reached it already was. A wait for `url` itself named every failure "did not
    // open its DevTools port" (the gate, 2026-11-03), a browser that was up and a port that never opened alike. A
    // browser that exited is said at once, with how it exited, not after the whole wait.
    let listed = null;
    for (;;) {
        if (exited !== null)
            throw Error(`${bin} exited (${exited}) before its DevTools port listed a page`);
        try {
            listed = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })).json();
            if (listed.some((t) => t.type === 'page'))
                break;
        }
        catch { /* not up yet */ }
        if (Date.now() - t0 > START_WAIT_MS) {
            proc.kill();
            throw Error(listed ? `${bin} opened its DevTools port and listed no page in ${START_WAIT_MS / 1000} s` : `${bin} did not open its DevTools port in ${START_WAIT_MS / 1000} s (a snap Chromium does not; CHROME_PATH names another browser)`);
        }
        await pause(200);
    }
    // A tab the browser listed is not a page it committed: Chrome 156 here lists `url` and leaves the tab's own
    // document on about:blank, so every task that needs a page waits out its deadline and fails. A tab that has not
    // reached the page is sent there over its own socket.
    const first = await cdpPage(port, { url }).catch(() => null);
    if (first) {
        const href = await first.evaluate('location.href').catch(() => '');
        if (!href.startsWith(url))
            await first.send('Page.navigate', { url }).catch(() => { });
        first.close();
    }
    await pause(800); // the first paint
    return { port, proc, close: async () => { await stopProc(proc); await rm(profile, { recursive: true, force: true }).catch(() => { }); } };
}

/** One DevTools page connection: send(method, params) → result. Node's own WebSocket (Node ≥ 22). */
export async function cdpPage(port, { ms = 20000, url = null } = {}) {
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })).json();
    // The tab at `url` when one is listed, else the first page.
    const tab = (url && tabs.find((t) => t.type === 'page' && t.url.startsWith(url))) ?? tabs.find((t) => t.type === 'page');
    if (!tab)
        throw Error('Chrome has no page tab');
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`the DevTools socket did not open in ${ms} ms`)), ms);
        ws.onopen = () => { clearTimeout(timer); resolve(); };
        ws.onerror = () => { clearTimeout(timer); reject(Error('the DevTools socket did not open')); };
    });
    let id = 0;
    const waiting = new Map(), events = [];
    // A browser that dies with a call in flight closes the socket and never answers the call. Without this, that
    // promise never settles and the eval's task waits forever (seen 2026-10-26: `pick`'s page went away mid-run and
    // the batch stopped for 17 minutes). An unanswered call is an error the task can report, not a wait.
    const failAll = (why) => { for (const { reject } of waiting.values()) reject(Error(why)); waiting.clear(); };
    ws.onclose = () => failAll('the page\'s DevTools connection closed');
    ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && waiting.has(msg.id)) {
            const { resolve, reject, timer } = waiting.get(msg.id);
            clearTimeout(timer);
            waiting.delete(msg.id);
            msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
        }
        else if (msg.method)
            events.push(msg);
    };
    const send = (method, params = {}, { timeoutMs = ms } = {}) => new Promise((resolve, reject) => {
        const n = ++id;
        const timer = setTimeout(() => { waiting.delete(n); reject(Error(`the page did not answer ${method} in ${timeoutMs} ms`)); }, timeoutMs);
        waiting.set(n, { resolve, reject, timer });
        try { ws.send(JSON.stringify({ id: n, method, params })); }
        catch (e) { clearTimeout(timer); waiting.delete(n); reject(e); }
    });
    const evaluate = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails)
            throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    return { send, evaluate, events, close: () => ws.close() };
}

/**
 * Wait until the page has opened `url` and loaded it. Chrome opens its first tab before the navigation and finishes
 * it a moment later — seconds on a loaded machine — so a harness that acts on the first frame would act on a blank
 * page. An error here names the page and what the tab showed.
 */
export async function pageOpened(page, url, { ms = START_WAIT_MS } = {}) {
    const t0 = Date.now();
    for (;;) {
        const href = await page.evaluate('location.href').catch(() => '');
        if (href.startsWith(url) && await page.evaluate('document.readyState').catch(() => '') === 'complete')
            return;
        if (Date.now() - t0 > ms)
            throw Error(`the page ${url} did not open in ${ms} ms (the tab shows ${href || 'nothing'})`);
        await pause(200);
    }
}

/**
 * The browser of the contract over CDP. It acts in the page, not through the driver's input: each call is logged
 * (`log`) before it is sent, as the driver records its own.
 */
async function browserOf(port, log) {
    const page = await cdpPage(port);
    const q = (s) => JSON.stringify(String(s));
    return {
        url: () => page.evaluate('location.href'),
        async goto(u) {
            log({ kind: 'browser', verb: 'goto', url: u });
            await page.send('Page.navigate', { url: u });
            for (let i = 0; i < 50; i++) {
                await pause(100);
                if (await page.evaluate('document.readyState').catch(() => '') === 'complete')
                    break;
            }
            return { url: await page.evaluate('location.href') };
        },
        // Form properties change without changing their authored HTML attributes. Snapshot the state we verify.
        dom: () => page.evaluate(`(() => {
            const copy = document.documentElement.cloneNode(true);
            const live = document.querySelectorAll('input, textarea, select');
            const fields = copy.querySelectorAll('input, textarea, select');
            live.forEach((el, i) => {
                fields[i].setAttribute('value', el.value);
                if ('checked' in el) fields[i].toggleAttribute('checked', el.checked);
            });
            return copy.outerHTML;
        })()`),
        /**
         * Each selector's box on the screen ([x, y, w, h] px) and the screen it is on, read in the page, where the
         * window knows where its viewport sits. The caller scales these to its frame's pixels, as `toFrame` does.
         */
        async boxes(selectors) {
            const list = JSON.stringify(Array.isArray(selectors) ? selectors : [selectors]);
            return page.evaluate(`(() => { const boxes = {}; const left = window.screenX, top = window.screenY + (window.outerHeight - window.innerHeight); for (const s of ${list}) { const el = document.querySelector(s); if (!el) continue; const r = el.getBoundingClientRect(); boxes[s] = [left + r.x, top + r.y, r.width, r.height]; } return { screen: [window.screen.width, window.screen.height], boxes }; })()`);
        },
        async scroll(selector) {
            log({ kind: 'browser', verb: 'scroll', selector });
            return page.evaluate(`(() => { const el = document.querySelector(${q(selector)}); if (!el) throw Error('no element matches ' + ${q(selector)}); el.scrollIntoView({ block: 'center' }); return true; })()`);
        },
        async click(selector) {
            log({ kind: 'browser', verb: 'click', selector });
            return page.evaluate(`(() => { const el = document.querySelector(${q(selector)}); if (!el) throw Error('no element matches ' + ${q(selector)}); el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
        },
        async fill(selector, text) {
            log({ kind: 'browser', verb: 'fill', selector, chars: String(text).length });
            return page.evaluate(`(() => { const el = document.querySelector(${q(selector)}); if (!el) throw Error('no element matches ' + ${q(selector)}); el.focus(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${q(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        },
        close: () => page.close()
    };
}

/** The OCR of a frame, when tesseract is installed: `tsv` words with boxes in frame pixels. */
const OCR = has('tesseract') ? 'tesseract' : null;
export const ocrProblem = OCR ? null : 'tesseract is not installed: observe() falls back to no text when the accessibility tree is empty';
function ocr(pngBase64) {
    return new Promise((resolve) => {
        const p = execFile('tesseract', ['stdin', 'stdout', 'tsv'], { maxBuffer: 1 << 24, encoding: 'utf8' }, (err, out) => {
            if (err)
                return resolve({ items: [], text: '' });
            const items = [];
            for (const line of out.split('\n').slice(1)) {
                const c = line.split('\t');
                if (c.length < 12 || !c[11]?.trim() || Number(c[10]) < 40)
                    continue;
                items.push({ id: `w-${items.length + 1}`, role: 'text', name: c[11].trim(), box: [Number(c[6]), Number(c[7]), Number(c[8]), Number(c[9])] });
            }
            resolve({ items, text: items.map((i) => i.name).join(' ') });
        });
        p.stdin.end(Buffer.from(pngBase64, 'base64'));
    });
}

/**
 * The driver's elements as the items a harness reads: the same facts in the harness's names, `box` in frame pixels.
 * `focused` is carried because it is the one fact an agent cannot read off a screen: where typing goes. `disabled`,
 * `hidden` and `checked` are the platform's own states of the control, which a screenshot cannot show either.
 * `coveredBy` names the window in front of an element a window is laid over: a click there reaches that window instead.
 */
export const itemsOf = (elements = []) => elements.map((e) => ({ id: e.id, role: e.role, name: e.name, ...(e.value ? { value: e.value } : {}), actions: e.actions, ...(e.rect ? { box: [e.rect.x, e.rect.y, e.rect.width, e.rect.height] } : {}), ...(e.app ? { app: e.app } : {}), ...(e.focused ? { focused: true } : {}), ...(e.disabled ? { disabled: true } : {}), ...(e.hidden ? { hidden: true } : {}), ...(e.checked !== undefined ? { checked: e.checked } : {}), ...(e.coveredBy ? { coveredBy: e.coveredBy } : {}) }));

/**
 * The contract's computer over one driver session on `env`'s display. `chrome`: what startChrome answered, for a web
 * task; `shell`: { cwd } when the task offers a terminal. `log(event)`: the runner's line log.
 */
/**
 * `session` is another computer-use driver's open session (a simulated computer: drivers/computaco.mjs) on the
 * unit `unitKey`; without one, the computer driver on the private desktop `env`.
 */
export async function openComputer({ env, session = null, unitKey = 'eval#desk', chrome = null, shell = null, log = () => { }, onRecord = () => { }, by = 'eval:harness' }) {
    const s = session ?? await createComputer({ env }).open({ channel: { id: 'computer' }, unit: { key: unitKey, uid: 'desk' }, onRecord });
    await s.send({ verb: 'arm', confirmed: true, confirmedUnitKey: unitKey, by });
    const browser = chrome ? await browserOf(chrome.port, log) : null;
    let lastInput = 0;
    const counts = { screenshots: 0, actions: 0, observes: 0 };
    async function one(action) {
        if (action.verb !== 'wait') {
            const wait = INPUT_GAP_MS - (Date.now() - lastInput);
            if (wait > 0)
                await pause(wait);
        }
        try {
            return await s.send(action);
        }
        finally {
            lastInput = Date.now();
            counts.actions++;
        }
    }
    const computer = {
        counts,
        session: s,
        async screenshot() {
            counts.screenshots++;
            const r = await s.send({ verb: 'screenshot' });
            // A screenshot verb answers with the frame it took; an answer without one is named here, so a harness
            // reads a failure it can act on instead of a field of nothing.
            if (!r?.frame)
                throw Error(`the driver's screenshot answer carried no frame: ${JSON.stringify(Object.keys(r ?? {}))}`);
            return { id: r.frame.id, png: r.png ?? (await s.png()).png, width: r.frame.width, height: r.frame.height };
        },
        /**
         * Take a deadline: the driver keeps the timer and answers at once, so the caller can plan the next action
         * while this one waits. `at` is an epoch millisecond; the run records the send, and what changed is the frame
         * stream's business. Landing is the target's to attest, never this answer's.
         */
        async schedule(action, { at, frame = null } = {}) {
            if (!Number.isFinite(at)) throw Error('a scheduled input needs a finite deadline');
            counts.actions++;
            const reply = await s.send({ ...action, at: Math.round(at) });
            return { action, requestedAt: Math.round(at), scheduledAt: Date.now(), frameSequence: frame?.sequence ?? null,
                captureStartedAt: frame?.captureStartedAt ?? null, frameReadyAt: frame?.readyAt ?? null, reply, landedAt: null };
        },
        /**
         * One action, or a list sent in order (a list stops at the first that throws; its answer names it).
         * `screenshot: true` adds the frame after the last one. An action's `expect` reaches the driver, which checks
         * it after the settle and answers with `expectation`. A bounded script is `computer_act`'s `mode: "fast"`,
         * which is the MCP call's, not this one.
         */
        async act(actions, { screenshot = false } = {}) {
            const list = Array.isArray(actions) ? actions : [actions];
            const out = [];
            for (const a of list) {
                try {
                    out.push(await one(a));
                }
                catch (e) {
                    out.push({ status: 'error', error: e.message, ...(e.stale ? { stale: true } : {}) });
                    break;
                }
            }
            const shot = screenshot ? await computer.screenshot() : null;
            const answer = Array.isArray(actions) ? { steps: out } : out[0];
            return shot ? { ...answer, png: shot.png, frame: { id: shot.id, width: shot.width, height: shot.height } } : answer;
        },
        /**
         * What is on the screen as items: the accessibility tree first (ids are the driver's element ids, so
         * `press`/`set_text` act on them), else OCR words of the frame. `box` is [x, y, w, h] in frame pixels.
         * `truncated` says the tree held more elements than the read returns, so an element the harness wants may be
         * missing from `items` (the driver keeps the flag; dropping it would make an incomplete read look complete).
         */
        async observe() {
            counts.observes++;
            const out = { window: null, items: [], text: '', source: 'none' };
            try {
                const r = await s.send({ verb: 'elements' });
                out.items = itemsOf(r.elements);
                out.text = r.text;
                if (r.stacking)
                    out.stacking = r.stacking;
                out.source = r.source ?? 'atspi';
                if (r.truncated === true) out.truncated = true;
                // The window on the screen is the window system's front one: a click reaches it, and the tree's own
                // order is not a stack (a covered window may be listed first). Without a stack, the tree's first window.
                out.window = r.stacking?.length ? r.stacking[0] : r.elements.find((e) => /frame|window|dialog/.test(e.role))?.name ?? null;
            }
            catch (e) {
                out.atspiProblem = e.message;
            }
            if (!out.items.length) {
                if (OCR) {
                    const shot = await computer.screenshot();
                    Object.assign(out, await ocr(shot.png), { source: 'ocr' });
                }
                else
                    out.ocrProblem = ocrProblem;
            }
            if (browser)
                out.url = await browser.url().catch(() => undefined);
            return out;
        },
        browser,
        shell: shell ? {
            run(cmd, { timeoutMs = 20000 } = {}) {
                log({ kind: 'shell', cmd });
                return new Promise((resolve) => execFile('bash', ['-c', cmd], { cwd: shell.cwd, env: { ...env, ...(shell.env ?? {}) }, timeout: timeoutMs, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}` })));
            }
        } : undefined,
        async close() {
            browser?.close();
            await s.close().catch(() => { });
        }
    };
    return computer;
}
