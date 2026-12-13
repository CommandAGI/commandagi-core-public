/**
 * US PAYROLL WITHHOLDINGS, TAX FILINGS & LABOR MANAGEMENT (docs/formats.md § companies, "people operations").
 *
 * Pure domain module: no DOM, no storage, no network, zero external dependencies.
 *
 * 1. US Payroll Withholding Engine (2026):
 *    - IRS Publication 15-T percentage-method Federal Income Tax withholding (`single`, `married-joint`,
 *      `head-of-household`, W-4 adjustments: `otherIncome`, `deductions`, `dependentsCredit`, `extraWithholding`,
 *      `multipleJobs`, `exempt`; pay frequencies: `weekly` 52, `biweekly` 26, `semimonthly` 24, `monthly` 12).
 *    - FICA & employer taxes: Social Security (6.2% EE + 6.2% ER, capped at $176,100 YTD wage base), Medicare
 *      (1.45% EE + 1.45% ER, plus 0.9% employee-only Additional Medicare above $200,000 YTD), FUTA (0.6% ER on
 *      first $7,000 YTD), configurable SUTA (`sutaRate`, `sutaWageBase`).
 *    - State income tax withholding: progressive `CA` (+ 1.2% CA SDI) and `NY`; flat `IL` (4.95%), `MA` (5.0%),
 *      `CO` (4.4%); no-income-tax `TX`, `FL`, `WA`, `NV`, `WY`, `SD`, `TN`, `AK`, `NH`; explicit `unknown` status
 *      and warning for any unsupported state code (never silently guessing 0).
 *    - Pre-tax deductions (`health`, `dental`, `vision`, `hsa`, `commuter` are Sec 125 FICA/FIT/SIT-exempt;
 *      `401k` is FIT/SIT-exempt and FICA-taxable) and post-tax deductions (`roth-401k`, `garnishment`, `other`).
 *    - Balanced multi-line hledger journal entries (`detailedPayrollJournalEntry`) splitting wages, employer taxes,
 *      withholding/FICA/benefit liability accounts, and net cash — strictly refusing SSNs, bank/routing numbers,
 *      IBANs, and dates of birth via `privacyProblems`.
 *    - Quarterly Form 941 (`summarizeForm941`), annual W-2 (`summarizeW2`), and annual 1099-NEC (`summarize1099NEC`,
 *      $600 filing threshold) summaries.
 *
 * 2. Labor Management Engine:
 *    - Shift schedules (`commandagi-shift`), timecards (`commandagi-timecard`), and leave requests (`commandagi-leave`).
 *    - Overtime & break compliance (`computeLaborHours`):
 *      - `US` (FLSA): weekly worked hours > 40 at 1.5x.
 *      - `US-CA` (California): daily > 8h at 1.5x, daily > 12h at 2.0x, 7th consecutive workday in a workweek
 *        (first 8h at 1.5x, > 8h at 2.0x), weekly regular > 40h at 1.5x, plus meal-break compliance check
 *        (flags missed 30-min unpaid meal break when shift > 5h and adds 1h meal-penalty pay per workday).
 *    - PTO / leave accrual & balances (`computeLeaveBalances`).
 *    - Labor cost rollups (`laborCostSummary`) by department and role.
 *    - Direct bridge: approved timecards automatically populate regular/OT/DT/meal-penalty pay lines for hourly
 *      workers inside `computePayrollRun`.
 *
 * Not tax or legal advice; nothing here submits, files, pays or sends.
 */
import { validDate, parseDate, weekday, parseQuantity, formatQuantity, postingLine, fileStem } from './company.js';
import { privacyProblems, NOT_ADVICE } from './company-people.js';

// ── formats & vocabularies ──────────────────────────────────────────────────────────────────────────────────────────
export const TIMECARD_FORMAT = 'commandagi-timecard';
export const SHIFT_FORMAT = 'commandagi-shift';
export const LEAVE_FORMAT = 'commandagi-leave';
export const TIMECARD_EXT = '.timecard.json';
export const SHIFT_EXT = '.shift.json';
export const LEAVE_EXT = '.leave.json';

export const TIMECARD_STATUSES = Object.freeze(['draft', 'submitted', 'approved', 'rejected']);
export const SHIFT_STATUSES = Object.freeze(['scheduled', 'confirmed', 'completed', 'cancelled']);
export const LEAVE_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'cancelled']);
export const LEAVE_KINDS = Object.freeze(['pto', 'sick', 'vacation', 'personal', 'bereavement', 'parental', 'unpaid', 'other']);

export const FILING_STATUSES = Object.freeze(['single', 'married-joint', 'head-of-household']);
export const PAY_FREQUENCIES = Object.freeze({ weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 });
export const PRETAX_KINDS = Object.freeze(['health', 'dental', 'vision', '401k', 'hsa', 'commuter']);
export const FICA_EXEMPT_PRETAX = Object.freeze(new Set(['health', 'dental', 'vision', 'hsa', 'commuter']));
export const POSTTAX_KINDS = Object.freeze(['roth-401k', 'garnishment', 'other']);

export const DETAILED_PAYROLL_ACCOUNTS = Object.freeze({
    wages: 'Expenses:Salaries and Wages',
    employerTaxes: 'Expenses:Taxes and Licenses',
    federalWithholding: 'Liabilities:Payroll Liabilities:Federal Withholding',
    stateWithholding: 'Liabilities:Payroll Liabilities:State Withholding',
    fica: 'Liabilities:Payroll Liabilities:FICA',
    employerTaxesPayable: 'Liabilities:Payroll Liabilities:Employer Taxes',
    benefits: 'Liabilities:Payroll Liabilities:Benefits',
    otherDeductions: 'Liabilities:Payroll Liabilities:Deductions',
    cash: 'Assets:Cash',
});

// ── 2026 US tax parameters ──────────────────────────────────────────────────────────────────────────────────────────
export const SS_RATE = 0.062;
export const SS_WAGE_BASE_2026 = 176100;
export const MEDICARE_RATE = 0.0145;
export const ADDITIONAL_MEDICARE_RATE = 0.009;
export const ADDITIONAL_MEDICARE_THRESHOLD = 200000;
export const FUTA_RATE = 0.006;
export const FUTA_WAGE_BASE = 7000;
export const CA_SDI_RATE = 0.012;
export const FORM_1099_NEC_THRESHOLD = 600;

/** 2026 IRS Publication 15-T percentage-method standard deductions and progressive brackets (annual). */
export const FEDERAL_2026 = Object.freeze({
    standardDeduction: Object.freeze({
        single: 16100,
        'married-joint': 32200,
        'head-of-household': 24150,
    }),
    brackets: Object.freeze({
        single: Object.freeze([
            [0, 0.10],
            [12400, 0.12],
            [50400, 0.22],
            [105700, 0.24],
            [201775, 0.32],
            [256225, 0.35],
            [640600, 0.37],
        ]),
        'married-joint': Object.freeze([
            [0, 0.10],
            [24800, 0.12],
            [100800, 0.22],
            [211400, 0.24],
            [403550, 0.32],
            [512450, 0.35],
            [768700, 0.37],
        ]),
        'head-of-household': Object.freeze([
            [0, 0.10],
            [17700, 0.12],
            [67450, 0.22],
            [105700, 0.24],
            [201775, 0.32],
            [256200, 0.35],
            [640600, 0.37],
        ]),
    }),
});

export const NO_INCOME_TAX_STATES = Object.freeze(['TX', 'FL', 'WA', 'NV', 'WY', 'SD', 'TN', 'AK', 'NH']);
export const FLAT_INCOME_TAX_STATES = Object.freeze({ IL: 0.0495, MA: 0.05, CO: 0.044 });
export const PROGRESSIVE_INCOME_TAX_STATES = Object.freeze({
    CA: Object.freeze({
        standardDeduction: Object.freeze({ single: 5706, 'married-joint': 11412, 'head-of-household': 11412 }),
        brackets: Object.freeze({
            single: Object.freeze([
                [0, 0.01], [10756, 0.02], [25499, 0.04], [40245, 0.06], [55866, 0.08],
                [70606, 0.093], [360659, 0.103], [432787, 0.113], [721314, 0.123], [1000000, 0.133],
            ]),
            'married-joint': Object.freeze([
                [0, 0.01], [21512, 0.02], [50998, 0.04], [80490, 0.06], [111732, 0.08],
                [141212, 0.093], [721318, 0.103], [865574, 0.113], [1442628, 0.123], [2000000, 0.133],
            ]),
            'head-of-household': Object.freeze([
                [0, 0.01], [21527, 0.02], [51000, 0.04], [65744, 0.06], [81364, 0.08],
                [96107, 0.093], [490493, 0.103], [588593, 0.113], [980987, 0.123], [1000000, 0.133],
            ]),
        }),
        sdiRate: CA_SDI_RATE,
    }),
    NY: Object.freeze({
        standardDeduction: Object.freeze({ single: 8000, 'married-joint': 16050, 'head-of-household': 11200 }),
        brackets: Object.freeze({
            single: Object.freeze([
                [0, 0.04], [8500, 0.045], [11700, 0.0525], [13900, 0.055],
                [80650, 0.06], [215400, 0.0685], [1077550, 0.0965], [5000000, 0.103], [25000000, 0.109],
            ]),
            'married-joint': Object.freeze([
                [0, 0.04], [17150, 0.045], [23600, 0.0525], [27900, 0.055],
                [161550, 0.06], [323200, 0.0685], [2155350, 0.0965], [5000000, 0.103], [25000000, 0.109],
            ]),
            'head-of-household': Object.freeze([
                [0, 0.04], [12800, 0.045], [17650, 0.0525], [20900, 0.055],
                [107650, 0.06], [269300, 0.0685], [1616450, 0.0965], [5000000, 0.103], [25000000, 0.109],
            ]),
        }),
        sdiRate: 0,
    }),
});
export const SUPPORTED_STATES = Object.freeze([
    ...NO_INCOME_TAX_STATES,
    ...Object.keys(FLAT_INCOME_TAX_STATES),
    ...Object.keys(PROGRESSIVE_INCOME_TAX_STATES),
]);

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const folder = ref => String(ref ?? '').replace(/\/?$/, '/');
const num = (v, fallback = 0) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v.replace(/,/g, ''));
        if (Number.isFinite(n)) return n;
    }
    return fallback;
};
const roundCents = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const roundHours = n => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const toCents = n => Math.round(Number(n) * 100);
const fromCents = c => c / 100;
const centsToBigInt = c => BigInt(c) * 10n ** 6n; // hledger SCALE is 10^8; 1 cent = 10^6

