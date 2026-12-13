/**
 * WHAT A FILING COSTS, where the rule is published (docs/company-substrate.md § formation and filings): one calculator
 * per obligation of the jurisdiction catalog whose amount is a formula, keyed `<jurisdiction code>:<obligation id>`.
 * Each takes the company's facts (from its cap table and books, or given by a person) and returns the amount, each
 * step of the arithmetic, and the facts it lacked. A fact that is missing makes the amount unknown; it is never
 * guessed. Every calculator cites the rule it applies, with the day someone read it.
 *
 * Amounts are exact: integers of 10⁻⁸ of a unit (BigInt), as the books keep them (./company.js SCALE).
 *
 * It computes what the published rule gives for the facts. It is not tax advice, and it files and pays nothing.
 * Pure: no DOM, no storage, no network.
 */
import { SCALE, parseQuantity, formatQuantity, bookSummary, parseDate, ymd, addDays, validDate } from './company.js';

const ONE = 10n ** BigInt(SCALE);
const MILLION = 1000000n * ONE;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
/** A whole number of units as an exact quantity. */
const units = n => BigInt(n) * ONE;
/** a × b for two quantities. */
const times = (a, b) => (a * b) / ONE;
/** a ÷ b for two quantities, rounded half up to `places` decimals (Delaware's "carrying to 6 decimal places"). */
function divide(a, b, places = SCALE) {
    const step = 10n ** BigInt(SCALE - places), q = (a * ONE) / b, r = q % step;
    return q - r + (r * 2n >= step ? step : 0n);
}
/** The smallest whole multiple of `of` at or above `q` (a "portion thereof" counts whole). */
const ceilTo = (q, of) => (q <= 0n ? 0n : ((q + of - 1n) / of) * of);
/** A rate in percent ("8.84") times a quantity, rounded half up to the cent. */
const percent = (q, rate) => divide(times(q, parseQuantity(rate, '.')), units(100), 2);
const max = (a, b) => (a > b ? a : b);
const min = (a, b) => (a < b ? a : b);
/** A quantity as a person reads it. */
export const money = (q, currency = 'USD') => `${formatQuantity(q, 2)} ${currency}`;

// ── the facts ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The facts a calculator reads, each `{ value, from, note? }`: `from` is `captable`, `books` or `given` (a person or an
 * agent typed it). Quantities are BigInt at SCALE; `stockClasses` is a list; a flag is true or false.
 */
export const FACTS = Object.freeze({
    stockClasses: 'the stock classes, each with its authorized shares and par value',
    authorizedShares: 'the authorized shares of every class',
    issuedShares: 'the issued shares (treasury shares included)',
    grossAssets: 'the total gross assets at the fiscal year end (Form 1120, Schedule L)',
    totalRevenue: 'the total revenue of the year',
    costOfGoodsSold: 'the cost of goods sold of the year',
    compensation: 'the compensation and benefits of the year',
    netIncome: 'the net income of the year',
    californiaIncome: 'the total income from California sources of the year',
    californiaNetIncome: 'the net income apportioned to California',
    texasReceiptsShare: 'the share of gross receipts from Texas (0 to 1)',
    wyomingAssets: 'the assets located and employed in Wyoming',
    firstTaxableYear: 'whether the year is the company\'s first taxable year',
    retailOrWholesale: 'whether the company is primarily engaged in retail or wholesale trade',
    largeCorporateFiler: 'whether Delaware lists the corporation as a Large Corporate Filer',
});

const given = (facts, key) => (plain(facts?.[key]) && facts[key].value !== undefined && facts[key].value !== null ? facts[key] : null);
/** The share of a quantity ("0.4") from text, else null. */
const share = raw => { const q = typeof raw === 'bigint' ? raw : parseQuantity(String(raw ?? ''), '.'); return q !== null && q >= 0n && q <= ONE ? q : null; };

/**
 * The facts a company's own files give for one fiscal year (`period`: { from, to }, the day it starts and the day it
 * ends): the stock classes and issued shares from the cap table (`cap`, ./company.js `readCapTable`), and the gross
 * assets at the year's end, the revenue and the net income of the year from the journal (`journal`), valued in `base`.
 * `places`: the codes of the US states the company names (where it was formed and where it operates); a state's own
 * figure (its income, its assets) is the company's whole figure only when the company names that state alone.
 */
