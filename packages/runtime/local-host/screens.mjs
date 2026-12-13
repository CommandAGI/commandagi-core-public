/** Private graphical sessions, declared as units of this host's ordinary sandbox world. */
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { access, constants, mkdir, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOntology, ontologyText } from './ontology.mjs';
import { validateWorld } from '../../domain/world/worlds.js';
import { realWorld } from '../../domain/world/catalogs.js';
import { runFile, which } from './drivers/exec.mjs';

const pause = ms => new Promise(r => setTimeout(r, ms));
const problem = (message, status = 422) => Object.assign(Error(message), { status });
const alive = child => child.exitCode === null && child.signalCode === null;
function sizeOf(size = '1920x1080') {
    const m = /^(\d+)x(\d+)$/.exec(size);
    if (!m || +m[1] < 320 || +m[2] < 200 || +m[1] > 4096 || +m[2] > 2160)
        throw problem('screen size is WIDTHxHEIGHT, from 320x200 to 4096x2160');
    return size;
}
// Xauthority's FamilyWild record: the cookie is private to this screen, never written into its world.
function authority() {
    const field = bytes => { const len = Buffer.alloc(2); len.writeUInt16BE(bytes.length); return Buffer.concat([len, bytes]); };
    return Buffer.concat([Buffer.from([255, 255]), field(Buffer.alloc(0)), field(Buffer.alloc(0)), field(Buffer.from('MIT-MAGIC-COOKIE-1')), field(randomBytes(16))]);
}
async function terminate(child) {
    if (!alive(child)) return;
    const ended = new Promise(r => child.once('exit', r));
    try { process.kill(-child.pid, 'SIGTERM'); } catch { return; }
    let timer;
    await Promise.race([ended, new Promise(r => { timer = setTimeout(r, 2000); })]);
    clearTimeout(timer);
    if (alive(child)) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
        await ended;
    }
}

/**
 * The apps a desktop screen lists in its panel, each by the first of its commands this host has. A browser is Chrome or
 * Chromium, whichever is installed (a snap's is /snap/bin/chromium, often not on a service's PATH); none is required.
 */
export const DESKTOP_APPS = [
    { id: 'browser', name: 'Web Browser', icon: 'web-browser', commands: ['google-chrome', 'chromium', 'chromium-browser', '/snap/bin/chromium'] },
    { id: 'files', name: 'Files', icon: 'system-file-manager', commands: ['thunar'] },
    { id: 'terminal', name: 'Terminal', icon: 'utilities-terminal', commands: ['xfce4-terminal'] },
    { id: 'settings', name: 'Settings', icon: 'preferences-desktop', commands: ['xfce4-settings-manager'] },
    { id: 'blender', name: 'Blender', icon: 'blender', commands: ['blender', '/snap/bin/blender'] },
    { id: 'libreoffice', name: 'LibreOffice', icon: 'libreoffice-startcenter', commands: ['libreoffice', '/snap/bin/libreoffice'] },
    { id: 'gimp', name: 'GIMP', icon: 'gimp', commands: ['gimp', '/snap/bin/gimp'] },
    { id: 'inkscape', name: 'Inkscape', icon: 'inkscape', commands: ['inkscape', '/snap/bin/inkscape'] },
    { id: 'freecad', name: 'FreeCAD', icon: 'freecad', commands: ['freecad', 'FreeCAD', '/snap/bin/freecad'] },
    { id: 'kicad', name: 'KiCad', icon: 'kicad', commands: ['kicad', '/snap/bin/kicad'] }
];
/** The XFCE session's parts; each runs in the foreground so the host sees it end. */
const DESKTOP_TOOLS = ['dbus-daemon', 'xfwm4', 'xfsettingsd', 'xfce4-panel', 'xfdesktop'];
const BUS_LAUNCHERS = ['/usr/libexec/at-spi-bus-launcher', '/usr/lib/at-spi2-core/at-spi-bus-launcher'];
const executable = f => access(f, constants.X_OK).then(() => f, () => null);
const commandOf = async (commands, env) => {
    for (const c of commands) { const found = c.startsWith('/') ? await executable(c) : await which(c, env); if (found) return found; }
    return null;
};
const ENTRY_DIRS = ['/usr/share/applications', '/usr/local/share/applications', '/var/lib/snapd/desktop/applications'];
/** The icon an installed app's own desktop entry names for `command`, if one does. */
async function entryIcon(command) {
    const name = path.basename(command);
    for (const folder of ENTRY_DIRS) {
        const files = await readdir(folder).catch(() => []);
        for (const f of files.filter(f => f.endsWith('.desktop'))) {
            const text = await readFile(path.join(folder, f), 'utf8').catch(() => '');
            const exec = /^Exec=(\S+)/m.exec(text)?.[1], icon = /^Icon=(.+)$/m.exec(text)?.[1];
            if (exec && icon && (exec === command || path.basename(exec) === name || exec.endsWith(`/${name}`) || exec === `${name}_${name}`)) return icon.trim();
        }
    }
    return null;
}
/**
 * The browser a screen or the panel can use: the one CHROME_PATH names, else the first this host has, among those that
 * start. A host that names one gets that one only: a named browser that cannot start is said, never quietly replaced by
 * another that happens to be installed. Being installed is not enough — a snap's browser started outside a snap's
 * cgroup (the screens run from this host's own service, which is not one) exits at once, and `--version` is the cheapest
 * question that shows it. A screen that took it anyway would report only "chromium stopped before the screen was ready".
 * → { command, problem }.
 */
