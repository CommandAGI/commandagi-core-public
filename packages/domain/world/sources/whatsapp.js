/**
 * `whatsapp`: the account's WhatsApp chat list as the app shows it on an Android phone of the account, read through
 * adb's `uiautomator dump` on the host that drives the phone (docs/mirrors.md § 3, docs/android-control.md). Read only:
 * the dump taps nothing and launches nothing. Opening a chat to read its whole history is driving the phone, under a
 * standing grant on the unit, and is not built. Unverified live: no dump of the real app was captured; the rows are
 * found by the app's view ids as accessibility tools show them (`com.whatsapp:id/conversations_row_contact_name`,
 * `…/conversations_row_date` or `…/date`, `…/single_msg_tv` or `…/conversations_row_message_text`; a sent last message
 * shows `…/status_indicator` or `…/msg_status`).
 *
 * The app shows a name, not an id: the conversation is `name:<the name shown>`, so a renamed contact is a new one.
 */
import { dumpCommand, dumpOf, notTheList, packagesOf, parseDump, rowsToRead, walk } from './android-screen.js';

const APP = 'com.whatsapp';
const id = (n, ...names) => names.some(x => n.attrs['resource-id'] === `${APP}:id/${x}`);

/** The chat rows of a WhatsApp dump: each name's nearest ancestor that also holds a time. */
export function whatsappRows(root) {
    const rows = [];
    for (const n of walk(root)) {
        if (!id(n, 'conversations_row_contact_name')) continue;
        let row = n.parent;
        while (row && ![...walk(row)].some(x => id(x, 'conversations_row_date', 'date'))) row = row.parent;
        if (!row) continue;
        const inRow = [...walk(row)];
        rows.push({
            name: n.attrs.text,
            time: inRow.find(x => id(x, 'conversations_row_date', 'date'))?.attrs.text ?? '',
            preview: inRow.find(x => id(x, 'single_msg_tv', 'conversations_row_message_text'))?.attrs.text ?? null,
            outgoing: inRow.some(x => id(x, 'status_indicator', 'msg_status')),
        });
    }
    return rows.filter(r => r.name);
}

export default {
    id: 'whatsapp',
    describe: 'The account\'s WhatsApp chat list on an Android phone, read through uiautomator dump on its host: each conversation\'s last message, as an excerpt; read only (opening a chat is not built)',
    classes: ['message.received', 'message.sent'],
    needs: [],
    optional: [],
    minEvery: '5m',
    terms: 'own-conversations',
    params: { serial: 'string', account: 'string?', locale: 'string?' },
    session: {
        tool: 'adb',
        commands: params => [dumpCommand(params.serial)],
        parse(params, outputs, ctx = {}) {
            const root = parseDump(dumpOf(outputs));
            const packages = packagesOf(root);
            const rows = whatsappRows(root);
            if (!packages.has(APP) || !rows.length) return notTheList('WhatsApp', packages);
            return rowsToRead('whatsapp', rows, { account: params.account ?? null, locale: params.locale ?? ctx.vantage?.locale });
        },
    },
};
