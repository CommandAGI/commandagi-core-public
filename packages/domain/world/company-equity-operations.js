/**
 * THE COMPANY'S EQUITY OPERATIONS (docs/operations-and-tools.md § the company app; docs/formats.md § companies,
 * "equity instruments"): a SAFE, a convertible note, a 409A valuation, an option exercise, a warrant exercise and a
 * vesting event, each written into the company's Open Cap Table Format folder as OCF 1.2.0 objects. They are declared
 * beside the company's other operations (./company-operations.js builds them with its own helpers, so this module
 * imports nothing of it) and share its `ctx` contract, its refusal rule (a refusal writes nothing) and its messages'
 * root (`workbench.company`): `company_issue_safe`, `company_issue_note`, `company_add_valuation`,
 * `company_exercise`, `company_exercise_warrant`, `company_record_vesting_event`, `company_add_round`, `company_pro_forma_round`.
 *
 * Each records what the person states. Nothing here signs, files, pays or sends: an exercise or a SAFE is entered in
 * the company's own records after it happened, and the instrument itself is the parties' document.
 *
 * Pure: no DOM, no network.
 */
import { readCapTable, stockIssuanceItem, equityCompensationIssuanceItem, formatQuantity, parseQuantity } from './company.js';
import {
    safeIssuanceItem, noteIssuanceItem, valuationItem, exerciseItem, warrantExerciseItem, vestingEventItem, vestingSchedule, vestedBy,
    quantityText, roundOf, proFormaRound, SAFE_TIMINGS, DAY_COUNTS, COMPOUNDING, ACCRUAL_PERIODS, INTEREST_PAYOUTS,
} from './company-equity.js';

