/**
 * A COMPANY'S EQUITY INSTRUMENTS, read and written as Open Cap Table Format objects (OCF 1.2.0; docs/formats.md
 * § companies, "equity instruments"): vesting terms of any shape OCF can state, SAFEs and convertible notes with their
 * structured conversion mechanisms, note interest, warrants and option exercises, 409A valuations, financings, and a
 * priced round's pro-forma cap table that converts the SAFEs and notes. Pure: no DOM, no storage, no network.
 *
 * What is computed is a model of the files, never advice: a pro-forma round is what the stated terms give under the
 * reading this module names (each choice is listed in its result), not what a lawyer or the instrument would decide.
 * Where a file does not settle a figure (a SAFE with a cap and no pre- or post-money timing, a custom mechanism), the
 * figure is "not computed" with the reason, never guessed.
 *
 * Quantities are BigInt at the books' scale (10⁻⁸ of a share or a unit of money, company.js `SCALE`); the round's
 * algebra is exact (fractions of BigInts) until its stated rounding.
 */
// A cycle with ./company.js (its reader calls the vesting below): nothing here runs an import at load time.
import { parseDate, ymd, addDays, parseQuantity, formatQuantity, validDate, SCALE } from './company.js';

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const unit = () => 10n ** BigInt(SCALE);

// ── exact fractions ──────────────────────────────────────────────────────────────────────────────────────────────────
const abs = a => (a < 0n ? -a : a);
const gcd = (a, b) => { a = abs(a); b = abs(b); while (b) [a, b] = [b, a % b]; return a || 1n; };
/** A fraction n/d of BigInts, in lowest terms with a positive denominator. */
export function frac(n, d = 1n) {
    if (d === 0n) throw Error('a fraction with denominator 0');
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n, d);
    return { n: n / g, d: d / g };
}
const fadd = (a, b) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const fsub = (a, b) => frac(a.n * b.d - b.n * a.d, a.d * b.d);
const fmul = (a, b) => frac(a.n * b.n, a.d * b.d);
const fdiv = (a, b) => frac(a.n * b.d, a.d * b.n);
const fcmp = (a, b) => { const x = a.n * b.d, y = b.n * a.d; return x < y ? -1 : x > y ? 1 : 0; };
const ZERO = frac(0n), ONE_F = frac(1n);
/** Decimal text ("0.125", "1,000") as an exact fraction, or null. */
export function fracOf(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const m = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(String(raw).replace(/[,_\s]/g, ''));
    if (!m) return null;
    const digits = m[3] ?? '', f = frac(BigInt(m[2] + digits), 10n ** BigInt(digits.length));
    return m[1] === '-' ? frac(-f.n, f.d) : f;
}
/** A quantity at SCALE as a fraction (of whole shares or units of money). */
const fq = q => frac(q, unit());
/** A fraction as a quantity at SCALE: rounded down (`floor`), up (`ceil`) or half away from zero (`round`). */
function toScaled(f, mode = 'floor') {
    const top = f.n * unit(), q = top / f.d, r = top % f.d;
    if (r === 0n) return q;
    if (mode === 'ceil') return top > 0n ? q + 1n : q;
    if (mode === 'round') return 2n * abs(r) >= f.d ? (top > 0n ? q + 1n : q - 1n) : q;
    return top < 0n ? q - 1n : q;
}
/** A fraction rounded to whole units (`floor`, `ceil` or `round`), at SCALE. */
const wholeOf = (f, mode = 'floor') => { const q = toScaled(f, mode), one = unit(), w = q / one * one; return mode === 'ceil' && w < q ? w + one : mode === 'round' && q - w >= one / 2n ? w + one : w; };
/** A fraction rounded to `places` decimals (`floor` or `round`), as a fraction. */
function placesOf(f, places, mode = 'floor') {
    const scale = 10n ** BigInt(places), top = f.n * scale;
    let q = top / f.d;
    if (mode === 'round' && 2n * abs(top % f.d) >= f.d) q += top >= 0n ? 1n : -1n;
    else if (mode === 'floor' && top < 0n && top % f.d) q -= 1n;
    return frac(q, scale);
}
/** A fraction as decimal text with `places` decimals (rounded half up), for files and people. */
export function decimalText(f, places = 4) {
    const r = placesOf(f, places, 'round'), neg = r.n < 0n, n = abs(r.n) * (10n ** BigInt(places)) / r.d;
    const s = n.toString().padStart(places + 1, '0');
    return `${neg ? '-' : ''}${places ? `${s.slice(0, -places)}.${s.slice(-places)}` : s}`;
}

// ── dates ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** OCF's day of the month for a months period: the vesting start's day, or a fixed day, each clamped to the month. */
function dayRule(rule, startDay) {
    if (rule === 'VESTING_START_DAY_OR_LAST_DAY_OF_MONTH' || rule === undefined) return startDay;
    const m = /^(\d{2})(?:_OR_LAST_DAY_OF_MONTH)?$/.exec(String(rule));
    return m ? +m[1] : null;
}
/** `date` moved `months` calendar months, landing on `day` (clamped to the month's last day). */
const monthsAfter = (date, months, day) => { const { y, m } = parseDate(date); return ymd(y, m + months, day); };
/** Whole days from `a` to `b`. */
const daysBetween = (a, b) => { const p = parseDate(a), q = parseDate(b); return Math.round((Date.UTC(q.y, q.m - 1, q.d) - Date.UTC(p.y, p.m - 1, p.d)) / 86400000); };

// ── vesting: OCF's graph of vesting conditions ───────────────────────────────────────────────────────────────────────
/** OCF's allocation types: how a schedule's exact portions become whole shares (OCF AllocationType: 18 shares in 4). */
export const ALLOCATION_TYPES = Object.freeze(['CUMULATIVE_ROUNDING', 'CUMULATIVE_ROUND_DOWN', 'FRONT_LOADED', 'BACK_LOADED', 'FRONT_LOADED_TO_SINGLE_TRANCHE', 'BACK_LOADED_TO_SINGLE_TRANCHE', 'FRACTIONAL']);

/**
 * Whole shares for each exact tranche (fractions of a share), as `allocation` says. The cumulative types round the
 * running total; the loaded types round each tranche down and give the shares left over one each to the first (or
 * last) tranches, or all to the first (or last) one. FRACTIONAL keeps each exact amount (to 10⁻⁸).
 */
