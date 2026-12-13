/**
 * A storefront, opened from its file (`<name>.storefront.tsx`, `.py`, `.rs`; docs/formats.md § a storefront in code): the
 * store's profile. Its head is a banner with the store's mark across its lower edge, its name, who answers for it, and
 * chips (its venue, its offers' tags): a chip's press lists the holder's stores that share it, from the platform's
 * index of storefronts, a page at a time. Under it, the
 * store in a few facts, with the rest (who completes a purchase and how long its price holds, its mirrored listings)
 * in parts a person opens; and its offers, as a gallery of cards or as a list. The card in focus shows the offer's
 * facts and, for a mirrored listing, what the platform holds of it now: its last read with its time, and a real quote
 * where CommandAGI buys from the store as its agent (storefront-platform.js). One read, for the card in focus only.
 *
 * A person reads the profile first. The sliders tool turns configuring on: the facts become fields, the offers a list
 * with a field per attribute, a trash tool per row and a row that adds one. Every edit is written into the file's code
 * at once as one attribute (surface-kit.js codeSurface); its code is "View code" in the pane's ⋯.
 */
import { h, tool } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { openMenu } from '../menu.js';
import { shownName } from '../file-names.js';
import { bannerColour, bannerPicture, bannerType } from '../picture.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { csvRows } from '../../../domain/world/sources/text.js';
import { OWN_VENUE, RELISTED_HOLD } from '../../../domain/world/storefront.js';
import { addressIn } from './plan-shared.js';
import { focusReader, holderOf, itemPath, observed, quoted, storesPath } from './storefront-platform.js';
import { codeSurface, surfaceHead, chip, card, cardTools, more, facts, field, choice, table, removeTool, addRow, fileLink, none, unknown, refFrom } from './surface-kit.js';

const STOREFRONT = codeFile('\\.storefront', 'i');
/** How many mirrored listings the gallery shows, and how much of their file it reads for them. */
const LISTINGS_SHOWN = 24, LISTINGS_BYTES = 512 * 1024;
const dec = new TextDecoder();
const windowToken = () => globalThis.document?.querySelector('meta[name="commandagi-window"]')?.content ?? '';

