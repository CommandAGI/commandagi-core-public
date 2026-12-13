/**
 * `telegram-user`: the account's own Telegram conversations through TDLib's JSON interface (docs/mirrors.md § 3), a
 * session on a host (docs/sources.md § session adapters). The host runs `TDJSON_BRIDGE`, a program around libtdjson
 * that holds the logged-in session's database: it reads TDLib requests from standard input, one JSON object a line, and
 * writes TDLib's answers, one a line, each with the request's `@extra`
 * (https://core.telegram.org/tdlib/docs/td__json__client_8h.html). The API id and hash go to the bridge only as its
 * environment.
 *
 * Round 1 asks `getChats` (the main list), unless `chats` names them; round 2 asks `getChat` and `getChatHistory` (the
 * newest 50) for at most `limit` chats (20). A history of 50 says `gap: not_observed`: older messages were not read
 * this time. Deletions are not in a history (only TDLib's live updates say them): not read here.
 */
import { editedRecord, isoSeconds, messageRecord, participantRecord } from './conversation-records.js';

const PLATFORM = 'telegram';
const HISTORY = 50;
const ERR = 'telegram-user';

const line = o => JSON.stringify(o);
const historyAsk = id => [
    line({ '@type': 'getChat', chat_id: Number(id), '@extra': `chat:${id}` }),
    line({ '@type': 'getChatHistory', chat_id: Number(id), from_message_id: 0, offset: 0, limit: HISTORY, only_local: false, '@extra': `history:${id}` }),
];
const bridge = (ctx, lines) => ({
    args: [],
    stdin: `${lines.join('\n')}\n`,
    env: { TELEGRAM_API_ID: String(ctx.secrets?.['telegram.API_ID'] ?? ''), TELEGRAM_API_HASH: String(ctx.secrets?.['telegram.API_HASH'] ?? '') },
});
const limitOf = params => (Number.isInteger(params.limit) && params.limit > 0 ? Math.min(params.limit, 100) : 20);

/** Every JSON answer of the outputs, in order. */
function answers(outputs) {
    const out = [];
    for (const o of outputs)
        for (const l of o.stdout.split('\n')) {
            const t = l.trim();
            if (!t) continue;
            try {
                out.push(JSON.parse(t));
            }
            catch {
                throw new Error(`${ERR}: the bridge wrote a line that is not JSON`);
            }
        }
    return out;
}

/** The text of a message's content: a text, or a media's caption; null for a sticker or a photo without one. */
function contentOf(content = {}) {
    if (content['@type'] === 'messageText') return { text: content.text?.text ?? null, attachments: 0 };
    return { text: content.caption?.text ?? null, attachments: 1 };
}

const senderOf = s => (s?.['@type'] === 'messageSenderUser' ? `user:${s.user_id}` : s?.['@type'] === 'messageSenderChat' ? `chat:${s.chat_id}` : null);

export default {
    id: 'telegram-user',
    describe: 'The account\'s own Telegram conversations through TDLib\'s JSON interface, a logged-in session on a host (TDJSON_BRIDGE); the newest 50 messages of each chat a read',
    classes: ['message.received', 'message.sent', 'message.edited', 'conversation.participant'],
    needs: ['telegram.API_ID', 'telegram.API_HASH'],
    optional: [],
    minEvery: '1m',
    terms: 'own-conversations',
    params: { account: 'string', chats: 'string[]?', limit: 'number?' },
    session: {
        tool: 'tdjson',
        commands(params, ctx) {
            if (params.chats?.length) return [bridge(ctx, params.chats.slice(0, limitOf(params)).flatMap(historyAsk))];
            return [bridge(ctx, [line({ '@type': 'getChats', chat_list: { '@type': 'chatListMain' }, limit: limitOf(params), '@extra': 'chats' })])];
        },
        more(params, outputs, ctx) {
            if (params.chats?.length || outputs.length !== 1) return [];
            const chats = answers(outputs).find(a => a['@extra'] === 'chats' && a['@type'] === 'chats');
            const ids = (chats?.chat_ids ?? []).slice(0, limitOf(params)).map(String);
            return ids.length ? [bridge(ctx, ids.flatMap(historyAsk))] : [];
        },
        parse(params, outputs) {
            const all = answers(outputs);
            const error = all.find(a => a['@type'] === 'error');
            if (error?.code === 401) return { records: [], gap: { state: 'access_denied', reason: `TDLib: ${String(error.message ?? 'unauthorized').slice(0, 120)} (the session is logged out)` } };
            if (error) throw new Error(`${ERR}: TDLib error ${error.code}: ${String(error.message ?? '').slice(0, 200)}`);
            const chats = new Map(all.filter(a => a['@type'] === 'chat').map(c => [String(c.id), c]));
            const records = [];
            let full = 0;
            for (const h of all.filter(a => a['@type'] === 'messages')) {
                if ((h.messages ?? []).length >= HISTORY) full++;
                for (const m of h.messages ?? []) {
                    if (m?.['@type'] !== 'message') continue;
                    const conversation = String(m.chat_id);
                    const chat = chats.get(conversation);
                    const { text, attachments } = contentOf(m.content);
                    const sentAt = isoSeconds(m.date);
                    const from = senderOf(m.sender_id);
                    records.push(messageRecord(m.is_outgoing ? 'sent' : 'received', {
                        platform: PLATFORM, account: params.account, conversation, messageId: String(m.id),
                        from, fromName: !m.is_outgoing && chat?.type?.['@type'] === 'chatTypePrivate' ? chat.title ?? null : null,
                        to: m.is_outgoing && chat?.type?.['@type'] === 'chatTypePrivate' ? `user:${chat.type.user_id}` : null,
                        text, attachments, sentAt, way: 'user-api',
                    }));
                    if (m.edit_date > 0)
                        records.push(editedRecord({ platform: PLATFORM, account: params.account, conversation, messageId: String(m.id), text, editedAt: isoSeconds(m.edit_date), way: 'user-api' }));
                }
            }
            for (const [id, c] of chats) {
                if (c.type?.['@type'] !== 'chatTypePrivate') continue;
                const newest = all.find(a => a['@type'] === 'messages' && a['@extra'] === `history:${id}`)?.messages?.[0];
                if (!newest) continue;
                records.push(participantRecord({ platform: PLATFORM, account: params.account, conversation: id, participant: `user:${c.type.user_id}`, name: c.title ?? null, role: 'contact', event: 'seen', at: isoSeconds(newest.date), way: 'user-api' }));
            }
            return full
                ? { records, gap: { state: 'not_observed', reason: `${full} chat(s) have more history than the newest ${HISTORY} messages this read took` } }
                : { records };
        },
    },
};
