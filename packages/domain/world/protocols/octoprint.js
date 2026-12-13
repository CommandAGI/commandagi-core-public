/**
 * OctoPrint 1.x REST API: request bodies and response mapping (pure). The host driver is
 * packages/runtime/local-host/drivers/octoprint-http.mjs.
 *
 *   probe   GET  /api/version                      X-Api-Key on every request
 *   start   POST /api/files/local                  multipart: file, select=true, print=true
 *   pause   POST /api/job  { command: 'pause', action: 'pause' }   resume: action 'resume'
 *   cancel  POST /api/job  { command: 'cancel' }
 *   home    POST /api/printer/printhead { command: 'home', axes: ['x','y','z'] }
 *   set     POST /api/printer/tool { command: 'target', targets: { tool<n>: °C } } · /api/printer/bed { command: 'target', target: n }
 *           feed override: POST /api/printer/printhead { command: 'feedrate', factor: <percent> }
 *   status  GET  /api/job (state, progress, file) + GET /api/printer (temperatures; 409 while not operational)
 *
 * OctoPrint only. Moonraker's `octoprint_compat` shim answers /api/version and the upload (so a print starts) but
 * 405s POST /api/job and 404s printhead/tool/bed. So a Klipper printer configured here could start but not pause or
 * cancel. The probe refuses a server that names itself Moonraker; use moonraker-http for Klipper.
 */
import { printState, nozzleKeys, MAX_TOOLS } from './printjob.js';
/** Check GET /api/version's answer: OctoPrint itself, not Moonraker's upload shim. → { ok, text } | { ok: false, reason } */
export function octoprintVersion(json) {
    const text = typeof json?.text === 'string' ? json.text : '';
    if (/moonraker/i.test(text))
        return { ok: false, reason: `${text} is Moonraker's OctoPrint upload shim: it cannot pause, cancel, home or heat. Connect this printer with Klipper via Moonraker instead` };
    if (typeof json?.api !== 'string' && typeof json?.server !== 'string')
        return { ok: false, reason: 'the server did not answer /api/version like OctoPrint' };
    return { ok: true, text: text || `OctoPrint ${json.server ?? ''}`.trim() };
}
/**
 * OctoPrint's state text (GET /api/job `state`) → print-job status. Words still in motion (Starting, Pausing,
 * Cancelling, Finishing, Resuming) stay `printing`: the machine has not reached the state the word announces.
 * Connection words (Connecting, Detecting…, Opening serial port) are `unknown`, and so is any word not recognized.
 */
export function octoStatus(state) {
    const s = String(state ?? '').toLowerCase();
    if (!s)
        return 'unknown';
    if (s.includes('error') || s.startsWith('offline') || s.includes('closed'))
        return 'error';
    if (s === 'paused')
        return 'paused';
    if (s.includes('printing') || s.includes('starting') || s.includes('pausing') || s.includes('resuming') || s.includes('cancelling') || s.includes('finishing') || s.includes('transfer'))
        return 'printing';
    if (s === 'operational' || s === 'ready')
        return 'idle';
    return 'unknown';
}
/** GET /api/job + GET /api/printer (null when it answered 409 / failed) → a print-job state record. tool<n> → nozzle<n>. */
export function octoprintState(job, printer) {
    const status = octoStatus(job?.state);
    const completion = job?.progress?.completion;
    const values = {};
    const t = printer?.temperature ?? {};
    for (const [name, reading] of Object.entries(t)) {
        const m = /^tool(\d+)$/.exec(name), n = m ? Number(m[1]) : -1;
        if (n >= 0 && n < MAX_TOOLS && reading) {
            const [k, kt] = nozzleKeys(n);
            values[k] = reading.actual;
            values[kt] = reading.target;
        }
    }
    const bedT = t.bed;
    if (bedT) {
        values.bed = bedT.actual;
        values.bedTarget = bedT.target;
    }
    const file = job?.job?.file?.path ?? job?.job?.file?.name;
    return printState({ status, progress: typeof completion === 'number' && status !== 'idle' ? completion / 100 : undefined, file: status === 'idle' ? undefined : file, values });
}
/** The JSON body (and path) for a command verb. `set` is one request per target; a nozzle names `tool<n>` (default 0). */
export function octoprintRequest(cmd) {
    const tool = `tool${Number.isInteger(cmd.tool) ? cmd.tool : 0}`;
    switch (cmd.verb) {
        case 'pause': return { path: '/api/job', body: { command: 'pause', action: 'pause' } };
        case 'resume': return { path: '/api/job', body: { command: 'pause', action: 'resume' } };
        case 'cancel': return { path: '/api/job', body: { command: 'cancel' } };
        case 'home': return { path: '/api/printer/printhead', body: { command: 'home', axes: ['x', 'y', 'z'] } };
        case 'set':
            if (cmd.target === 'nozzle')
                return { path: '/api/printer/tool', body: { command: 'target', targets: { [tool]: Math.round(cmd.value) } } };
            if (cmd.target === 'bed')
                return { path: '/api/printer/bed', body: { command: 'target', target: Math.round(cmd.value) } };
            if (cmd.target === 'feedOverride')
                return { path: '/api/printer/printhead', body: { command: 'feedrate', factor: Math.round(cmd.value) } };
            return null;
        default: return null;
    }
}
/** Summarize an upload answer: OctoPrint says whether the requested select and print took effect. */
export function octoprintUploadReply(status, json) {
    if (status !== 201 && status !== 200)
        return { ok: false, text: `upload refused (${status})${json?.error ? ': ' + json.error : ''}` };
    if (json?.effectivePrint === false)
        return { ok: false, text: 'uploaded, but OctoPrint did not start it (effectivePrint false)' };
    return { ok: true, text: json?.effectivePrint === true ? 'uploaded; OctoPrint says the print started' : 'uploaded with print=true' };
}
