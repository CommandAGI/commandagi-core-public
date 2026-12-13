/**
 * Klipper through Moonraker's native HTTP API: paths, G-code scripts and state mapping (pure). The host driver is
 * packages/runtime/local-host/drivers/moonraker-http.mjs.
 *
 *   probe   GET  /server/info (klippy_state) · GET /printer/objects/list (which heaters exist: extruder, extruder1 …)
 *   start   POST /server/files/upload (multipart: file, root=gcodes, checksum=sha256) → POST /printer/print/start?filename=<reported path>
 *   pause   POST /printer/print/pause · resume /printer/print/resume · cancel /printer/print/cancel
 *   home    POST /printer/gcode/script?script=G28 (blocks until homing finishes: long timeout)
 *   set     SET_HEATER_TEMPERATURE HEATER=<extruder|extruder<n>|heater_bed> TARGET=n · M220 S<percent>
 *   status  GET  /printer/objects/query?webhooks&print_stats&virtual_sdcard&gcode_move&toolhead&<heaters>[&<laser>]
 *   place   GET  /printer/objects/query?gcode_move&toolhead (the work offset, just before a program is judged)
 *
 * Klipper has no spindle or laser object of its own: a laser is a PWM pin the config names (`[output_pin laser]`, or
 * `[pwm_tool laser]`). When the unit declares that object (`laserObject`), the driver reports its `value` (Klipper's
 * pin value normalized by the pin's `scale`, 0..1) as `laser`. A spindle's PWM pin says nothing about rpm, so the
 * driver never reports `spindle` from Klipper.
 *
 * Two state axes: `print_stats.state` (the job) and the host (`webhooks.state` / `klippy_state`). After an MCU
 * shutdown the job axis still says `standby`; the host axis wins. Nothing here calls /printer/emergency_stop.
 */
import { printState, nozzleKeys, MAX_TOOLS } from './printjob.js';
const HOST_FAULTS = ['shutdown', 'error', 'startup', 'disconnected'];
/**
 * Klipper's two axes → print-job status. `complete`, `cancelled` and `standby` are all `idle`; a host that is
 * starting, shut down, in error or disconnected is `error` whatever the job axis says; an unrecognized job
 * state is `unknown`, never `idle`.
 */
export function klipperStatus(printState, klippyState) {
    if (HOST_FAULTS.includes(klippyState))
        return 'error';
    switch (printState) {
        case 'printing': return 'printing';
        case 'paused': return 'paused';
        case 'error': return 'error';
        case 'standby':
        case 'complete':
        case 'cancelled': return 'idle';
        default: return 'unknown';
    }
}
/** Klipper's name for extruder `n`: `extruder`, `extruder1`, `extruder2` … */
export const extruderName = n => n > 0 ? `extruder${n}` : 'extruder';
/** Extruder number from a Klipper object name, or -1. */
const extruderNumber = name => { const m = /^extruder(\d*)$/.exec(name ?? ''); return m ? (m[1] ? Number(m[1]) : 0) : -1; };
/** The extruders an objects list names, in order (`['extruder']` when the list is not known). */
export function moonrakerExtruders(objects) {
    if (!objects)
        return ['extruder'];
    return [...objects].filter(o => extruderNumber(o) >= 0 && extruderNumber(o) < MAX_TOOLS).sort((a, b) => extruderNumber(a) - extruderNumber(b));
}
/** The objects one poll asks for. Moonraker omits objects the config lacks, so key presence is the only signal. */
export function moonrakerQueryPath(extruders = ['extruder'], { bed = true, laser = null } = {}) {
    const names = ['webhooks', 'print_stats', 'virtual_sdcard', 'gcode_move', 'toolhead', ...[extruders].flat(), ...(bed ? ['heater_bed'] : []), ...(laser ? [laser] : [])];
    return `/printer/objects/query?${names.map(encodeURIComponent).join('&')}`;
}
/** The Klipper object a unit declares for its laser: `output_pin <name>` or `pwm_tool <name>` → that name, else throws. */
export function laserObject(declared) {
    const s = String(declared ?? '').trim().replace(/\s+/g, ' ');
    if (!s)
        return null;
    if (!/^(output_pin|pwm_tool) [A-Za-z0-9_]+$/.test(s))
        throw Error('the laser is a Klipper object: output_pin <name> or pwm_tool <name>');
    return s;
}
/**
 * One query's `result.status` → a print-job state record. extruder<n> → nozzle<n>; position only when x, y and z are
 * homed; `laser` from the declared laser object's value (0..1) when the query carried it.
 */
