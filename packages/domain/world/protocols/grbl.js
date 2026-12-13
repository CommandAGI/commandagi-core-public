/**
 * GRBL 1.1 as spoken on the wire — by a GRBL board over USB serial and, byte for byte, by FluidNC and grblHAL on TCP
 * port 23 (docs/devices.md § drivers). Pure grammar: line classification, status reports, settings, realtime bytes,
 * feed-override stepping and S scaling. After commandagi's grbl.ts / grbl-network.ts, in plain JS.
 *
 * Three facts shape the drivers that use this:
 * - The controller's interrupt handler consumes realtime bytes (`?` `!` `~` 0x18 0x90–0x94): no newline, no `ok`,
 *   and they must overtake a queue that waits for an ack. The driver writes each as one byte (latin1, never utf-8:
 *   0x90 in utf-8 is two bytes, and FluidNC treats every byte ≥ 0x80 as realtime).
 * - `Idle` means the planner drained. That also happens between the lines of a program that streams correctly. By
 *   itself it never means "the job is done".
 * - S is on the controller's own scale, 0..$30. A percentage written as S (what commandagi's laser emitter did) gives
 *   S40 = 4 % on a $30=1000 machine. This module scales power against $30 as read from the controller.
 */
/**
 * Realtime commands, one byte each. `spindleStop` (0x9E) is a toggle that GRBL 1.1 and FluidNC act on only in Hold: a
 * first one stops a running spindle, a second one turns it back on (grbl doc/markdown/commands.md "0x9E : Toggle
 * Spindle Stop"; FluidNC src/Protocol.cpp protocol_do_accessory_override). Send it only when a report says the spindle
 * is on.
 */
export const REALTIME = Object.freeze({
    status: '?', hold: '!', resume: '~', reset: '\x18',
    feed100: '\x90', feedPlus10: '\x91', feedMinus10: '\x92', feedPlus1: '\x93', feedMinus1: '\x94',
    spindleStop: '\x9e'
});
const REALTIME_BYTES = new Set(Object.values(REALTIME));
export const isRealtime = b => typeof b === 'string' && REALTIME_BYTES.has(b);
/** GRBL 1.1 alarm codes (grbl/doc/csv/alarm_codes_en_US.csv). */
export const ALARMS = Object.freeze({
    1: 'hard limit triggered; machine position is likely lost, re-home',
    2: 'motion target exceeds machine travel (soft limit)',
    3: 'reset while in motion; position may be lost, re-home',
    4: 'probe fail: probe not in the expected initial state',
    5: 'probe fail: probe did not contact the workpiece',
    6: 'homing fail: reset during homing',
    7: 'homing fail: safety door opened during homing',
    8: 'homing fail: could not clear the limit switch when pulling off',
    9: 'homing fail: limit switch not found within search distance'
});
/** ok | error | alarm | report | welcome | message | setting | other */
export function classify(line) {
    const l = String(line).trim();
    if (/^ok\b/i.test(l))
        return 'ok';
    if (/^error:/i.test(l))
        return 'error';
    if (/^ALARM:/i.test(l))
        return 'alarm';
    if (/^<[^>]*>$/.test(l))
        return 'report';
    if (/^Grbl(HAL)?\s+\S+/i.test(l))
        return 'welcome';
    if (/^\[.*\]$/.test(l))
        return 'message';
    if (/^\$\d+=/.test(l))
        return 'setting';
    return 'other';
}
/**
 * What a line means to the one command in flight: 'ack' (ok), 'error' (error:N rejects it; ALARM:N halts the machine,
 * so it rejects it too — an alarm that only reached the log would leave a runner streaming into a stopped
 * controller), or null.
 */
