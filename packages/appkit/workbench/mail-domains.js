/**
 * settings → mail domains (docs/mail-domains.md): an account's own domain as a real inbox, for the person and for each
 * organisation they manage. Each act is one call of the doors the CLI and the MCP tools use: the mail routes
 * (`/accounts/<account>/email-domains/…`), the DNS door (`/sites/dns/zones`, `/sites/dns/connect`) and a mailbox's
 * forwards (`/email/addresses/<id>/forwards`). The platform decides who may do what; this page only asks.
 *
 * A pasted DNS token goes to the platform once (it checks it with Cloudflare and keeps it encrypted) and is never shown
 * again, kept in this page or written to a file. A domain is verified only when the platform sees its records in public
 * DNS: this page offers "check now" and no way to say a DNS fact.
 *
 * The MX cutover is the account's explicit act. While the domain receives mail at another host, "write the records" puts
 * our MX behind theirs as a standby, so nothing moves; "move mail here" replaces their MX. Mail already at the old host
 * stays there.
 */
import { h, button, tool } from './dom.js';
import { l10n } from './i18n.js';
import { cloudTransport, call } from './grants.js';
import { confirmDialog, promptDialog } from './dialogs.js';
import { cloudflareTokenUrl } from '../../domain/world/site-dns.js';

/** The last publish report of each domain (by id), kept across redraws: it names the old mail host. */
const reports = new Map();
/** A return from a DNS provider's one-click page, kept until the view reads it once. */
let oneClickReturn = null;
/**
 * The apply URLs still to open after this one, when several domains are approved in a row (docs/mail-domains.md §
 * one-click). Each approval leaves the page for the provider's, so the rest wait in this tab's sessionStorage: a page
 * convenience, not a record (each URL is signed and expires in an hour).
 */
const QUEUE_KEY = 'commandagi-mail-one-click-queue';
const readQueue = () => { try { return JSON.parse(sessionStorage.getItem(QUEUE_KEY) ?? '[]'); } catch { return []; } };
const writeQueue = q => { try { q.length ? sessionStorage.setItem(QUEUE_KEY, JSON.stringify(q)) : sessionStorage.removeItem(QUEUE_KEY); } catch { } };
/**
 * The settings deep link a DNS provider sends the person back to after one-click setup (Domain Connect,
 * docs/mail-domains.md § one-click): `?dc=<domain id>&state=<our signed state>[&error=…]`, the state inside the signed
 * `redirect_uri` (Cloudflare adds nothing of ours). app.js hands its query here.
 */
export function noteOneClickReturn(query) {
    if (query.get('dc') && query.get('state'))
        oneClickReturn = { domainId: query.get('dc'), state: query.get('state'), error: query.get('error') ?? undefined };
}

const SLOT = () => ({ ownership: l10n('workbench.ui.mail-slot-ownership', 'Ownership'), mx: l10n('workbench.ui.mail-slot-mx', 'Receiving (MX)'), returnPath: l10n('workbench.ui.mail-slot-return-path', 'Return-Path'), dkim: l10n('workbench.ui.mail-slot-dkim', 'Signing (DKIM)'), dmarc: l10n('workbench.ui.mail-slot-dmarc', 'DMARC') });
const SEEN = () => ({ ok: l10n('workbench.ui.mail-seen-ok', 'Seen'), missing: l10n('workbench.ui.mail-seen-missing', 'Not seen yet'), mismatch: l10n('workbench.ui.mail-seen-mismatch', 'Another value'), error: l10n('workbench.ui.mail-seen-error', 'Waiting'), unchecked: l10n('workbench.ui.mail-seen-unchecked', 'Not checked') });
const ACTION = () => ({ created: l10n('workbench.ui.mail-action-created', 'Added'), updated: l10n('workbench.ui.mail-action-updated', 'Changed'), unchanged: l10n('workbench.ui.mail-action-unchanged', 'Already right'), refused: l10n('workbench.ui.mail-action-refused', 'Left as it was') });

