/**
 * What replacing a product would cost, opened from its file (`<name>.replacement.tsx`, `.py`, `.rs`; docs/scouts.md §
 * replacement; docs/formats.md § a scout): the product and its vendor, what replaces what (the decision: build, buy,
 * integrate or skip) and why, and each layer of the product's capabilities with what we have of each, how much it is
 * needed and the effort it would take. The gap is counted by need: a must that is not built is the cost, and a running
 * cost or labour nobody measured is left out (the file says unstated; so does the surface).
 *
 * Every edit is written into the file's code at once as one attribute (surface-kit.js codeSurface); its code is "View
 * code" in the pane's ⋯. It sits beside the scout's surface (editors/scout.js): a scout measures models, a replacement
 * a product.
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, chip, card, field, choice, table, none, without } from './surface-kit.js';

const REPLACEMENT = codeFile('\\.replacement', 'i');
const NEEDS = ['must', 'should', 'later'], HAVES = ['built', 'partial', 'none'], EFFORTS = ['S', 'M', 'L', 'XL'];
const CHOICES = () => [['build', l10n('workbench.ui.replacement-build', 'Build it')], ['buy', l10n('workbench.ui.replacement-buy', 'Buy it')], ['integrate', l10n('workbench.ui.replacement-integrate', 'Integrate with it')], ['skip', l10n('workbench.ui.replacement-skip', 'Skip it')]];

function mountReplacement(container, file, ctx) {
    function render(s) {
        const d = s.doc, layers = s.list('layers'), caps = layers.flatMap(l => l.capabilities ?? []);
        const setCap = (li, ci, k, v) => s.write({ ...d, layers: layers.map((l, i) => (i !== li ? l : { ...l, capabilities: l.capabilities.map((c, j) => (j === ci ? without(c, k, v) : c)) })) });
        const gap = NEEDS.map(n => ({ need: n, all: caps.filter(c => c.need === n), open: caps.filter(c => c.need === n && c.have !== 'built') }));
        const efforts = EFFORTS.map(e => [e, caps.filter(c => c.need === 'must' && c.have !== 'built' && c.effort === e).length]).filter(([, n]) => n);
        const unsized = caps.filter(c => c.need === 'must' && c.have !== 'built' && !c.effort).length;
        const head = surfaceHead({
            glyph: 'replace', title: d.product ?? s.path.split('/').pop().replace(REPLACEMENT, ''), data: { 'data-replacement-product': '' },
            sub: d.vendor ? l10n('workbench.ui.replacement-sub', 'What replacing {product} of {vendor} would cost', { product: d.product ?? '', vendor: d.vendor }) : null,
            chips: [d.asOf ? chip(l10n('workbench.ui.replacement-as-of', 'Read on {date}', { date: d.asOf }), { glyph: 'history' }) : null, d.by ? chip(d.by, { glyph: 'bot' }) : null,
                d.decision?.choice ? chip(CHOICES().find(([v]) => v === d.decision.choice)?.[1] ?? d.decision.choice, { tone: 'good', glyph: 'check-mark' }) : null],
            tools: [d.url ? h('a', { class: 'tool', href: d.url, target: '_blank', rel: 'noreferrer', title: d.url, 'aria-label': l10n('workbench.ui.replacement-open-site', 'Open the product\'s site'), 'data-icon': 'external' }, icon('external')) : null],
        });
        const decision = card('decision', 'check-mark', l10n('workbench.ui.replacement-decision', 'What replaces it, and why'),
            d.decision ? [
                h('div', { class: 'tp-row' }, choice(l10n('workbench.ui.replacement-choice', 'We'), d.decision.choice, CHOICES(), v => s.write({ ...d, decision: { ...d.decision, choice: v } }), { data: 'decision.choice' })),
                field(l10n('workbench.ui.replacement-because', 'Because'), d.decision.because, v => v && s.write({ ...d, decision: { ...d.decision, because: v } }), { kind: 'long', data: 'decision.because' }),
            ] : none(l10n('workbench.ui.replacement-undecided', 'Not decided yet.')),
            d.differentiation?.text ? h('p', { class: 'muted', 'data-differentiation': '' }, d.differentiation.text) : null);
        const cost = card('gap', 'chart', l10n('workbench.ui.replacement-gap', 'What we would have to make'),
            table([l10n('workbench.ui.replacement-need', 'Need'), l10n('workbench.ui.replacement-capabilities', 'Capabilities'), l10n('workbench.ui.replacement-not-built', 'Not built')],
                gap.map(g => ({ data: { 'data-need': g.need, 'data-open': String(g.open.length) }, cells: [g.need, String(g.all.length), String(g.open.length)] }))),
            h('p', { class: 'ds-line', 'data-efforts': efforts.map(([e, n]) => `${e}:${n}`).join(',') },
                l10n('workbench.ui.replacement-must-effort', 'The musts not built:'), ' ', efforts.length ? efforts.map(([e, n]) => chip(`${n} × ${e}`)) : chip(l10n('workbench.ui.replacement-none-open', 'None'), { tone: 'good' }),
                unsized ? chip(l10n('workbench.ui.replacement-unsized', '{n} not sized', { n: unsized }), { tone: 'warn', title: l10n('workbench.ui.replacement-unsized-why', 'Its effort was not stated: it is not counted') }) : null));
        const parts = layers.map((l, li) => card(`layer-${li}`, 'layers', l.title ?? l.kind,
            h('p', { class: 'muted' }, chip(l.kind ?? '')),
            table([l10n('workbench.ui.replacement-capability', 'Capability'), l10n('workbench.ui.replacement-need', 'Need'), l10n('workbench.ui.replacement-have', 'We have'), l10n('workbench.ui.replacement-effort', 'Effort'), l10n('workbench.ui.replacement-evidence', 'Evidence')],
                (l.capabilities ?? []).map((c, ci) => ({ data: { 'data-capability': c.id, 'data-have': c.have },
                    cells: [h('span', { title: [c.note, c.ref].filter(Boolean).join('\n') }, c.title, c.ref ? h('span', { class: 'muted' }, ` · ${c.ref}`) : null),
                        choice(l10n('workbench.ui.replacement-need-of', 'How much {id} is needed', { id: c.id }), c.need, NEEDS.map(x => [x, x]), v => setCap(li, ci, 'need', v), { data: `layers.${li}.${c.id}.need` }),
                        choice(l10n('workbench.ui.replacement-have-of', 'What we have of {id}', { id: c.id }), c.have, HAVES.map(x => [x, x]), v => setCap(li, ci, 'have', v), { data: `layers.${li}.${c.id}.have` }),
                        choice(l10n('workbench.ui.replacement-effort-of', 'The effort of {id}', { id: c.id }), c.effort ?? '', [['', l10n('workbench.ui.replacement-unstated', 'Unstated')], ...EFFORTS.map(x => [x, x])], v => setCap(li, ci, 'effort', v || undefined), { data: `layers.${li}.${c.id}.effort` }),
                        h('span', { class: 'ds-chips' }, (c.evidence ?? []).map(e => chip(e.claim, { title: e.source, tone: e.claim === 'checked' ? 'good' : '' })))] })),
                { 'data-layer': l.title ?? l.kind })));
        return [head, decision, cost, ...parts];
    }
    return codeSurface(container, file, ctx, { id: 'replacement', render });
}

export default {
    id: 'replacement', name: 'Replacement', icon: 'replace', extensions: [], match: path => REPLACEMENT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountReplacement(container, file, ctx),
};
