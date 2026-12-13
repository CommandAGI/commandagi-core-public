/**
 * Capture source `ios-simulator`: an iOS Simulator's screen recorded by Xcode's own recorder,
 * `xcrun simctl io <udid | booted> recordVideo --codec=h264 --force <file>.mp4`, stopped with SIGINT
 * (docs/ios-control.md § recording). The output is one H.264 MP4 file: Chrome and the workbench play H.264 MP4, not
 * HEVC (simctl's default codec), so the codec is named.
 *
 * Timing: simctl records from the first frame it processes and says "Recording started" on its output then;
 * `firstFrameMs` is the moment that line reached us. Before it there is no video. A recording stopped any other way
 * than SIGINT has no MP4 index (moov) and cannot be played: close() checks the file and says interrupted if so.
 * Not run on a Mac: verified none. Its test runs a fake xcrun on PATH that behaves as described here.
 */
import { spawn as spawnChild } from 'node:child_process';
import { mkdtemp, open as openFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mp4Type } from '../../../domain/world/streams.js';
import { which } from '../drivers/exec.mjs';

const STARTED = /Recording started/i;
/** How long simctl may take to write the MP4 index after SIGINT before the recording counts as lost. */
const FINISH_MS = 20000;

/** The command that records simulator `udid` ('booted': the one booted simulator) into `file`. */
export const recordVideoCommand = (udid, file) => ({ file: 'xcrun', args: ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', file] });

/** An MP4's `moov` box, read by its top-level boxes (the index sits at the end of a file simctl wrote), or null. */
async function readMoov(file) {
    const fh = await openFile(file, 'r').catch(() => null);
    if (!fh)
        return null;
    try {
        const { size } = await fh.stat(), head = Buffer.alloc(16);
        for (let at = 0; at + 8 <= size;) {
            await fh.read(head, 0, 16, at);
            let len = head.readUInt32BE(0);
            const type = head.toString('latin1', 4, 8);
            if (len === 1)
                len = Number(head.readBigUInt64BE(8));
            else if (len === 0)
                len = size - at;
            if (len < 8 || at + len > size)
                return null;
            if (type === 'moov') {
                const box = Buffer.alloc(len);
                await fh.read(box, 0, len, at);
                return new Uint8Array(box.buffer, box.byteOffset, box.length);
            }
            at += len;
        }
        return null;
    }
    finally {
        await fh.close();
    }
}

/** The width and height of the first avc1 track in a moov (VisualSampleEntry: width at +24, height at +26). */
function avcSize(moov) {
    const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength), ascii = (i) => String.fromCharCode(...moov.subarray(i + 4, i + 8));
    const kids = (from, to) => { const out = []; for (let i = from; i + 8 <= to;) { const n = dv.getUint32(i); if (n < 8 || i + n > to) break; out.push({ type: ascii(i), body: i + 8, end: i + n }); i += n; } return out; };
    const walk = (boxes, [type, ...rest]) => boxes.filter(b => b.type === type).flatMap(b => rest.length ? walk(kids(b.body + (type === 'stsd' ? 8 : 0), b.end), rest) : [b]);
    const entry = walk([{ type: 'moov', body: 8, end: moov.length }], ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd', 'avc1'])[0];
    return entry ? { width: dv.getUint16(entry.body + 24), height: dv.getUint16(entry.body + 26) } : null;
}

export function createIosSimulatorCapture({ spawn = spawnChild, find = which, env = process.env, now = Date.now, finishMs = FINISH_MS } = {}) {
    return {
        async open({ config = {}, onError = () => { } } = {}) {
            if (!(await find('xcrun', env, 'darwin')))
                throw Error('xcrun not found on this host: the iOS Simulator records on a Mac with Xcode (xcode-select --install does not include simctl; install Xcode)');
            const udid = String(config.udid || 'booted');
            if (!/^(booted|[0-9A-Fa-f-]{36})$/.test(udid))
                throw Error(`not a simulator: ${JSON.stringify(udid)} (a UDID from xcrun simctl list devices, or booted)`);
            const dir = await mkdtemp(path.join(os.tmpdir(), 'commandagi-sim-rec-')), file = path.join(dir, 'video.mp4');
            const c = recordVideoCommand(udid, file);
            const child = spawn(c.file, c.args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
            let firstFrameMs = null, size = null, said = '', error = null, closing = false;
            const hear = d => {
                said = (said + d).slice(-4000);
                if (firstFrameMs === null && STARTED.test(said))
                    firstFrameMs = now();
            };
            child.stdout.on('data', hear);
            child.stderr.on('data', hear);
            const exited = new Promise(resolve => {
                child.on('error', e => { error ??= Error(`xcrun: ${e.message}`); resolve({ code: null }); });
                child.on('exit', (code, signal) => {
                    if (!closing) {
                        error ??= Error(`simctl recordVideo ended (${signal ?? `exit ${code}`}) before the recording was stopped: ${said.trim().slice(-300) || 'no output'}`);
                        onError(error.message);
                    }
                    resolve({ code, signal });
                });
            });
            return {
                output: { kind: 'file', file: 'video.mp4', mime: 'video/mp4' },
                get size() { return size; },
                async close() {
                    closing = true;
                    const stopped = child.exitCode !== null || child.signalCode !== null;
                    if (!stopped) {
                        // SIGINT is what makes simctl write the MP4 index; anything else leaves a file no player opens.
                        child.kill('SIGINT');
                        let timer;
                        const late = new Promise(r => { timer = setTimeout(() => r('late'), finishMs); });
                        const how = await Promise.race([exited.then(() => 'done'), late]);
                        clearTimeout(timer);
                        if (how === 'late') {
                            child.kill('SIGKILL');
                            error ??= Error(`simctl did not finish the video within ${finishMs / 1000} s of SIGINT`);
                        }
                        await exited;
                    }
                    const moov = await readMoov(file);
                    const playable = moov && mp4Type(moov)?.startsWith('video/mp4; codecs="avc1');
                    if (moov)
                        size = avcSize(moov);
                    if (firstFrameMs === null)
                        error ??= Error(`simctl never said "Recording started": ${said.trim().slice(-300) || 'no output'}`);
                    if (!playable)
                        error ??= Error('the video has no H.264 MP4 index (simctl was not stopped by SIGINT, or wrote nothing)');
                    if (!moov)
                        await rm(dir, { recursive: true, force: true }).catch(() => { });
                    const dispose = () => rm(dir, { recursive: true, force: true }).catch(() => { });
                    return { status: error ? 'interrupted' : 'complete', firstFrameMs, ...(moov ? { path: file, dispose } : {}), ...(error ? { error: error.message } : {}) };
                }
            };
        }
    };
}
export const { open } = createIosSimulatorCapture();