function progressiveTax(taxableAnnual, brackets) {
    if (taxableAnnual <= 0) return 0;
    let tax = 0;
    for (let i = 0; i < brackets.length; i++) {
        const [floor, rate] = brackets[i];
        const ceiling = i + 1 < brackets.length ? brackets[i + 1][0] : Infinity;
        if (taxableAnnual <= floor) break;
        const slice = Math.min(taxableAnnual, ceiling) - floor;
        tax += slice * rate;
    }
    return tax;
}

/** Normalize a US state or jurisdiction code (`"US-CA"`, `"ca"`, `"CA"`) to a 2-letter uppercase state code, or null. */
export function normalizeStateCode(raw) {
    if (!text(raw)) return null;
    const s = raw.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(s)) return s;
    const m = /^US-([A-Z]{2})(?:-|$)/.exec(s);
    return m ? m[1] : s;
}

function assertNoPrivacyIssues(value, at = '') {
    const bad = privacyProblems(value, at);
    if (bad.length) throw Object.assign(Error(`privacy violation: ${bad.join('; ')}`), { privacy: true });
}

// ── withholding calculations ────────────────────────────────────────────────────────────────────────────────────────

/**
 * IRS Publication 15-T percentage-method Federal Income Tax withholding for one pay period (2026 tables).
 * Returns `{ tax, annualTaxableWage, annualTax, periodsPerYear, filingStatus }`.
 */
export function computeFederalWithholding({
    taxablePeriodWages,
    frequency = 'biweekly',
    filingStatus = 'single',
    otherIncome = 0,
    deductions = 0,
    dependentsCredit = 0,
    extraWithholding = 0,
    multipleJobs = false,
    exempt = false,
}) {
    const periodsPerYear = PAY_FREQUENCIES[frequency];
    if (!periodsPerYear) throw Error(`unsupported pay frequency: ${frequency}`);
    if (!FILING_STATUSES.includes(filingStatus)) throw Error(`unsupported filing status: ${filingStatus}`);
    if (exempt) {
        return { tax: 0, annualTaxableWage: 0, annualTax: 0, periodsPerYear, filingStatus };
    }
    const periodWage = Math.max(0, num(taxablePeriodWages, 0));
    const annualized = periodWage * periodsPerYear;
    const stdDed = FEDERAL_2026.standardDeduction[filingStatus];
    const divisor = multipleJobs ? 2 : 1;
    const adjustedAnnual = Math.max(0, annualized + num(otherIncome, 0) - num(deductions, 0) - (stdDed / divisor));
    const brackets = multipleJobs
        ? FEDERAL_2026.brackets[filingStatus].map(([f, r]) => [f / 2, r])
        : FEDERAL_2026.brackets[filingStatus];
    const tentativeAnnual = progressiveTax(adjustedAnnual, brackets);
    const annualAfterCredits = Math.max(0, tentativeAnnual - Math.max(0, num(dependentsCredit, 0)));
    const periodTax = roundCents((annualAfterCredits / periodsPerYear) + Math.max(0, num(extraWithholding, 0)));
    return {
        tax: periodTax,
        annualTaxableWage: roundCents(adjustedAnnual),
        annualTax: roundCents(annualAfterCredits),
        periodsPerYear,
        filingStatus,
    };
}

/**
 * State Income Tax & employee SDI withholding for one pay period.
 * Supported: progressive `CA` (+ 1.2% CA SDI), progressive `NY`, flat `IL` (4.95%) / `MA` (5.0%) / `CO` (4.4%),
 * no-income-tax `TX`, `FL`, `WA`, `NV`, `WY`, `SD`, `TN`, `AK`, `NH`.
 * Unsupported or absent state codes return `status: 'unknown'`, `tax: 0`, and an explicit warning (never silently guessing 0).
 */
export function computeStateWithholding({
    state,
    stateTaxablePeriodWages,
    ficaTaxablePeriodWages = stateTaxablePeriodWages,
    frequency = 'biweekly',
    filingStatus = 'single',
    extraStateWithholding = 0,
    stateExempt = false,
}) {
    const periodsPerYear = PAY_FREQUENCIES[frequency];
    if (!periodsPerYear) throw Error(`unsupported pay frequency: ${frequency}`);
    const code = normalizeStateCode(state);
    if (!code) {
        return {
            state: null,
            status: 'unknown',
            tax: 0,
            sdi: 0,
            warnings: ['State is not set (status: unknown); state income tax withholding set to 0 — specify a work state or verify with your payroll provider.'],
        };
    }
    if (NO_INCOME_TAX_STATES.includes(code)) {
        return { state: code, status: 'no-income-tax', tax: 0, sdi: 0, warnings: [] };
    }
    const wage = Math.max(0, num(stateTaxablePeriodWages, 0));
    const sdiWage = Math.max(0, num(ficaTaxablePeriodWages, wage));
    const extra = Math.max(0, num(extraStateWithholding, 0));
    if (Object.prototype.hasOwnProperty.call(FLAT_INCOME_TAX_STATES, code)) {
        const rate = FLAT_INCOME_TAX_STATES[code];
        const tax = stateExempt ? 0 : roundCents(wage * rate + extra);
        return { state: code, status: 'flat', rate, tax, sdi: 0, warnings: [] };
    }
    if (Object.prototype.hasOwnProperty.call(PROGRESSIVE_INCOME_TAX_STATES, code)) {
        const cfg = PROGRESSIVE_INCOME_TAX_STATES[code];
        const fs = FILING_STATUSES.includes(filingStatus) ? filingStatus : 'single';
        const annualTaxable = Math.max(0, wage * periodsPerYear - cfg.standardDeduction[fs]);
        const annualTax = progressiveTax(annualTaxable, cfg.brackets[fs]);
        const tax = stateExempt ? 0 : roundCents(annualTax / periodsPerYear + extra);
        const sdi = cfg.sdiRate ? roundCents(sdiWage * cfg.sdiRate) : 0;
        return { state: code, status: 'progressive', tax, sdi, warnings: [] };
    }
    return {
        state: code,
        status: 'unknown',
        tax: 0,
        sdi: 0,
        warnings: [`State income tax withholding for ${code} is not supported (status: unknown); state withholding set to 0 — verify with the ${code} state withholding table or payroll provider.`],
    };
}

function resolveDeductions(list, gross, allowedKinds, warnings, label) {
    const items = [];
    for (const d of Array.isArray(list) ? list : []) {
        if (!plain(d)) continue;
        const kind = String(d.kind ?? 'other');
        if (!allowedKinds.includes(kind)) {
            warnings.push(`Unknown ${label} deduction kind "${kind}" ignored.`);
            continue;
        }
        let amount = 0;
        if (d.amount !== undefined && d.amount !== null) amount = Math.max(0, num(d.amount, 0));
        else if (d.rate !== undefined && d.rate !== null) amount = Math.max(0, gross * num(d.rate, 0));
        else if (d.percent !== undefined && d.percent !== null) amount = Math.max(0, gross * (num(d.percent, 0) / 100));
        amount = roundCents(amount);
        items.push({ kind, ...(text(d.name) ? { name: d.name.trim() } : {}), amount });
    }
    return items;
}

/**
 * Compute one itemized pay stub for an employee, officer, or contractor.
 * Refuses any input containing private PII (SSN, bank/routing numbers, IBAN, DOB).
 */
