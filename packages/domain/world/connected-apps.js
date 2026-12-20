/* The connected apps an outreach message can go through (docs/outreach.md § connected apps). Pure: what each kind asks
   the platform or a URL for, and how to read each answer. The host (packages/runtime/local-host/connectors.mjs) makes
   the calls with the account's credential. The credential never reaches this module, a record or a file.

   A connected app is not a device, a unit or a driver (only machines, sensors and computers are): it is a file of its
   own format, one per connection — `connections/<id>.connection.json` in the host's user folder, `{ kind, … }`, its id
   the file name — and its kind is the protocol. A campaign and an outreach grant name it by id. Every kind maps one outbound message to one or more HTTP requests and reads each answer as:

     { ok: true, value }                  the step did what it was for (the last step's value carries the app's reference)
     { ok: false, definitive: true }      nothing left: the app or the platform refused, or it was never reached
     { ok: false, definitive: false }     it may have left (a timeout, a reset, a 5xx after the request went out)

   so a message is `sent`, `failed` or `unknown`. This module never retries it. When a step before the sending step
   (opening a direct conversation, asking who the account is) fails for any reason, the message fails: nothing was sent yet.

   Kinds:
     http       POST { to, subject, body, thread, actionId, principal } to a URL the owner names, with a bearer token read
                from the host's environment (any mail or messaging bridge the owner runs); its replies are a GET of the
                same URL (or of `readUrl`), which answers the messages that came back to it
     mailbox    the account's mailbox on the CommandAGI platform: POST /v1/email/addresses/<address>/compose. The address
                is one the account can send from — a CommandAGI address, or a Gmail, Outlook or IMAP/SMTP mailbox connected
                to it (the platform routes a connected one through that provider)
     slack      a direct message as the connected Slack user: conversations.open, then chat.postMessage, through
                POST /v1/integrations/slack/call
     microsoft-teams  a one-on-one chat as the connected Microsoft 365 user: GET /me, POST /chats, POST /chats/<id>/messages
     discord    a message to a channel the contact is in (a DM channel id): POST /channels/<id>/messages
     x          a direct message: POST /dm_conversations/with/<user id>/messages (X grants it only with the dm.write scope);
                its replies are the conversation's dm_events, which need dm.read
     phone-line an SMS from a phone line owned by the account: POST /v1/phone-lines/<lineId>/messages; its replies and
                STOP/START opt-out events are read from GET /v1/phone-lines/<lineId>/conversations/<to>

   What old commandagi had that is NOT a connector here, and why: LinkedIn (no member messaging API), SMS (the legacy
   /me/sms/send path texts only opted-in platform users; use phone-line for contact SMS), WhatsApp, Telegram and Signal
   (old commandagi listed them as channels to come; WhatsApp only through notification, share-sheet and browser bindings,
   with no send API). */

