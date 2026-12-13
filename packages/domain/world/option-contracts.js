/**
 * Option contracts in the market vocabulary (docs/formats.md § venues, "option contracts"). Pure.
 *
 * A contract is one `sym`, in every record that names a symbol (a quote, a trade, a book, an order, a fill, a holding):
 *
 *   <underlying> <expiry> <right> <strike>[ x<multiplier>]
 *   AAPL 2026-12-18 C 200          a call on AAPL, expiring on 18 December 2026, strike 200, 100 shares a contract
 *   SPY 2027-01-15 P 450.5 x10     a put of 10 shares a contract
 *
 * One spelling for each contract, because a symbol is a key (the folds group by it, a grant lists it): the expiry is
 * an ISO date, the right is C or P, the strike is decimal text with no trailing zeros, and the multiplier is written
 * only when it is not 100 (the standard US equity option). Any other spelling is refused by name, with the one to
 * write. The SDKs (TypeScript `optionSymbol`, Python `option_symbol`, Rust `option_symbol`) write and read the same form.
 *
 * A venue spells a contract its own way (`occOf` for Alpaca and Tradier, `ibkrMonth` for IBKR's contract search);
 * venues.js asks each in its own spelling, and reads its answers back into this one (`fromOcc`).
 */

/** A symbol that is not a contract: what every venue writes for a stock or a pair. */
export const PLAIN_SYMBOL = /^[A-Za-z0-9._:/-]{1,24}$/;
/**
 * Any symbol a record or a ticket may name: a plain symbol or a contract's shape (its one spelling is `optionOf`'s to
 * judge). One pattern for the ticket's check, its schema and a grant's symbols.
 */
export const SYMBOL = /^(?:[A-Za-z0-9._:/-]{1,24}|[A-Za-z0-9._/-]{1,24} \d{4}-\d{2}-\d{2} [CP] \d+(?:\.\d+)?(?: x\d+)?)$/;
export const STANDARD_MULTIPLIER = '100';
const UNDERLYING = /^[A-Za-z0-9._/-]{1,24}$/;
const FORM = '<underlying> <expiry YYYY-MM-DD> <C|P> <strike>[ x<multiplier>], for example "AAPL 2026-12-18 C 200"';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Decimal text without leading or trailing zeros ("0200.50" → "200.5"), or null. */
function canonical(v) {
    const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
    const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
    if (!m) return null;
    const whole = m[1].replace(/^0+(?=\d)/, ''), frac = (m[2] ?? '').replace(/0+$/, '');
    return frac ? `${whole}.${frac}` : whole;
}
const isDate = s => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * The contract a symbol names → { underlying, expiry, right, strike, multiplier } (all text), or null for a plain
 * symbol (one with no space). A symbol with a space is a contract and must be spelled as one: anything else throws one
 * sentence that names the part and the spelling to write.
 */
export function optionOf(sym) {
    if (typeof sym !== 'string' || !sym.includes(' ')) return null;
    const parts = sym.split(' ');
    if (parts.length < 4 || parts.length > 5 || parts.some(p => !p)) throw Error(`an option contract is ${FORM}, not ${JSON.stringify(sym)}`);
    const [underlying, expiry, right, strike, mult] = parts;
    if (!UNDERLYING.test(underlying)) throw Error(`an option's underlying is letters, digits and . _ / - (at most 24), not ${JSON.stringify(underlying)}`);
    if (!isDate(expiry)) throw Error(`an option's expiry is a date, YYYY-MM-DD, not ${JSON.stringify(expiry)}`);
    if (right !== 'C' && right !== 'P') throw Error(`an option's right is C (a call) or P (a put), not ${JSON.stringify(right)}`);
    const k = canonical(strike);
    if (k === null || /^0(\.0*)?$/.test(k)) throw Error(`an option's strike is decimal text above 0, not ${JSON.stringify(strike)}`);
    if (k !== strike) throw Error(`an option's strike is written ${k}, not ${strike} (one spelling for each contract)`);
    let multiplier = STANDARD_MULTIPLIER;
    if (mult !== undefined) {
        if (!/^x[1-9]\d*$/.test(mult)) throw Error(`an option's multiplier is x and a whole number above 0 ("x10"), not ${JSON.stringify(mult)}`);
        if (mult.slice(1) === STANDARD_MULTIPLIER) throw Error(`a multiplier of ${STANDARD_MULTIPLIER} is not written: ${parts.slice(0, 4).join(' ')} is that contract`);
        multiplier = mult.slice(1);
    }
    return { underlying, expiry, right, strike, multiplier };
}