export function computePayStub(worker, options = {}) {
    if (!plain(worker)) throw Error('worker must be an object');
    assertNoPrivacyIssues(worker, 'worker');
    assertNoPrivacyIssues(options, 'options');

    const warnings = [];
    const frequency = worker.frequency ?? options.frequency ?? 'biweekly';
    const periodsPerYear = PAY_FREQUENCIES[frequency];
    if (!periodsPerYear) throw Error(`unsupported pay frequency: ${frequency}`);

    const kind = worker.kind ?? 'employee';
    const isContractor = kind === 'contractor';
    const filingStatus = worker.filingStatus ?? worker.w4?.filingStatus ?? 'single';
    const state = normalizeStateCode(worker.state ?? worker.workJurisdiction ?? options.stateDefault ?? null);

    // 1. Earnings (regular, overtime, doubletime, mealPenalty, bonus)
    let regularPay = 0, overtimePay = 0, doubletimePay = 0, mealPenaltyPay = 0;
    const bonusPay = roundCents(Math.max(0, num(worker.bonus, 0)));
    let regularHours = num(worker.regularHours, 0);
    let overtimeHours = num(worker.overtimeHours, 0);
    let doubletimeHours = num(worker.doubletimeHours, 0);
    let mealPenaltyHours = num(worker.mealPenaltyHours, 0);

    const pay = plain(worker.pay) ? worker.pay : null;
    const payPer = pay?.per ?? worker.payPer ?? (worker.hourlyRate !== undefined ? 'hour' : 'year');
    const payAmount = pay ? num(pay.amount, 0) : num(worker.hourlyRate ?? worker.salary ?? worker.grossPay ?? 0, 0);

    if (worker.grossOverride !== undefined && worker.grossOverride !== null) {
        regularPay = roundCents(Math.max(0, num(worker.grossOverride, 0)));
    }
    else if (payPer === 'hour') {
        const rate = Math.max(0, payAmount);
        regularPay = roundCents(Math.max(0, regularHours) * rate);
        overtimePay = roundCents(Math.max(0, overtimeHours) * rate * 1.5);
        doubletimePay = roundCents(Math.max(0, doubletimeHours) * rate * 2.0);
        mealPenaltyPay = roundCents(Math.max(0, mealPenaltyHours) * rate);
    }
    else if (payPer === 'year') {
        regularPay = roundCents(Math.max(0, payAmount) / periodsPerYear);
    }
    else if (payPer === 'month') {
        regularPay = roundCents((Math.max(0, payAmount) * 12) / periodsPerYear);
    }
    else if (payPer === 'week') {
        regularPay = roundCents((Math.max(0, payAmount) * 52) / periodsPerYear);
    }
    else if (payPer === 'day') {
        const days = num(worker.daysWorked, 52 * 5 / periodsPerYear);
        regularPay = roundCents(Math.max(0, payAmount) * Math.max(0, days));
    }
    else {
        // project or one-off
        regularPay = roundCents(Math.max(0, payAmount));
    }

    const grossCents = toCents(regularPay) + toCents(overtimePay) + toCents(doubletimePay) + toCents(mealPenaltyPay) + toCents(bonusPay);
    const gross = fromCents(grossCents);
    const totalHours = roundHours(regularHours + overtimeHours + doubletimeHours);

    // Contractors receive gross with zero payroll withholdings or employer payroll taxes (tracked for 1099-NEC).
    if (isContractor) {
        return {
            person: worker.person ?? worker.name ?? '',
            name: worker.name ?? worker.person ?? '',
            kind,
            isContractor: true,
            department: worker.department ?? null,
            role: worker.role ?? null,
            costCenter: worker.costCenter ?? null,
            state,
            stateTaxStatus: 'contractor-exempt',
            frequency,
            filingStatus: null,
            earnings: { regular: regularPay, overtime: overtimePay, doubletime: doubletimePay, mealPenalty: mealPenaltyPay, bonus: bonusPay, gross },
            hours: { regular: roundHours(regularHours), overtime: roundHours(overtimeHours), doubletime: roundHours(doubletimeHours), mealPenalty: roundHours(mealPenaltyHours), total: totalHours },
            taxableWages: { federal: 0, state: 0, socialSecurityWages: 0, medicare: 0, additionalMedicare: 0, futa: 0, suta: 0 },
            preTaxDeductions: { items: [], sec125Total: 0, retirement401kTotal: 0, total: 0 },
            taxes: {
                federalIncomeTax: 0,
                stateIncomeTax: 0,
                socialSecurityEmployee: 0,
                medicareBaseEmployee: 0,
                additionalMedicareEmployee: 0,
                medicareEmployee: 0,
                stateDisabilityEmployee: 0,
                totalEmployeeTaxes: 0,
            },
            postTaxDeductions: { items: [], total: 0 },
            netPay: gross,
            employerTaxes: {
                socialSecurityEmployer: 0,
                medicareEmployer: 0,
                futaEmployer: 0,
                sutaEmployer: 0,
                totalEmployerTaxes: 0,
            },
            totalEmployerCost: gross,
            ytdAfter: {
                gross: roundCents(num(worker.ytdGross, 0) + gross),
                ficaWages: roundCents(num(worker.ytdFicaWages ?? worker.ytdGross, 0)),
                federalTaxable: roundCents(num(worker.ytdFederalTaxable, 0)),
            },
            warnings,
        };
    }

    // 2. Pre-tax deductions (Sec 125 FICA-exempt vs 401(k) FICA-taxable)
    const preTaxItems = resolveDeductions(worker.preTaxDeductions, gross, PRETAX_KINDS, warnings, 'pre-tax');
    let sec125Cents = 0, ret401kCents = 0;
    for (const item of preTaxItems) {
        const c = toCents(item.amount);
        if (FICA_EXEMPT_PRETAX.has(item.kind)) sec125Cents += c;
        else ret401kCents += c;
    }
    let preTaxTotalCents = sec125Cents + ret401kCents;
    if (preTaxTotalCents > grossCents) {
        warnings.push(`Pre-tax deductions (${fromCents(preTaxTotalCents).toFixed(2)}) exceed gross pay (${gross.toFixed(2)}); clamped to gross pay.`);
        const scale = grossCents > 0 ? grossCents / preTaxTotalCents : 0;
        sec125Cents = Math.min(grossCents, Math.round(sec125Cents * scale));
        ret401kCents = Math.max(0, grossCents - sec125Cents);
        preTaxTotalCents = sec125Cents + ret401kCents;
    }

    const fitTaxable = fromCents(Math.max(0, grossCents - preTaxTotalCents));
    const sitTaxable = fitTaxable;
    // Sec 125 deductions reduce FICA/FUTA/SUTA/SDI wages; 401(k) does NOT reduce FICA/FUTA/SUTA/SDI wages.
    const ficaWages = fromCents(Math.max(0, grossCents - sec125Cents));

    // 3. Federal Income Tax (2026 Pub 15-T percentage method + W-4 fields)
    const w4 = plain(worker.w4) ? worker.w4 : {};
    const fed = computeFederalWithholding({
        taxablePeriodWages: fitTaxable,
        frequency,
        filingStatus,
        otherIncome: worker.otherIncome ?? w4.otherIncome ?? 0,
        deductions: worker.deductions ?? w4.deductions ?? 0,
        dependentsCredit: worker.dependentsCredit ?? w4.dependentsCredit ?? 0,
        extraWithholding: worker.extraWithholding ?? w4.extraWithholding ?? 0,
        multipleJobs: worker.multipleJobs ?? w4.multipleJobs ?? false,
        exempt: worker.exempt ?? w4.exempt ?? false,
    });

    // 4. State Income Tax + CA SDI
    const st = computeStateWithholding({
        state,
        stateTaxablePeriodWages: sitTaxable,
        ficaTaxablePeriodWages: ficaWages,
        frequency,
        filingStatus,
        extraStateWithholding: worker.extraStateWithholding ?? 0,
        stateExempt: worker.stateExempt ?? false,
    });
    warnings.push(...st.warnings);

    // 5. FICA (Social Security with $176,100 YTD cap; Medicare + 0.9% Additional Medicare above $200,000 YTD)
    const priorYtdGross = Math.max(0, num(worker.ytdGross, 0));
    const priorYtdFica = Math.max(0, num(worker.ytdFicaWages ?? worker.ytdGross, 0));
    const ssRoom = Math.max(0, SS_WAGE_BASE_2026 - priorYtdFica);
    const ssTaxable = roundCents(Math.min(ficaWages, ssRoom));
    const ssEmployee = roundCents(ssTaxable * SS_RATE);
    const ssEmployer = roundCents(ssTaxable * SS_RATE);

    const medicareTaxable = ficaWages;
    const medicareBaseEmployee = roundCents(medicareTaxable * MEDICARE_RATE);
    const medicareEmployer = roundCents(medicareTaxable * MEDICARE_RATE);

    const priorAbove200k = Math.max(0, priorYtdFica - ADDITIONAL_MEDICARE_THRESHOLD);
    const afterAbove200k = Math.max(0, priorYtdFica + ficaWages - ADDITIONAL_MEDICARE_THRESHOLD);
    const addlMedicareTaxable = roundCents(afterAbove200k - priorAbove200k);
    const additionalMedicareEmployee = roundCents(addlMedicareTaxable * ADDITIONAL_MEDICARE_RATE);
    const medicareEmployee = fromCents(toCents(medicareBaseEmployee) + toCents(additionalMedicareEmployee));

    // 6. Employer unemployment taxes (FUTA 0.6% on first $7,000; configurable SUTA)
    const futaRoom = Math.max(0, FUTA_WAGE_BASE - priorYtdFica);
    const futaTaxable = roundCents(Math.min(ficaWages, futaRoom));
    const futaEmployer = roundCents(futaTaxable * FUTA_RATE);

    const sutaRate = Math.max(0, num(worker.sutaRate ?? options.sutaRate, 0));
    const sutaWageBase = Math.max(0, num(worker.sutaWageBase ?? options.sutaWageBase, 7000));
    const sutaRoom = Math.max(0, sutaWageBase - priorYtdFica);
    const sutaTaxable = roundCents(Math.min(ficaWages, sutaRoom));
    const sutaEmployer = roundCents(sutaTaxable * sutaRate);

    // 7. Post-tax deductions & Net Pay (exact integer cents)
    const postTaxItems = resolveDeductions(worker.postTaxDeductions, gross, POSTTAX_KINDS, warnings, 'post-tax');
    const postTaxTotalCents = postTaxItems.reduce((s, x) => s + toCents(x.amount), 0);

    const totalEmployeeTaxesCents = toCents(fed.tax) + toCents(st.tax) + toCents(ssEmployee) + toCents(medicareEmployee) + toCents(st.sdi);
    const netPayCents = grossCents - preTaxTotalCents - totalEmployeeTaxesCents - postTaxTotalCents;
    if (netPayCents < 0) {
        warnings.push(`Computed net pay is negative (${fromCents(netPayCents).toFixed(2)}); check extra withholdings and deductions.`);
    }

    const totalEmployerTaxesCents = toCents(ssEmployer) + toCents(medicareEmployer) + toCents(futaEmployer) + toCents(sutaEmployer);
    const totalEmployerCostCents = grossCents + totalEmployerTaxesCents;

    return {
        person: worker.person ?? worker.name ?? '',
        name: worker.name ?? worker.person ?? '',
        kind,
        isContractor: false,
        department: worker.department ?? null,
        role: worker.role ?? null,
        costCenter: worker.costCenter ?? null,
        state: st.state,
        stateTaxStatus: st.status,
        frequency,
        filingStatus,
        earnings: {
            regular: regularPay,
            overtime: overtimePay,
            doubletime: doubletimePay,
            mealPenalty: mealPenaltyPay,
            bonus: bonusPay,
            gross,
        },
        hours: {
            regular: roundHours(regularHours),
            overtime: roundHours(overtimeHours),
            doubletime: roundHours(doubletimeHours),
            mealPenalty: roundHours(mealPenaltyHours),
            total: totalHours,
        },
        taxableWages: {
            federal: fitTaxable,
            state: sitTaxable,
            socialSecurityWages: ssTaxable,
            medicare: medicareTaxable,
            additionalMedicare: addlMedicareTaxable,
            futa: futaTaxable,
            suta: sutaTaxable,
        },
        preTaxDeductions: {
            items: preTaxItems,
            sec125Total: fromCents(sec125Cents),
            retirement401kTotal: fromCents(ret401kCents),
            total: fromCents(preTaxTotalCents),
        },
        taxes: {
            federalIncomeTax: fed.tax,
            stateIncomeTax: st.tax,
            socialSecurityEmployee: ssEmployee,
            medicareBaseEmployee,
            additionalMedicareEmployee,
            medicareEmployee,
            stateDisabilityEmployee: st.sdi,
            totalEmployeeTaxes: fromCents(totalEmployeeTaxesCents),
        },
        postTaxDeductions: {
            items: postTaxItems,
            total: fromCents(postTaxTotalCents),
        },
        netPay: fromCents(netPayCents),
        employerTaxes: {
            socialSecurityEmployer: ssEmployer,
            medicareEmployer,
            futaEmployer,
            sutaEmployer,
            totalEmployerTaxes: fromCents(totalEmployerTaxesCents),
        },
        totalEmployerCost: fromCents(totalEmployerCostCents),
        ytdAfter: {
            gross: roundCents(priorYtdGross + gross),
            ficaWages: roundCents(priorYtdFica + ficaWages),
            federalTaxable: roundCents(num(worker.ytdFederalTaxable, 0) + fitTaxable),
        },
        warnings,
    };
}

