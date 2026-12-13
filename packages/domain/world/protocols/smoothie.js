/**
 * Smoothieware over serial: close enough to GRBL to share the line link, different where it matters most — stopping,
 * overriding and firing the beam. Pure grammar after commandagi's smoothie.ts.
 *
 * - `!`/`~` are out-of-band only when the firmware runs in grbl_mode (M115 `X-GRBL_MODE:1`). Otherwise a bare `!`
 *   lands in the line buffer and corrupts the next command, so the driver does not send it.
 * - 0x18 is a HALT (not a reset): it stops what is planned and flushes the receive buffer. M999 clears it; `$X` on a
 *   machine that is not halted says nothing at all.
 * - The feed override is the queued `M220 S<percent>` (10..1000 %). Smoothie does not implement GRBL's 0x90–0x94
 *   bytes; they would be garbage in the line buffer.
 * - A laser has no M3/M5: power is the S word on G1/G2/G3 as a fraction of laser_module_maximum_s_value (default 1.0),
 *   and M221 scales it. The S field is 12-bit 1.11 fixed point, so a maximum at or above 2 wraps. This module refuses it.
 */
import { motionProblems } from './gcode-lines.js';
import { parseTemps } from './marlin.js';
export { parseTemps };
export const REALTIME = Object.freeze({ status: '?', hold: '!', resume: '~', halt: '\x18' });
/** `ok`, `ok - ignored`, and the `ok T:… B:…` that answers M105 all acknowledge the line just sent. */
export const isAck = line => /^ok\b/i.test(String(line).trim());
/** `error:` (grbl mode), `Error:` (RepRap mode), `!!` (sent while halted) and the broadcast `ALARM:`. */
export const isError = line => /^(error:|ALARM:|!!)/i.test(String(line).trim());
export function verdict(line) { return isAck(line) ? 'ack' : isError(line) ? 'error' : null; }
const numbers = s => s.split(',').map(v => v.trim() === '' ? NaN : Number(v));
/**
 * `<Idle|MPos:0.0000,0.0000,470.7656,85.1522|WPos:0.0000,0.0000,470.5656|F:15000.0,279.0|T:22.2,0.0>` -> { state,
 * mpos?, wpos?, feed?, feedOverride?, spindle?, laser?, nozzle?, nozzleTarget?, bed?, bedTarget?, sd? } or null.
 * MPos carries one value per motor (only the first three are axes); F has two values idle and three running, so the
 * override is always the last one. The parser refuses the pre-2018 comma format (no `|`) and never half-parses it.
 */