export function factsFromFiles({ cap = null, journal = null, base = 'USD', period = null, places = [] } = {}) {
    const out = {};
    if (cap && Array.isArray(cap.stockClasses) && cap.stockClasses.length) {
        const classes = cap.stockClasses.map(c => ({
            name: String(c.name ?? c.id),
            authorized: parseQuantity(String(c.initial_shares_authorized ?? ''), '.'),
            par: c.par_value?.amount !== undefined ? parseQuantity(String(c.par_value.amount), '.') : null,
        }));
        if (classes.every(c => c.authorized !== null)) {
            out.stockClasses = { value: classes, from: 'captable' };
            out.authorizedShares = { value: classes.reduce((a, c) => a + c.authorized, 0n), from: 'captable' };
        }
    }
    if (cap?.totals && typeof cap.totals.outstanding === 'bigint')
        out.issuedShares = { value: cap.totals.outstanding, from: 'captable', note: cap.asOf ? `as of ${cap.asOf}; treasury shares are not in the cap table` : 'treasury shares are not in the cap table' };
    if (journal && period && validDate(period.from) && validDate(period.to)) {
        const s = bookSummary(journal, { from: period.from, to: period.to, base });
        const of = k => (s.valued && !s.valued.unpriced?.length ? s.valued[k] ?? 0n : Object.keys(s[k]).every(c => c === base) ? s[k][base] ?? 0n : null);
        const note = `the journal, ${period.from} to ${period.to}`;
        const assets = of('assets'), revenue = of('revenue'), net = of('netIncome');
        if (assets !== null) out.grossAssets = { value: assets, from: 'books', note: `the journal's assets on ${period.to}` };
        if (revenue !== null) out.totalRevenue = { value: revenue, from: 'books', note };
        if (net !== null) out.netIncome = { value: net, from: 'books', note };
        const states = [...new Set(places.filter(p => /^US-[A-Z]{2}$/.test(p)))];
        if (states.length === 1) {
            if (states[0] === 'US-CA') {
                if (revenue !== null) out.californiaIncome = { value: revenue, from: 'books', note: `${note}; the company names California alone` };
                if (net !== null) out.californiaNetIncome = { value: net, from: 'books', note: `${note}; the company names California alone` };
            }
            if (states[0] === 'US-TX') out.texasReceiptsShare = { value: ONE, from: 'books', note: 'the company names Texas alone' };
            if (states[0] === 'US-WY' && assets !== null) out.wyomingAssets = { value: assets, from: 'books', note: `the journal's assets on ${period.to}; the company names Wyoming alone` };
        }
    }
    return out;
}

/** Facts a person typed, as text (`"1000000"`, `"true"`), over the files' own: `{ key: text }` → the facts. */
export function withGivenFacts(facts, typed = {}) {
    const out = { ...facts };
    for (const [k, raw] of Object.entries(typed ?? {})) {
        if (!(k in FACTS) || raw === undefined || raw === null || String(raw).trim() === '') continue;
        if (k === 'firstTaxableYear' || k === 'retailOrWholesale' || k === 'largeCorporateFiler') out[k] = { value: raw === true || String(raw).trim() === 'true', from: 'given' };
        else if (k === 'stockClasses') out[k] = { value: raw, from: 'given' };
        else {
            const q = parseQuantity(String(raw).replace(/,/g, ''), '.');
            if (q !== null) out[k] = { value: q, from: 'given' };
        }
    }
    return out;
}

// ── the calculators ─────────────────────────────────────────────────────────────────────────────────────────────────
const DE_CALC = { url: 'https://corp.delaware.gov/frtaxcalc/', title: 'Delaware Division of Corporations: how to calculate franchise taxes', checked: '2026-11-04' };
const DE_PAY = { url: 'https://corp.delaware.gov/paytaxes/', title: 'Delaware Division of Corporations: pay taxes / file annual report', checked: '2026-10-04' };
const CA_LLC = { url: 'https://www.ftb.ca.gov/file/business/types/limited-liability-company/index.html', title: 'FTB: limited liability company', checked: '2026-10-04' };
const CA_CORP = { url: 'https://www.ftb.ca.gov/file/business/types/corporations/index.html', title: 'FTB: corporations', checked: '2026-10-04' };
const TX_FRANCHISE = { url: 'https://comptroller.texas.gov/taxes/franchise/', title: 'Texas Comptroller: franchise tax (rates, thresholds and deduction limits)', checked: '2026-11-04' };
const TX_OVERVIEW = { url: 'https://comptroller.texas.gov/taxes/publications/98-806.php', title: 'Texas Comptroller: franchise tax overview (the four ways to compute margin)', checked: '2026-11-04' };
const WY_RULES = { url: 'https://sos.wyo.gov/Business/docs/SOSTaxWorksheetRules.pdf', title: 'Wyoming Secretary of State: license tax worksheet rules', checked: '2026-10-04' };

