/**
 * `wechat`: the account's WeChat chat list as the app shows it on an Android phone of the account, read through adb's
 * `uiautomator dump` on the host that drives the phone (docs/mirrors.md § 3). Read only, as `whatsapp`. Unverified
 * live: no dump of the real app was captured.
 *
 * WeChat obfuscates its view ids and changes them between versions, so rows are found by structure: the largest list
 * (`ListView` or `RecyclerView`) of `com.tencent.mm` is the chat list, and each child with at least two texts is a row.
 * In a row, the first text is the name, the shortest text that reads as a time or a date is the time, and the longest
 * other text is the preview. WeChat shows no sent mark in its list: every row is taken as received.
 */
import { dumpCommand, dumpOf, notTheList, packagesOf, parseDump, rowsToRead, walk } from './android-screen.js';

const APP = 'com.tencent.mm';
const TIMEISH = /^(\d{1,2}:\d{2}|\d{1,4}[/.-]\d{1,2}([/.-]\d{1,4})?|\d{4}年\d{1,2}月\d{1,2}日|昨天|前天|星期.|Yesterday|[A-Z][a-z]{2,8}( \d{1,2}(, \d{4})?)?)$/;

/** The chat rows of a WeChat dump, by structure. */
export function wechatRows(root) {
    const lists = [...walk(root)].filter(n => n.attrs.package === APP && /(ListView|RecyclerView)$/.test(n.attrs.class ?? ''));
    const list = lists.sort((a, b) => b.children.length - a.children.length)[0];
    if (!list) return [];
    const rows = [];
    for (const row of list.children) {
        const texts = [...walk(row)].filter(n => (n.attrs.text ?? '').trim()).map(n => n.attrs.text.trim());
        if (texts.length < 2) continue;
        const [name, ...rest] = texts;
        const time = rest.filter(t => TIMEISH.test(t)).sort((a, b) => a.length - b.length)[0] ?? '';
        const preview = rest.filter(t => t !== time).sort((a, b) => b.length - a.length)[0] ?? null;
        rows.push({ name, time, preview, outgoing: false });
    }
    return rows;
}

export default {
    id: 'wechat',
    describe: 'The account\'s WeChat chat list on an Android phone, read through uiautomator dump on its host: each conversation\'s last message, as an excerpt; read only (opening a chat is not built)',
    classes: ['message.received'],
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
            const rows = wechatRows(root);
            if (!packages.has(APP) || !rows.length) return notTheList('WeChat', packages);
            return rowsToRead('wechat', rows, { account: params.account ?? null, locale: params.locale ?? ctx.vantage?.locale });
        },
    },
};