export function allocate(exact, allocation) {
    const one = unit();
    if (allocation === 'FRACTIONAL') {
        let cum = ZERO, prev = 0n;
        return exact.map(e => { cum = fadd(cum, e); const q = toScaled(cum); const out = q - prev; prev = q; return out; });
    }
    if (allocation === 'CUMULATIVE_ROUNDING' || allocation === 'CUMULATIVE_ROUND_DOWN') {
        let cum = ZERO, prev = 0n;
        return exact.map(e => { cum = fadd(cum, e); const q = wholeOf(cum, allocation === 'CUMULATIVE_ROUNDING' ? 'round' : 'floor'); const out = q - prev; prev = q; return out; });
    }
    const base = exact.map(e => wholeOf(e, 'floor')), total = wholeOf(exact.reduce(fadd, ZERO), 'floor');
    let left = (total - base.reduce((a, b) => a + b, 0n)) / one;
    const order = [...base.keys()];
    if (allocation === 'BACK_LOADED' || allocation === 'BACK_LOADED_TO_SINGLE_TRANCHE') order.reverse();
    if (allocation.endsWith('_TO_SINGLE_TRANCHE')) { if (order.length) base[order[0]] += left * one; return base; }
    for (let i = 0; left > 0n && order.length; i = (i + 1) % order.length, left--) base[order[i]] += one;
    return base;
}

/**
 * The tranches a security vests in under OCF vesting terms, as far as its recorded transactions settle them.
 *
 *   terms        the VESTING_TERMS object (or null, with `vestings`)
 *   quantity     the security's quantity, at SCALE
 *   starts       Map condition id → date of each TX_VESTING_START of the security
 *   events       Map condition id → date of each TX_VESTING_EVENT of the security
 *   vestings     the issuance's own `vestings` ([{ date, amount }]), used when it names no terms
 *
 * → { tranches: [{ date, quantity, condition }], pending: [{ condition, kind: 'start' | 'event' }], ended: date | null,
 *     problems: [sentence] } — or `{ tranches: null, problems }` when the terms do not read (an unknown condition, a
 * graph with no root). The graph is walked as OCF's explainer says: the first condition is the root; after a condition
 * has triggered (all its occurrences), the next one is whichever of its `next_condition_ids` triggers first (an
 * absolute date, a period after a condition already met on the path, or a recorded event), the earlier in the list on
 * a tie. Only one path is taken. An event not recorded yet is pending: the dated path is what vests if it never occurs.
 * A condition's tranche is its `portion` of the quantity (of what is left unvested with `remainder`), or its fixed
 * `quantity`; a relative schedule repeats `occurrences` times (OCF main's `cliff_installment` gathers the first ones
 * into that installment). The exact tranches then become whole shares by the terms' `allocation_type`.
 */
export function vestingSchedule({ terms = null, quantity, starts = new Map(), events = new Map(), vestings = null }) {
    const problems = [];
    if (!terms) {
        if (!Array.isArray(vestings) || !vestings.length) return { tranches: [], pending: [], ended: null, problems };
        const tranches = [];
        for (const v of vestings) {
            const q = parseQuantity(String(v?.amount ?? ''), '.');
            if (!validDate(v?.date) || q === null) { problems.push(`a vesting of ${JSON.stringify(v)} is not a date and an amount`); continue; }
            tranches.push({ date: v.date, quantity: q, condition: null });
        }
        tranches.sort((a, b) => a.date.localeCompare(b.date));
        if (tranches.reduce((a, t) => a + t.quantity, 0n) > quantity) problems.push('its vestings add up to more than its quantity');
        return { tranches, pending: [], ended: null, problems };
    }
    const conditions = Array.isArray(terms.vesting_conditions) ? terms.vesting_conditions : [];
    const byId = new Map(conditions.map(c => [c?.id, c]));
    const name = terms.name ?? terms.id;
    if (!conditions.length) return { tranches: null, problems: [`vesting terms ${name} have no vesting conditions`] };
    if (byId.size !== conditions.length) return { tranches: null, problems: [`vesting terms ${name} name a condition id twice`] };
    for (const c of conditions) {
        for (const n of c.next_condition_ids ?? []) if (!byId.has(n)) return { tranches: null, problems: [`vesting terms ${name}: condition ${c.id} names next condition ${n}, which the terms do not have`] };
        const rel = c.trigger?.type === 'VESTING_SCHEDULE_RELATIVE' ? c.trigger.relative_to_condition_id : null;
        if (rel !== null && !byId.has(rel)) return { tranches: null, problems: [`vesting terms ${name}: condition ${c.id} is relative to ${rel}, which the terms do not have`] };
        if (c.trigger?.type === 'VESTING_SCHEDULE_RELATIVE') {
            const p = c.trigger.period;
            if (!plain(p) || !['MONTHS', 'DAYS'].includes(p.type) || !(p.length >= 0) || !(p.occurrences >= 1)) return { tranches: null, problems: [`vesting terms ${name}: condition ${c.id} has a period this reader does not read`] };
            if (p.type === 'MONTHS' && dayRule(p.day_of_month, 1) === null) return { tranches: null, problems: [`vesting terms ${name}: condition ${c.id} has a day of the month this reader does not read (${p.day_of_month})`] };
        }
    }
    const q = fq(quantity), fired = new Map(), exact = [], pending = [];
    let vestedExact = ZERO, startDay = null, ended = null;
    /** The exact tranche a condition gives when it triggers once. */
    const amountOf = c => {
        if (c.quantity !== undefined && c.quantity !== null) return fracOf(c.quantity) ?? ZERO;
        const r = c.portion, num = fracOf(r?.numerator), den = fracOf(r?.denominator);
        if (!num || !den || den.n === 0n) return ZERO;
        return fmul(fdiv(num, den), r.remainder ? fsub(q, vestedExact) : q);
    };
    const give = (c, dates) => {
        const p = c.trigger?.period, cliff = p?.cliff_installment >= 2 ? Math.min(p.cliff_installment, dates.length) : 1;
        dates.forEach((date, i) => {
            const each = amountOf(c);
            vestedExact = fadd(vestedExact, each);
            // Installments before the cliff vest at the cliff installment, all together.
            if (i + 1 < cliff) { exact.push({ date: dates[cliff - 1], amount: each, condition: c.id }); return; }
            exact.push({ date, amount: each, condition: c.id });
        });
        fired.set(c.id, dates.at(-1));
    };
    /** The dates `c` triggers on when the path reaches it after `after`, or { pending } / { problem }. */
    const datesOf = (c, after) => {
        const t = c.trigger ?? {};
        if (t.type === 'VESTING_START_DATE') return starts.has(c.id) ? [starts.get(c.id)] : { pending: 'start' };
        if (t.type === 'VESTING_EVENT') {
            if (!events.has(c.id)) return { pending: 'event' };
            const d = events.get(c.id);
            return after && d < after ? { problem: `the vesting event of ${c.id} on ${d} is before the condition before it (${after})` } : [d];
        }
        if (t.type === 'VESTING_SCHEDULE_ABSOLUTE') return validDate(t.date) ? [after && t.date < after ? after : t.date] : { problem: `${c.id} has no date` };
        if (t.type === 'VESTING_SCHEDULE_RELATIVE') {
            const anchor = fired.get(t.relative_to_condition_id);
            if (!anchor) return { problem: `${c.id} is relative to ${t.relative_to_condition_id}, which this path has not met` };
            const p = t.period, out = [];
            for (let k = 1; k <= p.occurrences; k++)
                out.push(p.type === 'DAYS' ? addDays(anchor, k * p.length) : monthsAfter(anchor, k * p.length, dayRule(p.day_of_month, startDay ?? parseDate(anchor).d)));
            return out;
        }
        return { problem: `${c.id} has a trigger this reader does not read (${t.type})` };
    };
    // The root: the first condition (OCF's explainer). A relative root has nothing to be relative to.
    let cur = conditions[0];
    const root = datesOf(cur, null);
    if (!Array.isArray(root)) {
        if (root.pending) return { tranches: [], pending: [{ condition: cur.id, kind: root.pending }], ended: null, problems };
        return { tranches: null, problems: [`vesting terms ${name}: ${root.problem}`] };
    }
    for (const [cond] of starts) if (cond !== cur.id && byId.get(cond)?.trigger?.type !== 'VESTING_START_DATE') problems.push(`a vesting start names condition ${cond}, which is not a start condition of ${name}`);
    startDay = parseDate(root[0]).d;
    give(cur, root);
    for (let guard = 0; guard < conditions.length + 1; guard++) {
        const next = cur.next_condition_ids ?? [];
        if (!next.length) { ended = fired.get(cur.id); break; }
        const after = fired.get(cur.id);
        let best = null;
        for (const id of next) {
            const c = byId.get(id), dates = datesOf(c, after);
            if (!Array.isArray(dates)) {
                if (dates.pending) pending.push({ condition: id, kind: dates.pending });
                else problems.push(`vesting terms ${name}: ${dates.problem}`);
                continue;
            }
            if (!best || dates[0] < best.dates[0]) best = { c, dates };
        }
        if (!best) break;
        // A condition taken ends what was pending before it: only one path is ever taken.
        pending.length = 0;
        cur = best.c;
        give(cur, best.dates);
    }
    if (fcmp(vestedExact, q) > 0) problems.push(`vesting terms ${name} vest more than the security's quantity`);
    const allocation = ALLOCATION_TYPES.includes(terms.allocation_type) ? terms.allocation_type : 'CUMULATIVE_ROUND_DOWN';
    if (terms.allocation_type !== allocation) problems.push(`vesting terms ${name} have allocation type ${terms.allocation_type}, read as CUMULATIVE_ROUND_DOWN`);
    const live = exact.filter(e => e.amount.n > 0n), whole = allocate(live.map(e => e.amount), allocation);
    // Tranches on one date (installments gathered at a cliff) are one tranche.
    const tranches = [];
    live.forEach((e, i) => {
        const last = tranches.at(-1);
        if (last && last.date === e.date && last.condition === e.condition) last.quantity += whole[i];
        else tranches.push({ date: e.date, quantity: whole[i], condition: e.condition });
    });
    return { tranches, pending, ended, problems };
}
/** How much of a schedule has vested on `on` (tranches on or before it), plus accelerations, never above `quantity`. */
export function vestedBy(schedule, on, { quantity, accelerations = [] } = {}) {
    if (!schedule?.tranches) return null;
    let v = schedule.tranches.filter(t => t.date <= on).reduce((a, t) => a + t.quantity, 0n);
    v += accelerations.filter(a => !a.date || a.date <= on).reduce((a, x) => a + x.quantity, 0n);
    return quantity !== undefined && v > quantity ? quantity : v;
}

