/**
 * Capture source `windows`: a Windows desktop recorded as JPEG frames by ONE PowerShell process that runs
 * Graphics.CopyFromScreen in a loop (computer-use.js windowsFrameLoop; docs/computer-use.md § recording the desktop).
 * It is the computer driver's capture (the same CopyFromScreen, DPI-aware, the same monitor list), kept running:
 * powershell.exe takes about half a second to start, so one process per frame would give 2 frames a second.
 *
 * Why not ffmpeg gdigrab or ddagrab: ffmpeg does not ship with Windows, and a second way to capture would follow from
 * whether a host happens to have it. One way, on every Windows host. CopyFromScreen does not draw the pointer.
 *
 * Timing: a frame's `t` is when its bytes arrived here; the capture took place one encode earlier (tens of ms).
 * Not run on Windows: verified none. Its test runs a fake powershell.exe on PATH that speaks the same output.
 */
import { spawn as spawnChild } from 'node:child_process';
import { monitorsCommand, parseMonitors, windowsFrameLoop, readFramePackets, INSTALL_HINT } from '../../../domain/world/protocols/computer-use.js';
import { runFile, which } from '../drivers/exec.mjs';
import { frameFeed } from './frame-feed.mjs';

const CAPTURE = Object.freeze({ tool: 'powershell' });

/** The region a recording shows: the primary monitor, a monitor by index, or null for the whole virtual screen. */
function regionOf(monitors, want) {
    if (want === 'all' || !monitors.length)
        return null;
    const m = want === 'primary' ? monitors.find(x => x.primary) ?? monitors[0] : monitors.find(x => x.index === Number(want));
    if (!m)
        throw Error(`no monitor ${want} (${monitors.map(x => x.index).join(', ')})`);
    return { x: m.x, y: m.y, width: m.width, height: m.height };
}

export function createWindowsCapture({ exec = runFile, find = which, spawn = spawnChild, env = process.env, now = Date.now } = {}) {
    return {
        async open({ config = {}, onError = () => { } } = {}) {
            if (!(await find('powershell.exe', env, 'win32')))
                throw Error(`powershell.exe not found on this host: ${INSTALL_HINT.powershell}`);
            const fps = Math.min(30, Math.max(0.2, Number(config.fps) || 10));
            const mc = monitorsCommand(CAPTURE);
            const monitors = await exec(mc.file, mc.args, { env }).then(r => parseMonitors(CAPTURE, r.stdout), () => []);
            const region = regionOf(monitors, config.monitor ?? 'primary');
            const c = windowsFrameLoop({ region, intervalMs: Math.round(1000 / fps), quality: Math.round(Number(config.quality) || 80) });
            const child = spawn(c.file, c.args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
            const feed = frameFeed(), packets = readFramePackets();
            let closing = false, stderr = '';
            const broke = e => { if (!closing && !feed.error) { feed.fail(e); onError(e.message); } };
            child.stdout.on('data', chunk => {
                try {
                    const t = now();
                    for (const jpeg of packets.push(chunk))
                        feed.push(jpeg, t);
                }
                catch (e) {
                    broke(e);
                    child.kill();
                }
            });
            child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
            const exited = new Promise(resolve => {
                child.on('error', e => { broke(Error(`powershell.exe: ${e.message}`)); resolve(); });
                child.on('exit', (code, signal) => {
                    broke(Error(`powershell.exe ended (${signal ?? `exit ${code}`}) before the recording was stopped${stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : ''}`));
                    resolve();
                });
            });
            return {
                output: { kind: 'frames' },
                get size() { return feed.size; },
                frames(onFrame) { feed.listen(onFrame); },
                async close() {
                    closing = true;
                    if (child.exitCode === null && child.signalCode === null)
                        child.kill();
                    await exited;
                    return feed.result();
                }
            };
        }
    };
}
export const { open } = createWindowsCapture();
