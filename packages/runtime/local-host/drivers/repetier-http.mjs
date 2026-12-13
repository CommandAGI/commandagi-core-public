/**
 * Repetier-Server's HTTP command bridge (world/protocols/repetier.js), from the local host. One server drives many
 * printers, so the configuration declares the printer slug; the driver never guesses it. The driver checks every
 * answer for an `error` field, because the server reports some failures (a wrong key) inside a 200.
 */
import { repetierPath, repetierUploadPath, repetierError, repetierPrinters, repetierState, repetierAction } from '../../../domain/world/protocols/repetier.js';
import { baseUrl, httpClient, printJobSession, httpError } from './print-job.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(3344);
export async function open({ unit, config = {}, onRecord, onLog, onStatus }) {
    const apiKey = String(config.apiKey ?? ''), slug = String(config.slug ?? '').trim();
    if (!slug)
        throw Error('enter the printer slug (the printer\'s name in Repetier-Server\'s URL, e.g. /printer/<slug>)');
    // Header, not ?apikey=: query strings end up in proxy and access logs.
    const request = httpClient(baseUrl(config, 3344), { headers: () => apiKey ? { 'x-api-key': apiKey } : {} });
    async function call(action, data = {}, forSlug = slug) {
        const r = await request('POST', repetierPath(action, data, forSlug));
        const err = repetierError(r.status, r.json);
        if (err)
            throw httpError(`${action}: ${err}`, r.status);
        return r.json;
    }
    const listed = repetierPrinters(await call('listPrinter', {}, ''));
    if (!listed)
        throw Error('listPrinter did not answer with a printer list: not a Repetier-Server');
    if (!listed.some(p => p.slug === slug))
        throw Error(`no printer "${slug}" on this Repetier-Server (it has: ${listed.map(p => p.slug).join(', ') || 'none'})`);
    onLog(`connected: Repetier-Server · printer ${slug}`);
    const driver = {
        name: `Repetier-Server ${slug}`,
        async poll() {
            const rows = repetierPrinters(await call('listPrinter', {}, ''));
            if (!rows)
                throw Error('listPrinter did not answer with a printer list');
            const states = await call('stateList', { includeHistory: false }).catch(() => null);
            return repetierState(rows.find(p => p.slug === slug), states?.[slug]);
        },
        async start(program, file) {
            const form = new FormData();
            // Repetier's multipart field is `filename`. The server accepts a `file` field and stores nothing.
            form.append('filename', new Blob([program], { type: 'application/octet-stream' }), file);
            const r = await request('POST', repetierUploadPath(slug, file), { body: form, timeoutMs: 120000 });
            const err = repetierError(r.status, r.json);
            if (err)
                throw httpError(`upload: ${err}`, r.status);
            return { text: `uploaded ${file} with autostart`, http: r.status };
        },
        supports: cmd => repetierAction(cmd) ? null : `Repetier-Server has no request for set ${cmd.target}`,
        async verb(cmd) {
            const { action, data } = repetierAction(cmd);
            await call(action, data);
            // The server queues `@pause` in the stream: the printer pauses when it reaches it.
            return { text: `${cmd.verb}: ${action}${data.cmd ? ' ' + data.cmd : ''} accepted${cmd.verb === 'pause' ? ' (queued; pauses when the stream reaches it)' : ''}` };
        }
    };
    return printJobSession({ driver, unit, pollMs: config.pollMs ?? 3000, onRecord, onLog, onStatus });
}