export function moonrakerState(status, { laser = null } = {}) {
    const s = status ?? {};
    const ps = s.print_stats?.state, ks = s.webhooks?.state;
    const st = klipperStatus(ps, ks);
    const values = {};
    for (const [name, heater] of Object.entries(s)) {
        const n = extruderNumber(name);
        if (n >= 0 && n < MAX_TOOLS && heater) {
            const [k, kt] = nozzleKeys(n);
            values[k] = heater.temperature;
            values[kt] = heater.target;
        }
    }
    const selected = extruderNumber(s.toolhead?.extruder);
    if (selected >= 0)
        values.tool = selected;
    const bed = s.heater_bed;
    if (bed) {
        values.bed = bed.temperature;
        values.bedTarget = bed.target;
    }
    const homed = String(s.toolhead?.homed_axes ?? '').toLowerCase();
    const pos = s.toolhead?.position;
    if (['x', 'y', 'z'].every(a => homed.includes(a)) && Array.isArray(pos))
        [values.x, values.y, values.z] = pos;
    // speed_factor is a fraction (1.0 = as programmed); M220 and our feedOverride are percent.
    if (typeof s.gcode_move?.speed_factor === 'number')
        values.feedOverride = Math.round(s.gcode_move.speed_factor * 100);
    if (laser && typeof s[laser]?.value === 'number')
        values.laser = s[laser].value;
    const active = st === 'printing' || st === 'paused';
    return printState({ status: st, progress: active ? s.virtual_sdcard?.progress : undefined, file: active ? s.print_stats?.filename : undefined, values });
}
/** The one query for the place. */
export const MOONRAKER_PLACE_PATH = '/printer/objects/query?gcode_move&toolhead';
const xyz = v => Array.isArray(v) && v.slice(0, 3).length === 3 && v.slice(0, 3).every(Number.isFinite) ? v.slice(0, 3) : null;
const round = v => Math.round(v * 1000) / 1000;
/**
 * The work offset a query says (admission.js `lineReach`), or null when it gives none. Klipper moves a word to word +
 * base. `homing_origin` is the SET_GCODE_OFFSET part and what a home sets the base to (`home`); a G92 is only in the
 * base, which is `position` − `gcode_position` (`offset`). `at`: the tool's word, once x, y and z are homed.
 */
export function moonrakerPlace(status) {
    const move = status?.gcode_move, home = xyz(move?.homing_origin);
    if (!home)
        return null;
    const position = xyz(move.position), word = xyz(move.gcode_position);
    const homed = String(status.toolhead?.homed_axes ?? '').toLowerCase();
    return {
        home,
        offset: position && word ? position.map((v, i) => round(v - word[i])) : home,
        at: word && ['x', 'y', 'z'].every(a => homed.includes(a)) ? word : null
    };
}
/** A G-code script for `home` / `set`, or null when this verb/target has none on Klipper. A nozzle names its tool (default 0). */
export function moonrakerScript(cmd) {
    const extruder = extruderName(Number.isInteger(cmd.tool) ? cmd.tool : 0);
    if (cmd.verb === 'home')
        return 'G28';
    if (cmd.verb !== 'set')
        return null;
    if (cmd.target === 'nozzle')
        return `SET_HEATER_TEMPERATURE HEATER=${extruder} TARGET=${Math.round(cmd.value)}`;
    if (cmd.target === 'bed')
        return `SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=${Math.round(cmd.value)}`;
    if (cmd.target === 'feedOverride')
        return `M220 S${Math.round(cmd.value)}`;
    return null;
}
/** The job-verb endpoint, or null. */
export const moonrakerJobPath = verb => ({ pause: '/printer/print/pause', resume: '/printer/print/resume', cancel: '/printer/print/cancel' })[verb] ?? null;
/** Unwrap Moonraker's envelope: `{ result }` on success, `{ error: { code, message } }` with a non-2xx status. */
export function moonrakerAnswer(http, json) {
    if (http === 401 || http === 403)
        return { ok: false, text: 'unauthorized: Moonraker wants an API key (or this host is not a trusted client)' };
    if (http < 200 || http >= 300) {
        const m = json?.error?.message;
        return { ok: false, text: `${http}${m ? ': ' + String(m).slice(0, 200) : ''}` };
    }
    return { ok: true, result: json?.result, text: typeof json?.result === 'string' ? json.result : 'ok' };
}