export async function browserOf(env = process.env) {
    const named = env.CHROME_PATH ? [env.CHROME_PATH] : DESKTOP_APPS[0].commands;
    let why = null;
    for (const c of named) {
        const command = c.startsWith('/') ? await executable(c) : await which(c, env);
        if (!command) {
            if (env.CHROME_PATH) why ??= `CHROME_PATH names ${c}, which is not an executable file`;
            continue;
        }
        try {
            const { stdout, stderr } = await runFile(command, ['--version'], { timeout: 20000, env });
            if (/\d/.test(stdout)) return { command, problem: null };
            why ??= `${path.basename(command)} does not answer --version: ${(stderr || stdout).trim().slice(0, 200)}`;
        }
        catch (e) {
            why ??= `${path.basename(command)} cannot start: ${String(e.message).trim().slice(0, 200)}`;
        }
    }
    return { command: null, problem: why ?? 'no Chrome or Chromium is installed' };
}
/** → [{ id, name, icon, command }]: the desktop apps this host has now (the browser only when it starts). */
export async function desktopApps(env = process.env) {
    const found = [];
    for (const app of DESKTOP_APPS) {
        const command = app.id === 'browser' ? (await browserOf(env)).command : await commandOf(app.commands, env);
        if (command) found.push({ id: app.id, name: app.name, icon: await entryIcon(command) ?? app.icon, command });
    }
    return found;
}
const snapProfile = (browser, uid) => path.join(process.env.HOME ?? '', 'snap', path.basename(browser), 'common', 'commandagi-screens', uid);
/** A screen's files: its folder, and the profile a snap's browser keeps in the snap's own folder. */
const forget = (userDir, uid) => Promise.all([path.join(userDir, 'screens', uid), ...DESKTOP_APPS[0].commands.filter(c => c.startsWith('/snap/')).map(c => snapProfile(c, uid))].map(f => rm(f, { recursive: true, force: true })));
/**
 * The screen's own XFCE panel: the applications menu, one launcher per found app, the window list and a clock. Written
 * before the panel starts, so it asks no first-start question.
 */
export function panelFiles(apps) {
    const plugins = [['applicationsmenu'], ...apps.map(a => ['launcher', a]), ['separator'], ['tasklist'], ['separator'], ['clock']];
    const files = {};
    const ids = plugins.map((_, i) => i + 1);
    files['xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml'] = `<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0">
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="32"/>
      <property name="plugin-ids" type="array">
${ids.map(i => `        <value type="int" value="${i}"/>`).join('\n')}
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
${plugins.map(([kind, app], i) => `    <property name="plugin-${i + 1}" type="string" value="${kind}">${kind === 'launcher' ? `
      <property name="items" type="array"><value type="string" value="${app.id}.desktop"/></property>
    ` : kind === 'tasklist' ? `
      <property name="flat-buttons" type="bool" value="true"/>
    ` : kind === 'separator' && i === plugins.length - 3 ? `
      <property name="expand" type="bool" value="true"/><property name="style" type="uint" value="0"/>
    ` : ''}</property>`).join('\n')}
  </property>
</channel>
`;
    apps.forEach((app, i) => {
        files[`xfce4/panel/launcher-${i + 2}/${app.id}.desktop`] = `[Desktop Entry]\nType=Application\nName=${app.name}\nExec=${app.command}${app.id === 'files' || app.id === 'blender' ? ' %f' : ''}\nIcon=${app.icon}\nTerminal=false\n`;
    });
    return files;
}