export function parseReport(line) {
    const m = /^<([^>]*)>$/.exec(String(line).trim());
    if (!m || !m[1].includes('|'))
        return null;
    const [head, ...fields] = m[1].split('|');
    const state = head.split(':')[0];
    if (!/^[A-Za-z]+$/.test(state))
        return null;
    const out = { state };
    const triple = v => v.length >= 3 && v.slice(0, 3).every(Number.isFinite) ? { x: v[0], y: v[1], z: v[2] } : undefined;
    for (const field of fields) {
        const i = field.indexOf(':');
        if (i < 0)
            continue;
        const key = field.slice(0, i), v = numbers(field.slice(i + 1));
        const set = (k, x) => { if (Number.isFinite(x))
            out[k] = x; };
        if (key === 'MPos') {
            const t = triple(v);
            if (t)
                out.mpos = t;
        }
        else if (key === 'WPos') {
            const t = triple(v);
            if (t)
                out.wpos = t;
        }
        else if (key === 'F') {
            set('feedOverride', v.at(-1));
            if (v.length >= 3)
                set('feed', v[0]);
        }
        else if (key === 'S')
            set('spindle', v[0]);
        else if (key === 'L')
            set('laser', v[0]);
        else if (key === 'T') {
            set('nozzle', v[0]);
            set('nozzleTarget', v[1]);
        }
        else if (key === 'B') {
            set('bed', v[0]);
            set('bedTarget', v[1]);
        }
        else if (key === 'SD')
            set('sd', v[1]);
    }
    return out;
}
/** A report as a gcode-chat state record's fields. Laser power stays the firmware's fraction (0..laserMaxS). */
export function reportState(r) {
    const values = {};
    const pos = r.mpos ?? r.wpos;
    if (pos)
        Object.assign(values, pos);
    for (const k of ['feed', 'feedOverride', 'spindle', 'laser', 'nozzle', 'nozzleTarget', 'bed', 'bedTarget'])
        if (r[k] !== undefined)
            values[k] = r[k];
    return { status: r.state.toLowerCase(), values, ...(!r.mpos && r.wpos ? { frame: 'work' } : {}) };
}
/** M115: `FIRMWARE_NAME:Smoothieware, … FIRMWARE_VERSION:edge-94de12c, … X-AXES:5, X-GRBL_MODE:0` -> { grblMode?, axes?, version? } or null. */
export function parseCapabilities(line) {
    const l = String(line);
    if (!/FIRMWARE_NAME:\s*Smoothie/i.test(l))
        return null;
    const out = {};
    const g = /X-GRBL_MODE:\s*(\d+)/.exec(l);
    if (g)
        out.grblMode = g[1] !== '0';
    const a = /X-AXES:\s*(\d+)/.exec(l);
    if (a)
        out.axes = Number(a[1]);
    const v = /FIRMWARE_VERSION:\s*([^,]+)/.exec(l);
    if (v)
        out.version = v[1].trim();
    return out;
}
export const TOOLS = Object.freeze(['laser', 'spindle', 'fdm']);
/** Refuses a laser_module_maximum_s_value the firmware's 12-bit S field cannot hold (it wraps at ~2.0). */
export function checkLaserMaxS(v) {
    if (!Number.isFinite(v) || v <= 0 || v >= 2)
        throw Error(`laser_module_maximum_s_value ${v} is out of range: the firmware's S field saturates near 2.0`);
    return v;
}
/**
 * What a program must not contain for the declared tool: `$` commands (settings and unlocks are explicit actions,
 * not program lines). On a laser also M3/M4/M5 (Smoothie's laser module has none: the machine would move and never
 * cut) and an S word above laser_module_maximum_s_value.
 */
export function programProblems(lines, { tool, laserMaxS = 1 } = {}) {
    const problems = motionProblems(lines, { dialect: 'Smoothieware' });
    for (const { n, text } of lines) {
        if (/^\$/.test(text))
            problems.push(`line ${n}: ${text} is a controller command, not a program line`);
        if (tool !== 'laser')
            continue;
        if (/(?:^|\s)M0*[345](?!\d)/i.test(text))
            problems.push(`line ${n}: Smoothie's laser has no M3/M4/M5; power is the S word on G1/G2/G3`);
        // On motion lines S is beam power; an M221 S80 (a percentage scale) is not.
        if (/(?:^|\s)M\d/i.test(text))
            continue;
        for (const m of text.matchAll(/S\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/gi))
            if (Number(m[1]) > laserMaxS)
                problems.push(`line ${n}: S${m[1]} exceeds laser_module_maximum_s_value ${laserMaxS}`);
    }
    return problems;
}
/** M220 S<percent>, clamped to the firmware's 10..1000. */
export function feedOverrideLine(percent) {
    if (!Number.isFinite(percent))
        throw Error('feed override must be a number');
    return `M220 S${Math.round(Math.max(10, Math.min(1000, percent)))}`;
}
/** M221 S<percent>: the laser module's global power scale, the only laser power control outside a motion line. */
export function laserScaleLine(percent) {
    if (!Number.isFinite(percent) || percent < 0 || percent > 100)
        throw Error('power must be a percentage from 0 to 100');
    return `M221 S${Math.round(percent)}`;
}
/** Spindle rpm (M3; there is no M4 on Smoothie) or M5 at zero. */
export function spindleLine(rpm) {
    if (!Number.isFinite(rpm) || rpm < 0)
        throw Error('spindle speed must be a non-negative number');
    return Math.round(rpm) === 0 ? 'M5' : `M3 S${Math.round(rpm)}`;
}
export const MAX_LINE = 127;
export const IDENTIFY = 'M115';
export const SYNC = 'M400';
/** Clears a halt; always answers. */
export const CLEAR_HALT = 'M999';
/** `$H` homes in both grbl and RepRap mode (G28's meaning swaps with grbl_mode). */
export const HOME = '$H';
