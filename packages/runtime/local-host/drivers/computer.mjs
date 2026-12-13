/**
 * Host driver `computer`: this computer's screen, keyboard, pointer and screen overlay, for an agent or a person
 * (docs/computer-use.md). The one implementation: the workbench page, the local MCP tools and the platform link (the
 * cloud agent loop) all drive this computer through it.
 *
 * - Input is the platform's own tool, spawned without a shell (xdotool on X11, ydotool on Wayland, osascript +
 *   cliclick on macOS, PowerShell SendInput on Windows). Capture is one tool per OS (xwd, grim or the desktop portal,
 *   screencapture, PowerShell CopyFromScreen). ../../../domain/world/protocols/computer-use.js builds every command.
 * - The coordinate rule: an agent sees frames of at most 1280 px on the long edge and sends coordinates in their
 *   pixels; the driver maps them to the input tool's units for the monitor the frame shows.
 * - Every input action returns what changed: the driver captures before, sends the action once, waits for the screen
 *   to settle (a reaction within 0.6 s, then 0.15 s quiet, at most 2 s; 96×64 thumbnails compared), captures after
 *   and returns the changed region and the new frame. An action that names the frame it was planned on (`basis`) is
 *   refused as stale when the screen no longer matches it. An input action that names a deadline (`at`) is kept by
 *   this driver's own timer instead: the caller is answered at once, the action is fired at its deadline under the
 *   same gate and recorded as sent with the change unknown (a realtime loop observes with its own frame stream).
 *   stop and close cancel a timer that has not fired, and record the cancellation.
 * - Safety: driving a computer is physical-execution authority. A session opens disarmed; a principal holding a
 *   standing grant arms it (./arming.mjs: idle lapse, one action at a time, at most one per 30 ms and 300 a minute).
 *   Every action is recorded before it is sent and runs once; a failure is recorded as unknown and never retried.
 *   stop() disarms, kills an action in flight, releases what it may have left held and every button mouse_down holds
 *   (a release is recorded and sent once, its outcome reported) and clears the overlay. Seeing (screenshot) needs the
 *   grant that opened the session, not arming.
 * - Take over: a principal (a person or an agent under its grant) who takes over this computer (`take_over`) pauses
 *   every other session on it until they hand back (`hand_back`). A paused session's input is refused as `paused_by_person`; stop stays allowed.
 *   Sessions of the host computer share its hold (`services.computer.takeOver`); each sandbox display has its own.
 * - Watching: a screenshot that names the frame the viewer shows (`since`) answers `unchanged`, with no pixels, while
 *   the screen still shows it; a frame goes to `onFrame` only when it differs from the last one sent.
 * - Grounding: `elements` reads this computer's accessibility tree (Linux: AT-SPI through ./atspi.py), and `press` /
 *   `set_text` act on an element of that answer by its own accessible action, never on its pixels. It is input all the
 *   same: armed, paced and recorded; it needs no pointer, so it runs where no input tool is installed.
 * The executor, the clock and the overlay are injectable; the tests run it against a real X server (Xvfb).
 */
import { spawn as spawnChild } from 'node:child_process';
import { inflateSync, deflateSync } from 'node:zlib';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputBackend, captureBackend, captureCommand, monitorsCommand, parseMonitors, pickRegion, portalScreenshotCommands, portalAnswer, validateAction, scheduledAt, commandsFor, releaseCommands, inInputUnits, mayHold, actionSchemas, coordinateRule, accessibilityBackend, accessibilityArgs, pastes, pasteCommands, pointerQueryCommand, pointerMoveCommand, ELEMENT_VERBS, INPUT_VERBS, POINTER_VERBS, VERBS, INSTALL_HINT, matchesComputerText, computerExpectationMisses } from '../../../domain/world/protocols/computer-use.js';
import { parseXwd, parsePpm, parseBmp, decodePng, encodePng, encodeJpeg, frameSize, toInput, toFrame, resize, crop, thumbnail, thumbsDiffer, changedRegion, changedCells, frameId, toBase64, maskImage, MAX_EDGE } from '../../../domain/world/protocols/screen-frames.js';
import { drawingToSvg, vectorizeBitmaps, EMPTY_DRAWING } from '../../../domain/world/protocols/drawing-overlay.js';
import { drawCode } from '../../../domain/world/draw-code.js';
import { cursorFrames, cursorSvg } from '../../../domain/world/protocols/cursor-path.js';
import { elementsFromTree, elementsText, elementFor } from '../../../domain/world/protocols/accessibility.js';
import { PRINCIPAL } from '../../../domain/world/grants.js';
import { createArming } from './arming.mjs';
import { runFile, which } from './exec.mjs';

export { runFile, which };
/** The settle loop's timing (arc-cua's probe settle: reaction 0.6 s, quiet 0.15 s, cap 2 s). */
export const SETTLE = Object.freeze({ probeMs: 40, reactionMs: 600, quietMs: 150, capMs: 2000 });
const RECENT_FRAMES = 16;
/** A screen capture takes well under a second; one that takes this long is hung and is killed. */
export const CAPTURE_TIMEOUT_MS = 5000;
/** After a capture hangs, the screen is not captured for this long, doubling per hang up to the cap; a capture resets it. */
export const HUNG_PAUSE = Object.freeze({ firstMs: 5000, capMs: 60000 });
/** The largest overlay SVG a record keeps whole (a larger one is recorded by its size). */
const MAX_SVG_RECORD = 200_000;
/** Reading an application's accessibility tree takes a moment (one helper run over the session's bus). */
const ELEMENT_TIMEOUT_MS = 15000;
/**
 * This driver's own helpers: the tree (./atspi.py), the focused window (./focused-window.py) and the window stacking
 * order (./window-stack.py), which the tree does not carry. In an Electron app they are unpacked beside its asar
 * archive (electron-builder asarUnpack): python3 reads files, not the archive.
 */
const helper = name => path.join(path.dirname(fileURLToPath(import.meta.url)), name).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const FOCUS_HELPER = helper('focused-window.py');
const A11Y_HELPER = helper('atspi.py');
const STACK_HELPER = helper('window-stack.py');
/** A frame is stale when this many 4×4 cells of its 320 px glance changed (a caret blink moves one or two). */
export const STALE_CELLS = 4;
/** The pointer verbs that press a window, and so give it the keyboard on a desktop whose window manager focuses a click. */
const CLICK_VERBS = Object.freeze(['click', 'double_click', 'triple_click', 'right_click']);
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 409, ...extra });
const sleeper = ms => new Promise(r => setTimeout(r, ms));

/**
 * The screen: capture this computer, crop to the monitor, scale to the frame an agent sees. → { init(), grab(), frame(img) }.
 * `monitor` is 'primary' (default), a monitor index, or 'all' (the whole desktop).
 */
