/**
 * A product a seller sells, opened from its file (`<name>.product.tsx`, `.py`, `.rs`; docs/formats.md § a product in
 * code): its name, kind and status; each variant with its price, its stock (none stated: made to order), its options,
 * its pre-order deposit (and the balance left) or the file it sells; and its discount codes. The file is the product:
 * the platform's goods door writes it and indexes what it says.
 *
 * Every edit is written into the file's code at once as one attribute (surface-kit.js codeSurface); its code is "View
 * code" in the pane's ⋯.
 */
import { h, tool } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { STRIPE_TAX_CODES, taxCodeTypeOfKind } from '../../../domain/world/stripe-tax-codes.js';
import { codeSurface, surfaceHead, chip, card, field, choice, table, removeTool, none } from './surface-kit.js';

const PRODUCT = codeFile('\\.product', 'i');
const dollars = cents => (Number.isFinite(cents) ? (cents / 100).toFixed(2) : '');
/** What a deposit takes now of a price, in cents (the platform's rule: a percent rounds to the cent). */
const depositCents = (d, price) => (d?.cents ?? (d?.percent ? Math.round((price * d.percent) / 100) : 0));
const STATUSES = () => [['draft', l10n('workbench.ui.product-status-draft', 'Draft')], ['active', l10n('workbench.ui.product-status-active', 'On sale')], ['archived', l10n('workbench.ui.product-status-archived', 'Archived')]];
const KINDS = () => ({ physical: l10n('workbench.ui.product-kind-physical', 'Shipped'), digital: l10n('workbench.ui.product-kind-digital', 'Downloaded') });
/** Stripe's tax codes of the kind's category, led by the empty choice: the kind's own code (docs/api-worker.md § a product's tax code). */
const TAX_CODES = kind => [['', l10n('workbench.ui.product-tax-code-default', 'The kind\'s general code')],
    ...STRIPE_TAX_CODES.filter(c => c.type === taxCodeTypeOfKind(kind === 'digital' ? 'digital' : 'physical')).map(c => [c.code, `${c.name} (${c.code})`])];
const day = iso => (typeof iso === 'string' ? iso.slice(0, 10) : '');

/** A discount in words: what it takes off, and when and how often it can be used. */
function discountWords(x) {
    const off = x.percent !== undefined
        ? l10n('workbench.ui.product-discount-percent', '{percent}% off', { percent: x.percent })
        : l10n('workbench.ui.product-discount-amount', '${amount} off', { amount: dollars(x.amountCents) });
    const window = x.startsAt && x.endsAt ? l10n('workbench.ui.product-discount-between', 'From {from} to {to}', { from: day(x.startsAt), to: day(x.endsAt) })
        : x.startsAt ? l10n('workbench.ui.product-discount-from', 'From {from}', { from: day(x.startsAt) })
            : x.endsAt ? l10n('workbench.ui.product-discount-until', 'Until {to}', { to: day(x.endsAt) })
                : l10n('workbench.ui.product-discount-always', 'No end date');
    const uses = Number.isFinite(x.usageLimit) ? l10n('workbench.ui.product-discount-uses', 'Up to {n} uses', { n: x.usageLimit }) : l10n('workbench.ui.product-discount-unlimited', 'No use limit');
    return { off, window, uses };
}

/** A comma separated list as the file keeps it; none when it is empty. */
const listOf = v => { const list = String(v ?? '').split(',').map(x => x.trim()).filter(Boolean); return list.length ? list : undefined; };