/** The result of a calculator: the amount (null when unknown), its steps, and what it lacked. */
const result = (currency, amount, lines, lacks = [], notes = []) => ({ currency, amount, lines, lacks, notes });
const lacking = (facts, keys) => keys.filter(k => !given(facts, k));

/**
 * Delaware's annual franchise tax of a corporation, by both published methods; the corporation pays the lesser
 * (corp.delaware.gov/frtaxcalc). Authorized Shares: $175 for 5,000 shares or less, $250 for 5,001 to 10,000, and $85
 * more for each 10,000 or portion above. Assumed Par Value Capital: gross assets ÷ issued shares (to 6 decimals) is the
 * assumed par; each class counts its authorized shares at the assumed par, or at its own par when that is greater; the
 * sum, rounded up to the next million when over a million, is taxed at $400 a million, $400 at least. Either method is
 * $200,000 at most ($250,000 for a Large Corporate Filer). The annual report fee is $50.
 */
export function delawareFranchiseTax(facts) {
    const lines = [], notes = [], lacks = [];
    const cap = given(facts, 'largeCorporateFiler')?.value ? units(250000) : units(200000);
    const authorized = given(facts, 'authorizedShares')?.value ?? null;
    let byShares = null;
    if (authorized === null) lacks.push('authorizedShares');
    else {
        const n = authorized;
        byShares = n <= units(5000) ? units(175) : n <= units(10000) ? units(250) : units(250) + (ceilTo(n - units(10000), units(10000)) / units(10000)) * units(85);
        byShares = min(byShares, cap);
        lines.push({ method: 'authorized-shares', text: `Authorized Shares method: ${formatQuantity(n, 0)} authorized shares`, amount: byShares });
    }
    let byPar = null;
    const classes = given(facts, 'stockClasses')?.value ?? null, issued = given(facts, 'issuedShares')?.value ?? null, assets = given(facts, 'grossAssets')?.value ?? null;
    const missing = [!classes && 'stockClasses', issued === null && 'issuedShares', assets === null && 'grossAssets'].filter(Boolean);
    if (missing.length) lacks.push(...missing.filter(k => !lacks.includes(k)));
    else if (issued <= 0n) notes.push('Assumed Par Value Capital method: no shares are issued, so it cannot be computed.');
    else if (classes.some(c => c.par === null)) notes.push('Assumed Par Value Capital method: a class has no par value; the Division says the Authorized Shares method then always gives the lesser tax.');
    else {
        const assumed = divide(assets, issued, 6);
        let capital = 0n;
        const parts = [];
        for (const c of classes) {
            const each = c.par > assumed ? c.par : assumed, part = times(c.authorized, each);
            capital += part;
            parts.push(`${c.name}: ${formatQuantity(c.authorized, 0)} × ${formatQuantity(each, 2)} = ${formatQuantity(part, 2)}`);
        }
        const millions = capital > MILLION ? ceilTo(capital, MILLION) / MILLION : null;
        const raw = millions !== null ? millions * units(400) : divide(capital * 400n, MILLION, 2);
        byPar = min(max(raw, units(400)), cap);
        lines.push({ method: 'assumed-par-value-capital', text: `Assumed Par Value Capital method: assumed par ${formatQuantity(assets, 2)} ÷ ${formatQuantity(issued, 0)} = ${formatQuantity(assumed, 6)}; ${parts.join('; ')}; capital ${formatQuantity(capital, 2)}`, amount: byPar });
    }
    // The lesser of the two is known when both are, or when the second does not apply for a reason the Division states.
    // With the second's facts missing, the first is only an upper bound: never the amount.
    const tax = byShares === null ? null : byPar !== null ? min(byShares, byPar) : missing.length ? null : byShares;
    const fee = units(50);
    if (tax !== null) {
        lines.push({ text: 'Franchise tax: the lesser method', amount: tax });
        lines.push({ text: 'Annual report fee (a domestic corporation that is not exempt)', amount: fee });
        if (tax >= units(5000)) notes.push(`A tax of $5,000 or more is paid in instalments for the current year: 40% June 1, 20% September 1, 20% December 1, the rest March 1 (${DE_PAY.url}).`);
        notes.push('A stock or par value amendment during the year prorates the tax by the days each was in effect; this sum assumes none.');
    }
    else if (byShares !== null) notes.push(`At most ${money(byShares + fee)} (the Authorized Shares method and the report fee); the Assumed Par Value Capital method needs ${missing.map(k => FACTS[k]).join(', ')}, and is often far less.`);
    return { ...result('USD', tax === null ? null : tax + fee, lines, tax === null ? lacks : [], notes), atMost: tax === null && byShares !== null ? byShares + fee : null, methods: { authorizedShares: byShares, assumedParValueCapital: byPar } };
}

