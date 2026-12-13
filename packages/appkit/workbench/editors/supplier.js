/**
 * One supplier, opened from its file (`<name>.supplier.tsx`, `.py`, `.rs`; docs/formats.md § logistics, a supplier):
 * who it is and where it ships from, its lead time, the carriers it ships by, its terms (each way to buy through it,
 * with its review and buying days and its fees), its contacts, the parts it sells with their price lists, and the
 * logistics plans that route through it. Every edit is written into the supplier's code at once as the smallest edit
 * (surface-kit.js codeSurface); its code is "View code" in the pane's ⋯.
 *
 * A supplier file holds no catalog: a design's offers name their supplier by ref (`supplier="suppliers/jlcpcb…"`), and
 * a plan's `<route supplier>` does the same (docs/formats.md § logistics). So the parts and the plans are read from the
 * designs (`.3d.tsx`) and plans (`.logistics.tsx`) in the supplier's folder and in each folder above it, each run as
 * code, and kept when a ref names this file. A price is the offer's own, with its date and source ("example terms, not
 * a quote" stays said); none is a quote this surface made.
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, chip, card, field, flag, table, removeTool, addRow, fileLink, none, foldersUp, refFrom, runFile } from './surface-kit.js';

const SUPPLIER = codeFile('\\.supplier', 'i');
const DESIGN = codeFile('\\.3d', 'i'), PLAN = codeFile('\\.logistics', 'i');
const daysOf = d => l10n('workbench.ui.supplier-days', '{days, plural, one {# day} other {# days}}', { days: Number(d) });
const range = (lo, hi) => (lo === undefined ? null : hi !== undefined && hi !== lo ? `${lo}–${daysOf(hi)}` : daysOf(lo));
const money = (amount, currency) => `${Number(amount)} ${currency ?? ''}`.trim();

/**
 * Every offer in a declared design that names `supplierPath`: walk the document, and at each list of `suppliers` take
 * the offers whose `supplier` ref (from the design's folder) is this file. → [{ part, description, offer }].
 */
export function offersOf(designDoc, designPath, supplierPath) {
    const out = [], seen = new Set();
    const walk = (node, name) => {
        if (!node || typeof node !== 'object')
            return;
        if (Array.isArray(node))
            return node.forEach(x => walk(x, name));
        const here = [node.name, node.label, node.attrs?.name].find(x => typeof x === 'string') ?? name;
        if (Array.isArray(node.suppliers))
            for (const offer of node.suppliers) {
                if (!offer || refFrom(designPath, offer.supplier) !== supplierPath)
                    continue;
                const part = node.partNumber ?? node.mpn ?? here ?? '?';
                const key = `${part}\u0000${offer.sku ?? ''}\u0000${offer.name ?? ''}`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                out.push({ part, description: node.description ?? here ?? null, offer });
            }
        // A run's source map repeats each literal (`meta.source`): the offers are read once, from the values.
        for (const [k, v] of Object.entries(node))
            if (v && typeof v === 'object' && k !== 'meta')
                walk(v, here);
    };
    walk(designDoc ?? null, null);
    return out;
}

