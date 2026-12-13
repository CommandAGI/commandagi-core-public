/**
 * One manufactured unit, opened from its file (`<name>.instance.tsx`, `.py`, `.rs`; docs/formats.md § a contract record
 * and a product instance in code): its serial, the product it is of, who holds it now, and its provenance chain, oldest
 * first (manufacture, certificates, imports, sales, services, tests, its end), each event with its author, its contract
 * and whether it is signed.
 *
 * The chain is read-only here. Each event is signed by its author over a form that includes the hash of the event
 * before it (packages/domain/core/src/product-instance.ts), so an event is never changed or removed (declared.ts
 * `signedRefusal` refuses it), and a new event is appended by the instance ledger, which signs it. What a signature
 * does not cover may be edited, one attribute at a time: the unit's `model` and the `release` it was built from.
 * Whether the chain holds (each link the hash of the event before, each signature its author's under a published key,
 * a sale only by the unit's holder) is the platform's verdict, `POST /verify/instance`, which runs the core's
 * `verifyInstanceChain` for anyone, with no account. A page that cannot reach it says unknown, never "valid".
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, chip, card, field, fileLink, none, unknown, foldersUp, refFrom } from './surface-kit.js';

const INSTANCE = codeFile('\\.instance', 'i'), CONTRACT = codeFile('\\.contract', 'i');
const GLYPH = { manufacture: 'box', certify: 'checks', import: 'globe', transfer: 'arrow-right', service: 'gear', test: 'flask', decommission: 'x', attest: 'scroll' };
const day = ms => (Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : String(ms ?? ''));

/** What each problem of the platform's verdict (product-instance.ts `ChainProblem`) says, in words. */
const problemWords = p => ({
    empty: l10n('workbench.ui.instance-p-empty', 'The chain has no event'),
    bad_genesis: l10n('workbench.ui.instance-p-genesis', 'Event {seq} starts the chain, and it is not a manufacture', p),
    seq_gap: l10n('workbench.ui.instance-p-gap', 'Event {seq} is out of order: the chain has a gap', p),
    broken_link: l10n('workbench.ui.instance-p-link', 'Event {seq} does not link to the event before it', p),
    unsigned: l10n('workbench.ui.instance-p-unsigned', 'Event {seq} is not signed', p),
    bad_signature: l10n('workbench.ui.instance-p-signature', 'The signature of event {seq} does not verify', p),
    transfer_not_by_owner: l10n('workbench.ui.instance-p-not-holder', 'Event {seq} is a sale by {actual}, who did not hold the unit ({expected} did)', p),
    transfer_without_recipient: l10n('workbench.ui.instance-p-no-recipient', 'The transfer at event {seq} names nobody who received the unit', p),
    attest_without_case: l10n('workbench.ui.instance-p-attest', 'Event {seq} is a panel\'s link with no case', p),
    test_without_results: l10n('workbench.ui.instance-p-test', 'Event {seq} is a test with no results stream or proof', p),
    after_decommission: l10n('workbench.ui.instance-p-after-end', 'Event {seq} is after the unit was decommissioned', p),
})[p.code] ?? p.code;

/**
 * The platform's verdict on the chain (`POST /verify/instance`, anonymous: it reads only the published keys the
 * signatures name), or null when this page cannot reach it.
 */