export function verdict(line) {
    const c = classify(line);
    return c === 'ok' ? 'ack' : c === 'error' || c === 'alarm' ? 'error' : null;
}
/** `ALARM:1` -> '1: hard limit triggered…' (the raw line stays in the record; this text is for people). */
export function describeAlarm(line) {
    const m = /^ALARM:\s*(\d+)/i.exec(String(line).trim());
    return m ? `${m[1]}: ${ALARMS[m[1]] ?? 'unknown alarm'}` : null;
}
const numbers = s => s.split(',').map(v => v.trim() === '' ? NaN : Number(v));
const triple = vals => vals.length >= 3 && vals.slice(0, 3).every(Number.isFinite) ? { x: vals[0], y: vals[1], z: vals[2] } : undefined;
/** Positions past the third (a grblHAL / FluidNC machine with more axes reports them in axis order), or undefined. */
const beyond = vals => vals.length > 3 && vals.slice(0, 3).every(Number.isFinite) && vals.slice(3).every(Number.isFinite) ? vals.slice(3) : undefined;
/**
 * A status report — `<Idle|MPos:0.000,0.000,0.000|Bf:15,128|FS:0,0|Ov:100,100,100>` — or null for any other line.
 * -> { state, sub?, mpos?, wpos?, wco?, more?: { mpos?|wpos?: [4th, 5th …] }, feed?, speed?, buffer?: { blocks, bytes }, line?, overrides?: { feed, rapid,
 * spindle }, pins?, accessories? }. The parser drops unparseable numbers and never guesses them.
 */
export function parseReport(line) {
    const m = /^<([^>]*)>$/.exec(String(line).trim());
    if (!m)
        return null;
    const [head, ...fields] = m[1].split('|');
    const [state, sub] = head.split(':');
    if (!/^[A-Za-z]+$/.test(state ?? ''))
        return null;
    const out = { state };
    if (sub !== undefined && sub !== '')
        out.sub = Number.isFinite(Number(sub)) ? Number(sub) : sub;
    for (const field of fields) {
        const i = field.indexOf(':');
        if (i < 0)
            continue;
        const key = field.slice(0, i), raw = field.slice(i + 1), vals = numbers(raw);
        if (key === 'MPos' || key === 'WPos') {
            const k = key === 'MPos' ? 'mpos' : 'wpos';
            out[k] = triple(vals);
            if (out[k] && beyond(vals))
                (out.more ??= {})[k] = beyond(vals);
        }
        else if (key === 'WCO')
            out.wco = triple(vals);
        else if (key === 'FS') {
            if (Number.isFinite(vals[0]))
                out.feed = vals[0];
            if (Number.isFinite(vals[1]))
                out.speed = vals[1];
        }
        else if (key === 'F') {
            if (Number.isFinite(vals[0]))
                out.feed = vals[0];
        }
        else if (key === 'Bf' && vals.length >= 2 && vals.every(Number.isFinite))
            out.buffer = { blocks: vals[0], bytes: vals[1] };
        else if (key === 'Ln' && Number.isFinite(vals[0]))
            out.line = vals[0];
        else if (key === 'Ov' && vals.length >= 3 && vals.every(Number.isFinite))
            out.overrides = { feed: vals[0], rapid: vals[1], spindle: vals[2] };
        else if (key === 'Pn')
            out.pins = raw;
        else if (key === 'A')
            out.accessories = raw;
    }
    for (const k of ['mpos', 'wpos', 'wco'])
        if (out[k] === undefined)
            delete out[k];
    return out;
}
/**
 * A report as a gcode-chat state record's fields: { status, values, frame?, offset? }. Machine position when the
 * controller reports MPos; WPos gets frame 'work'. A report that carries WCO beside MPos keeps the offset the
 * controller reported (`offset`), so a reader puts the machine position in the program's frame itself: WPos = MPos −
 * WCO. The offset is not folded into `values`: the record says what the controller reported, not a computed position.
 * S goes to `laser` when the controller is known to be in laser mode ($32=1), otherwise to `spindle`, on the
 * controller's own 0..$30 scale, never a percentage. `axes` is the axis letters that the controller reported
 * (`parseAxes`, e.g. 'XYZA'). They name the positions past Z (`a`). When the letters are not known, the function drops
 * those positions and never guesses.
 */