/** The English of these operations (merged into company-operations.js `COMPANY_MESSAGES`). */
export const EQUITY_MESSAGES = {
    operations: {
        issueSafe: {
            label: 'Record a SAFE',
            description: 'Record a SAFE (simple agreement for future equity) the company signed: the amount invested and the terms it converts on at the next equity financing (valuation cap, discount, most favored nation, pre- or post-money), as an OCF SAFE conversion. Only the terms given are written.',
            params: { stakeholder: 'Investor', amount: 'Amount invested', currency: 'Currency', cap: 'Valuation cap', timing: 'The cap is', discount: 'Discount (0.20 for 20%)', mfn: 'Most favored nation', proRata: 'Pro rata (amount)', date: 'Date' },
            values: { timing: { POST_MONEY: 'Post-money', PRE_MONEY: 'Pre-money' } },
        },
        issueNote: {
            label: 'Record a convertible note',
            description: 'Record a convertible note the company signed: the principal, its interest (rate, day count, simple or compounding, deferred or paid in cash) and the cap and discount it converts on at the next equity financing, as an OCF convertible note conversion.',
            params: { stakeholder: 'Lender', amount: 'Principal', currency: 'Currency', rate: 'Interest rate (0.08 for 8%)', dayCount: 'Day count', compounding: 'Interest', accrual: 'Compounds every', payout: 'Interest is', cap: 'Valuation cap', discount: 'Discount (0.20 for 20%)', maturity: 'Matures', date: 'Date' },
            values: {
                dayCount: { ACTUAL_365: 'actual/365', '30_360': '30/360' },
                compounding: { SIMPLE: 'Simple', COMPOUNDING: 'Compounding' },
                accrual: { DAILY: 'Day', MONTHLY: 'Month', QUARTERLY: 'Quarter', SEMI_ANNUAL: 'Half year', ANNUAL: 'Year' },
                payout: { DEFERRED: 'Deferred (converts)', CASH: 'Paid in cash' },
            },
        },
        addValuation: {
            label: 'Record a 409A valuation',
            description: 'Record a 409A valuation of a stock class: the fair market value of a share from a date, who appraised it, and when the board approved it. Option grants are checked against it.',
            params: { stockClass: 'Class', price: 'Value per share', currency: 'Currency', effective: 'Effective from', provider: 'Appraised by', boardApproval: 'Board approved' },
        },
        exercise: {
            label: 'Exercise options',
            description: 'Record an exercise of vested options: the option is exercised for shares of its class at its exercise price. A part exercise leaves the rest as a new grant with the same terms and the rest of its vesting.',
            params: { grant: 'Grant', quantity: 'Shares', date: 'Date', consideration: 'Paid with' },
        },
        exerciseWarrant: {
            label: 'Exercise a warrant',
            description: 'Record a warrant\'s exercise: the warrant becomes shares of a stock class at its exercise price.',
            params: { warrant: 'Warrant', stockClass: 'Class', date: 'Date', consideration: 'Paid with' },
        },
        addRound: {
            label: 'Model a round',
            description: 'Add a priced round to the company\'s code, before it closes: the pre-money valuation, the new money and who puts it in, the pool after the round. The company app shows its pro-forma cap table, with the SAFEs and notes converted on their terms. It records no issuance.',
            params: { name: 'Round name', date: 'Closes', preMoney: 'Pre-money valuation', raise: 'New money', currency: 'Currency', poolTarget: 'Pool after the round (0.10 for 10%)', poolTopUp: 'Pool top-up (shares)', pricePlaces: 'Price decimals', stockClass: 'Class it issues', investments: 'Investments' },
            items: { investments: { stakeholder: 'Investor', amount: 'Amount', instrument: 'Instrument' } },
        },
        proFormaRound: {
            label: 'Pro forma of a round',
            description: 'The pro-forma cap table of a priced round on the cap table as it is: the price per share, each SAFE\'s and note\'s conversion, the pool\'s top-up and every holder\'s part after the round. It writes nothing; it is a model of the stated terms, not legal or tax advice.',
            params: { name: 'Round name', date: 'Closes', preMoney: 'Pre-money valuation', raise: 'New money', currency: 'Currency', poolTarget: 'Pool after the round (0.10 for 10%)', poolTopUp: 'Pool top-up (shares)', pricePlaces: 'Price decimals', stockClass: 'Class it issues', investments: 'Investments' },
            items: { investments: { stakeholder: 'Investor', amount: 'Amount', instrument: 'Instrument' } },
        },
        recordVestingEvent: {
            label: 'Record a vesting event',
            description: 'Record that an event a grant\'s vesting waits on happened (a milestone, a sale, an acceleration): the grant vests what its terms give for it.',
            params: { grant: 'Grant', condition: 'Event', date: 'Date' },
        },
    },
    errors: {
        noGrant: 'The cap table has no live grant {name}',
        noWarrant: 'The cap table has no live warrant {name}',
        unitNotExercised: 'A restricted stock unit is released, not exercised',
        overVested: '{vested} of the grant have vested on {date}, not {quantity}',
        overGrant: 'The grant is for {quantity} shares',
        pendingPart: 'Its vesting waits on an event: exercise it whole, or record the event first',
        noExerciseClass: 'Name the stock class the shares are of',
        noTrigger: 'The warrant names no exercise trigger',
        noCondition: 'The grant\'s vesting terms have no event {name}',
        noTermsGrant: 'The grant vests on no terms',
        discount: 'The discount is a fraction from 0 to 1 (0.20 for 20%)',
        rate: 'The interest rate is a fraction, zero or more (0.08 for 8%)',
        timingNeeded: 'Say whether the cap is pre-money or post-money',
        capOrDiscount: 'A cap and a discount are positive',
        dayCount: 'The day count is ACTUAL_365 or 30_360',
        notBefore: '{date} is before the grant ({grant})',
        round: 'The round does not fit: {why}',
        roundExists: 'The company has a round {name} already',
    },
};

const DECIMAL = '^\\d[\\d,]*(\\.\\d{1,8})?$';
const FRACTION = '^(0?\\.\\d{1,10}|0|1(\\.0{1,10})?)$';
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const CURRENCY = { type: 'string', pattern: '^[A-Z]{3}$' };
const HOLDER = description => ({ type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description });
const label = id => `workbench.company.operations.${id}.label`;
const fraction = raw => (raw === undefined || raw === null || raw === '' ? null : /^(0?\.\d{1,10}|0|1(\.0{1,10})?)$/.test(String(raw)) ? String(raw) : undefined);

/**
 * The operations, made with company-operations.js's own helpers `h`: { capTable, addItem, oneOf, refused, day,
 * quantity, plainNumber }.
 */