async function verdictOf(doc) {
    try {
        const body = { serial: doc.serial, productId: doc.productId, ...(doc.model ? { model: doc.model } : {}), ...(doc.release ? { release: doc.release } : {}), events: doc.events ?? [] };
        const r = await fetch('/platform/v1/verify/instance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const j = r.ok ? await r.json().catch(() => null) : null;
        return j && typeof j.valid === 'boolean' && Array.isArray(j.problems) ? j : null;
    }
    catch {
        return null;
    }
}

function mountInstance(container, file, ctx) {
    // The contracts near it, by their id (an event's `contractRef` names one), and the platform's verdict on the chain
    // (null: none; `checked` once it was asked). The verdict is asked again only when the events change.
    let contracts = null, verdict = null, checked = false, asked = null;

    async function check(s) {
        const events = JSON.stringify(s.list('events'));
        if (events === asked)
            return;
        asked = events;
        verdict = await verdictOf(s.doc);
        checked = true;
        s.draw();
    }

    async function findContracts(s) {
        const found = {};
        for (const d of foldersUp(s.path, 3)) {
            for (const folder of [d, d ? `${d}/Contracts` : 'Contracts']) {
                const entries = await ctx.source?.list?.(folder).catch(() => []) ?? [];
                for (const e of entries.filter(x => x.kind !== 'directory' && CONTRACT.test(x.name)).slice(0, 40)) {
                    const at = folder ? `${folder}/${e.name}` : e.name;
                    const out = await s.declared(at);
                    if (out?.format === 'contract' && out.document.id && !found[out.document.id])
                        found[out.document.id] = { path: at, title: out.document.terms?.title ?? null };
                }
            }
        }
        contracts = found;
        s.draw();
        await check(s);
    }

    function render(s) {
        const d = s.doc, events = s.list('events'), problems = verdict?.problems ?? [];
        const head = surfaceHead({
            glyph: 'tag', title: d.serial ?? s.path.split('/').pop(), data: { 'data-instance-serial': '' },
            sub: [d.model, l10n('workbench.ui.instance-of-product', 'A unit of {product}', { product: d.productId ?? '?' })].filter(Boolean).join(' · '),
            chips: [
                verdict?.owner ? chip(l10n('workbench.ui.instance-held-by', 'Held by {who}', { who: verdict.owner }), { glyph: 'person', data: { 'data-holder': verdict.owner } }) : null,
                chip(l10n('workbench.ui.instance-n-events', '{count, plural, one {# event} other {# events}}', { count: events.length }), { glyph: 'history' }),
                verdict?.decommissioned ? chip(l10n('workbench.ui.instance-ended', 'Decommissioned'), { glyph: 'x', tone: 'warn' }) : null,
                verdict ? chip(verdict.valid ? l10n('workbench.ui.instance-chain-holds', 'Chain verifies') : l10n('workbench.ui.instance-n-problems', '{count, plural, one {# problem} other {# problems}}', { count: problems.length }),
                    { glyph: verdict.valid ? 'check-mark' : 'info', tone: verdict.valid ? 'good' : 'warn' }) : null,
            ],
        });

        const about = card('about', 'tag', l10n('workbench.ui.instance-section-about', 'The unit'),
            h('dl', { class: 'ds-facts' },
                h('dt', {}, l10n('workbench.ui.instance-serial', 'Serial')), h('dd', {}, h('code', {}, d.serial ?? '')),
                h('dt', {}, l10n('workbench.ui.instance-product', 'Product')), h('dd', {}, h('code', {}, d.productId ?? ''))),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.instance-model', 'Model'), d.model, v => s.set('model', v), { data: 'model', placeholder: l10n('workbench.ui.instance-model-hint', 'The maker\'s model name') }),
                field(l10n('workbench.ui.instance-release', 'Built from the release'), d.release, v => s.set('release', v), { data: 'release', placeholder: 'releases/1.0.release.tsx' })),
            refFrom(s.path, d.release) ? h('p', { class: 'ds-line' }, icon('scroll', 12), fileLink(s, refFrom(s.path, d.release))) : null,
            h('p', { class: 'muted' }, l10n('workbench.ui.instance-signed-why', 'Its events are signed and chained: they are not edited here. The instance ledger appends a new event and signs it; the serial is the unit\'s identity.')));

        const chain = card('chain', 'history', l10n('workbench.ui.instance-section-chain', 'Its history'),
            events.length ? h('ol', { class: 'ds-list', 'data-chain': '' }, events.map(e => h('li', { class: 'ds-row', 'data-event': e.seq, 'data-kind': e.kind },
                h('span', { class: 'ds-avatar', title: e.kind }, icon(GLYPH[e.kind] ?? 'dot', 14)),
                h('div', { class: 'ds-grow' },
                    h('div', { class: 'ds-line' }, h('strong', {}, e.kind), h('span', { class: 'muted' }, day(e.at)),
                        e.sig ? chip(l10n('workbench.ui.instance-signed', 'Signed'), { glyph: 'pen', title: l10n('workbench.ui.instance-signed-by', 'Signed by {by}; it verifies only under {by}\'s published key', { by: e.by }) })
                            : chip(l10n('workbench.ui.instance-not-signed', 'Not signed'), { tone: 'warn' })),
                    h('div', { class: 'muted', 'data-who': '' },
                        e.kind === 'transfer' && e.to ? l10n('workbench.ui.instance-transfer', '{by} to {to}', { by: e.by, to: e.to }) : l10n('workbench.ui.instance-by', 'By {by}', { by: e.by })),
                    e.contractRef ? h('div', { class: 'ds-line', 'data-contract': e.contractRef },
                        contracts?.[e.contractRef] ? fileLink(s, contracts[e.contractRef].path, contracts[e.contractRef].title) : h('code', {}, e.contractRef)) : null,
                    e.attestationRef ? h('div', { class: 'ds-line' }, icon('scroll', 12), l10n('workbench.ui.instance-attested', 'Written by a panel under case {ref}', { ref: e.attestationRef })) : null,
                    e.data && typeof e.data === 'object' ? h('dl', { class: 'ds-facts' }, Object.entries(e.data).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, typeof v === 'object' ? JSON.stringify(v) : String(v))])) : null))))
                : none(l10n('workbench.ui.instance-no-events', 'No event yet: a unit\'s chain starts with its manufacture.')));

        const why = l10n('workbench.ui.instance-verdict-unknown', 'The platform checks each link and each signature under its author\'s published key (POST /verify/instance); this page could not reach it.');
        const checks = card('checks', 'checks', l10n('workbench.ui.instance-section-checks', 'Does the chain hold?'),
            !checked ? none(l10n('workbench.ui.instance-verifying', 'Asking the platform to verify the chain…'))
                : !verdict ? h('p', { class: 'ds-line', 'data-verdict': 'unknown' }, unknown(why), h('span', { class: 'muted' }, why))
                    : problems.length ? h('ul', { class: 'ds-list', 'data-verdict': 'invalid' }, problems.map(p => h('li', { 'data-problem': p.code }, icon('info', 12), problemWords(p))))
                        : h('p', { class: 'ds-line', 'data-verdict': 'valid' }, icon('check-mark', 12), verdict.custodial?.length
                            ? l10n('workbench.ui.instance-valid-custodial', 'Every link and signature verifies. {who} signed under a key the platform holds: the order is proven, not that they consented.', { who: verdict.custodial.join(', ') })
                            : l10n('workbench.ui.instance-valid', 'Every link and signature verifies, each under its author\'s own key.')));

        return [head, about, chain, checks];
    }

    return codeSurface(container, file, ctx, { id: 'instance', render, ready: findContracts });
}

export default {
    id: 'instance', name: 'Product instance', icon: 'tag', extensions: [], match: path => INSTANCE.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountInstance(container, file, ctx),
};