// ── convertibles: SAFEs, notes, and their conversion mechanisms ─────────────────────────────────────────────────────
export const SAFE_TIMINGS = Object.freeze(['POST_MONEY', 'PRE_MONEY']);
export const DAY_COUNTS = Object.freeze(['ACTUAL_365', '30_360']);
export const COMPOUNDING = Object.freeze(['SIMPLE', 'COMPOUNDING']);
export const ACCRUAL_PERIODS = Object.freeze(['DAILY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL']);
export const INTEREST_PAYOUTS = Object.freeze(['DEFERRED', 'CASH']);
const PERIOD_MONTHS = { MONTHLY: 1, QUARTERLY: 3, SEMI_ANNUAL: 6, ANNUAL: 12 };

/**
 * A convertible issuance's terms as this module reads them, from the first conversion trigger that converts into a
 * future round (else the first): → { securityId, type, amount (fraction of money), currency, date, mechanism: { kind:
 * 'safe' | 'note' | 'fixed' | 'percent' | 'custom' | 'other', cap (fraction) | null, discount (fraction) | null, mfn,
 * timing, … }, trigger, convertsToFutureRound, proRata }.
 */
export function convertibleTerms(issuance) {
    const triggers = Array.isArray(issuance?.conversion_triggers) ? issuance.conversion_triggers : [];
    const trigger = triggers.find(t => t?.conversion_right?.converts_to_future_round) ?? triggers[0] ?? null;
    const m = trigger?.conversion_right?.conversion_mechanism ?? {};
    const money = x => (plain(x) ? fracOf(x.amount) : null);
    const pct = x => (x === undefined || x === null ? null : fracOf(x));
    const kind = { SAFE_CONVERSION: 'safe', CONVERTIBLE_NOTE_CONVERSION: 'note', FIXED_AMOUNT_CONVERSION: 'fixed', FIXED_PERCENT_OF_CAPITALIZATION_CONVERSION: 'percent', CUSTOM_CONVERSION: 'custom' }[m.type] ?? 'other';
    return {
        securityId: issuance?.security_id ?? null, tx: issuance?.id ?? null, stakeholder: issuance?.stakeholder_id ?? null, date: issuance?.date ?? null,
        type: issuance?.convertible_type ?? null, amount: money(issuance?.investment_amount), currency: issuance?.investment_amount?.currency ?? null,
        trigger: trigger ? { id: trigger.trigger_id ?? null, type: trigger.type ?? null, date: trigger.trigger_date ?? null, condition: trigger.trigger_condition ?? null } : null,
        convertsToFutureRound: trigger?.conversion_right?.converts_to_future_round === true,
        convertsToStockClass: trigger?.conversion_right?.converts_to_stock_class_id ?? null,
        proRata: issuance?.pro_rata ?? null, seniority: issuance?.seniority ?? null,
        mechanism: {
            kind, type: m.type ?? null,
            cap: money(m.conversion_valuation_cap), capCurrency: m.conversion_valuation_cap?.currency ?? null, discount: pct(m.conversion_discount), mfn: m.conversion_mfn === true,
            timing: m.conversion_timing ?? null,
            rates: Array.isArray(m.interest_rates) ? m.interest_rates : [], dayCount: m.day_count_convention ?? null, payout: m.interest_payout ?? null,
            accrual: m.interest_accrual_period ?? null, compounding: m.compounding_type ?? null,
            quantity: m.converts_to_quantity ?? null, percent: pct(m.converts_to_percent), description: m.custom_conversion_description ?? null,
            capitalizationDefinition: m.capitalization_definition ?? null,
        },
    };
}

