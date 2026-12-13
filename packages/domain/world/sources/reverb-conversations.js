/**
 * `reverb-conversations`: the account's own Reverb conversations through Reverb's API (`GET /api/my/conversations`,
 * then each conversation's own link for its messages; https://www.reverb-api.com/docs/), with the account's own
 * personal access token (`reverb.API_TOKEN`, a Bearer header) held in a host's secret store: its sources declare
 * via="host". Unverified live: Reverb does not write up the conversation endpoint, so the fixtures follow the HAL shape
 * of its other `my/` answers; no answer of the account's own was read.
 *
 * Assumed shape (check on the first live read): a conversation `{ id, _links: { self: { href } } }`; a conversation's
 * answer `{ id, listing?: { id }, messages: [{ id, body, created_at, sender: { id, name? } }] }`. A message whose
 * sender's id is the `userId` param is the account's own (`message.sent`). At most 10 conversations a read; more says
 * `gap: not_observed`.
 */
import { messageRecord } from './conversation-records.js';
import { isoOf, json, okAll, tokenOf } from './api-mirror.js';

const ID = 'reverb-conversations';
const BASE = 'https://api.reverb.com/api';
const CONVERSATIONS = 10;

const headers = token => ({ authorization: `Bearer ${token}`, 'accept-version': '3.0', accept: 'application/hal+json', 'content-type': 'application/hal+json' });
const listOf = body => (Array.isArray(body?.conversations) ? body.conversations : []);
const linkOf = c => {
    const href = c?._links?.self?.href ?? (c?.id !== undefined ? `${BASE}/my/conversations/${encodeURIComponent(String(c.id))}` : null);
    return typeof href === 'string' && href.startsWith(`${BASE}/`) ? href : null;
};

export default {
    id: ID,
    describe: 'The account\'s own Reverb conversations through its API, with its own personal access token held in a host\'s secret store (via="host"); 10 conversations a read; unverified live',
    classes: ['message.received', 'message.sent'],
    needs: ['reverb.API_TOKEN'],
    optional: [],
    minEvery: '5m',
    params: { userId: 'string?', account: 'string?' },
    terms: 'own-conversations',
    requests(params, { secrets } = {}) {
        return [{ url: `${BASE}/my/conversations`, headers: headers(tokenOf(ID, secrets, 'reverb.API_TOKEN')) }];
    },
    more(params, responses, { secrets } = {}) {
        if (responses.length !== 1 || responses[0].status !== 200) return [];
        const token = tokenOf(ID, secrets, 'reverb.API_TOKEN');
        return listOf(json(ID, responses[0])).slice(0, CONVERSATIONS).map(linkOf).filter(Boolean).map(url => ({ url, headers: headers(token) }));
    },
    parse(params, responses) {
        okAll(ID, responses);
        const [list, ...threads] = responses.map(r => json(ID, r));
        const records = [];
        for (const c of threads) {
            const conversation = c?.id;
            if (conversation === undefined || conversation === null) continue;
            for (const m of Array.isArray(c.messages) ? c.messages : []) {
                const sentAt = isoOf(m?.created_at);
                if (!m?.id || !sentAt) continue;
                const from = m.sender?.id !== undefined ? String(m.sender.id) : null;
                const own = params.userId && from === String(params.userId);
                records.push(messageRecord(own ? 'sent' : 'received', {
                    platform: 'reverb',
                    account: params.account ?? params.userId ?? null,
                    conversation: String(conversation),
                    messageId: String(m.id),
                    from,
                    fromName: m.sender?.name ?? null,
                    text: typeof m.body === 'string' ? m.body : null,
                    excerpt: false,
                    sentAt,
                    listing: c.listing?.id !== undefined ? String(c.listing.id) : null,
                    url: c._links?.web?.href ?? null,
                    way: 'api',
                }));
            }
        }
        const more = listOf(list).length - Math.min(listOf(list).length, CONVERSATIONS);
        return more > 0 ? { records, gap: { state: 'not_observed', reason: `${more} conversation(s) beyond the ${CONVERSATIONS} a read takes were not read` } } : records;
    },
};