export function createScreen({ exec: run = runFile, find = which, platform = process.platform, env = process.env, monitor = 'primary', maxEdge = MAX_EDGE, spawn = spawnChild, now = Date.now, hungPause = HUNG_PAUSE, masks = () => [], installHints = {} } = {}) {
    // Every tool runs in the host's graphical session as `env` names it (DISPLAY, WAYLAND_DISPLAY), never another.
    const exec = (file, args, opts = {}) => run(file, args, { env, timeout: CAPTURE_TIMEOUT_MS, ...opts });
    let capture = null, monitors = [], region = null, desktop = null, problem = null, tmp = null;
    // One capture process at a time for this screen: the platform link's stream, a page and an action's settle loop
    // take their turns, so a hung tool holds one process, never one per caller.
    let turn = Promise.resolve(), pausedUntil = 0, pauseMs = 0;
    const oneAtATime = f => { const r = turn.then(f); turn = r.catch(() => { }); return r; };
    async function grabDesktop() {
        switch (capture.tool) {
            case 'xwd': {
                const { stdout } = await exec('xwd', ['-root', '-silent'], { binary: true });
                return parseXwd(new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength));
            }
            case 'grim': {
                const { stdout } = await exec('grim', ['-t', 'ppm', '-'], { binary: true });
                return parsePpm(new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength));
            }
            case 'gdbus': return portalShot();
            case 'screencapture': {
                tmp ??= await mkdtemp(path.join(os.tmpdir(), 'commandagi-screen-'));
                const file = path.join(tmp, 'frame.png'), c = captureCommand(capture, { display: region?.index ?? 1, file });
                await exec(c.file, c.args);
                const bytes = await readFile(file);
                await rm(file, { force: true });
                return decodePng(new Uint8Array(bytes), inflateSync);
            }
            case 'powershell': {
                const c = captureCommand(capture, { region });
                const { stdout } = await exec(c.file, c.args, { binary: true });
                return parseBmp(new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength));
            }
        }
    }
    /** The xdg-desktop-portal Screenshot call: listen for the answer, ask, read the PNG it names, remove it. */
    async function portalShot() {
        const token = `commandagi_${now().toString(36)}`, { monitor: mon, call } = portalScreenshotCommands(token);
        const listener = spawn(mon.file, mon.args, { stdio: ['ignore', 'pipe', 'ignore'], env });
        try {
            let out = '';
            const answered = new Promise((resolve, reject) => {
                listener.stdout.on('data', d => { out += d; try {
                    const uri = portalAnswer(out, token);
                    if (uri)
                        resolve(uri);
                }
                catch (e) {
                    reject(e);
                } });
                setTimeout(() => reject(Error('the desktop portal did not answer the screenshot call in 10 s')), 10000).unref?.();
            });
            await exec(call.file, call.args);
            const file = fileURLToPath(await answered);
            const bytes = await readFile(file);
            await rm(file, { force: true });
            return decodePng(new Uint8Array(bytes), inflateSync);
        }
        finally {
            listener.kill();
        }
    }
    return {
        get capture() { return capture; },
        get problem() { return problem; },
        get monitors() { return monitors; },
        get region() { return region; },
        async init() {
            // On Wayland grim is preferred where it is installed (wlroots); the desktop portal otherwise.
            capture = captureBackend(platform, env, () => false);
            if (capture.tool === 'gdbus' && await find('grim', env, platform))
                capture = { ...capture, tool: 'grim', format: 'ppm', portal: false };
            if (!capture.tool) {
                problem = capture.reason;
                return this;
            }
            const tool = capture.tool === 'powershell' ? 'powershell' : capture.tool;
            if (!(await find(tool, env, platform))) {
                problem = `${tool} not found on this host: ${installHints[tool] ?? INSTALL_HINT[tool]}`;
                return this;
            }
            const mc = monitorsCommand(capture);
            if (mc)
                monitors = await exec(mc.file, mc.args).then(r => parseMonitors(capture, r.stdout), () => []);
            return this;
        },
        /** One capture of the region the frames show: { img (capture pixels), region (input units) }. */
        async grab() {
            if (problem)
                throw refuse(`this host cannot capture its screen: ${problem}`);
            if (now() < pausedUntil)
                throw refuse(`this host's screen capture hung (${capture.tool} was killed at its timeout); the next one is in ${Math.ceil((pausedUntil - now()) / 1000)} s`);
            // A capture is sensing, not input. A window mapped or unmapped while the tool walks the tree (xwd:
            // "BadWindow") is a moment's race, taken again a few times; any other failure is taken once more; one that
            // hung to its timeout pauses the screen's captures instead.
            const race = e => /BadWindow|X Error/.test(e?.message ?? '');
            const again = async (e, left) => {
                if (/was killed$/.test(e?.message ?? '')) {
                    pauseMs = Math.min(hungPause.capMs, pauseMs ? pauseMs * 2 : hungPause.firstMs);
                    pausedUntil = now() + pauseMs;
                    throw e;
                }
                if (left <= 0)
                    throw e;
                await new Promise(r => setTimeout(r, race(e) ? 80 : 50));
                return oneAtATime(grabDesktop).catch(e2 => again(e2, race(e2) ? left - 1 : 0));
            };
            const img = await oneAtATime(grabDesktop).catch(e => again(e, race(e) ? 4 : 1));
            pauseMs = 0;
            if (!region) {
                // macOS captures one display at its backing scale; the region is that display in points.
                desktop = capture.tool === 'screencapture' ? null : { width: img.width, height: img.height };
                const picked = capture.tool === 'screencapture'
                    ? monitors.find(m => monitor === 'primary' ? m.primary : m.index === Number(monitor)) ?? monitors[0] ?? { x: 0, y: 0, width: img.width, height: img.height, index: 1 }
                    : capture.tool === 'powershell' ? pickRegion(monitors, { width: img.width, height: img.height }, monitor) : pickRegion(monitors, desktop, monitor);
                region = { x: picked.x, y: picked.y, width: picked.width, height: picked.height, ...(picked.index !== undefined ? { index: picked.index } : {}), ...(picked.name ? { name: picked.name } : {}) };
            }
            const cropped = capture.tool === 'xwd' || capture.tool === 'grim' || capture.tool === 'gdbus'
                ? (region.width === img.width && region.height === img.height && !region.x && !region.y ? img : crop(img, region))
                : img;
            // `masks` (input units: an application's own windows) are painted out of every capture, so they are in no
            // frame, settle comparison, stale check or model's view.
            const own = masks();
            let masked = [];
            if (own.length) {
                const sx = cropped.width / region.width, sy = cropped.height / region.height;
                masked = own.map(m => ({ x: (m.x - region.x) * sx, y: (m.y - region.y) * sy, width: m.width * sx, height: m.height * sy }));
                maskImage(cropped, masked);
            }
            return { img: cropped, region, masked };
        },
        /** The frame an agent sees of one capture: scaled, with its id, thumbnail and the region it shows. */
        frame({ img, region: r, masked = [] }) {
            const size = frameSize(img.width, img.height, { maxEdge });
            const image = resize(img, size.width, size.height), thumb = thumbnail(img);
            // A finer grayscale glance (320 px wide) that the stale check compares; kept for the recent frames.
            const glance = thumbnail(image, 320, Math.max(1, Math.round(320 * size.height / size.width)));
            // Where this frame was masked, in the glance's pixels: a stale check leaves those cells out.
            const gs = glance.width / img.width;
            const maskedGlance = masked.map(m => ({ x: Math.floor(m.x * gs) - 1, y: Math.floor(m.y * gs) - 1, width: Math.ceil(m.width * gs) + 2, height: Math.ceil(m.height * gs) + 2 }));
            let png = null;
            return {
                id: frameId(image), width: size.width, height: size.height,
                region: { x: r.x, y: r.y, width: r.width, height: r.height }, captured: { width: img.width, height: img.height },
                image, thumb, glance, masked: maskedGlance, at: new Date(now()).toISOString(),
                png: () => png ??= encodePng(image, deflateSync)
            };
        },
        async close() { if (tmp)
            await rm(tmp, { recursive: true, force: true }).catch(() => { }); }
    };
}

/** What a frame says about itself on the wire (no pixels). */
export const frameMeta = f => ({ id: f.id, width: f.width, height: f.height, region: f.region, captured: f.captured, at: f.at });

/**
 * Who has taken over this computer: { holder: { by, session } | null }. The host lends one (../computer-host.mjs), so
 * the page, the MCP door and the platform link share it; a driver with no host keeps its own.
 */
export function createTakeOver() {
    let holder = null;
    const sessions = new Set();
    return {
        get holder() { return holder; },
        join(s) { sessions.add(s); return () => sessions.delete(s); },
        take(by, session) {
            const before = holder;
            holder = { by, session };
            for (const s of sessions)
                if (s !== session && before?.session !== s)
                    void s.paused(by);
            if (before && before.session !== session)
                void before.session.paused(by);
        },
        give(session, why) {
            if (holder?.session !== session)
                return false;
            const { by } = holder;
            holder = null;
            for (const s of sessions)
                if (s !== session)
                    s.resumed(by, why);
            return true;
        }
    };
}

/**
 * The driver. `services.computer` (the host's, ../computer-host.mjs) lends the overlay, whether it is on for this host
 * and the code evaluator for `annotate { code }`. A driver with no host has none of them: no overlay, no sandbox
 * screens, and a take-over of its own.
 *
 * For an application that drives the desktop of the person at it (Computatrum, through `openComputer`):
 * - `masks()` → rects (input units) of the application's own windows, painted out of every capture;
 * - `readers` → { darwin, win32 }: the programs that read the accessibility tree there (atspi.py's contract);
 * - `installHints` → how to install a tool those messages name;
 * - `paste`: long or non-ASCII text goes through the clipboard on Linux (and the clipboard is put back);
 * - `pointer` → { park, hider, fallback }: an action puts the person's pointer back where it was (`park`), hiding the
 *   sprite for the jump (`hider`); `fallback()` reads the pointer where the input tool cannot. A pointer that is not
 *   where the action left it was moved by the person: it stays, and the answer says `displaced`;
 * - `focusGuard: false`: actions are not refused when the focused window is not the one the session pinned;
 * - `skipApps`: applications left out of the tree an agent is given; `treeMax`: the most nodes the reader returns;
 * - `typeDelayMs`: xdotool's delay between typed characters.
 */
