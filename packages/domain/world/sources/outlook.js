/**
 * `outlook`: the account's own Outlook.com mail through Microsoft Graph (`GET /v1.0/me/messages`;
 * https://learn.microsoft.com/en-us/graph/api/user-list-messages), with the account's own OAuth access token
 * (`outlook.ACCESS_TOKEN`, scope Mail.Read, a Bearer header) held in a host's secret store: its sources declare
 * via="host". Unverified live: the fixture follows the documented example.
 *
 * The newest 50 a read (after `since` when the runtime has one); an `@odata.nextLink` says `gap: not_observed`. A
 * message is its conversation's (`conversationId`), its text Graph's `bodyPreview` (`excerpt: true`). A message from
 * `address` (the account's own) is `message.sent`; drafts are left out.
 */
import { messageRecord } from './conversation-records.js';
import { isoOf, json, okAll, tokenOf } from './api-mirror.js';

const ID = 'outlook';
const SELECT = 'id,conversationId,subject,bodyPreview,from,toRecipients,receivedDateTime,sentDateTime,isDraft,parentFolderId,webLink';

export default {
    id: ID,
    describe: 'The account\'s own Outlook.com mail through Microsoft Graph, with its own OAuth token held in a host\'s secret store (via="host"); the newest 50 a read; unverified live',
    classes: ['message.received', 'message.sent'],
    needs: ['outlook.ACCESS_TOKEN'],
    optional: [],
    minEvery: '5m',
    params: { address: 'string' },
    terms: 'own-conversations',
    requests(params, { secrets, since } = {}) {
        const after = since ? isoOf(since) : null;
        const q = new URLSearchParams({ $top: '50', $select: SELECT, $orderby: 'receivedDateTime desc', ...(after ? { $filter: `receivedDateTime ge ${after}` } : {}) });
        return [{ url: `https://graph.microsoft.com/v1.0/me/messages?${q}`, headers: { authorization: `Bearer ${tokenOf(ID, secrets, 'outlook.ACCESS_TOKEN')}` } }];
    },
    parse(params, responses) {
        okAll(ID, responses);
        const body = json(ID, responses[0]);
        const own = String(params.address).toLowerCase();
        const records = [];
        for (const m of Array.isArray(body?.value) ? body.value : []) {
            if (!m?.id || !m.conversationId || m.isDraft) continue;
            const from = m.from?.emailAddress ?? {};
            const sent = String(from.address ?? '').toLowerCase() === own;
            const sentAt = isoOf(m.sentDateTime ?? m.receivedDateTime);
            if (!sentAt) continue;
            const to = (m.toRecipients ?? []).map(r => r?.emailAddress?.address).filter(Boolean);
            records.push(messageRecord(sent ? 'sent' : 'received', {
                platform: 'outlook',
                account: own,
                conversation: m.conversationId,
                messageId: m.id,
                from: from.address ? String(from.address).toLowerCase() : null,
                fromName: from.name ?? null,
                to: to.length === 1 ? String(to[0]).toLowerCase() : null,
                text: typeof m.bodyPreview === 'string' && m.bodyPreview ? m.bodyPreview : (m.subject ?? null),
                excerpt: true,
                sentAt,
                url: typeof m.webLink === 'string' ? m.webLink : null,
                way: 'api',
            }));
        }
        return typeof body?.['@odata.nextLink'] === 'string'
            ? { records, gap: { state: 'not_observed', reason: 'more than 50 messages since the last read: the older ones were not read' } }
            : records;
    },
};
