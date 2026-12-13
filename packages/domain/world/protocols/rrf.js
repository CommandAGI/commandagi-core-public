/**
 * Duet / RepRapFirmware 3.1+ standalone HTTP (`rr_*`): upload checksum, status mapping and G-code for each verb
 * (pure). The host driver is packages/runtime/local-host/drivers/duet-http.mjs.
 *
 *   connect GET  /rr_connect?password=…&sessionKey=yes&time=…   → { err, apiLevel, sessionKey }; X-Session-Key after
 *   start   POST /rr_upload?name=/gcodes/<file>&time=…&crc32=…  (raw body; { err: 0 } = stored intact)
 *           GET  /rr_gcode?gcode=M32 "<path>"                  select and start
 *   pause   M25 · resume M24 · cancel M25, wait for `paused`, then M0 (cancel.g runs only from a paused print)
 *   home    G28 · set M104 S / M140 S (FFF) · M3 S<rpm> / M5 (CNC) · M3 S<0..laserMaxS> / M5 (Laser) · M220 S<percent>
 *   status  GET  /rr_model?key=state|job|move|heat|tools (every ~2 s: the HTTP session times out after 8 s idle)
 *           GET  /rr_reply  drained each poll; RRF keeps one reply per client and drops it under pressure
 *
 * RRF 3.6 removed rr_status, and it reports speed as a percent where rr_model reports a fraction. So there is no
 * fallback to it: the driver refuses a board whose rr_connect has no apiLevel ≥ 1.
 *
 * A Duet in SBC mode (a Raspberry Pi runs DuetSoftwareFramework, 3.3+) answers the same object model over its own
 * HTTP API instead (DuetWebServer, what Duet Web Control uses in SBC mode):
 *
 *   connect GET  /machine/connect?password=…   → { sessionKey }; X-Session-Key after (404 on a DSF without it)
 *   status  GET  /machine/model (DSF 3.5+; /machine/status before) → the whole object model in one answer
 *   start   PUT  /machine/file/<0:/gcodes/file> (raw body) · GET /machine/fileinfo/<path> (size checked: DSF has no crc)
 *           POST /machine/code  M32 "<path>"   (text body; the answer is the code's reply text, `Error: …` refused)
 *   verbs   POST /machine/code  the same G-code as standalone
 */
import { printState, nozzleKeys, MAX_TOOLS } from './printjob.js';
let table;
/** CRC-32 (IEEE 802.3) of a string (UTF-8) or bytes, 8 lowercase hex digits: rr_upload's `crc32`. */
export function crc32Hex(input) {
    table ??= Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++)
        c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c >>> 0; });
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    let crc = 0xffffffff;
    for (const b of bytes)
        crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
    return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}
