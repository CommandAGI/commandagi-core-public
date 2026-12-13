/**
 * Routing knowledge, opened from its file (`routing.tsx`, `.py`, `.rs`; docs/formats.md § routing knowledge; the
 * shipped one is cloud://home/user-commandagi/global/agents/routing/routing.tsx): what decides which harness and model take which work.
 * The surface reads it as a person asks about a route: each rule says what it matches (from), what it decides (to:
 * refused, or a harness or a model) and why; each prior says which harness or model is good at which region of work;
 * the prices and the measured observations follow, each with its evidence (reported or checked), its date and source.
 *
 * Every edit is written into the file's code at once as one attribute of one record (surface-kit.js codeSurface); its
 * code is "View code" in the pane's ⋯.
 */
import { h } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, addRow, none } from './surface-kit.js';

const ROUTING = /(?:^|\/)routing\.(?:[jt]sx|py|rs)$/i;
/** What a record matches on: the fields that pick the work or the route (the rest are its decision and its evidence). */
const MATCH = ['region', 'task', 'channel', 'billing', 'harness', 'model', 'config', 'uncensored', 'sensitive'];
const said = v => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? l10n('workbench.ui.routing-yes', 'Yes') : l10n('workbench.ui.routing-no', 'No')) : String(v));
const matchChips = r => h('span', { class: 'ds-chips' }, MATCH.filter(k => r[k] !== undefined).map(k => chip(`${k} ${said(r[k])}`, { title: `${k}: ${said(r[k])}` })));
const evidence = r => h('span', { class: 'ds-chips', 'data-evidence': r.evidence ?? '' },
    r.evidence ? chip(r.evidence, { tone: r.evidence === 'checked' ? 'good' : '', glyph: r.evidence === 'checked' ? 'check-mark' : 'comment' }) : null,
    r.date ? chip(r.date) : null, r.source ? chip(r.source, { glyph: 'scroll' }) : null);