function mountSupplier(container, file, ctx) {
    // What names this supplier: the parts its designs buy from it, and the plans that route through it. null: reading.
    let sold = null, plans = null;

    async function findUses(s) {
        const designs = [], planFiles = [];
        for (const d of foldersUp(s.path, 4)) {
            const entries = await ctx.source?.list?.(d).catch(() => []) ?? [];
            for (const e of entries.filter(x => x.kind !== 'directory')) {
                const at = d ? `${d}/${e.name}` : e.name;
                if (DESIGN.test(e.name))
                    designs.push(at);
                else if (PLAN.test(e.name))
                    planFiles.push(at);
            }
        }
        const found = [];
        // A design's run is its graph (no ontology document): its bodies' and items' `engineering` hold the offers.
        for (const p of designs.slice(0, 40)) {
            const out = await runFile(ctx.source, p);
            if (out)
                for (const o of offersOf(out.graph ?? out.document, p, s.path))
                    found.push({ ...o, design: p });
        }
        sold = found;
        s.draw();
        const using = [];
        for (const p of planFiles.slice(0, 40)) {
            const out = await s.declared(p);
            const routes = out?.format === 'logistics' ? (out.document.routes ?? []).filter(r => refFrom(p, r.supplier) === s.path) : [];
            if (routes.length)
                using.push({ path: p, plan: out.document, routes });
        }
        plans = using;
        s.draw();
    }

    function render(s) {
        const d = s.doc, list = s.list;
        const where = d.location ? [d.location.name, d.location.country].filter(Boolean).join(', ') : null;
        const head = surfaceHead({
            glyph: 'store', title: d.name || s.path.split('/').pop().replace(/\.supplier\.[a-z]+$/i, ''), data: { 'data-supplier-name': '' },
            sub: where,
            chips: [
                d.leadTimeDays !== undefined ? chip(l10n('workbench.ui.supplier-ships-in', 'Dispatches in {days}', { days: daysOf(d.leadTimeDays) }), { glyph: 'history' }) : null,
                list('ships').length ? chip(l10n('workbench.ui.supplier-n-carriers', '{count, plural, one {# carrier} other {# carriers}}', { count: list('ships').length }), { glyph: 'path' }) : null,
                sold ? chip(l10n('workbench.ui.supplier-n-parts', '{count, plural, one {# part} other {# parts}}', { count: sold.length }), { glyph: 'tag' }) : null,
            ],
            tools: [d.url ? h('a', { class: 'tool', href: d.url, target: '_blank', rel: 'noreferrer', title: d.url, 'aria-label': l10n('workbench.ui.supplier-open-site', 'Open its site'), 'data-icon': 'external' }, icon('external')) : null],
        });

        const about = card('about', 'store', l10n('workbench.ui.supplier-section-about', 'The supplier'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.supplier-name', 'Name'), d.name, v => v && s.set('name', v), { data: 'name' }),
                field(l10n('workbench.ui.supplier-url', 'Site'), d.url, v => s.set('url', v), { data: 'url' }),
                field(l10n('workbench.ui.supplier-lead-time', 'Days to dispatch, when an offer says none'), d.leadTimeDays, v => s.set('leadTimeDays', v), { kind: 'number', data: 'leadTimeDays' })),
            field(l10n('workbench.ui.supplier-note', 'Note'), d.note, v => s.set('note', v), { kind: 'long', data: 'note' }),
            d.location ? h('p', { class: 'ds-line', 'data-location': d.location.name }, icon('globe', 12), l10n('workbench.ui.supplier-ships-from', 'Ships from {place} ({lat}, {lon})', { place: where, lat: d.location.lat, lon: d.location.lon })) : none(l10n('workbench.ui.supplier-no-location', 'The file names no place it ships from: a plan\'s route then starts nowhere.')));

        const shipping = card('ships', 'path', l10n('workbench.ui.supplier-section-ships', 'How it ships'),
            list('ships').length ? table([l10n('workbench.ui.supplier-carrier', 'Carrier'), l10n('workbench.ui.supplier-service', 'Service'), l10n('workbench.ui.supplier-transit', 'Days in transit'), ''],
                list('ships').map((x, i) => ({ data: { 'data-ships': `${x.carrier}:${x.service ?? ''}` }, cells: [x.carrier, x.service ?? '',
                    field(l10n('workbench.ui.supplier-transit-of', 'Days in transit by {carrier}', { carrier: [x.carrier, x.service].filter(Boolean).join(' ') }), x.transitDays, v => s.setIn('ships', i, 'transitDays', v), { kind: 'number', data: `ships.${i}.transitDays` }),
                    removeTool([x.carrier, x.service].filter(Boolean).join(' '), () => s.remove('ships', i))] })))
                : none(l10n('workbench.ui.supplier-no-ships', 'No carrier yet.')),
            addRow(l10n('workbench.ui.supplier-add-carrier', 'Add a carrier'), [[l10n('workbench.ui.supplier-carrier', 'Carrier'), 'DHL'], [l10n('workbench.ui.supplier-service', 'Service'), l10n('workbench.ui.express-worldwide', 'Express Worldwide')], [l10n('workbench.ui.supplier-transit', 'Days in transit'), '5']],
                ([carrier, service, transit]) => s.add('ships', { carrier, ...(service ? { service } : {}), ...(Number.isFinite(Number(transit)) && transit ? { transitDays: Number(transit) } : {}) })));

        const terms = card('terms', 'receipt', l10n('workbench.ui.supplier-section-terms', 'Terms: ways to buy through it'),
            list('services').length ? list('services').map((x, i) => h('div', { class: 'ds-sub', 'data-service': x.id },
                h('div', { class: 'tp-row' }, h('strong', {}, x.name ?? x.id),
                    x.reviewDays !== undefined ? chip(l10n('workbench.ui.supplier-review', 'Review {days}', { days: range(x.reviewDays, x.reviewDaysHigh) })) : null,
                    x.leadTimeDays !== undefined ? chip(l10n('workbench.ui.supplier-buying', 'Buying {days}', { days: range(x.leadTimeDays, x.leadTimeDaysHigh) })) : null,
                    flag(l10n('workbench.ui.supplier-business-days', 'Business days only'), x.businessDays, v => s.setIn('services', i, 'businessDays', v), { data: `services.${i}.businessDays` }),
                    removeTool(x.name ?? x.id, () => s.remove('services', i))),
                (x.fees ?? []).length ? h('ul', { class: 'ds-list' }, x.fees.map(f => h('li', { 'data-fee': `${f.per}:${f.amount}` }, money(f.amount, f.currency), ' ',
                    f.per === 'order' ? l10n('workbench.ui.supplier-per-order', 'An order') : f.per === 'line' ? l10n('workbench.ui.supplier-per-line', 'A line (a part type)') : f.each ? l10n('workbench.ui.supplier-per-each', 'Each {n} units', { n: f.each }) : l10n('workbench.ui.supplier-per-unit', 'A unit'),
                    f.note ? h('span', { class: 'muted' }, ` · ${f.note}`) : null))) : null,
                x.note ? h('p', { class: 'muted' }, x.note) : null))
                : none(l10n('workbench.ui.supplier-no-services', 'No terms beyond its offers: every part is bought at its offer\'s price.')));

        const contacts = card('contacts', 'person', l10n('workbench.ui.supplier-section-contacts', 'Contacts'),
            list('contacts').length ? h('ul', { class: 'ds-list' }, list('contacts').map((c, i) => h('li', { 'data-contact': c.email ?? c.phone ?? c.name ?? String(i) },
                c.role ? chip(c.role) : null, c.name ? h('span', {}, c.name) : null,
                c.email ? h('a', { href: `mailto:${c.email}` }, c.email) : null, c.phone ? h('span', {}, c.phone) : null,
                removeTool(c.email ?? c.name ?? c.role ?? '', () => s.remove('contacts', i))))) : none(l10n('workbench.ui.supplier-no-contacts', 'No contact yet.')),
            addRow(l10n('workbench.ui.supplier-add-contact', 'Add a contact'), [[l10n('workbench.ui.supplier-contact-email', 'Email'), 'sales@example.com'], [l10n('workbench.ui.supplier-contact-role', 'Role'), 'sales']],
                ([email, role]) => s.add('contacts', { email, ...(role ? { role } : {}) })));

        const parts = card('parts', 'tag', l10n('workbench.ui.supplier-section-parts', 'Parts it sells, and their prices'),
            sold === null ? none(l10n('workbench.ui.supplier-finding-parts', 'Reading the designs near this file…'))
                : sold.length ? table([l10n('workbench.ui.supplier-part', 'Part'), l10n('workbench.ui.supplier-sku', 'Its number'), l10n('workbench.ui.supplier-prices', 'Price list'), l10n('workbench.ui.supplier-offer-lead', 'Lead time'), l10n('workbench.ui.supplier-offer-source', 'From'), l10n('workbench.ui.supplier-design', 'Design')],
                    sold.map(p => ({ data: { 'data-part': p.part }, cells: [
                        h('span', { title: p.description ?? '' }, p.part),
                        p.offer.sku ?? '',
                        h('span', { 'data-prices': '' }, (p.offer.priceBreaks ?? []).map(b => l10n('workbench.ui.supplier-price-break', '{qty}+ at {price}', { qty: b.quantity, price: money(b.unitPrice, p.offer.currency) })).join(' · ') || '—', p.offer.moq ? h('span', { class: 'muted' }, ` · ${l10n('workbench.ui.supplier-moq', 'At least {n}', { n: p.offer.moq })}`) : null),
                        p.offer.leadTimeDays !== undefined ? daysOf(p.offer.leadTimeDays) : '',
                        h('span', { class: 'muted' }, [p.offer.source, p.offer.date].filter(Boolean).join(', ')),
                        fileLink(s, p.design),
                    ] })))
                    : none(l10n('workbench.ui.supplier-no-parts', 'No design near this file buys from it: an offer names it with supplier="<this file>".')));

        const routes = card('plans', 'path', l10n('workbench.ui.supplier-section-plans', 'Logistics plans that use it'),
            plans === null ? none(l10n('workbench.ui.supplier-finding-plans', 'Reading the plans near this file…'))
                : plans.length ? h('ul', { class: 'ds-list', 'data-plans': '' }, plans.map(p => h('li', { 'data-plan': p.path },
                    fileLink(s, p.path, p.plan.name ?? null),
                    h('span', { class: 'muted' }, p.routes.flatMap(r => (r.legs ?? []).map(l => [l.carrier, l.service].filter(Boolean).join(' '))).join(' → ')))))
                    : none(l10n('workbench.ui.supplier-no-plans', 'No logistics plan near this file routes through it.')));

        return [head, about, parts, terms, shipping, routes, contacts];
    }

    return codeSurface(container, file, ctx, { id: 'supplier', render, ready: findUses });
}

export default {
    id: 'supplier', name: 'Supplier', icon: 'store', extensions: [], match: path => SUPPLIER.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountSupplier(container, file, ctx),
};