function mountProduct(container, file, ctx) {
    function render(s) {
        const d = s.doc, variants = s.list('variants'), discounts = s.list('discounts');
        const setPrice = (i, v) => {
            const cents = Math.round(Number(v) * 100);
            if (Number.isSafeInteger(cents) && cents >= 50)
                s.write({ ...d, variants: variants.map((x, j) => (j === i ? { ...x, priceCents: cents } : x)) });
            else
                s.draw();
        };
        // No stock stated means the product is made to order; a stated stock is a whole count, never negative.
        const setStock = (i, v) => {
            if (v === '' || (Number.isSafeInteger(v) && v >= 0))
                s.setIn('variants', i, 'stock', v === '' ? undefined : v);
            else
                s.draw();
        };
        const addDiscount = () => {
            const taken = new Set(discounts.map(x => x.code));
            let n = discounts.length + 1;
            while (taken.has(`CODE${n}`))
                n++;
            s.add('discounts', { code: `CODE${n}`, percent: 10 });
        };
        const head = surfaceHead({
            glyph: 'store', title: d.name ?? s.path.split('/').pop().replace(PRODUCT, ''), data: { 'data-product-name': '' },
            sub: d.subtitle ?? null,
            chips: [d.kind ? chip(KINDS()[d.kind] ?? d.kind, { glyph: d.kind === 'digital' ? 'download' : 'box', data: { 'data-kind': d.kind } }) : null,
                variants.some(v => v.deposit) ? chip(l10n('workbench.ui.product-preorder', 'Pre-order'), { tone: 'warn', glyph: 'history' }) : null],
        });
        const about = card('about', 'store', l10n('workbench.ui.product-about', 'The product'),
            field(l10n('workbench.ui.product-name', 'Name'), d.name, v => v && s.set('name', v), { data: 'name' }),
            h('div', { class: 'tp-row' }, choice(l10n('workbench.ui.product-status', 'Status'), d.status ?? 'draft', STATUSES(), v => s.set('status', v === 'draft' && d.status === undefined ? undefined : v), { data: 'status' })),
            h('div', { class: 'tp-row' }, choice(l10n('workbench.ui.product-tax-code', 'Tax code'), d.taxCode ?? '', TAX_CODES(d.kind),
                v => s.set('taxCode', v === '' ? undefined : v), { data: 'taxCode' })),
            // What kind of product it is (docs/formats.md § classification): product codes and free tags, comma separated.
            field(l10n('workbench.ui.product-codes', 'Codes (unspsc:43232100, comma separated)'), (d.codes ?? []).join(', '), v => s.set('codes', listOf(v)), { data: 'codes' }),
            field(l10n('workbench.ui.product-tags', 'Tags (comma separated)'), (d.tags ?? []).join(', '), v => s.set('tags', listOf(v)), { data: 'tags' }),
            field(l10n('workbench.ui.product-description','Description'), d.description, v => s.set('description', v), { kind: 'long', data: 'description' }));
        const cols = [l10n('workbench.ui.product-sku', 'SKU'), l10n('workbench.ui.product-variant', 'Variant'), l10n('workbench.ui.product-price', 'Price (USD)'),
            l10n('workbench.ui.product-stock', 'In stock'),
            d.kind === 'digital' ? l10n('workbench.ui.product-file', 'File sold') : l10n('workbench.ui.product-deposit', 'Deposit now, balance later')];
        const rows = variants.map((v, i) => {
            const now = depositCents(v.deposit, v.priceCents);
            const last = d.kind === 'digital'
                ? h('button', { type: 'button', class: 'link', 'data-file': v.file ?? '', onclick: () => s.open(v.file) }, v.file ?? '')
                : v.deposit
                    ? h('span', { 'data-deposit': String(now), 'data-balance': String(v.priceCents - now) },
                        l10n('workbench.ui.product-deposit-split', '{now} now, {later} when ready', { now: dollars(now), later: dollars(v.priceCents - now) }))
                    : h('span', { class: 'muted' }, l10n('workbench.ui.product-paid-whole', 'Paid in full'));
            const options = Object.entries(v.options ?? {});
            const named = h('div', { class: 'ds-names' }, v.name,
                options.length ? h('div', { class: 'ds-chips', 'data-options': '' }, options.map(([k, x]) => chip(`${k}: ${x}`, { data: { 'data-option': k } }))) : null);
            const stock = field(l10n('workbench.ui.product-stock-of', 'The stock of {sku}', { sku: v.sku }), v.stock, x => setStock(i, x),
                { kind: 'number', data: `variants.${i}.stock`, placeholder: l10n('workbench.ui.product-made-to-order', 'Made to order') });
            return { data: { 'data-variant': v.sku }, cells: [v.sku, named, field(l10n('workbench.ui.product-price-of', 'The price of {sku}', { sku: v.sku }), dollars(v.priceCents), x => setPrice(i, x), { kind: 'number', data: `variants.${i}.priceCents` }), stock, last] };
        });
        const sold = card('variants', 'tag', l10n('workbench.ui.product-variants', 'What it sells'),
            variants.length ? table(cols, rows, { 'data-variants': '' }) : none(l10n('workbench.ui.product-no-variants', 'No variant yet: the goods door refuses a product that sells nothing.')));
        const codes = card('discounts', 'receipt', l10n('workbench.ui.product-discounts', 'Discounts'),
            discounts.length
                ? table([l10n('workbench.ui.product-discount-code', 'Code'), l10n('workbench.ui.product-discount-off', 'Takes off'), l10n('workbench.ui.product-discount-window', 'When'), l10n('workbench.ui.product-discount-limit', 'Uses'), ''],
                    discounts.map((x, i) => {
                        const w = discountWords(x);
                        return { data: { 'data-discount': x.code }, cells: [x.code, w.off, w.window, w.uses, removeTool(x.code, () => s.remove('discounts', i))] };
                    }), { 'data-discounts': '' })
                : none(l10n('workbench.ui.product-no-discounts', 'No discount code.')),
            h('div', { class: 'toolbar' }, tool('plus', l10n('workbench.ui.product-add-discount', 'Add a discount code'), addDiscount, { 'data-add-discount': '' })));
        return [head, about, sold, codes];
    }
    return codeSurface(container, file, ctx, { id: 'product', render });
}

export default {
    id: 'product', name: 'Product', icon: 'store', extensions: [], match: path => PRODUCT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountProduct(container, file, ctx),
};
