/**
 * THIS HOST SENDS ITS AGENTS' COST TO THE ACCOUNT (docs/agent-clis.md § a host's cost report). `GET /agents/cost` runs
 * here only, so the host sends one summary per agent per UTC day (agents.costReport, the columns in
 * packages/domain/world/agent-cost-report.js) to `PUT /v1/accounts/me/hosts/<hostId>/agent-cost`, as the principal its
 * account key names. The platform keeps it as `hosts/<hostId>/agent-cost.csv` in the account's Drive, which a dashboard
 * opens. It sends every REPORT_EVERY_MS (`due`, from the host's minute tick) and when asked (`push`: `POST
 * /agents/cost/report`). Signed out, it sends nothing and says so. Nothing retries a refusal: the next round sends again.
 */
import { REPORT_EVERY_MS } from '../../domain/world/agent-cost-report.js';

/**
 * `agents`: the host's agents (costReport); `credential`: { api, apiKey } of the host's account; `hostId`: host.json's;
 * `folders`: the absolute folders whose threads are reported (the host's drives and synced folders).
 */
export function createCostReporter({ agents, credential, hostId, folders, fetch: doFetch = globalThis.fetch, now = () => Date.now(), everyMs = REPORT_EVERY_MS, log = () => { } }) {
    let last = null, sending = null;
    /** Send the report now → { sent, rows, path } or { sent: false, why }. */
    async function push() {
        if (sending) return sending;
        last = now();
        sending = (async () => {
            const { api, apiKey } = await credential().catch(() => ({ api: null, apiKey: null }));
            if (!api || !apiKey) return { sent: false, why: 'this host is not signed in to an account' };
            const { rows, from, to } = await agents.costReport({ folders: await folders() });
            const r = await doFetch(`${api}/v1/accounts/me/hosts/${encodeURIComponent(hostId)}/agent-cost`, { method: 'PUT', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ rows }), signal: AbortSignal.timeout(15000) });
            const body = await r.json().catch(() => ({}));
            if (!r.ok) return { sent: false, status: r.status, why: `the platform refused the report (${r.status}${body.error ? ` ${body.error}` : ''}${body.detail ? `: ${body.detail}` : ''})` };
            return { sent: true, rows: rows.length, from, to, path: body.path ?? null };
        })().finally(() => { sending = null; });
        return sending;
    }
    /** Send when the last send is REPORT_EVERY_MS old, or none was made since the host started. */
    async function due() {
        if (last !== null && now() - last < everyMs) return null;
        const out = await push().catch(e => ({ sent: false, why: e.message }));
        if (!out.sent) log(`[agents] the cost report was not sent: ${out.why}`);
        return out;
    }
    return { push, due };
}
