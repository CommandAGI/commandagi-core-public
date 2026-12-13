/**
 * Capture source `cdp-screencast`: the video of one Chrome tab over the DevTools protocol (capture/index.mjs). The tab's
 * screencast frames go to ffmpeg at a fixed rate into one WebM, the viewport fitted into the frame and centred. In an
 * idle stretch the last frame repeats, so the file keeps real elapsed time. It makes video only: the caller hands the
 * file to the run writer. A slow encoder never drops or fails a frame: frames wait in memory until it takes them.
 *
 * config: { send(method, params), listeners (an array this source adds its DevTools listener to), sessionId (a getter
 * when the journey follows a new tab: the video goes with the tab now in front, `retarget()`), fps = 10,
 * frame = { width: 1440, height: 900 }, quality = 75 }.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { encoder, spawnEncoder, trackEncoder } from './ffmpeg.mjs';
import { screencastFrame, screencastAck } from '../../../domain/world/protocols/cdp.js';

export const FRAME = Object.freeze({ width: 1440, height: 900 });
const STUCK_MS = 120000;

/**
 * Where a viewport point lands in the frame, as fractions: the viewport is fitted into the frame and centred (this
 * source's scale and pad). `engine: 'playwright'` is Playwright's own video: scaled down only, at the top left.
 */
export function framePoint({ x, y }, { width, height }, engine = 'cdp', frame = FRAME) {
    const fit = Math.min(frame.width / width, frame.height / height), scale = engine === 'playwright' ? Math.min(1, fit) : fit;
    const left = engine === 'playwright' ? 0 : (frame.width - width * scale) / 2, top = engine === 'playwright' ? 0 : (frame.height - height * scale) / 2;
    const clamp = v => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000;
    return { x: clamp((left + x * scale) / frame.width), y: clamp((top + y * scale) / frame.height) };
}

async function open({ config, onError = () => {} }) {
    const { send, listeners, fps = 10, frame = FRAME, quality = 75 } = config;
    const dir = await mkdtemp(path.join(tmpdir(), 'cdp-screencast-')), file = path.join(dir, 'video.webm');
    let failure = '', closing = null, ending = false, wake = null;
    const fail = message => { if (!failure) { failure = message; onError(message); } };
    const child = trackEncoder(spawnEncoder(await encoder(), ['-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0', '-an', '-vf', `scale=${frame.width}:${frame.height}:force_original_aspect_ratio=decrease,pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2`, '-c:v', 'libvpx', '-threads', '2', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1800k', '-y', file], { stdio: ['pipe', 'ignore', 'pipe'] }));
    let said = '';
    child.stderr.on('data', b => { said = (said + b).slice(-2000); });
    child.stdin.on('error', e => fail(e.message));
    const exited = new Promise(resolve => { child.on('error', e => { fail(e.message); resolve(-1); }); child.on('exit', resolve); });
    // The tab's distinct pictures by id (ascending), and the file's frames as ids: frame k shows `buffers.get(schedule[k])`.
    // A slow encoder (a loaded machine) lets the schedule run ahead of it; nothing is dropped and nothing fails, the
    // frames wait here and the encoder catches up, at the latest when the source closes.
    const buffers = new Map(), schedule = [];
    let current = 0, sent = 0, progress = Date.now();
    const show = buffer => { buffers.set(++current, buffer); };
    const listener = message => {
        const frame = message.sessionId === config.sessionId && message.method === 'Page.screencastFrame' ? screencastFrame(message.params) : null;
        if (!frame) return;
        show(Buffer.from(frame.data, 'base64'));
        void send(...screencastAck(frame)).catch(() => {});
    };
    listeners.push(listener);
    show(Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality })).data, 'base64'));
    const writable = () => new Promise(resolve => {
        const done = () => { child.stdin.off('drain', done); child.stdin.off('close', done); resolve(); };
        child.stdin.once('drain', done);
        child.stdin.once('close', done);
    });
    const pumped = (async () => {
        while (!failure) {
            if (sent < schedule.length) {
                const id = schedule[sent++];
                for (const old of buffers.keys()) { if (old >= id) break; buffers.delete(old); }
                if (!child.stdin.write(buffers.get(id))) await writable();
                progress = Date.now();
            } else if (ending) break;
            else await new Promise(resolve => { wake = resolve; });
        }
        progress = Date.now();
        child.stdin.end();
    })();
    // Frame k of the file shows the tab at firstFrameMs + k / fps s.
    const firstFrameMs = Date.now(), every = 1000 / fps;
    const startScreencast = () => send('Page.startScreencast', { format: 'jpeg', quality, maxWidth: frame.width, maxHeight: frame.height, everyNthFrame: 1 });
    await startScreencast();
    const tick = () => {
        const due = Math.floor((Date.now() - firstFrameMs) / every) + 1;
        while (schedule.length < due) schedule.push(current);
        wake?.();
        wake = null;
    };
    const timer = setInterval(tick, every);
    tick();
    return {
        output: { kind: 'file', file: 'video.webm', mime: 'video/webm' },
        size: { ...frame },
        /** The tab in front changed (`config.sessionId` now names it, `send` reaches it): its picture now, then its frames. */
        retarget: async () => {
            show(Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality })).data, 'base64'));
            await startScreencast();
        },
        place: (point, viewport) => framePoint(point, viewport, 'cdp', frame),
        close: () => closing ??= (async () => {
            clearInterval(timer);
            tick();
            listeners.splice(listeners.indexOf(listener) >>> 0, 1);
            // The tab stops making frames nobody takes; a browser that is gone or hung answers nothing, which is no failure.
            void Promise.resolve().then(() => send('Page.stopScreencast')).catch(() => {});
            ending = true;
            progress = Date.now();
            wake?.();
            // However long the backlog, an encoder that takes no frame for 120 s (or does not finish 120 s after the last) is stuck.
            const watchdog = setInterval(() => { if (Date.now() - progress > STUCK_MS) { fail('the encoder took no frame for 120 s'); child.kill('SIGKILL'); } }, 1000);
            await pumped;
            const code = await exited;
            clearInterval(watchdog);
            if (code !== 0) fail(said.trim() || `encoder exit ${code}`);
            const frames = schedule.length;
            if (!frames) fail('no frames');
            return { status: failure ? 'interrupted' : 'complete', firstFrameMs, path: file, frames, dispose: () => rm(dir, { recursive: true, force: true }), ...(failure ? { error: failure } : {}) };
        })(),
    };
}

export const cdpScreencast = Object.freeze({ id: 'cdp-screencast', platforms: Object.freeze(['browser']), label: 'browser tab video (Chrome DevTools screencast, ffmpeg to WebM)', verified: 'loopback', open });
