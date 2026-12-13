/**
 * `gmail`: the account's own Gmail conversations through the Gmail API (`users.messages.list`, then each message's
 * metadata; https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages), with the account's own
 * OAuth access token (`gmail.ACCESS_TOKEN`, scope gmail.metadata or gmail.readonly, a Bearer header): a host's secret
 * store for `via="host"`, or the account's Gmail connection for a source that names `connection` (docs/scripts.md §
 * a connected account). Unverified live: the fixtures follow the documented message resource.
 *
 * `query` is Gmail's search (absent: `newer_than:2d`); a later read adds `after:<since>`. At most 50 messages a read;
 * more says `gap: not_observed`. A message is a thread's (`conversation` = threadId) and its text is Gmail's snippet
 * (`excerpt: true`). `SENT` among its labels makes it `message.sent`.
 */
import { messageRecord } from './conversation-records.js';
import { json, okAll, tokenOf } from './api-mirror.js';

const ID = 'gmail';
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const LIMIT = 50;

const auth = token => ({ authorization: `Bearer ${token}` });
const header = (m, name) => m?.payload?.headers?.find(h => String(h.name).toLowerCase() === name.toLowerCase())?.value ?? null;
/** `Name <a@b>` → the address and the name. */
const addressOf = v => {
    if (!v) return { address: null, name: null };
    const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v);
    return m ? { address: m[2].trim().toLowerCase(), name: m[1].trim() || null } : { address: v.trim().toLowerCase(), name: null };
};
const entities = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export default {
    id: ID,
    describe: 'The account\'s own Gmail through the Gmail API (a search, then each message\'s metadata and snippet), with its own OAuth token held in a host\'s secret store (via="host"); 50 a read; unverified live',
    classes: ['message.received', 'message.sent'],
    needs: ['gmail.ACCESS_TOKEN'],
    optional: [],
    minEvery: '5m',
    params: { query: 'string?', account: 'string?' },
    terms: 'own-conversations',
    requests(params, { secrets, since } = {}) {
        const ms = since ? Date.parse(since) : NaN;
        const q = [params.query ?? 'newer_than:2d', Number.isFinite(ms) ? `after:${Math.floor(ms / 1000)}` : null].filter(Boolean).join(' ');
        return [{ url: `${BASE}?${new URLSearchParams({ q, maxResults: String(LIMIT) })}`, headers: auth(tokenOf(ID, secrets, 'gmail.ACCESS_TOKEN')) }];
    },
    more(params, responses, { secrets } = {}) {
        if (responses.length !== 1 || responses[0].status !== 200) return [];
        const token = tokenOf(ID, secrets, 'gmail.ACCESS_TOKEN');
        const ids = (json(ID, responses[0])?.messages ?? []).map(m => m?.id).filter(id => typeof id === 'string' && /^[A-Za-z0-9]+$/.test(id)).slice(0, LIMIT);
        return ids.map(id => ({ url: `${BASE}/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`, headers: auth(token) }));
    },
    parse(params, responses) {
        okAll(ID, responses);
        const [list, ...messages] = responses.map(r => json(ID, r));
        const records = [];
        for (const m of messages) {
            const ms = Number(m?.internalDate);
            if (!m?.id || !m.threadId || !Number.isFinite(ms)) continue;
            const sent = (m.labelIds ?? []).includes('SENT');
            const from = addressOf(header(m, 'From'));
            const to = addressOf(header(m, 'To'));
            records.push(messageRecord(sent ? 'sent' : 'received', {
                platform: 'gmail',
                account: params.account ?? (sent ? from.address : to.address),
                conversation: m.threadId,
                messageId: m.id,
                from: from.address,
                fromName: from.name,
                to: to.address,
                text: typeof m.snippet === 'string' ? entities(m.snippet) : header(m, 'Subject'),
                excerpt: true,
                sentAt: new Date(ms).toISOString(),
                url: `https://mail.google.com/mail/u/0/#all/${m.threadId}`,
                way: 'api',
            }));
        }
        return typeof list?.nextPageToken === 'string'
            ? { records, gap: { state: 'not_observed', reason: `more than ${LIMIT} messages matched: the rest were not read` } }
            : records;
    },
};
