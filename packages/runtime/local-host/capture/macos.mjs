/**
 * Capture source `macos`: a macOS desktop recorded as JPEG frames, one `screencapture -x -C -t jpg -D <display>` per
 * frame (docs/computer-use.md § recording the desktop). The same tool and command builder as the computer driver's
 * screenshot (computer-use.js captureCommand), so a desktop has one capture: the recording asks for JPEG (no decode
 * or encode on the host) and draws the pointer (a person watching needs it).
 *
 * Why frames and not `screencapture -v`: -v writes a QuickTime .mov and stops when a character is typed on its input
 * (or after -V seconds); Apple does not document that a signal ends it with a whole file; it does not say when its
 * first frame was taken; and a .mov is not one of the run's media files (video.mp4 | video.webm). Frames are stamped
 * one by one, so the timing is known.
 *
 * Timing: a frame's `t` is the middle of its screencapture process's life (the pixels were read inside it). The
 * process takes about 0.1 to 0.3 s, so a recording gets 3 to 6 frames a second (config.fps, at most 10, is a ceiling).
 * Not run on a Mac: verified none. Its test runs a fake screencapture and osascript on PATH.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captureCommand, monitorsCommand, parseMonitors, INSTALL_HINT } from '../../../domain/world/protocols/computer-use.js';
import { runFile, which } from '../drivers/exec.mjs';
import { frameFeed } from './frame-feed.mjs';

const CAPTURE = Object.freeze({ tool: 'screencapture' });
const sleeper = ms => new Promise(r => setTimeout(r, ms));

export function createMacosCapture({ exec = runFile, find = which, env = process.env, now = Date.now, sleep = sleeper } = {}) {
    const run = (file, args) => exec(file, args, { env });
    return {
        async open({ config = {}, onError = () => { } } = {}) {
            if (!(await find('screencapture', env, 'darwin')))
                throw Error(`screencapture not found on this host: ${INSTALL_HINT.screencapture}`);
            const fps = Math.min(10, Math.max(0.2, Number(config.fps) || 5)), intervalMs = 1000 / fps;
            const mc = monitorsCommand(CAPTURE);
            const monitors = await run(mc.file, mc.args).then(r => parseMonitors(CAPTURE, r.stdout), () => []);
            const want = config.monitor ?? 'primary';
            const picked = want === 'primary' ? monitors.find(m => m.primary) : monitors.find(m => m.index === Number(want));
            if (want !== 'primary' && !picked)
                throw Error(`no display ${want} (${monitors.map(m => m.index).join(', ') || 'none listed'})`);
            const display = picked?.index ?? 1;
            const tmp = await mkdtemp(path.join(os.tmpdir(), 'commandagi-macos-rec-'));
            const feed = frameFeed();
            let closed = false, misses = 0, n = 0;
            const loop = (async () => {
                while (!closed) {
                    const file = path.join(tmp, `f${n++}.jpg`), c = captureCommand(CAPTURE, { display, file, format: 'jpg', cursor: true });
                    const t0 = now();
                    try {
                        await run(c.file, c.args);
                        const t1 = now(), bytes = new Uint8Array(await readFile(file));
                        await rm(file, { force: true });
                        feed.push(bytes, Math.round((t0 + t1) / 2));
                        misses = 0;
                    }
                    catch (e) {
                        // A capture is sensing: one miss is skipped; two in a row end the recording (no permission, no display).
                        if (++misses >= 2) {
                            feed.fail(e);
                            onError(e.message);
                            return;
                        }
                    }
                    const rest = intervalMs - (now() - t0);
                    if (rest > 0 && !closed)
                        await sleep(rest);
                }
            })();
            return {
                output: { kind: 'frames' },
                get size() { return feed.size; },
                frames(onFrame) { feed.listen(onFrame); },
                async close() {
                    closed = true;
                    await loop;
                    await rm(tmp, { recursive: true, force: true }).catch(() => { });
                    return feed.result();
                }
            };
        }
    };
}
export const { open } = createMacosCapture();