/**
 * Compute a full company payroll run across workers.
 * Approved timecards (`status === 'approved'`) within `[from, to]` automatically compute regular, overtime,
 * doubletime, and California meal-penalty hours for hourly workers.
 */
export function computePayrollRun({
    date,
    from = null,
    to = null,
    frequency = 'biweekly',
    currency = 'USD',
    workers = [],
    timecards = [],
    sutaRate = 0,
    sutaWageBase = 7000,
    stateDefault = null,
    weekStart = 0,
}) {
    if (date && !validDate(date)) throw Error(`not a date: ${date}`);
    if (from && !validDate(from)) throw Error(`not a date: ${from}`);
    if (to && !validDate(to)) throw Error(`not a date: ${to}`);
    if (from && to && from > to) throw Error('from must be on or before to');
    assertNoPrivacyIssues({ workers, timecards }, 'payrollRun');

    const warnings = [];
    // Group approved timecards in period by person identifier (matches worker.person or worker.name)
    const approvedCards = (Array.isArray(timecards) ? timecards : []).filter(c => {
        if (!plain(c) || c.status !== 'approved') return false;
        if (from && c.date < from) return false;
        if (to && c.date > to) return false;
        return true;
    });

    const stubs = [];
    const contractorPayments = [];
    const complianceFlags = [];

    for (const rawWorker of workers) {
        const w = { ...rawWorker };
        const payPer = w.pay?.per ?? w.payPer ?? (w.hourlyRate !== undefined ? 'hour' : 'year');
        const keys = new Set([w.person, w.name].filter(text).map(s => s.trim().toLowerCase()));
        const workerCards = approvedCards.filter(c => keys.has(String(c.person ?? '').trim().toLowerCase()));

        if (payPer === 'hour' && workerCards.length > 0 && w.regularHours === undefined && w.overtimeHours === undefined && w.doubletimeHours === undefined) {
            const jur = w.workJurisdiction ?? (w.state ? (w.state.startsWith('US-') ? w.state : `US-${w.state}`) : (stateDefault ? (stateDefault.startsWith('US-') ? stateDefault : `US-${stateDefault}`) : 'US'));
            const labor = computeLaborHours(workerCards, { jurisdiction: jur, weekStart, onlyApproved: true });
            w.regularHours = labor.regularHours;
            w.overtimeHours = labor.overtimeHours;
            w.doubletimeHours = labor.doubletimeHours;
            w.mealPenaltyHours = labor.mealPenaltyHours;
            complianceFlags.push(...labor.complianceFlags);
        }

        const stub = computePayStub(w, { frequency, sutaRate, sutaWageBase, stateDefault });
        stubs.push(stub);
        for (const msg of stub.warnings) warnings.push(`${stub.name || stub.person}: ${msg}`);
        if (stub.isContractor && stub.earnings.gross > 0) {
            contractorPayments.push({
                person: stub.person,
                name: stub.name,
                date: date ?? to ?? from,
                amount: stub.earnings.gross,
                currency,
            });
        }
    }

    const sumCents = fn => stubs.reduce((acc, s) => acc + toCents(fn(s)), 0);
    const totals = {
        headcount: stubs.length,
        employeeCount: stubs.filter(s => !s.isContractor).length,
        contractorCount: stubs.filter(s => s.isContractor).length,
        regular: fromCents(sumCents(s => s.earnings.regular)),
        overtime: fromCents(sumCents(s => s.earnings.overtime)),
        doubletime: fromCents(sumCents(s => s.earnings.doubletime)),
        mealPenalty: fromCents(sumCents(s => s.earnings.mealPenalty)),
        bonus: fromCents(sumCents(s => s.earnings.bonus)),
        gross: fromCents(sumCents(s => s.earnings.gross)),
        preTaxDeductions: fromCents(sumCents(s => s.preTaxDeductions.total)),
        sec125Deductions: fromCents(sumCents(s => s.preTaxDeductions.sec125Total)),
        retirement401k: fromCents(sumCents(s => s.preTaxDeductions.retirement401kTotal)),
        postTaxDeductions: fromCents(sumCents(s => s.postTaxDeductions.total)),
        federalIncomeTax: fromCents(sumCents(s => s.taxes.federalIncomeTax)),
        stateIncomeTax: fromCents(sumCents(s => s.taxes.stateIncomeTax)),
        socialSecurityEmployee: fromCents(sumCents(s => s.taxes.socialSecurityEmployee)),
        medicareEmployee: fromCents(sumCents(s => s.taxes.medicareEmployee)),
        additionalMedicareEmployee: fromCents(sumCents(s => s.taxes.additionalMedicareEmployee)),
        stateDisabilityEmployee: fromCents(sumCents(s => s.taxes.stateDisabilityEmployee)),
        totalEmployeeTaxes: fromCents(sumCents(s => s.taxes.totalEmployeeTaxes)),
        netPay: fromCents(sumCents(s => s.netPay)),
        socialSecurityEmployer: fromCents(sumCents(s => s.employerTaxes.socialSecurityEmployer)),
        medicareEmployer: fromCents(sumCents(s => s.employerTaxes.medicareEmployer)),
        futaEmployer: fromCents(sumCents(s => s.employerTaxes.futaEmployer)),
        sutaEmployer: fromCents(sumCents(s => s.employerTaxes.sutaEmployer)),
        totalEmployerTaxes: fromCents(sumCents(s => s.employerTaxes.totalEmployerTaxes)),
        totalEmployerCost: fromCents(sumCents(s => s.totalEmployerCost)),
    };

    return {
        date: date ?? null,
        from,
        to,
        frequency,
        currency,
        stubs,
        contractorPayments,
        complianceFlags,
        totals,
        warnings,
        notAdvice: NOT_ADVICE,
    };
}