/** The fraction of a year from `a` to `b` under a day count: actual days over 365, or the US 30/360 rule. */
export function yearFraction(a, b, dayCount) {
    if (dayCount === '30_360') {
        const p = parseDate(a), q = parseDate(b);
        const d1 = Math.min(p.d, 30), d2 = q.d === 31 && d1 === 30 ? 30 : q.d;
        return frac(BigInt(360 * (q.y - p.y) + 30 * (q.m - p.m) + (d2 - d1)), 360n);
    }
    return frac(BigInt(daysBetween(a, b)), 365n);
}
/**
 * The interest a note's mechanism accrues on `principal` (a fraction of money) from `from` to `to` (dates; the end
 * day not counted), → { interest (fraction), problems }. Each rate runs from its `accrual_start_date` to its
 * `accrual_end_date` (inclusive), or to the next rate's start when it states no end, inside the window. SIMPLE interest is the principal × rate × the year fraction.
 * COMPOUNDING adds the interest to the balance at the end of each accrual period counted from the rate's start, and a
 * part period at the end accrues simply. Money is kept to 10⁻⁸ at each compounding step (half up).
 */
export function accruedInterest(mechanism, principal, { from, to }) {
    const problems = [], { rates = [], dayCount, compounding, accrual } = mechanism ?? {};
    if (!DAY_COUNTS.includes(dayCount)) problems.push(`the day count convention ${dayCount} is not one this reader computes`);
    if (!COMPOUNDING.includes(compounding)) problems.push(`the compounding type ${compounding} is not one this reader computes`);
    if (compounding === 'COMPOUNDING' && !ACCRUAL_PERIODS.includes(accrual)) problems.push(`the accrual period ${accrual} is not one this reader computes`);
    if (problems.length || !validDate(from) || !validDate(to) || to <= from) return { interest: ZERO, problems };
    let balance = principal;
    const sorted = [...rates].filter(r => validDate(r?.accrual_start_date)).sort((a, b) => a.accrual_start_date.localeCompare(b.accrual_start_date));
    for (const [i, r] of sorted.entries()) {
        const rate = fracOf(r.rate);
        if (!rate) { problems.push(`the interest rate ${r.rate} is not a number`); continue; }
        const start = r.accrual_start_date > from ? r.accrual_start_date : from;
        // A rate with no end runs until the next rate starts: each rate is the one "accruing at the specified rate" from its start.
        const next = sorted[i + 1]?.accrual_start_date ?? null;
        const own = validDate(r.accrual_end_date) ? addDays(r.accrual_end_date, 1) : null;
        const endInclusive = [own, next].filter(Boolean).sort()[0] ?? null;
        const end = endInclusive && endInclusive < to ? endInclusive : to;
        if (end <= start) continue;
        if (compounding === 'SIMPLE') { balance = fadd(balance, fmul(fmul(principal, rate), yearFraction(start, end, dayCount))); continue; }
        // Compounding periods count from the rate's own start, so a window that opens mid-period ends that period first.
        const months = PERIOD_MONTHS[accrual], anchor = r.accrual_start_date, day = parseDate(anchor).d;
        const boundary = k => (accrual === 'DAILY' ? addDays(anchor, k) : monthsAfter(anchor, k * months, day));
        let k = 1, at = start;
        while (boundary(k) <= start) k++;
        for (let guard = 0; guard < 100000; guard++, k++) {
            const b = boundary(k);
            if (b > end) { balance = fadd(balance, fmul(fmul(balance, rate), yearFraction(at, end, dayCount))); break; }
            balance = frac(toScaled(fadd(balance, fmul(fmul(balance, rate), yearFraction(at, b, dayCount))), 'round'), unit());
            at = b;
            if (b === end) break;
        }
    }
    return { interest: fsub(balance, principal), problems };
}
/**
 * What a convertible converts on `on`: its investment, plus a note's deferred interest to that day (interest paid in
 * cash does not convert). → { amount (fraction), interest (fraction), problems }.
 */
export function conversionAmount(terms, on) {
    const principal = terms.amount ?? ZERO;
    if (terms.mechanism.kind !== 'note') return { amount: principal, interest: ZERO, problems: [] };
    const { interest, problems } = accruedInterest(terms.mechanism, principal, { from: terms.date, to: on });
    return { amount: terms.mechanism.payout === 'CASH' ? principal : fadd(principal, interest), interest, problems };
}

// ── valuations: 409A ────────────────────────────────────────────────────────────────────────────────────────────────
/** The months OCF readers of a 409A appraisal commonly allow (Treas. Reg. § 1.409A-1(b)(5)(iv)(B)(2)(i): an appraisal
 * "as of a date no more than 12 months before" the grant, for the presumption of reasonableness). */
export const APPRAISAL_MONTHS = 12;
/** OCF VALUATION items as read: { id, stockClass, price (fraction), currency, effective, provider, boardApproval }. */
export function valuationsOf(items = []) {
    return items.filter(v => v?.object_type === 'VALUATION').map(v => ({
        id: v.id, stockClass: v.stock_class_id ?? null, price: fracOf(v.price_per_share?.amount), currency: v.price_per_share?.currency ?? null,
        effective: validDate(v.effective_date) ? v.effective_date : null, provider: v.provider ?? null, boardApproval: v.board_approval_date ?? null, type: v.valuation_type ?? null,
    })).sort((a, b) => String(a.effective).localeCompare(String(b.effective)));
}
/** The valuation in effect for a class on a date: the latest effective on or before it, or null. */
export function valuationOn(valuations, stockClass, date) {
    return [...valuations].reverse().find(v => v.stockClass === stockClass && v.effective && v.effective <= date) ?? null;
}
/**
 * Each option or stock appreciation right against the 409A valuation of its class on its grant date: → [{ securityId,
 * tx, stakeholder, date, price, valuation, state: 'at-or-above' | 'below' | 'no-valuation' | 'appraisal-older' |
 * 'no-price' }]. `appraisal-older`: the valuation in effect was effective more than APPRAISAL_MONTHS before the grant.
 * A unit (an RSU) has no exercise price and is not listed. It says what the files show, not what the tax law decides.
 */
