/**
 * Repetier-Server's HTTP command bridge (pure): `/printer/api/<slug>?a=<action>&data=<json>`, `x-api-key` header.
 * The host driver is packages/runtime/local-host/drivers/repetier-http.mjs.
 *
 *   probe   a=listPrinter          the configured slug must be listed
 *   start   POST /printer/job/<slug>?a=upload&autostart=true&name=<file>   multipart field `filename`
 *   pause   a=send { cmd: '@pause' }   (there is no pauseJob action; the server queues @pause in the stream)
 *   resume  a=continueJob · cancel a=stopJob
 *   home    a=send { cmd: 'G28' } · set a=send { cmd: 'M104 [T<n>] S…' | 'M140 S…' | 'M220 S…' }
 *   status  a=listPrinter (job, paused, linesSend/totalLines) + a=stateList (temperatures, position)
 *
 * An error can arrive in a 200: `{ "error": "Authorization required" }`. The driver checks every answer for it.
 */
import { printState, nozzleKeys, MAX_TOOLS } from './printjob.js';
/** The bridge path for an action. listPrinter is printer-independent: no slug. */
export function repetierPath(action, data = {}, slug = '') {
    const q = new URLSearchParams({ a: action, data: JSON.stringify(data) });
    return slug ? `/printer/api/${encodeURIComponent(slug)}?${q}` : `/printer/api?${q}`;
}
export const repetierUploadPath = (slug, name) => `/printer/job/${encodeURIComponent(slug)}?${new URLSearchParams({ a: 'upload', autostart: 'true', name })}`;
/** The error a bridge answer carries, whatever its HTTP status, or null. */
export function repetierError(http, json) {
    if (json && typeof json === 'object' && typeof json.error === 'string' && json.error)
        return json.error;
    if (http < 200 || http >= 300)
        return `HTTP ${http}`;
    return null;
}
/** listPrinter's answer: a bare array in the docs, `{ data: [...] }` on some server versions. */
export function repetierPrinters(json) {
    if (Array.isArray(json))
        return json;
    return Array.isArray(json?.data) ? json.data : null;
}
/** One listPrinter row → status. Offline is an error; `job: "none"` (or absent) is idle. No row: unknown. */
export function repetierStatus(row) {
    if (!row)
        return 'unknown';
    if (row.online !== 1)
        return 'error';
    if (!row.job || row.job === 'none')
        return 'idle';
    if (row.paused === true || (row.pauseState ?? 0) > 0)
        return 'paused';
    return 'printing';
}
/** listPrinter row + this slug's stateList entry → a print-job state record. Progress from the documented line counters. */
export function repetierState(row, state) {
    const st = repetierStatus(row);
    const active = st === 'printing' || st === 'paused';
    const values = {};
    // Every extruder, by index: extruder 0 → nozzle, extruder n → nozzle<n>; the active one is `tool`.
    for (const [i, e] of (Array.isArray(state?.extruder) ? state.extruder : []).slice(0, MAX_TOOLS).entries()) {
        if (!e)
            continue;
        const [k, kt] = nozzleKeys(i);
        values[k] = e.tempRead;
        values[kt] = e.tempSet;
    }
    if (Number.isInteger(state?.activeExtruder))
        values.tool = state.activeExtruder;
    const bed = state?.heatedBeds?.[0];
    if (bed) {
        values.bed = bed.tempRead;
        values.bedTarget = bed.tempSet;
    }
    if (state && state.hasXHome === true && state.hasYHome === true && state.hasZHome === true)
        Object.assign(values, { x: state.x, y: state.y, z: state.z });
    if (typeof state?.speedMultiply === 'number')
        values.feedOverride = state.speedMultiply;
    const total = row?.totalLines, sent = row?.linesSend;
    const progress = active && typeof total === 'number' && typeof sent === 'number' && total > 0 ? sent / total : undefined;
    return printState({ status: st, progress, file: active ? row.job : undefined, values });
}
/** A command verb → { action, data }, or null. */
export function repetierAction(cmd) {
    switch (cmd.verb) {
        case 'pause': return { action: 'send', data: { cmd: '@pause' } };
        case 'resume': return { action: 'continueJob', data: {} };
        case 'cancel': return { action: 'stopJob', data: {} };
        case 'home': return { action: 'send', data: { cmd: 'G28' } };
        case 'set': {
            const n = Math.round(cmd.value);
            const line = { nozzle: `M104${Number.isInteger(cmd.tool) ? ` T${cmd.tool}` : ''} S${n}`, bed: `M140 S${n}`, feedOverride: `M220 S${n}` }[cmd.target];
            return line ? { action: 'send', data: { cmd: line } } : null;
        }
        default: return null;
    }
}
