import { motionProblems } from './gcode-lines.js';
/**
 * Marlin's host protocol over serial: one line in, `ok` out, temperatures in `T:<cur> /<target> B:<cur> /<target>`.
 * Pure grammar, after commandagi's FdmSerialPrinter / serial-gcode.ts (parseTempReport) and the host-a-marlin
 * example. Marlin has no realtime bytes: every command, pause and stop is a line that waits its turn.
 */
/** `ok`, and its decorated forms (`ok T:210.0 /210.0 …` is the answer to M105 and acknowledges it). */
export const isAck = line => /^ok\b/i.test(String(line).trim());
/** `Error:…` and `!!` (a command while halted) reject the command in flight. */
export const isError = line => /^(error|!!)/i.test(String(line).trim());
/**
 * `busy: processing` / `echo:busy: paused for user` (HOST_KEEPALIVE_FEATURE), and the once-a-second temperature
 * lines M109/M190 print while they wait: proof the board is alive during a long command, never an acknowledgement.
 */
export const isKeepalive = line => /^(echo:)?\s*busy:/i.test(String(line).trim()) || (!isAck(line) && parseTemps(line) !== null);
/** A resend request means the board lost a line. commandagi does not number lines, so it never answers by resending. */
export const isResend = line => /^(Resend|rs)\s*:?\s*\d+/i.test(String(line).trim());
/** 'ack' | 'error' | 'keepalive' | null, for the command in flight. */
export function verdict(line) {
    if (isAck(line))
        return 'ack';
    if (isError(line) || isResend(line))
        return 'error';
    if (isKeepalive(line))
        return 'keepalive';
    return null;
}
/**
 * `T:210.0 /210.0 B:60.0 /60.0 @:0 B@:0` (with or without a leading `ok`) -> { nozzle?, nozzleTarget?, bed?,
 * bedTarget? }, or null when the line is not one. The `/` is deliberate: Smoothie's `?` report carries comma-separated
 * `T:22.2,0.0`, a different grammar this must not silently accept.
 */
export function parseTemps(line) {
    const l = String(line);
    if (!/\bT\d?:/.test(l) && !/\bB:/.test(l))
        return null;
    const res = {};
    const t = l.match(/\bT0?:\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)/);
    if (t) {
        res.nozzle = Number(t[1]);
        res.nozzleTarget = Number(t[2]);
    }
    const b = l.match(/\bB:\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)/);
    if (b) {
        res.bed = Number(b[1]);
        res.bedTarget = Number(b[2]);
    }
    return res.nozzle === undefined && res.bed === undefined ? null : res;
}
/** M114: `X:10.00 Y:20.00 Z:0.30 E:0.00 Count X:800 Y:1600 Z:120` -> { x, y, z } or null. */
export function parsePosition(line) {
    const m = /^X:\s*(-?[\d.]+)\s+Y:\s*(-?[\d.]+)\s+Z:\s*(-?[\d.]+)/.exec(String(line).trim());
    if (!m)
        return null;
    const [x, y, z] = m.slice(1).map(Number);
    return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
/** M115: `FIRMWARE_NAME:Marlin 2.1.2.1 (Github) SOURCE_CODE_URL:… MACHINE_TYPE:Ender-3 V3 SE …` -> { name, machine? } or null. */
export function parseFirmware(line) {
    const m = /FIRMWARE_NAME:\s*(.+?)(?=\s+[A-Z_]+:|$)/.exec(String(line).trim());
    if (!m)
        return null;
    const machine = /MACHINE_TYPE:\s*(.+?)(?=\s+[A-Z_]+:|$)/.exec(line)?.[1];
    return { name: m[1].trim(), marlin: /^Marlin\b/i.test(m[1].trim()), ...(machine ? { machine: machine.trim() } : {}) };
}
/** Refused in a streamed program: EEPROM writes/resets, firmware update, kill and halt recovery are not print moves. */
const REFUSED = new Map([[112, 'M112 emergency kill'], [500, 'M500 EEPROM write'], [502, 'M502 factory reset'], [504, 'M504 EEPROM validate'], [997, 'M997 firmware update'], [999, 'M999 halt recovery']]);
export function programProblems(lines) {
    const problems = motionProblems(lines, { dialect: 'Marlin' });
    for (const { n, text } of lines)
        for (const m of text.matchAll(/(?:^|\s)M(\d+)/gi))
            if (REFUSED.has(Number(m[1])))
                problems.push(`line ${n}: ${REFUSED.get(Number(m[1]))} does not belong in a streamed program`);
    return problems;
}
const LIMITS = { nozzle: 350, bed: 150 };
/** M104 / M140 without waiting. Refuses a non-number, a negative, or more than any stock hot end or bed takes. */
export function tempLine(target, celsius) {
    if (!(target in LIMITS))
        throw Error('temperature target is nozzle or bed');
    if (!Number.isFinite(celsius) || celsius < 0 || celsius > LIMITS[target])
        throw Error(`${target} target must be 0..${LIMITS[target]} °C`);
    return `${target === 'nozzle' ? 'M104' : 'M140'} S${Math.round(celsius)}`;
}
/** Feed rate percentage (M220). Marlin clamps to 10..999. */
export function feedRateLine(percent) {
    if (!Number.isFinite(percent))
        throw Error('feed override must be a number');
    return `M220 S${Math.round(Math.max(10, Math.min(999, percent)))}`;
}
/**
 * The safing sequence after streaming stops: both heaters off, then steppers off. (commandagi also sent M0 first;
 * M0 waits for a click on the printer's own display, and everything behind it (the heaters-off lines) would wait
 * with it, so this sequence does not send it.)
 */
export const SAFE_STOP = Object.freeze(['M104 S0', 'M140 S0', 'M84']);
/** The kill: the line a page writes when it lets go of a printer. No program may hold it (REFUSED). */
export const KILL = 'M112';
/** Marlin's command buffer (MAX_CMD_SIZE 96). */
export const MAX_LINE = 95;
/** `ok` to M400 means every planned move has finished. */
export const SYNC = 'M400';
export const IDENTIFY = 'M115';
export const TEMPS = 'M105';
export const HOME = 'G28';
