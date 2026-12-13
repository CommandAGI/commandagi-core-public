/**
 * The capture sources: the one list of the ways this host makes video of a screen device (docs/devices.md § capture
 * sources). A source only makes video. It never writes a run: its caller hands the frames or the file to the run writer
 * (packages/runtime/adapters/streams.js), which knows no platform.
 *
 *   CAPTURES[id] = { id, platforms: [browser | linux | macos | windows | android | ios …], label,
 *                    verified: none | loopback | bench | hardware, open }
 *   open({ config, onError }) → session
 *   session.output     { kind: 'frames' } | { kind: 'file', file: 'video.mp4' | 'video.webm', mime }
 *   session.size       { width, height } of a frame in device pixels, once known
 *   session.frames(onFrame)   (kind 'frames') onFrame({ jpeg: Uint8Array, t: epoch ms }) for each frame
 *   session.place?(point, viewport)   where a point of the device lands in the frame, as fractions (when the frame is
 *                                     not the device's pixels, as cdp-screencast's fitted viewport)
 *   session.close() → { status: complete | interrupted, firstFrameMs, path? (kind 'file': the absolute file),
 *                       error?, dispose?() (removes what the source kept) }
 *
 * `verified` never says more than what ran: loopback is a real browser or a real X server (Xvfb) on this machine, or a
 * fake of the device's own tool (adb, screencapture, PowerShell, simctl, WebDriverAgent) where no such device runs here.
 */
import { cdpScreencast } from './cdp-screencast.mjs';
import { x11 } from './x11.mjs';
import { androidAdb } from './android-adb.mjs';
import * as macos from './macos.mjs';
import * as windows from './windows.mjs';
import * as iosSimulator from './ios-simulator.mjs';
import * as iosWda from './ios-wda.mjs';

const row = (id, platforms, label, verified, source) => Object.freeze({ id, platforms: Object.freeze(platforms), label, verified, open: (...a) => source.open(...a) });

export const CAPTURES = Object.freeze({
    [cdpScreencast.id]: cdpScreencast,
    [x11.id]: x11,
    [androidAdb.id]: androidAdb,
    macos: row('macos', ['macos'], 'macOS desktop (screencapture frames)', 'none', macos),
    windows: row('windows', ['windows'], 'Windows desktop (PowerShell CopyFromScreen frames)', 'none', windows),
    'ios-simulator': row('ios-simulator', ['ios'], 'iOS Simulator (simctl recordVideo, H.264 MP4)', 'none', iosSimulator),
    'ios-wda': row('ios-wda', ['ios'], 'iPhone or simulator (WebDriverAgent MJPEG frames)', 'loopback', iosWda),
});

/** The capture sources that can record a device of `platform`. */
export const capturesFor = platform => Object.values(CAPTURES).filter(c => c.platforms.includes(platform));
