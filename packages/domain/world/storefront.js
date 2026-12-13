/**
 * A STOREFRONT IS A FILE HELD BY AN ACCOUNT (docs/formats.md § a storefront in code; docs/stores.md § 1). The file is
 * `<name>.storefront.tsx` (or `.jsx`, `.py`, `.rs`), declared with the SDK's `<Storefront>`, `<Offers>` and `<Offer>`.
 * Its holder is the account whose Drive holds it (`cloud://home/<holder>/…`): never a prop of the file. Making it public
 * publishes it: the holder's act of accepting liability for what it lists (false advertising, a wrong price), recorded
 * with its principal by the platform (api-worker `data/storefront-files.ts`). A private storefront publishes nothing.
 *
 * A storefront on a venue other than CommandAGI is a RELISTING: the holder lists another seller's offers (a DigiKey
 * part, an Amazon seller's item, an Uber ride) and the seller stays the seller. Its `checkout` says who completes the
 * purchase. `agent`: the holder buys or books for the person as booking agent, and the price at the checkout's
 * confirmation page holds for `hold` (default {@link RELISTED_HOLD}). `seller` (the default, since it claims nothing):
 * the person is sent to the seller's own checkout, so a listed price is the last one seen and nothing holds it. A
 * storefront on `venue="commandagi"` is the holder's own: the holder is the seller.
 *
 * Its `banner` is the banner of its profile: a ref to a picture (relative to the file, or an address) or a colour
 * (`#1f6feb`). A file that names none has the colour its name gives (the surface's, `editors/storefront.js`).
 *
 * Pure: strings and the declared document only.
 */
import { parseAddress } from './addresses.js';
import { classificationProblems, PRODUCT_SCHEMES } from './classification.js';

/** A storefront's file name. */
export const STOREFRONT_FILE = /\.storefront\.(?:[jt]sx|py|rs)$/i;
/** The venue of a holder's own storefront: the holder sells on CommandAGI itself. */
export const OWN_VENUE = 'commandagi';
/** How long a relisted offer's price holds at the checkout's confirmation page when the file names no `hold`. */
export const RELISTED_HOLD = '10 minutes';

/** Who completes a relisted purchase: the holder for the person, or the person at the seller's own checkout. */
export const CHECKOUTS = Object.freeze(['agent', 'seller']);

const UNIT_MS = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 };
const HOLD = /^([1-9]\d{0,3}) (second|minute|hour|day)s?$/;

export const isStorefrontFile = path => STOREFRONT_FILE.test(String(path ?? ''));

/** A hold term in ms ("10 minutes" → 600000); throws on a term that does not read. */
export function holdMs(term) {
    const m = HOLD.exec(String(term ?? ''));
    if (!m)
        throw new Error(`a hold is a whole number and a unit, "10 minutes", not ${JSON.stringify(term)}`);
    return Number(m[1]) * UNIT_MS[m[2]];
}

/**
 * The storefront at `address` (a `cloud://home/<holder>/…/<name>.storefront.<ext>`), from the document its file
 * declares: the document, and what the address and the venue decide. Throws with why it does not read (an offer's code
 * that is no product code of classification.js among the reasons).
 *
 *   holder     the home id whose Drive holds the file (the account that accepts liability by publishing it)
 *   relisted   the holder lists another seller's offers (any venue but CommandAGI)
 *   checkout   who completes a relisted purchase (`agent` or `seller`; `seller` when the file names none); null for
 *              the holder's own storefront
 *   hold       the term an `agent` offer's price holds at the confirmation page (the file's, else RELISTED_HOLD); null
 *              for a `seller` checkout and for the holder's own storefront
 *   holdMs     that term in ms, or null
 *   listings   the mirrored listings' file as an address (`<Offers listings>`), or null
 *   read       the script that keeps them (`<Offers read>`), as an address, or null
 */
export function readStorefront(doc, address) {
    if (!isStorefrontFile(address))
        throw new Error(`${address}: a storefront's file is <name>.storefront.tsx (or .jsx, .py, .rs)`);
    const { scheme, drive, path } = parseAddress(address);
    const holder = scheme === 'cloud' && drive.startsWith('cloud://home/') ? drive.slice('cloud://home/'.length) : null;
    if (!holder)
        throw new Error(`${address}: a storefront is held by an account: its file is in a home, cloud://home/<account>/…`);
    if (!doc || typeof doc !== 'object' || typeof doc.name !== 'string' || typeof doc.venue !== 'string' || typeof doc.seller !== 'string')
        throw new Error(`${address}: not a storefront (a <Storefront name venue seller>)`);
    // An offer's codes are product codes (UNSPSC, GS1, HS) and its tags free words, by the one grammar (classification.js).
    const problems = (doc.offers ?? []).flatMap(o => classificationProblems(o, { at: `<Offer name="${o.name}">`, schemes: PRODUCT_SCHEMES }));
    if (problems.length)
        throw new Error(`${address}: ${problems.join('; ')}`);
    const relisted = doc.venue !== OWN_VENUE;
    const checkout = relisted ? doc.checkout ?? 'seller' : null;
    if (checkout !== null && !CHECKOUTS.includes(checkout))
        throw new Error(`${address}: checkout is ${CHECKOUTS.join(' or ')}, not ${JSON.stringify(checkout)}`);
    const hold = checkout === 'agent' ? doc.hold ?? RELISTED_HOLD : null;
    const folder = `${drive}/${path.split('/').slice(0, -1).join('/')}`.replace(/\/$/, '');
    const at = ref => (typeof ref !== 'string' || !ref ? null : /^[a-z]+:\/\//.test(ref) ? ref : `${folder}/${ref.replace(/^\.\//, '')}`);
    return {
        ...doc,
        offers: doc.offers ?? [],
        address,
        holder,
        relisted,
        checkout,
        hold,
        holdMs: hold === null ? null : holdMs(hold),
        listings: at(doc.mirror?.listings),
        read: at(doc.mirror?.read),
    };
}

/** The address of a storefront named `slug` in the folder `relisting/<slug>/` of a holder (the relisting's layout). */
export const relistedStorefront = (holder, slug) => `cloud://home/${holder}/relisting/${slug}/${slug}.storefront.tsx`;

/**
 * How a catalog provider is fulfilled. `agent` needs a connector that really books with the provider; a provider that
 * has only the sandbox (`sandboxOnly`) sends the person to its own checkout.
 */
export const providerCheckout = provider => (provider?.sandboxOnly === false ? 'agent' : 'seller');
