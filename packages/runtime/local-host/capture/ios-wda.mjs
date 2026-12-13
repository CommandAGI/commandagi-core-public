/**
 * Capture source `ios-wda`: an iPhone's (or a simulator's) screen as JPEG frames from WebDriverAgent's MJPEG server
 * (port 9100 on the phone, forwarded by `ios forward 9100 9100`; docs/ios-control.md § recording). WDA already sends
 * JPEG, so the host decodes and encodes nothing. The frames are WDA's: about 10 a second (its
 * `mjpegServerFramerate`), at its `mjpegScalingFactor` and `mjpegServerScreenshotQuality`.
 *
 * Why not GET /screenshot in a loop: it is a PNG of 2 to 5 frames a second that the host would decode and encode as
 * JPEG. The driver (drivers/ios-wda.mjs) keeps /screenshot for what an agent sees; the recording is the MJPEG stream.
 *
 * Timing: a frame's `t` is when its last byte arrived here (WDA stamps nothing). Over USB that is tens of ms after
 * the phone took it. Not run against a real WDA: verified loopback (a fake MJPEG server of WDA's documented format).
 */
import http from 'node:http';
import https from 'node:https';
import { wdaMjpegAddress, readMjpegParts } from '../../../domain/world/protocols/ios-wda.js';
import { frameFeed } from './frame-feed.mjs';

const CONNECT_MS = 10000;

export function createIosWdaCapture({ now = Date.now } = {}) {
    return {
        async open({ config = {}, onError = () => { } } = {}) {
            const base = wdaMjpegAddress(config), feed = frameFeed(), parts = readMjpegParts();
            let closing = false, up = false;
            const broke = e => { if (!closing && !feed.error) { feed.fail(e); onError(e.message); } };
            const lib = base.startsWith('https:') ? https : http;
            const req = lib.get(`${base}/`);
            const ended = new Promise(resolve => { req.on('close', resolve); });
            // WDA writes its header only after it reads the request: the response is the sign that the stream is up.
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => { req.destroy(); reject(Error(`no answer from WebDriverAgent's MJPEG server at ${base} in ${CONNECT_MS / 1000} s`)); }, CONNECT_MS);
                req.on('error', e => { clearTimeout(timer); if (up) broke(e); else reject(Error(`no MJPEG stream at ${base} (${e.message}). Start WebDriverAgent and forward its MJPEG port (docs/ios-control.md): ios forward 9100 9100`)); });
                req.on('response', res => {
                    clearTimeout(timer);
                    if (res.statusCode !== 200 || !/multipart\/x-mixed-replace/i.test(res.headers['content-type'] ?? '')) {
                        req.destroy();
                        return reject(Error(`${base} is not WebDriverAgent's MJPEG server (HTTP ${res.statusCode}, ${res.headers['content-type'] ?? 'no content type'})`));
                    }
                    res.on('data', chunk => {
                        try {
                            for (const jpeg of parts.push(chunk))
                                feed.push(jpeg, now());
                        }
                        catch (e) {
                            broke(e);
                            req.destroy();
                        }
                    });
                    res.on('end', () => broke(Error('WebDriverAgent closed the MJPEG stream (WDA stopped, or the port forward ended)')));
                    res.on('error', e => broke(e));
                    up = true;
                    resolve();
                });
            });
            return {
                output: { kind: 'frames' },
                get size() { return feed.size; },
                frames(onFrame) { feed.listen(onFrame); },
                async close() {
                    closing = true;
                    req.destroy();
                    await ended;
                    return feed.result();
                }
            };
        }
    };
}
export const { open } = createIosWdaCapture();