export function reportState(report, { laserMode = false, axes = null } = {}) {
    const values = {};
    const pos = report.mpos ?? report.wpos;
    if (pos)
        Object.assign(values, pos);
    const more = report.mpos ? report.more?.mpos : report.more?.wpos;
    if (more && typeof axes === 'string')
        more.forEach((v, i) => { const k = axes[3 + i]; if (k)
            values[k.toLowerCase()] = v; });
    if (report.feed !== undefined)
        values.feed = report.feed;
    if (report.speed !== undefined)
        values[laserMode ? 'laser' : 'spindle'] = report.speed;
    if (report.overrides)
        values.feedOverride = report.overrides.feed;
    return { status: report.state.toLowerCase(), values, ...(!report.mpos && report.wpos ? { frame: 'work' } : {}), ...(report.mpos && report.wco ? { offset: report.wco } : {}) };
}
/**
 * `<Hold:0|…>`: the hold is complete and motion has stopped. `Hold:1` is still decelerating (grbl
 * doc/markdown/interface.md "Machine State"; FluidNC src/Report.cpp state_name).
 */
export const holdComplete = report => report?.state === 'Hold' && report.sub === 0;
/**
 * The spindle as a report shows it: 'on' | 'off' | null (the report does not say). `A:` lists S (CW) or C (CCW) while
 * the spindle runs, and appears only together with `Ov:`; so `Ov:` without `A:`, or `A:` without S or C, is off (grbl
 * doc/markdown/interface.md "Accessory State"; FluidNC src/Report.cpp). Otherwise the FS speed: GRBL and FluidNC set
 * it to 0 when they switch the spindle off.
 */
export function spindleOf(report) {
    if (!report)
        return null;
    if (report.accessories !== undefined)
        return /[SC]/.test(report.accessories) ? 'on' : 'off';
    if (report.overrides)
        return 'off';
    if (report.speed !== undefined)
        return report.speed > 0 ? 'on' : 'off';
    return null;
}
/** The one state from which a program may stream. A whitelist: it refuses states that FluidNC/grblHAL add. */
export const STREAMABLE = 'Idle';
/** `$30=1000` / `$30=1000.000` (FluidNC) -> { key: 30, value: 1000 } or null. */
export function parseSetting(line) {
    const m = /^\$(\d+)=\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*$/.exec(String(line).trim());
    return m ? { key: Number(m[1]), value: Number(m[2]) } : null;
}
/**
 * What a controller's `$$` says against what the machine is declared to be: soft limits on ($20=1) and the travel
 * ($130..$132, mm) of `travelMm` [x, y, z] (a definition's `process.mill.travel_mm`, or the world's). GRBL enforces
 * soft limits only from these settings, so a controller left at its defaults (often $20=0 and $130..$132=200) lets a
 * program drive the machine past its frame. → [{ key, setting, read, want, command }], one per setting that differs
 * or was not read; `command` is the exact line that fixes it. A proposal for a person to apply: nothing here, and no
 * driver, ever sends it (`docs/devices.md` § G-code on a named serial port).
 */
export function settingsProposal(settings, { travelMm = null, softLimits = true } = {}) {
    const want = [];
    // GRBL refuses $20=1 while homing is off (error:10, settings.c): a machine read with $22=0 gets no soft limits, and
    // its jogs are held to the travel from a declared position instead (docs/devices.md § a declared position).
    if (softLimits && settings?.[22] !== 0)
        want.push([20, 'soft limits', 1]);
    const travel = Array.isArray(travelMm) ? travelMm : [];
    ['x', 'y', 'z'].forEach((axis, i) => {
        if (Number.isFinite(travel[i]) && travel[i] > 0)
            want.push([130 + i, `${axis} max travel (mm)`, travel[i]]);
    });
    const out = [];
    for (const [key, setting, value] of want) {
        const read = Number.isFinite(settings?.[key]) ? settings[key] : null;
        if (read === null || Math.abs(read - value) > 1e-3)
            out.push({ key, setting, read, want: value, command: `$${key}=${value}` });
    }
    return out;
}
/**
 * Where the tool is in the frame a word means, from what `$#` and `$G` answered and a status report: { at: [x, y, z]
 * in mm, frame, modes }, or null when any of it is missing. `$#` lists every stored offset, `[GC:…]` names the one in
 * use and the modes an earlier session left, and WPos = MPos − (the frame + G92 + TLO on Z) (grbl
 * doc/markdown/commands.md "$#"; interface.md "WCO"). `inches` is $13=1: the two answers are in inches then.
 */