/** California's LLC fee by total income from California sources (Form 568): the $800 annual tax is its own obligation. */
export function californiaLlcFee(facts) {
    const income = given(facts, 'californiaIncome')?.value ?? null;
    if (income === null) return result('USD', null, [], ['californiaIncome']);
    const tiers = [[units(250000), 0], [units(500000), 900], [units(1000000), 2500], [units(5000000), 6000]];
    const fee = units((tiers.find(([below]) => income < below) ?? [null, 11790])[1]);
    return result('USD', fee, [{ text: `LLC fee for ${formatQuantity(income, 2)} of California income`, amount: fee }]);
}

/**
 * California's franchise tax of a corporation (Form 100: 8.84% of net income) or an S corporation (Form 100S: 1.5%),
 * $800 at least, except in the first taxable year of a corporation incorporated or qualified in California.
 */
export const californiaCorporationTax = rate => facts => {
    const net = given(facts, 'californiaNetIncome')?.value ?? null, first = given(facts, 'firstTaxableYear');
    const lacks = [net === null && 'californiaNetIncome', !first && 'firstTaxableYear'].filter(Boolean);
    if (lacks.length) return result('USD', null, [], lacks);
    const raw = percent(max(net, 0n), rate), floor = first.value ? 0n : units(800), tax = max(raw, floor);
    return result('USD', tax, [
        { text: `${rate}% of ${formatQuantity(max(net, 0n), 2)} net income`, amount: raw },
        { text: first.value ? 'No minimum tax in the first taxable year' : 'Minimum franchise tax', amount: floor },
        { text: 'Franchise tax: the greater', amount: tax },
    ]);
};

/** The no-tax-due threshold, the compensation limit, by the year the report is due (Comptroller's table). */
const TX_YEARS = { 2024: { threshold: 2470000, compensation: 450000 }, 2025: { threshold: 2470000, compensation: 450000 }, 2026: { threshold: 2650000, compensation: 480000 }, 2027: { threshold: 2650000, compensation: 480000 } };
/**
 * Texas franchise tax for the report due in `reportYear`: no tax at or below the no-tax-due threshold; else the
 * taxable margin is the least of 70% of total revenue, revenue less cost of goods sold, revenue less compensation and
 * revenue less $1 million, apportioned to Texas, at 0.75% (0.375% retail or wholesale). With revenue of $20 million
 * or less the EZ computation (0.331% of apportioned revenue) is offered too, and the lesser is shown.
 */
export const texasFranchiseTax = reportYear => facts => {
    const year = TX_YEARS[reportYear];
    if (!year) return result('USD', null, [], [], [`The Comptroller's thresholds for reports due in ${reportYear} are not in this calculator.`]);
    const revenue = given(facts, 'totalRevenue')?.value ?? null;
    if (revenue === null) return result('USD', null, [], ['totalRevenue']);
    if (revenue <= units(year.threshold))
        return result('USD', 0n, [{ text: `Total revenue ${formatQuantity(revenue, 2)} is at or below the no-tax-due threshold of ${formatQuantity(units(year.threshold), 0)}`, amount: 0n }], [], ['No franchise tax report is due; the Public Information or Ownership Information Report still is.']);
    const shareOf = share(given(facts, 'texasReceiptsShare')?.value);
    const lacks = [shareOf === null && 'texasReceiptsShare', !given(facts, 'retailOrWholesale') && 'retailOrWholesale'].filter(Boolean);
    if (lacks.length) return result('USD', null, [], lacks);
    const options = [['70% of total revenue', times(revenue, parseQuantity('0.7', '.'))], ['revenue less $1 million', revenue - units(1000000)]];
    const cogs = given(facts, 'costOfGoodsSold')?.value ?? null, comp = given(facts, 'compensation')?.value ?? null;
    if (cogs !== null) options.push(['revenue less cost of goods sold', revenue - cogs]);
    if (comp !== null) options.push(['revenue less compensation', revenue - comp]);
    const [how, margin] = options.reduce((a, b) => (b[1] < a[1] ? b : a));
    const apportioned = times(max(margin, 0n), shareOf), rate = given(facts, 'retailOrWholesale').value ? '0.375' : '0.75';
    const standard = percent(apportioned, rate);
    const lines = [{ text: `Taxable margin: ${how}, ${formatQuantity(margin, 2)}, apportioned ${formatQuantity(apportioned, 2)}, at ${rate}%`, amount: standard }];
    let tax = standard;
    if (revenue <= units(20000000)) {
        const ez = percent(times(revenue, shareOf), '0.331');
        lines.push({ text: `EZ computation: 0.331% of ${formatQuantity(times(revenue, shareOf), 2)} apportioned revenue`, amount: ez });
        tax = min(standard, ez);
        lines.push({ text: 'Franchise tax: the lesser', amount: tax });
    }
    const notes = [...(cogs === null ? ['The cost of goods sold is not known, so that way of computing margin is not tried.'] : []), ...(comp === null ? [`Compensation is not known, so that way is not tried (its deduction is limited to ${formatQuantity(units(year.compensation), 0)} a person).`] : [])];
    return result('USD', tax, lines, [], notes);
};