export function createComputer({ exec: run = runFile, find = which, platform = process.platform, env: baseEnv = process.env, now = Date.now, sleep = sleeper, idleMs, settle = SETTLE, spawn = spawnChild, hungPause = HUNG_PAUSE, masks = () => [], readers = {}, installHints = {}, paste = false, pointer: pointerOptions = null, focusGuard = true, skipApps = [], treeMax = null, typeDelayMs = null } = {}) {
    const hint = tool => installHints[tool] ?? INSTALL_HINT[tool];
    // Each session uses its declared sandbox display, or the explicitly opened host computer.
    const ownTakeOver = createTakeOver();
    const screenTakeOvers = new Map();
    return {
        async open({ channel, unit, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onFrame = null, onDrawing = () => { }, services = {} }) {
            if (config.display !== undefined)
                throw Object.assign(Error('display is declared on the unit computer channel, never in open_channel config'), { status: 422 });
            const display = channel?.config?.display;
            const computer = services.computer ?? {};
            if (display === undefined && computer.isSandboxUnit?.(unit?.key))
                throw refuse('sandbox computer channel has no display; it cannot use the owner display');
            if (display !== undefined && (typeof display !== 'string' || !/^:\d+$/.test(display)))
                throw Object.assign(Error('computer channel display must name a private X11 display (:number)'), { status: 422 });
            // A declared display never borrows the owner's bus, overlay, Xauthority or graphical environment.
            if (display !== undefined && !computer.screenEnvironment)
                throw refuse('this host has no sandbox screen manager');
            const env = display === undefined ? baseEnv : computer.screenEnvironment(display, unit?.key);
            const exec = (file, args, opts = {}) => run(file, args, { env, ...opts });
            const host = display === undefined ? computer : {};
            if (display !== undefined && !screenTakeOvers.has(display)) screenTakeOvers.set(display, createTakeOver());
            const hands = display === undefined ? host.takeOver ?? ownTakeOver : screenTakeOvers.get(display);
            const input = { ...inputBackend(platform, env), ...(typeDelayMs !== null ? { typeDelayMs } : {}) };
            let inputProblem = input.tool ? null : input.reason;
            if (input.tool) {
                const tools = input.tool === 'osascript' ? ['osascript', 'cliclick'] : [input.tool];
                for (const t of tools)
                    if (!inputProblem && !(await find(t, env, platform)))
                        inputProblem = `${t} not found on this host: ${hint(t)}`;
            }
            // The clipboard tools for pasting text on Linux (xclip on X11, wl-copy and wl-paste on Wayland); without them text is typed.
            const pasteTools = !paste ? false : input.tool === 'xdotool' ? !!(await find('xclip', env, platform)) : input.tool === 'ydotool' ? !!(await find('wl-copy', env, platform) && await find('wl-paste', env, platform)) : false;
            // Grounding: the tree this computer's applications expose, read by a helper over the session's own bus.
            const a11y = accessibilityBackend(platform, { readers });
            // A desktop screen has its own session bus with AT-SPI; a bare screen has none, and never the owner's.
            let a11yProblem = display !== undefined && !env.DBUS_SESSION_BUS_ADDRESS ? 'this sandbox screen has no accessibility bus (add it with --desktop)' : a11y.tool ? null : a11y.reason;
            if (a11y.tool && !a11yProblem && !(await find(a11y.tool, env, platform)))
                a11yProblem = `${a11y.tool} not found on this host: ${hint(a11y.tool)}`;
            const screen = await createScreen({ exec: run, find, platform, env, monitor: config.monitor ?? 'primary', maxEdge: Number(config.maxEdge) || MAX_EDGE, spawn, now, hungPause, masks, installHints }).init();
            // The run's own choice (open config `overlay`), else this host's settings.json `computer.overlay`, read now.
            const runOverlay = config.overlay === true || config.overlay === 'on' ? true : config.overlay === false || config.overlay === 'off' ? false : null;
            const overlayOn = async () => runOverlay ?? (await host.overlayOn?.()) ?? false;
            onLog(`computer: input ${input.tool ?? 'none'}${input.session ? ` (${input.session})` : ''}${inputProblem ? ` — ${inputProblem}` : ''} · capture ${screen.capture?.tool ?? 'none'}${screen.problem ? ` — ${screen.problem}` : ''} · tree ${a11yProblem ? 'none' : a11y.helper}${a11yProblem ? ` — ${a11yProblem}` : ''} · overlay ${(await overlayOn()) ? 'on' : 'off'} · disarmed`);
            const unitKey = unit?.key ?? unit?.uid;
            // The session as the take-over sees it: told when a person takes this computer over and when they hand back.
            const me = {};
            const holding = () => hands.holder?.session === me;
            const pausedBy = () => hands.holder && !holding() ? hands.holder.by : null;
            const statusOf = base => hands.holder ? `${base} · ${holding() ? 'taken over' : 'paused'} by ${hands.holder.by}` : base;
            const gate = createArming({ unitKey, onRecord, onStatus: (st, busy) => onStatus(statusOf(st), busy), now, idleMs, label: 'computer input' });
            const report = () => onStatus(statusOf(gate.status), gate.busy);
            const recent = new Map();
            /** The buttons mouse_down holds now (stop and close release them). */
            const held = new Set();
            /** Input actions this session will fire at their own deadline (stop and close cancel them). */
            const timers = new Set();
            let last = null, inflight = null, current = null, drawn = false, sent = null, scheduled = 0, cursorAt = null, cursorRun = 0, pointerAt = null;
            /** The last accessibility tree an answer named (`{ elements, frame }`): press and set_text act on its ids. */
            let tree = null, pinnedWindow = null, pinnedFocus = null, nextElementId = 1;
            /** The last window stack read (front first, with each window's class): the evidence that a window the action
             *  names belongs to the application that holds the keyboard. */
            let lastStack = null;
            /** The window id a click gave the keyboard (the input tool's own answer), so keys follow the click. */
            let clickFocus = null;
            async function focusedWindow() {
                try {
                    let stdout;
                    if (platform === 'linux') {
                        ({ stdout } = await exec('python3', [FOCUS_HELPER, ...(input.session === 'x11' ? [] : ['--atspi'])], { timeout: CAPTURE_TIMEOUT_MS }));
                    } else if (platform === 'darwin') {
                        ({ stdout } = await exec('osascript', ['-e', 'tell application "System Events"', '-e', 'set p to first application process whose frontmost is true', '-e', 'return (unix id of p as text) & tab & (name of p) & tab & (name of front window of p)', '-e', 'end tell'], { timeout: CAPTURE_TIMEOUT_MS }));
                        const [id, klass, title] = stdout.trim().split('\t');
                        return id && title ? { id: id + ':' + title, class: klass, title } : null;
                    } else if (platform === 'win32') {
                        ({ stdout } = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public class FocusWindow { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n); }'; $h=[FocusWindow]::GetForegroundWindow(); $t=New-Object Text.StringBuilder 512; $c=New-Object Text.StringBuilder 256; [void][FocusWindow]::GetWindowText($h,$t,512); [void][FocusWindow]::GetClassName($h,$c,256); @{id=$h.ToString();title=$t.ToString();class=$c.ToString()} | ConvertTo-Json -Compress`], { timeout: CAPTURE_TIMEOUT_MS }));
                    } else return null;
                    const f = JSON.parse(stdout);
                    return f.id ? f : null;
                } catch { return null; }
            }
            const windowMatches = (pattern, f) => f && (matchesComputerText(pattern, f.title) || matchesComputerText(pattern, f.class));
            /**
             * The focused window, only when it is an application's. A window manager's own window (Xfwm4's frame, or
             * Openbox's focus proxy, which stands in for "nothing is focused yet") is not an application: its typing
             * goes nowhere and its shortcuts belong to the manager, so it is never a target and never the pin.
             */
            const appWindow = f => f && f.application !== false ? f : null;
            /**
             * The application's own popup menu holds the keyboard while it is open (a GTK menu is an override-redirect
             * window, and no manager manages it). It takes no typing of its own and belongs to the application — its
             * class is the pin's class — so an action aimed at the window the observation showed still goes. Without
             * this, every action after the first menu was refused as a focus mismatch (measured: `settings` failed
             * both runs on 2026-10-27 when the click that dismissed the menu was never sent).
             */
            const popupOfApp = (f) => !!f?.popup && !!f.class && f.class === pinnedWindow?.class;
            /**
             * The focused window's id as the input tool itself reports it. The tree helper is a Python program: its
             * interpreter start took 42 ms of an input's path on an idle machine and 143 ms on a loaded one, which is
             * most of a realtime deadline. This is one X request in a C program instead, so an input reads the focus
             * twice only when the answer changed since the window was pinned.
             */
            async function focusedId() {
                if (platform !== 'linux' || input.tool !== 'xdotool') return null;
                try {
                    return (await exec('xdotool', ['getwindowfocus'], { timeout: CAPTURE_TIMEOUT_MS })).stdout.trim() || null;
                } catch { return null; }
            }
            /** The real pointer now (input units), or null where neither the input tool nor `pointer.fallback` can say. */
            async function queryPointer() {
                const q = pointerQueryCommand(input);
                if (!q) {
                    try { return (await pointerOptions?.fallback?.()) ?? null; } catch { return null; }
                }
                try { return q.parse((await exec(q.file, q.args, { timeout: 2000 })).stdout); } catch { return null; }
            }
            async function pinWindow() {
                if (pinnedWindow) return;
                // The pin's own id is the titled parent; the input tool names the focused window (on a bare X server that
                // is the window's child), so the check can tell "still the same focus" cheaply. The helper is the slow
                // read, and focus may move inside it: an id read only after it could be another window's, which the
                // fast check would then accept as this pin's. So the id is read on both sides of the helper, and only an
                // id unchanged across the helper's answer is the window the helper named. Otherwise there is no fast
                // path and every input asks the helper, exactly as before it existed.
                const before = await focusedId();
                // A screen whose window manager has focus (a fresh desktop, before any app opens) has no application
                // window to pin. The next read pins the first one it finds, rather than naming the manager's frame.
                pinnedWindow = appWindow(await focusedWindow());
                const after = await focusedId();
                pinnedFocus = pinnedWindow && before !== null && before === after ? after : null;
            }
            /**
             * A click gives its window the keyboard, as a desktop's window manager does, so the session follows it: the
             * actions after the click type into the window the agent just clicked. Without this, a second window (the
             * terminal task's own terminal) keeps the keys, and a click in the other window cannot reach it at all.
             * The input tool's own answer is one X request; the tree helper is a Python start, too slow for a click.
             */
            async function followClick() {
                const focus = await focusedId();
                if (focus === null || focus === pinnedFocus || focus === clickFocus) return;
                clickFocus = focus;
                onLog(`computer: the click moved the keyboard to window ${focus}`);
            }
            async function guardFocus(action) {
                const target = action.window ?? config.window;
                if (!target && pinnedWindow && pinnedFocus) {
                    const id = await focusedId();
                    // The same focus the pin saw, or the window the last click gave the keyboard. Another window, or the
                    // same titled parent under a moved focus, differs and takes the helper's path below, which answers
                    // exactly as it did before.
                    if (id !== null && (id === pinnedFocus || id === clickFocus)) return null;
                }
                const raw = await focusedWindow(), focused = appWindow(raw);
                if (target ? windowMatches(target, focused) : focused && pinnedWindow?.id === focused.id) return null;
                // The window an action names is the one the observation showed in front; the keyboard can be held by
                // another window of the same application — its own menu, which is an override-redirect window and so
                // takes no typing of its own. The WM_CLASS both windows declare is what says they are one application:
                // the action still reaches the application the observation showed. Measured on `settings` (2026-10-27):
                // after the Tools menu opened, every click named the popup ('desk-apps.py') while the frame kept the
                // keyboard, and each one was refused as a focus mismatch, so the menu item was never clicked.
                const named = target ? lastStack?.windows?.find((w) => matchesComputerText(target, w.title)) : null;
                const sameApp = focused && (popupOfApp(focused) || (!!named?.class && !!focused.class && named.class === focused.class));
                if (sameApp) return null;
                // A pointer action is aimed by the frame's pixels, not by the keyboard: on a desktop where the only
                // focused window is the manager's own, clicking a panel launcher or a desktop icon is how an application
                // starts, so the click is sent. Naming a window still requires that window to have focus, and a pin
                // still has to hold, so nothing about an application's own focus is loosened.
                if (!target && !pinnedWindow && POINTER_VERBS.includes(action.verb) && raw && raw.application === false) return null;
                onRecord({ src: 'operator', kind: 'note', text: `${action.verb} not sent: focus_mismatch` });
                return { ok: false, refused: 'focus_mismatch', status: 'refused', focused, target: target ?? pinnedWindow, text: focused || !raw ? 'The target window does not have focus, or focus is unknown. Nothing was sent.' : `No application window has focus (the window manager's own window "${raw.title || raw.class || 'window manager'}" does). Name the window to type into. Nothing was sent.` };
            }
            async function ocr(region) {
                if (!last || !(await find('tesseract', env, platform))) return null;
                const dir = await mkdtemp(path.join(os.tmpdir(), 'commandagi-ocr-'));
                try {
                    const img = region ? crop(last.image, region) : last.image;
                    const file = path.join(dir, 'region.png');
                    await writeFile(file, encodePng(img, deflateSync));
                    const { stdout } = await exec('tesseract', [file, 'stdout', '--psm', '11'], { timeout: CAPTURE_TIMEOUT_MS });
                    return stdout.trim().slice(0, 8000);
                } catch { return null; }
                finally { await rm(dir, { recursive: true, force: true }); }
            }
            async function observe({ region = null, wantText } = {}) {
                const raw = await focusedWindow(), focused = appWindow(raw);
                let outline = null, problem = null;
                try { outline = await elements(focused); } catch (e) { problem = e.message; tree = null; }
                let text = outline?.elements.map(e => [e.name, e.value].filter(Boolean).join(' ')).join('\n') || null;
                const needsOcr = !text || (wantText !== undefined && !matchesComputerText(wantText, text, true));
                const ocrText = needsOcr ? await ocr(region) : null;
                if (ocrText) text = [text, ocrText].filter(Boolean).join('\n');
                const url = outline?.elements.find(e => /address|location|url/i.test(e.name) && /^https?:\/\//.test(e.value ?? ''))?.value ?? null;
                const focusText = focused ? `${focused.title} (${focused.class})` : raw ? `none — the window manager's own window ${JSON.stringify(raw.title || raw.class || 'window manager')} has focus, not an application` : 'unknown';
                const summary = `Focused: ${focusText}\nURL: ${url ?? 'unknown'}\n${outline?.text ?? 'Controls: unavailable'}\n${ocrText ? 'OCR: ' + ocrText : ''}`.trim();
                return { status: 'observed', pausedBy: pausedBy(), frame: last ? frameMeta(last) : null, focused: focused?.title ?? null, window: focused, url, elements: outline?.elements ?? [], text, outline: summary, ...(problem ? { problem } : {}), ...(needsOcr && ocrText === null ? { ocr: 'unavailable' } : {}) };
            }
            const needsControls = expect => expect && (expect.text !== undefined || expect.url !== undefined || expect.element !== undefined);
            async function checkExpectation(action, result) {
                if (!action.expect || result.ok === false) return result;
                const detail = needsControls(action.expect);
                const focused = detail ? null : appWindow(await focusedWindow());
                let seen = detail && !action.textRef ? await observe({ region: result.region, wantText: action.expect.text }) : { focused: focused?.title ?? null, window: focused, url: null, text: null, elements: [] };
                const missed = computerExpectationMisses(action.expect, seen, result.changed);
                if (missed.length && !detail && !action.textRef) seen = await observe({ region: result.region });
                const expectation = { ok: missed.length === 0, missed };
                onRecord({ src: 'device', kind: 'reply', verb: 'expect', ...expectation });
                return { ...result, ok: expectation.ok, expectation, ...(missed.length ? { seen } : {}) };
            }
            /** Release `buttons` (and `keys`): recorded before it is sent, sent once, the outcome reported, never assumed. */
            async function release({ keys = [], buttons = [] }, text) {
                const cmds = inputProblem ? [] : releaseCommands(input, { keys, buttons });
                if (!cmds.length)
                    return null;
                onRecord({ src: 'operator', kind: 'command', verb: 'release', keys, buttons, text });
                for (const b of buttons)
                    held.delete(b);
                try {
                    for (const c of cmds)
                        await exec(c.file, c.args);
                    return { keys, buttons, outcome: 'sent' };
                }
                catch (e) {
                    onRecord({ src: 'operator', kind: 'note', text: `release failed (${e.message}); ${[...keys, ...buttons.map(b => `${b} button`)].join(', ')} may still be held: state unknown`, unknown: { keys, buttons } });
                    return { keys, buttons, outcome: 'unknown', error: e.message };
                }
            }
            me.paused = async by => {
                onRecord({ src: 'operator', kind: 'note', text: `paused: ${by} took over this computer; input from this session is refused until they hand back (stop stays allowed)` });
                if (held.size)
                    await release({ buttons: [...held] }, `${by} took over: releasing the buttons this session held`);
                report();
            };
            me.resumed = (by, why) => {
                onRecord({ src: 'operator', kind: 'note', text: `resumed: ${by} ${why ?? 'handed this computer back'}` });
                report();
            };
            const leave = hands.join(me);
            const remember = f => {
                // Only the latest frame keeps its pixels (for the PNG and the changed region); older ones keep their glance.
                if (last && last !== f) {
                    last.image = null;
                    last.png = () => { throw Error('only the latest frame keeps its pixels'); };
                }
                last = f;
                recent.set(f.id, f);
                while (recent.size > RECENT_FRAMES)
                    recent.delete(recent.keys().next().value);
                // A live view gets a frame only when the screen changed: an unchanged one is neither encoded nor sent.
                if (onFrame && sent !== f.id) {
                    sent = f.id;
                    onFrame({ data: toBase64(f.png()), format: 'png', width: f.width, height: f.height, frame: f.id, t: f.at });
                }
                return f;
            };
            const shoot = async () => remember(screen.frame(await screen.grab()));
            /** Wait for the screen to settle after an action (see SETTLE). → { reacted, ms, timedOut, grab } */
            async function settleAfter(before) {
                const t0 = now();
                let prev = before, reacted = false, changedAt = 0, grab = null;
                for (;;) {
                    await sleep(settle.probeMs);
                    grab = await screen.grab();
                    const th = thumbnail(grab.img), t = now() - t0;
                    if (thumbsDiffer(prev, th)) {
                        reacted = true;
                        changedAt = t;
                        prev = th;
                    }
                    else if (reacted && t - changedAt >= settle.quietMs)
                        return { reacted, ms: t, timedOut: false, grab };
                    if (!reacted && t >= settle.reactionMs)
                        return { reacted, ms: t, timedOut: false, grab };
                    if (t >= settle.capMs)
                        return { reacted, ms: t, timedOut: true, grab };
                }
            }
            /**
             * The windows in front, from the window system (docs/computer-use.md § grounding). The tree carries no
             * stacking order, so this is the only witness of a window laid over the one an agent reads. A screen this
             * host cannot read the window system of (Wayland without X, macOS, Windows) answers nothing at all.
             */
            async function windowStack() {
                if (!env.DISPLAY || a11y.platform !== 'linux')
                    return null;
                try {
                    const { stdout } = await exec(a11y.tool, ['-W', 'ignore', STACK_HELPER, JSON.stringify({ op: 'stack' })], { timeout: ELEMENT_TIMEOUT_MS });
                    const raw = JSON.parse(stdout);
                    return raw?.ok === true ? raw : null;
                }
                catch {
                    return null; // no window system to ask: the tree still grounds the action
                }
            }
            /** This computer's accessibility tree, as the elements an agent is given (no arming: it is seeing). */
            async function elements(focused = null, previous = tree, { skipApps: skip = skipApps } = {}) {
                if (a11yProblem)
                    throw refuse(`this host cannot read its accessibility tree: ${a11yProblem}`);
                const frame = last ?? await shoot().catch(() => null);
                const [{ stdout }, stack] = await Promise.all([
                    exec(a11y.tool, accessibilityArgs(a11y, A11Y_HELPER, { op: 'tree', ...(treeMax ? { max: treeMax } : {}) }), { timeout: ELEMENT_TIMEOUT_MS }),
                    windowStack()
                ]);
                let raw;
                try {
                    raw = JSON.parse(stdout);
                }
                catch {
                    throw Object.assign(Error('the accessibility tree helper answered something that is not JSON'), { status: 502 });
                }
                if (stack) lastStack = stack;
                if (raw?.ok === true && skip.length)
                    raw.elements = (raw.elements ?? []).filter(e => !skip.some(a => (e.app ?? '').toLowerCase() === a.toLowerCase()));
                if (focused) {
                    const root = raw.elements?.find(e => ['frame', 'window', 'dialog'].includes(e.role) && e.name === focused.title);
                    raw.elements = root ? raw.elements.filter(e => e.path === root.path || e.path.startsWith(root.path + '/')) : [];
                }
                tree = elementsFromTree(raw, { frame, stack });
                for (const item of tree.elements) {
                    const retained = previous?.elements.find(e => e.path === item.path && e.role === item.role && e.name === item.name && e.app === item.app);
                    item.id = retained?.id ?? `e-${nextElementId++}`;
                }
                // The answer's focus names an element id, so it is read after the ids are the answer's own.
                tree.focus = tree.elements.find(e => e.focused)?.id ?? null;
                const text = elementsText(tree);
                onRecord({ src: 'device', kind: 'reply', verb: 'elements', count: tree.elements.length, truncated: tree.truncated, ...(tree.focus ? { focus: tree.focus } : {}), ...(tree.stacking ? { stacking: tree.stacking } : {}), ...(frame ? { frame: frame.id } : {}) });
                return { status: 'elements', count: tree.elements.length, truncated: tree.truncated, elements: tree.elements, focus: tree.focus, ...(tree.stacking ? { stacking: tree.stacking } : {}), text, rule: coordinateRule(frame ? frameMeta(frame) : null), frame: frame ? frameMeta(frame) : null };
            }
            /**
             * An element's own action: its accessible action (press) or its editable text (set_text). It reaches no
             * pointer and no key, so it needs no input tool; it is recorded before it is sent, armed and paced like any
             * other action, and what the screen changed is measured when this host can capture it.
             */
            async function driveElement(action) {
                if (a11yProblem)
                    throw refuse(`this host cannot read its accessibility tree: ${a11yProblem}`);
                if (!tree)
                    throw refuse('read elements first: press and set_text act on the ids of the latest elements answer');
                const previousTree = tree;
                const element = elementFor(tree.elements, action.element, action.verb);
                // The frame before, kept beside `last` only for this action's comparison (as an input action's is).
                const before = screen.problem ? null : screen.frame(await screen.grab());
                if (focusGuard && input.tool && env.GDK_BACKEND !== 'broadway') {
                    const refusal = await guardFocus(action);
                    if (refusal) return refusal;
                }
                const op = { op: action.verb, path: element.path, role: element.role, name: element.name, ...(action.verb === 'set_text' ? { text: action.text } : {}) };
                onRecord({ src: 'operator', kind: 'command', verb: action.verb, element: element.id, role: element.role, name: element.name, ...(action.text !== undefined ? { text: action.text } : {}), ...(before ? { frame: before.id } : {}) });
                inflight = new AbortController();
                current = action;
                let answer;
                try {
                    const { stdout } = await exec(a11y.tool, accessibilityArgs(a11y, A11Y_HELPER, op), { timeout: ELEMENT_TIMEOUT_MS, signal: inflight.signal });
                    answer = JSON.parse(stdout);
                }
                catch (e) {
                    // The helper ran (or was cut short): what reached the application is not known, and nothing is retried.
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} on ${element.id} failed (${e.message}); what reached the application is unknown, not retried` });
                    throw Object.assign(Error(`${action.verb} on ${element.id} (${element.role} ${JSON.stringify(element.name)}) failed: ${e.message}; what reached the application is unknown, not retried`), { status: 502 });
                }
                finally {
                    inflight = null;
                    current = null;
                }
                if (answer?.ok !== true) {
                    // The helper checked the place before it acted and refused: the element is unchanged.
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} on ${element.id} was refused (${answer?.reason ?? 'the element did not take it'}); nothing was sent` });
                    throw Object.assign(Error(`${action.verb} on ${element.id} (${element.role} ${JSON.stringify(element.name)}) was refused: ${answer?.reason ?? 'the element did not take it'}; nothing was sent`), { status: 422 });
                }
                // The ids named the tree as it was: an action may have changed it, so the next one reads it again.
                tree = null;
                const note = 'the tree was read again; ids are retained only for the same observed path, role and name';
                if (!before) {
                    if (!action.textRef && needsControls(action.expect)) tree = previousTree;
                    else await elements(null, previousTree).catch(() => { tree = null; });
                    return { status: 'sent', changed: null, region: null, settle: null, frame: last ? frameMeta(last) : null, element: element.id, note: 'this host cannot capture its screen, so what changed is unknown; ' + note };
                }
                const s = await settleAfter(before.thumb);
                const after = remember(screen.frame(s.grab));
                const moved = changedRegion(before.image, after.image), region = moved && !(moved.width <= 8 && moved.height <= 40) ? moved : null;
                const result = { status: 'sent', changed: !!region, region, settle: { reacted: s.reacted, ms: s.ms, timedOut: s.timedOut }, frame: frameMeta(after), element: element.id, note };
                onRecord({ src: 'device', kind: 'reply', verb: action.verb, element: element.id, changed: result.changed, ...(region ? { region: { x: region.x, y: region.y, width: region.width, height: region.height } } : {}), settleMs: s.ms, frame: after.id });
                // A detailed expectation reads the post-settle tree itself. Retain the prior identities until that read.
                if (!action.textRef && needsControls(action.expect)) tree = previousTree;
                else await elements(appWindow(await focusedWindow()), previousTree).catch(() => { tree = null; });
                return result;
            }
            /**
             * Send one input action. `settle` (default): capture before, wait for the screen to settle, capture after
             * and answer what changed. Without it a scheduled action answers "sent, change unknown": a realtime loop
             * observes with its own frame stream, and a settle here would delay the next deadline. `recorded` says the
             * command is already in the run (a scheduler records it when it takes the deadline, before any send).
             * A click planned on an element (`element`) is aimed at the middle of that element's rect now.
             */
            async function drive(action, { settle = true, recorded = false, lateByMs = null } = {}) {
                if (action.verb === 'click' && action.element) {
                    const el = tree?.elements.find(e => e.id === action.element);
                    if (!el?.rect) throw refuse('read observe first: this element has no current click target');
                    action = { ...action, x: Math.round(el.rect.x + el.rect.width / 2), y: Math.round(el.rect.y + el.rect.height / 2), basis: tree.frame?.id };
                }
                if (ELEMENT_VERBS.includes(action.verb))
                    return driveElement(action);
                if (inputProblem)
                    throw refuse(`this host cannot send input: ${inputProblem}`);
                // Only the Linux input tools can press and release around a wait; the others send a tap and would
                // silently drop the hold the caller asked for.
                if (action.holdMs && !['xdotool', 'ydotool'].includes(input.tool))
                    throw refuse(`${action.verb} cannot hold a key with ${input.tool}: send taps instead`);
                if (action.x !== undefined && !last)
                    throw refuse('take a screenshot first: coordinates are pixels of the latest frame', { status: 422 });
                const reference = action.basis ? recent.get(action.basis) : last;
                if (action.basis && !reference)
                    throw refuse(`frame ${action.basis} is not one of the last ${RECENT_FRAMES} frames of this session; take a screenshot`, { stale: true });
                // Without a settle the frame before is only taken to refuse a stale one; a scheduled action owes no diff.
                const before = settle || action.basis ? screen.frame(await screen.grab()) : null;
                if (action.basis && changedCells(reference.glance, before.glance, { ignore: [...(reference.masked ?? []), ...(before.masked ?? [])] }) >= STALE_CELLS) {
                    remember(before);
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} not sent: the screen changed since frame ${action.basis} (now ${before.id})` });
                    throw refuse(`stale: the screen changed since frame ${action.basis}; look at frame ${before.id} and decide again (nothing was sent)`, { stale: true, frame: frameMeta(before) });
                }
                const refusal = focusGuard ? await guardFocus(action) : null;
                if (refusal) return refusal;
                const mapped = inInputUnits(action, reference, toInput);
                // Long or non-ASCII text is pasted where `paste` is on (typing it key by key is slow and remaps a keycode
                // per odd character): the clipboard is set, the paste key sent, and what it held put back after.
                const pasting = mapped.verb === 'type' && pasteTools && !action.textRef && pastes(mapped.text) ? pasteCommands(input, mapped.text) : null;
                const cmds = pasting ? [pasting.set, pasting.paste] : commandsFor(input, mapped);
                let heldClipboard = null;
                if (pasting) {
                    try { heldClipboard = (await exec(pasting.get.file, pasting.get.args, { timeout: 2000 })).stdout; } catch { heldClipboard = ''; }
                }
                // The person's pointer: read before the jump and hidden for it, where the driver parks it.
                const parked = mapped.x !== undefined && mapped.verb !== 'move' && pointerOptions?.park ? await queryPointer() : null;
                if (parked) await pointerOptions.hider?.hide?.();
                let displaced = false;
                const at = mapped.x === undefined ? {} : { input: mapped.verb === 'drag' ? { x: mapped.x, y: mapped.y, toX: mapped.toX, toY: mapped.toY } : { x: mapped.x, y: mapped.y } };
                if (!recorded)
                    onRecord({ src: 'operator', kind: 'command', ...action, ...(action.textRef ? { text: action.textRef } : {}), ...(reference ? { frame: reference.id } : {}), ...at });
                void drawCursor(action, reference ?? last);
                inflight = new AbortController();
                current = action;
                try {
                    for (const c of cmds)
                        await exec(c.file, c.args, { signal: inflight.signal, ...(c.input !== undefined ? { input: c.input } : {}), ...(c.quiet ? { quiet: true } : {}) });
                    if (action.verb === 'mouse_down')
                        held.add(action.button);
                    if (action.verb === 'mouse_up')
                        held.delete(action.button);
                }
                catch (e) {
                    if (action.textRef) e = Error('private input failed');
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} failed (${e.message}); what reached the computer is unknown, not retried` });
                    throw Object.assign(Error(`${action.verb} failed: ${e.message}; not retried`), { status: 502 });
                }
                finally {
                    inflight = null;
                    current = null;
                    if (parked) {
                        const landed = mapped.verb === 'drag' ? { x: mapped.toX, y: mapped.toY } : { x: mapped.x, y: mapped.y };
                        const nowAt = held.size ? landed : await queryPointer();
                        // Where the action left it: put it back. Anywhere else: the person took it, and it stays theirs.
                        if (nowAt && (Math.abs(nowAt.x - landed.x) > 6 || Math.abs(nowAt.y - landed.y) > 6)) displaced = true;
                        else if (!held.size) {
                            const m = pointerMoveCommand(input, parked.x, parked.y);
                            if (m) await exec(m.file, m.args).catch(e => onLog(`computer: the pointer could not be put back: ${e.message}`));
                        }
                        await pointerOptions.hider?.show?.();
                    }
                }
                if (mapped.x !== undefined) pointerAt = mapped.verb === 'drag' ? { x: mapped.toX, y: mapped.toY } : { x: mapped.x, y: mapped.y };
                // A click is where the agent acted: the session follows the window that took the keyboard from it, so the
                // keys after a click reach the window it clicked rather than the one the session opened on.
                if (CLICK_VERBS.includes(action.verb))
                    await followClick();
                if (!settle) {
                    const late = lateByMs === null ? {} : { lateByMs };
                    const result = { status: 'sent', changed: null, region: null, settle: null, frame: last ? frameMeta(last) : null, scheduled: true, ...late,
                        note: 'sent at its deadline; the frame stream observes this computer, so what changed is unknown' };
                    onRecord({ src: 'device', kind: 'reply', verb: action.verb, changed: null, settleMs: null, scheduled: true, ...late, frame: last?.id ?? null });
                    return result;
                }
                const s = await settleAfter(before.thumb);
                if (pasting && heldClipboard !== null)
                    exec(pasting.set.file, pasting.set.args, { input: heldClipboard, quiet: true, timeout: 2000 }).catch(e => onLog(`computer: the clipboard could not be put back: ${e.message}`));
                const after = remember(screen.frame(s.grab));
                // A change one cell wide and at most 40 px tall is a text caret blinking, not what the action did.
                const moved = changedRegion(before.image, after.image), region = moved && !(moved.width <= 8 && moved.height <= 40) ? moved : null;
                const result = { status: 'sent', changed: !!region, region, settle: { reacted: s.reacted, ms: s.ms, timedOut: s.timedOut }, frame: frameMeta(after), ...(parked ? { parked, displaced } : {}) };
                onRecord({ src: 'device', kind: 'reply', verb: action.verb, changed: result.changed, ...(region ? { region: { x: region.x, y: region.y, width: region.width, height: region.height } } : {}), settleMs: s.ms, frame: after.id });
                return result;
            }
            /**
             * Keep an input action's deadline here, not in the caller: the caller is answered at once and can decide
             * the next action (or take a frame) while this timer waits. The command is recorded when the deadline is
             * taken, before any send; the send is one under the gate, once, never retried. `stop` cancels a timer
             * that has not fired, so safing does not race a scheduled key.
             */
            function schedule(action, at) {
                if (!gate.armed)
                    throw refuse('computer input is disarmed: arm it first (the commandagi page, or arm under a standing grant)', { safety: true });
                const id = `s-${++scheduled}`, inMs = at - now();
                onRecord({ src: 'operator', kind: 'command', ...action, ...(action.textRef ? { text: action.textRef } : {}), at, scheduled: id });
                const pending = { action, at };
                const due = () => {
                    // A timer keeps its own clock, not the wall clock: it can wake a millisecond before `at` (a send the
                    // driver recorded with lateByMs -1, 2026-11-03). The deadline is "not before", so it waits out the rest.
                    if (now() < at) {
                        pending.timer = setTimeout(due, at - now());
                        pending.timer.unref?.();
                        return;
                    }
                    timers.delete(pending);
                    const lateByMs = now() - at;
                    gate.act(async () => checkExpectation(action, await drive(action, { settle: false, recorded: true, lateByMs }))).catch(e => {
                        onRecord({ src: 'operator', kind: 'note', text: `${action.verb} scheduled for ${new Date(at).toISOString()} was not sent (${e.message}); nothing reached this computer` });
                    });
                };
                pending.timer = setTimeout(due, Math.max(0, inMs));
                pending.timer.unref?.();
                timers.add(pending);
                return { status: 'scheduled', id, at, inMs, note: 'the session fires it at its deadline and records the send; the answer to this call says nothing about landing' };
            }
            /** Cancel every timer that has not fired: recorded, so a cancelled input is evidence too. */
            function cancelTimers(why) {
                for (const pending of timers) {
                    clearTimeout(pending.timer);
                    onRecord({ src: 'operator', kind: 'note', text: `${why}: the ${pending.action.verb} scheduled for ${new Date(pending.at).toISOString()} was cancelled before it was sent` });
                }
                timers.clear();
            }
            /**
             * Draw the cursor travelling to the action's target (docs/computer-use.md § the overlay cursor). It only
             * draws: the caller does not await it, an error in it is logged and dropped, and the input is sent at its
             * own time whatever this does. It stands aside while an annotation is up and ends when the next action,
             * an annotation or stop starts.
             */
            async function drawCursor(action, frame) {
                const run = ++cursorRun;
                try {
                    if (!frame || action.x === undefined || !POINTER_VERBS.includes(action.verb) || !host.overlay || !(await overlayOn()) || drawn)
                        return;
                    const reduced = config.reducedMotion === true || (config.reducedMotion === undefined && (await host.reducedMotion?.()) === true);
                    const stops = action.verb === 'drag' && action.toX !== undefined ? [{ x: action.x, y: action.y }, { x: action.toX, y: action.toY }] : [{ x: action.x, y: action.y }];
                    const size = { width: frame.width, height: frame.height };
                    for (const to of stops) {
                        const frames = cursorFrames(cursorAt, to, { reducedMotion: reduced }), t0 = now();
                        cursorAt = to;
                        for (let i = 0; i < frames.length; i++) {
                            const f = frames[i], wait = f.at - (now() - t0);
                            if (wait > 0)
                                await sleep(wait);
                            // A frame that is already late is skipped, except the last: the cursor always ends on the target.
                            else if (i < frames.length - 1 && frames[i + 1].at <= now() - t0)
                                continue;
                            if (run !== cursorRun || drawn)
                                return;
                            await host.overlay.show({ svg: cursorSvg(f, size), region: frame.region, ttlMs: i === frames.length - 1 ? undefined : 400 });
                        }
                        if (run !== cursorRun)
                            return;
                    }
                    await host.overlay.clear();
                }
                catch (e) {
                    onLog(`computer: the overlay cursor stopped: ${e.message}`);
                }
            }
            async function annotate(action) {
                if (!(await overlayOn()))
                    throw refuse('the screen overlay is off for this run: settings.json computer.overlay turns it on for this host, open_channel config overlay for a run');
                if (!host.overlay)
                    throw refuse('this host has no screen overlay');
                cursorRun++;
                const frame = last ?? await shoot();
                let graph = action.drawing ?? EMPTY_DRAWING;
                if (action.code !== undefined) {
                    if (!host.evaluateDrawing)
                        throw refuse('this host cannot evaluate drawing code; send the drawing (its op graph)');
                    graph = await host.evaluateDrawing(action.code);
                }
                const sent = graph;
                graph = await vectorizeBitmaps(graph, node => host.bitmapPixels?.(node) ?? null);
                const svg = drawingToSvg(graph, { width: frame.width, height: frame.height });
                onRecord({ src: 'operator', kind: 'command', verb: 'annotate', nodes: Object.keys(graph.nodes).length, frame: frame.id, ...(action.ttlMs ? { ttlMs: action.ttlMs } : {}) });
                try {
                    await host.overlay.show({ svg, region: frame.region, ttlMs: action.ttlMs });
                }
                catch (e) {
                    onRecord({ src: 'operator', kind: 'note', text: `annotate failed: ${e.message}; the overlay shows nothing new` });
                    throw Object.assign(Error(`annotate failed: ${e.message}`), { status: 502 });
                }
                // The drawing as shown is recorded too, so a person watching the run sees what the agent drew.
                drawn = true;
                onRecord({ src: 'device', kind: 'reply', verb: 'annotate', frame: frame.id, ...(svg.length <= MAX_SVG_RECORD ? { svg } : { bytes: svg.length }) });
                // The run keeps the drawing's code as a .draw.tsx (its recorder writes the file: drawing-overlay.js drawingEvidence).
                // A drawing sent as an op graph is kept as the code that declares it (draw-code.js); one code cannot say is a note.
                const t = new Date(now()).toISOString();
                if (action.code !== undefined)
                    onDrawing({ code: action.code, frame: frame.id, t });
                else if (action.drawing !== undefined) {
                    const kept = drawCode(sent, { size: { width: frame.width, height: frame.height } });
                    if (kept.kind === 'ok')
                        onDrawing({ code: kept.text, frame: frame.id, t });
                    else
                        onRecord({ src: 'operator', kind: 'note', text: `the drawing is not kept as code: ${kept.reason}` });
                }
                return { status: 'drawn', nodes: Object.keys(graph.nodes).length, frame: frame.id, svg };
            }
            return {
                get status() { return statusOf(gate.status); },
                get armed() { return gate.armed; },
                get busy() { return gate.busy; },
                get frame() { return last ? frameMeta(last) : null; },
                /** Why this session cannot send input, capture or read the tree (null where it can). */
                get problems() { return { input: inputProblem, capture: screen.problem, tree: a11yProblem }; },
                /** Where this session last acted with the pointer, in input units (a parked pointer is back where the person had it). */
                get pointer() { return pointerAt; },
                /** The real pointer now, in input units, or null. */
                realPointer: queryPointer,
                /** A fresh frame with its pixels: { frame, image (RGBA at frame size), png() and jpeg(quality) as base64, rule }. */
                async screenshot() {
                    const f = await shoot();
                    return { frame: frameMeta(f), image: f.image, png: () => toBase64(f.png()), jpeg: (q = 70) => toBase64(encodeJpeg(f.image.data, f.width, f.height, q)), rule: coordinateRule(f) };
                },
                /** The accessibility tree as the elements an agent is given (the `elements` verb, unrecorded as a verb). */
                elements: ({ skipApps: skip } = {}) => elements(null, undefined, skip ? { skipApps: skip } : {}),
                /** The focused window ({ id, title, class, application }) or null. */
                focusedWindow,
                /** Frame pixel ↔ screen point (input units) of the latest frame. */
                toScreen: (x, y) => last ? toInput(x, y, last) : null,
                toFrame: (x, y) => last ? toFrame(x, y, last) : null,
                /** The verbs this session takes and their payload schemas, for the frame it shows now. */
                controls() {
                    const f = last ? { width: last.width, height: last.height } : null;
                    return { verbs: VERBS, schemas: actionSchemas(f, { schedule: true }), rule: coordinateRule(f), frame: last ? frameMeta(last) : null };
                },
                /** The latest frame's PNG (base64), or a new one. */
                async png({ fresh = false } = {}) {
                    const f = fresh || !last ? await shoot() : last;
                    return { frame: frameMeta(f), png: toBase64(f.png()) };
                },
                async send(record) {
                    if (record?.verb === 'arm')
                        return gate.arm(record);
                    if (record?.verb === 'disarm')
                        return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
                    if (record?.verb === 'take_over') {
                        // A proven principal's act (a person's or an agent's, under its grant): the record names who took over.
                        if (!PRINCIPAL.test(record.by ?? ''))
                            throw refuse('taking over a computer names who takes it over (by: person:… or agent:…)', { status: 403 });
                        gate.arm(record);
                        onRecord({ src: 'operator', kind: 'command', verb: 'take_over', by: record.by, text: 'agents on this computer are paused until hand back' });
                        hands.take(record.by, me);
                        report();
                        return { armed: true, takenOver: true, by: record.by };
                    }
                    if (record?.verb === 'hand_back') {
                        if (!holding())
                            throw refuse('this session has not taken over the computer; nothing to hand back');
                        onRecord({ src: 'operator', kind: 'command', verb: 'hand_back', by: record.by ?? hands.holder.by, text: 'agents on this computer may act again' });
                        hands.give(me);
                        gate.disarm(`handed back by ${record.by ?? 'the person'}`);
                        report();
                        return { armed: false, handedBack: true };
                    }
                    const action = validateAction(record, { frame: last ? { width: last.width, height: last.height } : null, schedule: true });
                    if (action.verb === 'screenshot') {
                        await pinWindow();
                        const f = screen.frame(await screen.grab());
                        // The viewer already shows these pixels: say so, and send none.
                        if (action.since === f.id) {
                            if (last?.id !== f.id)
                                remember(f);
                            return checkExpectation(action, { status: 'unchanged', frame: frameMeta(f) });
                        }
                        remember(f);
                        return checkExpectation(action, { status: 'captured', frame: frameMeta(f), png: toBase64(f.png()), rule: coordinateRule(f) });
                    }
                    if (action.verb === 'wait') {
                        const before = last?.image;
                        await sleep(action.ms);
                        const f = await shoot();
                        const region = before ? changedRegion(before, f.image) : null;
                        return checkExpectation(action, { status: 'waited', changed: before ? !!region : null, region, frame: frameMeta(f), ...(record.image === true ? { png: toBase64(f.png()) } : {}) });
                    }
                    if (action.verb === 'observe') {
                        if (!screen.problem) await shoot();
                        await pinWindow();
                        return checkExpectation(action, await observe());
                    }
                    if (action.verb === 'elements') {
                        await pinWindow();
                        return checkExpectation(action, await elements());
                    }
                    if (action.verb === 'annotate')
                        return checkExpectation(action, await annotate(action));
                    const by = pausedBy();
                    if (by) {
                        onRecord({ src: 'operator', kind: 'note', text: `${action.verb} not sent: paused_by_person (${by} has taken over this computer)` });
                        throw refuse(`paused_by_person: ${by} has taken over this computer; input from this session is refused until they hand back (stop stays allowed). Nothing was sent.`, { code: 'paused_by_person', pausedBy: by });
                    }
                    if (record.at !== undefined) {
                        if (!INPUT_VERBS.includes(action.verb))
                            throw refuse(`at: only an input action takes a deadline (${action.verb} does not)`, { status: 422 });
                        return schedule(action, scheduledAt(record.at, { now: now() }));
                    }
                    const r = await gate.act(async () => checkExpectation(action, await drive(action)));
                    // `image: true` (the MCP tool's default) adds the frame after the action as PNG.
                    return record.image === true && last ? { ...r, png: toBase64(last.png()) } : r;
                },
                /**
                 * Safing: disarm now, kill whatever is in flight, release what it may have left held, clear the
                 * overlay. The release is recorded before it is sent and sent once; its outcome is in the answer.
                 */
                async stop(reason) {
                    // A caller may name why (a person's pause); the host's devices call it with nothing, or with a record.
                    const why = typeof reason === 'string' && reason ? reason : 'stop';
                    const cut = current;
                    cancelTimers('stop');
                    inflight?.abort();
                    // What the cut action may have held, and every button mouse_down holds.
                    const may = cut ? mayHold(cut) : { keys: [], buttons: [] };
                    const buttons = [...new Set([...may.buttons, ...held])];
                    const released = may.keys.length || buttons.length
                        ? await release({ keys: may.keys, buttons }, cut ? `${why} cut ${cut.verb} short: releasing what it may have held` : `${why}: releasing the buttons mouse_down held`)
                        : null;
                    gate.disarm(cut ? `${why} · ${cut.verb} was cut short` : why);
                    cursorRun++;
                    const hadCursor = cursorAt !== null;
                    cursorAt = null;
                    if (hadCursor && !drawn)
                        await Promise.resolve(host.overlay?.clear()).catch(() => { });
                    if (drawn) {
                        drawn = false;
                        await host.overlay?.clear().then(() => onRecord({ src: 'device', kind: 'reply', verb: 'annotate', svg: '', text: 'stop cleared the overlay' }), () => { });
                    }
                    return { stopped: true, armed: false, ...(released ? { released } : {}) };
                },
                async close() {
                    const cut = current;
                    cancelTimers('close');
                    inflight?.abort();
                    // A held key (the key verb's holdMs) is released inside its own xdotool call; a close that cuts
                    // that call short must let go of the key, or the next program to read the keyboard inherits it down.
                    const may = cut ? mayHold(cut) : { keys: [], buttons: [] };
                    const buttons = [...new Set([...may.buttons, ...held])];
                    if (may.keys.length || buttons.length)
                        await release({ keys: may.keys, buttons }, cut ? `close cut ${cut.verb} short: releasing what it may have held` : 'close: releasing the buttons mouse_down held');
                    hands.give(me, 'closed the session that had taken this computer over');
                    leave();
                    gate.close();
                    await screen.close();
                }
            };
        }
    };
}
export const { open } = createComputer();

