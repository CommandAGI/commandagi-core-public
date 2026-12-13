/**
 * The web search editor (docs/search.md § surfaces): a pane like any document's. Its main surface is the declared
 * `search` operation (domain/world/web-operations.js) drawn in the page: the words, the kind of call (web, news,
 * papers, code, posts, a page, an answer …) and the call's other fields, each optional. Under it, the answer with every
 * provider named: each result says which providers returned it and at what rank; the foot says what each provider did
 * and what it cost (charged to the account's credits, billed to the account's own key, or free).
 *
 * It starts as a new, unnamed document (the palette, a new tab "editor:web-search", or the Search sheet's web row,
 * which hands it the query as its state). Saving writes a plain Markdown note: the question, the answer and the results
 * with their providers, and on its first line the call itself in a comment, so opening the note in this editor asks
 * the same thing again. It opens no other file.
 *
 * On this computer the host answers (`POST /web/search`: its keys, then the platform when signed in); on the hosted
 * site the platform does (`/platform/v1/web/search`).
 */
import { h, button, notice } from '../dom.js';
import { markdownText } from '../markdown-text.js';
import { l10n } from '../i18n.js';
import { attachTopUp, topUpOf } from '../top-up.js';
import { operationForm } from '../op-panel.js';
import { searchOperation, WEB_MESSAGES, wordsField } from '../../../domain/world/web-operations.js';
import { PROVIDERS } from '../../../domain/world/web-search.js';

let services = null;
/** configureWebSearch({ token: () => page token | null, hosted: () => boolean }) once, from the shell. */
export function configureWebSearch(s) { services = s; }

/** micro-USD as dollars a person reads: four decimals under a cent. */
export const dollars = micros => `$${(micros / 1e6).toFixed(micros > 0 && micros < 10000 ? 4 : 2)}`;

function costWords(p) {
    if (p.state === 'cached') return l10n('workbench.ui.web-cost-cached', 'From the cache, no charge');
    if (p.access === 'keyless') return l10n('workbench.ui.web-cost-free', 'Free');
    if (p.access === 'byo') return l10n('workbench.ui.web-cost-byo', 'Your key: {price} at list price', { price: dollars(p.listMicros) });
    return l10n('workbench.ui.web-cost-charged', '{price} charged to your credits', { price: dollars(p.micros) });
}
function stateWords(p) {
    return ({
        ok: l10n('workbench.ui.web-state-ok', 'Results: {count}', { count: p.results }),
        cached: l10n('workbench.ui.web-state-ok', 'Results: {count}', { count: p.results }),
        failed: l10n('workbench.ui.web-state-failed', 'Failed'),
        unknown: l10n('workbench.ui.web-state-unknown', 'Outcome unknown'),
    })[p.state] ?? p.state;
}

async function ask(body) {
    const hosted = services.hosted();
    const r = await fetch(hosted ? '/platform/v1/web/search' : '/web/search', { method: 'POST', headers: { 'content-type': 'application/json', ...(hosted ? {} : { 'x-commandagi-window': services.token() ?? '' }) }, body: JSON.stringify(body) });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok) throw attachTopUp(Object.assign(Error(answer.error ?? l10n('workbench.ui.web-http-status', 'The search failed (HTTP {status})', { status: r.status })), { code: answer.code }), answer);
    return answer;
}

