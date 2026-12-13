/**
 * OctoPrint 1.x over its REST API (world/protocols/octoprint.js), from the local host: a browser cannot reach a LAN
 * printer cross-origin.
 */
import { octoprintVersion, octoprintState, octoprintRequest, octoprintUploadReply } from '../../../domain/world/protocols/octoprint.js';
import { baseUrl, httpClient, printJobSession, httpError } from './print-job.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(80);
export async function open({ unit, config = {}, onRecord, onLog, onStatus }) {
    const apiKey = String(config.apiKey ?? '');
    if (!apiKey)
        throw Error('enter the OctoPrint API key (Settings → Application Keys)');
    const request = httpClient(baseUrl(config, 80), { headers: () => ({ 'X-Api-Key': apiKey }) });
    const v = await request('GET', '/api/version');
    if (v.status === 401 || v.status === 403)
        throw Error(`OctoPrint refused the API key (${v.status})`);
    if (!v.ok)
        throw Error(`GET /api/version answered ${v.status}: not an OctoPrint server`);
    const probe = octoprintVersion(v.json);
    if (!probe.ok)
        throw Error(probe.reason);
    onLog(`connected: ${probe.text} (API ${v.json.api ?? '?'})`);
    const json = (method, path, body) => request(method, path, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const driver = {
        name: probe.text,
        async poll() {
            const job = await request('GET', '/api/job');
            if (!job.ok || !job.json)
                throw Error(`GET /api/job answered ${job.status}`);
            // 409 while the printer is not operational: the job state says why, and the record has no temperatures.
            const printer = await request('GET', '/api/printer');
            return octoprintState(job.json, printer.ok ? printer.json : null);
        },
        async start(program, file) {
            const form = new FormData();
            form.append('file', new Blob([program], { type: 'application/octet-stream' }), file);
            form.append('select', 'true');
            form.append('print', 'true');
            const r = await request('POST', '/api/files/local', { body: form, timeoutMs: 120000 });
            const answer = octoprintUploadReply(r.status, r.json);
            if (!answer.ok)
                throw httpError(answer.text, r.status);
            return { text: answer.text, http: r.status };
        },
        supports: cmd => octoprintRequest(cmd) ? null : `OctoPrint has no request for set ${cmd.target}`,
        async verb(cmd) {
            const { path, body } = octoprintRequest(cmd);
            const r = await json('POST', path, body);
            // 204 means OctoPrint accepted the request; only the next poll says what the printer did.
            if (!r.ok)
                throw httpError(`${cmd.verb}: refused (${r.status})${r.json?.error ? ': ' + r.json.error : ''}`, r.status);
            return { text: `${cmd.verb}: accepted (${r.status})`, http: r.status };
        }
    };
    return printJobSession({ driver, unit, pollMs: config.pollMs ?? 3000, onRecord, onLog, onStatus });
}
