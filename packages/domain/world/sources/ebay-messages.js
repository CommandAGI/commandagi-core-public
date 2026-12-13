/**
 * `ebay-messages`: the account's own eBay messages through the Trading API's `GetMyMessages`
 * (https://developer.ebay.com/devzone/xml/docs/reference/ebay/GetMyMessages.html), with the account's own OAuth user
 * token (`ebay.USER_TOKEN`, in the `X-EBAY-API-IAF-TOKEN` header), held in a host's secret store: its sources declare
 * via="host". Unverified live: the fixtures follow the documented example, no answer of the account's own was read.
 *
 * Two rounds, because `ReturnMessages` takes message ids: first the inbox's headers (`DetailLevel ReturnHeaders`,
 * `FolderID 0`, from `since` when the runtime has one), then the bodies of at most 10 of them (`ReturnMessages`, the
 * call's own limit). More than 10 new headers says `gap: not_observed`: the rest were not read (a shorter cadence keeps a read under 10).
 * Inbox only: a message the account sent is `message.sent` of another way (eBay's Sent folder is not read).
 */
import { messageRecord } from './conversation-records.js';
import { isoOf, okAll, plainText, tokenOf } from './api-mirror.js';

const ID = 'ebay-messages';
const URL_ = 'https://api.ebay.com/ws/api.dll';
const BODIES = 10;

const headers = (token, call) => ({
    'content-type': 'text/xml',
    'X-EBAY-API-IAF-TOKEN': token,
    'X-EBAY-API-CALL-NAME': call,
    'X-EBAY-API-SITEID': '0',
    'X-EBAY-API-COMPATIBILITY-LEVEL': '1235',
});
const xml = inner => `<?xml version="1.0" encoding="utf-8"?>\n<GetMyMessagesRequest xmlns="urn:ebay:apis:eBLBaseComponents">${inner}</GetMyMessagesRequest>`;
const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The text of the first `<tag>` in a block, entities decoded; null when absent. */
function tag(block, name) {
    const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block);
    if (!m) return null;
    const v = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
    return v === '' ? null : v;
}
const messages = text => [...String(text).matchAll(/<Message>([\s\S]*?)<\/Message>/g)].map(m => m[1]);

/** Throws when eBay answered a failure (`<Ack>Failure</Ack>`); its short message names no token. */
function acked(text) {
    const ack = tag(text, 'Ack');
    if (ack === 'Failure' || ack === 'PartialFailure') throw new Error(`${ID}: eBay answered ${ack}: ${tag(text, 'ShortMessage') ?? 'no reason'}`);
}

export default {
    id: ID,
    describe: 'The account\'s own eBay inbox through the Trading API GetMyMessages, with its own OAuth user token held in a host\'s secret store (via="host"); headers, then the bodies of 10 a read; unverified live',
    classes: ['message.received'],
    needs: ['ebay.USER_TOKEN'],
    optional: [],
    minEvery: '5m',
    params: { account: 'string?' },
    terms: 'own-conversations',
    requests(params, { secrets, since } = {}) {
        const token = tokenOf(ID, secrets, 'ebay.USER_TOKEN');
        const start = since ? isoOf(since) : null;
        const body = xml(`<DetailLevel>ReturnHeaders</DetailLevel><FolderID>0</FolderID>${start ? `<StartTime>${start}</StartTime>` : ''}`);
        return [{ url: URL_, method: 'POST', headers: headers(token, 'GetMyMessages'), body }];
    },
    more(params, responses, { secrets } = {}) {
        if (responses.length !== 1 || responses[0].status !== 200) return [];
        const ids = messages(responses[0].text).map(m => tag(m, 'MessageID')).filter(Boolean).slice(0, BODIES);
        if (!ids.length) return [];
        const token = tokenOf(ID, secrets, 'ebay.USER_TOKEN');
        const body = xml(`<DetailLevel>ReturnMessages</DetailLevel><MessageIDs>${ids.map(id => `<MessageID>${escape(id)}</MessageID>`).join('')}</MessageIDs>`);
        return [{ url: URL_, method: 'POST', headers: headers(token, 'GetMyMessages'), body }];
    },
    parse(params, responses) {
        okAll(ID, responses);
        for (const r of responses) acked(r.text);
        const [list, bodies] = responses;
        const headerIds = messages(list?.text ?? '').map(m => tag(m, 'MessageID')).filter(Boolean);
        const records = [];
        for (const m of messages(bodies?.text ?? '')) {
            const messageId = tag(m, 'MessageID');
            const sentAt = isoOf(tag(m, 'ReceiveDate'));
            if (!messageId || !sentAt) continue;
            const listing = tag(m, 'ItemID');
            const sender = tag(m, 'Sender');
            records.push(messageRecord('received', {
                platform: 'ebay',
                account: params.account ?? tag(m, 'RecipientUserID'),
                conversation: listing ? `item:${listing}:${sender ?? 'ebay'}` : `user:${sender ?? 'ebay'}`,
                messageId,
                from: sender,
                to: tag(m, 'RecipientUserID'),
                text: plainText(tag(m, 'Text')) ?? tag(m, 'Subject'),
                excerpt: false,
                sentAt,
                listing,
                url: tag(m, 'ResponseURL'),
                way: 'api',
            }));
        }
        const unread = headerIds.length - Math.min(headerIds.length, BODIES);
        return unread > 0
            ? { records, gap: { state: 'not_observed', reason: `${unread} message(s) beyond the ${BODIES} bodies a read takes were not read` } }
            : records;
    },
};