export const CONNECTOR_KINDS = Object.freeze({
    http: { label: 'a bridge you run (HTTP POST)', address: 'email', platform: false },
    mailbox: { label: 'the account\'s mailbox (CommandAGI mail, or a Gmail, Outlook or IMAP mailbox connected to it)', address: 'email', platform: true },
    slack: { label: 'Slack direct message', address: 'slack', integration: 'slack', platform: true },
    'microsoft-teams': { label: 'Microsoft Teams one-on-one chat', address: 'teams', integration: 'microsoft-teams', platform: true },
    discord: { label: 'Discord channel message', address: 'discord', integration: 'discord', platform: true },
    x: { label: 'X direct message', address: 'x', integration: 'x', platform: true },
    'phone-line': { label: 'SMS from a CommandAGI phone line', address: 'phone', platform: true },
});
export const NOT_CONNECTORS = Object.freeze([
    { id: 'linkedin', why: 'LinkedIn offers no messaging API to members; its integration can post, not message a person' },
    { id: 'sms', why: 'the platform texts only its own users who opted in (/me/sms/send), never a contact; use kind "phone-line" to message contacts by SMS from a phone line' },
    { id: 'whatsapp', why: 'no send API: old commandagi reached consumer WhatsApp only through notification, share-sheet and browser bindings' },
    { id: 'telegram', why: 'listed by old commandagi as a channel to come; never built' },
    { id: 'signal', why: 'listed by old commandagi as a channel to come; never built' },
]);
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** Where a host keeps its connections (under its user folder), one file each. */
export const CONNECTIONS_DIR = 'connections';
/** The id a connection file's name gives (`mail.connection.json` → `mail`), or null for any other file. */
export const connectionIdOf = (name) => { const m = /^([a-z0-9][a-z0-9-]{0,47})\.connection\.json$/.exec(String(name)); return m ? m[1] : null; };
const SECRET_PARAM = /^(.*[-_])?(token|access[-_]?token|api[-_]?key|apikey|key|secret|password|passwd|pwd|auth|authorization|sig|signature)$/i;
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One connection (`{ id, kind, … }`, its id from the file name). It never holds a secret: it names an http token by its environment variable. */
export function validateConnector(c) {
    if (!isObj(c) || !ID.test(c.id ?? '')) throw Error(`connector id must be a lowercase slug: ${c?.id}`);
    const kind = CONNECTOR_KINDS[c.kind];
    if (!kind) throw Error(`connector ${c.id}: kind is one of ${Object.keys(CONNECTOR_KINDS).join(', ')}${NOT_CONNECTORS.some((n) => n.id === c.kind) ? ` (${c.kind}: ${NOT_CONNECTORS.find((n) => n.id === c.kind).why})` : ''}`);
    for (const k of ['token', 'apiKey', 'password', 'secret']) if (c[k] !== undefined) throw Error(`connector ${c.id}: ${k} does not belong in a connection file (a token is read from the environment variable tokenEnv names, the platform's from the host's sign-in)`);
    if (c.kind === 'http') {
        for (const field of ['url', 'readUrl']) {
            if (field === 'readUrl' && c.readUrl === undefined) continue;
            let u;
            try { u = new URL(c[field]); } catch { throw Error(`connector ${c.id}: ${field} must be an http(s) address`); }
            if (!/^https?:$/.test(u.protocol)) throw Error(`connector ${c.id}: ${field} must be http(s)`);
            if (u.username || u.password) throw Error(`connector ${c.id}: ${field} carries a credential (user:password@); a token is read from the environment variable tokenEnv names`);
            if ([...u.searchParams.keys()].some((k) => SECRET_PARAM.test(k))) throw Error(`connector ${c.id}: ${field} carries a credential in its query; a token is read from the environment variable tokenEnv names`);
            if (c.tokenEnv !== undefined && u.protocol === 'http:' && !LOOPBACK.test(u.hostname)) throw Error(`connector ${c.id}: ${field} must be https (or on this computer) when tokenEnv sends a bearer token`);
        }
        if (c.tokenEnv !== undefined && !/^[A-Z_][A-Z0-9_]{0,63}$/.test(c.tokenEnv)) throw Error(`connector ${c.id}: tokenEnv names an environment variable`);
    }
    if (c.kind === 'mailbox' && !(typeof c.address === 'string' && /^[A-Za-z0-9._:@+-]{1,200}$/.test(c.address))) throw Error(`connector ${c.id}: a mailbox names the address (its id, as the mail app lists it) messages are sent from`);
    if (c.kind === 'phone-line' && !(typeof c.lineId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(c.lineId))) throw Error(`connector ${c.id}: a phone-line names lineId (its id from the phone lines API)`);
    // The From of a mail connection: what the outbound guard checks the sending domain of (docs/outreach.md § compliance).
    if (c.from !== undefined && !(CONNECTOR_KINDS[c.kind].address === 'email' && typeof c.from === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.from))) throw Error(`connector ${c.id}: from is the mail address a mail connection sends as`);
    if (c.account !== undefined && !(typeof c.account === 'string' && c.account.length <= 200)) throw Error(`connector ${c.id}: account names which connected account to act as`);
    return c;
}

const handle = (s) => String(s ?? '').trim();
/** A node's `data.social` entries ({ type, url }) of a kind, for an address the card gave. */
const social = (data, types) => (Array.isArray(data?.social) ? data.social : []).filter((s) => types.includes(String(s?.type ?? '').toLowerCase())).map((s) => handle(s.url));

