/**
 * PrusaLink v1 HTTP API: paths, headers and state mapping (pure). Auth is ./digest.js or `X-Api-Key`; the host
 * driver is packages/runtime/local-host/drivers/prusalink-http.mjs.
 *
 *   probe   GET    /api/version            must advertise capabilities["upload-by-put"]
 *   start   PUT    /api/v1/files/<storage>/<name>   raw body, Overwrite: ?1, Print-After-Upload: ?0
 *           POST   /api/v1/files/<storage>/<name>   204 started · 409 already printing
 *   pause   PUT    /api/v1/job/<id>/pause · resume PUT /api/v1/job/<id>/resume · cancel DELETE /api/v1/job/<id>
 *           <id> is the printer's current job id, read from GET /api/v1/job right before (204 = no job)
 *   status  GET    /api/v1/status (+ GET /api/v1/job for the file name while a job is loaded)
 *
 * PrusaLink v1 has no homing and no temperature endpoint (and Buddy has no raw G-code route). The PrusaLink Python
 * line (MK3 + Raspberry Pi) still serves the legacy OctoPrint-shaped controls of its `web/controls.py` (the surface
 * Prusa renamed `openapi-legacy.yaml`). Buddy (MK4 / XL / MINI) does not, so there the driver refuses `home` and `set`
 * by name. From old commandagi's prusalink.ts, which read the bodies from controls.py:
 *
 *   home    POST /api/printer/printhead { command: 'home' }                  (G28; the printer refuses it unless idle)
 *   nozzle  POST /api/printer/tool { command: 'target', targets: { tool0: n } }   (tool0 is the only key it reads)
 *
 * No tool beyond tool0 is reachable on either line (checked against the sources, 2026-09): the Python line's
 * controls.py reads `targets['tool0']` only, and Buddy's `/api/printer` (lib/WUI/link_content/basic_gets.cpp) writes a
 * `tool0` object only. Buddy's v1 status reports the ACTIVE hotend's `temp_nozzle` (lib/WUI/nhttp/status_renderer.cpp,
 * `active_hotend()`), and nothing says which tool that is: on a multi-tool XL, `nozzle` is whichever tool is parked in
 * the head, not tool 0. Spindle and laser: PrusaLink has neither.
 *   bed     POST /api/printer/bed  { command: 'target', target: n }          (singular scalar, unlike the tool route)
 *
 * Each answers 204 for any command, recognized or not: a 2xx is "accepted", never "done". The next poll shows whether
 * the target took. The digest realm tells the two lines apart (`Printer API` Buddy, `Administrator` Python); with an API
 * key (no realm), the declared `line` does. Header booleans are RFC 8941 literals: `?1`, never `true`.
 */
import { printState } from './printjob.js';
/** `printer.state` (+ whether a job is loaded) → print-job status. */
export function prusaStatus(state, jobLoaded) {
    switch (state) {
        case 'PRINTING': return 'printing';
        case 'PAUSED': return 'paused';
        // ATTENTION: a person must go to the printer (runout, a prompt). Mid-job it is a pause; without one it
        // cannot take a job, and `idle` would say it can.
        case 'ATTENTION': return jobLoaded ? 'paused' : 'error';
        // BUSY is "doing something": a print when a job is loaded, otherwise (calibration, a menu action) not idle.
        case 'BUSY': return jobLoaded ? 'printing' : 'unknown';
        case 'ERROR': return 'error';
        case 'IDLE':
        case 'READY':
        case 'FINISHED':
        case 'STOPPED': return 'idle';
        default: return 'unknown'; // including the firmware's own UNKNOWN
    }
}
/** GET /api/version → { ok } | { ok: false, reason }. Without upload-by-put this driver has no way to upload. */
export function prusaVersion(json) {
    if (json?.capabilities?.['upload-by-put'] !== true)
        return { ok: false, reason: 'this PrusaLink does not advertise upload-by-put (firmware too old for the v1 API)' };
    return { ok: true, text: `PrusaLink ${json.server ?? json.api ?? ''}`.trim() };
}
/** GET /api/v1/status (+ the file name from /api/v1/job) → a print-job state record. Position is all three axes or none. */
export function prusaState(status, file) {
    const p = status?.printer ?? {};
    const job = status?.job;
    const loaded = typeof job?.id === 'number';
    const st = prusaStatus(p.state, loaded);
    const values = { nozzle: p.temp_nozzle, nozzleTarget: p.target_nozzle, bed: p.temp_bed, bedTarget: p.target_bed, feedOverride: p.speed };
    if ([p.axis_x, p.axis_y, p.axis_z].every(v => typeof v === 'number'))
        Object.assign(values, { x: p.axis_x, y: p.axis_y, z: p.axis_z });
    const active = st === 'printing' || st === 'paused';
    // job.progress is already a percent.
    return printState({ status: st, progress: active && typeof job?.progress === 'number' ? job.progress / 100 : undefined, file: active ? file : undefined, values });
}
/** The realm each line's server is compiled with: checks a declared line, and tells the lines apart when none is. */
export const PRUSA_REALMS = Object.freeze({ buddy: 'Printer API', 'prusalink-python': 'Administrator' });
/**
 * Which PrusaLink line answers: the declared one (`buddy` | `prusalink-python`) checked against the digest realm, the
 * realm's own line when none is declared, else Buddy. → { line } | { reason }
 */
