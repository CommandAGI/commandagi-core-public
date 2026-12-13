/**
 * Capture source `android-adb`: the frames of an Android phone, tablet or emulator, taken one after another with
 * `adb exec-out screencap -p` and encoded as baseline JPEG (protocols/screen-frames.js encodeJpeg). A frame is sent
 * only when the screen changed; a stamped frame holds until the next one. Close sends one last frame.
 *
 * Why frames and not `adb shell screenrecord` (an H.264 mp4): each frame's time is known by construction. A frame is
 * stamped with the moment its screencap was requested, and the phone took it within that call's round trip, which
 * close() reports (`timing`). screenrecord's mp4 starts at the encoder's first frame, at a moment on the phone the
 * host does not see; it records at most 3 minutes a file and writes only when the screen changes. Frames are 1 to 5 a
 * second (a PNG of the display, encoded on the phone), not 30 (docs/android-control.md § video).
 *
 * config: { serial (blank: the only ready device), intervalMs = 0 (the least time between two requests),
 * maxEdge = 1280, quality = 70 }.
 */
import { spawn as spawnChild } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import * as frames from '../../../domain/world/protocols/screen-frames.js';
import { screencapPng, screencapArgs } from '../../../domain/world/protocols/android-adb.js';
import { runAdb, openDevice } from '../drivers/android-adb.mjs';

const median = xs => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null;

export function createAndroidAdbCapture({ adb = 'adb', spawn = spawnChild, now = Date.now } = {}) {
    return async function open({ config = {}, onError = () => { } }) {
        const { intervalMs = 0, maxEdge = 1280, quality = 70 } = config;
        let inflight = null;
        const call = args => runAdb(adb, args, { spawn, onChild: c => inflight = c }).finally(() => inflight = null);
        const { serial } = await openDevice(call, config.serial);
        const trips = [];
        let size = null, firstFrameMs = null, failure = '', last = null, sink = null, stopped = false, loop = null;
        const grab = async () => {
            const t = now();
            const img = frames.decodePng(screencapPng((await call(screencapArgs(serial))).stdout), inflateSync);
            trips.push(now() - t);
            const s = frames.frameSize(img.width, img.height, { maxEdge }), shown = frames.resize(img, s.width, s.height);
            size ??= { width: s.width, height: s.height };
            return { t, img: shown, id: frames.frameId(shown) };
        };
        const send = (f, always = false) => {
            if (!sink || (!always && f.id === last))
                return;
            last = f.id;
            firstFrameMs ??= f.t;
            sink({ jpeg: frames.encodeJpeg(f.img.data, f.img.width, f.img.height, quality), t: f.t });
        };
        const fail = e => {
            if (!failure && !stopped) {
                failure = `android-adb capture: ${e.message}`;
                onError(failure);
            }
        };
        // The first frame is taken now, so the frame size is known before the caller opens its stream.
        const first = await grab();
        async function run() {
            while (!stopped && !failure) {
                const t = now();
                try {
                    const f = await grab();
                    if (!stopped)
                        send(f);
                }
                catch (e) {
                    return fail(e);
                }
                const rest = intervalMs - (now() - t);
                if (rest > 0)
                    await new Promise(r => setTimeout(r, rest));
            }
        }
        return {
            serial,
            output: { kind: 'frames' },
            get size() { return size; },
            frames(onFrame) {
                sink = onFrame;
                send(first, true);
                loop = run();
            },
            async close() {
                stopped = true;
                inflight?.kill('SIGKILL');
                await loop;
                if (sink && !failure)
                    await grab().then(f => send(f, true), e => { failure = `android-adb capture: ${e.message}`; });
                const timing = { stamp: 'screencap requested', frames: trips.length, roundTripMs: { median: median(trips), max: trips.length ? Math.max(...trips) : null } };
                return { status: failure || firstFrameMs === null ? 'interrupted' : 'complete', firstFrameMs, timing, ...(failure ? { error: failure } : firstFrameMs === null ? { error: 'no frames' } : {}) };
            }
        };
    };
}

export const androidAdb = Object.freeze({ id: 'android-adb', platforms: Object.freeze(['android']), label: 'Android screen over adb (screencap frames as stamped JPEG)', verified: 'loopback', open: createAndroidAdbCapture() });
