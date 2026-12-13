/**
 * `x-dm`: the account's own X direct messages through the X API v2 (`GET /2/dm_events`;
 * https://docs.x.com/x-api/direct-messages/get-dm-events), with the account's own OAuth 2.0 user-context token
 * (`x.USER_ACCESS_TOKEN`, scope dm.read, a Bearer header): a host's secret store for `via="host"`, or the account's X
 * connection for a source that names `connection` (docs/scripts.md § a connected account). X charges per DM event read (https://docs.x.com/x-api/getting-started/pricing), so `minEvery` is 15m.
 * Unverified live: the fixtures follow the documented example.
 *
 * `MessageCreate` events are messages: `message.sent` when the sender is the account (`userId`), else
 * `message.received`. `ParticipantsJoin` and `ParticipantsLeave` are `conversation.participant` (joined, left). Two
 * pages a read at most (`meta.next_token`); a third says `gap: not_observed`. Without `userId`, the read asks
 * `GET /2/users/me` first: the token's own account is the account.
 */
import { messageRecord, participantRecord } from './conversation-records.js';
import { isoOf, json, okAll, tokenOf } from './api-mirror.js';

const ID = 'x-dm';
const BASE = 'https://api.x.com/2/dm_events?dm_event.fields=id,text,event_type,dm_conversation_id,created_at,sender_id,participant_ids&expansions=sender_id&user.fields=username,name&max_results=100';
const PAGES = 2;

const ME = 'https://api.x.com/2/users/me';
const isMe = r => String(r?.url ?? '').startsWith(ME);
const ask = (token, next) => ({ url: next ? `${BASE}&pagination_token=${encodeURIComponent(next)}` : BASE, headers: { authorization: `Bearer ${token}` } });

export default {
    id: ID,
    describe: 'The account\'s own X direct messages through the X API v2 dm_events, with its own OAuth 2.0 user token held in a host\'s secret store (via="host"); paid per event read; unverified live',
    classes: ['message.received', 'message.sent', 'conversation.participant'],
    needs: ['x.USER_ACCESS_TOKEN'],
    optional: [],
    minEvery: '15m',
    params: { userId: 'string?', account: 'string?' },
    terms: 'own-conversations',
    requests(params, { secrets } = {}) {
        const token = tokenOf(ID, secrets, 'x.USER_ACCESS_TOKEN');
        return [...(params.userId ? [] : [{ url: ME, headers: { authorization: `Bearer ${token}` } }]), ask(token)];
    },
    more(params, responses, { secrets } = {}) {
        const events = responses.filter(r => !isMe(r));
        if (events.length >= PAGES || events.at(-1)?.status !== 200) return [];
        const next = json(ID, events.at(-1))?.meta?.next_token;
        return typeof next === 'string' && next ? [ask(tokenOf(ID, secrets, 'x.USER_ACCESS_TOKEN'), next)] : [];
    },
    parse(params, responses) {
        okAll(ID, responses);
        const me = responses.find(isMe);
        const self = me ? json(ID, me)?.data : null;
        const userId = params.userId ?? (self?.id !== undefined ? String(self.id) : null);
        if (!userId) throw new Error(`${ID}: the account's own user id is unknown (no userId param and no /2/users/me answer)`);
        const pages = responses.filter(r => !isMe(r)).map(r => json(ID, r));
        const users = new Map([...pages.flatMap(p => p?.includes?.users ?? []), ...(self ? [self] : [])].map(u => [String(u.id), u]));
        params = { ...params, userId };
        const account = params.account ?? users.get(String(params.userId))?.username ?? null;
        const records = [];
        for (const e of pages.flatMap(p => (Array.isArray(p?.data) ? p.data : []))) {
            const at = isoOf(e?.created_at);
            const conversation = e?.dm_conversation_id;
            if (!at || !conversation || !e.id) continue;
            if (e.event_type === 'MessageCreate') {
                const from = e.sender_id !== undefined ? String(e.sender_id) : null;
                const own = from === String(params.userId);
                const others = (e.participant_ids ?? []).map(String).filter(p => p !== String(params.userId));
                records.push(messageRecord(own ? 'sent' : 'received', {
                    platform: 'x',
                    account,
                    conversation: String(conversation),
                    messageId: String(e.id),
                    from: users.get(from)?.username ?? from,
                    fromName: users.get(from)?.name ?? null,
                    to: own ? (others.length === 1 ? others[0] : null) : String(params.userId),
                    text: typeof e.text === 'string' ? e.text : null,
                    excerpt: false,
                    sentAt: at,
                    url: `https://x.com/messages/${String(conversation)}`,
                    way: 'api',
                }));
            }
            else if (e.event_type === 'ParticipantsJoin' || e.event_type === 'ParticipantsLeave')
                for (const p of e.participant_ids ?? [])
                    records.push(participantRecord({
                        platform: 'x', account, conversation: String(conversation), participant: String(p),
                        name: users.get(String(p))?.name ?? null, role: 'member', event: e.event_type === 'ParticipantsJoin' ? 'joined' : 'left', way: 'api', at,
                    }));
        }
        const unread = typeof pages.at(-1)?.meta?.next_token === 'string' && pages.length >= PAGES;
        return unread ? { records, gap: { state: 'not_observed', reason: `more than ${PAGES} pages of events: the older ones were not read` } } : records;
    },
};
