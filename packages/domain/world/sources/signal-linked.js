/**
 * `signal-linked`: the account's own Signal conversations through signal-cli as a linked device on a host
 * (docs/mirrors.md § 3, docs/sources.md § session adapters; https://github.com/AsamK/signal-cli, signal-cli(1)). Signal's
 * own clients may link a device; signal-cli is one. `receive` takes the messages off the server's queue for this
 * device, so the read `consumes`: the host keeps the raw lines before it answers, and the watermark is a byte offset in
 * that file (an answer lost on the way is read again).
 *
 * `-o json` writes one envelope a line. Signal names a message by its author and its timestamp, so `messageId` is
 * `<author>:<timestamp>`. A group's conversation is `group:<group id>`; a one-to-one conversation is the other party's
 * number (else its uuid). Receipts and typing notes make no record.
 */
import { deletedRecord, editedRecord, messageRecord } from './conversation-records.js';

const PLATFORM = 'signal';
const iso = ms => new Date(Number(ms)).toISOString();
const who = e => e?.sourceNumber ?? e?.sourceUuid ?? e?.source ?? null;
const peer = d => d?.destinationNumber ?? d?.destinationUuid ?? d?.destination ?? null;
const groupOf = m => (m?.groupInfo?.groupId ? `group:${m.groupInfo.groupId}` : m?.groupV2?.id ? `group:${m.groupV2.id}` : null);

export default {
    id: 'signal-linked',
    describe: 'The account\'s own Signal conversations through signal-cli as a linked device on a host: received, sent (from the phone), edited and deleted messages',
    classes: ['message.received', 'message.sent', 'message.edited', 'message.deleted'],
    needs: [],
    optional: [],
    minEvery: '1m',
    terms: 'own-conversations',
    // Absent: the one account linked on the host (signal-cli reads it from its own data); the records name it from its output.
    params: { account: 'string?' },
    session: {
        tool: 'signal-cli',
        consumes: true,
        commands: params => [{ args: [...(params.account ? ['-a', params.account] : []), '-o', 'json', 'receive', '--timeout', '5'] }],
        parse(params, outputs) {
            const records = [];
            let envelopes = 0;
            for (const o of outputs)
                for (const raw of o.stdout.split('\n')) {
                    const t = raw.trim();
                    if (!t) continue;
                    let line;
                    try {
                        line = JSON.parse(t);
                    }
                    catch {
                        throw new Error('signal-linked: signal-cli wrote a line that is not JSON');
                    }
                    const e = line?.envelope;
                    if (!e) continue;
                    envelopes++;
                    const author = who(e);
                    const account = params.account ?? (typeof line.account === 'string' && line.account ? line.account : null);
                    const base = { platform: PLATFORM, account, way: 'linked-device' };
                    const d = e.dataMessage;
                    if (d?.remoteDelete) {
                        records.push(deletedRecord({ ...base, conversation: groupOf(d) ?? author, messageId: `${author}:${d.remoteDelete.timestamp}`, deletedAt: iso(e.timestamp), by: author }));
                        continue;
                    }
                    if (d) {
                        records.push(messageRecord('received', {
                            ...base, conversation: groupOf(d) ?? author, messageId: `${author}:${d.timestamp ?? e.timestamp}`,
                            from: author, fromName: e.sourceName || null, to: account, text: d.message ?? null,
                            attachments: d.attachments?.length ?? null, sentAt: iso(d.timestamp ?? e.timestamp),
                        }));
                        continue;
                    }
                    if (e.editMessage?.dataMessage) {
                        const em = e.editMessage;
                        records.push(editedRecord({ ...base, conversation: groupOf(em.dataMessage) ?? author, messageId: `${author}:${em.targetSentTimestamp}`, text: em.dataMessage.message ?? null, editedAt: iso(em.dataMessage.timestamp ?? e.timestamp) }));
                        continue;
                    }
                    const sent = e.syncMessage?.sentMessage;
                    if (sent && (groupOf(sent) ?? peer(sent))) {
                        records.push(messageRecord('sent', {
                            ...base, conversation: groupOf(sent) ?? peer(sent), messageId: `${account ?? 'self'}:${sent.timestamp}`,
                            from: account, to: peer(sent), text: sent.message ?? null,
                            attachments: sent.attachments?.length ?? null, sentAt: iso(sent.timestamp),
                        }));
                    }
                }
            // signal-cli's receive returned with no envelope: the server's queue for this device was empty.
            return envelopes ? { records } : { records, empty: true };
        },
    },
};
