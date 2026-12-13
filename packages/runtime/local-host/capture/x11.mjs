/**
 * Capture source `x11`: the frames of a Linux desktop on an X server (capture/index.mjs). It captures the screen as the
 * `computer` driver does (drivers/computer.mjs createScreen: xwd, cropped to the monitor, scaled to at most `maxEdge`)
 * and encodes each frame as a baseline JPEG (protocols/screen-frames.js encodeJpeg). A frame is sent only when the
 * screen changed; a stamped frame holds until the next one, so nothing is lost. Close sends one last frame, so the
 * picture lasts to the end. No ffmpeg.
 *
 * config: { env (DISPLAY names the X server; never another display), fps = 4, maxEdge = 1280, quality = 70,
 * monitor = 'primary' }.
 */
import { createScreen } from '../drivers/computer.mjs';
import { encodeJpeg, frameId, frameSize, resize } from '../../../domain/world/protocols/screen-frames.js';

async function open({ config = {}, onError = () => {} }) {
    const { env = process.env, fps = 4, maxEdge = 1280, quality = 70, monitor = 'primary' } = config;
    if (!env.DISPLAY) throw Error('x11 capture: DISPLAY names no X server');
    const screen = await createScreen({ env: { ...env, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' }, platform: 'linux', monitor, maxEdge }).init();
    if (screen.capture?.tool !== 'xwd' || screen.problem) throw Error(`x11 capture: ${screen.problem ?? `capture tool ${screen.capture?.tool}`}`);
    let size = null, firstFrameMs = null, failure = '', last = null, timer = null, busy = Promise.resolve(), stopped = false, sink = null;
    const grab = async () => {
        const t = Date.now(), { img } = await screen.grab();
        const s = frameSize(img.width, img.height, { maxEdge }), shown = resize(img, s.width, s.height);
        size ??= { width: s.width, height: s.height };
        return { t, img: shown, id: frameId(shown) };
    };
    const send = (f, always = false) => {
        if (!sink || (!always && f.id === last)) return;
        last = f.id;
        firstFrameMs ??= f.t;
        sink({ jpeg: encodeJpeg(f.img.data, f.img.width, f.img.height, quality), t: f.t });
    };
    // The first frame is taken now, so the frame size is known before the caller opens its stream.
    const first = await grab();
    const loop = () => {
        if (stopped) return;
        busy = busy.then(async () => { if (!stopped) send(await grab()); }).catch(e => { if (!failure) { failure = `x11 capture: ${e.message}`; onError(failure); } });
        timer = setTimeout(loop, 1000 / fps);
    };
    return {
        output: { kind: 'frames' },
        get size() { return size; },
        frames(onFrame) {
            sink = onFrame;
            send(first, true);
            timer = setTimeout(loop, 1000 / fps);
        },
        async close() {
            stopped = true;
            clearTimeout(timer);
            await busy;
            if (sink && !failure) await grab().then(f => send(f, true), e => { failure = `x11 capture: ${e.message}`; });
            await screen.close();
            return { status: failure || firstFrameMs === null ? 'interrupted' : 'complete', firstFrameMs, ...(failure ? { error: failure } : firstFrameMs === null ? { error: 'no frames' } : {}) };
        },
    };
}

export const x11 = Object.freeze({ id: 'x11', platforms: Object.freeze(['linux']), label: 'Linux desktop on X11 (xwd frames as stamped JPEG)', verified: 'loopback', open });