export function prusaLine(declared, realm) {
    const want = String(declared ?? '').trim().toLowerCase();
    if (want && !(want in PRUSA_REALMS))
        return { reason: 'line is buddy (MK4 / XL / MINI) or prusalink-python (MK3 + Pi)' };
    const byRealm = Object.keys(PRUSA_REALMS).find(l => PRUSA_REALMS[l] === realm);
    if (want && realm && byRealm && byRealm !== want)
        return { reason: `declared ${want}, but the printer's realm "${realm}" is the ${byRealm} line` };
    return { line: want || byRealm || 'buddy' };
}
/** The legacy control request for `home` / `set` on the Python line → { path, body } | { reason }. */
export function prusaLegacyControl(cmd, line) {
    if (line !== 'prusalink-python')
        return { reason: `PrusaLink v1 has no ${cmd.verb === 'home' ? 'homing' : 'setpoint'} endpoint on the Buddy line; use the printer's own screen` };
    if (cmd.verb === 'home')
        return { path: '/api/printer/printhead', body: { command: 'home' } };
    if (cmd.verb !== 'set')
        return { reason: `no legacy route for ${cmd.verb}` };
    if (cmd.target === 'nozzle')
        return cmd.tool > 0 ? { reason: 'PrusaLink has no route for a tool beyond tool0 (controls.py reads targets.tool0 only)' } : { path: '/api/printer/tool', body: { command: 'target', targets: { tool0: Math.round(cmd.value) } } };
    if (cmd.target === 'bed')
        return { path: '/api/printer/bed', body: { command: 'target', target: Math.round(cmd.value) } };
    return { reason: `PrusaLink has no setpoint for ${cmd.target}` };
}
/** A legacy control's status: 2xx is accepted (never done), 404 is the wrong line, 409 the printer's state. */
export function prusaLegacyAnswer(http, what) {
    if (http >= 200 && http < 300)
        return { ok: true, text: `${what}: accepted (${http}); PrusaLink answers every command so, the next poll shows whether it took` };
    if (http === 404)
        return { ok: false, text: `${what}: not served (404): these legacy routes exist only on the PrusaLink Python line` };
    return prusaAnswer(http, what);
}
/** The file path for an upload/start. Storage is `usb` on Buddy, `local` on the Python line. */
export function prusaFilePath(storage, name) {
    const s = String(storage ?? '').replace(/^\/+|\/+$/g, '');
    if (!s || s.includes('/') || s.includes('..'))
        throw Error('storage is one name, e.g. usb (MK4 / XL / MINI) or local (MK3 + Pi)');
    return `/api/v1/files/${encodeURIComponent(s)}/${encodeURIComponent(name)}`;
}
export const PRUSA_UPLOAD_HEADERS = Object.freeze({ 'content-type': 'application/octet-stream', Overwrite: '?1', 'Print-After-Upload': '?0' });
/** The method and path for a job verb on the printer's current job id, or null. */
export function prusaJobRequest(verb, id) {
    if (!Number.isInteger(id))
        return null;
    if (verb === 'pause' || verb === 'resume')
        return { method: 'PUT', path: `/api/v1/job/${id}/${verb}` };
    if (verb === 'cancel')
        return { method: 'DELETE', path: `/api/v1/job/${id}` };
    return null;
}
/** What a job-verb or start status code means (PrusaLink answers 204 on success). */
export function prusaAnswer(http, what) {
    if (http >= 200 && http < 300)
        return { ok: true, text: `${what}: accepted (${http})` };
    const why = { 401: 'unauthorized', 403: 'forbidden (wrong storage for this printer?)', 404: 'not found (stale job id or missing file)', 405: 'method not allowed', 409: 'conflict with the printer state' }[http];
    return { ok: false, text: `${what}: ${why ?? 'refused'} (${http})` };
}