export function createScreens({ userDir, worldAddress, settings, beforeRemove = async () => {} }) {
    const file = path.join(userDir, 'worlds/sandbox/world.tsx');
    const running = new Map(), failures = new Map();
    let turn = Promise.resolve();
    const serial = f => { const p = turn.then(f); turn = p.catch(() => {}); return p; };
    const read = async () => {
        let text;
        try { text = await readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        const doc = text ? validateWorld(await readOntology(file, text)) : { name: 'Sandbox screens', units: [] };
        if (!realWorld(doc)) throw problem('the sandbox screen world must be a world, not a simulation');
        return { text: text ?? '', doc };
    };
    const save = async (doc, previous) => {
        const text = await ontologyText(file, doc, previous);
        // The host serializes its edits and refuses an edit made elsewhere while it was starting a screen.
        if (await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return ''; }) !== previous)
            throw problem('sandbox world changed; read it again', 409);
        await mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.${randomUUID()}.tmp`;
        try { await writeFile(temp, text, { mode: 0o600 }); await rename(temp, file); }
        finally { await rm(temp, { force: true }); }
    };
    const configOf = u => u.channels?.find(c => c.id === 'computer')?.config;
    const describe = u => ({ unit: u.uid, world: worldAddress, ...configOf(u), state: running.has(u.uid) ? 'running' : 'unknown', ...(failures.has(u.uid) ? { reason: failures.get(u.uid) } : {}) });
    async function stop(uid) {
        const held = running.get(uid);
        running.delete(uid);
        if (held) for (const child of held.children.slice().reverse()) await terminate(child);
    }
    async function start(unit) {
        if (process.platform !== 'linux') throw problem('sandbox screens need Linux with Xvfb and a window manager');
        const config = configOf(unit);
        if (!config) throw problem(`sandbox unit ${unit.uid} has no computer channel config`);
        const size = sizeOf(config.size);
        const desktop = config.desktop === true, accessible = desktop || config.accessible === true;
        for (const tool of ['python3', 'Xvfb', 'xdotool', 'xwd', 'xrandr', ...(desktop ? DESKTOP_TOOLS : ['openbox']), ...(accessible ? ['dbus-daemon'] : [])])
            if (!await which(tool)) throw problem(`${tool} is required for ${desktop ? 'a desktop screen (docs/computer-use.md § sandbox screens)' : 'sandbox screens'}`);
        const busLauncher = accessible ? (await Promise.all(BUS_LAUNCHERS.map(executable))).find(Boolean) : null;
        if (accessible && !busLauncher) throw problem(`at-spi2-core is required for ${desktop ? 'a desktop' : 'an accessible'} screen (its accessibility bus launcher is missing)`);
        // A host that names its Chrome (a Chrome for Testing binary, or a snap's chrome in a service cgroup) gets that one.
        const chosen = config.browser ? await browserOf(process.env) : { command: null };
        const browser = chosen.command;
        if (config.browser && !browser) throw problem(`a browser screen needs Chrome or Chromium: ${chosen.problem}`);
        const apps = desktop ? await desktopApps(process.env) : [];
        const dir = path.join(userDir, 'screens', unit.uid), children = [];
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const auth = path.join(dir, 'Xauthority');
        await writeFile(auth, authority(), { mode: 0o600 });
        // A screen inherits no owner's home, bus, cookies, Chrome profile or Wayland display.
        const env = { PATH: process.env.PATH, HOME: dir, USER: process.env.USER ?? '', XAUTHORITY: auth, XDG_SESSION_TYPE: 'x11', XDG_CONFIG_HOME: path.join(dir, '.config'), XDG_CACHE_HOME: path.join(dir, '.cache'), LANG: 'C.UTF-8', ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) };
        const launch = (tool, args, stdio = 'ignore', cwd = dir) => {
            // The screen's home is its working folder too: what its panel opens starts there, not in the host's folder.
            const child = spawn('python3', [fileURLToPath(new URL('./screen-process.py', import.meta.url)), String(process.pid), tool, ...args], { env, cwd, detached: true, stdio });
            child.on('error', e => failures.set(unit.uid, e.message));
            children.push(child);
            return child;
        };
        try {
            const x = launch('Xvfb', ['-displayfd', '1', '-screen', '0', `${size}x24`, '-nolisten', 'tcp', '-noreset', '-auth', auth], ['ignore', 'pipe', 'ignore']);
            const display = await new Promise((resolve, reject) => {
                let out = '';
                const timer = setTimeout(() => reject(problem('Xvfb did not start in 10 s')), 10000);
                const fail = e => { clearTimeout(timer); reject(e); };
                x.once('error', fail);
                x.once('exit', code => fail(problem(`Xvfb exited ${code}`)));
                x.stdout.on('data', d => {
                    out += d;
                    if (/^\d+\n/.test(out)) { clearTimeout(timer); resolve(`:${out.trim()}`); }
                });
            });
            env.DISPLAY = display;
            const shown = async (args, child, what, ms) => {
                const end = Date.now() + ms;
                while (true) {
                    if (!alive(child)) throw problem(`${what} stopped before the screen was ready`);
                    const { stdout } = await runFile('xdotool', args, { env }).catch(() => ({ stdout: '' }));
                    if (stdout.trim() && stdout.trim() !== '0') return;
                    if (Date.now() >= end) throw problem(`${what} did not start in ${ms / 1000} s`);
                    await pause(100);
                }
            };
            if (accessible) {
                // The screen's own session bus: its apps' accessibility tree (AT-SPI) and the desktop's settings
                // (xfconf) live there, never on the owner's bus.
                const bus = launch('dbus-daemon', ['--session', '--nofork', '--print-address=1'], ['ignore', 'pipe', 'ignore']);
                env.DBUS_SESSION_BUS_ADDRESS = await new Promise((resolve, reject) => {
                    let out = '';
                    const timer = setTimeout(() => reject(problem('dbus-daemon printed no address in 5 s')), 5000);
                    bus.once('exit', code => { clearTimeout(timer); reject(problem(`dbus-daemon exited ${code}`)); });
                    bus.stdout.on('data', d => { out += d; if (out.includes('\n')) { clearTimeout(timer); resolve(out.split('\n')[0].trim()); } });
                });
                Object.assign(env, { XDG_DATA_HOME: path.join(dir, '.local/share'), GTK_MODULES: 'gail:atk-bridge', QT_ACCESSIBILITY: '1', QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1', ACCESSIBILITY_ENABLED: '1' });
                launch(busLauncher, ['--launch-immediately']);
            }
            if (desktop) {
                Object.assign(env, { XDG_CURRENT_DESKTOP: 'XFCE', XDG_SESSION_DESKTOP: 'xfce' });
                for (const [rel, text] of Object.entries(panelFiles(apps))) {
                    await mkdir(path.dirname(path.join(env.XDG_CONFIG_HOME, rel)), { recursive: true, mode: 0o700 });
                    await writeFile(path.join(env.XDG_CONFIG_HOME, rel), text, { mode: 0o600 });
                }
                const wm = launch('xfwm4', ['--compositor=off', '--sm-client-disable']);
                await shown(['getwindowfocus'], wm, 'xfwm4', 10000);
                launch('xfsettingsd', ['--no-daemon', '--sm-client-disable']);
                const panel = launch('xfce4-panel', ['--sm-client-disable']);
                launch('xfdesktop', ['--sm-client-disable']);
                await shown(['search', '--onlyvisible', '--class', 'xfce4-panel'], panel, 'xfce4-panel', 15000);
            } else {
                const wm = launch('openbox', ['--sm-disable']);
                await shown(['getwindowfocus'], wm, 'openbox', 10000);
            }
            if (browser) {
                // A snap's browser may not write under a hidden folder of the home: its profile lives in the snap's own.
                const profile = browser.startsWith('/snap/') ? snapProfile(browser, unit.uid) : path.join(dir, 'profile');
                // Chrome refuses to start where AppArmor forbids unprivileged user namespaces (Ubuntu 23.10 and later by
                // default). There the screen's browser keeps its own profile and gives up its renderer sandbox, rather
                // than leaving the screen without a browser.
                const sandboxed = (await readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').catch(() => '0')).trim() !== '1';
                const chrome = launch(browser, [...(sandboxed ? [] : ['--no-sandbox']), `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--password-store=basic', '--ozone-platform=x11', ...(desktop ? ['--force-renderer-accessibility'] : []), `--window-size=${size.replace('x', ',')}`, 'about:blank']);
                // Chrome's WM_CLASS is "Google-chrome"; Chromium's and Chrome for Testing's are "Chromium-browser".
                await shown(['search', '--onlyvisible', '--class', '[Cc]hrom'], chrome, path.basename(browser), 20000);
            }
            running.set(unit.uid, { children, env, browser, launch });
            failures.delete(unit.uid);
            for (const child of children) child.once('exit', (code, signal) => {
                if (!running.has(unit.uid)) return;
                failures.set(unit.uid, `screen process exited (${signal ?? code}); screen state unknown`);
                void stop(unit.uid);
            });
            return { ...unit, channels: unit.channels.map(c => c.id === 'computer' ? { ...c, config: { ...config, display, ...(desktop ? { apps: apps.map(a => a.id) } : {}) } } : c) };
        } catch (e) {
            for (const child of children.reverse()) await terminate(child);
            throw e;
        }
    }
    // Parent-death signals stop direct children; normal exit also releases their descendant process groups.
    const exit = () => { for (const { children } of running.values()) for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* stopped */ } } };
    process.on('exit', exit);
    return {
        world: worldAddress,
        environment(display, key) {
            const held = key === undefined ? [...running.values()].find(s => s.env.DISPLAY === display) : key.startsWith(`${worldAddress}#`) ? running.get(key.slice(worldAddress.length + 1)) : null;
            if (!held || held.env.DISPLAY !== display) throw problem(`sandbox display ${display} is not running for this unit`, 409);
            return held.env;
        },
        list: () => serial(async () => {
            try { return { world: worldAddress, screens: (await read()).doc.units.map(describe) }; }
            catch (e) { return { world: worldAddress, screens: [], state: 'unknown', reason: e.message }; }
        }),
        add: ({ size = '1920x1080', browser = false, desktop = false, accessible = false } = {}) => serial(async () => {
            sizeOf(size);
            if (typeof browser !== 'boolean') throw problem('browser is a boolean');
            if (typeof desktop !== 'boolean') throw problem('desktop is a boolean');
            if (typeof accessible !== 'boolean') throw problem('accessible is a boolean');
            const { text, doc } = await read();
            const max = (await settings()).get('computer.screens.max');
            if (doc.units.length >= max) throw problem(`sandbox screen capacity is ${max}`, 409);
            const uid = `screen-${randomUUID()}`;
            const unit = { uid, name: uid, device: 'cloud://home/user-commandagi/global/devices/generic-computer/definition.tsx', position: [0, 0, 0], rotation: 0, channels: [{ id: 'computer', config: { display: '', size, browser, ...(desktop ? { desktop } : {}), ...(accessible ? { accessible } : {}) } }] };
            try {
                const made = await start(unit);
                await save({ ...doc, units: [...doc.units, made] }, text);
                return describe(made);
            } catch (e) { await stop(uid); await forget(userDir, uid); throw e; }
        }),
        /** A command in the running screen, in `cwd`. It ends with the screen; its own exit leaves the screen running. */
        launch({ unit: uid, command, cwd }) {
            const held = running.get(uid);
            if (!held) throw problem(`sandbox screen ${uid} is not running`, 409);
            held.launch('bash', ['-c', command], 'ignore', cwd);
        },
        remove: ({ unit: uid } = {}) => serial(async () => {
            if (typeof uid !== 'string' || !/^screen-[a-f0-9-]+$/.test(uid)) throw problem('invalid sandbox screen unit');
            const { text, doc } = await read();
            if (!doc.units.some(u => u.uid === uid)) throw problem(`no sandbox screen ${uid}`, 404);
            await save({ ...doc, units: doc.units.filter(u => u.uid !== uid) }, text);
            try { await beforeRemove(uid); }
            finally {
                await stop(uid);
                failures.delete(uid);
                await forget(userDir, uid);
            }
            return { removed: uid };
        }),
        restore: () => serial(async () => {
            let loaded;
            try { loaded = await read(); } catch { return; }
            const { text, doc } = loaded;
            if (!text) return;
            const units = [];
            for (const unit of doc.units) {
                try {
                    if (!/^screen-[a-f0-9-]+$/.test(unit.uid)) throw problem('sandbox screen unit has an invalid name');
                    units.push(await start(unit));
                }
                catch (e) { failures.set(unit.uid, e.message); units.push(unit); }
            }
            try { await save({ ...doc, units }, text); }
            catch (e) { for (const uid of [...running.keys()]) { failures.set(uid, e.message); await stop(uid); } }
        }),
        close: () => serial(async () => {
            for (const uid of [...running.keys()]) await stop(uid);
            process.off('exit', exit);
        })
    };
}
