/**
 * Who read the account's secret files (docs/sync.md § secret files): settings → secret file reads. Every read of a
 * secret file is a row with the principal that read it and the door that served it; this lists them by principal for
 * each account the person manages. The account's own people see their accounts' reads, and staff reach any account's
 * with the same route (`GET /accounts/:id/secret-file-reads`, audited).
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';
import { call, cloudTransport } from './grants.js';

const when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/** Pure. The answer of the route → the rows of its table: `[principal, count, last read, newest paths]`. */
export function readRows(principals) {
    return principals.map(p => [p.principal, String(p.count), when(p.lastAt), [...new Set(p.reads.map(r => r.path))].slice(0, 3).join(', ')]);
}

function accountPart(t, account, tier) {
    const body = h('div', { class: 'st-stack' }, h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-your-account', 'Asking your account…')));
    call(t, `/accounts/${encodeURIComponent(account.id)}/secret-file-reads`).then(({ principals }) => {
        const content = principals.length
            ? h('table', { class: 'st-table selectable' },
                h('thead', {}, h('tr', {}, ...[l10n('workbench.ui.principal', 'Principal'), l10n('workbench.ui.reads', 'Reads'), l10n('workbench.ui.last-read', 'Last read'), l10n('workbench.ui.files', 'Files')].map(x => h('th', {}, x)))),
                h('tbody', {}, readRows(principals).map(r => h('tr', {}, ...r.map((x, i) => h('td', {}, i === 0 || i === 3 ? h('code', { class: 'st-mono' }, x) : x))))))
            : h('div', { class: 'st-wait' }, l10n('workbench.ui.no-secret-file-has-been-read', 'No secret file has been read'));
        body.replaceChildren(tier
            ? tier(`secret-reads-${account.id}`, account.name ?? account.id, principals.length ? String(principals.length) : l10n('workbench.ui.none', 'None'), content, { open: principals.length > 0, hint: account.id })
            : h('div', { class: 'st-stack' }, h('h3', { class: 'pane-title' }, `${account.name ?? account.id} · ${account.id}`), content));
    }, e => body.replaceChildren(h('p', { class: 'st-hint st-bad' }, e.message)));
    return body;
}

/** settings → secret file reads: `ctx` is the settings context ({ host, token() }). */
export function secretReadsView(ctx, { section, row, tier }) {
    const t = cloudTransport({ host: ctx.host, token: ctx.token?.() ?? '' });
    const list = h('div', { class: 'st-stack' }, h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-your-account', 'Asking your account…')));
    call(t, '/accounts?limit=50').then(page => list.replaceChildren(...page.accounts.map(a => accountPart(t, a, tier))), e => list.replaceChildren(h('p', { class: 'st-hint st-bad' }, e.message)));
    return section(l10n('workbench.ui.secret-file-reads', 'Secret file reads'),
        row(l10n('workbench.ui.who-read-your-secret-files', 'Who read your secret files'), l10n('workbench.ui.every-read-of-a-secret-file-is-recorded', 'Every read of a secret file is recorded with the person, agent or program that read it, and the door that served it. Only your account\'s people and staff see this.'), list, { stacked: true }));
}