/**
 * The address a message to `node` goes to through a connector of `kind`, from what the files say about the person (a
 * card's email, a `slack` / `teams` / `discord` / `x` field, an IMPP or social-profile entry of that type), or null. The
 * caller can give one instead (`address`). This function guesses nothing: it never derives a Slack user id from a name.
 */
export function addressFor(kind, node) {
    const want = CONNECTOR_KINDS[kind]?.address;
    const d = node?.data ?? {};
    if (want === 'email') {
        if (typeof d.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(d.email)) return d.email;
        const bare = String(node?.id ?? '').replace(/^person:/, '');
        return /^[^\s@]+@[^\s@]+$/.test(bare) ? bare : null;
    }
    if (want === 'phone') {
        const direct = [d.phone, d.mobile, d.tel].find((v) => typeof v === 'string' && ADDRESS.phone.test(v.trim()));
        if (direct) return direct.trim();
        const phones = Array.isArray(d.phones) ? d.phones.map((p) => (typeof p === 'string' ? p : p?.number ?? p?.value)).filter((v) => typeof v === 'string').map((v) => v.trim()) : [];
        const fromList = phones.find((v) => ADDRESS.phone.test(v));
        if (fromList) return fromList;
        const fromSocial = social(d, ['phone', 'sms', 'tel']).map((u) => u.replace(/^(phone|sms|tel):/i, ''));
        return fromSocial.find((u) => ADDRESS.phone.test(u)) ?? null;
    }
    const direct = { slack: d.slack, teams: d.teams ?? d['microsoft-teams'], discord: d.discord, x: d.x ?? d.twitter }[want];
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const fromSocial = social(d, { slack: ['slack'], teams: ['teams', 'msteams', 'microsoft-teams'], discord: ['discord'], x: ['x', 'twitter'] }[want] ?? []).map((u) => u.replace(/^(slack|msteams|teams|discord|x|twitter):/i, ''));
    const id = fromSocial.find((u) => ADDRESS[want].test(u));
    return id ?? null;
}
/** What an address of each kind looks like (an id the provider uses, not a name or a profile URL). */
const ADDRESS = { slack: /^[UW][A-Z0-9]{6,20}$/, teams: /^([0-9a-f-]{36}|[^\s@]+@[^\s@]+)$/i, discord: /^\d{15,22}$/, x: /^\d{1,25}$/, phone: /^\+[1-9]\d{6,14}$/ };
export function checkAddress(kind, address) {
    const want = CONNECTOR_KINDS[kind]?.address;
    if (!want) throw Error(`no connector kind ${kind}`);
    const ok = want === 'email' ? /^[^\s@]+@[^\s@]+$/.test(address ?? '') : ADDRESS[want].test(address ?? '');
    if (!ok) throw Error(`${address} is not a ${{ email: 'mail address', slack: 'Slack user id (U…)', teams: 'Microsoft 365 user id or address', discord: 'Discord channel id', x: 'X user id (digits)', phone: 'phone number (E.164, e.g. +15125550111)' }[want]}`);
    return address;
}
/**
 * Every address the files give for `node`, or of one connector `kind`: each kind's address, and for mail each of a
 * card's addresses and an address-shaped node id. An objection from any one of them holds for all (docs/outreach.md §
 * compliance). What no send would accept is not an address (a name in a `slack` column).
 */
export function addressesOf(node, kind = null) {
    const seen = new Map();
    for (const k of kind ? [kind] : Object.keys(CONNECTOR_KINDS)) {
        const named = [addressFor(k, node)];
        if (CONNECTOR_KINDS[k]?.address === 'email') named.push(...(Array.isArray(node?.data?.emails) ? node.data.emails : []), String(node?.id ?? '').replace(/^person:/, ''));
        if (CONNECTOR_KINDS[k]?.address === 'phone') {
            const d = node?.data ?? {};
            named.push(d.phone, d.mobile, d.tel);
            if (Array.isArray(d.phones)) named.push(...d.phones.map((p) => (typeof p === 'string' ? p : p?.number ?? p?.value)));
        }
        for (const a of named) {
            try { checkAddress(k, a); } catch { continue; }
            if (!seen.has(a.toLowerCase())) seen.set(a.toLowerCase(), a);
        }
    }
    return [...seen.values()];
}

