#!/usr/bin/env node
/**
 * The desktop updater against the REAL feed, end to end, on Linux under Xvfb: an older AppImage is installed in a throwaway
 * HOME, asks the public feed (the R2 bucket commandagi-downloads, read through the api worker's `/downloads/*`) for its
 * channel, downloads the newer AppImage a person published there, verifies it, replaces itself and restarts as the new
 * version — every step an explicit call the update button makes (`window.commandagi.updates.*`), driven over DevTools.
 *
 *   node scripts/verify-updater.mjs <old.AppImage> <expected-new-version> [--feed=<base url>] [--keep]
 *
 * Publish the newer version first (scripts/workbench/publish-update.mjs --upload, on a prerelease channel such as
 * 0.1.1-verify.2 so the stable feed a real install reads is not touched), and delete those objects afterwards. Prints one
 * JSON line per check and exits non-zero on the first failure. Nothing here signs in or touches an account.
 */
import { copyFile, chmod, readFile, stat, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readlinkSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { session, launch, until, sleep, sessionPids, listeningPorts, APP_FLAGS } from './xvfb-app.mjs';

const [oldApp, expected, ...flags] = process.argv.slice(2);
if (!oldApp || !expected) { console.error('usage: verify-updater.mjs <old.AppImage> <expected-new-version> [--feed=<base url>] [--keep]'); process.exit(2); }
const keep = flags.includes('--keep');
// --feed=<base>: the feed the old copy was built against (electron-builder -c.publish.url=…), e.g. a local folder served over
// http for a run that publishes nothing; default the real bucket.
const feedBase = (flags.find(f => f.startsWith('--feed='))?.slice(7) ?? 'https://api.commandagi.com/downloads/').replace(/\/?$/, '/');
const results = [];
const check = (name, ok, detail = {}) => { results.push({ name, ok: !!ok, ...detail }); console.log(JSON.stringify({ name, ok: !!ok, ...detail })); if (!ok) throw Error(`check failed: ${name}`); };
const sha512 = async f => createHash('sha512').update(await readFile(f)).digest('base64');

const s = await session({ label: 'updater' });
const installed = path.join(s.dir, 'install', 'CommandAGI.AppImage');
let app;
try {
    await mkdir(path.dirname(installed), { recursive: true });
    await copyFile(oldApp, installed);
    await chmod(installed, 0o755);
    const before = await sha512(installed);

    app = await launch(s, [installed, ...APP_FLAGS]);
    let page = await app.page();
    const st0 = await page.eval('window.commandagi.updates.state()');
    check('old copy runs and can replace itself', st0?.install === 'auto' && st0.reason === null, { current: st0?.current, channel: st0?.channel, install: st0?.install });
    check('nothing is offered or downloaded before a check', st0.available === null && !st0.downloaded && !st0.downloading);

    const st1 = await page.eval('window.commandagi.updates.check()');
    check('the public feed offers the newer version', st1?.available?.version === expected && !st1.error, { available: st1?.available?.version, error: st1?.error ?? null });
    check('a check alone downloads nothing', !st1.downloading && !st1.downloaded);

    await page.eval('window.commandagi.updates.download().then(() => true)');
    const t0 = Date.now();
    const done = await until(async () => { const st = await page.eval('window.commandagi.updates.state()'); if (st.error) throw Error(st.error); return st.downloaded ? st : null; }, { timeout: 300000, every: 500, what: 'the download' });
    check('the new AppImage downloaded and its sha512 verified (electron-updater)', done.downloaded && !done.error, { seconds: Math.round((Date.now() - t0) / 1000) });
    check('the installed file is untouched until the restart click', await sha512(installed) === before);

    // Explicit click: quit, replace the AppImage, start the new one. The new process is the AppImage's own relaunch (no arguments).
    const restartedAfter = Date.now();
    page.eval('window.commandagi.updates.install().then(() => true)').catch(() => { /* the app quits under the call */ });
    page.close();
    await until(() => app.child.exitCode !== null || app.child.signalCode !== null, { timeout: 60000, what: 'the old process to quit' });
    // The relaunched copy has no DevTools port (the updater starts it without arguments): read what it serves over HTTP instead.
    // Waits up to five minutes: on a loaded machine (other jobs at load 40-90) a start took over a minute; on a quiet one, five seconds.
    const served = await until(async () => {
        for (const port of listeningPorts(s)) {
            const j = await fetch(`http://127.0.0.1:${port}/version.json`, { signal: AbortSignal.timeout(3000) }).then(r => r.ok ? r.json() : null).catch(() => null);
            if (j?.version) return { port, ...j };
        }
        return null;
    }, { timeout: 300000, every: 1000, what: 'the restarted app\'s local host' });
    check('the app restarted as the new version (its local host serves it)', served.version === expected, { version: served.version, source: served.source, seconds: Math.round((Date.now() - restartedAfter) / 1000) });
    const running = sessionPids(s).map(p => { try { return readlinkSync(`/proc/${p}/exe`); } catch { return null; } }).filter(Boolean);
    check('the running copy is a new process of the AppImage mount', running.some(x => /\.mount_/.test(x)), { processes: running.length });
    const after = await sha512(installed);
    check('the AppImage on disk is now the published file', after !== before, { changed: true });
    const feed = await (await fetch(`${feedBase}${served.channel}-linux${process.arch === 'arm64' ? '-arm64' : ''}.yml`, { cache: 'no-store' })).text();
    check('the new file equals the feed\'s sha512', feed.includes(after), { size: (await stat(installed)).size });
    await sleep(3000);
    execFileSync('import', ['-display', s.display, '-window', 'root', path.join(s.dir, 'restarted.png')]);
    console.log(JSON.stringify({ ok: true, dir: s.dir, checks: results.length }));
}
catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message, dir: s.dir, processes: sessionPids(s).map(p => { try { return `${p} ${readFileSync(`/proc/${p}/cmdline`, 'latin1').split('\0').join(' ').slice(0, 140)}`; } catch { return `${p}`; } }), log: app ? (await app.log()).split('\n').slice(-30) : null }));
    process.exitCode = 1;
}
finally {
    // Only the processes this run started: the launched copy and whatever it relaunched (they carry this session's HOME).
    if (!keep) {
        app?.stop();
        for (const p of sessionPids(s)) try { process.kill(p, 'SIGTERM'); } catch { /* gone */ }
        await sleep(1500);
        s.stop();
    }
    if (keep) app?.child.unref();
    console.log(keep ? `--keep: the app and Xvfb ${s.display} are left running; folder ${s.dir}` : `throwaway folder kept at ${s.dir} (rm -rf it; the run's log and screenshot are inside)`);
}