function resultRow(r) {
    let host = r.url;
    try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch { /* shown as given */ }
    const when = r.published ? r.published.slice(0, 10) : null;
    return h('article', { class: 'web-result', 'data-url': r.url },
        h('a', { class: 'web-result-title', href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title || r.url),
        h('div', { class: 'web-result-meta' }, h('span', {}, host), when ? h('span', {}, when) : null,
            ...(r.sources ?? [{ provider: r.source, rank: null }]).map(s => h('span', { class: 'badge neutral web-source', title: l10n('workbench.ui.web-source-title', 'Returned by {provider}', { provider: s.provider }) }, s.rank ? `${s.provider} #${s.rank}` : s.provider))),
        r.snippet ? h('p', { class: 'web-result-snippet' }, r.snippet) : null,
        r.content && !r.snippet ? h('div', { class: 'web-result-content' }, markdownText(r.content.slice(0, 4000))) : null);
}

function providerFoot(answer) {
    return h('div', { class: 'web-providers', 'aria-label': l10n('workbench.ui.web-who-answered', 'Who answered') },
        h('div', { class: 'web-total' }, answer.via === 'platform' ? l10n('workbench.ui.web-total-platform', 'This search: {price} charged (the platform answered)', { price: dollars(answer.micros ?? 0) }) : l10n('workbench.ui.web-total', 'This search: {price} charged', { price: dollars(answer.micros ?? 0) })),
        ...(answer.providers ?? []).map(p => h('div', { class: `web-provider web-provider-${p.state}`, 'data-provider': p.provider },
            h('b', {}, p.provider), h('span', {}, stateWords(p)), h('span', { class: 'muted' }, costWords(p)), p.error ? h('small', { class: 'muted' }, p.error) : null)));
}

const MARK = /^<!-- commandagi web search: (\{.*\}) -->/;
/** The call a saved note asks again (its first line), or null. */
export function noteCall(text) {
    try { const m = MARK.exec(text); const c = m ? JSON.parse(m[1]) : null; return c && typeof c.capability === 'string' ? c : null; }
    catch { return null; }
}
/** A plain Markdown note of one answer, the call on its first line. */
export function noteOf(call, answer) {
    // i18n-ignore: the note's machine line (a comment a reader of this editor parses), not words a person reads here
    const lines = [`<!-- commandagi web search: ${JSON.stringify(call)} -->`, '', `# ${call.query ?? call.url}`, ''];
    if (answer.answer) lines.push(answer.answer.text, '', ...(answer.answer.citations ?? []).map((c, i) => `${i + 1}. [${c.title || c.url}](${c.url})`), '');
    for (const r of answer.results) lines.push(`- [${r.title || r.url}](${r.url}) — ${(r.sources ?? [{ provider: r.source }]).map(s => s.rank ? `${s.provider} #${s.rank}` : s.provider).join(', ')}${r.published ? `, ${r.published.slice(0, 10)}` : ''}`, ...(r.snippet ? [`  ${r.snippet}`] : []));
    // i18n-ignore: a record in the saved file of what each provider did and cost, not shown in the shell
    lines.push('', ...(answer.providers ?? []).map(p => `<!-- ${p.provider}: ${p.state}, ${p.access}, ${p.micros} micro-USD charged, ${p.listMicros} at list price${p.error ? `, ${p.error}` : ''} -->`));
    return lines.join('\n') + '\n';
}

export default {
    id: 'web-search', name: 'Web search', settings: { app: 'web' }, extensions: [], match: () => false, untitled: '.md', icon: 'search', capabilities: { edit: true },
    mount(container, file, ctx) {
        const saved = file.bytes.byteLength ? new TextDecoder().decode(file.bytes) : '';
        const from = noteCall(saved), state = ctx.state ?? {};
        // The pane's state is { kind, text, options, run }: the kind of call, its words (a query or a page) and its other fields.
        const kind = state.kind ?? from?.capability ?? 'search';
        const initial = { ...(from ?? {}), ...(state.options ?? {}), capability: kind, ...(state.text !== undefined ? { [wordsField(kind)]: state.text } : {}) };
        const st = { call: null, answer: null, busy: false };
        let alive = true;
        const body = h('div', { class: 'stack web-body' });
        const save = button(l10n('workbench.ui.web-save-note', 'Save as note'), () => void saveNote(), { class: 'web-save', disabled: true, title: l10n('workbench.ui.web-save-note-title', 'A Markdown note of this answer; opening it here asks again') });
        const root = h('div', { class: 'detail-body stack web-search' }, h('div', { class: 'web-bar' }, save), body);
        container.append(root);
        const keep = call => { const { capability, query, url, ...options } = call; ctx.onState?.({ ...(ctx.state ?? {}), kind: capability, text: call[wordsField(capability)] ?? '', options, run: false }); };
        const saveNote = async () => {
            try { await ctx.save(new TextEncoder().encode(noteOf(st.call, st.answer)), { type: 'text/markdown' }); }
            catch (e) { ctx.toast?.(e.message, true, topUpOf(e)); }
        };
        function draw() {
            save.disabled = !st.answer || st.busy;
            const parts = [], a = st.answer;
            if (st.busy) parts.push(notice(l10n('workbench.ui.web-searching', 'Searching…'), 'muted'));
            else if (a) {
                if (a.answer) parts.push(h('section', { class: 'web-answer' }, markdownText(a.answer.text), h('ol', { class: 'web-citations' }, (a.answer.citations ?? []).map(c => h('li', {}, h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.title || c.url))))));
                parts.push(a.results.length ? h('div', { class: 'web-results' }, a.results.map(resultRow)) : notice(l10n('workbench.ui.web-no-results', 'No results.')));
                parts.push(providerFoot(a));
            }
            else if (saved) parts.push(h('pre', { class: 'web-result-content web-note' }, saved));
            else parts.push(notice(l10n('workbench.ui.web-empty', 'Providers with a key in this computer\'s environment, free providers and, signed in, the platform\'s providers answer. web.providers in settings.json sets the order.')));
            body.replaceChildren(...parts);
        }
        const op = {
            /** One call to the route. A refusal is thrown: the form says it, and the answer before it is gone. */
            async ask(call) {
                keep(call);
                st.busy = true; st.answer = null; draw();
                try { return await ask(call); }
                finally { st.busy = false; if (alive) draw(); }
            },
        };
        draw();
        void operationForm(searchOperation, op, {
            messages: WEB_MESSAGES, applyLabel: l10n('workbench.ui.web-go', 'Search'), initial,
            pick: { provider: { options: () => PROVIDERS.map(p => ({ value: p.id, label: p.name })) } },
            onDone({ call, answer }) { st.call = call; st.answer = answer; if (alive) draw(); },
        }).then(form => {
            if (!alive) return;
            root.prepend(form.element);
            if (ctx.focused) queueMicrotask(() => { if (alive && !root.contains(document.activeElement)) form.focusFirst(); });
            // The Search sheet's web row opens this editor with a query to ask at once.
            if (state.run) form.element.querySelector('[data-apply]')?.click();
        });
        return () => { alive = false; };
    },
};