/**
 * The steps a message takes through a connector: a list of `(state) → request`, each request `{ method, path, body }`
 * relative to the platform API (or the connector's URL for http) with `read(status, json, state) → verdict`. `state`
 * carries what earlier steps read (a conversation id). The last step is the one that sends.
 */
export function sendSteps(connector, { to, subject, body, thread, actionId, principal, unsubscribe }) {
    const text = subject && connector.kind !== 'mailbox' && connector.kind !== 'http' ? `${subject}\n\n${body}` : body;
    const call = (integration, method, path, payload, query) => ({ method: 'POST', path: `/v1/integrations/${integration}/call`, body: { method, path, ...(query ? { query } : {}), ...(payload !== undefined ? { body: payload } : {}), ...(connector.account ? { account: connector.account } : {}) } });
    switch (connector.kind) {
        case 'http':
            return [() => ({ method: 'POST', path: null, body: { to, subject, body, thread, actionId, principal, ...(unsubscribe ? { unsubscribe } : {}) }, read: readHttp })];
        case 'mailbox':
            // The opt-out link as RFC 8058 headers too: a mail client shows its own "unsubscribe" and POSTs to the link.
            return [() => ({ method: 'POST', path: `/v1/email/addresses/${encodeURIComponent(connector.address)}/compose`, body: { to, subject, text: body, ...(unsubscribe ? { listUnsubscribe: { url: unsubscribe, post: true } } : {}) }, read: readMailbox })];
        case 'slack':
            return [
                () => ({ ...call('slack', 'POST', '/conversations.open', { users: to }), read: readIntegration((b) => b?.ok === true && typeof b.channel?.id === 'string' ? { ok: true, value: { channel: b.channel.id } } : { ok: false, definitive: true, error: `slack: ${b?.error ?? 'no conversation'}` }) }),
                (s) => ({ ...call('slack', 'POST', '/chat.postMessage', { channel: s.channel, text }), read: readIntegration((b) => b?.ok === true ? { ok: true, value: { ref: `${b.channel ?? s.channel}/${b.ts ?? ''}` } } : { ok: false, definitive: true, error: `slack: ${b?.error ?? 'not posted'}` }) }),
            ];
        case 'microsoft-teams':
            return [
                () => ({ ...call('microsoft-teams', 'GET', '/me'), read: readIntegration((b) => typeof b?.id === 'string' ? { ok: true, value: { me: b.id } } : { ok: false, definitive: true, error: 'teams: who the account is was not answered' }) }),
                (s) => ({ ...call('microsoft-teams', 'POST', '/chats', { chatType: 'oneOnOne', members: [s.me, to].map((u) => ({ '@odata.type': '#microsoft.graph.aadUserConversationMember', roles: ['owner'], 'user@odata.bind': `https://graph.microsoft.com/v1.0/users('${u}')` })) }), read: readIntegration((b) => typeof b?.id === 'string' ? { ok: true, value: { chat: b.id } } : { ok: false, definitive: true, error: 'teams: no chat' }) }),
                (s) => ({ ...call('microsoft-teams', 'POST', `/chats/${encodeURIComponent(s.chat)}/messages`, { body: { contentType: 'text', content: text } }), read: readIntegration((b) => ({ ok: true, value: { ref: `${s.chat}/${b?.id ?? ''}` } })) }),
            ];
        case 'discord':
            return [() => ({ ...call('discord', 'POST', `/channels/${encodeURIComponent(to)}/messages`, { content: text.slice(0, 2000) }), read: readIntegration((b) => ({ ok: true, value: { ref: `${to}/${b?.id ?? ''}` } })) })];
        case 'x':
            return [() => ({ ...call('x', 'POST', `/dm_conversations/with/${encodeURIComponent(to)}/messages`, { text: text.slice(0, 10000) }), read: readIntegration((b) => ({ ok: true, value: { ref: b?.data?.dm_event_id ?? b?.data?.dm_conversation_id ?? '' } })) })];
        case 'phone-line':
            return [() => ({ method: 'POST', path: `/v1/phone-lines/${encodeURIComponent(connector.lineId)}/messages`, body: { to, body: text }, read: readPhoneLine })];
        default:
            throw Error(`no connector kind ${connector.kind}`);
    }
}

