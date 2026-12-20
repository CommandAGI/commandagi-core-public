/**
 * Connected apps a campaign's messages go through (docs/outreach.md § connected apps). A connected app is not a device
 * and not a driver: it is a file of its own format, one per connection, in this host's user folder:
 *
 *   ~/.commandagi/connections/mail.connection.json     { "kind": "mailbox", "address": "<address id from the mail app>", "from": "<that address>" }
 *   ~/.commandagi/connections/sms.connection.json      { "kind": "phone-line", "lineId": "<phone line id>" }
 *   ~/.commandagi/connections/slack.connection.json    { "kind": "slack" }
 *   ~/.commandagi/connections/teams.connection.json    { "kind": "microsoft-teams", "account": "<which connected account>" }
 *   ~/.commandagi/connections/bridge.connection.json   { "kind": "http", "url": "https://mail.example/send", "readUrl": "https://mail.example/inbox", "tokenEnv": "MAIL_APP_TOKEN" }
 *
 * The file's name is the connection's id (what a campaign and an outreach grant name). What each kind sends, how its
 * answers read, and what its replies are read as are pure (packages/domain/world/connected-apps.js `sendSteps`,
 * `inboxSteps`). This module makes the calls: a platform kind (mailbox, phone-line,
 * slack, microsoft-teams, discord, x) calls the CommandAGI API as the account this host is signed in as (`platform()` →
 * { api, apiKey }, ./account.mjs: the key in host.json). An http kind POSTs to its URL with `Authorization: Bearer
 * $<tokenEnv>`, read from the environment at send time. Neither secret is ever in a connection file, a record or a
 * log line (AGENTS.md). Nothing retries: a message is sent, failed (definitive: nothing left) or unknown (it may have
 * left). The caller records which.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { validateConnector, sendSteps, inboxSteps, CONNECTOR_KINDS, CONNECTIONS_DIR, connectionIdOf } from '../../domain/world/connected-apps.js';

const fail = (message, definitive) => Object.assign(Error(message), { definitive });
/** `text` with each secret value (and its JSON-escaped form) removed: an app that echoes its request must not carry a credential into an error. */
const redact = (text, secrets) => {
    let out = String(text ?? '');
    for (const s of secrets) if (s) for (const v of new Set([s, JSON.stringify(s).slice(1, -1)])) out = out.split(v).join('[redacted]');
    return out;
};

/**
 * One connector: `{ id, kind, label, send(message) → { ref } }`; `send` throws Error with `.definitive` true when nothing
 * left. `platform()` gives the platform origin and the account key (null when this host is not signed in).
 */
export function makeConnector(spec, { platform = async () => ({ api: null, apiKey: null }), env = process.env, fetchImpl = fetch, timeoutMs } = {}) {
    const c = validateConnector(spec);
    const kind = CONNECTOR_KINDS[c.kind];
    const limit = timeoutMs ?? c.timeoutMs ?? 15000;
    async function request(req) {
        const secrets = [];
        const headers = { 'content-type': 'application/json', accept: 'application/json' };
        let url;
        if (c.kind === 'http') {
            // A step names the URL it calls (`readUrl`, the bridge's inbox); a send calls the bridge's own URL.
            url = new URL(req.url ?? c.url);
            if (c.tokenEnv) {
                const token = env[c.tokenEnv];
                if (!token) throw fail(`connector ${c.id}: ${c.tokenEnv} is not set in this host's environment`, true);
                secrets.push(token);
                headers.authorization = `Bearer ${token}`;
            }
        }
        else {
            const { api, apiKey } = await platform();
            if (!api || !apiKey) throw fail(`connector ${c.id}: this host is not signed in to the platform (sign in), so the account's ${c.kind === 'mailbox' ? 'mailbox' : c.kind === 'phone-line' ? 'phone line' : kind.integration} cannot be reached`, true);
            url = new URL(req.path, api);
            secrets.push(apiKey);
            headers.authorization = `Bearer ${apiKey}`;
        }
        let res;
        try {
            res = await fetchImpl(url, { method: req.method, headers, ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }), signal: AbortSignal.timeout(limit) });
        }
        catch (e) {
            const refused = e?.cause?.code === 'ECONNREFUSED' || e?.code === 'ECONNREFUSED';
            return { status: 0, json: null, text: refused ? 'connection refused' : `no answer (${e?.cause?.code ?? e?.name ?? 'error'})`, refused };
        }
        // Before anything reads it: the verdict's error text is cut and recorded from this.
        const text = redact(await res.text().catch(() => ''), secrets);
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON: the verdict reads the status */ }
        return { status: res.status, json, text };
    }
    return {
        id: c.id, kind: c.kind, label: kind.label, ...(c.from ? { from: c.from.toLowerCase() } : {}),
        async send(message) {
            const steps = sendSteps(c, message);
            let state = {};
            for (const [i, step] of steps.entries()) {
                const req = step(state);
                const r = await request(req);
                const last = i === steps.length - 1;
                const verdict = r.refused ? { ok: false, definitive: true, error: 'connection refused' } : req.read(r.status, r.json, state, r.text);
                if (!verdict.ok) {
                    // Before the sending step nothing left, whatever the answer was.
                    const definitive = !last || verdict.definitive;
                    throw fail(`${c.id}: ${verdict.error}${definitive ? '' : '; the message may or may not have been sent'}`, definitive);
                }
                state = { ...state, ...verdict.value };
            }
            return { ref: state.ref ?? '' };
        },
        /**
         * What `to` wrote since `since` (ms), oldest first, through this app's own read steps (a mailbox and an http
         * bridge list what they received; Slack, Teams, Discord and X read the conversation with that person). Throws
         * when it cannot be read.
         */
        ...(inboxSteps(c, { since: 0 }) ? {
            async read({ since = 0, to = null } = {}) {
                if (c.kind === 'phone-line' && !to) throw fail(`${c.id}: correspondent number (to) is required to read SMS replies`, true);
                const steps = inboxSteps(c, { since, to });
                let state = {};
                for (const step of steps) {
                    const req = step(state);
                    const r = await request(req);
                    const v = r.refused ? { ok: false, definitive: true, error: 'connection refused' } : req.read(r.status, r.json, state, r.text);
                    if (!v.ok) throw fail(`${c.id}: ${v.error}`, v.definitive !== false);
                    state = { ...state, ...v.value };
                }
                return (state.messages ?? []).sort((a, b) => a.createdAt - b.createdAt);
            },
        } : {}),
    };
}

/**
 * The connections of `userDir/connections/*.connection.json` (none when the folder is absent; a malformed file is an
 * error).
 */
export async function loadConnectors(userDir, options = {}) {
    const dir = path.join(userDir, CONNECTIONS_DIR);
    const names = await readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
    const out = new Map();
    for (const name of names.sort()) {
        const id = connectionIdOf(name);
        if (!id) continue;
        let doc;
        try { doc = JSON.parse(await readFile(path.join(dir, name), 'utf8')); } catch (e) { throw Error(`${CONNECTIONS_DIR}/${name} is not valid: ${e.message}`); }
        if (doc?.id !== undefined) throw Error(`${CONNECTIONS_DIR}/${name}: a connection's id is its file name, not a field`);
        out.set(id, makeConnector({ ...doc, id }, options));
    }
    return out;
}