// ── balanced multi-line hledger journal generator ───────────────────────────────────────────────────────────────────

/**
 * Balanced multi-line hledger journal entry for a computed payroll run.
 * Splits wages expense, employer payroll taxes expense, federal/state/FICA/employer-tax/benefits/deductions
 * liability accounts, and net cash outflow. Refuses any private PII via `privacyProblems`.
 * Header preserves `payroll-<date>` code and tags compatible with `payrollRuns()` in `company-people.js`.
 */
export function detailedPayrollJournalEntry({
    date,
    code = `payroll-${date}`,
    provider = 'Self',
    from,
    to,
    run,
    currency = 'USD',
    accounts = {},
    report = null,
}) {
    if (!validDate(date) || !validDate(from) || !validDate(to)) throw Error('a payroll run needs its date and its period');
    if (from > to) throw Error('from must be on or before to');
    if (!plain(run) || !plain(run.totals)) throw Error('run must be a computed payroll run with totals');
    assertNoPrivacyIssues({ date, code, provider, from, to, currency, accounts, report }, 'detailedPayroll');

    const acc = { ...DETAILED_PAYROLL_ACCOUNTS, ...accounts };
    const t = run.totals;
    const grossC = toCents(t.gross);
    if (grossC <= 0) throw Error('gross pay must be greater than zero');

    const empTaxC = toCents(t.totalEmployerTaxes);
    const fitC = toCents(t.federalIncomeTax);
    const sitAndSdiC = toCents(t.stateIncomeTax) + toCents(t.stateDisabilityEmployee);
    const ficaCombinedC = toCents(t.socialSecurityEmployee) + toCents(t.medicareEmployee)
        + toCents(t.socialSecurityEmployer) + toCents(t.medicareEmployer);
    const futaSutaC = toCents(t.futaEmployer) + toCents(t.sutaEmployer);
    const benefitsC = toCents(t.preTaxDeductions);
    const otherDedC = toCents(t.postTaxDeductions);
    const netPayC = toCents(t.netPay);

    // Exact double-entry invariant check: debits - credits === 0
    const balanceCheck = (grossC + empTaxC) - (fitC + sitAndSdiC + ficaCombinedC + futaSutaC + benefitsC + otherDedC + netPayC);
    if (balanceCheck !== 0) {
        throw Error(`payroll journal entry does not balance (off by ${balanceCheck} cents)`);
    }

    const clean = s => String(s ?? '').replace(/[\r\n;,]/g, ' ').replace(/\s+/g, ' ').trim();
    const fmt = c => formatQuantity(centsToBigInt(c), 2).replace(/,/g, '');
    const tags = [
        'payroll:',
        `provider:${clean(provider)}`,
        `period:${from}..${to}`,
        `gross:${fmt(grossC)}`,
        `taxes:${fmt(empTaxC)}`,
        `net:${fmt(netPayC)}`,
        `fit:${fmt(fitC)}`,
        `sit:${fmt(sitAndSdiC)}`,
        `fica:${fmt(ficaCombinedC)}`,
        ...(report ? [`report:${clean(report)}`] : []),
    ].join(', ');

    const lines = [`${date} * (${clean(code)}) Payroll ${from} to ${to}, ${clean(provider)}  ; ${tags}`];
    lines.push(postingLine({ account: acc.wages, q: centsToBigInt(grossC), commodity: currency }));
    if (empTaxC > 0) lines.push(postingLine({ account: acc.employerTaxes, q: centsToBigInt(empTaxC), commodity: currency }));
    if (fitC > 0) lines.push(postingLine({ account: acc.federalWithholding, q: -centsToBigInt(fitC), commodity: currency }));
    if (sitAndSdiC > 0) lines.push(postingLine({ account: acc.stateWithholding, q: -centsToBigInt(sitAndSdiC), commodity: currency }));
    if (ficaCombinedC > 0) lines.push(postingLine({ account: acc.fica, q: -centsToBigInt(ficaCombinedC), commodity: currency }));
    if (futaSutaC > 0) lines.push(postingLine({ account: acc.employerTaxesPayable, q: -centsToBigInt(futaSutaC), commodity: currency }));
    if (benefitsC > 0) lines.push(postingLine({ account: acc.benefits, q: -centsToBigInt(benefitsC), commodity: currency }));
    if (otherDedC > 0) lines.push(postingLine({ account: acc.otherDeductions, q: -centsToBigInt(otherDedC), commodity: currency }));
    if (netPayC !== 0) lines.push(postingLine({ account: acc.cash, q: -centsToBigInt(netPayC), commodity: currency }));

    return lines.join('\n') + '\n';
}

// ── tax filing summaries: Form 941, W-2, 1099-NEC ────────────────────────────────────────────────────────────────────

function parseQuarter(quarter, year) {
    if (typeof quarter === 'string') {
        const m = /^(\d{4})-?Q([1-4])$/i.exec(quarter.trim());
        if (m) return { year: Number(m[1]), quarter: Number(m[2]) };
        const qm = /^Q?([1-4])$/i.exec(quarter.trim());
        if (qm) return { year: year ? Number(year) : null, quarter: Number(qm[1]) };
    }
    const q = Number(quarter);
    if (q >= 1 && q <= 4) return { year: year ? Number(year) : null, quarter: q };
    throw Error(`invalid quarter: ${quarter}`);
}

/**
 * Quarterly IRS Form 941 summary across payroll runs for a given quarter (`1..4` or `'2026-Q1'`).
 */
export function summarizeForm941(runs = [], quarter, year = null) {
    const parsed = parseQuarter(quarter, year);
    const targetYear = parsed.year;
    const q = parsed.quarter;
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = startMonth + 2;

    const matching = (Array.isArray(runs) ? runs : []).filter(r => {
        const d = parseDate(r?.date);
        if (!d) return false;
        if (targetYear !== null && d.y !== targetYear) return false;
        return d.m >= startMonth && d.m <= endMonth;
    });

    const employees = new Set();
    let wagesC = 0, fitC = 0, ssWagesC = 0, ssTaxC = 0, medWagesC = 0, medTaxC = 0, addlMedWagesC = 0, addlMedTaxC = 0, futaC = 0, sutaC = 0;

    for (const run of matching) {
        for (const s of run.stubs ?? []) {
            if (s.isContractor || s.kind === 'contractor') continue;
            employees.add(s.person || s.name);
            wagesC += toCents(s.taxableWages?.federal ?? 0);
            fitC += toCents(s.taxes?.federalIncomeTax ?? 0);
            ssWagesC += toCents(s.taxableWages?.socialSecurityWages ?? 0);
            ssTaxC += toCents(s.taxes?.socialSecurityEmployee ?? 0) + toCents(s.employerTaxes?.socialSecurityEmployer ?? 0);
            medWagesC += toCents(s.taxableWages?.medicare ?? 0);
            medTaxC += toCents(s.taxes?.medicareBaseEmployee ?? s.taxes?.medicareEmployee ?? 0) + toCents(s.employerTaxes?.medicareEmployer ?? 0);
            addlMedWagesC += toCents(s.taxableWages?.additionalMedicare ?? 0);
            addlMedTaxC += toCents(s.taxes?.additionalMedicareEmployee ?? 0);
            futaC += toCents(s.employerTaxes?.futaEmployer ?? 0);
            sutaC += toCents(s.employerTaxes?.sutaEmployer ?? 0);
        }
    }

    const line5eC = ssTaxC + medTaxC + addlMedTaxC;
    const line6C = fitC + line5eC;
    const label = targetYear ? `${targetYear}-Q${q}` : `Q${q}`;

    return {
        form: '941',
        year: targetYear,
        quarter: q,
        label,
        runCount: matching.length,
        employeeCount: employees.size,
        line2_wagesTipsComp: fromCents(wagesC),
        line3_federalIncomeTaxWithheld: fromCents(fitC),
        line5a_socialSecurityWages: fromCents(ssWagesC),
        line5a_tax: fromCents(ssTaxC),
        line5c_medicareWages: fromCents(medWagesC),
        line5c_tax: fromCents(medTaxC),
        line5d_additionalMedicareWages: fromCents(addlMedWagesC),
        line5d_tax: fromCents(addlMedTaxC),
        line5e_totalSocialSecurityMedicareTaxes: fromCents(line5eC),
        line6_totalTaxesBeforeAdjustments: fromCents(line6C),
        totalEmployerFuta: fromCents(futaC),
        totalEmployerSuta: fromCents(sutaC),
        notAdvice: NOT_ADVICE,
    };
}

/**
 * Annual IRS Form W-2 summary per employee for `year` (Box 1/2/3/4/5/6/12/14/16/17).
 */