/** A status under which the app may have acted on the request: a timeout, a gateway or server error, or no answer at all. */
const maybe = (status) => status === 0 || status === 408 || status >= 500;
const tell = (json, text) => String(json?.error ?? json?.reason ?? json?.message ?? text ?? '').slice(0, 200);

/** An http bridge: 2xx sent ({ ref }); 4xx refused; 5xx maybe sent. */
export function readHttp(status, json, _state, text) {
    if (status >= 200 && status < 300) return { ok: true, value: { ref: json?.ref ?? '' } };
    return { ok: false, definitive: !maybe(status), error: `refused it (${status}): ${tell(json, text)}` };
}
/**
 * A platform phone line's message send (POST /v1/phone-lines/:id/messages). 2xx means the provider took it
 * (`{ record, status }`). The route answers 502 for both a definitive refusal (`provider_refused` /
 * `status.status === 'failed'`) and a lost answer (`provider_outcome_unknown` / `status.status === 'unknown'`),
 * so check those before falling back to the HTTP status.
 */
export function readPhoneLine(status, json, _state, text) {
    if (status >= 200 && status < 300) {
        const st = json?.status?.status;
        if (st === 'failed') return { ok: false, definitive: true, error: `the phone line did not send it (${json?.status?.reason ?? 'failed'})` };
        if (st === 'unknown') return { ok: false, definitive: false, error: `the phone line outcome is unknown (${json?.status?.reason ?? 'unknown'})` };
        return { ok: true, value: { ref: json?.status?.providerRef ?? json?.record?.id ?? '' } };
    }
    if (json?.error === 'provider_refused' || json?.status?.status === 'failed')
        return { ok: false, definitive: true, error: `the phone line refused it (${json?.reason ?? json?.status?.reason ?? tell(json, text)})` };
    if (json?.error === 'provider_outcome_unknown' || json?.status?.status === 'unknown')
        return { ok: false, definitive: false, error: `the phone line outcome is unknown (${json?.reason ?? json?.status?.reason ?? tell(json, text)})` };
    return { ok: false, definitive: !maybe(status), error: `the phone line refused it (${status}): ${tell(json, text)}` };
}
/**
 * The platform mailbox's compose. A CommandAGI address answers 200 `{ sent, reason }` even when the transport said no:
 * `no_transport` and `provider_4xx` are definitive, `provider_5xx` and `error:…` may have left. A connected mailbox answers
 * `{ sent: true }` or an error status (`mail_send_outcome_unknown` is 502).
 */
export function readMailbox(status, json, _state, text) {
    if (status >= 200 && status < 300) {
        if (json?.sent === true) return { ok: true, value: { ref: json.threadId ?? json.message?.messageId ?? '' } };
        if (json?.queued === true) return { ok: false, definitive: false, error: 'queued for later sending (an undo window): whether it leaves is not known here' };
        const reason = String(json?.reason ?? 'not sent');
        const may = /^error:/.test(reason) || /^provider_5\d\d$/.test(reason);
        return { ok: false, definitive: !may, error: `the mailbox did not send it (${reason})` };
    }
    return { ok: false, definitive: !maybe(status), error: `the mailbox refused it (${status}): ${tell(json, text)}` };
}
/**
 * The platform's integration proxy: 200 `{ ok, status, body }` when the provider answered 2xx; 502 `{ ok: false, status,
 * body }` when it answered otherwise (its 4xx is definitive, its 5xx may have acted); 400 `{ error }` when the platform
 * did not call it — except "request to … failed", a call that went out and got no answer.
 */
