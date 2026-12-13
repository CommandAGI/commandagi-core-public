/**
 * Host driver `android-adb`: an Android phone, tablet or emulator reached by adb (USB debugging, or adb over TCP),
 * driven with the computer-use vocabulary and coordinate rule of the `computer` driver (docs/android-control.md):
 * x, y are pixels of the latest frame, mapped to the display's pixels. The commands are built in
 * packages/domain/world/protocols/android-adb.js. adb is spawned with an argument list, never through a shell on this
 * computer; config `serial` names the device (blank: the only ready device, pinned when the session opens).
 *
 * Safety is the computer driver's: the session opens disarmed and a grant holder arms it (./arming.mjs); every action
 * is recorded before it is sent and sent once; an adb call that fails, times out or is cut short is recorded as
 * unknown (the tap may or may not have landed) and never retried. stop() disarms, kills the adb call in flight and,
 * when that call was a swipe, cancels the touch it may have left down (`input motionevent CANCEL`, itself recorded).
 */
import { spawn as spawnChild } from 'node:child_process';
import { inflateSync, deflateSync } from 'node:zlib';
import { validateAction, inInputUnits, coordinateRule, actionSchemas } from '../../../domain/world/protocols/computer-use.js';
import { decodePng, encodePng, frameSize, resize, thumbnail, changedRegion, frameId, toInput, toBase64, MAX_EDGE } from '../../../domain/world/protocols/screen-frames.js';
import { ADB_VERBS, adbArgs, adbSerial, adbCommands, parseDevices, pickDevice, parseWmSize, parseDensity, displayFor, screencapPng, screencapArgs, wmSizeArgs, wmDensityArgs, devicesArgs, cancelTouchArgs } from '../../../domain/world/protocols/android-adb.js';
import { createArming } from './arming.mjs';

export const TIMEOUT_MS = 15000;
const sleeper = ms => new Promise(r => setTimeout(r, ms));
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 409, ...extra });

/**
 * One adb call: spawn `adb` with `args` (no shell), collect stdout as bytes. Rejects with { unknown: true } when adb
 * started but did not finish cleanly (what reached the phone is then unknown), and without it when adb never started.
 * `onChild` gets the child so a caller can kill it (stop).
 */
export function runAdb(adb, args, { spawn = spawnChild, timeoutMs = TIMEOUT_MS, onChild = () => { } } = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(adb, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
        }
        catch (e) {
            return reject(Object.assign(Error(`adb did not start (${e.message})`), { status: 502 }));
        }
        onChild(child);
        const out = [], err = [];
        let started = false, done = false;
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.on('spawn', () => started = true);
        child.stdout.on('data', d => out.push(d));
        child.stderr.on('data', d => err.push(d));
        child.on('error', e => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            reject(Object.assign(Error(e.code === 'ENOENT' ? `adb is not installed here (${adb}); install the Android platform tools` : `adb failed (${e.message})`), { status: 502, unknown: started }));
        });
        child.on('close', (code, signal) => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            const stdout = new Uint8Array(Buffer.concat(out)), stderr = Buffer.concat(err).toString('utf8').trim();
            if (code === 0)
                return resolve({ stdout, stderr });
            reject(Object.assign(Error(signal ? `adb ${args.join(' ')} was cut short (${signal})` : `adb ${args.join(' ')} exited ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}`), { status: 502, unknown: true, stdout, stderr }));
        });
    });
}

/** The device an open would pin, by the serial the device itself holds (over adb TCP the name in `adb devices` is an address). */
export function identityOver(adb, spawn) {
    return async ({ config = {} }) => {
        const call = args => runAdb(adb, args, { spawn }).then(r => new TextDecoder().decode(r.stdout));
        const pinned = pickDevice(parseDevices(await call(devicesArgs())), adbSerial(config.serial));
        return { serial: (await call(adbArgs(pinned, 'shell', 'getprop', 'ro.serialno'))).trim() || pinned };
    };
}
/** The device a session drives: its serial (pinned) and its display. */
export async function openDevice(call, serial) {
    const pinned = pickDevice(parseDevices(new TextDecoder().decode((await call(devicesArgs())).stdout)), adbSerial(serial));
    const size = parseWmSize(new TextDecoder().decode((await call(wmSizeArgs(pinned))).stdout));
    const density = parseDensity(new TextDecoder().decode((await call(wmDensityArgs(pinned))).stdout));
    return { serial: pinned, size, density };
}