export function summarizeW2(runs = [], year) {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 1900 || y > 2999) throw Error(`invalid tax year: ${year}`);

    const byPerson = new Map();
    for (const run of Array.isArray(runs) ? runs : []) {
        const d = parseDate(run?.date);
        if (!d || d.y !== y) continue;
        for (const s of run.stubs ?? []) {
            if (s.isContractor || s.kind === 'contractor') continue;
            const key = s.person || s.name;
            let row = byPerson.get(key);
            if (!row) {
                row = {
                    person: s.person ?? key,
                    name: s.name ?? key,
                    state: s.state ?? null,
                    box1C: 0, box2C: 0, box3C: 0, box4C: 0, box5C: 0, box6C: 0,
                    box12D: 0, box12W: 0, box12AA: 0, box12DD: 0,
                    box14Sdi: 0, box16C: 0, box17C: 0,
                    grossC: 0, netC: 0, payPeriods: 0,
                };
                byPerson.set(key, row);
            }
            if (!row.state && s.state) row.state = s.state;
            row.box1C += toCents(s.taxableWages?.federal ?? 0);
            row.box2C += toCents(s.taxes?.federalIncomeTax ?? 0);
            row.box3C += toCents(s.taxableWages?.socialSecurityWages ?? 0);
            row.box4C += toCents(s.taxes?.socialSecurityEmployee ?? 0);
            row.box5C += toCents(s.taxableWages?.medicare ?? 0);
            row.box6C += toCents(s.taxes?.medicareEmployee ?? 0);
            row.box14Sdi += toCents(s.taxes?.stateDisabilityEmployee ?? 0);
            row.box16C += toCents(s.taxableWages?.state ?? 0);
            row.box17C += toCents(s.taxes?.stateIncomeTax ?? 0);
            row.grossC += toCents(s.earnings?.gross ?? 0);
            row.netC += toCents(s.netPay ?? 0);
            row.payPeriods += 1;

            for (const item of s.preTaxDeductions?.items ?? []) {
                const c = toCents(item.amount ?? 0);
                if (item.kind === '401k') row.box12D += c;
                else if (item.kind === 'hsa') row.box12W += c;
                else if (item.kind === 'health') row.box12DD += c;
            }
            for (const item of s.postTaxDeductions?.items ?? []) {
                if (item.kind === 'roth-401k') row.box12AA += toCents(item.amount ?? 0);
            }
        }
    }

    const employees = [...byPerson.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(r => {
            const box12 = {};
            if (r.box12D > 0) box12.D = fromCents(r.box12D);
            if (r.box12W > 0) box12.W = fromCents(r.box12W);
            if (r.box12AA > 0) box12.AA = fromCents(r.box12AA);
            if (r.box12DD > 0) box12.DD = fromCents(r.box12DD);
            const box14 = {};
            if (r.box14Sdi > 0) box14.CA_SDI = fromCents(r.box14Sdi);
            return {
                person: r.person,
                name: r.name,
                state: r.state,
                payPeriods: r.payPeriods,
                grossWages: fromCents(r.grossC),
                netPay: fromCents(r.netC),
                box1_wagesTipsOther: fromCents(r.box1C),
                box2_federalIncomeTaxWithheld: fromCents(r.box2C),
                box3_socialSecurityWages: fromCents(r.box3C),
                box4_socialSecurityTaxWithheld: fromCents(r.box4C),
                box5_medicareWagesAndTips: fromCents(r.box5C),
                box6_medicareTaxWithheld: fromCents(r.box6C),
                box12,
                box14,
                box16_stateWages: fromCents(r.box16C),
                box17_stateIncomeTax: fromCents(r.box17C),
            };
        });

    const sum = k => fromCents(employees.reduce((acc, e) => acc + toCents(e[k]), 0));
    return {
        form: 'W-2',
        year: y,
        employeeCount: employees.length,
        employees,
        totals: {
            box1_wagesTipsOther: sum('box1_wagesTipsOther'),
            box2_federalIncomeTaxWithheld: sum('box2_federalIncomeTaxWithheld'),
            box3_socialSecurityWages: sum('box3_socialSecurityWages'),
            box4_socialSecurityTaxWithheld: sum('box4_socialSecurityTaxWithheld'),
            box5_medicareWagesAndTips: sum('box5_medicareWagesAndTips'),
            box6_medicareTaxWithheld: sum('box6_medicareTaxWithheld'),
            box16_stateWages: sum('box16_stateWages'),
            box17_stateIncomeTax: sum('box17_stateIncomeTax'),
        },
        notAdvice: NOT_ADVICE,
    };
}

/**
 * Annual IRS Form 1099-NEC summary per contractor for `year`, with `$600` filing threshold flag.
 * Accepts direct payment records `[{ person, name, date, amount }]` OR payroll runs (extracts `contractorPayments`).
 */
export function summarize1099NEC(payments = [], year) {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 1900 || y > 2999) throw Error(`invalid tax year: ${year}`);

    const flat = [];
    for (const item of Array.isArray(payments) ? payments : []) {
        if (!plain(item)) continue;
        if (Array.isArray(item.contractorPayments)) {
            for (const cp of item.contractorPayments) flat.push({ ...cp, date: cp.date ?? item.date });
        }
        else {
            flat.push(item);
        }
    }

    const byContractor = new Map();
    for (const p of flat) {
        const d = parseDate(p.date);
        if (!d || d.y !== y) continue;
        const amtC = toCents(num(p.amount, 0));
        if (amtC <= 0) continue;
        const key = p.person || p.name;
        if (!key) continue;
        let row = byContractor.get(key);
        if (!row) {
            row = { person: p.person ?? key, name: p.name ?? key, totalC: 0, paymentCount: 0 };
            byContractor.set(key, row);
        }
        row.totalC += amtC;
        row.paymentCount += 1;
    }

    const contractors = [...byContractor.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(r => {
            const box1 = fromCents(r.totalC);
            return {
                person: r.person,
                name: r.name,
                year: y,
                box1_nonemployeeCompensation: box1,
                paymentCount: r.paymentCount,
                filingRequired: box1 >= FORM_1099_NEC_THRESHOLD,
                threshold: FORM_1099_NEC_THRESHOLD,
            };
        });

    const totalC = contractors.reduce((acc, c) => acc + toCents(c.box1_nonemployeeCompensation), 0);
    return {
        form: '1099-NEC',
        year: y,
        threshold: FORM_1099_NEC_THRESHOLD,
        contractorCount: contractors.length,
        filingRequiredCount: contractors.filter(c => c.filingRequired).length,
        totalPayments: fromCents(totalC),
        contractors,
        notAdvice: NOT_ADVICE,
    };
}

// ── labor management: shifts, timecards, overtime, break compliance, leave & cost rollups ──────────────────────────

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const JUR_CODE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?)?)$/;

function parseTimePoint(raw, fallbackDate) {
    if (!text(raw)) return null;
    const s = raw.trim();
    const hm = HHMM.exec(s);
    if (hm) {
        if (!validDate(fallbackDate)) return null;
        return Date.parse(`${fallbackDate}T${hm[1]}:${hm[2]}:00Z`);
    }
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
}

/** Validate a `commandagi-shift` JSON document. Returns a list of human-readable problems (empty = valid). */
export function validateShift(x) {
    const out = [];
    if (!plain(x)) return ['a shift must be a JSON object'];
    if (x.format !== SHIFT_FORMAT) out.push(`format must be "${SHIFT_FORMAT}"`);
    if (!text(x.person)) out.push('person must be text');
    if (!validDate(x.date)) out.push('date must be YYYY-MM-DD');
    const startMs = parseTimePoint(x.start, x.date);
    const endMs = parseTimePoint(x.end, x.date);
    if (startMs === null) out.push('start must be HH:MM or an ISO timestamp');
    if (endMs === null) out.push('end must be HH:MM or an ISO timestamp');
    if (startMs !== null && endMs !== null && endMs <= startMs) out.push('end must be after start');
    if (x.unpaidBreakMinutes !== undefined && x.unpaidBreakMinutes !== null) {
        if (typeof x.unpaidBreakMinutes !== 'number' || !Number.isFinite(x.unpaidBreakMinutes) || x.unpaidBreakMinutes < 0) {
            out.push('unpaidBreakMinutes must be a non-negative number');
        }
        else if (startMs !== null && endMs !== null && x.unpaidBreakMinutes * 60000 >= (endMs - startMs)) {
            out.push('unpaidBreakMinutes must be less than the shift duration');
        }
    }
    if (x.status !== undefined && !SHIFT_STATUSES.includes(x.status)) out.push(`status must be one of ${SHIFT_STATUSES.join(', ')}`);
    if (x.location !== undefined && x.location !== null && !JUR_CODE.test(x.location)) out.push('location must be a jurisdiction code');
    out.push(...privacyProblems(x));
    return out;
}

function breakDurationMinutes(b, date) {
    if (!plain(b)) return null;
    if (b.minutes !== undefined && b.minutes !== null) {
        return typeof b.minutes === 'number' && Number.isFinite(b.minutes) && b.minutes >= 0 ? b.minutes : null;
    }
    const s = parseTimePoint(b.start, date);
    const e = parseTimePoint(b.end, date);
    if (s === null || e === null || e <= s) return null;
    return (e - s) / 60000;
}

