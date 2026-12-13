/**
 * What an offer quotes for a quantity, and what a quantity is counted in. Apart from `logistics.js` so the core
 * package's quantity terms and `commandagi check`'s words do not carry the whole logistics plan.
 */

/** What is ordered for a requirement: up to `moq`, then up to a multiple of `orderMultiple`. The one quote: `@commandagi/core` `quantity-terms.ts` and `logistics.js` call this and {@link unitPriceAt}. */
export function orderedQuantity(offer, required) {
    const multiple = offer.orderMultiple ?? 1;
    return Math.ceil(Math.max(required, offer.moq ?? 1) / multiple) * multiple;
}
/**
 * The price break that holds at a quantity: the largest at or below it; null below the smallest (never the nearest).
 * A break with no quantity is a single price, read without the quantity it holds at: it holds at any quantity.
 */
export function breakAt(offer, quantity) {
    let at = null;
    for (const b of offer.priceBreaks ?? [])
        if ((b.quantity ?? 0) <= quantity && (!at || (b.quantity ?? 0) > (at.quantity ?? 0)))
            at = b;
    return at;
}
/** The unit price at a quantity (the low end of an estimate range); null below the smallest break. */
export function unitPriceAt(offer, quantity) {
    return breakAt(offer, quantity)?.unitPrice ?? null;
}

/** The units a part's quantity may be stated in: a count (`each`, the default), a mass, a length, a volume. */
export const QUANTITY_UNITS = ['each', 'g', 'kg', 'm', 'mm', 'ml'];
/**
 * Whether a quantity is a measure, not a count: it states a unit other than `each` (530 g, 0.64 m), or it is a share of
 * one unit (a third of a strip). A measure is never rounded to whole parts; only an offer rounds it, to whole packs.
 */
export const measured = (qty, unit) => (unit !== undefined && unit !== null && unit !== 'each') || !Number.isInteger(qty);

const round4 = x => Math.round(x * 10000) / 10000;
/** A unit and the larger one a person reads its thousands in. */
const LARGER = { g: 'kg', mm: 'm', ml: 'l' };
/**
 * An amount as a person reads it: 53000 g is 53 kg, 640 mm is 640 mm, 3 each is 3. → { value, unit } (`unit` null for
 * a count). The BOM tab formats the number in the viewer's locale; `commandagi check` as it is.
 */
export function amountOf(value, unit) {
    if (!unit || unit === 'each')
        return { value: round4(value), unit: null };
    if (LARGER[unit] && Math.abs(value) >= 1000)
        return { value: round4(value / 1000), unit: LARGER[unit] };
    return { value: round4(value), unit };
}
/** What one unit of an offer holds, as a person reads it: 1 kg, 2 m, 100 (a bag of 100). */
export const packWords = (pack, unit) => { const a = amountOf(pack, unit); return a.unit ? `${a.value} ${a.unit}` : `${a.value}`; };
