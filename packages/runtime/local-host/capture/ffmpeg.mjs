/**
 * ffmpeg for the capture sources that encode a file (cdp-screencast) and for cutting a file's start (a journey's trim):
 * UX_FFMPEG, else ffmpeg on the PATH, else Playwright's own ffmpeg, the first that reads and writes the codec asked.
 * cdp-screencast writes VP8; Playwright's recorder writes VP8 or VP9 by its version, and a cut keeps the file's codec.
 * Playwright's builds differ: ffmpeg-1011 reads and writes only VP8 (libvpx), ffmpeg-1013 only VP9 (libvpx-vp9); none
 * has x11grab or h264. Not a capture source: capture/index.mjs lists those.
 */
import { spawn, spawnSync } from 'node:child_process';
import { open, readdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Each WebM video codec here, by its encoder (and decoder) in ffmpeg. */
const LIBVPX = Object.freeze({ vp8: 'libvpx', vp9: 'libvpx-vp9' });

/** Whether `file` runs and both decodes and encodes `codec` (`vp8`, `vp9`). */
const handles = (file, codec, env) => {
    const list = flag => spawnSync(file, ['-hide_banner', flag], { encoding: 'utf8', env });
    const named = new RegExp(`^\\s*V\\S*\\s+(?:${codec}|${LIBVPX[codec]})\\s`, 'm');
    const enc = list('-encoders'), dec = list('-decoders');
    return enc.status === 0 && dec.status === 0 && new RegExp(`^\\s*V\\S*\\s+${LIBVPX[codec]}\\s`, 'm').test(enc.stdout) && named.test(dec.stdout);
};

/** The ffmpeg executable this machine has that reads and writes `codec` (default VP8), or null. */
export async function findEncoder(env = process.env, codec = 'vp8') {
    if (env.UX_FFMPEG) return env.UX_FFMPEG;
    if (handles('ffmpeg', codec, env)) return 'ffmpeg';
    const cache = env.PLAYWRIGHT_BROWSERS_PATH || path.join(homedir(), '.cache/ms-playwright');
    for (const name of (await readdir(cache).catch(() => [])).filter(n => n.startsWith('ffmpeg-')).sort().reverse()) {
        const file = path.join(cache, name, process.platform === 'win32' ? 'ffmpeg-win64.exe' : process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux');
        if (handles(file, codec, env)) return file;
    }
    return null;
}

/** The ffmpeg executable for `codec`, or a refusal that says how to get one. */
export async function encoder(env = process.env, codec = 'vp8') {
    const found = await findEncoder(env, codec);
    if (!found) throw Error(`this needs an ffmpeg that reads and writes ${codec.toUpperCase()} (${LIBVPX[codec]}): ffmpeg on the PATH, Playwright’s ffmpeg-${codec === 'vp8' ? '1011' : '1013'}, or UX_FFMPEG`);
    return found;
}

/** The video codec of a WebM file, by its track's CodecID (`V_VP8`, `V_VP9`), from its head; null when neither. */
export async function webmCodec(file) {
    const handle = await open(file);
    try {
        const head = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        const m = /V_VP([89])/.exec(head.subarray(0, bytesRead).toString('latin1'));
        return m ? `vp${m[1]}` : null;
    }
    finally {
        await handle.close();
    }
}

/**
 * The encoders this process runs (a screencast's, a cut's). `stopEncoders()` ends each at once: a harness that is
 * stopped, or whose teardown passed its bound, leaves no ffmpeg behind.
 */
const encoders = new Set();
/** Keep `child`, an ffmpeg this process spawned, in the set `stopEncoders` ends. */
export function trackEncoder(child) {
    encoders.add(child);
    child.once('exit', () => encoders.delete(child));
    return child;
}
export function stopEncoders() {
    for (const child of encoders) try { child.kill('SIGKILL'); } catch { /* it has exited */ }
    encoders.clear();
}

/**
 * Start an encoder at the lowest priority (`nice -n 19`, where there is one): a journey's video is never worth the
 * computer's other work. On 2026-11-24 a journey of four pages cut its four videos at once, about 2.7 cores each, on a
 * computer already loaded past its cores.
 */
export function spawnEncoder(file, args, options) {
    return process.platform === 'win32' ? spawn(file, args, options) : spawn('nice', ['-n', '19', file, ...args], options);
}
/** One cut at a time in a process: each waits for the one before it (a journey of several pages ends them together). */
let cutting = Promise.resolve();

/** How long a cut may take. It runs off the event loop, so a stop or a signal reaches the process while it runs. */
export const CUT_MS = 300000;

/** A WebM file without its first `seconds`: the bytes of the cut file, in the file's own codec (VP8 or VP9). */
export function cutStart(file, seconds, options = {}) {
    const mine = cutting.then(() => cutNow(file, seconds, options));
    cutting = mine.catch(() => { });
    return mine;
}
async function cutNow(file, seconds, { ms = CUT_MS } = {}) {
    const codec = (await webmCodec(file)) ?? 'vp8', target = `${file}.cut.webm`;
    const child = trackEncoder(spawnEncoder(await encoder(process.env, codec), ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', file, '-an', '-c:v', LIBVPX[codec], '-threads', '2', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1800k', '-y', target], { stdio: ['ignore', 'ignore', 'pipe'] }));
    let said = '', late = false;
    child.stderr.on('data', b => { said = (said + b).slice(-2000); });
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, ms);
    const code = await new Promise(resolve => { child.once('error', e => { said ||= e.message; resolve(-1); }); child.once('exit', c => resolve(c)); });
    clearTimeout(timer);
    try {
        if (late) throw Error(`cutting ${path.basename(file)} took longer than ${Math.round(ms / 1000)} s and was stopped`);
        if (code !== 0) throw Error(`cutting ${path.basename(file)} failed: ${said.slice(-500)}`);
        return new Uint8Array(await readFile(target));
    }
    finally { await rm(target, { force: true }); }
}
