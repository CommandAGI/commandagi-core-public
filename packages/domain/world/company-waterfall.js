/**
 * THE EXIT WATERFALL of a cap table (docs/formats.md § companies, "the cap table"): what each holder would receive if the
 * company were sold for `exit`, from the Open Cap Table Format files alone. A preferred class is paid its liquidation
 * preference first, by seniority (OCF: a lower number is paid first, equal numbers pari passu, pro rata to their
 * claims); the rest goes to the common shares and to each preferred class that converts or takes part, pro rata to
 * shares. A non-participating class converts when converting pays more than its preference; a participating class
 * takes part up to its cap. The reader's figures (`readCapTable`) are the input; nothing here is written.
 *
 * Honest about its edges: a preferred class with no liquidation preference multiple or no price per share gives no
 * waterfall ("unknown", with why), never a guess. Options and warrants are counted as common shares, as if exercised,
 * with their exercise prices not netted; an unissued pool belongs to nobody and is left out; a convertible that has
 * not converted is listed, not paid; a class's conversion ratio is read as one for one. Each assumption is returned
 * in words beside the figures. Exact arithmetic (BigInt fractions), rounded only for display. Pure: no DOM, no
 * storage, no network. A model of the stated terms, not legal, tax or financial advice.
 */
import { parseQuantity, formatQuantity, SCALE } from './company.js';
import { frac, fracOf } from './company-equity.js';

const ONE = 10n ** BigInt(SCALE);
const fadd = (a, b) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const fsub = (a, b) => frac(a.n * b.d - b.n * a.d, a.d * b.d);
const fmul = (a, b) => frac(a.n * b.n, a.d * b.d);
const fdiv = (a, b) => frac(a.n * b.d, a.d * b.n);
const fcmp = (a, b) => { const x = a.n * b.d, y = b.n * a.d; return x < y ? -1 : x > y ? 1 : 0; };
const fmin = (a, b) => (fcmp(a, b) <= 0 ? a : b);
const ZERO = frac(0n);
const isZero = f => f.n === 0n;
/** A quantity at SCALE (whole shares × 10⁸) as a fraction of shares. */
const sharesOf = q => frac(q, ONE);
/** A fraction as a quantity at SCALE, rounded half away from zero; `places` keeps that many decimals (money: cents). */
export function scaled(f, places = SCALE) {
    const keep = 10n ** BigInt(places), top = f.n * keep, q = top / f.d, r = top % f.d, a = r < 0n ? -r : r;
    return (2n * a >= f.d ? (top >= 0n ? q + 1n : q - 1n) : q) * (ONE / keep);
}
const cents = f => scaled(f, 2);
/** Percent of `part` in `whole`, as a number with two decimals (0 when the whole is nothing). */
const pct = (part, whole) => (isZero(whole) ? 0 : Number((part.n * whole.d * 10000n) / (part.d * whole.n)) / 100);

/** The exit values a pane offers first: multiples of the fully diluted shares at the latest 409A, else round sums. */
export function exitPresets(cap) {
    const latest = (cap?.valuations ?? []).filter(v => v.price).sort((a, b) => String(b.effective).localeCompare(String(a.effective)))[0];
    const fd = cap?.totals?.fullyDiluted ?? 0n;
    if (latest?.price && fd > 0n) {
        const base = fmul(latest.price, sharesOf(fd));
        return [1n, 3n, 10n].map(m => ({ label: `${m}×`, value: formatQuantity(scaled(fmul(base, frac(m)), 0), 0), currency: latest.currency }));
    }
    return [['1,000,000', '1M'], ['10,000,000', '10M'], ['100,000,000', '100M']].map(([value, label]) => ({ label, value, currency: null }));
}

/**
 * The waterfall at `exit` (decimal text or a number, in the classes' currency) → {
 *   exit, currency, perShare (quantity at SCALE), classes: [{ id, name, classType, shares, preference, preferencePaid,
 *   participation, converted, participating, capped }], holders: [{ id, name, proceeds, pct, preference, common }],
 *   leftOut: [...], assumptions: [...], problems: [...] }
 * `problems` non-empty means no figure is given: the files do not settle a term the model needs.
 */