export const readIntegration = (onBody) => (status, json, state, text) => {
    if (status === 200 && json?.ok === true) return onBody(json.body, state);
    if (status === 502 && Number.isInteger(json?.status)) return { ok: false, definitive: !maybe(json.status), error: `the app answered ${json.status}: ${tell(json.body, '')}` };
    if (/^request to .* failed/.test(String(json?.error ?? ''))) return { ok: false, definitive: false, error: `${json.error}: no answer` };
    return { ok: false, definitive: !maybe(status), error: `the platform did not call the app (${status}): ${tell(json, text)}` };
};

/**
 * Reading a mailbox's replies: the platform's side-effect-free listing of an address's received messages (it marks
 * nothing read and sends no read receipt, so reading never writes to the person).
 *
 * The route compares `since` with `email_messages.created_at`, which is epoch SECONDS (the ingest writes
 * `Math.floor(Date.now()/1000)`), while a host call speaks epoch milliseconds. Sending milliseconds asked for mail
 * after the year 56000: the answer was no messages, which reads as "no reply". The comparison keeps only messages
 * after `since`, so one second is taken back: a message inside the caller's own second is read again rather than
 * lost, and an already-recorded one is skipped by its message id.
 */
export function inboxRequest(connector, { since = 0, limit = 200 } = {}) {
    if (connector.kind !== 'mailbox') return null;
    const from = Math.max(0, Math.floor((Number(since) || 0) / 1000) - 1);
    return { method: 'GET', path: `/v1/email/addresses/${encodeURIComponent(connector.address)}/messages?direction=inbound&since=${from}&limit=${limit}` };
}
/**
 * A stored time in epoch milliseconds. The route hands back `created_at` as stored: epoch seconds. Passed on as
 * milliseconds it dates every reply 1970-01-21, so the unit is decided here, once (a value already in milliseconds is
 * left alone).
 */
const toMs = (v) => { const n = Number(v) || 0; return n > 0 && n < 1e12 ? n * 1000 : n; };
/** A bridge's own time: an ISO 8601 string, or an epoch number in the units `toMs` decides. */
const isoMs = (v) => (typeof v === 'string' && !/^\d+$/.test(v.trim()) ? Date.parse(v) || 0 : toMs(v));
/** The listing's answer → { ok, messages: [{ id, messageId, from, fromName, subject, body, createdAt }] } (createdAt in epoch ms, as the host speaks it) or { ok: false, error }. */
export function readInbox(status, json, text) {
    if (status === 200 && Array.isArray(json?.messages)) return { ok: true, messages: json.messages.filter((m) => m && typeof m.from === 'string').map((m) => ({ id: String(m.id ?? ''), messageId: m.messageId ? String(m.messageId) : null, from: m.from.toLowerCase(), fromName: m.fromName ?? '', subject: m.subject ?? '', body: String(m.body ?? m.snippet ?? ''), createdAt: toMs(m.createdAt) })) };
    if (status === 404 && json?.error !== 'not_found') return { ok: false, error: 'the platform has no listing of received messages (GET /v1/email/addresses/<id>/messages): its api worker predates it' };
    return { ok: false, error: `the mailbox answered ${status}: ${tell(json, text)}` };
}

/**
 * An http bridge's answer to a read: 2xx `{ messages: [{ id, from, subject?, body, createdAt }] }`, where `createdAt` is
 * epoch seconds, epoch milliseconds or an ISO 8601 time (`toMs`, `isoMs`). Any other status is the bridge's refusal; a
 * 5xx may be a moment's trouble, so it is not definitive, but a read has nothing to retry here.
 */
export function readBridge(status, json, text) {
    if (status >= 200 && status < 300 && Array.isArray(json?.messages))
        return { ok: true, messages: json.messages.filter((m) => m && typeof m.from === 'string').map((m) => ({ id: String(m.id ?? ''), from: m.from.toLowerCase(), subject: m.subject ?? '', body: String(m.body ?? ''), createdAt: isoMs(m.createdAt) })) };
    return { ok: false, definitive: !maybe(status), error: `the bridge answered ${status}: ${tell(json, text)}` };
}