/** Validate a `commandagi-timecard` JSON document. Returns a list of human-readable problems (empty = valid). */
export function validateTimeEntry(x) {
    const out = [];
    if (!plain(x)) return ['a timecard must be a JSON object'];
    if (x.format !== TIMECARD_FORMAT) out.push(`format must be "${TIMECARD_FORMAT}"`);
    if (!text(x.person)) out.push('person must be text');
    if (!validDate(x.date)) out.push('date must be YYYY-MM-DD');
    const inMs = parseTimePoint(x.clockIn, x.date);
    const outMs = parseTimePoint(x.clockOut, x.date);
    if (inMs === null) out.push('clockIn must be HH:MM or an ISO timestamp');
    if (outMs === null) out.push('clockOut must be HH:MM or an ISO timestamp');
    if (inMs !== null && outMs !== null && outMs <= inMs) out.push('clockOut must be after clockIn');
    if (!TIMECARD_STATUSES.includes(x.status)) out.push(`status must be one of ${TIMECARD_STATUSES.join(', ')}`);
    if (x.breaks !== undefined) {
        if (!Array.isArray(x.breaks)) out.push('breaks must be a list');
        else {
            let totalBreakMin = 0;
            x.breaks.forEach((b, i) => {
                const mins = breakDurationMinutes(b, x.date);
                if (mins === null) out.push(`break ${i + 1} must have valid start/end or non-negative minutes`);
                else totalBreakMin += mins;
            });
            if (inMs !== null && outMs !== null && totalBreakMin * 60000 >= (outMs - inMs)) {
                out.push('total break duration must be less than shift duration');
            }
        }
    }
    if (x.jurisdiction !== undefined && x.jurisdiction !== null && !JUR_CODE.test(x.jurisdiction)) {
        out.push('jurisdiction must be a jurisdiction code');
    }
    out.push(...privacyProblems(x));
    return out;
}

/** Validate a `commandagi-leave` JSON document. Returns a list of human-readable problems (empty = valid). */
export function validateLeaveRequest(x) {
    const out = [];
    if (!plain(x)) return ['a leave request must be a JSON object'];
    if (x.format !== LEAVE_FORMAT) out.push(`format must be "${LEAVE_FORMAT}"`);
    if (!text(x.person)) out.push('person must be text');
    if (!LEAVE_KINDS.includes(x.kind)) out.push(`kind must be one of ${LEAVE_KINDS.join(', ')}`);
    if (!validDate(x.from)) out.push('from must be YYYY-MM-DD');
    if (!validDate(x.to)) out.push('to must be YYYY-MM-DD');
    if (validDate(x.from) && validDate(x.to) && x.from > x.to) out.push('from must be on or before to');
    const hrs = num(x.hours, NaN);
    if (!Number.isFinite(hrs) || hrs <= 0) out.push('hours must be a positive number');
    if (!LEAVE_STATUSES.includes(x.status)) out.push(`status must be one of ${LEAVE_STATUSES.join(', ')}`);
    out.push(...privacyProblems(x));
    return out;
}

/** Worked duration and break breakdown of one timecard entry, in minutes. */
export function shiftDurationMinutes(entry) {
    const inMs = parseTimePoint(entry.clockIn, entry.date);
    const outMs = parseTimePoint(entry.clockOut, entry.date);
    if (inMs === null || outMs === null || outMs <= inMs) return { grossMinutes: 0, unpaidBreakMinutes: 0, workedMinutes: 0, unpaidMealBreaks: [] };
    const grossMinutes = (outMs - inMs) / 60000;
    let unpaidBreakMinutes = 0;
    const unpaidMealBreaks = [];
    for (const b of Array.isArray(entry.breaks) ? entry.breaks : []) {
        const mins = breakDurationMinutes(b, entry.date);
        if (mins === null) continue;
        if (!b.paid) {
            unpaidBreakMinutes += mins;
            if (b.kind === 'meal' || b.kind === undefined) unpaidMealBreaks.push(mins);
        }
    }
    const workedMinutes = Math.max(0, grossMinutes - unpaidBreakMinutes);
    return { grossMinutes, unpaidBreakMinutes, workedMinutes, unpaidMealBreaks };
}