export function waterfall(cap, { exit } = {}) {
    const problems = [], assumptions = [];
    const amount = exit === undefined || exit === null || exit === '' ? null : parseQuantity(String(exit), '.');
    if (amount === null || amount < 0n) problems.push('the exit value is not an amount');
    if (!cap || cap.problems?.length && !cap.holders) problems.push('the cap table does not read');
    if (problems.length) return { exit: null, currency: null, perShare: 0n, classes: [], holders: [], leftOut: [], assumptions, problems };
    const exitF = frac(amount, ONE);
    const classes = new Map((cap.stockClasses ?? []).map(c => [c.id, c]));
    const names = new Map((cap.stakeholders ?? []).map(s => [s.id, s.name]));
    // The live securities by class, and the common-like shares with no class (options and warrants, as if exercised).
    const byClass = new Map(), holders = new Map(), leftOut = [];
    const holder = id => { if (!holders.has(id)) holders.set(id, { id, name: names.get(id) ?? id, preference: ZERO, common: ZERO, shares: ZERO }); return holders.get(id); };
    const addShares = (classId, stakeholder, q) => {
        if (!byClass.has(classId)) byClass.set(classId, { shares: ZERO, held: new Map() });
        const c = byClass.get(classId), f = sharesOf(q);
        c.shares = fadd(c.shares, f);
        c.held.set(stakeholder, fadd(c.held.get(stakeholder) ?? ZERO, f));
        holder(stakeholder).shares = fadd(holder(stakeholder).shares, f);
    };
    let exercisable = 0n;
    for (const s of cap.securities ?? []) {
        if (s.kind === 'convertible') { leftOut.push(`${s.name}'s convertible ${s.issuance?.custom_id ?? s.tx}: not converted, so not paid here`); continue; }
        if (s.kind === 'stock') { if (!classes.has(s.stockClass)) problems.push(`security ${s.securityId} is of stock class ${s.stockClass}, which the files do not have`); else addShares(s.stockClass, s.stakeholder, s.quantity); continue; }
        // Options and warrants: common shares, as if exercised in full.
        exercisable += s.quantity;
        addShares('', s.stakeholder, s.quantity);
    }
    if (exercisable > 0n) assumptions.push(`${formatQuantity(exercisable, 0)} options and warrants are counted as common shares, as if exercised in full; their exercise prices are not netted`);
    if ((cap.totals?.pool ?? 0n) > 0n) leftOut.push(`${formatQuantity(cap.totals.pool, 0)} unissued shares of the plans' pools belong to nobody and are left out`);
    // Each class's terms: its preference claim, its seniority, whether it takes part and up to what.
    const terms = [], currencies = new Set();
    for (const [id, c] of byClass) {
        const cls = id ? classes.get(id) : { id: '', name: 'options and warrants', classType: 'COMMON' };
        const t = { id, name: cls.name, classType: cls.classType, shares: c.shares, held: c.held, preference: ZERO, seniority: null, participating: false, cap: null, converted: false, preferencePaid: ZERO, participation: ZERO, capped: false };
        if (cls.classType === 'PREFERRED') {
            const multiple = fracOf(cls.liquidationPreference), price = fracOf(cls.pricePerShare?.amount);
            if (!multiple) problems.push(`${cls.name}: no liquidation preference multiple is recorded (OCF liquidation_preference_multiple), so the waterfall is unknown`);
            if (!price) problems.push(`${cls.name}: no price per share is recorded (OCF price_per_share), so its preference is unknown`);
            if (cls.pricePerShare?.currency) currencies.add(cls.pricePerShare.currency);
            if (multiple && price) t.preference = fmul(fmul(multiple, price), c.shares);
            t.seniority = cls.seniority === null || cls.seniority === undefined ? null : Number(cls.seniority);
            if (t.seniority === null || !Number.isFinite(t.seniority)) problems.push(`${cls.name}: no seniority is recorded, so its place in the order is unknown`);
            const capMultiple = fracOf(cls.participationCap);
            if (capMultiple && capMultiple.n > 0n && price) { t.participating = true; t.cap = fmul(fmul(capMultiple, price), c.shares); }
            else if (cls.participationCap !== null && cls.participationCap !== undefined) problems.push(`${cls.name}: its participation cap does not read as a multiple`);
        }
        else if (cls.classType !== 'COMMON' && id) assumptions.push(`${cls.name} (${cls.classType}) is paid as common`);
        terms.push(t);
    }
    if (currencies.size > 1) problems.push(`the classes are priced in more than one currency (${[...currencies].join(', ')}): the waterfall takes one`);
    const currency = [...currencies][0] ?? null;
    if (problems.length) return { exit: amount, currency, perShare: 0n, classes: [], holders: [], leftOut, assumptions, problems };
    const preferred = terms.filter(t => t.classType === 'PREFERRED');
    if (preferred.some(t => t.participating)) assumptions.push('a preferred class takes part in the rest only when the files state its participation cap (OCF participation_cap_multiple); without one it is non-participating');
    assumptions.push('a converting class converts one share for one; the files\' conversion ratios are not applied');
    // The order of payment, then who shares the rest. A non-participating class converts when the rest pays more per
    // share than its preference: once it converts it stays converted, so the loop ends.
    let perShare = ZERO;
    for (let round = 0; round < 32; round++) {
        for (const t of terms) { t.preferencePaid = ZERO; t.participation = ZERO; t.capped = false; }
        let remaining = exitF;
        const senior = [...new Set(preferred.filter(t => !t.converted).map(t => t.seniority))].sort((a, b) => a - b);
        for (const s of senior) {
            const group = preferred.filter(t => !t.converted && t.seniority === s), claim = group.reduce((a, t) => fadd(a, t.preference), ZERO);
            if (isZero(claim)) continue;
            const pay = fmin(remaining, claim);
            for (const t of group) t.preferencePaid = fmul(pay, fdiv(t.preference, claim));
            remaining = fsub(remaining, pay);
        }
        // The rest, pro rata to the shares of the common, the converted and the participating classes, the capped ones
        // taken out as they reach their caps.
        const takers = terms.filter(t => t.classType !== 'PREFERRED' || t.converted || t.participating);
        const inPool = new Set(takers.map(t => t.id));
        for (let guard = 0; guard < 32; guard++) {
            const poolShares = takers.filter(t => inPool.has(t.id)).reduce((a, t) => fadd(a, t.shares), ZERO);
            perShare = isZero(poolShares) ? ZERO : fdiv(remaining, poolShares);
            let changed = false;
            for (const t of takers.filter(t => inPool.has(t.id) && t.participating && t.cap)) {
                const total = fadd(t.preferencePaid, fmul(perShare, t.shares));
                if (fcmp(total, t.cap) > 0) {
                    t.participation = fcmp(t.cap, t.preferencePaid) > 0 ? fsub(t.cap, t.preferencePaid) : ZERO;
                    t.capped = true;
                    remaining = fsub(remaining, t.participation);
                    inPool.delete(t.id);
                    changed = true;
                }
            }
            if (!changed) break;
        }
        for (const t of takers.filter(t => inPool.has(t.id))) t.participation = fmul(perShare, t.shares);
        // Would a non-participating class do better by converting? Per share of the rest above its preference per share.
        const flips = preferred.filter(t => !t.converted && !t.participating && !isZero(t.shares) && fcmp(perShare, fdiv(t.preference, t.shares)) > 0);
        if (!flips.length) break;
        for (const t of flips) t.converted = true;
    }
    for (const h of holders.values()) { h.preference = ZERO; h.common = ZERO; }
    for (const t of terms) for (const [who, shares] of t.held) {
        const h = holder(who), part = isZero(t.shares) ? ZERO : fdiv(shares, t.shares);
        h.preference = fadd(h.preference, fmul(t.preferencePaid, part));
        h.common = fadd(h.common, fmul(t.participation, part));
    }
    const rows = [...holders.values()].map(h => { const proceeds = fadd(h.preference, h.common); return { id: h.id, name: h.name, shares: scaled(h.shares, 0), preference: cents(h.preference), common: cents(h.common), proceeds: cents(proceeds), pct: pct(proceeds, exitF) }; })
        .sort((a, b) => (b.proceeds > a.proceeds ? 1 : b.proceeds < a.proceeds ? -1 : a.name.localeCompare(b.name)));
    const paid = rows.reduce((a, r) => a + r.proceeds, 0n);
    const unpaid = amount - paid;
    return {
        exit: amount, currency, perShare: scaled(perShare),
        classes: terms.map(t => ({ id: t.id, name: t.name, classType: t.classType, shares: scaled(t.shares, 0), preference: cents(t.preference), preferencePaid: cents(t.preferencePaid), participation: cents(t.participation), converted: t.converted, participating: t.participating, capped: t.capped })),
        holders: rows, unpaid: unpaid > 0n ? unpaid : 0n, leftOut, assumptions, problems,
    };
}
