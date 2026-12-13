/**
 * What the conversation mirrors share (docs/mirrors.md § 3, schemas/conversation.js): the subject, the key, and the
 * message record of each way. Pure.
 */
import { seedOf } from '../quality.js';

/** A short, stable hash of a text, for a key when the way shows no message id. */
export const textHash = text => seedOf([String(text ?? '')]).toString(36).padStart(7, '0');

/** The subject of a conversation: `conversation:<platform>:<conversation id>`. */
export const aboutOf = (platform, conversation) => `conversation:${platform}:${conversation}`;

/** A message's key: its platform id when the way shows one, else its time and a hash of its text. */
export const messageKey = (platform, conversation, messageId, sentAt, text) =>
    messageId ? `${platform}:${conversation}:${messageId}` : `${platform}:${conversation}:${sentAt}:${textHash(text)}`;

/** A text as a record keeps it: at most 4000 characters, null when there is none. */
export const clip = (text, n = 4000) => (typeof text === 'string' && text !== '' ? text.slice(0, n) : null);

/** A unix time in seconds as an ISO time. */
export const isoSeconds = s => new Date(Number(s) * 1000).toISOString();

/** A one-line title. */
const titleOf = (verb, who, text) => `${verb}${who ? ` ${who}` : ''}: ${(text ?? '(no text)').replace(/\s+/g, ' ').slice(0, 120)}`;

/**
 * A `message.received` or `message.sent` record. `m` holds the schema's fields; absent ones are null (excerpt false).
 */
export function messageRecord(direction, m) {
    const data = {
        platform: m.platform,
        account: m.account ?? null,
        conversation: String(m.conversation),
        messageId: m.messageId ?? null,
        from: m.from ?? null,
        fromName: m.fromName ?? null,
        to: m.to ?? null,
        text: clip(m.text),
        excerpt: m.excerpt === true,
        sentAt: m.sentAt,
        order: m.order ?? null,
        listing: m.listing ?? null,
        attachments: m.attachments ?? null,
        url: m.url ?? null,
        way: m.way,
    };
    return {
        key: messageKey(data.platform, data.conversation, data.messageId, data.sentAt, data.text),
        class: `message.${direction}`,
        at: data.sentAt,
        title: titleOf(direction === 'sent' ? 'to' : 'from', direction === 'sent' ? data.to : (data.fromName ?? data.from), data.text),
        about: aboutOf(data.platform, data.conversation),
        data,
    };
}

export function editedRecord(m) {
    const data = { platform: m.platform, account: m.account ?? null, conversation: String(m.conversation), messageId: String(m.messageId), text: clip(m.text), editedAt: m.editedAt, way: m.way };
    return {
        key: `${data.platform}:${data.conversation}:${data.messageId}:edit:${data.editedAt}`,
        class: 'message.edited',
        at: data.editedAt,
        title: titleOf('edited', null, data.text),
        about: aboutOf(data.platform, data.conversation),
        data,
    };
}

export function deletedRecord(m) {
    const data = { platform: m.platform, account: m.account ?? null, conversation: String(m.conversation), messageId: String(m.messageId), deletedAt: m.deletedAt ?? null, by: m.by ?? null, way: m.way };
    return {
        key: `${data.platform}:${data.conversation}:${data.messageId}:deleted`,
        class: 'message.deleted',
        at: m.deletedAt ?? m.seenAt,
        title: `deleted: message ${data.messageId}`,
        about: aboutOf(data.platform, data.conversation),
        data,
    };
}

export function participantRecord(m) {
    const data = { platform: m.platform, account: m.account ?? null, conversation: String(m.conversation), participant: String(m.participant), name: m.name ?? null, role: m.role ?? null, event: m.event, way: m.way };
    return {
        key: `${data.platform}:${data.conversation}:${data.participant}:${data.event}`,
        class: 'conversation.participant',
        at: m.at,
        title: `${data.event}: ${data.name ?? data.participant}`,
        about: aboutOf(data.platform, data.conversation),
        data,
    };
}

/** Throws the error a refused answer is: never a record. */
export function refused(id, why) {
    throw new Error(`${id}: ${why}`);
}