/** The platform door (`/platform/v1`) → the answer's JSON; throws with the status when the worker refuses. */
async function platform(method, path, body) {
    const r = await fetch(`/platform/v1${path}`, { method, cache: 'no-store', headers: { ...(windowToken() ? { 'x-commandagi-window': windowToken() } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = await r.json().catch(() => null);
    if (!r.ok)
        throw Object.assign(Error(json?.detail ?? json?.error ?? l10n('workbench.ui.http-status', 'HTTP {status}', { status: r.status })), { status: r.status, answer: json });
    return json;
}
/** A time the platform read something, as this person's clock writes it. */
const timeOf = ms => (Number.isFinite(ms) ? new Date(ms).toLocaleString() : null);

/** The first mirrored listings of a store's `listings.csv` (docs/stores.md § the columns), as the gallery's cards. */
function listingsOf(bytes) {
    const whole = bytes.byteLength <= LISTINGS_BYTES, text = dec.decode(whole ? bytes : bytes.slice(0, LISTINGS_BYTES));
    // A file cut at a byte count ends inside a row: that row is left out.
    const rows = csvRows(whole ? text : text.slice(0, text.lastIndexOf('\n') + 1)), cols = rows[0] ?? [], at = k => cols.indexOf(k);
    const items = rows.slice(1).filter(r => r.length > 1).map(r => { const v = k => (at(k) < 0 ? '' : String(r[at(k)] ?? '').trim()); return { id: v('id'), title: v('title') || v('id'), url: v('url'), price: v('price'), currency: v('currency'), quantity: v('quantity'), manufacturer: v('manufacturer'), mpn: v('mpn'), condition: v('condition'), via: v('via'), observed: v('observed_at') }; });
    return { items: items.slice(0, LISTINGS_SHOWN), more: !whole || items.length > LISTINGS_SHOWN, count: whole ? items.length : null };
}

function mountStorefront(container, file, ctx) {
    // What the person chose while the file is open: reading or configuring, how the offers are shown, the card in
    // focus, the parts they opened. `listings`: null while the mirrored listings are read, false when there are none.
    // `banner`: the picture the file names for its banner, as the page read it (`url`), or that it could not (`failed`).
    const ui = { configure: false, offers: 'gallery', focus: 0, open: new Set(), listings: null, stores: new Map(), banner: { ref: null, url: null, failed: false } };

    /** The banner's picture as a URL of this page, read once per ref; null while it is read and when it cannot be. */
    function bannerUrl(s, ref) {
        if (ui.banner.ref === ref)
            return ui.banner.url;
        if (ui.banner.url)
            URL.revokeObjectURL(ui.banner.url);
        const mine = ui.banner = { ref, url: null, failed: false };
        if (!ref)
            return null;
        const at = refFrom(file?.path, ref), type = bannerType(ref);
        const bytes = !type ? null : at ? s.ctx.source?.read?.(at).then(f => f?.bytes ?? null) : s.ctx.services?.readAddress?.(ref);
        void Promise.resolve(bytes).catch(() => null).then(b => {
            if (ui.banner !== mine || s.stopped)
                return;
            if (b)
                mine.url = URL.createObjectURL(new Blob([b], { type }));
            else
                mine.failed = true;
            s.draw();
        });
        return null;
    }

    /** The browser's colour picker, writing the banner as a colour. */
    function colourInput(colour, onChange) {
        const el = h('input', { type: 'color', class: 'ds-colour', 'aria-label': l10n('workbench.ui.banner-colour', 'Banner colour'), title: l10n('workbench.ui.banner-colour', 'Banner colour'), 'data-banner-colour': '', value: colour?.length === 7 ? colour : '#1f6feb' });
        el.addEventListener('change', () => onChange(el.value));
        return el;
    }

    /** The file's address, and the account whose Drive holds it (null for a file in no cloud home). */
    const addressOfFile = s => addressIn(s.ctx, s.path) ?? (/^cloud:\/\//.test(String(file?.path ?? '')) ? file.path : null);
    // One read for the offer in focus (storefront-platform.js): none while the focus moves along the cards.
    const reader = focusReader();

    /**
     * A chip's press: the stores of this file's holder with that venue or tag, from the platform's index of
     * storefronts, a page at a time (`GET /me/files/storefronts`). Each row opens its store; the last row reads the
     * next page. The platform gives only the stores this person may see.
     */
    function storesMenu(anchor, s, head, by, empty) {
        const address = addressOfFile(s), holder = holderOf(address), key = JSON.stringify(by);
        let open = false;
        const show = rows => { openMenu(anchor, rows, { class: 'ds-stores-menu', onClose: () => { open = false; } }); open = true; };
        if (!holder)
            return show([{ head }, { note: l10n('workbench.ui.storefront-stores-cloud-only', 'The platform lists the stores of an account. This file is in no account\'s Drive, so there is no list for it.') }]);
        const got = ui.stores.get(key) ?? { rows: [], next: null, read: false };
        ui.stores.set(key, got);
        const openStore = x => {
            if (x.address === address)
                return;
            const root = s.ctx.source?.id ? `${s.ctx.source.id}/` : null;
            s.open(root && x.address.startsWith(root) ? x.address.slice(root.length) : x.address);
        };
        const draw = () => show([{ head },
            ...got.rows.map(x => ({ icon: 'store', label: x.title || shownName(x.name), detail: x.address === address ? l10n('workbench.ui.storefront-this-store', 'This store') : x.public ? '' : l10n('workbench.ui.storefront-private', 'Private'), data: { store: x.address }, run: () => openStore(x) })),
            !got.rows.some(x => x.address !== address) && !got.next ? { note: empty } : null,
            got.next ? { icon: 'chevron-down', label: l10n('workbench.ui.storefront-more-stores', 'More stores'), data: { storesMore: '' }, run: () => { show([{ head }, { note: l10n('workbench.ui.storefront-reading-stores', 'Reading the stores…') }]); void page(); } } : null]);
        const page = () => platform('GET', storesPath({ holder, ...by, after: got.next })).then(answer => {
            got.rows.push(...(answer?.rows ?? []).filter(x => !got.rows.some(y => y.address === x.address)));
            got.next = answer?.next ?? null;
            got.read = true;
            if (open && !s.stopped)
                draw();
        }, e => { if (open) show([{ head }, { note: e.status === 401 ? l10n('workbench.ui.storefront-stores-sign-in', 'Sign in to list the stores.') : String(e?.message ?? e) }]); });
        if (got.read)
            return draw();
        show([{ head }, { note: l10n('workbench.ui.storefront-reading-stores', 'Reading the stores…') }]);
        void page();
    }

    /**
     * The live part of the card in focus. A mirrored listing: what the platform last read of the item, each figure
     * with its time, and, where CommandAGI buys from the store as its agent, the seller's price now from a real quote.
     * A declared offer has no source the platform can ask without a person's request (a ride needs its two places):
     * it shows what the file states and says so. Nothing here is asked for a card that is not in focus.
     */
    function liveInto(el, s, x) {
        const say = (...rows) => el.replaceChildren(...rows.flat().filter(Boolean));
        const line = (text, tone = '') => h('p', { class: `ds-live-line ${tone}`.trim() }, text);
        const address = addressOfFile(s);
        if (!x.item || !holderOf(address)) {
            reader.stop();
            return say(line(x.item ? l10n('workbench.ui.storefront-live-no-account', 'Last read {at}. The platform holds figures for a store in an account\'s Drive.', { at: x.readAt || l10n('workbench.ui.surface-unknown', 'Unknown') })
                : l10n('workbench.ui.storefront-live-file', 'What the file states. No source gives this offer a live figure.')));
        }
        el.dataset.live = 'reading';
        say(line(l10n('workbench.ui.storefront-live-reading', 'Reading what the platform holds…')));
        reader.focus(x.item, async () => {
            const seen = observed(await platform('GET', itemPath(address, x.item)));
            // A real quote only where the store's checkout is CommandAGI's (`agent`): the route says so.
            const live = seen.quote ? quoted(await platform('POST', seen.quote, { sku: x.item, ...(x.mpn ? { mpn: x.mpn } : {}), ...(x.manufacturer ? { manufacturer: x.manufacturer } : {}), qty: 1 }).catch(e => e.answer ?? null)) : null;
            return { seen, live, at: Date.now() };
        }, got => {
            if (!el.isConnected)
                return;
            if (!got) {
                el.dataset.live = 'none';
                return say(line(l10n('workbench.ui.storefront-live-unreached', 'The platform did not answer. Last read {at}.', { at: x.readAt || l10n('workbench.ui.surface-unknown', 'Unknown') })));
            }
            const words = { price: l10n('workbench.ui.storefront-price', 'Price'), stock: l10n('workbench.ui.storefront-in-stock', 'In stock'), lead: l10n('workbench.ui.storefront-lead-days', 'Lead time, days'),
                unit: l10n('workbench.ui.storefront-live-unit', 'The seller\'s price now'), held: l10n('workbench.ui.storefront-live-held', 'With price protection') };
            const fresh = { fresh: l10n('workbench.ui.storefront-fresh', 'Current'), stale: l10n('workbench.ui.storefront-stale', 'Stale: a new read is queued'), unknown: l10n('workbench.ui.storefront-freshness-unknown', 'Age not known') }[got.seen.freshness];
            el.dataset.live = got.live ? 'quote' : got.seen.figures.length ? 'observed' : 'none';
            say(got.live ? [h('p', { class: 'ds-live-head good', 'data-live-quote': '' }, icon('zap', 11), l10n('workbench.ui.storefront-live-quote', 'Live quote, {at}', { at: timeOf(got.at) })),
                facts(got.live.map(f => [words[f.kind], f.value]))] : null,
                got.seen.figures.length ? [h('p', { class: 'ds-live-head', 'data-live-observed': '' }, l10n('workbench.ui.storefront-live-observed', 'Last read by the platform ({fresh})', { fresh })),
                    facts(got.seen.figures.map(f => [words[f.kind], [f.value, timeOf(f.at) ? h('small', { class: 'muted' }, ` ${timeOf(f.at)}`) : null]]))] : null,
                !got.live && !got.seen.figures.length ? line(l10n('workbench.ui.storefront-live-nothing', 'The platform has read nothing of this item yet. Last read into the file {at}.', { at: x.readAt || l10n('workbench.ui.surface-unknown', 'Unknown') })) : null);
        });
    }

    /** The offers as a row of cards in perspective: the card in focus faces the person and shows its facts. */
    function gallery(s, items) {
        ui.focus = Math.max(0, Math.min(ui.focus, items.length - 1));
        const cards = items.map((x, i) => {
            const el = h('div', { class: 'ds-offer', role: 'option', tabindex: '-1', 'data-offer': x.name, ...(x.data ?? {}) },
                h('span', { class: 'ds-offer-kind' }, icon(x.glyph, 14), x.kind ?? ''),
                h('strong', { class: 'ds-offer-name', title: x.name }, x.name),
                h('span', { class: 'ds-offer-price' }, x.price ?? unknown(l10n('workbench.ui.storefront-no-price-why', 'The file states no price for this offer.')), x.unit ? h('small', {}, l10n('workbench.ui.storefront-per-unit', 'Per {unit}', { unit: x.unit })) : null),
                h('div', { class: 'ds-offer-facts', 'data-offer-facts': '' }, facts(x.facts), h('div', { class: 'ds-live', 'data-live': '' }), x.link ?? null));
            el.addEventListener('click', ev => { if (!ev.target.closest('a, button')) focus(i, true); });
            return el;
        });
        const strip = h('div', { class: 'ds-gallery', role: 'listbox', tabindex: '0', 'aria-label': l10n('workbench.ui.storefront-offers', 'Offers'), 'data-offers-gallery': '' }, cards);
        function focus(i, move = false) {
            ui.focus = Math.max(0, Math.min(i, cards.length - 1));
            cards.forEach((el, j) => {
                const far = Math.abs(j - ui.focus);
                el.setAttribute('aria-selected', String(far === 0));
                el.style.setProperty('--side', String(Math.sign(j - ui.focus)));
                el.style.setProperty('--far', String(Math.min(far, 6)));
            });
            if (move)
                cards[ui.focus]?.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: 'smooth' });
            const live = cards[ui.focus]?.querySelector('.ds-live');
            if (live && items[ui.focus])
                liveInto(live, s, items[ui.focus]);
        }
        strip.addEventListener('keydown', ev => {
            const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
            if (!step)
                return;
            ev.preventDefault();
            focus(ui.focus + step, true);
        });
        focus(ui.focus);
        return strip;
    }

    function render(s) {
        const d = s.doc, offers = s.list('offers'), relisted = d.venue !== OWN_VENUE, holder = holderOf(addressOfFile(s));
        const checkout = d.checkout ?? 'seller', byAgent = relisted && checkout === 'agent', hold = d.hold ?? RELISTED_HOLD;
        const checkouts = [['agent', l10n('workbench.ui.storefront-checkout-agent', 'We buy for the person')], ['seller', l10n('workbench.ui.storefront-checkout-seller', 'The seller\'s own checkout')]];
        const kinds = [['good', l10n('workbench.ui.storefront-kind-good', 'Good')], ['service', l10n('workbench.ui.storefront-kind-service', 'Service')]];
        const kindWord = k => kinds.find(([v]) => v === k)?.[1] ?? k ?? '';
        const tags = [...new Set(offers.flatMap(x => x.tags ?? []))].slice(0, 8);
        const configure = tool('sliders', ui.configure ? l10n('workbench.ui.storefront-configure-done', 'Done configuring') : l10n('workbench.ui.storefront-configure', 'Configure this store'),
            () => { ui.configure = !ui.configure; s.draw(); }, { 'data-configure': '', 'aria-pressed': String(ui.configure), title: l10n('workbench.ui.storefront-configure-what', 'Edit the store\'s facts and its offers. Each edit is written into the file at once.') });
        const head = surfaceHead({
            glyph: 'store', title: d.name || '?', data: { 'data-storefront': d.venue ?? '' }, banner: `${d.venue ?? ''} ${d.name ?? ''}`, bannerColour: bannerColour(d.banner), bannerUrl: bannerUrl(s, bannerPicture(d.banner)),
            sub: relisted
                ? l10n('workbench.ui.storefront-relisted', '{seller} sells on {venue}; {holder} relists it as its booking agent and answers for this listing.', { seller: d.seller || '?', venue: d.venue || '?', holder: holder ?? l10n('workbench.ui.storefront-this-account', 'This account') })
                : l10n('workbench.ui.storefront-own', '{holder} sells these offers itself and answers for this listing.', { holder: holder ?? l10n('workbench.ui.storefront-this-account', 'This account') }),
            chips: [
                chip(d.venue || '?', { glyph: 'store', data: { 'data-venue': d.venue ?? '' }, title: l10n('workbench.ui.storefront-venue-chip', 'The venue this store is on. Press to list the stores on {venue}.', { venue: d.venue || '?' }),
                    onClick: el => storesMenu(el, s, l10n('workbench.ui.storefront-stores-on', 'Stores on {venue}', { venue: d.venue || '?' }), { venue: d.venue }, l10n('workbench.ui.storefront-no-other-venue', 'No other store of this account is on {venue}.', { venue: d.venue || '?' })) }),
                ...tags.map(t => chip(t, { glyph: 'tag', data: { 'data-tag': t }, title: l10n('workbench.ui.storefront-tag-chip', 'A tag of this store\'s offers. Press to list the stores with the tag {tag}.', { tag: t }),
                    onClick: el => storesMenu(el, s, l10n('workbench.ui.storefront-stores-tagged', 'Stores with the tag {tag}', { tag: t }), { tag: t }, l10n('workbench.ui.storefront-no-other-tag', 'No other store of this account has the tag {tag}.', { tag: t })) }))],
            tools: [configure],
        });

        // The store: a few facts first; the rest in parts a person opens.
        const page = d.url ? h('a', { class: 'ds-link', href: d.url, target: '_blank', rel: 'noreferrer', 'data-store-page': '' }, d.url.replace(/^https:\/\//, '').replace(/\/$/, '')) : null;
        const checkoutWords = checkouts.find(([v]) => v === checkout)?.[1] ?? checkout;
        const holdField = byAgent ? field(l10n('workbench.ui.storefront-hold', 'Price holds at the confirmation page for'), d.hold, v => s.set('hold', v || undefined), { data: 'hold', placeholder: RELISTED_HOLD }) : null;
        const checkoutNote = byAgent ? none(l10n('workbench.ui.storefront-price-protection', 'Price protection is its own line at the confirmation: it keeps the seller\'s price for the hold.'))
            : relisted ? none(l10n('workbench.ui.storefront-seller-checkout', 'A buyer pays at {seller}\'s own checkout. A price here is the last one seen and nothing holds it.', { seller: d.seller || '?' })) : null;
        const buying = relisted ? more('checkout', l10n('workbench.ui.storefront-more-checkout', 'Checkout and price'), ui.open,
            ui.configure
                ? [choice(l10n('workbench.ui.storefront-checkout', 'Who completes a purchase'), checkout, checkouts, v => s.set('checkout', v), { data: 'checkout' }), holdField]
                : facts([[l10n('workbench.ui.storefront-checkout', 'Who completes a purchase'), checkoutWords], byAgent ? [l10n('workbench.ui.storefront-hold', 'Price holds at the confirmation page for'), hold] : null], { 'data-checkout': checkout }),
            checkoutNote) : null;
        const mirrored = d.mirror?.listings ? more('mirror', l10n('workbench.ui.storefront-mirror', 'Mirrored listings'), ui.open,
            none(l10n('workbench.ui.storefront-mirror-what', 'A script reads this store\'s listings into a file. The offers below are its rows.')),
            h('div', { class: 'ds-line ds-wrap' }, fileLink(s, refFrom(file?.path, d.mirror.listings) ?? d.mirror.listings),
                d.mirror.read ? fileLink(s, refFrom(file?.path, d.mirror.read) ?? d.mirror.read) : null)) : null;
        const record = d.sellerRecord || d.sellerId || d.source ? more('seller', l10n('workbench.ui.storefront-more-seller', 'The seller\'s record'), ui.open,
            facts([[l10n('workbench.ui.storefront-seller-id', 'ID at the venue'), d.sellerId], [l10n('workbench.ui.storefront-source', 'Read from'), d.source],
                [l10n('workbench.ui.storefront-seller-record', 'Record'), d.sellerRecord ? fileLink(s, refFrom(file?.path, d.sellerRecord) ?? d.sellerRecord) : null]])) : null;
        const store = card('store', 'store', l10n('workbench.ui.storefront-store', 'Store'),
            ui.configure
                ? [field(l10n('workbench.ui.storefront-name', 'Name'), d.name, v => (v ? s.set('name', v) : s.draw()), { data: 'name' }),
                    field(l10n('workbench.ui.storefront-seller', 'Seller'), d.seller, v => (v ? s.set('seller', v) : s.draw()), { data: 'seller' }),
                    field(l10n('workbench.ui.storefront-url', 'Store page'), d.url, v => s.set('url', v || undefined), { data: 'url', placeholder: 'https://' }),
                    // The banner: a picture's ref or a colour, one attribute. Empty, its colour comes from the store's name.
                    h('div', { class: 'ds-line' },
                        field(l10n('workbench.ui.storefront-banner', 'Banner (a picture\'s ref from this file, or a colour such as #1f6feb)'), d.banner, v => s.set('banner', v || undefined), { data: 'banner', placeholder: 'brand/banner.png' }),
                        colourInput(bannerColour(d.banner), v => s.set('banner', v))),
                    ui.banner.failed ? none(l10n('workbench.ui.storefront-banner-unread', 'The banner\'s picture could not be read ({ref}), so the banner keeps the colour of the store\'s name. A picture is a .png, .jpg, .webp, .avif or .svg file.', { ref: ui.banner.ref })) : null]
                : facts([[l10n('workbench.ui.storefront-seller', 'Seller'), d.seller || '?'], [l10n('workbench.ui.storefront-url', 'Store page'), page],
                    [l10n('workbench.ui.storefront-offers', 'Offers'), d.mirror?.listings ? l10n('workbench.ui.storefront-offers-mirrored-short', 'Mirrored from the store') : String(offers.length)]], { 'data-store-facts': '' }),
            buying, mirrored, record);

        // The offers: the file's own, or the first rows of its mirrored listings.
        const promise = byAgent ? l10n('workbench.ui.storefront-offer-held', 'Holds {hold} at the confirmation', { hold }) : relisted ? l10n('workbench.ui.storefront-offer-last-seen', 'The last one seen; nothing holds it') : null;
        const own = offers.map(x => ({
            name: x.name, kind: kindWord(x.kind), glyph: x.kind === 'good' ? 'box' : 'zap', price: x.price ?? null, unit: x.unit ?? null,
            facts: [[l10n('workbench.ui.storefront-kind', 'Kind'), kindWord(x.kind)], [l10n('workbench.ui.storefront-price', 'Price'), x.price ?? unknown(l10n('workbench.ui.storefront-no-price-why', 'The file states no price for this offer.'))],
                x.price && promise ? [l10n('workbench.ui.storefront-price-is', 'That price'), promise] : null, [l10n('workbench.ui.storefront-unit', 'Unit'), x.unit],
                [l10n('workbench.ui.storefront-codes', 'Codes'), (x.codes ?? []).join(', ')], [l10n('workbench.ui.storefront-tags', 'Tags'), (x.tags ?? []).join(', ')]],
        }));
        const read = ui.listings ? ui.listings.items.map(x => ({
            name: x.title, kind: x.manufacturer || l10n('workbench.ui.storefront-listing', 'Listing'), glyph: 'box', price: x.price ? `${x.price} ${x.currency}`.trim() : null, unit: null, data: { 'data-listing': x.id },
            item: x.id || null, mpn: x.mpn, manufacturer: x.manufacturer, readAt: x.observed,
            facts: [[l10n('workbench.ui.storefront-in-stock', 'In stock'), x.quantity], [l10n('workbench.ui.storefront-manufacturer', 'Manufacturer'), x.manufacturer], [l10n('workbench.ui.storefront-mpn', 'Part number'), x.mpn],
                [l10n('workbench.ui.storefront-condition', 'Condition'), x.condition], [l10n('workbench.ui.storefront-observed', 'Read at'), x.observed], [l10n('workbench.ui.storefront-via', 'Read by'), x.via]],
            link: /^https:\/\//.test(x.url) ? h('a', { class: 'ds-link', href: x.url, target: '_blank', rel: 'noreferrer' }, l10n('workbench.ui.storefront-open-listing', 'Open at the seller')) : null,
        })) : [];
        const items = own.length ? own : read, asList = ui.configure || ui.offers === 'list';
        const row = (x, i) => ({
            data: { 'data-offer': x.name },
            cells: [x.name, choice(l10n('workbench.ui.storefront-kind-of', 'Kind of {what}', { what: x.name }), x.kind, kinds, v => s.setIn('offers', i, 'kind', v), { data: `offers.${i}.kind` }),
                field(l10n('workbench.ui.storefront-price-of', 'Price of {what}', { what: x.name }), x.price, v => s.setIn('offers', i, 'price', v || undefined), { data: `offers.${i}.price`, placeholder: l10n('workbench.ui.25-00-usd', '25.00 USD') }),
                field(l10n('workbench.ui.storefront-unit-of', 'Unit of {what}', { what: x.name }), x.unit, v => s.setIn('offers', i, 'unit', v || undefined), { data: `offers.${i}.unit` }),
                removeTool(x.name, () => s.remove('offers', i))],
        });
        const plain = x => ({ data: { 'data-offer': x.name }, cells: [x.name, x.kind, x.price ?? unknown(l10n('workbench.ui.storefront-no-price-why', 'The file states no price for this offer.')), x.unit ?? ''] });
        const cols = [l10n('workbench.ui.storefront-offer', 'Offer'), l10n('workbench.ui.storefront-kind', 'Kind'), l10n('workbench.ui.storefront-price', 'Price'), l10n('workbench.ui.storefront-unit', 'Unit')];
        const taken = new Set(offers.map(x => x.name));
        const add = ui.configure ? addRow(l10n('workbench.ui.storefront-add-offer', 'Add an offer'), [[l10n('workbench.ui.storefront-offer-name', 'Offer'), l10n('workbench.ui.storefront-offer-placeholder', 'A ride to the airport')]],
            ([name]) => (taken.has(name) ? s.draw() : s.add('offers', { name, kind: 'service' }))) : null;
        const nothing = d.mirror?.listings
            ? none(ui.listings === null ? l10n('workbench.ui.storefront-reading-listings', 'Reading its mirrored listings…') : l10n('workbench.ui.storefront-offers-mirrored-none', 'Its offers are the mirrored listings. No listing has been read into the file yet.'))
            : none(l10n('workbench.ui.storefront-no-offers', 'No offers yet.'));
        const body = !items.length ? nothing
            : ui.configure && own.length ? table([...cols, ''], offers.map(row), { 'data-offers': '' })
                : asList ? table(cols, items.map(plain), { 'data-offers': '' })
                    : gallery(s, items);
        const shown = !own.length && ui.listings?.more
            ? none(ui.listings.count === null ? l10n('workbench.ui.storefront-listings-first', 'The first {shown} listings of the file.', { shown: items.length })
                : l10n('workbench.ui.storefront-listings-of', 'The first {shown} of {count} listings.', { shown: items.length, count: ui.listings.count })) : null;
        const pick = mode => () => { ui.offers = mode; s.draw(); };
        const list = cardTools(card('offers', 'tag', l10n('workbench.ui.storefront-offers', 'Offers'), body, shown, add),
            items.length && !ui.configure ? tool('columns', l10n('workbench.ui.storefront-as-gallery', 'Show the offers as a gallery'), pick('gallery'), { 'data-offers-mode': 'gallery', 'aria-pressed': String(!asList) }) : null,
            items.length && !ui.configure ? tool('list', l10n('workbench.ui.storefront-as-list', 'Show the offers as a list'), pick('list'), { 'data-offers-mode': 'list', 'aria-pressed': String(asList) }) : null);
        return [head, store, list];
    }

    /** The mirrored listings, read once the document is: the rows the gallery shows. */
    async function ready(s) {
        const at = s.doc.mirror?.listings ? refFrom(file?.path, s.doc.mirror.listings) ?? s.doc.mirror.listings : null;
        const f = at ? await s.ctx.source?.read?.(at).catch(() => null) : null;
        ui.listings = f?.bytes ? listingsOf(f.bytes) : false;
        if (at)
            s.draw();
    }
    const stop = codeSurface(container, file, ctx, { id: 'storefront', render, ready });
    return () => { stop(); reader.stop(); if (ui.banner.url) URL.revokeObjectURL(ui.banner.url); };
}

export default {
    id: 'storefront', name: 'Storefront', icon: 'store', extensions: [], match: path => STOREFRONT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountStorefront(container, file, ctx),
};