export function createAndroidAdb({ adb = 'adb', spawn = spawnChild, now = Date.now, sleep = sleeper, idleMs, settleMs = 500, timeoutMs = TIMEOUT_MS } = {}) {
    return {
        async open({ unit, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onFrame = () => { } }) {
            const maxEdge = Number(config.maxEdge) || MAX_EDGE;
            let inflight = null, lost = false;
            const gate = createArming({ unitKey: unit?.key ?? unit?.uid, onRecord, onStatus, now, idleMs, label: 'phone input' });
            async function call(args) {
                try {
                    const r = await runAdb(adb, args, { spawn, timeoutMs, onChild: c => inflight = c });
                    if (lost) {
                        lost = false;
                        onStatus(gate.status, gate.busy);
                    }
                    return r;
                }
                catch (e) {
                    if (e.unknown) {
                        lost = true;
                        onStatus('link lost · state unknown', false);
                    }
                    throw e;
                }
                finally {
                    inflight = null;
                }
            }
            const device = await openDevice(call, config.serial).catch(e => { throw Object.assign(Error(`${e.message}. Turn on USB debugging on the phone and accept this computer, or start an emulator (docs/android-control.md)`), { status: e.status ?? 502 }); });
            const { serial, density } = device;
            onLog(`android-adb: device ${serial}, display ${device.size.width}×${device.size.height} px at ${density} dpi · disarmed`);
            const recent = new Map();
            let last = null, swiping = null;
            async function shoot() {
                const img = decodePng(screencapPng((await call(screencapArgs(serial))).stdout), inflateSync);
                const display = displayFor(device.size, img);
                const size = frameSize(img.width, img.height, { maxEdge }), image = resize(img, size.width, size.height), thumb = thumbnail(img);
                let png = null;
                const f = { id: frameId(image), width: size.width, height: size.height, region: { x: 0, y: 0, width: display.width, height: display.height }, captured: { width: img.width, height: img.height }, image, thumb, at: new Date(now()).toISOString(), png: () => png ??= encodePng(image, deflateSync) };
                last = f;
                recent.set(f.id, f);
                while (recent.size > 16)
                    recent.delete(recent.keys().next().value);
                onFrame({ data: toBase64(f.png()), format: 'png', width: f.width, height: f.height, frame: f.id, t: f.at });
                return f;
            }
            const meta = f => ({ id: f.id, width: f.width, height: f.height, region: f.region, captured: f.captured, at: f.at });
            async function drive(action) {
                if (action.x !== undefined && !last)
                    throw refuse('take a screenshot first: coordinates are pixels of the latest frame', { status: 422 });
                const reference = action.basis ? recent.get(action.basis) : last;
                if (action.basis && !reference)
                    throw refuse(`frame ${action.basis} is not one of the last 16 frames of this session; take a screenshot`, { stale: true });
                const before = reference ?? await shoot();
                const mapped = inInputUnits(action, before, toInput);
                const display = { width: before.region.width, height: before.region.height };
                const commands = adbCommands(mapped, { serial, display, density });
                onRecord({ src: 'operator', kind: 'command', ...action, ...(reference ? { frame: reference.id } : {}), ...(mapped.x !== undefined ? { input: { x: mapped.x, y: mapped.y } } : {}) });
                try {
                    swiping = mapped.verb === 'drag' || mapped.verb === 'scroll' ? { x: mapped.toX ?? mapped.x ?? Math.round(display.width / 2), y: mapped.toY ?? mapped.y ?? Math.round(display.height / 2) } : null;
                    for (const args of commands)
                        await call(args);
                }
                catch (e) {
                    onRecord({ src: 'operator', kind: 'note', text: `${action.verb} ${e.unknown ? 'got no clean answer' : 'was not sent'} (${e.message}); ${e.unknown ? 'what reached the phone is unknown, ' : ''}not retried` });
                    if (e.unknown)
                        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
                    throw Object.assign(Error(`${action.verb} failed: ${e.message}; not retried`), { status: 502 });
                }
                finally {
                    swiping = null;
                }
                await sleep(settleMs);
                const after = await shoot();
                const region = changedRegion(before.image, after.image);
                onRecord({ src: 'device', kind: 'reply', verb: action.verb, changed: !!region, ...(region ? { region: { x: region.x, y: region.y, width: region.width, height: region.height } } : {}), frame: after.id });
                return { status: 'sent', changed: !!region, region, frame: meta(after) };
            }
            return {
                serial,
                get status() { return lost ? 'link lost · state unknown' : gate.status; },
                get busy() { return gate.busy; },
                get frame() { return last ? meta(last) : null; },
                controls() {
                    const f = last ? { width: last.width, height: last.height } : null, all = actionSchemas(f);
                    return { verbs: ADB_VERBS, schemas: Object.fromEntries(ADB_VERBS.map(v => [v, all[v]])), rule: coordinateRule(f), frame: last ? meta(last) : null };
                },
                async png({ fresh = false } = {}) {
                    const f = fresh || !last ? await shoot() : last;
                    return { frame: meta(f), png: toBase64(f.png()) };
                },
                async send(record) {
                    if (record?.verb === 'arm')
                        return gate.arm(record);
                    if (record?.verb === 'disarm')
                        return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
                    const action = validateAction(record, { frame: last ? { width: last.width, height: last.height } : null, verbs: ADB_VERBS });
                    if (action.verb === 'screenshot') {
                        const f = await shoot();
                        return { status: 'captured', frame: meta(f), png: toBase64(f.png()), rule: coordinateRule(f) };
                    }
                    if (action.verb === 'wait') {
                        await sleep(action.ms);
                        return { status: 'waited', frame: meta(await shoot()) };
                    }
                    // What a phone does not take (a combo of an unknown key, text it cannot type) is refused before it is paced.
                    adbCommands(action, { serial, display: { width: 2, height: 2 }, density });
                    return gate.act(() => drive(action));
                },
                /** Safing: disarm now, kill the adb call in flight (its outcome is then unknown) and lift a cut-short swipe. */
                async stop() {
                    const cut = inflight, held = swiping;
                    cut?.kill('SIGKILL');
                    gate.disarm(cut ? 'stop · an adb call was cut short; whether it reached the phone is unknown' : 'stop');
                    if (cut && held) {
                        onRecord({ src: 'operator', kind: 'command', verb: 'cancel_touch', input: held, note: 'stop: lift the finger a cut-short swipe may have left down' });
                        await runAdb(adb, cancelTouchArgs(serial, held.x, held.y), { spawn, timeoutMs }).catch(e => {
                            onRecord({ src: 'operator', kind: 'note', text: `cancel_touch failed (${e.message}); whether a touch is still down is unknown, not retried` });
                            onRecord({ src: 'device', kind: 'state', status: 'unknown' });
                        });
                    }
                    return { stopped: true, armed: false };
                },
                async close() {
                    inflight?.kill('SIGKILL');
                    gate.close();
                }
            };
        }
    };
}
export const { open } = createAndroidAdb();
export const identity = identityOver('adb', spawnChild);