export function equityOperations(h) {
    const { capTable, addItem, oneOf, refused, day, quantity, plainNumber } = h;
    const currencyOf = (p, ctx) => { const c = p.currency ?? ctx.currency; if (!c) throw refused(ctx, 'noCurrency', {}); return c; };
    const holderOf = (ctx, cap, named) => oneOf(ctx, cap.items.OCF_STAKEHOLDERS_FILE ?? [], named, x => x.name?.legal_name, 'noStakeholder');
    const read = cap => readCapTable({ manifest: cap.manifest, files: cap.parsed });
    /** A live security of `kind` by its security id, its transaction id or its custom id. */
    const liveOf = (ctx, cap, named, kind, missing) => {
        const live = read(cap).securities.filter(s => s.kind === kind), want = String(named ?? '').trim();
        const found = live.filter(s => s.securityId === want || s.tx === want || s.issuance?.custom_id === want);
        if (found.length > 1) throw refused(ctx, 'ambiguous', { name: want });
        if (!found.length) throw refused(ctx, missing, { name: want });
        return found[0];
    };
    const terms = (p, ctx) => {
        const cap = p.cap === undefined || p.cap === null || p.cap === '' ? null : quantity(p.cap);
        if (cap === null && !(p.cap === undefined || p.cap === null || p.cap === '')) throw refused(ctx, 'capOrDiscount', {});
        const discount = fraction(p.discount);
        if (discount === undefined || discount === '0') throw refused(ctx, 'discount', {});
        return { cap: cap === null ? null : plainNumber(p.cap), discount };
    };
    const customId = (cap, prefix) => `${prefix}-${(cap.items.OCF_TRANSACTIONS_FILE ?? []).length + 1}`;

    const issueSafe = Object.freeze({
        id: 'issueSafe', label: label('issueSafe'), icon: 'plus',
        params: {
            type: 'object',
            properties: {
                stakeholder: HOLDER('Who invested: a stakeholder\'s id, or its legal name when one stakeholder only has it.'),
                amount: { type: 'string', pattern: DECIMAL, description: 'The amount invested, as decimal text, more than zero (500000).' },
                currency: { ...CURRENCY, description: 'The amount\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
                cap: { type: 'string', pattern: DECIMAL, description: 'The valuation cap, as decimal text (10000000). Absent: the SAFE has no cap.' },
                timing: { type: 'string', enum: [...SAFE_TIMINGS], 'x-widget': 'select', description: 'Whether the cap is a post-money valuation (POST_MONEY, the YC SAFE since 2018) or a pre-money one (PRE_MONEY). Required with a cap.' },
                discount: { type: 'string', pattern: FRACTION, description: 'The discount on the round price, as a fraction (0.20 for 20%). Absent: no discount.' },
                mfn: { type: 'boolean', default: false, description: 'A most favored nation SAFE: it takes the better terms of SAFEs the company issues after it.' },
                proRata: { type: 'string', pattern: DECIMAL, description: 'The amount the holder may buy in the next round, when the SAFE grants one (decimal text).' },
                date: { ...DATE, description: 'The date the SAFE was signed (YYYY-MM-DD).' },
            },
            required: ['stakeholder', 'amount', 'mfn', 'date'],
            additionalProperties: false,
        },
        defaults: ctx => ({ date: ctx.today(), timing: 'POST_MONEY', mfn: false, ...(ctx.currency ? { currency: ctx.currency } : {}) }),
        async run(p, ctx) {
            const date = day(ctx, p.date);
            if (quantity(p.amount) === null) throw refused(ctx, 'amount', {});
            const t = terms(p, ctx);
            if (t.cap !== null && !SAFE_TIMINGS.includes(p.timing)) throw refused(ctx, 'timingNeeded', {});
            if (p.proRata !== undefined && p.proRata !== null && p.proRata !== '' && quantity(p.proRata) === null) throw refused(ctx, 'amount', {});
            const currency = currencyOf(p, ctx), cap = await capTable(ctx), holder = holderOf(ctx, cap, p.stakeholder);
            const id = ctx.uuid(), securityId = ctx.uuid(), cid = customId(cap, 'SAFE');
            const file = await addItem(ctx, cap, 'transactions_files', safeIssuanceItem({ id, securityId, customId: cid, date, stakeholderId: holder.id, amount: plainNumber(p.amount), currency, cap: t.cap, discount: t.discount, mfn: !!p.mfn, timing: t.cap !== null ? p.timing : (SAFE_TIMINGS.includes(p.timing) ? p.timing : null), proRata: p.proRata ? plainNumber(p.proRata) : null }));
            return { id, securityId, customId: cid, file };
        },
    });

    const issueNote = Object.freeze({
        id: 'issueNote', label: label('issueNote'), icon: 'plus',
        params: {
            type: 'object',
            properties: {
                stakeholder: HOLDER('Who lent the money: a stakeholder\'s id, or its legal name when one stakeholder only has it.'),
                amount: { type: 'string', pattern: DECIMAL, description: 'The principal, as decimal text, more than zero (250000).' },
                currency: { ...CURRENCY, description: 'The principal\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
                rate: { type: 'string', pattern: FRACTION, description: 'The yearly interest rate as a fraction (0.08 for 8%), from the date of the note.' },
                dayCount: { type: 'string', enum: [...DAY_COUNTS], default: 'ACTUAL_365', 'x-widget': 'select', description: 'How days count toward a year: actual days over 365 (ACTUAL_365) or 30-day months over 360 (30_360).' },
                compounding: { type: 'string', enum: [...COMPOUNDING], default: 'SIMPLE', 'x-widget': 'select', description: 'Simple interest on the principal (SIMPLE), or interest added to the balance each accrual period (COMPOUNDING).' },
                accrual: { type: 'string', enum: [...ACCRUAL_PERIODS], default: 'ANNUAL', 'x-widget': 'select', description: 'The period interest compounds over (DAILY, MONTHLY, QUARTERLY, SEMI_ANNUAL, ANNUAL).' },
                payout: { type: 'string', enum: [...INTEREST_PAYOUTS], default: 'DEFERRED', 'x-widget': 'select', description: 'Interest deferred until the note converts (DEFERRED), or paid in cash (CASH).' },
                cap: { type: 'string', pattern: DECIMAL, description: 'The valuation cap the note converts at, as decimal text. Absent: no cap.' },
                discount: { type: 'string', pattern: FRACTION, description: 'The discount on the round price, as a fraction (0.20 for 20%). Absent: no discount.' },
                maturity: { ...DATE, description: 'The date the note matures (YYYY-MM-DD), after the date of the note.' },
                date: { ...DATE, description: 'The date of the note (YYYY-MM-DD); interest accrues from it.' },
            },
            required: ['stakeholder', 'amount', 'rate', 'dayCount', 'compounding', 'accrual', 'payout', 'date'],
            additionalProperties: false,
        },
        defaults: ctx => ({ date: ctx.today(), dayCount: 'ACTUAL_365', compounding: 'SIMPLE', accrual: 'ANNUAL', payout: 'DEFERRED', ...(ctx.currency ? { currency: ctx.currency } : {}) }),
        async run(p, ctx) {
            const date = day(ctx, p.date), maturity = p.maturity === undefined || p.maturity === null || p.maturity === '' ? null : day(ctx, p.maturity);
            if (maturity && maturity <= date) throw refused(ctx, 'expiry', {});
            if (quantity(p.amount) === null) throw refused(ctx, 'amount', {});
            if (fraction(p.rate) === undefined || fraction(p.rate) === null) throw refused(ctx, 'rate', {});
            if (!DAY_COUNTS.includes(p.dayCount)) throw refused(ctx, 'dayCount', {});
            const t = terms(p, ctx), currency = currencyOf(p, ctx), cap = await capTable(ctx), holder = holderOf(ctx, cap, p.stakeholder);
            const id = ctx.uuid(), securityId = ctx.uuid(), cid = customId(cap, 'CN');
            const file = await addItem(ctx, cap, 'transactions_files', noteIssuanceItem({
                id, securityId, customId: cid, date, stakeholderId: holder.id, amount: plainNumber(p.amount), currency, rate: p.rate,
                dayCount: p.dayCount, compounding: COMPOUNDING.includes(p.compounding) ? p.compounding : 'SIMPLE', accrual: ACCRUAL_PERIODS.includes(p.accrual) ? p.accrual : 'ANNUAL',
                payout: INTEREST_PAYOUTS.includes(p.payout) ? p.payout : 'DEFERRED', cap: t.cap, discount: t.discount, maturity,
            }));
            return { id, securityId, customId: cid, file };
        },
    });

    const addValuation = Object.freeze({
        id: 'addValuation', label: label('addValuation'), icon: 'plus',
        params: {
            type: 'object',
            properties: {
                stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class valued: a stock class\'s id, or its name when one class only has it.' },
                price: { type: 'string', pattern: DECIMAL, description: 'The fair market value of one share, as decimal text (0.42).' },
                currency: { ...CURRENCY, description: 'The value\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
                effective: { ...DATE, description: 'The day the valuation is effective from (YYYY-MM-DD).' },
                provider: { type: 'string', pattern: '\\S', description: 'Who appraised it (the valuation firm).' },
                boardApproval: { ...DATE, description: 'The day the board approved it (YYYY-MM-DD).' },
            },
            required: ['stockClass', 'price', 'effective'],
            additionalProperties: false,
        },
        defaults: ctx => ({ effective: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
        async run(p, ctx) {
            const effective = day(ctx, p.effective), board = p.boardApproval ? day(ctx, p.boardApproval) : null;
            if (quantity(p.price) === null) throw refused(ctx, 'price', {});
            const currency = currencyOf(p, ctx), cap = await capTable(ctx);
            const stockClass = oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass');
            const id = ctx.uuid();
            const file = await addItem(ctx, cap, 'valuations_files', valuationItem({ id, stockClassId: stockClass.id, price: plainNumber(p.price), currency, effective, provider: p.provider ?? null, boardApproval: board }));
            return { id, file };
        },
    });

    const exercise = Object.freeze({
        id: 'exercise', label: label('exercise'), icon: 'check',
        params: {
            type: 'object',
            properties: {
                grant: { type: 'string', pattern: '\\S', 'x-pick': 'grant', description: 'The option grant: its security id, its transaction id, or its custom id (OP-3).' },
                quantity: { type: 'string', pattern: DECIMAL, description: 'How many shares are exercised, as decimal text, no more than have vested (unless the grant may be exercised early).' },
                date: { ...DATE, description: 'The date of the exercise (YYYY-MM-DD).' },
                consideration: { type: 'string', pattern: '\\S', description: 'What was paid, in words (2,500.00 USD by wire).' },
            },
            required: ['grant', 'quantity', 'date'],
            additionalProperties: false,
        },
        defaults: ctx => ({ date: ctx.today() }),
        async run(p, ctx) {
            const date = day(ctx, p.date), q = quantity(p.quantity);
            if (q === null || q % (10n ** 8n) !== 0n) throw refused(ctx, 'quantity', {});
            const cap = await capTable(ctx), grant = liveOf(ctx, cap, p.grant, 'equity-compensation', 'noGrant'), g = grant.issuance;
            if (g.compensation_type === 'RSU') throw refused(ctx, 'unitNotExercised', {});
            if (date < grant.date) throw refused(ctx, 'notBefore', { date, grant: grant.date });
            if (q > grant.quantity) throw refused(ctx, 'overGrant', { quantity: formatQuantity(grant.quantity, 0) });
            // Vesting on the day of the exercise, from the grant's own terms and its vesting transactions.
            const txs = cap.items.OCF_TRANSACTIONS_FILE ?? [], mine = txs.filter(t => t.security_id === grant.securityId && t.date <= date);
            const terms = g.vesting_terms_id ? (cap.items.OCF_VESTING_TERMS_FILE ?? []).find(v => v.id === g.vesting_terms_id) ?? null : null;
            const schedule = g.vesting_terms_id || g.vestings?.length ? vestingSchedule({
                terms, quantity: grant.quantity, vestings: g.vestings,
                starts: new Map(mine.filter(t => t.object_type === 'TX_VESTING_START').map(t => [t.vesting_condition_id, t.date])),
                events: new Map(mine.filter(t => t.object_type === 'TX_VESTING_EVENT').map(t => [t.vesting_condition_id, t.date])),
            }) : null;
            const accelerations = mine.filter(t => t.object_type === 'TX_VESTING_ACCELERATION').map(t => ({ date: t.date, quantity: parseQuantity(String(t.quantity ?? '0'), '.') ?? 0n }));
            const vested = schedule ? vestedBy(schedule, date, { quantity: grant.quantity, accelerations }) ?? 0n : grant.quantity;
            if (q > vested && !g.early_exercisable) throw refused(ctx, 'overVested', { vested: formatQuantity(vested, 0), date, quantity: formatQuantity(q, 0) });
            const rest = grant.quantity - q;
            if (rest > 0n && schedule?.pending?.length) throw refused(ctx, 'pendingPart', {});
            const id = ctx.uuid(), stockId = ctx.uuid(), price = g.exercise_price ?? { amount: '0', currency: ctx.currency ?? 'USD' };
            const items = [
                stockIssuanceItem({ id: ctx.uuid(), securityId: stockId, customId: customId(cap, 'CS'), date, stakeholderId: g.stakeholder_id, stockClassId: g.stock_class_id, quantity: quantityText(q), price: price.amount, currency: price.currency }),
            ];
            const resulting = [stockId];
            if (rest > 0n) {
                // The rest stays a grant with the same terms; what is left of its vesting goes with it as exact dated vestings.
                const balanceId = ctx.uuid(), left = vested > q ? vested - q : 0n;
                const future = (schedule?.tranches ?? []).filter(t => t.date > date);
                const vestings = schedule ? [...(left ? [{ date, amount: quantityText(left) }] : []), ...future.map(t => ({ date: t.date, amount: quantityText(t.quantity) }))] : null;
                const balance = equityCompensationIssuanceItem({
                    id: ctx.uuid(), securityId: balanceId, customId: `${g.custom_id ?? 'OP'}-B`, date, stakeholderId: g.stakeholder_id, stockPlanId: g.stock_plan_id, stockClassId: g.stock_class_id,
                    quantity: quantityText(rest), exercisePrice: g.exercise_price?.amount ?? null, currency: g.exercise_price?.currency, compensationType: g.compensation_type, expirationDate: g.expiration_date ?? null,
                });
                if (vestings) balance.vestings = vestings;
                if (g.early_exercisable) balance.early_exercisable = true;
                items.push(balance);
                resulting.push(balanceId);
            }
            items.unshift(exerciseItem({ id, securityId: grant.securityId, date, quantity: quantityText(q), resultingIds: resulting, consideration: p.consideration ? String(p.consideration).trim() : null }));
            const file = await addItem(ctx, cap, 'transactions_files', items);
            return { id, stock: stockId, balance: resulting[1] ?? null, file };
        },
    });

    const exerciseWarrant = Object.freeze({
        id: 'exerciseWarrant', label: label('exerciseWarrant'), icon: 'check',
        params: {
            type: 'object',
            properties: {
                warrant: { type: 'string', pattern: '\\S', 'x-pick': 'warrant', description: 'The warrant: its security id, its transaction id, or its custom id (W-2).' },
                stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class of the shares, when the warrant does not name one: a stock class\'s id, or its name when one class only has it.' },
                date: { ...DATE, description: 'The date of the exercise (YYYY-MM-DD).' },
                consideration: { type: 'string', pattern: '\\S', description: 'What was paid, in words.' },
            },
            required: ['warrant', 'date'],
            additionalProperties: false,
        },
        defaults: ctx => ({ date: ctx.today() }),
        async run(p, ctx) {
            const date = day(ctx, p.date), cap = await capTable(ctx), w = liveOf(ctx, cap, p.warrant, 'warrant', 'noWarrant'), issuance = w.issuance;
            if (date < w.date) throw refused(ctx, 'notBefore', { date, grant: w.date });
            const trigger = (issuance.exercise_triggers ?? [])[0];
            if (!trigger?.trigger_id) throw refused(ctx, 'noTrigger', {});
            const named = trigger.conversion_right?.converts_to_stock_class_id ?? null;
            const stockClass = p.stockClass ? oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass').id : named;
            if (!stockClass) throw refused(ctx, 'noExerciseClass', {});
            const id = ctx.uuid(), stockId = ctx.uuid(), price = issuance.exercise_price ?? { amount: '0', currency: issuance.purchase_price?.currency ?? ctx.currency ?? 'USD' };
            const file = await addItem(ctx, cap, 'transactions_files', [
                warrantExerciseItem({ id, securityId: w.securityId, date, triggerId: trigger.trigger_id, resultingIds: [stockId], consideration: p.consideration ? String(p.consideration).trim() : null }),
                stockIssuanceItem({ id: ctx.uuid(), securityId: stockId, customId: customId(cap, 'CS'), date, stakeholderId: issuance.stakeholder_id, stockClassId: stockClass, quantity: quantityText(w.quantity), price: price.amount, currency: price.currency }),
            ]);
            return { id, stock: stockId, file };
        },
    });

    const recordVestingEvent = Object.freeze({
        id: 'recordVestingEvent', label: label('recordVestingEvent'), icon: 'flag',
        params: {
            type: 'object',
            properties: {
                grant: { type: 'string', pattern: '\\S', 'x-pick': 'grant', description: 'The grant (or stock or warrant) on vesting terms: its security id, its transaction id, or its custom id.' },
                condition: { type: 'string', pattern: '\\S', 'x-pick': 'condition', description: 'The event condition of its vesting terms that was met: its id, or its description when one condition only has it.' },
                date: { ...DATE, description: 'The date of the event (YYYY-MM-DD).' },
            },
            required: ['grant', 'condition', 'date'],
            additionalProperties: false,
        },
        defaults: ctx => ({ date: ctx.today() }),
        async run(p, ctx) {
            const date = day(ctx, p.date), cap = await capTable(ctx), all = read(cap).securities.filter(s => s.kind !== 'convertible');
            const want = String(p.grant).trim(), found = all.filter(s => s.securityId === want || s.tx === want || s.issuance?.custom_id === want);
            if (found.length !== 1) throw refused(ctx, found.length ? 'ambiguous' : 'noGrant', { name: want });
            const s = found[0], terms = (cap.items.OCF_VESTING_TERMS_FILE ?? []).find(v => v.id === s.issuance?.vesting_terms_id);
            if (!terms) throw refused(ctx, 'noTermsGrant', {});
            const events = (terms.vesting_conditions ?? []).filter(c => c.trigger?.type === 'VESTING_EVENT');
            const condition = oneOf(ctx, events, p.condition, c => c.description, 'noCondition');
            const id = ctx.uuid();
            const file = await addItem(ctx, cap, 'transactions_files', vestingEventItem({ id, securityId: s.securityId, date, conditionId: condition.id }));
            return { id, file };
        },
    });

    // A round's terms, as `<Round>` declares them (company-equity.js `roundOf`).
    const ROUND = {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The round\'s name (Series A).' },
            date: { ...DATE, description: 'The day it is to close (YYYY-MM-DD): a note\'s interest is counted to it.' },
            preMoney: { type: 'string', pattern: DECIMAL, description: 'The pre-money valuation, as decimal text (20000000).' },
            raise: { type: 'string', pattern: DECIMAL, description: 'The new money, as decimal text. With investments, they add up to it; without, it is one line, "new investors".' },
            currency: { ...CURRENCY, description: 'The round\'s currency (ISO 4217: USD). A convertible in another currency is not converted.' },
            poolTarget: { type: 'string', pattern: FRACTION, description: 'The unissued pool\'s part of the fully diluted total after the round, as a fraction (0.10 for 10%): the pool grows before the round to reach it.' },
            poolTopUp: { type: 'string', pattern: DECIMAL, description: 'Shares the pool grows by before the round, instead of a target.' },
            pricePlaces: { type: 'integer', minimum: 0, maximum: 8, description: 'The decimals the price per share is rounded down to (4 when absent).' },
            stockClass: { type: 'string', pattern: '\\S', description: 'The class the round issues (Series A Preferred). Absent: "<name> Preferred".' },
            investments: {
                type: 'array', description: 'Who puts the new money in.',
                items: { type: 'object', properties: { stakeholder: { type: 'string', pattern: '\\S', description: 'A stakeholder\'s name or id, or a new investor\'s name.' }, amount: { type: 'string', pattern: DECIMAL, description: 'The amount, as decimal text.' }, instrument: { type: 'string', pattern: '\\S', description: 'The class this investment buys, when not the round\'s.' } }, required: ['stakeholder', 'amount'], additionalProperties: false },
            },
        },
        required: ['name', 'preMoney'],
        additionalProperties: false,
    };
    /** A round's terms as the company document keeps them: decimal text without group marks, nothing left empty. */
    const roundTerms = p => Object.fromEntries(Object.entries({
        name: String(p.name ?? '').trim(), date: p.date || undefined, preMoney: p.preMoney ? plainNumber(p.preMoney) : p.preMoney, raise: p.raise ? plainNumber(p.raise) : undefined,
        currency: p.currency || undefined, poolTarget: p.poolTarget || undefined, poolTopUp: p.poolTopUp ? plainNumber(p.poolTopUp) : undefined, pricePlaces: p.pricePlaces ?? undefined, stockClass: p.stockClass || undefined,
        investments: (p.investments ?? []).map(x => Object.fromEntries(Object.entries({ stakeholder: String(x.stakeholder ?? '').trim(), amount: plainNumber(x.amount ?? ''), instrument: x.instrument || undefined }).filter(([, v]) => v !== undefined))),
    }).filter(([, v]) => v !== undefined));
    /** The pro forma as text an agent reads (no BigInt): the price, the money, the pool and each holder's part. */
    const summary = r => ({
        price: formatQuantity(r.price, 2), preMoney: formatQuantity(r.preMoney, 2), newMoney: formatQuantity(r.newMoney, 2), postMoney: formatQuantity(r.postMoney, 2), currency: r.currency,
        poolTopUp: formatQuantity(r.poolIncrease, 0), poolAfter: formatQuantity(r.totals.pool, 0), poolPercent: r.totals.poolPct, fullyDilutedAfter: formatQuantity(r.totals.after, 0),
        conversions: r.conversions.map(c => ({ holder: c.holder, kind: c.kind, amount: formatQuantity(c.amount, 2), interest: formatQuantity(c.interest, 2), at: c.basis, price: c.price === null ? null : formatQuantity(c.price, 2), shares: formatQuantity(c.shares, 0) })),
        investments: r.investments.map(x => ({ holder: x.holder, instrument: x.instrument, amount: formatQuantity(x.amount, 2), shares: formatQuantity(x.shares, 0) })),
        table: r.table.map(t => ({ holder: t.holder, before: formatQuantity(t.before, 0), after: formatQuantity(t.after, 0), percent: t.pct })),
        notConverted: r.notConverted, readings: r.readings, problems: r.problems,
    });
    const modelOf = async (p, ctx) => {
        const terms = roundTerms(p), model = roundOf(terms);
        if (model.problems.length) throw refused(ctx, 'round', { why: model.problems.join('; ') });
        const r = proFormaRound(read(await capTable(ctx)), model, { on: ctx.today() });
        if (r.problems?.length && !r.table) throw refused(ctx, 'round', { why: r.problems.join('; ') });
        return { terms, r };
    };
    const proForma = Object.freeze({
        id: 'proFormaRound', label: label('proFormaRound'), icon: 'chart', params: ROUND,
        defaults: ctx => ({ poolTarget: '0.10', ...(ctx.currency ? { currency: ctx.currency } : {}), investments: [{}] }),
        async run(p, ctx) { return summary((await modelOf(p, ctx)).r); },
    });
    const addRound = Object.freeze({
        id: 'addRound', label: label('addRound'), icon: 'plus', params: ROUND,
        defaults: ctx => ({ poolTarget: '0.10', ...(ctx.currency ? { currency: ctx.currency } : {}), investments: [{}] }),
        async run(p, ctx) {
            const { terms, r } = await modelOf(p, ctx);
            if ((ctx.company?.rounds ?? []).some(x => x.name === terms.name)) throw refused(ctx, 'roundExists', { name: terms.name });
            const next = { ...ctx.company, rounds: [...(ctx.company?.rounds ?? []), terms] }, result = { round: terms, proForma: summary(r) };
            // The round is an element of the company's code.
            await ctx.saveCompany(next);
            return result;
        },
    });

    return [issueSafe, issueNote, addValuation, exercise, exerciseWarrant, recordVestingEvent, addRound, proForma];
}
