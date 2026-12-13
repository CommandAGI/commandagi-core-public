/**
 * Mailbox viewer for `.mbox` and `.eml` (domain/world/agenda.js): the conversations newest first, one open below with
 * its messages oldest first. Read-only and offline: it reads the plain file, sends and answers nothing (an outbound
 * message is an action recorded with its principal before it is sent, docs/outreach.md). A message's MIME parts are
 * decoded: its text is shown, and each attachment is a link that saves its bytes. `view: { selected: <message index>,
 * bar: false }` opens the conversation that holds that message.
 */
import { h, notice } from '../dom.js';
import { headerTools } from './chrome.js';
import { messages, threads } from '../../../domain/world/agenda.js';
import { l10n } from '../i18n.js';
import { viewPicture } from './view-picture.js';

/** The mailbox view's rules (editors.css `.ml …`). */
const RULES = /^\.ml(?=[\s>:.[-]|$)/;
const when = iso => iso ? iso.replace('T', ' ').replace(/:\d\d\.\d+Z$/, 'Z') : l10n('workbench.ui.no-date', 'No date');
const sender = m => m.fromName ? `${m.fromName} <${m.from}>` : m.from ?? l10n('workbench.ui.unknown', 'Unknown');
const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

export default {
    id: 'mail', name: 'Mailbox', extensions: ['.mbox', '.eml'], defaults: true, capabilities: { edit: false },
    /**
     * The top of its page as the view shows it (docs/suggestions.md § previews): a mailbox's list (who, the date, the
     * subject and the first words of each message); one message (an .eml) its own page: the subject, the sender, the
     * date and the body. Only the file's own words: the view's labels (from, to, date) are left out.
     */
    preview(file, ctx) {
        const list = messages(new TextDecoder().decode(file.bytes));
        if (!list.length)
            return null;
        const one = list.length === 1 ? list[0] : null;
        const page = one
            ? h('div', { class: 'ml-read' }, h('div', { class: 'ml-head' }, h('div', { class: 'ml-subject' }, one.subject), h('div', { class: 'ml-meta' }, h('b', {}, sender(one))), one.date ? h('div', { class: 'ml-meta' }, h('b', {}, when(one.date))) : null), one.encoded ? null : h('pre', { class: 'ml-body' }, one.body.slice(0, 4000)))
            : h('div', { class: 'ml-list' }, list.slice(0, 16).map(m => h('div', { class: 'ml-row' }, h('span', { class: 'ml-from' }, m.fromName || m.from || ''), h('span', { class: 'ml-date' }, m.date ? when(m.date) : ''), h('span', { class: 'ml-subj' }, m.subject), h('span', { class: 'ml-snip' }, m.snippet))));
        return viewPicture(page, ctx, { rules: RULES, padding: one ? '4px 6px' : '0' });
    },
    mount(container, file, ctx) {
        const list = messages(new TextDecoder().decode(file.bytes)), convs = threads(list), urls = [];
        const holding = i => Math.max(0, convs.findIndex(t => t.messages.some(m => m.index === i)));
        let selected = Number.isInteger(ctx.state?.selected) && list.some(m => m.index === ctx.state.selected) ? holding(ctx.state.selected) : 0;
        const rows = h('div', { class: 'ml-list', role: 'listbox', 'aria-label': l10n('workbench.ui.conversations', 'Conversations') }), reading = h('div', { class: 'ml-read', 'aria-live': 'polite' });
        const attachment = a => {
            const url = URL.createObjectURL(new Blob([a.bytes], { type: a.type }));
            urls.push(url);
            return h('a', { class: 'ml-file', href: url, download: a.name, title: l10n('workbench.ui.save-name', 'Save {name}', { name: a.name }) }, h('b', {}, a.name), h('span', {}, `${a.type} · ${size(a.size)}`));
        };
        const message = m => h('article', { class: 'ml-msg', 'data-message': m.index },
            h('div', { class: 'ml-meta' }, h('span', {}, l10n('workbench.ui.from', 'From')), h('b', {}, sender(m))),
            h('div', { class: 'ml-meta' }, h('span', {}, l10n('workbench.ui.to', 'To')), h('b', {}, m.to.join(', ') || '–'), m.cc.length ? h('span', {}, l10n('workbench.ui.cc-join', 'Cc {join}', { join: m.cc.join(', ') })) : null),
            h('div', { class: 'ml-meta' }, h('span', {}, l10n('workbench.ui.date', 'Date')), h('b', {}, when(m.date))),
            m.encoded ? notice(l10n('workbench.ui.this-message-s-body-is-encoded', 'This message\'s body is {encoded} encoded and is not decoded here.', { encoded: m.encoded }), 'muted') : h('pre', { class: 'ml-body selectable' }, m.body || l10n('workbench.ui.no-body', '(no body)')),
            m.attachments.length ? h('div', { class: 'ml-files', 'aria-label': l10n('workbench.ui.attachments', 'Attachments') }, m.attachments.map(attachment)) : null);
        const show = () => {
            [...rows.children].forEach((r, i) => r.setAttribute('aria-selected', String(i === selected)));
            const t = convs[selected];
            reading.replaceChildren(...(t ? [h('div', { class: 'ml-subject' }, t.subject), ...t.messages.map(message)] : [notice(l10n('workbench.ui.no-messages-in-this-file', 'No messages in this file.'), 'muted')]));
        };
        convs.forEach((t, i) => {
            const last = t.messages[t.messages.length - 1], files = t.messages.reduce((n, m) => n + m.attachments.length, 0);
            rows.append(h('button', { type: 'button', class: 'ml-row', role: 'option', 'data-thread': i, onClick: () => { selected = i; ctx.onState?.({ ...(ctx.state ?? {}), selected: last.index }); show(); } },
                h('span', { class: 'ml-from' }, [...new Set(t.messages.map(m => m.fromName || m.from || l10n('workbench.ui.unknown', 'Unknown')))].join(', ')),
                h('span', { class: 'ml-date' }, when(t.date)),
                h('span', { class: 'ml-subj' }, t.subject, t.messages.length > 1 ? h('span', { class: 'ml-count' }, ` ${t.messages.length}`) : null, files ? h('span', { class: 'ml-count' }, ` · ${l10n('workbench.ui.count-attachments', '{count, plural, one {# attachment} other {# attachments}}', { count: files })}`) : null),
                h('span', { class: 'ml-snip' }, last.snippet)));
        });
        container.append(...[ctx.state?.bar === false ? null : headerTools(file, ctx, h('span', { class: 'ed-ro' }, l10n('workbench.ui.count-messages-in-conversations', '{count, plural, one {# message} other {# messages}} in {threads, plural, one {# conversation} other {# conversations}}', { count: list.length, threads: convs.length }))), h('div', { class: 'ml' }, list.length ? rows : null, reading)].filter(Boolean));
        show();
        return () => { for (const u of urls)
            URL.revokeObjectURL(u); };
    }
};
