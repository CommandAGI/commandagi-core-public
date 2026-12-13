#!/usr/bin/env node
/**
 * The phone app on an Android device or emulator, driven through adb — install, launch, deep links — and read back from the
 * workbench's own page over the WebView's DevTools socket (a debug build's WebView is debuggable). One JSON line per check;
 * exits non-zero on the first failure. Nothing here signs in, grants anything or touches an account.
 *
 *   node scripts/android-smoke.mjs <app-debug.apk> [--serial=<adb serial>]
 *
 * Checks: the APK installs; the manifest answers `commandagi://` (an intent filter on the app, resolved by the package manager);
 * a cold launch by the launcher intent reaches the app's activity and the workbench page loads; `commandagi://open/app/<x>`
 * opens the app answering that route in a pane, cold (app stopped) and warm (app running); a notification-style link
 * (`commandagi://run/<id>`) does the same; a link no app answers is reported in the page; the sign-in callback path opens no
 * pane. The workbench URL is the one the build carries (COMMANDAGI_WORKBENCH_URL at prebuild, else app.json's extra).
 * It runs in CI on a KVM emulator (.github/workflows/mobile-build.yml `android-smoke`); it has not been run on a device here.
 */
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export const PACKAGE = 'com.commandagi.mobile';

/** `adb shell dumpsys activity activities` → the resumed activity's component ("pkg/.Activity"), or null. */
export function resumedActivity(dump) {
    const m = /(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\s([A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+)/.exec(String(dump));
    return m ? m[1] : null;
}
/** `cat /proc/net/unix` lines → the WebView DevTools sockets: [{ socket, pid }] (`@webview_devtools_remote_<pid>`). */
export function webviewSockets(procNetUnix) {
    return [...String(procNetUnix).matchAll(/@webview_devtools_remote_(\d+)/g)].map(m => ({ socket: `webview_devtools_remote_${m[1]}`, pid: Number(m[1]) }));
}
/** `pm resolve-activity`/`cmd package query-activities` output names a component for a URL. */
export function resolvesTo(output, pkg = PACKAGE) {
    return new RegExp(`\\b${pkg.replace(/\./g, '\\.')}/`).test(String(output));
}

function adbFor(serial) {
    const base = serial ? ['-s', serial] : [];
    return (...argv) => {
        const r = spawnSync('adb', [...base, ...argv], { encoding: 'utf8', timeout: 120000 });
        if (r.error) throw r.error;
        return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
    };
}

async function devtools(adb, port) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const t = targets.find(x => x.type === 'page' && /^https?:/.test(x.url));
    if (!t) throw Error('no workbench page target yet');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(Error('devtools socket failed')); });
    let id = 0;
    const pending = new Map();
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(Error(d.error.message)) : p.res(d.result); } };
    const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
    return {
        url: t.url,
        async eval(expression) { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; },
        close() { try { ws.close(); } catch { /* closed */ } }
    };
}

async function main() {
    const [apk, ...flags] = process.argv.slice(2);
    if (!apk) { console.error('usage: android-smoke.mjs <app-debug.apk> [--serial=<serial>]'); process.exit(2); }
    const adb = adbFor(flags.find(f => f.startsWith('--serial='))?.slice(9));
    const check = (name, ok, detail = {}) => { console.log(JSON.stringify({ name, ok: !!ok, ...detail })); if (!ok) throw Error(`check failed: ${name}`); };
    const until = async (fn, { timeout = 90000, every = 1000, what = 'condition' } = {}) => { const end = Date.now() + timeout; for (;;) { try { const v = await fn(); if (v) return v; } catch { /* retry until the deadline */ } if (Date.now() > end) throw Error(`timed out waiting for ${what}`); await sleep(every); } };
    const view = link => adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE', '-d', `'${link}'`, PACKAGE);
    let page = null;
    const connect = async () => {
        page?.close();
        const socket = await until(() => webviewSockets(adb('shell', 'cat', '/proc/net/unix').out)[0], { what: 'the WebView DevTools socket' });
        adb('forward', 'tcp:9222', `localabstract:${socket.socket}`);
        page = await until(() => devtools(adb, 9222), { what: 'the workbench page' });
        return page;
    };
    const panes = () => page.eval(`[...document.querySelectorAll('[data-pane] .pane-kind')].map(e => e.textContent.trim())`);
    try {
        adb('wait-for-device');
        await until(() => adb('shell', 'getprop', 'sys.boot_completed').out === '1', { timeout: 300000, what: 'the device to boot' });
        const inst = adb('install', '-r', '-t', apk);
        check('the APK installs', inst.status === 0 && /Success/.test(inst.out), { out: inst.out.slice(-120) });
        const resolved = adb('shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE', '-d', 'commandagi://open/app/marketplace');
        check('the package manager resolves commandagi:// to the app', resolvesTo(resolved.out), { resolved: resolved.out.split('\n').slice(-2).join(' | ').slice(0, 160) });

        adb('shell', 'am', 'force-stop', PACKAGE);
        const start = adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1');
        check('the launcher intent starts the app', start.status === 0);
        await until(() => resumedActivity(adb('shell', 'dumpsys', 'activity', 'activities').out)?.startsWith(PACKAGE), { what: 'the app activity' });
        await connect();
        await until(() => page.eval(`document.querySelector('[data-pane]') !== null`), { timeout: 180000, what: 'the workbench shell' });
        check('a cold launch loads the workbench in the WebView', true, { url: page.url });

        // cold: stopped app, link from outside
        page.close(); page = null;
        adb('shell', 'am', 'force-stop', PACKAGE);
        const cold = view('commandagi://open/app/marketplace');
        check('a link opens the stopped app', cold.status === 0 && !/Error|Exception/.test(cold.out), { out: cold.out.split('\n').slice(-3).join(' | ').slice(0, 160) });
        await connect();
        const coldPanes = await until(async () => { const k = await panes(); return k.includes('marketplace') ? k : null; }, { timeout: 180000, what: 'the marketplace pane' });
        check('cold: the link opened its route in a pane', true, { panes: coldPanes });

        // warm: app running
        const warm = view('commandagi://run/smoke-1');
        check('a second link reaches the running app', warm.status === 0 && !/Error|Exception/.test(warm.out));
        const warmPanes = await until(async () => { const k = await panes(); return k.includes('threads') ? k : null; }, { timeout: 60000, what: 'the threads pane' });
        check('warm: the running app opened the thread route in a pane', true, { panes: warmPanes });

        const before = await panes();
        view('commandagi://oauth?code=x&state=y');
        await sleep(3000);
        check('the sign-in callback path opened no workbench pane', JSON.stringify(before) === JSON.stringify(await panes()), { before });
        view('commandagi://open/app/nothing-answers-this');
        const said = await until(() => page.eval(`[...document.querySelectorAll('.toast, [role="status"], [role="alert"]')].map(e => e.textContent).find(t => /nothing in this workbench answers/.test(t)) ?? null`), { timeout: 30000, what: 'the unanswered-route notice' });
        check('a route no app answers is reported in the page', !!said, { notice: said });
        console.log(JSON.stringify({ ok: true }));
    }
    catch (e) {
        console.error(JSON.stringify({ ok: false, error: e.message, logcat: adb('logcat', '-d', '-t', '60', '*:E').out.split('\n').slice(-25) }));
        process.exitCode = 1;
    }
    finally {
        page?.close();
        adb('forward', '--remove', 'tcp:9222');
    }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main();
