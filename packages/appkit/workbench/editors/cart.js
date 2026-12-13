/**
 * A buyer's cart of one seller, opened from its file (`Carts/<seller account id>.cart.tsx`, `.py`, `.rs`; docs/formats.md
 * § a cart in code): the seller, and each line with its quantity. A cart names no price: the checkout prices it from
 * the seller's product files.
 *
 * Every edit is written into the file's code at once as one attribute (surface-kit.js codeSurface); its code is "View
 * code" in the pane's ⋯.
 */
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, card, field, table, removeTool, none } from './surface-kit.js';

const CART = codeFile('\\.cart', 'i');

function mountCart(container, file, ctx) {
    function render(s) {
        const d = s.doc, items = s.list('items'), offers = s.list('offers');
        // A quantity is a whole number from 1 to 999; 0 or less takes the line out of the cart.
        const setQty = (list, i, v) => {
            if (Number.isSafeInteger(v) && v <= 0) s.remove(list, i);
            else if (Number.isSafeInteger(v) && v <= 999) s.setIn(list, i, 'qty', v);
            else s.draw();
        };
        const head = surfaceHead({ glyph: 'store', title: l10n('workbench.ui.cart-title', 'Cart of {seller}', { seller: d.seller || '?' }), data: { 'data-cart-seller': d.seller ?? '' },
            sub: l10n('workbench.ui.cart-no-price', 'A cart names no price: the checkout prices each line from the seller\'s products.') });
        const line = (list, key, x, i) => ({
            data: { [`data-${list === 'items' ? 'item' : 'offer'}`]: x[key] },
            cells: [x[key], field(l10n('workbench.ui.cart-qty-of', 'How many of {what}', { what: x[key] }), x.qty, v => setQty(list, i, v), { kind: 'number', data: `${list}.${i}.qty` }),
                removeTool(x[key], () => s.remove(list, i))],
        });
        const cols = what => [what, l10n('workbench.ui.cart-qty', 'How many'), ''];
        const goods = card('items', 'tag', l10n('workbench.ui.cart-items', 'Goods'),
            items.length ? table(cols(l10n('workbench.ui.cart-sku', 'SKU')), items.map((x, i) => line('items', 'sku', x, i)), { 'data-items': '' })
                : none(l10n('workbench.ui.cart-empty', 'Nothing in this cart.')));
        const other = offers.length
            ? card('offers', 'receipt', l10n('workbench.ui.cart-offers', 'Other offers'), table(cols(l10n('workbench.ui.cart-listing', 'Listing')), offers.map((x, i) => line('offers', 'listing', x, i)), { 'data-offers': '' }))
            : null;
        return [head, goods, other];
    }
    return codeSurface(container, file, ctx, { id: 'cart', render });
}

export default {
    id: 'cart', name: 'Cart', icon: 'store', extensions: [], match: path => CART.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountCart(container, file, ctx),
};