/** RRF's `time` parameter: local ISO-like time with no zone suffix (a trailing Z is rejected). */
export function rrfTime(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
/** rr_connect's answer → { ok, apiLevel, sessionKey } | { ok: false, reason }. */
export function rrfConnect(json) {
    if (!json || typeof json !== 'object')
        return { ok: false, reason: 'rr_connect did not answer with JSON: not a standalone RepRapFirmware board (an SBC/DSF Duet speaks machine/*)' };
    if (json.err === 1)
        return { ok: false, reason: 'wrong board password' };
    if (json.err === 2)
        return { ok: false, reason: 'no free HTTP session on the board' };
    if (json.err !== 0)
        return { ok: false, reason: `rr_connect err ${json.err}` };
    if (!(json.apiLevel >= 1))
        return { ok: false, reason: 'firmware older than RepRapFirmware 3.1 (no rr_model); update the firmware' };
    return { ok: true, apiLevel: json.apiLevel, sessionKey: typeof json.sessionKey === 'number' ? json.sessionKey : null, boardType: json.boardType };
}
/**
 * `state.status` → print-job status. `busy` is a print only with a file loaded (a jog is busy too). `pausing` is
 * still moving, so it is `printing` until the board says `paused`. halted/off/starting/updating cannot take a job:
 * `error`. Any word not recognized: `unknown`.
 */
export function rrfStatus(status, jobLoaded) {
    switch (status) {
        case 'processing':
        case 'simulating':
        case 'resuming':
        case 'pausing':
        case 'cancelling':
        case 'changingTool': return 'printing';
        case 'paused': return 'paused';
        case 'busy': return jobLoaded ? 'printing' : 'unknown';
        case 'idle': return 'idle';
        case 'halted':
        case 'off':
        case 'starting':
        case 'updating': return 'error';
        default: return 'unknown';
    }
}
/**
 * Object-model pieces → a print-job state record. Progress is filePosition / file.size, like Duet Web Control.
 * Every tool's first heater is a nozzle (tool 0 `nozzle`, tool n `nozzle<n>`); `tool` is the selected one. In CNC mode
 * the selected tool's spindle (else spindle 0) gives `spindle` (`current`, negative = counter-clockwise: the speed
 * the board outputs, which is a measurement only where a tachometer is fitted) and `spindleTarget` (`active`); in
 * Laser mode `move.currentMove.laserPwm` gives `laser` (0..1).
 */
export function rrfState({ state, job, file, move, heat, tools, spindles }) {
    const loaded = typeof job?.filePosition === 'number';
    const st = rrfStatus(state?.status, loaded);
    const values = {};
    if (typeof move?.speedFactor === 'number')
        values.feedOverride = Math.round(move.speedFactor * 100); // fraction in the model, percent in M220
    const axes = move?.axes ?? [];
    const axis = l => axes.find(a => String(a.letter ?? '').toUpperCase() === l);
    const xyz = ['X', 'Y', 'Z'].map(axis);
    if (xyz.every(a => a && typeof a.machinePosition === 'number' && a.homed !== false))
        [values.x, values.y, values.z] = xyz.map(a => a.machinePosition);
    const heaters = heat?.heaters ?? [];
    const bedIdx = (heat?.bedHeaters ?? []).find(i => i >= 0);
    if (bedIdx !== undefined && heaters[bedIdx]) {
        values.bed = heaters[bedIdx].current;
        values.bedTarget = heaters[bedIdx].active;
    }
    for (const [i, tool] of (Array.isArray(tools) ? tools : []).entries()) {
        const n = Number.isInteger(tool?.number) ? tool.number : i, h = tool?.heaters?.[0];
        if (n >= 0 && n < MAX_TOOLS && typeof h === 'number' && heaters[h]) {
            const [k, kt] = nozzleKeys(n);
            values[k] = heaters[h].current;
            values[kt] = heaters[h].active;
        }
    }
    if (Number.isInteger(state?.currentTool) && state.currentTool >= 0)
        values.tool = state.currentTool;
    if (state?.machineMode === 'CNC' && Array.isArray(spindles)) {
        const selected = (Array.isArray(tools) ? tools : []).find((t, i) => (Number.isInteger(t?.number) ? t.number : i) === state.currentTool);
        const sp = spindles[Number.isInteger(selected?.spindle) && selected.spindle >= 0 ? selected.spindle : 0];
        if (sp) {
            values.spindle = sp.current;
            values.spindleTarget = sp.active;
        }
    }
    if (state?.machineMode === 'Laser' && typeof move?.currentMove?.laserPwm === 'number')
        values.laser = move.currentMove.laserPwm;
    const active = st === 'printing' || st === 'paused';
    const size = file?.size;
    return printState({ status: st, progress: active && loaded && size > 0 ? job.filePosition / size : undefined, file: active ? file?.fileName : undefined, values });
}
/**
 * The G-code for `home` / `set` in this machine mode (`state.machineMode`: FFF | CNC | Laser), or a refusal.
 * Refuses a setpoint that the mode does not have, and never translates it into something else.
 * → { gcode } | { reason }
 */
export function rrfGcode(cmd, mode, { laserMaxS = 255 } = {}) {
    if (cmd.verb === 'home')
        return { gcode: 'G28' };
    if (cmd.verb !== 'set')
        return { reason: `no G-code for ${cmd.verb}` };
    const n = Math.round(cmd.value);
    switch (cmd.target) {
        case 'feedOverride': return { gcode: `M220 S${n}` };
        // M104 T<n> sets that tool's active temperature; without T, the selected tool's.
        case 'nozzle': return mode === 'FFF' ? { gcode: `M104 S${n}${Number.isInteger(cmd.tool) ? ` T${cmd.tool}` : ''}` } : { reason: `this board is in ${mode ?? 'an unreported'} mode; nozzle temperature needs FFF` };
        case 'bed': return mode === 'FFF' ? { gcode: `M140 S${n}` } : { reason: `this board is in ${mode ?? 'an unreported'} mode; bed temperature needs FFF` };
        case 'spindle': return mode === 'CNC' ? { gcode: n === 0 ? 'M5' : `M3 S${n}` } : { reason: `this board is in ${mode ?? 'an unreported'} mode; spindle speed needs CNC` };
        // laser power is a 0..1 fraction here and 0..M452 R (default 255) on the S word; 0 turns the laser off (M5), not M3 S0.
        case 'laser': return mode === 'Laser' ? { gcode: cmd.value === 0 ? 'M5' : `M3 S${Math.round(cmd.value * laserMaxS)}` } : { reason: `this board is in ${mode ?? 'an unreported'} mode; laser power needs Laser` };
        default: return { reason: `no G-code for set ${cmd.target}` };
    }
}
/** DSF's /machine/connect answer → { ok, sessionKey } | { ok: false, reason } (403: wrong password). */
export function dsfConnect(http, json) {
    if (http === 403 || http === 401)
        return { ok: false, reason: 'wrong board password' };
    if (http === 404)
        return { ok: true, sessionKey: null }; // a DSF before sessions: no password, no key
    if (http === 502 || http === 503)
        return { ok: false, reason: 'DuetSoftwareFramework is not connected to the board (DCS stopped or the board is off)' };
    if (http < 200 || http >= 300)
        return { ok: false, reason: `/machine/connect answered ${http}` };
    return { ok: true, sessionKey: json?.sessionKey != null ? String(json.sessionKey) : null };
}
/** The file path a DSF upload and M32 name: the SD card's gcodes folder. */
export const dsfFilePath = file => `0:/gcodes/${file}`;
/** /machine/code's answer text: a G-code reply; `Error: …` means that the board refused the code. */
export function dsfCodeAnswer(http, text) {
    const t = String(text ?? '').trim();
    if (http < 200 || http >= 300)
        return { ok: false, text: `HTTP ${http}${t ? ': ' + t.slice(0, 200) : ''}` };
    if (/^Error:/im.test(t))
        return { ok: false, text: t.slice(0, 300) };
    return { ok: true, text: t ? t.slice(0, 300) : 'done' };
}
/** rr_gcode's answer: `{ buff: n }` queued; `{ err: 1 }` did not fit, and the board DROPPED it. */
export function rrfGcodeAnswer(json) {
    if (json && typeof json.err === 'number' && json.err !== 0)
        return { ok: false, text: 'dropped: the board\'s G-code buffer was full' };
    return { ok: true, text: typeof json?.buff === 'number' ? `queued (buffer ${json.buff})` : 'queued' };
}