/**
 * The offsets `$#` lists, by name: { G54: [x, y, z], …, G92: [x, y, z], TLO: [z] }, in the controller's units. A line
 * that is not an offset (`[PRB:…]`, `ok`) is not in it.
 */
export const parseParameters = lines => Object.fromEntries((lines ?? []).flatMap(l => { const m = /^\[(G5[4-9](?:\.\d)?|G28|G30|G92|TLO):([^\]:]*)/.exec(String(l).trim()); return m ? [[m[1], numbers(m[2])]] : []; }));
export function placeOf(parameters, parserState, report, { inches = false } = {}) {
    const table = parseParameters(parameters);
    const active = parserState.map(l => /^\[GC:([^\]]*)\]$/.exec(String(l).trim())?.[1]).find(Boolean)?.split(/\s+/) ?? [];
    const frame = active.find(w => /^G5[4-9](?:\.\d)?$/.test(w)), modes = active.filter(w => /^G(?:20|21|90|91)$/.test(w));
    const stored = table[frame], shift = table.G92, tool = table.TLO?.at(-1), pos = report?.mpos ?? report?.wpos;
    const scale = inches ? 25.4 : 1, used = [...(stored ?? []).slice(0, 3), ...(shift ?? []).slice(0, 3), tool];
    if (!pos || modes.length !== 2 || used.length !== 7 || !used.every(Number.isFinite))
        return null;
    const offset = report.mpos ? [stored[0] + shift[0], stored[1] + shift[1], stored[2] + shift[2] + tool] : [0, 0, 0];
    // mpos: the machine position, which a home or a declaration reads as the machine origin of the travel box; null when the report gives work coordinates only.
    return { at: ['x', 'y', 'z'].map((k, i) => (pos[k] - offset[i]) * scale), ...(report.mpos ? { mpos: ['x', 'y', 'z'].map(k => report.mpos[k] * scale) } : {}), frame, modes: modes.join(' ') };
}
/** `[VER:1.1h.20190825:]`, `[VER:3.7.8 FluidNC v3.7.8:]` -> the version text, or null. */
export function parseVersion(line) {
    const m = /^\[VER:([^\]]*)\]$/.exec(String(line).trim());
    return m ? m[1].replace(/:$/, '') : null;
}
/**
 * Beam power or spindle speed as a percentage of $30, as the S word the controller expects. Refuses when $30 is not
 * known: guessing the scale is exactly the percent-as-S bug.
 */
export function sForPercent(percent, maxS) {
    if (!Number.isFinite(maxS) || maxS <= 0)
        throw Error('the controller\'s $30 (maximum S) is not known; read the settings ($$) first');
    if (!Number.isFinite(percent) || percent < 0 || percent > 100)
        throw Error('power must be a percentage from 0 to 100');
    return Math.round(percent / 100 * maxS);
}
/**
 * The line that sets laser power: M5 at 0 (a laser left enabled at S0 is still armed), otherwise dynamic M4 (power
 * follows motion, so a stationary head does not burn) at S scaled to $30.
 */
export function laserLine(percent, maxS) {
    const s = sForPercent(percent, maxS);
    return s === 0 ? 'M5' : `M4 S${s}`;
}
/** GRBL clamps the feed override to 10..200 %. */
export const FEED_OVERRIDE = Object.freeze({ min: 10, max: 200 });
/**
 * GRBL has no "set the override to N": it has reset-to-100 and ±10 / ±1. So reset and then step to the exact target,
 * like a pendant. -> { bytes, target } (target clamped to 10..200).
 */
