/**
 * Klipper through Moonraker's native HTTP API (world/protocols/moonraker.js), from the local host. Never the
 * OctoPrint shim, and never /printer/emergency_stop: stop is a pause, like every print server here.
 */
import { createHash } from 'node:crypto';
import { klipperStatus, moonrakerQueryPath, moonrakerState, moonrakerPlace, MOONRAKER_PLACE_PATH, moonrakerScript, moonrakerJobPath, moonrakerAnswer, moonrakerExtruders, extruderName, laserObject } from '../../../domain/world/protocols/moonraker.js';
import { baseUrl, httpClient, printJobSession, httpError } from './print-job.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(7125);
export async function open({ unit, config = {}, onRecord, onLog, onStatus }) {
    const apiKey = String(config.apiKey ?? '');
    const laser = laserObject(config.laser);
    // The key rides in a header only (Moonraker's ?token= is a one-shot token, a different credential).
    const request = httpClient(baseUrl(config, 7125), { headers: () => apiKey ? { 'X-Api-Key': apiKey } : {} });
    const call = async (method, path, init) => {
        const r = await request(method, path, init);
        return { ...moonrakerAnswer(r.status, r.json), http: r.status };
    };
    const info = await call('GET', '/server/info');
    if (info.http === 401 || info.http === 403)
        throw Error(`Moonraker: ${info.text}`);
    if (!info.ok || !info.result)
        throw Error(`GET /server/info answered ${info.text}: not a Moonraker server`);
    const klippy = info.result.klippy_state;
    onLog(`connected: Moonraker${info.result.moonraker_version ? ' ' + info.result.moonraker_version : ''} · klippy ${klippy ?? 'unknown'}`);
    if (klipperStatus(undefined, klippy) === 'error')
        onLog(`! Klipper is ${klippy}: it needs attention (FIRMWARE_RESTART or a config fix) before it takes a job`);
    // Which heaters exist. Unknown until Klipper is ready; until then the driver refuses nothing on this ground.
    let objects = null;
    const list = await call('GET', '/printer/objects/list').catch(() => null);
    if (list?.ok && Array.isArray(list.result?.objects))
        objects = new Set(list.result.objects);
    if (laser && objects && !objects.has(laser))
        throw Error(`this Klipper config has no ${laser}`);
    const driver = {
        name: 'Klipper via Moonraker',
        async poll() {
            const q = await call('GET', moonrakerQueryPath(moonrakerExtruders(objects), { bed: !objects || objects.has('heater_bed'), laser }));
            if (!q.ok || !q.result?.status) {
                // Moonraker is up but Klipper is not: its host state still answers /server/info.
                const i = await call('GET', '/server/info');
                if (i.ok && i.result?.klippy_state && i.result.klippy_state !== 'ready')
                    return moonrakerState({ webhooks: { state: i.result.klippy_state } });
                throw Error(`objects query: ${q.text}`);
            }
            if (!objects) {
                const l = await call('GET', '/printer/objects/list').catch(() => null);
                if (l?.ok && Array.isArray(l.result?.objects))
                    objects = new Set(l.result.objects);
            }
            return moonrakerState(q.result.status, { laser });
        },
        async place() {
            const q = await call('GET', MOONRAKER_PLACE_PATH);
            return q.ok ? moonrakerPlace(q.result?.status) : null;
        },
        async start(program, file) {
            const form = new FormData();
            form.append('file', new Blob([program], { type: 'application/octet-stream' }), file);
            form.append('root', 'gcodes');
            form.append('checksum', createHash('sha256').update(program, 'utf8').digest('hex'));
            // No print=true: Moonraker may queue a print that the upload starts, and "queued" is not "started".
            const up = await call('POST', '/server/files/upload', { body: form, timeoutMs: 120000 });
            if (!up.ok)
                throw httpError(`upload: ${up.text}`, up.http);
            const path = up.result?.item?.path;
            if (typeof path !== 'string' || !path)
                throw httpError('upload: Moonraker did not report where the file went', up.http);
            const st = await call('POST', `/printer/print/start?filename=${encodeURIComponent(path)}`);
            if (!st.ok)
                throw httpError(`uploaded ${path}; start refused: ${st.text}`, st.http);
            return { text: `uploaded ${path}; print start accepted`, http: st.http };
        },
        supports(cmd) {
            if (moonrakerJobPath(cmd.verb))
                return null;
            if (!moonrakerScript(cmd))
                return `Klipper via Moonraker has no request for set ${cmd.target}`;
            const heater = cmd.target === 'nozzle' ? extruderName(cmd.tool ?? 0) : cmd.target === 'bed' ? 'heater_bed' : null;
            return heater && objects && !objects.has(heater) ? `this Klipper config has no ${heater}` : null;
        },
        async verb(cmd) {
            const job = moonrakerJobPath(cmd.verb);
            // gcode/script answers only when the command has finished (G28 holds the request for the whole move).
            const r = job ? await call('POST', job) : await call('POST', `/printer/gcode/script?script=${encodeURIComponent(moonrakerScript(cmd))}`, { timeoutMs: 180000 });
            if (!r.ok)
                throw httpError(`${cmd.verb}: ${r.text}`, r.http);
            return { text: `${cmd.verb}: ${r.text}`, http: r.http };
        }
    };
    return printJobSession({ driver, unit, pollMs: config.pollMs ?? 3000, onRecord, onLog, onStatus });
}