export function grantPricing(grants, valuations) {
    const out = [];
    for (const g of grants) {
        const price = fracOf((g.exercise_price ?? g.base_price)?.amount);
        if (g.compensation_type === 'RSU') continue;
        const v = valuationOn(valuations, g.stock_class_id, g.date);
        const row = { securityId: g.security_id, tx: g.id, stakeholder: g.stakeholder_id, date: g.date, price, currency: (g.exercise_price ?? g.base_price)?.currency ?? null, valuation: v };
        if (!price) out.push({ ...row, state: 'no-price' });
        else if (!v) out.push({ ...row, state: 'no-valuation' });
        else if (monthsAfter(v.effective, APPRAISAL_MONTHS, parseDate(v.effective).d) < g.date) out.push({ ...row, state: 'appraisal-older' });
        else out.push({ ...row, state: v.price && fcmp(price, v.price) < 0 ? 'below' : 'at-or-above' });
    }
    return out;
}

// ── what falls due ──────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What the cap table's instruments make fall due between `from` and `to`, in the shape `deadlines()` returns
 * (docs/company-substrate.md § how an area joins the company; `source: 'equity'`): each note's or convertible's dated
 * trigger (its maturity), each option's and warrant's expiry, and the day each class's latest 409A valuation is
 * APPRAISAL_MONTHS old (a grant after it is priced without a current appraisal). `cap`: readCapTable's result, with
 * `dir`, the folder the entries ref.
 */
