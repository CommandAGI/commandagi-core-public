#!/usr/bin/env node
/**
 * `commandagi://` deep links against a PACKAGED Linux install under Xvfb, through the operating system's own path: the
 * scheme handler in the .desktop file electron-builder wrote (MimeType=x-scheme-handler/commandagi), `xdg-mime` for the
 * default, and `xdg-open` for the click — nothing calls the app's code directly.
 *
 *   node scripts/verify-deeplinks.mjs <the .deb | the .AppImage> [--keep]
 *
 * A .deb is extracted (dpkg-deb -x) into a throwaway folder; an AppImage's own .desktop entry is read with
 * --appimage-extract. That entry is installed for the throwaway HOME with only the Exec line (the extracted tree or the
 * AppImage file instead of /opt) and the flags a headless box needs (--no-sandbox, --disable-gpu, DevTools) rewritten. Checks: the entry declares the scheme; xdg-mime resolves it to the entry; a link opened while the
 * app is NOT running starts it and opens the route in a pane (cold start); a link opened while it IS running reaches
 * the running copy (second-instance) without starting another, and opens its pane; a link no app answers is reported in
 * the page, not dropped; the sign-in callback path is not treated as a route; an oversized link is ignored.
 * One JSON line per check; exits non-zero on the first failure.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { readFileSync, readlinkSync } from 'node:fs';
import { session, connect, until, sleep, sessionPids, devtoolsPorts } from './xvfb-app.mjs';

const [deb, ...flags] = process.argv.slice(2);
if (!deb) { console.error('usage: verify-deeplinks.mjs <.deb | .AppImage> [--keep]'); process.exit(2); }
const keep = flags.includes('--keep');
const results = [];
const check = (name, ok, detail = {}) => { results.push({ name, ok: !!ok, ...detail }); console.log(JSON.stringify({ name, ok: !!ok, ...detail })); if (!ok) throw Error(`check failed: ${name}`); };
const run = (cmd, args, env) => spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 30000 });

const s = await session({ label: 'deeplinks' });
let live = null;
try {
    const tree = path.join(s.dir, 'pkg');
    await mkdir(tree, { recursive: true });
    const appImage = /\.AppImage$/.test(deb);
    let bin, shipped;
    if (appImage) {
        await chmod(path.resolve(deb), 0o755).catch(() => { /* already runnable */ });
        const x = spawnSync(path.resolve(deb), ['--appimage-extract', 'commandagi.desktop'], { cwd: tree, encoding: 'utf8', timeout: 60000, env: s.env });
        check('the AppImage yields its .desktop entry', x.status === 0, { stderr: x.stderr.trim().slice(0, 200) });
        bin = path.resolve(deb);
        shipped = await readFile(path.join(tree, 'squashfs-root', 'commandagi.desktop'), 'utf8');
    }
    else {
        const x = run('dpkg-deb', ['-x', path.resolve(deb), tree], process.env);
        check('the .deb extracts', x.status === 0, { stderr: x.stderr.trim().slice(0, 200) });
        bin = path.join(tree, 'opt', 'CommandAGI', 'commandagi');
        shipped = await readFile(path.join(tree, 'usr', 'share', 'applications', 'commandagi.desktop'), 'utf8');
    }
    check('the shipped .desktop entry declares the commandagi:// scheme and takes the link (%U)', /^MimeType=.*x-scheme-handler\/commandagi;/m.test(shipped) && /^Exec=.*%U/m.test(shipped), { exec: /^Exec=(.*)$/m.exec(shipped)?.[1] });

    // The user's own applications folder, as a desktop environment installs an entry for one person.
    const apps = path.join(s.home, '.local', 'share', 'applications');
    await mkdir(apps, { recursive: true });
    const entry = shipped.replace(/^Exec=.*$/m, `Exec=${bin} --no-sandbox --disable-gpu --remote-debugging-port=0 %U`);
    await writeFile(path.join(apps, 'commandagi.desktop'), entry);
    run('update-desktop-database', [apps], s.env);
    const set = run('xdg-mime', ['default', 'commandagi.desktop', 'x-scheme-handler/commandagi'], s.env);
    const q = run('xdg-mime', ['query', 'default', 'x-scheme-handler/commandagi'], s.env);
    check('xdg-mime resolves the scheme to the app', set.status === 0 && q.stdout.trim() === 'commandagi.desktop', { default: q.stdout.trim() });

    // xdg-open's generic path execs the handler and stays until it exits (the app is the handler), so it is not waited for:
    // what it does is seen in the app. It must have started (a spawn error is the failure), and its own exit is logged.
    const opened = [];
    const open = link => {
        const child = spawn('xdg-open', [link], { env: s.env, stdio: 'ignore' });
        const rec = { link: link.slice(0, 60), exit: null };
        child.on('exit', code => { rec.exit = code; });
        opened.push(rec);
        return { status: child.pid ? 0 : 1 };
    };
    // Each pane names what it shows in data-kind (the shell draws no app name in a pane header, browser_chrome.mjs).
    const paneKinds = page => page.eval(`[...document.querySelectorAll('[data-pane]')].map(e => e.dataset.kind ?? '')`);
    const toasts = page => page.eval(`[...document.querySelectorAll('.toast, [role="status"], [role="alert"]')].map(e => e.textContent.trim()).filter(Boolean)`);
    const mainPids = () => sessionPids(s).filter(p => { try { return !/--type=/.test(readFileSync(`/proc/${p}/cmdline`, 'latin1')) && /\/commandagi$/.test(readlinkSync(`/proc/${p}/exe`)); } catch { return false; } });

    // 1. cold start: nothing is running; the OS click starts the app with the link in its arguments.
    check('the app is not running before the first link', sessionPids(s).length === 0);
    const since = Date.now();
    const o1 = open('commandagi://open/app/marketplace');
    check('xdg-open hands the link to the handler', o1.status === 0, o1);
    const page = await until(async () => { const p = (await devtoolsPorts(s)).find(d => d.mtime >= since - 1000); return p ? await connect(p.port) : null; }, { timeout: 120000, what: 'the app to start from the link' });
    live = page;
    const cold = await until(async () => { const k = await paneKinds(page); return k.includes('marketplace') ? k : null; }, { timeout: 120000, every: 1000, what: 'the marketplace pane' });
    check('cold start: the link started the app and opened its route in a pane', cold.includes('marketplace'), { panes: cold });
    const first = mainPids();
    check('exactly one app process tree', first.length === 1, { mains: first.length });

    // 2. warm: the running copy gets the link (second-instance), no second app starts.
    const o2 = open('commandagi://run/verify-1');
    check('xdg-open hands the second link to the handler', o2.status === 0, o2);
    const warm = await until(async () => { const k = await paneKinds(page); return k.includes('threads') || k.includes('thread') ? k : null; }, { timeout: 60000, every: 500, what: 'the threads pane' });
    check('warm: the running copy opened the thread route in a pane', true, { panes: warm });
    // The copy the OS started for the link asks the running one to take it and quits itself; wait for that, then only the first remains.
    const second = await until(() => { const m = mainPids(); return m.length === 1 ? m : null; }, { timeout: 60000, what: 'the second copy to hand over and exit' });
    check('the second copy handed the link over and exited; the first copy is still the only one (single-instance lock)', second[0] === first[0], { first: first[0], remaining: second[0] });

    // 3. what the app must not act on.
    const before = await paneKinds(page);
    open('commandagi://oauth?code=x&state=y');
    open(`commandagi://open/${'a'.repeat(3000)}`);
    await sleep(3000);
    const after = await paneKinds(page);
    check('the sign-in callback path and an oversized link opened no pane', JSON.stringify(before) === JSON.stringify(after), { before, after });
    open('commandagi://open/app/nothing-answers-this');
    const said = await until(async () => { const t = await toasts(page); return t.find(x => /nothing in this workbench answers/.test(x)) ?? null; }, { timeout: 30000, what: 'the unanswered-route notice' });
    check('a route no app answers is reported in the page, not dropped', !!said, { notice: said });
    await page.screenshotTo(path.join(s.dir, 'deeplinks.png'));
    console.log(JSON.stringify({ xdgOpen: opened }));
    page.close();
    console.log(JSON.stringify({ ok: true, dir: s.dir, checks: results.length }));
}
catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message, dir: s.dir }));
    process.exitCode = 1;
}
finally {
    if (!keep) { live?.close(); for (const p of sessionPids(s)) try { process.kill(p, 'SIGTERM'); } catch { /* gone */ } await sleep(1500); s.stop(); }
    console.log(keep ? `--keep: left running (Xvfb ${s.display}); folder ${s.dir}` : `throwaway folder kept at ${s.dir}`);
}