function mountRouting(container, file, ctx) {
    function render(s) {
        const rules = s.list('rules'), priors = s.list('priors'), prices = s.list('prices'), observations = s.list('observations');
        const head = surfaceHead({
            glyph: 'network', title: l10n('workbench.ui.routing-title', 'Which work goes where'), data: { 'data-routing': '' },
            sub: l10n('workbench.ui.routing-sub', 'The rules, priors, prices and observations the agents\' routing reads'),
            chips: [chip(l10n('workbench.ui.routing-n-rules', '{n, plural, one {# rule} other {# rules}}', { n: rules.length }), { glyph: 'scroll' }),
                chip(l10n('workbench.ui.routing-n-priors', '{n, plural, one {# prior} other {# priors}}', { n: priors.length })),
                chip(l10n('workbench.ui.routing-n-observations', '{n, plural, one {# observation} other {# observations}}', { n: observations.length }), { glyph: 'eye' })],
        });
        const reason = (k, i, r) => field(l10n('workbench.ui.routing-reason-of', 'Why {id}', { id: r.id }), r.reason, v => s.setIn(k, i, 'reason', v), { kind: 'long', data: `${k}.${i}.reason` });
        const ruleCard = card('rules', 'scroll', l10n('workbench.ui.routing-rules', 'Rules: from, to, and why'),
            rules.length ? h('ul', { class: 'ds-list', 'data-rules': '' }, rules.map((r, i) => h('li', { class: 'ds-sub', 'data-rule': r.id },
                h('div', { class: 'ds-line' }, h('strong', { class: 'ds-grow' }, r.id), evidence(r), removeTool(r.id, () => s.remove('rules', i))),
                h('div', { class: 'ds-line ds-wrap' }, h('span', { class: 'muted' }, l10n('workbench.ui.routing-from', 'From')), matchChips(r),
                    h('span', { class: 'muted' }, l10n('workbench.ui.routing-to', 'To')),
                    r.deny ? chip(l10n('workbench.ui.routing-refused', 'Refused'), { tone: 'warn', glyph: 'x', data: { 'data-to': 'refused' } }) : chip(l10n('workbench.ui.routing-allowed', 'Allowed'), { tone: 'good', data: { 'data-to': 'allowed' } })),
                reason('rules', i, r))))
                : none(l10n('workbench.ui.routing-no-rules', 'No rule: every route is open.')));
        const priorCard = card('priors', 'telescope', l10n('workbench.ui.routing-priors', 'Priors: who is good at what'),
            priors.length ? table([l10n('workbench.ui.routing-region', 'Work'), l10n('workbench.ui.routing-goes-to', 'Goes to'), l10n('workbench.ui.routing-quality', 'Quality'), l10n('workbench.ui.routing-weight', 'Weight'), l10n('workbench.ui.routing-evidence', 'Evidence'), ''],
                priors.map((r, i) => ({ data: { 'data-prior': r.id }, cells: [r.region ?? r.task ?? '', h('code', {}, r.config ?? r.model ?? r.harness ?? ''),
                    field(l10n('workbench.ui.routing-quality-of', 'The quality of {id}', { id: r.id }), r.quality, v => s.setIn('priors', i, 'quality', v), { kind: 'number', data: `priors.${i}.quality` }),
                    r.weight ?? '', evidence(r), removeTool(r.id, () => s.remove('priors', i))] })), { 'data-priors': '' })
                : none(l10n('workbench.ui.routing-no-priors', 'No prior: routing learns from observations only.')));
        const priceCard = card('prices', 'wallet', l10n('workbench.ui.routing-prices', 'Prices'),
            prices.length ? table([l10n('workbench.ui.routing-what', 'What'), l10n('workbench.ui.routing-input', 'Input / M tokens'), l10n('workbench.ui.routing-output', 'Output / M tokens'), l10n('workbench.ui.routing-evidence', 'Evidence'), ''],
                prices.map((r, i) => ({ data: { 'data-price': r.id }, cells: [h('code', {}, r.model ?? r.config ?? r.harness ?? r.id),
                    field(l10n('workbench.ui.routing-input-of', 'The input price of {id}', { id: r.id }), r.inputPerMillion, v => s.setIn('prices', i, 'inputPerMillion', v), { kind: 'number', data: `prices.${i}.inputPerMillion` }),
                    field(l10n('workbench.ui.routing-output-of', 'The output price of {id}', { id: r.id }), r.outputPerMillion, v => s.setIn('prices', i, 'outputPerMillion', v), { kind: 'number', data: `prices.${i}.outputPerMillion` }),
                    evidence(r), removeTool(r.id, () => s.remove('prices', i))] })), { 'data-prices': '' })
                : none(l10n('workbench.ui.routing-no-prices', 'No price: the providers\' catalogs are read.')));
        const obsCard = card('observations', 'eye', l10n('workbench.ui.routing-observations', 'What was measured'),
            observations.length ? h('ul', { class: 'ds-list', 'data-observations': '' }, observations.map((r, i) => h('li', { class: 'ds-sub', 'data-observation': r.id },
                h('div', { class: 'ds-line' }, h('strong', { class: 'ds-grow' }, r.model ?? r.config ?? r.harness ?? r.id), r.task || r.region ? chip(r.task ?? r.region) : null, evidence(r), removeTool(r.id, () => s.remove('observations', i))),
                reason('observations', i, r))))
                : none(l10n('workbench.ui.routing-no-observations', 'Nothing measured yet.')),
            addRow(l10n('workbench.ui.routing-add-observation', 'Add an observation'), [[l10n('workbench.ui.routing-id', 'ID'), 'glm-judgement'], [l10n('workbench.ui.routing-model', 'Model'), 'z-ai/glm-5.3'], [l10n('workbench.ui.routing-what-happened', 'What happened'), '']],
                ([id, model, why]) => !observations.some(r => r.id === id) && s.add('observations', { id, ...(model ? { model } : {}), ...(why ? { reason: why } : {}), evidence: 'reported', date: new Date().toISOString().slice(0, 10) })));
        return [head, ruleCard, priorCard, priceCard, obsCard];
    }
    return codeSurface(container, file, ctx, { id: 'routing', render });
}

export default {
    id: 'routing', name: 'Routing', icon: 'network', extensions: [], match: path => ROUTING.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountRouting(container, file, ctx),
};