/** The verbs an application's own loop does not send as actions: it reads and arms through the methods below. */
const NOT_ACTIONS = Object.freeze(['screenshot', 'elements', 'observe', 'annotate', 'arm', 'disarm', 'take_over', 'hand_back']);

/**
 * This computer's desktop, for an application that drives it with the person at it (Computatrum): one session of the
 * driver above with no host, so no grants, no platform link, no overlay, no sandbox screens and no take-over by another
 * session. The application arms it when the person starts a task and disarms it when the task ends or pauses; the
 * pacing, the settle loop, the stale check and stop are the driver's. By default the person's pointer is parked, long
 * text is pasted, and an action is not refused for the focused window. `env` names the graphical session;
 * `requireDisplay` (tests) refuses any display but that one, so a test never reaches the person's own session. The
 * driver's other options (`settle`, `masks`, `readers`, `installHints`, `skipApps`, `treeMax`, `typeDelayMs`, `exec`,
 * `find`, `platform`, `now`, `sleep`, `spawn`) pass through. Notes go to `onNote(text)`.
 */
export async function openComputer({ env = process.env, requireDisplay = null, monitor = 'primary', maxEdge = MAX_EDGE, parkPointer = true, cursorHider = null, pointerFallback = null, paste = true, focusGuard = false, onNote = () => { }, ...driver } = {}) {
    if (requireDisplay !== null && env.DISPLAY !== requireDisplay)
        throw refuse(`refusing to open display ${env.DISPLAY ?? '(none)'}: this run may only use ${requireDisplay}`);
    const unitKey = 'desktop';
    const pointer = { park: parkPointer, hider: cursorHider, fallback: pointerFallback };
    const session = await createComputer({ ...driver, env, paste, focusGuard, pointer }).open({
        unit: { key: unitKey }, config: { monitor, maxEdge, overlay: false },
        onRecord: r => { if (r.kind === 'note') onNote(r.text); },
        onLog: onNote,
    });
    const unavailable = reason => ({ available: false, reason, elements: [], text: `Accessibility tree: unavailable (${reason}).` });
    return {
        get problems() { return session.problems; },
        get armed() { return session.armed; },
        get busy() { return session.busy; },
        get frame() { return session.frame; },
        get pointer() { return session.pointer; },
        realPointer: session.realPointer,
        /** Arming is synchronous: the next action may follow at once. */
        arm(why = 'task started') { void session.send({ verb: 'arm', confirmed: true, confirmedUnitKey: unitKey, by: why }); },
        disarm(why) { void session.send({ verb: 'disarm', by: why }); },
        screenshot: () => session.screenshot(),
        /** The tree as { available, elements, focus, truncated, text }; `skipApps` leaves applications out (the caller's own). */
        async elements(opts) {
            if (session.problems.tree) return unavailable(session.problems.tree);
            try {
                const r = await session.elements(opts);
                return { available: true, elements: r.elements, focus: r.focus, truncated: r.truncated, text: r.text };
            }
            catch (e) {
                if (e.status === 502) return unavailable(e.message);
                throw e;
            }
        },
        focusedWindow: () => session.focusedWindow(),
        toScreen: session.toScreen,
        toFrame: session.toFrame,
        /** One action, validated, armed, paced, sent once, settled. → { status, changed, region, settle, frame, parked?, displaced? } */
        async act(record) {
            if (NOT_ACTIONS.includes(record?.verb)) throw refuse(`${record.verb} is not an action here`, { status: 422 });
            if (record?.at !== undefined) throw refuse('at: this desktop sends an action now, not at a deadline', { status: 422 });
            return session.send(record);
        },
        /** Safing: disarm now, kill what is in flight, release what it may have left held and every held button. */
        stop: why => session.stop(why),
        async close() {
            await session.close();
            await cursorHider?.close?.();
        }
    };
}