function workweekKey(date, weekStart = 0) {
    const d = parseDate(date);
    if (!d) return 'unknown';
    const wd = weekday(date);
    const diff = (wd - weekStart + 7) % 7;
    const t = new Date(Date.UTC(d.y, d.m - 1, d.d - diff));
    return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Overtime & break compliance calculator over timecard entries.
 * - `US` (FLSA): weekly worked hours > 40 at 1.5x.
 * - `US-CA` (California):
 *   - Days 1-6 of a workweek: > 8h/day at 1.5x, > 12h/day at 2.0x; weekly regular capped at 40h (excess at 1.5x).
 *   - 7th consecutive workday in a workweek: first 8h at 1.5x, > 8h at 2.0x.
 *   - Meal-break compliance: flags missed 30-min unpaid meal break when shift worked hours > 5h (and 2nd meal
 *     break when > 10h), adding 1h meal-penalty pay per workday with a meal violation.
 */
export function computeLaborHours(entries = [], { jurisdiction = 'US', weekStart = 0, onlyApproved = false } = {}) {
    const jur = String(jurisdiction ?? 'US').trim().toUpperCase();
    const isCA = jur === 'US-CA' || jur === 'CA';

    const kept = (Array.isArray(entries) ? entries : []).filter(e => {
        if (!plain(e) || !validDate(e.date)) return false;
        if (e.status === 'rejected') return false;
        if (onlyApproved && e.status !== 'approved') return false;
        return true;
    });

    const weeks = new Map();
    const complianceFlags = [];

    for (const e of kept) {
        const wk = workweekKey(e.date, weekStart);
        if (!weeks.has(wk)) weeks.set(wk, new Map());
        const byDay = weeks.get(wk);
        if (!byDay.has(e.date)) byDay.set(e.date, { date: e.date, workedHours: 0, mealPenaltyHours: 0, shifts: [] });
        const day = byDay.get(e.date);
        const dur = shiftDurationMinutes(e);
        const workedHours = dur.workedMinutes / 60;
        day.workedHours += workedHours;
        day.shifts.push({ entry: e, workedHours, dur });

        // California meal-break compliance check (Labor Code § 512 / § 226.7)
        if (isCA) {
            const qualifyingMeals = dur.unpaidMealBreaks.filter(m => m >= 30).length;
            const waivedFirst = e.mealBreakWaived === true && workedHours <= 6;
            const neededMeals = workedHours > 10 ? 2 : (workedHours > 5 && !waivedFirst ? 1 : 0);
            if (qualifyingMeals < neededMeals) {
                const missed = neededMeals - qualifyingMeals;
                // California Labor Code § 226.7 caps meal period premium at 1 hour per workday per employee.
                const penaltyHours = day.mealPenaltyHours < 1 ? 1 : 0;
                day.mealPenaltyHours = Math.min(1, day.mealPenaltyHours + penaltyHours);
                complianceFlags.push({
                    kind: 'missed-meal-break',
                    jurisdiction: 'US-CA',
                    date: e.date,
                    person: e.person ?? '',
                    workedHours: roundHours(workedHours),
                    qualifyingMealBreaks: qualifyingMeals,
                    requiredMealBreaks: neededMeals,
                    missedMealBreaks: missed,
                    penaltyHours,
                    message: `Shift on ${e.date} worked ${roundHours(workedHours)}h with ${qualifyingMeals} qualifying 30-min unpaid meal break(s) (requires ${neededMeals}); 1h meal penalty applies.`,
                });
            }
        }
    }

    let regularHours = 0, overtimeHours = 0, doubletimeHours = 0, mealPenaltyHours = 0, totalWorkedHours = 0;
    const days = [];

    for (const [week, byDay] of [...weeks.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const sortedDays = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
        let weeklyRegular = 0;

        if (!isCA) {
            // FLSA: weekly hours > 40 at 1.5x
            for (const d of sortedDays) {
                const hrs = d.workedHours;
                const regRoom = Math.max(0, 40 - weeklyRegular);
                const reg = Math.min(hrs, regRoom);
                const ot = Math.max(0, hrs - reg);
                weeklyRegular += reg;
                regularHours += reg;
                overtimeHours += ot;
                totalWorkedHours += hrs;
                days.push({
                    week,
                    date: d.date,
                    workedHours: roundHours(hrs),
                    regularHours: roundHours(reg),
                    overtimeHours: roundHours(ot),
                    doubletimeHours: 0,
                    mealPenaltyHours: 0,
                    isSeventhConsecutiveDay: false,
                });
            }
        }
        else {
            // California: daily >8h (1.5x), daily >12h (2.0x), 7th consecutive workday in workweek (first 8h 1.5x, >8h 2.0x), weekly regular >40h (1.5x)
            let consecutiveDays = 0;
            let prevDate = null;
            for (const d of sortedDays) {
                if (prevDate && d.date === nextCalendarDay(prevDate)) consecutiveDays += 1;
                else consecutiveDays = 1;
                prevDate = d.date;

                const hrs = d.workedHours;
                const isSeventh = consecutiveDays >= 7;
                let reg = 0, ot = 0, dt = 0;
                if (isSeventh) {
                    ot = Math.min(hrs, 8);
                    dt = Math.max(0, hrs - 8);
                }
                else {
                    const dailyStraight = Math.min(hrs, 8);
                    const dailyOt = Math.max(0, Math.min(hrs, 12) - 8);
                    const dailyDt = Math.max(0, hrs - 12);
                    const regRoom = Math.max(0, 40 - weeklyRegular);
                    reg = Math.min(dailyStraight, regRoom);
                    const weeklyOverflowOt = Math.max(0, dailyStraight - reg);
                    ot = dailyOt + weeklyOverflowOt;
                    dt = dailyDt;
                }
                weeklyRegular += reg;
                regularHours += reg;
                overtimeHours += ot;
                doubletimeHours += dt;
                mealPenaltyHours += d.mealPenaltyHours;
                totalWorkedHours += hrs;
                days.push({
                    week,
                    date: d.date,
                    workedHours: roundHours(hrs),
                    regularHours: roundHours(reg),
                    overtimeHours: roundHours(ot),
                    doubletimeHours: roundHours(dt),
                    mealPenaltyHours: roundHours(d.mealPenaltyHours),
                    isSeventhConsecutiveDay: isSeventh,
                });
            }
        }
    }

    return {
        jurisdiction: isCA ? 'US-CA' : jur,
        regularHours: roundHours(regularHours),
        overtimeHours: roundHours(overtimeHours),
        doubletimeHours: roundHours(doubletimeHours),
        mealPenaltyHours: roundHours(mealPenaltyHours),
        totalWorkedHours: roundHours(totalWorkedHours),
        days,
        complianceFlags,
    };
}

function nextCalendarDay(date) {
    const p = parseDate(date);
    if (!p) return '';
    const t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
    return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/**
 * PTO / leave accrual & balance calculator.
 * Accepts either a single balance request object:
 *   `{ person, policy: { kind, accrualMethod: 'hours-worked' | 'per-period', accrualRate, annualCap?, carryoverCap?, maxBalance? }, priorBalance?, hoursWorked?, periodsWorked?, requests?, asOf? }`
 * or an array of such objects (returns an array of balance summaries).
 */
export function computeLeaveBalances(input) {
    if (Array.isArray(input)) return input.map(item => computeLeaveBalances(item));
    if (!plain(input)) throw Error('computeLeaveBalances expects an object or a list of objects');

    const policy = plain(input.policy) ? input.policy : {};
    const kind = policy.kind ?? input.kind ?? 'pto';
    const person = input.person ?? '';
    const priorBalance = Math.max(0, num(input.priorBalance, 0));
    const carryoverCap = policy.carryoverCap !== undefined && policy.carryoverCap !== null ? Math.max(0, num(policy.carryoverCap, 0)) : null;
    const carriedOver = carryoverCap !== null ? Math.min(priorBalance, carryoverCap) : priorBalance;
    const carryoverForfeited = Math.max(0, priorBalance - carriedOver);

    const method = policy.accrualMethod ?? (input.hoursWorked !== undefined ? 'hours-worked' : 'per-period');
    const rate = Math.max(0, num(policy.accrualRate, 0));
    const rawAccrued = method === 'hours-worked'
        ? Math.max(0, num(input.hoursWorked, 0)) * rate
        : Math.max(0, num(input.periodsWorked, 0)) * rate;

    const annualCap = policy.annualCap !== undefined && policy.annualCap !== null ? Math.max(0, num(policy.annualCap, 0)) : null;
    const accrued = annualCap !== null ? Math.min(rawAccrued, annualCap) : rawAccrued;

    const maxBalance = policy.maxBalance !== undefined && policy.maxBalance !== null ? Math.max(0, num(policy.maxBalance, 0)) : null;
    const earnedTotal = maxBalance !== null ? Math.min(carriedOver + accrued, maxBalance) : (carriedOver + accrued);

    const asOf = validDate(input.asOf) ? input.asOf : null;
    let approvedHours = 0, pendingHours = 0;
    for (const req of Array.isArray(input.requests) ? input.requests : []) {
        if (!plain(req)) continue;
        if (person && req.person && req.person !== person) continue;
        if (req.kind && req.kind !== kind) continue;
        if (asOf && validDate(req.from) && req.from > asOf) continue;
        const hrs = Math.max(0, num(req.hours, 0));
        if (req.status === 'approved') approvedHours += hrs;
        else if (req.status === 'pending') pendingHours += hrs;
    }

    const remainingHours = roundCents(earnedTotal - approvedHours);
    const availableAfterPending = roundCents(earnedTotal - approvedHours - pendingHours);

    return {
        person,
        kind,
        accrualMethod: method,
        carriedOver: roundCents(carriedOver),
        carryoverForfeited: roundCents(carryoverForfeited),
        accrued: roundCents(accrued),
        earnedTotal: roundCents(earnedTotal),
        approvedHours: roundCents(approvedHours),
        pendingHours: roundCents(pendingHours),
        remainingHours,
        availableAfterPending,
    };
}

/**
 * Labor cost rollups by department and by role from a computed payroll run or list of pay stubs.
 */
export function laborCostSummary(runOrStubs) {
    const stubs = Array.isArray(runOrStubs) ? runOrStubs : (runOrStubs?.stubs ?? []);
    const makeBucket = name => ({
        name,
        headcount: 0,
        regularHours: 0,
        overtimeHours: 0,
        doubletimeHours: 0,
        mealPenaltyHours: 0,
        totalHours: 0,
        regularPayC: 0,
        overtimePayC: 0,
        doubletimePayC: 0,
        mealPenaltyPayC: 0,
        bonusPayC: 0,
        grossPayC: 0,
        employerTaxesC: 0,
        totalLaborCostC: 0,
    });
    const addTo = (map, key, s) => {
        const label = text(key) ? key.trim() : 'Unassigned';
        if (!map.has(label)) map.set(label, makeBucket(label));
        const b = map.get(label);
        b.headcount += 1;
        b.regularHours += num(s.hours?.regular, 0);
        b.overtimeHours += num(s.hours?.overtime, 0);
        b.doubletimeHours += num(s.hours?.doubletime, 0);
        b.mealPenaltyHours += num(s.hours?.mealPenalty, 0);
        b.totalHours += num(s.hours?.total, 0);
        b.regularPayC += toCents(s.earnings?.regular ?? 0);
        b.overtimePayC += toCents(s.earnings?.overtime ?? 0);
        b.doubletimePayC += toCents(s.earnings?.doubletime ?? 0);
        b.mealPenaltyPayC += toCents(s.earnings?.mealPenalty ?? 0);
        b.bonusPayC += toCents(s.earnings?.bonus ?? 0);
        b.grossPayC += toCents(s.earnings?.gross ?? 0);
        b.employerTaxesC += toCents(s.employerTaxes?.totalEmployerTaxes ?? 0);
        b.totalLaborCostC += toCents(s.totalEmployerCost ?? s.earnings?.gross ?? 0);
    };
    const finalize = b => ({
        name: b.name,
        headcount: b.headcount,
        regularHours: roundHours(b.regularHours),
        overtimeHours: roundHours(b.overtimeHours),
        doubletimeHours: roundHours(b.doubletimeHours),
        mealPenaltyHours: roundHours(b.mealPenaltyHours),
        totalHours: roundHours(b.totalHours),
        regularPay: fromCents(b.regularPayC),
        overtimePay: fromCents(b.overtimePayC),
        doubletimePay: fromCents(b.doubletimePayC),
        mealPenaltyPay: fromCents(b.mealPenaltyPayC),
        bonusPay: fromCents(b.bonusPayC),
        grossPay: fromCents(b.grossPayC),
        employerTaxes: fromCents(b.employerTaxesC),
        totalLaborCost: fromCents(b.totalLaborCostC),
    });

    const depts = new Map(), roles = new Map(), total = makeBucket('Total');
    for (const s of stubs) {
        addTo(depts, s.department, s);
        addTo(roles, s.role, s);
        addTo(new Map([['Total', total]]), 'Total', s);
    }

    return {
        byDepartment: [...depts.values()].sort((a, b) => a.name.localeCompare(b.name)).map(finalize),
        byRole: [...roles.values()].sort((a, b) => a.name.localeCompare(b.name)).map(finalize),
        totals: finalize(total),
    };
}

// ── file paths under `<people>/` ────────────────────────────────────────────────────────────────────────────────────
const suffix = seq => (seq > 1 ? `-${seq}` : '');
export const timecardPath = (peopleDir, person, date, seq = 1) => `${folder(peopleDir)}timecards/${fileStem(person)} ${date}${suffix(seq)}${TIMECARD_EXT}`;
export const shiftPath = (peopleDir, person, date, seq = 1) => `${folder(peopleDir)}schedules/${fileStem(person)} ${date}${suffix(seq)}${SHIFT_EXT}`;
export const leavePath = (peopleDir, person, from, seq = 1) => `${folder(peopleDir)}leave/${fileStem(person)} ${from}${suffix(seq)}${LEAVE_EXT}`;