/**
 * Reading the replies of one conversation: the steps that read what `to` wrote since `since`, each
 * `(state) → request` with `read(status, json, state) → verdict` as for a send; the last step's value carries
 * `{ messages: [{ id, from, body, createdAt }] }`, `from` the contact's address on this kind. A mailbox lists the
 * address's received mail (one call, `to` unused); Slack opens the direct conversation and reads its history; Microsoft
 * Teams finds the one-on-one chat and reads it; Discord reads the direct channel; X reads the direct conversation's
 * dm_events (the platform's X integration asks for `dm.read`); an http bridge answers a GET with what came back to it.
 * Reading marks nothing read, sends no read receipt and writes to no one (docs/outreach.md § reading the replies).
 */
export function inboxSteps(connector, { since = 0, to = null } = {}) {
    const from = Math.max(0, Math.floor(since));
    const call = (integration, method, path, payload, query) => ({ method: 'POST', path: `/v1/integrations/${integration}/call`, body: { method, path, ...(query ? { query } : {}), ...(payload !== undefined ? { body: payload } : {}), ...(connector.account ? { account: connector.account } : {}) } });
    const me = (what) => readIntegration((b) => typeof b?.id === 'string' ? { ok: true, value: { me: b.id } } : { ok: false, definitive: true, error: `${what}: who the account is was not answered` });
    switch (connector.kind) {
        case 'mailbox':
            return [() => ({ ...inboxRequest(connector, { since: from }), read: (status, json, _state, text) => {
                const v = readInbox(status, json, text);
                return v.ok ? { ok: true, value: { messages: v.messages } } : { ok: false, definitive: true, error: v.error };
            } })];
        case 'slack':
            return [
                () => ({ ...call('slack', 'POST', '/conversations.open', { users: to }), read: readIntegration((b) => b?.ok === true && typeof b.channel?.id === 'string' ? { ok: true, value: { channel: b.channel.id } } : { ok: false, definitive: true, error: `slack: ${b?.error ?? 'no conversation'}` }) }),
                (s) => ({ ...call('slack', 'POST', '/conversations.history', undefined, { channel: s.channel, oldest: String(Math.floor(from / 1000)), limit: '200' }), read: readIntegration((b, st) => {
                    if (b?.ok !== true || !Array.isArray(b.messages)) return { ok: false, definitive: true, error: `slack: ${b?.error ?? 'no messages'}` };
                    const messages = b.messages.filter((m) => m && m.user === to && Number(m.ts) * 1000 >= from).map((m) => ({ id: `${st.channel}/${m.ts}`, from: to, body: String(m.text ?? ''), createdAt: Math.round(Number(m.ts) * 1000) }));
                    return { ok: true, value: { messages } };
                }) }),
            ];
        case 'microsoft-teams':
            return [
                () => ({ ...call('microsoft-teams', 'GET', '/me'), read: me('teams') }),
                (s) => ({ ...call('microsoft-teams', 'GET', '/me/chats', undefined, { '$expand': 'members', '$top': '50' }), read: readIntegration((b) => {
                    const want = String(to).toLowerCase();
                    const chats = Array.isArray(b?.value) ? b.value : [];
                    const chat = chats.find((c) => (c?.members ?? []).some((m) => [m?.userId, m?.id, m?.email].some((x) => String(x ?? '').toLowerCase() === want)));
                    return chat ? { ok: true, value: { chat: chat.id } } : { ok: false, definitive: true, error: `teams: no chat with ${to} among the account's chats` };
                }) }),
                (s) => ({ ...call('microsoft-teams', 'GET', `/chats/${encodeURIComponent(s.chat)}/messages`, undefined, { '$top': '50' }), read: readIntegration((b, st) => {
                    if (!Array.isArray(b?.value)) return { ok: false, definitive: true, error: 'teams: no messages' };
                    // Ours are not the contact's: a message from anyone else in a one-on-one chat is theirs.
                    const messages = b.value.filter((m) => { const by = String(m?.from?.user?.id ?? '').toLowerCase(); return by && by !== String(st.me).toLowerCase() && Date.parse(m?.createdDateTime ?? '') >= from; })
                        .map((m) => ({ id: `${st.chat}/${m.id}`, from: to, body: String(m.body?.content ?? ''), createdAt: Date.parse(m.createdDateTime) }));
                    return { ok: true, value: { messages } };
                }) }),
            ];
        case 'discord':
            return [
                () => ({ ...call('discord', 'GET', '/users/@me'), read: me('discord') }),
                (s) => ({ ...call('discord', 'GET', `/channels/${encodeURIComponent(to)}/messages`, undefined, { limit: '100' }), read: readIntegration((b, st) => {
                    if (!Array.isArray(b)) return { ok: false, definitive: true, error: 'discord: no messages' };
                    const messages = b.filter((m) => m && String(m.author?.id ?? '') !== '' && String(m.author.id) !== String(st.me) && Date.parse(m?.timestamp ?? '') >= from)
                        .map((m) => ({ id: `${to}/${m.id}`, from: to, body: String(m.content ?? ''), createdAt: Date.parse(m.timestamp) }));
                    return { ok: true, value: { messages } };
                }) }),
            ];
        case 'x':
            // The one-to-one conversation with the contact (X's dm_conversations/with/<user id>/dm_events). One page,
            // X's maximum: it charges for every event read (docs/sources.md § x-dm).
            return [
                () => ({ ...call('x', 'GET', `/dm_conversations/with/${encodeURIComponent(to)}/dm_events`, undefined, { 'dm_event.fields': 'id,text,event_type,dm_conversation_id,created_at,sender_id,participant_ids', max_results: '100' }), read: readIntegration((b) => {
                    if (!Array.isArray(b?.data)) return { ok: false, definitive: true, error: `x: ${b?.title ?? b?.error ?? 'no messages'}` };
                    // The account's own messages were recorded when they were sent; a participant event is no message.
                    const messages = b.data.filter((e) => e?.event_type === 'MessageCreate' && String(e.sender_id ?? '') === String(to) && Date.parse(e?.created_at ?? '') >= from)
                        .map((e) => ({ id: `${e.dm_conversation_id ?? to}/${e.id}`, from: to, body: String(e.text ?? ''), createdAt: Date.parse(e.created_at) }));
                    return { ok: true, value: { messages } };
                }) }),
            ];
        case 'http': {
            // The bridge answers a GET with the messages that came back to it, `since` in epoch milliseconds.
            const url = new URL(connector.readUrl ?? connector.url);
            url.searchParams.set('since', String(from));
            return [() => ({ method: 'GET', path: null, url: url.toString(), read: (status, json, _state, text) => {
                const v = readBridge(status, json, text);
                if (!v.ok) return { ok: false, definitive: true, error: v.error };
                return { ok: true, value: { messages: v.messages.filter((m) => !(m.createdAt > 0) || m.createdAt >= from) } };
            } })];
        }
        case 'phone-line':
            // Read inbound SMS/MMS and opt-out/opt-in events from the line's conversation file.
            return [() => {
                const after = from > 0 ? `?after=${encodeURIComponent(new Date(Math.max(0, from - 1000)).toISOString())}` : '';
                return {
                    method: 'GET',
                    path: `/v1/phone-lines/${encodeURIComponent(connector.lineId)}/conversations/${encodeURIComponent(String(to ?? ''))}${after}`,
                    read: (status, json, _state, text) => {
                        if (!to) return { ok: false, definitive: true, error: 'phone-line: correspondent number (to) is required to read replies' };
                        if (status !== 200 || !Array.isArray(json?.records))
                            return { ok: false, definitive: true, error: `the phone line answered ${status}: ${tell(json, text)}` };
                        const messages = json.records
                            .filter((r) => r && (r.kind === 'sms' || r.kind === 'mms' || r.kind === 'opt-out' || r.kind === 'opt-in') && r.direction === 'in' && Date.parse(r.at ?? '') >= from)
                            .map((r) => ({ id: String(r.id ?? ''), from: String(r.from ?? to), body: String(r.body ?? (r.kind === 'opt-out' ? 'STOP' : r.kind === 'opt-in' ? 'START' : '')), createdAt: Date.parse(r.at ?? '') || 0 }));
                        return { ok: true, value: { messages } };
                    },
                };
            }];
        default:
            return null;
    }
}