export function feedOverrideBytes(percent) {
    if (!Number.isFinite(percent))
        throw Error('feed override must be a number');
    const target = Math.round(Math.max(FEED_OVERRIDE.min, Math.min(FEED_OVERRIDE.max, percent)));
    let at = 100, bytes = REALTIME.feed100;
    while (at + 10 <= target) {
        bytes += REALTIME.feedPlus10;
        at += 10;
    }
    while (at - 10 >= target) {
        bytes += REALTIME.feedMinus10;
        at -= 10;
    }
    while (at < target) {
        bytes += REALTIME.feedPlus1;
        at++;
    }
    while (at > target) {
        bytes += REALTIME.feedMinus1;
        at--;
    }
    return { bytes, target };
}
/** GRBL's own line buffer (LINE_BUFFER_SIZE 80, including the terminator). */
export const MAX_LINE = 79;
/** The command whose `ok` means every buffered motion has finished: G4 dwell synchronizes the planner. */
export const SYNC = 'G4 P0';
/**
 * The G codes GRBL 1.1 accepts (grbl/doc/markdown/commands.md, "G-code parser"); anything else is error:20. FluidNC
 * and grblHAL accept more, but the check uses what the base firmware takes. G10 only with L2/L20.
 */
export const G_CODES = Object.freeze([0, 1, 2, 3, 4, 10, 17, 18, 19, 20, 21, 28, 28.1, 30, 30.1, 38.2, 38.3, 38.4, 38.5, 40, 43.1, 49, 53, 54, 55, 56, 57, 58, 59, 61, 80, 90, 91, 91.1, 92, 92.1, 93, 94]);
/**
 * The canned cycles grblHAL's core runs (its gcode.h motion modes: G73 chip-break peck, G81, G82 dwell, G83 peck,
 * G85, G86, G89), with G98/G99 retract modes. GRBL 1.1 and FluidNC have none.
 */
export const GRBLHAL_CYCLES = Object.freeze([73, 81, 82, 83, 85, 86, 89, 98, 99]);
/**
 * The G words of the program's lines the controller would reject, as problems naming the line. `firmware` 'grblHAL'
 * (`parseFirmware`) adds its canned cycles; any other firmware gets GRBL 1.1's documented set.
 */
export function gCodeProblems(lines, { firmware = null } = {}) {
    const hal = firmware === 'grblHAL', ok = new Set([...G_CODES, ...(hal ? GRBLHAL_CYCLES : [])]), out = [];
    const what = hal ? 'a grblHAL command' : 'a GRBL 1.1 command';
    for (const { n, text } of lines)
        for (const m of text.matchAll(/G\s*(\d+(?:\.\d+)?)/gi)) {
            const v = Number(m[1]);
            if (!ok.has(v))
                out.push(`line ${n}: G${m[1]} is not ${what}${v === 41 || v === 42 ? ' (GRBL has no cutter compensation; post-process with compensation in the computer)' : v === 43 ? ' (use G43.1 dynamic tool length offset)' : v >= 73 && v <= 89 && !hal ? ' (GRBL has no canned cycles; post-process them as moves, or run grblHAL)' : ''}`);
        }
    return out;
}
/** `[AXS:4:XYZA]` (grblHAL's $I) -> 'XYZA', or null. */
export function parseAxes(line) {
    const m = /^\[AXS:\d+:([A-Z]+)\]$/.exec(String(line).trim());
    return m ? m[1] : null;
}
/** `[FIRMWARE:grblHAL]` (grblHAL's $I) -> 'grblHAL', or null. */
export function parseFirmware(line) {
    const m = /^\[FIRMWARE:([^\]]+)\]$/.exec(String(line).trim());
    return m ? m[1] : null;
}
/**
 * Axis words the controller has no axis for, as problems naming the line. `axes` is what it reported (`parseAxes`);
 * a controller that reports none (GRBL 1.1, FluidNC) has X, Y and Z only.
 */
export function axisProblems(lines, axes = null) {
    const have = new Set(axes ?? 'XYZ'), out = [];
    for (const { n, text } of lines)
        for (const m of text.matchAll(/([ABCUVW])\s*[+-]?(?:\d|\.\d)/gi)) {
            const k = m[1].toUpperCase();
            if (!have.has(k)) {
                out.push(`line ${n}: axis ${k}: the controller ${axes ? `reports axes ${axes}` : 'reported no axes beyond X, Y and Z ([AXS:…] in $I, grblHAL)'}`);
                break;
            }
        }
    return out;
}