/** Wyoming's annual report license tax: $60, or two-tenths of one mill on each dollar of assets in Wyoming if greater. */
export function wyomingLicenseTax(facts) {
    const assets = given(facts, 'wyomingAssets')?.value ?? null;
    if (assets === null) return result('USD', null, [], ['wyomingAssets']);
    const mill = divide(times(max(assets, 0n), parseQuantity('0.0002', '.')), ONE, 2), tax = max(mill, units(60));
    return result('USD', tax, [{ text: `0.0002 × ${formatQuantity(assets, 2)} of Wyoming assets`, amount: mill }, { text: 'License tax: the greater of that and $60', amount: tax }]);
}

/**
 * Each calculator by the obligation it prices: `<jurisdiction>:<obligation id>` → { name, needs, sources, compute(facts,
 * { due }) }. `due` is the deadline's date, for a rule that changes by the year a report is due.
 */
export const CALCULATORS = Object.freeze({
    'US-DE:de-corp-franchise-tax': { name: 'Delaware franchise tax (both methods)', needs: ['authorizedShares', 'stockClasses', 'issuedShares', 'grossAssets'], sources: [DE_CALC, DE_PAY], compute: f => delawareFranchiseTax(f) },
    'US-CA:ca-llc-fee': { name: 'California LLC fee', needs: ['californiaIncome'], sources: [CA_LLC], compute: f => californiaLlcFee(f) },
    'US-CA:ca-form-100': { name: 'California franchise tax (corporation)', needs: ['californiaNetIncome', 'firstTaxableYear'], sources: [CA_CORP], compute: californiaCorporationTax('8.84') },
    'US-CA:ca-form-100s': { name: 'California franchise tax (S corporation)', needs: ['californiaNetIncome', 'firstTaxableYear'], sources: [CA_CORP], compute: californiaCorporationTax('1.5') },
    'US-TX:tx-franchise-tax-report': { name: 'Texas franchise tax', needs: ['totalRevenue', 'costOfGoodsSold', 'compensation', 'texasReceiptsShare', 'retailOrWholesale'], sources: [TX_FRANCHISE, TX_OVERVIEW], compute: (f, { due }) => texasFranchiseTax(+String(due).slice(0, 4))(f) },
    'US-WY:wy-annual-report-license-tax': { name: 'Wyoming annual report license tax', needs: ['wyomingAssets'], sources: [WY_RULES], compute: f => wyomingLicenseTax(f) },
});

/**
 * The fiscal year a filing due on `due` reports: the last one that ended before that day (`fye` "MM-DD"). → { from, to }.
 * A filing due on an anniversary (Wyoming) reports the year that ended before it as well.
 */
export function reportedYear(due, fye = '12-31') {
    const d = parseDate(due), [m, day] = String(fye).split('-').map(Number);
    let end = ymd(d.y, m, day);
    if (end >= due) end = ymd(d.y - 1, m, day);
    const prior = parseDate(end);
    return { from: addDays(ymd(prior.y - 1, m, day), 1), to: end };
}

/**
 * A deadline (./company.js `deadlines` entry) with what it costs: its catalog amount when fixed, else its calculator's
 * result over `facts`, else unknown. → { ...entry, computed: { amount, currency, lines, lacks, notes, sources, calculator } | null }.
 */
export function priced(entry, facts) {
    const calc = CALCULATORS[entry.key];
    if (calc) return { ...entry, computed: { ...calc.compute(facts, { due: entry.date }), sources: calc.sources, calculator: calc.name } };
    if (typeof entry.amount?.fixed === 'number') return { ...entry, computed: result(entry.amount.currency, units(entry.amount.fixed), [{ text: entry.name, amount: units(entry.amount.fixed) }]) };
    return { ...entry, computed: null };
}