/**
 * The view. `account` is an organisation's id, or null for the person's own; `pick(section)` shows another account's
 * (`mail/<id>`). `ctx` is the settings context ({ host, token(), toast, accounts }).
 */
export function mailDomainsView(ctx, redraw, { section, row, account, pick }) {
    const t = cloudTransport({ host: ctx.host, token: ctx.token?.() ?? '' });
    const id = account ?? 'me';
    const base = `/accounts/${encodeURIComponent(id)}/email-domains`;
    const api = (path, method = 'GET', body) => call(t, path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const fail = (e, where) => { ctx.toast?.(e, true); if (where) where.replaceChildren(h('p', { class: 'st-hint st-bad', 'data-mail-error': '' }, e.message)); };
    const now = ctx.accounts?.current?.();
    if (now && !now.signedIn)
        return section(l10n('workbench.ui.mail-domains', 'Mail domains'), row(l10n('workbench.ui.not-signed-in', 'Not signed in'), l10n('workbench.ui.mail-sign-in-first', 'An own domain is a setting of your account on the platform: sign in, then your domains show here.'), null));

    const dns = h('div', { class: 'st-stack', 'data-mail-dns': 'asking' }, h('p', { class: 'st-hint' }, l10n('workbench.ui.asking-your-account', 'Asking your account…')));
    const list = h('div', { class: 'st-stack', 'data-mail-list': '' }, h('p', { class: 'st-hint' }, l10n('workbench.ui.asking-your-account', 'Asking your account…')));
    const root = h('div', { 'data-mail-domains': id }, section(l10n('workbench.ui.mail-domains', 'Mail domains'),
        row(l10n('workbench.ui.mail-whose-domains', 'Whose domains'), l10n('workbench.ui.mail-whose-domains-hint', 'Your own account, or an organisation you manage. Its domains, its DNS connection and its mailboxes are shown below.'), accountChoice(ctx, account, pick)),
        row(l10n('workbench.ui.mail-dns-provider', 'DNS provider'), l10n('workbench.ui.mail-dns-provider-hint', 'With a Cloudflare token connected, the platform writes the records for you, in any Cloudflare account. It is the account\'s one DNS token, the same one the sites app uses. Without one, add the records by hand at your DNS host.'), dns, { stacked: true }),
        row(l10n('workbench.ui.mail-domains', 'Mail domains'), l10n('workbench.ui.mail-domains-hint', 'A domain is pending until its records are seen in public DNS. While it is pending it receives and sends nothing and takes no mailbox.'), list, { stacked: true })));

    let connected = false, canManage = false;
    const paintDomains = domains => list.replaceChildren(...(canManage ? [addForm(), severalPart(domains)] : []), ...(domains.length ? domains.map(domainCard) : [h('p', { class: 'st-hint', 'data-mail-empty': '' }, l10n('workbench.ui.mail-no-domains', 'No domain yet.'))]));
    const back = oneClickReturn;
    oneClickReturn = null;
    const load = () => (back ? api(`${base}/${encodeURIComponent(back.domainId)}/domain-connect/return`, 'POST', { state: back.state, ...(back.error ? { error: back.error } : {}) }).catch(e => fail(e)) : Promise.resolve()).then(() => Promise.all([
        api(`/sites/dns/zones${account ? `?account=${encodeURIComponent(account)}` : ''}`).catch(e => ({ error: e })),
        api(base),
    ]).then(([zones, mine]) => {
        connected = !zones.error && !!zones.connected;
        canManage = !!mine.canManage;
        paintDns(zones);
        paintDomains(mine.domains ?? []);
        if (back)
            nextInQueue();
    })).catch(e => fail(e, list));
    void load();
    return root;

    /** After a return, the next domain's approval page, when several were chosen. */
    function nextInQueue() {
        const [next, ...rest] = readQueue();
        if (!next)
            return;
        writeQueue(rest);
        ctx.toast?.(l10n('workbench.ui.mail-one-click-next', 'Next: approve {domain} at {provider}', { domain: next.domain, provider: next.providerName }));
        location.assign(next.url);
    }

    /**
     * A one-click setup replaces the MX of the domain (the spec's rule for a record of the same type and name), so a
     * domain that receives mail elsewhere now moves its mail at once. The person agrees first; the way that keeps the
     * old host until the mailboxes are ready is "write the records" with a connected token (a standby MX).
     */
    async function mxMoves(offers) {
        const moving = offers.filter(o => o.replacesMx.length);
        if (!moving.length)
            return true;
        return confirmDialog({
            title: l10n('workbench.ui.mail-one-click-mx-title', 'This moves the mail of {count, plural, one {# domain} other {# domains}}', { count: moving.length }),
            body: l10n('workbench.ui.mail-one-click-mx-body', 'Approving replaces the MX of {list}, so new mail comes here at once. Mail already at the old host stays there. Mailboxes come after the domain is verified, so mail sent before then is refused. To keep the old host until the mailboxes are ready, connect a Cloudflare token and write the records instead.', { list: moving.map(o => `${o.domain} (${o.replacesMx.join(', ')})`).join(', ') }),
            confirmLabel: l10n('workbench.ui.mail-one-click-mx-confirm', 'Continue to approve'),
        });
    }

    /** The page the provider sends the person back to: these settings, at this account, naming the domain. */
    function returnPage(domainId) {
        return `${location.origin}${location.pathname}?${new URLSearchParams([['tab', 'settings'], ['section', 'mail'], ...(account ? [['account', account]] : []), ['dc', domainId]])}`;
    }

    /**
     * One click for several domains (Domain Connect): tick the pending domains, then approve each on the DNS
     * provider's page, one after another. The platform signs one apply URL per domain; a domain whose provider has no
     * one-click setup is named with the reason, and keeps the other ways.
     */
    function severalPart(domains) {
        const pending = domains.filter(d => d.status !== 'verified');
        if (pending.length < 2)
            return h('div', {});
        const said = h('div', {});
        const boxes = pending.map(d => h('input', { type: 'checkbox', checked: true, value: d.id, 'data-mail-several-pick': d.domain, 'aria-label': d.domain }));
        const go = button(l10n('workbench.ui.mail-one-click-several', 'Approve each at the DNS provider'), async () => {
            go.disabled = true;
            const offers = [], refused = [];
            try {
                for (const box of boxes.filter(b => b.checked)) {
                    const d = pending.find(p => p.id === box.value);
                    const r = await api(`${base}/${d.id}/domain-connect`, 'POST', { redirectUri: returnPage(d.id) });
                    (r.supported ? offers : refused).push({ domain: d.domain, url: r.url, providerName: r.providerName, reason: r.reason, replacesMx: r.replacesMx ?? [] });
                }
            }
            catch (e) {
                go.disabled = false;
                return fail(e, said);
            }
            said.replaceChildren(...refused.map(r => h('p', { class: 'st-hint', 'data-mail-one-click': 'unsupported', 'data-mail-several-refused': r.domain }, l10n('workbench.ui.mail-one-click-none-for', '{domain}: no one-click setup here: {reason}.', { domain: r.domain, reason: r.reason }))));
            if (!offers.length || !(await mxMoves(offers)))
                return void (go.disabled = false);
            const [first, ...rest] = offers;
            writeQueue(rest.map(({ domain, url, providerName }) => ({ domain, url, providerName })));
            location.assign(first.url);
        }, { class: 'primary', 'data-mail-several': '' });
        return h('div', { class: 'gr-form st-stack', 'data-mail-several-part': '', title: l10n('workbench.ui.mail-one-click-several-hint', 'Your DNS provider shows each domain\'s records on its own page: press Approve there, and the next domain\'s page opens. Cloudflare and other Domain Connect providers do this.') },
            h('span', { class: 'st-name' }, l10n('workbench.ui.mail-one-click-several-title', 'One click for several domains')),
            h('div', { class: 'st-stack' }, ...pending.map((d, i) => h('label', { class: 'st-inline' }, boxes[i], h('span', {}, d.domain)))),
            h('div', { class: 'st-inline' }, go), said);
    }

    function paintDns(zones) {
        dns.dataset.mailDns = connected ? 'connected' : 'none';
        if (zones.error)
            return dns.replaceChildren(h('p', { class: 'st-hint st-bad' }, zones.error.message), canManage ? tokenForm(zones) : null);
        if (!connected)
            return dns.replaceChildren(...(canManage ? [tokenForm(zones)] : [h('p', { class: 'st-hint' }, l10n('workbench.ui.mail-dns-none-ask', 'No DNS provider is connected. An owner or an admin of the account connects one.'))]));
        const names = (zones.zones ?? []).map(z => z.name);
        const replace = h('div', {});
        dns.replaceChildren(h('div', { class: 'st-inline' },
            h('span', { class: 'st-hint', 'data-mail-zones': names.join(' ') }, l10n('workbench.ui.mail-dns-connected', 'Cloudflare is connected. It sees {count, plural, one {# zone} other {# zones}}: {names}.', { count: names.length, names: names.join(', ') || '—' })),
            canManage ? tool('refresh', l10n('workbench.ui.mail-dns-replace', 'Connect another token'), () => replace.replaceChildren(tokenForm(zones))) : null), replace);
    }

    /** The token box: the pre-filled token page, the two permissions, a password field. The token is sent once. */
    function tokenForm(zones) {
        const input = h('input', { type: 'password', class: 'st-select st-mono', autocomplete: 'off', spellcheck: false, 'aria-label': l10n('workbench.ui.mail-cloudflare-token', 'Cloudflare API token'), placeholder: l10n('workbench.ui.mail-cloudflare-token', 'Cloudflare API token'), 'data-1p-ignore': '', 'data-lpignore': 'true' });
        const said = h('div', {});
        const connect = button(l10n('workbench.ui.mail-connect', 'Connect'), async () => {
            const token = input.value.trim();
            // The field is emptied at once: the token is never kept in the page after it is sent.
            input.value = '';
            if (!token)
                return void said.replaceChildren(h('p', { class: 'st-hint st-bad' }, l10n('workbench.ui.mail-paste-the-token', 'Paste the token first.')));
            connect.disabled = true;
            try {
                const r = await api('/sites/dns/connect', 'POST', { provider: 'cloudflare', token, ...(account ? { ownerScope: account } : {}) });
                ctx.toast?.(l10n('workbench.ui.mail-connected-label', 'Connected {label}', { label: r.connection?.label ?? l10n('workbench.ui.cloudflare', 'Cloudflare') }));
                redraw();
            }
            catch (e) {
                connect.disabled = false;
                fail(e, said);
            }
        }, { class: 'primary', 'data-mail-connect': '' });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') connect.click(); });
        return h('div', { class: 'gr-form st-stack', 'data-mail-token': '', title: l10n('workbench.ui.mail-token-steps', 'Open Cloudflare\'s token page: the link fills in the two permissions the token needs, Zone → Zone → Read and Zone → DNS → Edit, and nothing more. Under Zone Resources choose the zones of your domains, or the one Cloudflare account that holds them. Create the token, copy it, and paste it here. The platform checks it with Cloudflare and keeps it encrypted; it is not shown again.') },
            h('a', { href: zones?.tokenUrl ?? cloudflareTokenUrl(), target: '_blank', rel: 'noopener', 'data-mail-token-page': '' }, l10n('workbench.ui.mail-open-token-page', 'Open Cloudflare\'s token page')),
            h('div', { class: 'st-inline' }, input, connect), said);
    }

    function addForm() {
        const input = h('input', { class: 'st-select', placeholder: l10n('workbench.ui.example-com-example-org', 'example.com example.org'), 'aria-label': l10n('workbench.ui.mail-domains-to-add', 'Domains to add, separated by spaces, for example example.com example.org'), spellcheck: false, autocomplete: 'off', 'data-mail-add-input': '' });
        const said = h('div', {});
        const add = button(l10n('workbench.ui.mail-add-domain', 'Add domain'), async () => {
            // Several domains at once: separated by spaces or commas.
            const domains = [...new Set(input.value.toLowerCase().split(/[\s,]+/).filter(Boolean))];
            if (!domains.length)
                return;
            add.disabled = true;
            try {
                for (const domain of domains)
                    await api(base, 'POST', { domain });
                redraw();
            }
            catch (e) {
                add.disabled = false;
                fail(e, said);
            }
        }, { class: 'primary', 'data-mail-add': '' });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') add.click(); });
        return h('div', { class: 'st-stack' }, h('div', { class: 'st-inline' }, input, add), said);
    }

    function domainCard(d) {
        const said = h('div', {});
        const status = d.status === 'verified' ? l10n('workbench.ui.mail-verified', 'Verified') : d.lastCheckedAt ? l10n('workbench.ui.mail-pending', 'Pending: not all records are seen yet') : l10n('workbench.ui.mail-pending-unchecked', 'Pending: not checked yet');
        const act = async (fn, busy) => {
            busy && (busy.disabled = true);
            try {
                await fn();
                redraw();
            }
            catch (e) {
                busy && (busy.disabled = false);
                fail(e, said);
            }
        };
        const check = tool('refresh', l10n('workbench.ui.mail-check-now', 'Check now'), () => act(() => api(`${base}/${d.id}/verify`, 'POST'), check), { title: l10n('workbench.ui.mail-check-now-hint', 'Look the records up in public DNS now') });
        const remove = tool('trash', l10n('workbench.ui.mail-remove-domain', 'Remove {domain}', { domain: d.domain }), async () => {
            const ok = await confirmDialog({ title: l10n('workbench.ui.mail-remove-domain', 'Remove {domain}', { domain: d.domain }), body: l10n('workbench.ui.mail-remove-body', 'Every record the setup wrote is put back as it was, Postmark stops carrying the domain, and its mailboxes are released. Their mail stays in the Drive.'), confirmLabel: l10n('workbench.ui.mail-remove', 'Remove'), danger: true });
            if (!ok)
                return;
            await act(async () => {
                const r = await api(`${base}/${d.id}`, 'DELETE');
                reports.delete(d.id);
                ctx.toast?.(l10n('workbench.ui.mail-removed-report', '{domain} removed: {count, plural, one {# record} other {# records}} put back{skipped}', { domain: d.domain, count: r.restored ?? 0, skipped: r.skipped?.length ? l10n('workbench.ui.mail-removed-skipped', '; left as someone changed them: {list}', { list: r.skipped.join(', ') }) : '' }));
            }, remove);
        }, { 'data-mail-remove': '' });
        const seen = Object.fromEntries((d.observed ?? []).map(o => [o.slot, o]));
        const records = h('table', { class: 'st-table selectable' },
            h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.mail-record', 'Record')), h('th', {}, l10n('workbench.ui.mail-name', 'Name')), h('th', {}, l10n('workbench.ui.mail-value', 'Value')), h('th', {}, l10n('workbench.ui.mail-seen', 'In public DNS')))),
            // With the zone's DNS host known, each record is spelled the way its form wants it typed (`spelled`, same order).
            h('tbody', {}, (d.expectations ?? []).map((e, i) => { const typed = d.dnsHostLabel ? d.spelled?.[i] : null; return h('tr', { 'data-mail-record': e.slot },
                h('td', {}, `${SLOT()[e.slot] ?? e.slot} · ${e.kind}`, e.required === false ? h('div', { class: 'st-hint' }, l10n('workbench.ui.mail-optional', 'Optional')) : null),
                h('td', {}, h('code', { class: 'st-mono' }, typed ? typed.name || '@' : e.host)),
                h('td', {}, h('code', { class: 'st-mono' }, typed ? `${typed.priority !== null ? `${typed.priority} ` : ''}${typed.value}` : `${e.priority !== undefined ? `${e.priority} ` : ''}${e.value}`)),
                h('td', { 'data-mail-seen': seen[e.slot]?.state ?? 'unchecked' }, SEEN()[seen[e.slot]?.state ?? 'unchecked'] ?? seen[e.slot]?.state, seen[e.slot]?.note ? h('div', { class: 'st-hint' }, seen[e.slot].note) : null)); })));
        const where = d.dnsHostLabel ? h('p', { class: 'st-hint', 'data-mail-dns-host': d.dnsHost }, l10n('workbench.ui.mail-spelled-for', 'The zone is at {host}: the records are written the way its DNS page wants them typed.', { host: d.dnsHostLabel }), ' ', d.dnsEditorUrl ? h('a', { href: d.dnsEditorUrl, target: '_blank', rel: 'noopener' }, l10n('workbench.ui.mail-open-dns-editor', 'Open its DNS page')) : null) : null;
        const write = canManage ? writePart(d, act) : null;
        return h('div', { class: 'gr-form st-stack', 'data-mail-domain': d.domain, 'data-mail-status': d.status },
            h('div', { class: 'st-inline', role: 'toolbar' }, h('span', { class: 'st-name' }, d.domain), h('span', { class: 'st-hint', 'data-mail-status-text': '' }, status), h('span', { style: { flex: '1' } }), canManage ? check : null, canManage ? remove : null),
            records, where, write, said, mailboxesPart(d, act));
    }

    /** "write the records", its report, and the MX cutover. */
    function writePart(d, act) {
        const report = reports.get(d.id);
        const run = replaceMx => async () => {
            const r = await api(`${base}/${d.id}/publish`, 'POST', { replaceMx });
            reports.set(d.id, r.report);
        };
        const said = h('div', {});
        const oneClick = button(l10n('workbench.ui.mail-one-click', 'One-click setup'), async () => {
            oneClick.disabled = true;
            try {
                const r = await api(`${base}/${d.id}/domain-connect`, 'POST', { redirectUri: returnPage(d.id) });
                if (r.supported && await mxMoves([{ domain: d.domain, replacesMx: r.replacesMx ?? [] }]))
                    return void location.assign(r.url);
                oneClick.disabled = false;
                if (r.supported)
                    return;
                said.replaceChildren(h('p', { class: 'st-hint', 'data-mail-one-click': 'unsupported' }, l10n('workbench.ui.mail-one-click-none', 'No one-click setup here: {reason}.', { reason: r.reason })));
            }
            catch (e) {
                oneClick.disabled = false;
                fail(e, said);
            }
        }, { title: l10n('workbench.ui.mail-one-click-hint', 'Your DNS provider adds the records after you approve them on its page (Domain Connect)') });
        if (!connected)
            return h('div', { class: 'st-stack', title: l10n('workbench.ui.mail-by-hand', 'Add these records at your DNS host, then check now. Or connect a Cloudflare token above, and the platform writes them for you.') }, h('div', { class: 'st-inline' }, oneClick), said);
        const writeButton = button(l10n('workbench.ui.mail-write-records', 'Write the records'), () => act(run(false), writeButton), { class: report ? '' : 'primary', 'data-mail-write': '', title: l10n('workbench.ui.mail-write-hint', 'Through the connected DNS provider. It adds only the records above; a site\'s records and other names stay as they are.') });
        const parts = [h('div', { class: 'st-inline' }, writeButton, oneClick)];
        if (report) {
            parts.push(h('ul', { class: 'st-hint', 'data-mail-report': '' }, report.outcomes.map(o => h('li', {}, l10n('workbench.ui.value-type-name-value2', '{value}: {type} {name}{value2}', { value: ACTION()[o.action] ?? o.action, type: o.type, name: o.name, value2: o.note ? l10n('workbench.ui.note-3', ' ({note})', { note: o.note }) : '' })))));
            if (report.foreignMx?.length) {
                const move = button(l10n('workbench.ui.mail-move-here', 'Move mail here'), async () => {
                    const ok = await confirmDialog({ title: l10n('workbench.ui.mail-move-here-title', 'Move the mail of {domain} here', { domain: d.domain }), body: l10n('workbench.ui.mail-move-here-body', 'Their MX ({hosts}) is deleted and ours takes its place, so new mail comes here from now on. Mail already at the old host stays there; nothing is copied or deleted there. Make the mailboxes first, so no message finds an address missing.', { hosts: report.foreignMx.join(', ') }), confirmLabel: l10n('workbench.ui.mail-move-here', 'Move mail here') });
                    if (ok)
                        await act(run(true), move);
                }, { class: 'primary', 'data-mail-move': '' });
                parts.push(h('div', { class: 'st-inline', 'data-mail-foreign-mx': report.foreignMx.join(' '), title: l10n('workbench.ui.mail-standby', '{domain} receives its mail at {hosts} now. Our MX was written behind theirs as a standby, so nothing has moved: the domain can verify and take its mailboxes while its mail still goes there. When the mailboxes are ready, move the mail here. Old mail stays with the old provider.', { domain: d.domain, hosts: report.foreignMx.join(', ') }) },
                    move));
            }
        }
        return h('div', { class: 'st-stack' }, ...parts);
    }

    /** The domain's mailboxes: who holds each, the catch-all, its forwards; and a new one. */
    function mailboxesPart(d, act) {
        if (d.status !== 'verified')
            return h('p', { class: 'st-hint' }, l10n('workbench.ui.mail-mailboxes-after-verified', 'Mailboxes come once the domain is verified.'));
        const holder = b => b.ownerType === 'org' ? l10n('workbench.ui.mail-holder-org', 'The organisation\'s: every member reads it') : account && b.ownerType === 'user' ? l10n('workbench.ui.mail-holder-person', 'A person\'s own ({person}): only they read it', { person: b.ownerId ?? '?' }) : l10n('workbench.ui.mail-holder-you', 'Yours');
        const rows = (d.mailboxes ?? []).map(b => {
            const catchAll = d.catchAllAddressId === b.id;
            const take = button(catchAll ? l10n('workbench.ui.mail-stop-taking', 'Stop taking other mail') : l10n('workbench.ui.mail-take-all', 'Take all other mail'), () => act(() => api(`${base}/${d.id}/catch-all`, 'PUT', { addressId: catchAll ? null : b.id }), take), { 'data-mail-catch-all-toggle': '' });
            // An organisation's mailbox becomes one person's own; its mail moves to their Drive (docs/mail-domains.md § a person's own mailbox).
            const give = account && b.ownerType === 'org' && !catchAll ? tool('person', l10n('workbench.ui.mail-give', 'Give {address} to a person', { address: b.address }), async () => {
                const who = (await promptDialog({ title: l10n('workbench.ui.mail-give', 'Give {address} to a person', { address: b.address }), body: l10n('workbench.ui.mail-give-body', 'It becomes theirs alone: only they read and send from it, and its stored mail moves to their Drive. The organisation\'s forwards and shares on it are removed.'), placeholder: l10n('workbench.ui.mail-give-who', 'Their email or user id'), confirmLabel: l10n('workbench.ui.mail-give-confirm', 'Give') }))?.trim();
                if (who)
                    await act(() => api(`${base}/${d.id}/mailboxes/${b.id}/owner`, 'PUT', who.includes('@') ? { userEmail: who } : { userId: who }), give);
            }, { 'data-mail-give': '' }) : null;
            const release = tool('trash', l10n('workbench.ui.mail-release', 'Release {address}', { address: b.address }), () => act(() => api(`${base}/${d.id}/mailboxes/${b.id}`, 'DELETE'), release), { title: l10n('workbench.ui.mail-release-hint', 'Its mail stays in the Drive') });
            const to = h('input', { class: 'st-select', type: 'email', placeholder: l10n('workbench.ui.mail-forward-to', 'Forward a copy to…'), 'aria-label': l10n('workbench.ui.mail-forward-of', 'Forward {address} to', { address: b.address }), autocomplete: 'off' });
            const addForward = tool('plus', l10n('workbench.ui.mail-add-forward', 'Add the forward'), () => to.value.trim() && act(() => api(`/email/addresses/${b.id}/forwards`, 'POST', { destination: to.value.trim() }), addForward));
            to.addEventListener('keydown', e => { if (e.key === 'Enter') addForward.click(); });
            const forwards = (b.forwards ?? []).map(f => h('div', { class: 'st-inline', 'data-mail-forward': f.destination },
                h('span', { class: 'st-hint' }, l10n('workbench.ui.mail-forwards-to', 'A copy goes to {destination}', { destination: f.destination })),
                tool('x', l10n('workbench.ui.mail-remove-forward', 'Stop forwarding to {destination}', { destination: f.destination }), () => act(() => api(`/email/addresses/${b.id}/forwards/${f.id}`, 'DELETE')))));
            return h('div', { class: 'st-stack', 'data-mail-mailbox': b.address, 'data-catch-all': String(catchAll) },
                h('div', { class: 'st-inline', role: 'toolbar' }, h('code', { class: 'st-mono' }, b.address), h('span', { class: 'st-hint' }, holder(b), catchAll ? l10n('workbench.ui.mail-catch-all-note', ' · takes all other mail') : ''), h('span', { style: { flex: '1' } }), canManage ? take : null, canManage ? give : null, canManage ? release : null),
                ...forwards, canManage ? h('div', { class: 'st-inline' }, to, addForward) : null);
        });
        const local = h('input', { class: 'st-select', placeholder: l10n('workbench.ui.support', 'Support'), 'aria-label': l10n('workbench.ui.mail-mailbox-name', 'Mailbox name: the part before the @'), autocomplete: 'off', spellcheck: false });
        const person = account ? h('input', { class: 'st-select', placeholder: l10n('workbench.ui.mail-for-person', 'For a person: their email (optional)'), 'aria-label': l10n('workbench.ui.mail-for-person', 'For a person: their email (optional)'), autocomplete: 'off' }) : null;
        const create = button(l10n('workbench.ui.mail-create-mailbox', 'Create mailbox'), () => {
            const localPart = local.value.trim().toLowerCase(), who = person?.value.trim();
            if (!localPart)
                return;
            void act(() => api(`${base}/${d.id}/mailboxes`, 'POST', { localPart, ...(who ? who.includes('@') ? { userEmail: who } : { userId: who } : {}) }), create);
        }, { 'data-mail-create': '' });
        local.addEventListener('keydown', e => { if (e.key === 'Enter') create.click(); });
        return h('div', { class: 'st-stack', 'data-mail-mailboxes': '' },
            h('span', { class: 'st-name' }, l10n('workbench.ui.mail-mailboxes', 'Mailboxes')),
            ...(rows.length ? rows : [h('p', { class: 'st-hint' }, l10n('workbench.ui.mail-no-mailboxes', 'No mailbox yet. Mail to an address with no mailbox is refused, unless a mailbox takes all other mail.'))]),
            canManage ? h('div', { class: 'st-inline' }, local, h('span', { class: 'st-hint' }, `@${d.domain}`), person, create) : null);
    }
}

/** Your account, or an organisation you manage: one page of them (`ctx.accounts.list`), and the one shown. */
function accountChoice(ctx, account, pick) {
    const select = h('select', { class: 'st-select', 'aria-label': l10n('workbench.ui.mail-whose-domains', 'Whose domains'), 'data-mail-account': '' }, h('option', { value: '' }, l10n('workbench.ui.mail-your-account', 'Your account')));
    if (account)
        select.append(h('option', { value: account, selected: true }, account));
    ctx.accounts?.list?.(null).then(page => {
        // Account ids are `acct:org:<id>` and `acct:user:<id>`; the mail routes name an organisation by its id, the person as "your account".
        for (const a of page.accounts ?? []) {
            const org = /^acct:org:(.+)$/.exec(a.id)?.[1];
            if (!org)
                continue;
            const there = [...select.options].find(o => o.value === org);
            if (there)
                there.textContent = a.name ?? org;
            else
                select.append(h('option', { value: org }, a.name ?? org));
        }
        select.value = account ?? '';
    }, () => { });
    select.addEventListener('change', () => pick(select.value ? `mail/${select.value}` : 'mail'));
    return select;
}