export function equityDeadlines(cap, { from, to }) {
    const out = [], names = new Map((cap?.stakeholders ?? []).map(s => [s.id, s.name])), classes = new Map((cap?.stockClasses ?? []).map(c => [c.id, c.name]));
    const push = (key, date, name, note) => {
        if (validDate(date) && date >= from && date <= to)
            out.push({ key: `equity:${key}:${date}`, id: key, date, name, jurisdiction: '', jurisdictionName: null, authority: null, url: null, amount: null, note, sources: [], applies: 'yes', source: 'equity', ref: cap?.dir ?? null });
    };
    for (const s of cap?.securities ?? []) {
        const i = s.issuance ?? {}, who = names.get(s.stakeholder) ?? s.stakeholder, id = i.custom_id ?? s.tx;
        if (s.kind === 'convertible')
            for (const t of i.conversion_triggers ?? []) push(`${id}-${t.trigger_id}`, t.trigger_date ?? t.start_date, `${id} of ${who}: ${t.nickname ?? t.type}`, t.trigger_description ?? null);
        if (s.kind === 'equity-compensation') push(`${id}-expires`, i.expiration_date, `${id} of ${who} expires`, null);
        if (s.kind === 'warrant') push(`${id}-expires`, i.warrant_expiration_date, `warrant ${id} of ${who} expires`, null);
    }
    const latest = new Map();
    for (const v of cap?.valuations ?? []) if (v.effective) latest.set(v.stockClass, v);
    for (const [k, v] of latest) push(`409a-${k}`, monthsAfter(v.effective, APPRAISAL_MONTHS, parseDate(v.effective).d), `the 409A of ${classes.get(k) ?? k} is ${APPRAISAL_MONTHS} months old`, 'A grant after this day is priced on an appraisal more than 12 months old (Treas. Reg. § 1.409A-1(b)(5)(iv)(B)(2)(i)). Not tax advice.');
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

// ── a priced round, pro forma ───────────────────────────────────────────────────────────────────────────────────────
/**
 * The round a `<Round>` declares (docs/formats.md § companies, "a round, pro forma"), read from the company document
 * (`{ name, date, preMoney, raise, currency, poolTarget, poolTopUp, pricePlaces, stockClass, investments: [{
 * stakeholder, amount, instrument }] }`): → { name, date, preMoney (fraction), currency, poolTarget (fraction) | null,
 * poolIncrease (fraction of shares) | null, pricePlaces, stockClass, investments: [{ holder, amount (fraction),
 * instrument }] } or { problems }. `raise` with no investment named is one line, "new investors".
 */
export function roundOf(r) {
    const problems = [];
    if (!plain(r)) return { problems: ['a round is an object'] };
    const given = v => v !== undefined && v !== null && v !== '';
    const preMoney = fracOf(r.preMoney), name = text(r.name) ? r.name.trim() : 'the round';
    if (!text(r.name)) problems.push('a round needs a name');
    if (!preMoney || preMoney.n <= 0n) problems.push(`${name}: the pre-money valuation is a positive number`);
    if (given(r.date) && !validDate(r.date)) problems.push(`${name}: its date is a date (YYYY-MM-DD)`);
    const poolTarget = given(r.poolTarget) ? fracOf(r.poolTarget) : null;
    if (given(r.poolTarget) && (!poolTarget || poolTarget.n < 0n || fcmp(poolTarget, ONE_F) >= 0)) problems.push(`${name}: the pool target is a fraction from 0 to 1 (0.10 for 10%)`);
    const poolTopUp = given(r.poolTopUp) ? fracOf(r.poolTopUp) : null;
    if (given(r.poolTopUp) && (!poolTopUp || poolTopUp.n < 0n)) problems.push(`${name}: the pool top-up is a number of shares, zero or more`);
    if (poolTarget && poolTopUp) problems.push(`${name}: name a pool target or a pool top-up, not both`);
    let investments = (Array.isArray(r.investments) ? r.investments : []).map((x, i) => {
        const amount = fracOf(x?.amount);
        if (!text(x?.stakeholder)) problems.push(`${name}: investment ${i + 1} names no stakeholder`);
        if (!amount || amount.n <= 0n) problems.push(`${name}: investment ${i + 1} is a positive amount`);
        return { holder: String(x?.stakeholder ?? '').trim(), amount: amount ?? ZERO, instrument: text(x?.instrument) ? x.instrument.trim() : null };
    });
    // `raise` is the round's new money: its investments add up to it, or, with none named, it is one line.
    const raise = given(r.raise) ? fracOf(r.raise) : null;
    if (given(r.raise) && (!raise || raise.n <= 0n)) problems.push(`${name}: the raise is a positive amount`);
    else if (raise && investments.length && fcmp(investments.reduce((a, x) => fadd(a, x.amount), ZERO), raise) !== 0) problems.push(`${name}: its investments add up to ${decimalText(investments.reduce((a, x) => fadd(a, x.amount), ZERO), 2)}, not the raise of ${decimalText(raise, 2)}`);
    else if (raise && !investments.length) investments = [{ holder: 'new investors', amount: raise, instrument: null }];
    const places = r.pricePlaces === undefined || r.pricePlaces === null ? 4 : Number(r.pricePlaces);
    if (!Number.isInteger(places) || places < 0 || places > 8) problems.push(`${name}: pricePlaces is a whole number from 0 to 8`);
    if (problems.length) return { problems };
    return { name, date: r.date ?? null, preMoney, currency: r.currency ?? null, poolTarget, poolIncrease: poolTopUp, pricePlaces: places, stockClass: text(r.stockClass) ? r.stockClass.trim() : `${name} Preferred`, investments, problems };
}
/** The problems of a company's `rounds` as sentences (company.js `validateCompany` joins them). */
export function validateRounds(c) {
    if (c?.rounds === undefined) return [];
    if (!Array.isArray(c.rounds)) return ['rounds must be a list.'];
    return c.rounds.flatMap(r => roundOf(r).problems.map(p => `${p}.`));
}

/**
 * A priced round's pro-forma cap table: the round price, each SAFE's and note's conversion, the pool's increase, the
 * new investors' shares, and every holder's part of the fully diluted total after it.
 *
 *   cap       readCapTable's result (holders, pool, totals, convertibles with their `issuance`)
 *   round     roundOf(…) of the company's `<Round>`
 *
 * The algebra, exact before rounding (F: the fully diluted shares before the round, U: the unissued pool, V: the
 * pre-money valuation, I: the new money):
 *   the price P = V / N, N the pre-money fully diluted shares: F + the pool increase X + the conversion shares S;
 *   a pool target t of the post-money fully diluted total: U + X = t · N · (V + I) / V (no increase when U is enough);
 *   a convertible converts at the lower of its cap price and its discount price (P × (1 − discount); P with neither):
 *     a post-money SAFE's cap price is cap / (F + S) (the company capitalization of the YC post-money SAFE: every
 *     share, option, warrant, the pool before the increase, and the converting securities), so it holds amount / cap
 *     of that capitalization; a pre-money SAFE's and a note's cap price is cap / (F + X), before the converting
 *     securities (OCF 1.2.0 states no timing for a note's cap: it is read as a pre-money cap);
 *   an MFN SAFE takes the lowest cap and the highest discount of the SAFEs issued after it.
 * Each convertible's choice (cap or discount) is fixed, the linear equations are solved, and the choices are checked
 * again until none changes. Then: the price is rounded down to `pricePlaces` decimals (4 by default), each
 * conversion price likewise, each conversion and each investment buys whole shares (rounded down: no fractional
 * shares), and the pool increase is whole shares rounded up.
 *
 * → { price, exactPrice, postMoney, poolIncrease, conversions: [{ holder, kind, amount, interest, basis: 'cap' |
 * 'discount' | 'round', price, shares }], investments: [{ holder, amount, price, shares }], table: [{ holder, before,
 * after, pct }], totals: { before, after, pool }, notConverted: [{ holder, why }], readings: [sentence], problems }.
 * Shares and money are BigInt at SCALE; percentages numbers. It is a model of the stated terms, not legal or tax advice.
 */
export function proFormaRound(cap, round, { on = null } = {}) {
    const problems = [...(round.problems ?? [])], readings = [], notConverted = [];
    if (problems.length) return { problems };
    const closes = round.date ?? on;
    const F = fq(cap.totals?.fullyDiluted ?? 0n), U = fq(cap.totals?.pool ?? 0n), V = round.preMoney;
    const I = round.investments.reduce((a, x) => fadd(a, x.amount), ZERO);
    // The convertibles that convert into this round, with their amounts on the closing day.
    const all = (cap.convertibles ?? []).map(c => ({ c, t: convertibleTerms(c.issuance) })).sort((a, b) => String(a.t.date).localeCompare(String(b.t.date)));
    const live = [];
    for (const { c, t } of all) {
        const holder = c.stakeholder;
        if (round.currency && t.currency && t.currency !== round.currency) { notConverted.push({ holder, why: `invested in ${t.currency}, the round is in ${round.currency}` }); continue; }
        if (!t.convertsToFutureRound) { notConverted.push({ holder, why: 'its conversion trigger does not convert into a future round' }); continue; }
        if (!['safe', 'note', 'fixed', 'percent'].includes(t.mechanism.kind)) { notConverted.push({ holder, why: t.mechanism.kind === 'custom' ? `its terms are custom words (${t.mechanism.description ?? ''}): the shares they give are not computed` : `its conversion mechanism ${t.mechanism.type} is not one this model computes` }); continue; }
        let { cap: capV, discount } = t.mechanism, timing = t.mechanism.kind === 'note' ? 'PRE_MONEY' : t.mechanism.timing;
        if (t.mechanism.mfn) {
            // A cap taken from a later SAFE comes with that SAFE's timing.
            const later = all.filter(x => x.t.date > t.date && x.t.mechanism.kind === 'safe');
            for (const x of later) {
                if (x.t.mechanism.cap && (!capV || fcmp(x.t.mechanism.cap, capV) < 0)) { capV = x.t.mechanism.cap; timing = x.t.mechanism.timing; }
                if (x.t.mechanism.discount && (!discount || fcmp(x.t.mechanism.discount, discount) > 0)) discount = x.t.mechanism.discount;
            }
            readings.push(`${holder}'s SAFE is MFN: it takes the best cap (with its timing) and discount of the SAFEs issued after it`);
        }
        if (t.mechanism.kind === 'safe' && capV && !SAFE_TIMINGS.includes(timing)) { notConverted.push({ holder, why: 'its cap is not stated as pre- or post-money (conversion_timing)' }); continue; }
        if (t.mechanism.kind === 'percent') timing = 'POST_MONEY';
        const { amount, interest, problems: p } = conversionAmount(t, closes ?? t.date);
        if (p.length) { notConverted.push({ holder, why: p.join('; ') }); continue; }
        live.push({ holder, terms: t, amount, interest, cap: capV, discount, timing, kind: t.mechanism.kind });
    }
    // The choice of each: 'cap' where it has a cap, else 'discount' (which is the round price with no discount).
    for (const x of live) x.basis = x.kind === 'fixed' ? 'fixed' : x.kind === 'percent' ? 'percent' : x.cap ? 'cap' : 'discount';
    const solve = () => {
        let alpha = ZERO, beta = ZERO, gamma = ZERO, Q = ZERO;
        for (const x of live) {
            if (x.basis === 'fixed') Q = fadd(Q, fracOf(x.terms.mechanism.quantity) ?? ZERO);
            else if (x.basis === 'percent') gamma = fadd(gamma, x.terms.mechanism.percent ?? ZERO);
            else if (x.basis === 'discount') alpha = fadd(alpha, fdiv(x.amount, fmul(V, fsub(ONE_F, x.discount ?? ZERO))));
            else if (x.timing === 'POST_MONEY') gamma = fadd(gamma, fdiv(x.amount, x.cap));
            else beta = fadd(beta, fdiv(x.amount, x.cap));
        }
        const attempt = (k, x0) => {
            // N[(1−k)(1−γ) − α − βk] = (F + x0)(1 − γ) + β(F + x0) + γF + Q
            const lhs = fsub(fsub(fmul(fsub(ONE_F, k), fsub(ONE_F, gamma)), alpha), fmul(beta, k));
            if (lhs.n <= 0n) return null;
            const rhs = fadd(fadd(fadd(fmul(fadd(F, x0), fsub(ONE_F, gamma)), fmul(beta, fadd(F, x0))), fmul(gamma, F)), Q);
            const N = fdiv(rhs, lhs), X = fadd(fmul(k, N), x0);
            return { N, X, S: fsub(fsub(N, F), X) };
        };
        if (round.poolTarget) {
            const k = fdiv(fmul(round.poolTarget, fadd(V, I)), V), sol = attempt(k, frac(-U.n, U.d));
            if (sol && sol.X.n >= 0n) return { ...sol, alpha, beta, gamma };
            const none = attempt(ZERO, ZERO);
            return none && { ...none, alpha, beta, gamma, enough: true };
        }
        const sol = attempt(ZERO, round.poolIncrease ?? ZERO);
        return sol && { ...sol, alpha, beta, gamma };
    };
    let sol = null;
    for (let i = 0; i < 64; i++) {
        sol = solve();
        if (!sol) return { problems: ['the round\'s terms leave no price: the converting securities and the pool take the whole company'] };
        const P = fdiv(V, sol.N);
        let changed = false;
        for (const x of live) {
            if (x.basis === 'fixed' || x.basis === 'percent' || !x.cap) continue;
            const capPrice = fdiv(x.cap, x.timing === 'POST_MONEY' ? fadd(F, sol.S) : fadd(F, sol.X));
            const discPrice = fmul(P, fsub(ONE_F, x.discount ?? ZERO));
            const want = fcmp(discPrice, capPrice) < 0 ? 'discount' : 'cap';
            if (want !== x.basis) { x.basis = want; changed = true; }
        }
        if (!changed) break;
        if (i === 63) problems.push('the conversion choices did not settle: the figures are the last ones tried');
    }
    const exactPrice = fdiv(V, sol.N), price = placesOf(exactPrice, round.pricePlaces, 'floor');
    if (price.n <= 0n) return { problems: [`the price rounds to 0 at ${round.pricePlaces} decimals`] };
    const sharesFor = (money, p) => wholeOf(fdiv(money, p), 'floor');
    const conversions = live.map(x => {
        let p, shares;
        if (x.basis === 'fixed') { shares = wholeOf(fracOf(x.terms.mechanism.quantity) ?? ZERO, 'floor'); p = shares ? fdiv(x.amount, fq(shares)) : null; }
        else if (x.basis === 'percent') { shares = wholeOf(fmul(x.terms.mechanism.percent, fadd(F, sol.S)), 'floor'); p = shares ? fdiv(x.amount, fq(shares)) : null; }
        else {
            const exact = x.basis === 'cap' ? fdiv(x.cap, x.timing === 'POST_MONEY' ? fadd(F, sol.S) : fadd(F, sol.X)) : fmul(exactPrice, fsub(ONE_F, x.discount ?? ZERO));
            p = placesOf(x.basis === 'cap' ? exact : fmul(price, fsub(ONE_F, x.discount ?? ZERO)), round.pricePlaces, 'floor');
            shares = p.n > 0n ? sharesFor(x.amount, p) : 0n;
        }
        const basis = x.basis === 'discount' && !x.discount ? 'round' : x.basis;
        return { holder: x.holder, kind: x.kind, timing: x.timing, amount: toScaled(x.amount, 'round'), interest: toScaled(x.interest, 'round'), basis, price: p ? toScaled(p, 'round') : null, shares, securityId: x.terms.securityId };
    });
    const investments = round.investments.map(x => ({ holder: x.holder, instrument: x.instrument ?? round.stockClass, amount: toScaled(x.amount, 'round'), price: toScaled(price, 'round'), shares: sharesFor(x.amount, price) }));
    const poolIncrease = sol.enough ? 0n : wholeOf(sol.X, 'ceil');
    if (sol.enough) readings.push('the unissued pool already meets the target: no increase');
    // The table after: every holder's shares before, what the round adds, and the pool.
    const rows = new Map();
    const row = name => { if (!rows.has(name)) rows.set(name, { holder: name, before: 0n, added: 0n }); return rows.get(name); };
    for (const h of cap.holders ?? []) row(h.name).before += h.fullyDiluted;
    for (const c of conversions) row(c.holder).added += c.shares;
    for (const x of investments) row(x.holder).added += x.shares;
    const poolBefore = cap.totals?.pool ?? 0n, poolAfter = poolBefore + poolIncrease;
    const after = [...rows.values()].reduce((a, r) => a + r.before + r.added, 0n) + poolAfter;
    const pct = q => (after === 0n ? 0 : Number((q * 1000000n) / after) / 10000);
    const table = [...rows.values()].map(r => ({ ...r, after: r.before + r.added, pct: pct(r.before + r.added) })).sort((a, b) => (b.after > a.after ? 1 : b.after < a.after ? -1 : a.holder.localeCompare(b.holder)));
    readings.push(`the price is rounded down to ${round.pricePlaces} decimals; each conversion and investment buys whole shares, rounded down; the pool increase is rounded up`);
    if (live.some(x => x.kind === 'note')) readings.push('a note converts its principal and the interest deferred to the closing day; its cap is read as a pre-money cap');
    return {
        name: round.name, date: closes, currency: round.currency, stockClass: round.stockClass,
        price: toScaled(price, 'round'), exactPrice, postMoney: toScaled(fmul(price, fq(after)), 'round'), preMoney: toScaled(V, 'round'), newMoney: toScaled(I, 'round'),
        poolIncrease, conversions, investments, table, totals: { before: cap.totals?.fullyDiluted ?? 0n, after, pool: poolAfter, poolPct: pct(poolAfter) },
        notConverted, readings, problems,
    };
}

// ── what the app writes (OCF 1.2.0 objects) ─────────────────────────────────────────────────────────────────────────
const money = (amount, currency) => ({ amount: String(amount), currency });
const NEXT_FINANCING = 'Converts at the next equity financing, as the instrument defines it.';
/**
 * A SAFE: an investment that converts at the next equity financing on its stated cap, discount and MFN, and whether
 * the cap is pre- or post-money (OCF SAFE_CONVERSION). Only the terms given are written: no cap, discount or timing
 * is invented. `condition`: the instrument's words for when it converts.
 */
export function safeIssuanceItem({ id, securityId, customId, date, stakeholderId, amount, currency, cap = null, discount = null, mfn = false, timing = null, proRata = null, condition = null }) {
    return {
        object_type: 'TX_CONVERTIBLE_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId,
        convertible_type: 'SAFE', investment_amount: money(amount, currency), seniority: 1, ...(proRata ? { pro_rata: String(proRata) } : {}),
        conversion_triggers: [{
            trigger_id: `${id}-next-financing`, nickname: 'next equity financing', type: 'AUTOMATIC_ON_CONDITION', trigger_condition: String(condition ?? '').trim() || NEXT_FINANCING,
            conversion_right: {
                type: 'CONVERTIBLE_CONVERSION_RIGHT', converts_to_future_round: true,
                conversion_mechanism: { type: 'SAFE_CONVERSION', conversion_mfn: !!mfn, ...(cap !== null ? { conversion_valuation_cap: money(cap, currency) } : {}), ...(discount !== null ? { conversion_discount: String(discount) } : {}), ...(timing ? { conversion_timing: timing } : {}) },
            },
        }],
        security_law_exemptions: [],
    };
}
/**
 * A convertible note: principal, interest (rate from the issuance date, day count, simple or compounding, the accrual
 * period, deferred or paid in cash), and the cap and discount it converts on at the next financing (OCF
 * CONVERTIBLE_NOTE_CONVERSION). A maturity date adds an elective conversion from that day (ELECTIVE_IN_RANGE to
 * `maturityEnd`, else the same day): what happens at maturity is the instrument's, and the person's words say it.
 */
export function noteIssuanceItem({ id, securityId, customId, date, stakeholderId, amount, currency, rate, dayCount = 'ACTUAL_365', compounding = 'SIMPLE', accrual = 'ANNUAL', payout = 'DEFERRED', cap = null, discount = null, mfn = false, maturity = null, condition = null }) {
    const mechanism = {
        type: 'CONVERTIBLE_NOTE_CONVERSION', interest_rates: [{ rate: String(rate), accrual_start_date: date }], day_count_convention: dayCount,
        interest_payout: payout, interest_accrual_period: accrual, compounding_type: compounding,
        ...(cap !== null ? { conversion_valuation_cap: money(cap, currency) } : {}), ...(discount !== null ? { conversion_discount: String(discount) } : {}), ...(mfn ? { conversion_mfn: true } : {}),
    };
    return {
        object_type: 'TX_CONVERTIBLE_ISSUANCE', id, security_id: securityId, custom_id: customId, date, stakeholder_id: stakeholderId,
        convertible_type: 'NOTE', investment_amount: money(amount, currency), seniority: 1,
        conversion_triggers: [
            { trigger_id: `${id}-next-financing`, nickname: 'next equity financing', type: 'AUTOMATIC_ON_CONDITION', trigger_condition: String(condition ?? '').trim() || NEXT_FINANCING, conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', converts_to_future_round: true, conversion_mechanism: mechanism } },
            ...(maturity ? [{ trigger_id: `${id}-maturity`, nickname: 'maturity', type: 'ELECTIVE_IN_RANGE', start_date: maturity, end_date: maturity, conversion_right: { type: 'CONVERTIBLE_CONVERSION_RIGHT', converts_to_future_round: false, conversion_mechanism: mechanism } }] : []),
        ],
        security_law_exemptions: [],
    };
}
/** A 409A valuation of a stock class (OCF VALUATION): the price per share, the day it is effective, who gave it. */
export const valuationItem = ({ id, stockClassId, price, currency, effective, provider = null, boardApproval = null }) => ({
    object_type: 'VALUATION', id, stock_class_id: stockClassId, valuation_type: '409A', price_per_share: money(price, currency), effective_date: effective,
    ...(provider ? { provider: String(provider).trim() } : {}), ...(boardApproval ? { board_approval_date: boardApproval } : {}),
});
/** A vesting event of a security: the condition it meets, on its date (OCF TX_VESTING_EVENT). */
export const vestingEventItem = ({ id, securityId, date, conditionId }) => ({ object_type: 'TX_VESTING_EVENT', id, security_id: securityId, date, vesting_condition_id: conditionId });
/** An option exercise (OCF TX_EQUITY_COMPENSATION_EXERCISE): the shares exercised and the securities it results in. */
export const exerciseItem = ({ id, securityId, date, quantity, resultingIds, consideration = null }) => ({ object_type: 'TX_EQUITY_COMPENSATION_EXERCISE', id, security_id: securityId, date, quantity: String(quantity), resulting_security_ids: resultingIds, ...(consideration ? { consideration_text: consideration } : {}) });
/** A warrant exercise (OCF TX_WARRANT_EXERCISE): the trigger it exercises on, and the securities it results in. */
export const warrantExerciseItem = ({ id, securityId, date, triggerId, resultingIds, consideration = null }) => ({ object_type: 'TX_WARRANT_EXERCISE', id, security_id: securityId, date, trigger_id: triggerId, resulting_security_ids: resultingIds, ...(consideration ? { consideration_text: consideration } : {}) });
/** A financing (OCF FINANCING): its name, date and the issuances it is made of. */
export const financingItem = ({ id, name, date, issuanceIds }) => ({ object_type: 'FINANCING', id, name: String(name).trim(), date, issuance_ids: issuanceIds });

/** Quantity text for a file (whole shares print with no decimals). */
export const quantityText = q => formatQuantity(q, 0).replace(/,/g, '');
/** A fraction of money as decimal text for a file (two decimals at least, as many as it has to 10⁻⁸). */
export const moneyText = f => formatQuantity(toScaled(f, 'round'), 2).replace(/,/g, '');