/** Why a symbol cannot be a record's or a ticket's, or null. */
export function symbolRefusal(sym) {
    if (typeof sym !== 'string') return 'sym is text';
    if (!sym.includes(' ')) return PLAIN_SYMBOL.test(sym) ? null : 'sym is letters, digits and . _ : / - (at most 24), or an option contract';
    try { optionOf(sym); return null; }
    catch (e) { return e.message; }
}

/**
 * A contract's one spelling, from its parts: `right` is C, P, call or put; `strike` and `multiplier` are decimal text
 * or numbers. Throws as `optionOf` does.
 */
export function optionSymbol({ underlying, expiry, right, strike, multiplier = STANDARD_MULTIPLIER }) {
    const r = { c: 'C', call: 'C', p: 'P', put: 'P' }[String(right ?? '').toLowerCase()] ?? String(right);
    const k = canonical(strike) ?? String(strike), m = canonical(multiplier) ?? String(multiplier);
    const sym = `${underlying} ${expiry} ${r} ${k}${m === STANDARD_MULTIPLIER ? '' : ` x${m}`}`;
    optionOf(sym);
    return sym;
}

/**
 * The OCC/OSI symbol of a contract, as Alpaca and Tradier write it without the root's padding: the root, the expiry as
 * YYMMDD, C or P, and the strike × 1000 in 8 digits (`AAPL261218C00200000`). The standard states no multiplier: the
 * root names the deliverable (an adjusted contract has a root of its own). Throws where the standard cannot say it.
 */
export function occOf(c) {
    if (!/^[A-Z0-9]{1,6}$/.test(c.underlying)) throw Error(`an OCC option root is 1 to 6 capital letters or digits: ${c.underlying} is not one`);
    const year = Number(c.expiry.slice(0, 4));
    if (year < 2000 || year > 2099) throw Error(`an OCC option symbol writes the expiry's year in two digits: ${c.expiry} is outside 2000 to 2099`);
    const [whole, frac = ''] = c.strike.split('.');
    if (whole.length > 5 || frac.length > 3) throw Error(`an OCC option symbol writes the strike in 5 digits and 3 decimals: ${c.strike} does not fit`);
    return `${c.underlying}${c.expiry.slice(2, 4)}${c.expiry.slice(5, 7)}${c.expiry.slice(8, 10)}${c.right}${whole.padStart(5, '0')}${frac.padEnd(3, '0')}`;
}

/** A venue's OCC/OSI symbol (padded or not) → the contract's spelling here (multiplier 100), or null when it is not one. */
export function fromOcc(s) {
    const m = /^([A-Z0-9]{1,6}) *(\d{2})(\d{2})(\d{2})([CP])(\d{5})(\d{3})$/.exec(typeof s === 'string' ? s.trim() : '');
    if (!m) return null;
    try { return optionSymbol({ underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, right: m[5], strike: `${m[6]}.${m[7]}` }); }
    catch { return null; }
}

/** The month IBKR's contract search names a contract's expiry by: 2026-12-18 → DEC26. */
export const ibkrMonth = c => `${MONTHS[Number(c.expiry.slice(5, 7)) - 1]}${c.expiry.slice(2, 4)}`;
/** The expiry as IBKR states a contract's maturity: 2026-12-18 → 20261218. */
export const ibkrMaturity = c => c.expiry.replaceAll('-', '');
