/**
 * Hierarchical integer-microdollar budget accounts (pure, zero external dependencies).
 *
 * Models a rooted budget tree where every dollar amount is represented strictly as
 * a safe JavaScript integer in microdollars (`MICROS_PER_USD = 1_000_000`). Floating
 * point numbers, NaN, Infinity, strings, and unsafe integers are rejected.
 *
 * Three grant bases move funds from a parent account to a direct child account:
 *   - `direct`: moves the full authorized amount immediately.
 *   - `periodic`: releases fixed tranches on a UTC-anchored calendar schedule with
 *     end-of-month clamping (e.g. Jan 31 + 1 month -> Feb 28/29 -> Mar 31) and finite
 *     `paymentCount` tracking.
 *   - `milestone`: reserves funds in the parent against a testable criterion,
 *     accepts versioned evidence submissions, and gates release on independent
 *     review (`reviewer !== requester && reviewer !== submitter`). Root milestones
 *     additionally require `reviewerIsHuman === true`.
 *
 * Pure and immutable: every state-transition function returns a new ledger object
 * with an incremented `revision`, leaving the input ledger unchanged.
 */

export const MICROS_PER_USD = 1_000_000;

export const BUDGET_LEDGER_SCHEMA = 'commandagi.budget-ledger/v1';

export const GRANT_BASES = Object.freeze(['direct', 'periodic', 'milestone']);

export const PERIODIC_CADENCES = Object.freeze([
    'minutely',
    'hourly',
    'daily',
    'weekly',
    'monthly',
    'quarterly',
    'yearly',
]);

export const REQUEST_STATUSES = Object.freeze([
    'pending',
    'approved',
    'returned',
    'rejected',
    'cancelled',
]);

export const MILESTONE_STATUSES = Object.freeze([
    'reserved',
    'evidence_submitted',
    'returned',
    'released',
    'cancelled',
]);

export const GRANT_STATUSES = Object.freeze(['active', 'completed', 'cancelled']);

const GRANT_BASIS_SET = new Set(GRANT_BASES);
const PERIODIC_CADENCE_SET = new Set(PERIODIC_CADENCES);

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

const DEFAULT_EPOCH_ISO = '1970-01-01T00:00:00.000Z';

export class BudgetLedgerError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     * @param {Record<string, unknown>} [details]
     */
    constructor(code, message, details = undefined) {
        super(message);
        this.name = 'BudgetLedgerError';
        this.code = code;
        if (details !== undefined) this.details = details;
    }
}

function canonicalActor(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function assertNonEmptyString(value, label) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new BudgetLedgerError('INVALID_ARG', `${label} must be a non-empty string`);
    }
    return value.trim();
}

function assertOptionalString(value, label) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
        throw new BudgetLedgerError('INVALID_ARG', `${label} must be a string`);
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function assertIntegerMicros(value, label, { allowZero = false } = {}) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new BudgetLedgerError(
            'INVALID_AMOUNT',
            `${label} must be a safe integer in microdollars (no floats)`,
            { label, value },
        );
    }
    if (allowZero ? value < 0 : value <= 0) {
        throw new BudgetLedgerError(
            'INVALID_AMOUNT',
            `${label} must be ${allowZero ? 'non-negative' : 'positive'} integer microdollars`,
            { label, value },
        );
    }
    return value;
}

function assertPositiveSafeInt(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new BudgetLedgerError('INVALID_ARG', `${label} must be a positive safe integer`, { label, value });
    }
    return value;
}

function assertNonNegativeSafeInt(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new BudgetLedgerError('INVALID_ARG', `${label} must be a non-negative safe integer`, { label, value });
    }
    return value;
}

function safeAdd(a, b, label = 'sum') {
    assertIntegerMicros(a, `${label} lhs`, { allowZero: true });
    assertIntegerMicros(b, `${label} rhs`, { allowZero: true });
    const result = a + b;
    if (!Number.isSafeInteger(result)) {
        throw new BudgetLedgerError('INTEGER_OVERFLOW', `${label} overflows safe integer range`, { a, b });
    }
    return result;
}

function safeSub(a, b, label = 'difference') {
    assertIntegerMicros(a, `${label} lhs`, { allowZero: true });
    assertIntegerMicros(b, `${label} rhs`, { allowZero: true });
    const result = a - b;
    if (!Number.isSafeInteger(result) || result < 0) {
        throw new BudgetLedgerError('INSUFFICIENT_HEADROOM', `${label} would become negative`, { a, b });
    }
    return result;
}

function safeMul(a, b, label = 'product') {
    assertNonNegativeSafeInt(a, `${label} lhs`);
    assertNonNegativeSafeInt(b, `${label} rhs`);
    if (a !== 0 && b > Math.floor(Number.MAX_SAFE_INTEGER / a)) {
        throw new BudgetLedgerError('INTEGER_OVERFLOW', `${label} overflows safe integer range`, { a, b });
    }
    return a * b;
}

function parseUtcIso(value, label = 'timestamp') {
    const raw = assertNonEmptyString(value, label);
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) {
        throw new BudgetLedgerError('INVALID_TIMESTAMP', `${label} must be a valid ISO-8601 timestamp`, { value });
    }
    return { ms, iso: new Date(ms).toISOString() };
}

function resolveTimestamp(now) {
    if (now === undefined || now === null) return DEFAULT_EPOCH_ISO;
    return parseUtcIso(now, 'now').iso;
}

function assertLedger(ledger) {
    if (!ledger || typeof ledger !== 'object' || ledger.schema !== BUDGET_LEDGER_SCHEMA || !ledger.accounts) {
        throw new BudgetLedgerError('INVALID_ARG', 'Expected a valid budget ledger');
    }
}

function assertExpectedRevision(ledger, expectedRevision) {
    if (expectedRevision === undefined) return;
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new BudgetLedgerError('INVALID_ARG', 'expectedRevision must be a non-negative safe integer', {
            expectedRevision,
        });
    }
    if (expectedRevision !== ledger.revision) {
        throw new BudgetLedgerError(
            'REVISION_CONFLICT',
            `Expected revision ${expectedRevision} but ledger is at revision ${ledger.revision}`,
            { expectedRevision, actualRevision: ledger.revision },
        );
    }
}

function getAccountOrThrow(ledger, accountId, label = 'accountId') {
    const id = assertNonEmptyString(accountId, label);
    if (!Object.hasOwn(ledger.accounts, id)) {
        throw new BudgetLedgerError('NOT_FOUND', `Account "${id}" does not exist`, { accountId: id });
    }
    return ledger.accounts[id];
}

function ancestorsToRoot(ledger, accountId) {
    const chain = [];
    const seen = new Set();
    let current = getAccountOrThrow(ledger, accountId);
    while (current) {
        if (seen.has(current.id)) {
            throw new BudgetLedgerError('CORRUPT_TREE', `Cycle detected at account "${current.id}"`, {
                accountId: current.id,
            });
        }
        seen.add(current.id);
        chain.push(current);
        current = current.parentId === null ? null : getAccountOrThrow(ledger, current.parentId, 'parentId');
    }
    return chain;
}

function assertNotPaused(ledger, accountId) {
    const chain = ancestorsToRoot(ledger, accountId);
    const pausedNode = chain.find(acc => acc.paused);
    if (pausedNode) {
        const message =
            pausedNode.id === accountId
                ? `Account "${accountId}" is paused`
                : `Account "${accountId}" is effectively paused by ancestor "${pausedNode.id}"`;
        throw new BudgetLedgerError('PAUSED', message, {
            accountId,
            pausedByAccountId: pausedNode.id,
            reason: pausedNode.pauseReason ?? null,
        });
    }
}

function assertParentChild(ledger, parentId, childId) {
    const parent = getAccountOrThrow(ledger, parentId, 'parentId');
    const child = getAccountOrThrow(ledger, childId, 'childId');
    if (child.parentId !== parent.id) {
        throw new BudgetLedgerError(
            'INVALID_ARG',
            `Account "${child.id}" is not a direct child of "${parent.id}"`,
            { parentId: parent.id, childId: child.id, actualParentId: child.parentId },
        );
    }
    return { parent, child };
}

function nextSequence(ledger) {
    return (ledger.nextSeq ?? 1);
}

function appendEvent(ledger, type, actor, at, payload) {
    const nextRevision = safeAdd(ledger.revision, 1, 'revision');
    const event = {
        revision: nextRevision,
        type,
        actor,
        at,
        ...payload,
    };
    return {
        revision: nextRevision,
        events: [...ledger.events, event],
    };
}

function markRequestApprovedIfProvided(ledger, requestId, grant, actor, at) {
    if (requestId === undefined || requestId === null) return ledger.requests;
    const reqId = assertNonEmptyString(requestId, 'requestId');
    if (!Object.hasOwn(ledger.requests, reqId)) {
        throw new BudgetLedgerError('NOT_FOUND', `Funding request "${reqId}" does not exist`, { requestId: reqId });
    }
    const existing = ledger.requests[reqId];
    if (existing.status !== 'pending') {
        throw new BudgetLedgerError(
            'INVALID_STATE',
            `Funding request "${reqId}" is "${existing.status}", expected "pending"`,
            { requestId: reqId, status: existing.status },
        );
    }

    if (canonicalActor(actor) === canonicalActor(existing.requester)) {
        throw new BudgetLedgerError(
            'INDEPENDENT_REVIEW_REQUIRED',
            `Actor "${actor}" cannot self-approve funding request "${reqId}" submitted by "${existing.requester}"`,
            { requestId: reqId, approver: actor, requester: existing.requester },
        );
    }

    const mismatches = [];
    if (grant.parentId !== existing.parentId) mismatches.push('parentId');
    if (grant.childId !== existing.childId) mismatches.push('childId');
    if (grant.basis !== existing.basis) mismatches.push('basis');
    if (canonicalActor(grant.requester) !== canonicalActor(existing.requester)) mismatches.push('requester');

    const grantAmountMicros =
        grant.basis === 'periodic' ? grant.amountPerReleaseMicros : grant.authorizedMicros;
    if (grantAmountMicros !== existing.amountMicros) mismatches.push('amountMicros');

    if (existing.basis === 'milestone' && grant.criterion !== existing.criterion) {
        mismatches.push('criterion');
    }
    if (existing.basis === 'periodic') {
        if (grant.cadence !== existing.cadence) mismatches.push('cadence');
        if (grant.interval !== existing.interval) mismatches.push('interval');
        if (grant.startIso !== existing.startIso) mismatches.push('startIso');
        if (grant.paymentCount !== existing.paymentCount) mismatches.push('paymentCount');
    }

    if (mismatches.length > 0) {
        throw new BudgetLedgerError(
            'REQUEST_MISMATCH',
            `Grant does not match pending funding request "${reqId}" (${mismatches.join(', ')})`,
            { requestId: reqId, mismatches },
        );
    }

    return {
        ...ledger.requests,
        [reqId]: {
            ...existing,
            status: 'approved',
            grantId: grant.id,
            decidedBy: actor,
            decidedAt: at,
        },
    };
}

function buildRequestIdempotencyKey({
    requester,
    parentId,
    childId,
    basis,
    amountMicros,
    criterion,
    cadence,
    interval,
    startIso,
    paymentCount,
    reason,
}) {
    return JSON.stringify([
        canonicalActor(requester),
        parentId,
        childId,
        basis,
        amountMicros,
        criterion ?? '',
        cadence ?? '',
        interval ?? '',
        startIso ?? '',
        paymentCount ?? '',
        reason ?? '',
    ]);
}

function daysInUtcMonth(year, month0) {
    return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

function addUtcMonthsClamped(base, monthsToAdd) {
    const totalMonths = base.year * 12 + base.month + monthsToAdd;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = totalMonths - targetYear * 12;
    const maxDay = daysInUtcMonth(targetYear, targetMonth);
    const targetDay = Math.min(base.day, maxDay);
    const result = new Date(
        Date.UTC(targetYear, targetMonth, targetDay, base.hour, base.minute, base.second, base.ms),
    );
    if (!Number.isFinite(result.getTime())) {
        throw new BudgetLedgerError('INVALID_TIMESTAMP', 'Computed periodic release timestamp is out of range');
    }
    return result.toISOString();
}

/**
 * Compute the UTC ISO-8601 timestamp for a periodic release anchored to `startIso`.
 * Calendar cadences (`monthly`, `quarterly`, `yearly`) always anchor to the original
 * day-of-month and clamp to the target month's last day (e.g. Jan 31 + 1m -> Feb 28/29,
 * Jan 31 + 2m -> Mar 31).
 *
 * @param {string} startIso
 * @param {'minutely'|'hourly'|'daily'|'weekly'|'monthly'|'quarterly'|'yearly'} cadence
 * @param {number} [interval=1]
 * @param {number} [releaseIndex=0]
 * @returns {string}
 */
export function nextPeriodicReleaseAt(startIso, cadence, interval = 1, releaseIndex = 0) {
    const { ms } = parseUtcIso(startIso, 'startIso');
    if (typeof cadence !== 'string' || !PERIODIC_CADENCE_SET.has(cadence)) {
        throw new BudgetLedgerError(
            'INVALID_CADENCE',
            `Unsupported periodic cadence "${cadence}"`,
            { cadence, allowed: PERIODIC_CADENCES },
        );
    }
    const stepInterval = assertPositiveSafeInt(interval, 'interval');
    const index = assertNonNegativeSafeInt(releaseIndex, 'releaseIndex');
    const step = safeMul(stepInterval, index, 'periodic step');

    if (cadence === 'minutely') return new Date(ms + safeMul(step, MINUTE_MS, 'offset ms')).toISOString();
    if (cadence === 'hourly') return new Date(ms + safeMul(step, HOUR_MS, 'offset ms')).toISOString();
    if (cadence === 'daily') return new Date(ms + safeMul(step, DAY_MS, 'offset ms')).toISOString();
    if (cadence === 'weekly') return new Date(ms + safeMul(step, WEEK_MS, 'offset ms')).toISOString();

    const startDate = new Date(ms);
    const base = {
        year: startDate.getUTCFullYear(),
        month: startDate.getUTCMonth(),
        day: startDate.getUTCDate(),
        hour: startDate.getUTCHours(),
        minute: startDate.getUTCMinutes(),
        second: startDate.getUTCSeconds(),
        ms: startDate.getUTCMilliseconds(),
    };
    if (cadence === 'monthly') return addUtcMonthsClamped(base, step);
    if (cadence === 'quarterly') return addUtcMonthsClamped(base, safeMul(step, 3, 'quarterly months'));
    return addUtcMonthsClamped(base, safeMul(step, 12, 'yearly months'));
}

/**
 * Create a new hierarchical integer-microdollar budget ledger with a fixed root ceiling.
 */
export function createBudgetLedger({ rootId, rootCeilingMicros, actor, name, now } = {}) {
    const id = assertNonEmptyString(rootId, 'rootId');
    const ceiling = assertIntegerMicros(rootCeilingMicros, 'rootCeilingMicros', { allowZero: true });
    const createdBy = assertNonEmptyString(actor, 'actor');
    const label = assertOptionalString(name, 'name') ?? id;
    const at = resolveTimestamp(now);

    const rootAccount = {
        id,
        parentId: null,
        name: label,
        budgetMicros: ceiling,
        directSpentMicros: 0,
        paused: false,
        pauseReason: null,
        pausedBy: null,
        pausedAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        childIds: [],
    };

    return {
        schema: BUDGET_LEDGER_SCHEMA,
        rootId: id,
        rootCeilingMicros: ceiling,
        revision: 0,
        nextSeq: 1,
        accounts: { [id]: rootAccount },
        grants: {},
        requests: {},
        milestones: {},
        events: [
            {
                revision: 0,
                type: 'ledger.created',
                actor: createdBy,
                at,
                rootId: id,
                rootCeilingMicros: ceiling,
            },
        ],
    };
}

/**
 * Compute exact integer microdollar balances and effective pause state for an account.
 */
export function accountBalances(ledger, accountId) {
    assertLedger(ledger);
    const account = getAccountOrThrow(ledger, accountId);

    let allocatedToChildrenMicros = 0;
    for (const childId of account.childIds) {
        const child = getAccountOrThrow(ledger, childId, 'childId');
        allocatedToChildrenMicros = safeAdd(allocatedToChildrenMicros, child.budgetMicros, 'allocatedToChildrenMicros');
    }

    let activeReservedMicros = 0;
    for (const grant of Object.values(ledger.grants)) {
        if (grant.parentId === account.id && grant.reservedMicros > 0) {
            activeReservedMicros = safeAdd(activeReservedMicros, grant.reservedMicros, 'activeReservedMicros');
        }
    }

    const budgetMicros = account.budgetMicros;
    const directSpentMicros = account.directSpentMicros;
    const remainingMicros = safeSub(
        safeSub(budgetMicros, allocatedToChildrenMicros, 'budget - allocatedToChildren'),
        directSpentMicros,
        'remainingMicros',
    );
    const availableMicros = safeSub(remainingMicros, activeReservedMicros, 'availableMicros');

    const chain = ancestorsToRoot(ledger, account.id);
    const paused = Boolean(account.paused);
    const effectivePaused = chain.some(node => node.paused);

    return {
        accountId: account.id,
        budgetMicros,
        allocatedToChildrenMicros,
        directSpentMicros,
        activeReservedMicros,
        remainingMicros,
        availableMicros,
        paused,
        effectivePaused,
    };
}

/**
 * Create a child account under `parentId`, enforcing optimistic revision,
 * inherited pause state, and parent available headroom.
 */
export function createChildAccount(
    ledger,
    { id, parentId, budgetMicros, actor, expectedRevision, name, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const childId = assertNonEmptyString(id, 'id');
    const pId = assertNonEmptyString(parentId, 'parentId');
    const budget = assertIntegerMicros(budgetMicros, 'budgetMicros', { allowZero: true });
    const createdBy = assertNonEmptyString(actor, 'actor');
    const label = assertOptionalString(name, 'name') ?? childId;
    const at = resolveTimestamp(now);

    if (Object.hasOwn(ledger.accounts, childId)) {
        throw new BudgetLedgerError('DUPLICATE_ID', `Account "${childId}" already exists`, { id: childId });
    }

    const parent = getAccountOrThrow(ledger, pId, 'parentId');
    assertNotPaused(ledger, parent.id);

    const parentBal = accountBalances(ledger, parent.id);
    if (budget > parentBal.availableMicros) {
        throw new BudgetLedgerError(
            'INSUFFICIENT_HEADROOM',
            `Parent "${parent.id}" has ${parentBal.availableMicros} microdollars available, need ${budget}`,
            { parentId: parent.id, availableMicros: parentBal.availableMicros, requestedMicros: budget },
        );
    }

    const account = {
        id: childId,
        parentId: parent.id,
        name: label,
        budgetMicros: budget,
        directSpentMicros: 0,
        paused: false,
        pauseReason: null,
        pausedBy: null,
        pausedAt: null,
        createdBy,
        createdAt: at,
        updatedAt: at,
        childIds: [],
    };

    const updatedParent = {
        ...parent,
        updatedAt: at,
        childIds: [...parent.childIds, childId],
    };

    const { revision, events } = appendEvent(ledger, 'account.created', createdBy, at, {
        accountId: childId,
        parentId: parent.id,
        budgetMicros: budget,
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: {
            ...ledger.accounts,
            [parent.id]: updatedParent,
            [childId]: account,
        },
        events,
    };

    return { ledger: nextLedger, account };
}

/**
 * Pause or resume an account. Pausing an account effectively pauses all of its descendants.
 */
export function setAccountPaused(
    ledger,
    { accountId, paused, actor, reason, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const target = getAccountOrThrow(ledger, accountId, 'accountId');
    if (typeof paused !== 'boolean') {
        throw new BudgetLedgerError('INVALID_ARG', 'paused must be a boolean');
    }
    const by = assertNonEmptyString(actor, 'actor');
    const pauseReason = paused ? assertOptionalString(reason, 'reason') : null;
    const at = resolveTimestamp(now);

    const updatedAccount = {
        ...target,
        paused,
        pauseReason,
        pausedBy: paused ? by : null,
        pausedAt: paused ? at : null,
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, paused ? 'account.paused' : 'account.resumed', by, at, {
        accountId: target.id,
        reason: pauseReason,
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: {
            ...ledger.accounts,
            [target.id]: updatedAccount,
        },
        events,
    };

    return { ledger: nextLedger, account: updatedAccount };
}

/**
 * Charge direct spend against an account's own available headroom.
 */
export function recordDirectSpend(
    ledger,
    { accountId, amountMicros, actor, memo, reference, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const target = getAccountOrThrow(ledger, accountId, 'accountId');
    const amount = assertIntegerMicros(amountMicros, 'amountMicros');
    const by = assertNonEmptyString(actor, 'actor');
    const at = resolveTimestamp(now);

    assertNotPaused(ledger, target.id);
    const bal = accountBalances(ledger, target.id);
    if (amount > bal.availableMicros) {
        throw new BudgetLedgerError(
            'INSUFFICIENT_HEADROOM',
            `Account "${target.id}" has ${bal.availableMicros} microdollars available, cannot spend ${amount}`,
            { accountId: target.id, availableMicros: bal.availableMicros, amountMicros: amount },
        );
    }

    const updatedAccount = {
        ...target,
        directSpentMicros: safeAdd(target.directSpentMicros, amount, 'directSpentMicros'),
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, 'account.spent', by, at, {
        accountId: target.id,
        amountMicros: amount,
        memo: assertOptionalString(memo, 'memo'),
        reference: assertOptionalString(reference, 'reference'),
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: {
            ...ledger.accounts,
            [target.id]: updatedAccount,
        },
        events,
    };

    return { ledger: nextLedger, account: updatedAccount };
}

/**
 * Transfer `availableMicros` between distinct sibling or cousin branches,
 * adjusting every node on both paths up to (excluding) their lowest common ancestor.
 * The lowest common ancestor and the human-set root ceiling remain fixed.
 */
export function transferBetweenBranches(
    ledger,
    { fromId, toId, amountMicros, actor, reason, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const src = getAccountOrThrow(ledger, fromId, 'fromId');
    const dst = getAccountOrThrow(ledger, toId, 'toId');
    if (src.id === dst.id) {
        throw new BudgetLedgerError('INVALID_TRANSFER', 'Cannot transfer an account balance to itself', {
            fromId: src.id,
            toId: dst.id,
        });
    }
    const amount = assertIntegerMicros(amountMicros, 'amountMicros');
    const by = assertNonEmptyString(actor, 'actor');
    const at = resolveTimestamp(now);

    assertNotPaused(ledger, src.id);
    assertNotPaused(ledger, dst.id);

    const fromChain = ancestorsToRoot(ledger, src.id);
    const toChain = ancestorsToRoot(ledger, dst.id);
    const toChainIds = new Set(toChain.map(acc => acc.id));
    const lca = fromChain.find(acc => toChainIds.has(acc.id));

    if (!lca) {
        throw new BudgetLedgerError('CORRUPT_TREE', 'Accounts do not share a common ancestor', {
            fromId: src.id,
            toId: dst.id,
        });
    }
    if (lca.id === src.id || lca.id === dst.id) {
        throw new BudgetLedgerError(
            'INVALID_TRANSFER',
            'Cross-branch transfers require distinct sibling or cousin branches (not ancestor/descendant)',
            { fromId: src.id, toId: dst.id, lcaId: lca.id },
        );
    }

    const fromBal = accountBalances(ledger, src.id);
    if (amount > fromBal.availableMicros) {
        throw new BudgetLedgerError(
            'INSUFFICIENT_HEADROOM',
            `Source branch "${src.id}" has ${fromBal.availableMicros} microdollars available, cannot transfer ${amount}`,
            { fromId: src.id, availableMicros: fromBal.availableMicros, amountMicros: amount },
        );
    }

    const updatedAccounts = { ...ledger.accounts };
    for (const node of fromChain) {
        if (node.id === lca.id) break;
        updatedAccounts[node.id] = {
            ...updatedAccounts[node.id],
            budgetMicros: safeSub(updatedAccounts[node.id].budgetMicros, amount, `${node.id}.budgetMicros`),
            updatedAt: at,
        };
    }
    for (const node of toChain) {
        if (node.id === lca.id) break;
        updatedAccounts[node.id] = {
            ...updatedAccounts[node.id],
            budgetMicros: safeAdd(updatedAccounts[node.id].budgetMicros, amount, `${node.id}.budgetMicros`),
            updatedAt: at,
        };
    }

    const { revision, events } = appendEvent(ledger, 'branch.transferred', by, at, {
        fromId: src.id,
        toId: dst.id,
        lcaId: lca.id,
        amountMicros: amount,
        reason: assertOptionalString(reason, 'reason'),
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: updatedAccounts,
        events,
    };

    return {
        ledger: nextLedger,
        lcaId: lca.id,
        amountMicros: amount,
        fromAccount: updatedAccounts[src.id],
        toAccount: updatedAccounts[dst.id],
    };
}

/**
 * Submit a funding request. Repeating an identical pending request from the same
 * actor returns the original request ID without mutating the ledger.
 */
export function requestFunding(
    ledger,
    {
        id,
        parentId,
        childId,
        basis,
        amountMicros,
        requester,
        criterion,
        cadence,
        interval,
        startIso,
        paymentCount,
        reason,
        expectedRevision,
        now,
    } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const { parent, child } = assertParentChild(ledger, parentId, childId);
    if (typeof basis !== 'string' || !GRANT_BASIS_SET.has(basis)) {
        throw new BudgetLedgerError('INVALID_ARG', `Invalid grant basis "${basis}"`, {
            basis,
            allowed: GRANT_BASES,
        });
    }
    const amount = assertIntegerMicros(amountMicros, 'amountMicros');
    const actor = assertNonEmptyString(requester, 'requester');
    const note = assertOptionalString(reason, 'reason');

    let normalizedCriterion = null;
    let normalizedCadence = null;
    let normalizedInterval = null;
    let normalizedStartIso = null;
    let normalizedPaymentCount = null;

    if (basis === 'milestone') {
        normalizedCriterion = assertNonEmptyString(criterion, 'criterion');
    } else if (basis === 'periodic') {
        if (typeof cadence !== 'string' || !PERIODIC_CADENCE_SET.has(cadence)) {
            throw new BudgetLedgerError('INVALID_CADENCE', `Unsupported periodic cadence "${cadence}"`, {
                cadence,
                allowed: PERIODIC_CADENCES,
            });
        }
        normalizedCadence = cadence;
        normalizedInterval = interval === undefined ? 1 : assertPositiveSafeInt(interval, 'interval');
        normalizedStartIso = parseUtcIso(startIso, 'startIso').iso;
        normalizedPaymentCount = assertPositiveSafeInt(paymentCount, 'paymentCount');
        safeMul(amount, normalizedPaymentCount, 'total periodic authorizedMicros');
    }

    const idempotencyKey = buildRequestIdempotencyKey({
        requester: actor,
        parentId: parent.id,
        childId: child.id,
        basis,
        amountMicros: amount,
        criterion: normalizedCriterion,
        cadence: normalizedCadence,
        interval: normalizedInterval,
        startIso: normalizedStartIso,
        paymentCount: normalizedPaymentCount,
        reason: note,
    });

    for (const existing of Object.values(ledger.requests)) {
        if (existing.status === 'pending' && existing.idempotencyKey === idempotencyKey) {
            return {
                ledger,
                request: existing,
                requestId: existing.id,
                deduplicated: true,
            };
        }
    }

    const seq = nextSequence(ledger);
    const reqId = id !== undefined ? assertNonEmptyString(id, 'id') : `req-${seq}`;
    if (Object.hasOwn(ledger.requests, reqId)) {
        throw new BudgetLedgerError('DUPLICATE_ID', `Funding request "${reqId}" already exists`, { id: reqId });
    }
    const at = resolveTimestamp(now);

    const request = {
        id: reqId,
        parentId: parent.id,
        childId: child.id,
        basis,
        amountMicros: amount,
        requester: actor,
        criterion: normalizedCriterion,
        cadence: normalizedCadence,
        interval: normalizedInterval,
        startIso: normalizedStartIso,
        paymentCount: normalizedPaymentCount,
        reason: note,
        status: 'pending',
        idempotencyKey,
        createdAt: at,
        grantId: null,
        decidedBy: null,
        decidedAt: null,
    };

    const { revision, events } = appendEvent(ledger, 'funding.requested', actor, at, {
        requestId: reqId,
        parentId: parent.id,
        childId: child.id,
        basis,
        amountMicros: amount,
    });

    const nextLedger = {
        ...ledger,
        revision,
        nextSeq: id !== undefined ? seq : safeAdd(seq, 1, 'nextSeq'),
        requests: {
            ...ledger.requests,
            [reqId]: request,
        },
        events,
    };

    return {
        ledger: nextLedger,
        request,
        requestId: reqId,
        deduplicated: false,
    };
}

/**
 * Approve a direct grant: moves the full authorized microdollars immediately from parent to child.
 */
export function approveDirectGrant(
    ledger,
    {
        id,
        parentId,
        childId,
        amountMicros,
        requester,
        actor,
        approverIsHuman = false,
        reason,
        requestId,
        expectedRevision,
        now,
    } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const { parent, child } = assertParentChild(ledger, parentId, childId);
    const amount = assertIntegerMicros(amountMicros, 'amountMicros');
    const approver = assertNonEmptyString(actor, 'actor');
    const reqActor = assertOptionalString(requester, 'requester') ?? approver;
    const at = resolveTimestamp(now);

    if (parent.id === ledger.rootId && approverIsHuman !== true) {
        throw new BudgetLedgerError(
            'HUMAN_REVIEW_REQUIRED',
            `Root direct grant from "${parent.id}" requires a human approver (approverIsHuman === true)`,
            { parentId: parent.id, childId: child.id, approver },
        );
    }

    assertNotPaused(ledger, parent.id);
    assertNotPaused(ledger, child.id);

    const parentBal = accountBalances(ledger, parent.id);
    if (amount > parentBal.availableMicros) {
        throw new BudgetLedgerError(
            'INSUFFICIENT_HEADROOM',
            `Parent "${parent.id}" has ${parentBal.availableMicros} microdollars available, cannot grant ${amount}`,
            { parentId: parent.id, availableMicros: parentBal.availableMicros, amountMicros: amount },
        );
    }

    const seq = nextSequence(ledger);
    const grantId = id !== undefined ? assertNonEmptyString(id, 'id') : `grant-${seq}`;
    if (Object.hasOwn(ledger.grants, grantId)) {
        throw new BudgetLedgerError('DUPLICATE_ID', `Grant "${grantId}" already exists`, { id: grantId });
    }

    const updatedChild = {
        ...child,
        budgetMicros: safeAdd(child.budgetMicros, amount, 'child.budgetMicros'),
        updatedAt: at,
    };

    const grant = {
        id: grantId,
        basis: 'direct',
        parentId: parent.id,
        childId: child.id,
        authorizedMicros: amount,
        releasedMicros: amount,
        reservedMicros: 0,
        status: 'completed',
        requester: reqActor,
        approver,
        approverIsHuman: Boolean(approverIsHuman),
        reason: assertOptionalString(reason, 'reason'),
        createdAt: at,
        updatedAt: at,
    };

    const requests = markRequestApprovedIfProvided(ledger, requestId, grant, approver, at);

    const { revision, events } = appendEvent(ledger, 'grant.direct.approved', approver, at, {
        grantId,
        parentId: parent.id,
        childId: child.id,
        amountMicros: amount,
    });

    const nextLedger = {
        ...ledger,
        revision,
        nextSeq: id !== undefined ? seq : safeAdd(seq, 1, 'nextSeq'),
        accounts: {
            ...ledger.accounts,
            [child.id]: updatedChild,
        },
        grants: {
            ...ledger.grants,
            [grantId]: grant,
        },
        requests,
        events,
    };

    return { ledger: nextLedger, grant };
}

/**
 * Approve a periodic grant anchored to `startIso` with a finite `paymentCount`.
 * When `reserveTotal` is true, the full schedule total is reserved in the parent upfront.
 */
export function approvePeriodicGrant(
    ledger,
    {
        id,
        parentId,
        childId,
        amountPerReleaseMicros,
        cadence,
        interval = 1,
        startIso,
        paymentCount,
        requester,
        actor,
        approverIsHuman = false,
        reason,
        reserveTotal = false,
        requestId,
        expectedRevision,
        now,
    } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const { parent, child } = assertParentChild(ledger, parentId, childId);
    const amountPerRelease = assertIntegerMicros(amountPerReleaseMicros, 'amountPerReleaseMicros');
    const stepInterval = assertPositiveSafeInt(interval, 'interval');
    const count = assertPositiveSafeInt(paymentCount, 'paymentCount');
    const totalAuthorizedMicros = safeMul(amountPerRelease, count, 'totalAuthorizedMicros');
    const firstReleaseAt = nextPeriodicReleaseAt(startIso, cadence, stepInterval, 0);
    const normalizedStartIso = parseUtcIso(startIso, 'startIso').iso;
    const approver = assertNonEmptyString(actor, 'actor');
    const reqActor = assertOptionalString(requester, 'requester') ?? approver;
    const at = resolveTimestamp(now);

    if (parent.id === ledger.rootId && approverIsHuman !== true) {
        throw new BudgetLedgerError(
            'HUMAN_REVIEW_REQUIRED',
            `Root periodic grant from "${parent.id}" requires a human approver (approverIsHuman === true)`,
            { parentId: parent.id, childId: child.id, approver },
        );
    }

    assertNotPaused(ledger, parent.id);
    assertNotPaused(ledger, child.id);

    const reserve = Boolean(reserveTotal);
    if (reserve) {
        const parentBal = accountBalances(ledger, parent.id);
        if (totalAuthorizedMicros > parentBal.availableMicros) {
            throw new BudgetLedgerError(
                'INSUFFICIENT_HEADROOM',
                `Parent "${parent.id}" has ${parentBal.availableMicros} microdollars available, cannot reserve ${totalAuthorizedMicros}`,
                { parentId: parent.id, availableMicros: parentBal.availableMicros, totalAuthorizedMicros },
            );
        }
    }

    const seq = nextSequence(ledger);
    const grantId = id !== undefined ? assertNonEmptyString(id, 'id') : `grant-${seq}`;
    if (Object.hasOwn(ledger.grants, grantId)) {
        throw new BudgetLedgerError('DUPLICATE_ID', `Grant "${grantId}" already exists`, { id: grantId });
    }

    const grant = {
        id: grantId,
        basis: 'periodic',
        parentId: parent.id,
        childId: child.id,
        amountPerReleaseMicros: amountPerRelease,
        cadence,
        interval: stepInterval,
        startIso: normalizedStartIso,
        paymentCount: count,
        releasedCount: 0,
        authorizedMicros: totalAuthorizedMicros,
        releasedMicros: 0,
        reservedMicros: reserve ? totalAuthorizedMicros : 0,
        reserveTotal: reserve,
        nextReleaseAt: firstReleaseAt,
        status: 'active',
        requester: reqActor,
        approver,
        approverIsHuman: Boolean(approverIsHuman),
        reason: assertOptionalString(reason, 'reason'),
        createdAt: at,
        updatedAt: at,
    };

    const requests = markRequestApprovedIfProvided(ledger, requestId, grant, approver, at);

    const { revision, events } = appendEvent(ledger, 'grant.periodic.approved', approver, at, {
        grantId,
        parentId: parent.id,
        childId: child.id,
        amountPerReleaseMicros: amountPerRelease,
        cadence,
        interval: stepInterval,
        paymentCount: count,
        startIso: normalizedStartIso,
        reserveTotal: reserve,
    });

    const nextLedger = {
        ...ledger,
        revision,
        nextSeq: id !== undefined ? seq : safeAdd(seq, 1, 'nextSeq'),
        grants: {
            ...ledger.grants,
            [grantId]: grant,
        },
        requests,
        events,
    };

    return { ledger: nextLedger, grant };
}

/**
 * Release the next scheduled tranche of an active periodic grant.
 */
export function releasePeriodicTranche(
    ledger,
    { grantId, actor, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const gId = assertNonEmptyString(grantId, 'grantId');
    if (!Object.hasOwn(ledger.grants, gId)) {
        throw new BudgetLedgerError('NOT_FOUND', `Grant "${gId}" does not exist`, { grantId: gId });
    }
    const grant = ledger.grants[gId];
    if (grant.basis !== 'periodic') {
        throw new BudgetLedgerError('INVALID_ARG', `Grant "${gId}" is "${grant.basis}", expected "periodic"`, {
            grantId: gId,
            basis: grant.basis,
        });
    }
    if (grant.status !== 'active' || grant.releasedCount >= grant.paymentCount) {
        throw new BudgetLedgerError('GRANT_EXHAUSTED', `Periodic grant "${gId}" has no remaining releases`, {
            grantId: gId,
            status: grant.status,
            releasedCount: grant.releasedCount,
            paymentCount: grant.paymentCount,
        });
    }

    const by = assertNonEmptyString(actor, 'actor');
    const at = parseUtcIso(now, 'now').iso;
    if (Date.parse(at) < Date.parse(grant.nextReleaseAt)) {
        throw new BudgetLedgerError(
            'NOT_DUE',
            `Periodic grant "${gId}" tranche ${grant.releasedCount} is not due until ${grant.nextReleaseAt}`,
            { grantId: gId, releaseIndex: grant.releasedCount, nextReleaseAt: grant.nextReleaseAt, now: at },
        );
    }

    const { parent, child } = assertParentChild(ledger, grant.parentId, grant.childId);
    assertNotPaused(ledger, parent.id);
    assertNotPaused(ledger, child.id);

    const trancheMicros = grant.amountPerReleaseMicros;
    let nextReservedMicros = grant.reservedMicros;
    if (grant.reserveTotal) {
        nextReservedMicros = safeSub(grant.reservedMicros, trancheMicros, 'grant.reservedMicros');
    } else {
        const parentBal = accountBalances(ledger, parent.id);
        if (trancheMicros > parentBal.availableMicros) {
            throw new BudgetLedgerError(
                'INSUFFICIENT_HEADROOM',
                `Parent "${parent.id}" has ${parentBal.availableMicros} microdollars available, cannot release ${trancheMicros}`,
                { parentId: parent.id, availableMicros: parentBal.availableMicros, amountMicros: trancheMicros },
            );
        }
    }

    const releaseIndex = grant.releasedCount;
    const nextReleasedCount = safeAdd(releaseIndex, 1, 'releasedCount');
    const nextReleasedMicros = safeAdd(grant.releasedMicros, trancheMicros, 'releasedMicros');
    const completed = nextReleasedCount === grant.paymentCount;
    const nextReleaseAt = completed
        ? null
        : nextPeriodicReleaseAt(grant.startIso, grant.cadence, grant.interval, nextReleasedCount);

    const updatedChild = {
        ...child,
        budgetMicros: safeAdd(child.budgetMicros, trancheMicros, 'child.budgetMicros'),
        updatedAt: at,
    };

    const updatedGrant = {
        ...grant,
        releasedCount: nextReleasedCount,
        releasedMicros: nextReleasedMicros,
        reservedMicros: nextReservedMicros,
        nextReleaseAt,
        status: completed ? 'completed' : 'active',
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, 'grant.periodic.released', by, at, {
        grantId: gId,
        releaseIndex,
        amountMicros: trancheMicros,
        nextReleaseAt,
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: {
            ...ledger.accounts,
            [child.id]: updatedChild,
        },
        grants: {
            ...ledger.grants,
            [gId]: updatedGrant,
        },
        events,
    };

    return {
        ledger: nextLedger,
        grant: updatedGrant,
        releaseIndex,
        releasedMicros: trancheMicros,
        nextReleaseAt,
    };
}

/**
 * Cancel an active periodic grant, freeing any unreleased reserve while keeping released funds.
 */
export function cancelPeriodicGrant(
    ledger,
    { grantId, actor, reason, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const gId = assertNonEmptyString(grantId, 'grantId');
    if (!Object.hasOwn(ledger.grants, gId)) {
        throw new BudgetLedgerError('NOT_FOUND', `Grant "${gId}" does not exist`, { grantId: gId });
    }
    const grant = ledger.grants[gId];
    if (grant.basis !== 'periodic') {
        throw new BudgetLedgerError('INVALID_ARG', `Grant "${gId}" is "${grant.basis}", expected "periodic"`, {
            grantId: gId,
            basis: grant.basis,
        });
    }
    if (grant.status !== 'active') {
        throw new BudgetLedgerError('INVALID_STATE', `Periodic grant "${gId}" is already "${grant.status}"`, {
            grantId: gId,
            status: grant.status,
        });
    }

    const by = assertNonEmptyString(actor, 'actor');
    const at = resolveTimestamp(now);
    const freedMicros = grant.reservedMicros;

    const updatedGrant = {
        ...grant,
        reservedMicros: 0,
        nextReleaseAt: null,
        status: 'cancelled',
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, 'grant.periodic.cancelled', by, at, {
        grantId: gId,
        freedMicros,
        releasedMicros: grant.releasedMicros,
        reason: assertOptionalString(reason, 'reason'),
    });

    const nextLedger = {
        ...ledger,
        revision,
        grants: {
            ...ledger.grants,
            [gId]: updatedGrant,
        },
        events,
    };

    return { ledger: nextLedger, grant: updatedGrant, freedMicros };
}

/**
 * Approve a milestone grant, reserving `amountMicros` in `parentId` against a testable `criterion`.
 */
export function approveMilestoneGrant(
    ledger,
    {
        id,
        parentId,
        childId,
        amountMicros,
        criterion,
        requester,
        approver,
        actor,
        approverIsHuman = false,
        reason,
        requestId,
        expectedRevision,
        now,
    } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const { parent, child } = assertParentChild(ledger, parentId, childId);
    const amount = assertIntegerMicros(amountMicros, 'amountMicros');
    const testableCriterion = assertNonEmptyString(criterion, 'criterion');
    const reqActor = assertNonEmptyString(requester, 'requester');
    const appActor = assertNonEmptyString(approver ?? actor, 'approver');
    const at = resolveTimestamp(now);

    assertNotPaused(ledger, parent.id);
    assertNotPaused(ledger, child.id);

    const parentBal = accountBalances(ledger, parent.id);
    if (amount > parentBal.availableMicros) {
        throw new BudgetLedgerError(
            'INSUFFICIENT_HEADROOM',
            `Parent "${parent.id}" has ${parentBal.availableMicros} microdollars available, cannot reserve milestone ${amount}`,
            { parentId: parent.id, availableMicros: parentBal.availableMicros, amountMicros: amount },
        );
    }

    const seq = nextSequence(ledger);
    const milestoneId = id !== undefined ? assertNonEmptyString(id, 'id') : `ms-${seq}`;
    if (Object.hasOwn(ledger.milestones, milestoneId) || Object.hasOwn(ledger.grants, milestoneId)) {
        throw new BudgetLedgerError('DUPLICATE_ID', `Milestone/grant "${milestoneId}" already exists`, {
            id: milestoneId,
        });
    }

    const isRootMilestone = parent.id === ledger.rootId;

    if (isRootMilestone && approverIsHuman !== true) {
        throw new BudgetLedgerError(
            'HUMAN_REVIEW_REQUIRED',
            `Root milestone grant from "${parent.id}" requires a human approver (approverIsHuman === true)`,
            { parentId: parent.id, childId: child.id, approver: appActor },
        );
    }

    const milestone = {
        id: milestoneId,
        parentId: parent.id,
        childId: child.id,
        basis: 'milestone',
        authorizedMicros: amount,
        reservedMicros: amount,
        releasedMicros: 0,
        criterion: testableCriterion,
        requester: reqActor,
        approver: appActor,
        approverIsHuman: Boolean(approverIsHuman),
        isRootMilestone,
        status: 'reserved',
        evidence: [],
        latestEvidenceVersion: 0,
        latestSubmitter: null,
        decisions: [],
        reason: assertOptionalString(reason, 'reason'),
        createdAt: at,
        updatedAt: at,
    };

    const grant = {
        id: milestoneId,
        basis: 'milestone',
        parentId: parent.id,
        childId: child.id,
        authorizedMicros: amount,
        releasedMicros: 0,
        reservedMicros: amount,
        status: 'active',
        criterion: testableCriterion,
        requester: reqActor,
        approver: appActor,
        approverIsHuman: Boolean(approverIsHuman),
        isRootMilestone,
        reason: milestone.reason,
        createdAt: at,
        updatedAt: at,
    };

    const requests = markRequestApprovedIfProvided(ledger, requestId, grant, appActor, at);

    const { revision, events } = appendEvent(ledger, 'milestone.approved', appActor, at, {
        milestoneId,
        parentId: parent.id,
        childId: child.id,
        amountMicros: amount,
        criterion: testableCriterion,
        isRootMilestone,
    });

    const nextLedger = {
        ...ledger,
        revision,
        nextSeq: id !== undefined ? seq : safeAdd(seq, 1, 'nextSeq'),
        grants: {
            ...ledger.grants,
            [milestoneId]: grant,
        },
        milestones: {
            ...ledger.milestones,
            [milestoneId]: milestone,
        },
        requests,
        events,
    };

    return { ledger: nextLedger, milestone, grant };
}

/**
 * Submit versioned evidence against a reserved or returned milestone grant.
 */
export function submitMilestoneEvidence(
    ledger,
    { milestoneId, evidenceRef, submitter, summary, expectedRevision, now } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const mId = assertNonEmptyString(milestoneId, 'milestoneId');
    if (!Object.hasOwn(ledger.milestones, mId)) {
        throw new BudgetLedgerError('NOT_FOUND', `Milestone "${mId}" does not exist`, { milestoneId: mId });
    }
    const milestone = ledger.milestones[mId];
    if (
        milestone.status !== 'reserved' &&
        milestone.status !== 'returned' &&
        milestone.status !== 'evidence_submitted'
    ) {
        throw new BudgetLedgerError(
            'INVALID_STATE',
            `Cannot submit evidence for milestone "${mId}" in status "${milestone.status}"`,
            { milestoneId: mId, status: milestone.status },
        );
    }

    const ref = assertNonEmptyString(evidenceRef, 'evidenceRef');
    const by = assertNonEmptyString(submitter, 'submitter');
    const at = resolveTimestamp(now);

    assertNotPaused(ledger, milestone.parentId);
    assertNotPaused(ledger, milestone.childId);

    const version = safeAdd(milestone.latestEvidenceVersion, 1, 'evidenceVersion');
    const evidence = {
        version,
        ref,
        summary: assertOptionalString(summary, 'summary'),
        submitter: by,
        submittedAt: at,
    };

    const updatedMilestone = {
        ...milestone,
        status: 'evidence_submitted',
        evidence: [...milestone.evidence, evidence],
        latestEvidenceVersion: version,
        latestSubmitter: by,
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, 'milestone.evidence_submitted', by, at, {
        milestoneId: mId,
        version,
        evidenceRef: ref,
    });

    const nextLedger = {
        ...ledger,
        revision,
        milestones: {
            ...ledger.milestones,
            [mId]: updatedMilestone,
        },
        events,
    };

    return { ledger: nextLedger, milestone: updatedMilestone, evidence };
}

/**
 * Decide a milestone grant:
 *   - `'release'`: requires submitted evidence, independent reviewer
 *     (`reviewer !== requester && reviewer !== submitter`), and `reviewerIsHuman === true`
 *     when the milestone's parent is the root account. Supports full or partial release.
 *   - `'return'`: returns for revision while preserving the parent reserve untouched.
 *   - `'cancel'`: frees any remaining reserve while keeping already-released funds in the child.
 */
export function decideMilestoneRelease(
    ledger,
    {
        milestoneId,
        decision,
        reviewer,
        reviewerIsHuman = false,
        amountMicros,
        evidenceVersion,
        reason,
        expectedRevision,
        now,
    } = {},
) {
    assertLedger(ledger);
    assertExpectedRevision(ledger, expectedRevision);

    const mId = assertNonEmptyString(milestoneId, 'milestoneId');
    if (!Object.hasOwn(ledger.milestones, mId)) {
        throw new BudgetLedgerError('NOT_FOUND', `Milestone "${mId}" does not exist`, { milestoneId: mId });
    }
    const milestone = ledger.milestones[mId];
    const grant = ledger.grants[mId];
    const by = assertNonEmptyString(reviewer, 'reviewer');
    const note = assertOptionalString(reason, 'reason');
    const at = resolveTimestamp(now);

    if (decision !== 'release' && decision !== 'return' && decision !== 'cancel') {
        throw new BudgetLedgerError(
            'INVALID_ARG',
            `Invalid milestone decision "${decision}" (expected "release", "return", or "cancel")`,
            { decision },
        );
    }

    if (milestone.status === 'released' || milestone.status === 'cancelled') {
        throw new BudgetLedgerError(
            'INVALID_STATE',
            `Milestone "${mId}" is already finalized with status "${milestone.status}"`,
            { milestoneId: mId, status: milestone.status },
        );
    }

    if (decision === 'return') {
        const record = {
            decision: 'return',
            reviewer: by,
            reviewerIsHuman: Boolean(reviewerIsHuman),
            reason: note,
            evidenceVersion: milestone.latestEvidenceVersion || null,
            releasedMicros: 0,
            freedMicros: 0,
            at,
        };
        const updatedMilestone = {
            ...milestone,
            status: 'returned',
            decisions: [...milestone.decisions, record],
            updatedAt: at,
        };
        const { revision, events } = appendEvent(ledger, 'milestone.returned', by, at, {
            milestoneId: mId,
            preservedReservedMicros: milestone.reservedMicros,
            reason: note,
        });
        return {
            ledger: {
                ...ledger,
                revision,
                milestones: { ...ledger.milestones, [mId]: updatedMilestone },
                events,
            },
            milestone: updatedMilestone,
            releasedMicros: 0,
            freedMicros: 0,
        };
    }

    if (decision === 'cancel') {
        const freedMicros = milestone.reservedMicros;
        const record = {
            decision: 'cancel',
            reviewer: by,
            reviewerIsHuman: Boolean(reviewerIsHuman),
            reason: note,
            evidenceVersion: milestone.latestEvidenceVersion || null,
            releasedMicros: 0,
            freedMicros,
            at,
        };
        const updatedMilestone = {
            ...milestone,
            reservedMicros: 0,
            status: 'cancelled',
            decisions: [...milestone.decisions, record],
            updatedAt: at,
        };
        const updatedGrant = {
            ...grant,
            reservedMicros: 0,
            status: 'cancelled',
            updatedAt: at,
        };
        const { revision, events } = appendEvent(ledger, 'milestone.cancelled', by, at, {
            milestoneId: mId,
            freedMicros,
            keptReleasedMicros: milestone.releasedMicros,
            reason: note,
        });
        return {
            ledger: {
                ...ledger,
                revision,
                grants: { ...ledger.grants, [mId]: updatedGrant },
                milestones: { ...ledger.milestones, [mId]: updatedMilestone },
                events,
            },
            milestone: updatedMilestone,
            releasedMicros: 0,
            freedMicros,
        };
    }

    // decision === 'release'
    if (milestone.status !== 'evidence_submitted' || milestone.evidence.length === 0) {
        throw new BudgetLedgerError(
            'INVALID_STATE',
            `Milestone "${mId}" requires submitted evidence before release`,
            { milestoneId: mId, status: milestone.status },
        );
    }

    const targetVersion =
        evidenceVersion === undefined ? milestone.latestEvidenceVersion : assertPositiveSafeInt(evidenceVersion, 'evidenceVersion');
    const matchedEvidence = milestone.evidence.find(item => item.version === targetVersion);
    if (!matchedEvidence) {
        throw new BudgetLedgerError(
            'NOT_FOUND',
            `Evidence version ${targetVersion} not found on milestone "${mId}"`,
            { milestoneId: mId, evidenceVersion: targetVersion },
        );
    }

    const canonicalReviewer = canonicalActor(by);
    const submitters = new Set();
    for (const item of milestone.evidence) {
        if (item && typeof item.submitter === 'string' && item.submitter.trim().length > 0) {
            submitters.add(item.submitter);
        }
    }
    if (typeof milestone.latestSubmitter === 'string' && milestone.latestSubmitter.trim().length > 0) {
        submitters.add(milestone.latestSubmitter);
    }

    const conflictedSubmitter = [...submitters].find(s => canonicalActor(s) === canonicalReviewer);
    if (canonicalReviewer === canonicalActor(milestone.requester) || conflictedSubmitter !== undefined) {
        throw new BudgetLedgerError(
            'INDEPENDENT_REVIEW_REQUIRED',
            `Reviewer "${by}" cannot approve milestone "${mId}" requested by "${milestone.requester}" with submitters [${[...submitters].join(', ')}]`,
            {
                milestoneId: mId,
                reviewer: by,
                requester: milestone.requester,
                submitter: conflictedSubmitter ?? matchedEvidence.submitter,
                submitters: [...submitters],
            },
        );
    }

    if (milestone.parentId === ledger.rootId && reviewerIsHuman !== true) {
        throw new BudgetLedgerError(
            'HUMAN_REVIEW_REQUIRED',
            `Root milestone "${mId}" requires a human reviewer (reviewerIsHuman === true)`,
            { milestoneId: mId, parentId: milestone.parentId, reviewer: by },
        );
    }

    const { child } = assertParentChild(ledger, milestone.parentId, milestone.childId);
    assertNotPaused(ledger, milestone.parentId);
    assertNotPaused(ledger, child.id);

    const releaseMicros =
        amountMicros === undefined ? milestone.reservedMicros : assertIntegerMicros(amountMicros, 'amountMicros');
    if (releaseMicros > milestone.reservedMicros) {
        throw new BudgetLedgerError(
            'BUDGET_EXCEEDED',
            `Cannot release ${releaseMicros} microdollars; only ${milestone.reservedMicros} remain reserved on milestone "${mId}"`,
            { milestoneId: mId, requestedMicros: releaseMicros, reservedMicros: milestone.reservedMicros },
        );
    }

    const nextReservedMicros = safeSub(milestone.reservedMicros, releaseMicros, 'milestone.reservedMicros');
    const nextReleasedMicros = safeAdd(milestone.releasedMicros, releaseMicros, 'milestone.releasedMicros');
    const fullyReleased = nextReservedMicros === 0;

    const record = {
        decision: 'release',
        reviewer: by,
        reviewerIsHuman: Boolean(reviewerIsHuman),
        reason: note,
        evidenceVersion: matchedEvidence.version,
        releasedMicros: releaseMicros,
        freedMicros: 0,
        at,
    };

    const updatedChild = {
        ...child,
        budgetMicros: safeAdd(child.budgetMicros, releaseMicros, 'child.budgetMicros'),
        updatedAt: at,
    };

    const updatedMilestone = {
        ...milestone,
        reservedMicros: nextReservedMicros,
        releasedMicros: nextReleasedMicros,
        status: fullyReleased ? 'released' : 'reserved',
        decisions: [...milestone.decisions, record],
        updatedAt: at,
    };

    const updatedGrant = {
        ...grant,
        reservedMicros: nextReservedMicros,
        releasedMicros: nextReleasedMicros,
        status: fullyReleased ? 'completed' : 'active',
        updatedAt: at,
    };

    const { revision, events } = appendEvent(ledger, 'milestone.released', by, at, {
        milestoneId: mId,
        evidenceVersion: matchedEvidence.version,
        releasedMicros: releaseMicros,
        remainingReservedMicros: nextReservedMicros,
        reviewerIsHuman: Boolean(reviewerIsHuman),
    });

    const nextLedger = {
        ...ledger,
        revision,
        accounts: {
            ...ledger.accounts,
            [child.id]: updatedChild,
        },
        grants: {
            ...ledger.grants,
            [mId]: updatedGrant,
        },
        milestones: {
            ...ledger.milestones,
            [mId]: updatedMilestone,
        },
        events,
    };

    return {
        ledger: nextLedger,
        milestone: updatedMilestone,
        releasedMicros: releaseMicros,
        freedMicros: 0,
    };
}

/**
 * Validate structural and integer accounting invariants across the entire ledger.
 * Throws `BudgetLedgerError` on any violated invariant and returns `{ ok: true, accountsChecked }`.
 */
export function verifyLedgerInvariants(ledger) {
    assertLedger(ledger);
    const root = getAccountOrThrow(ledger, ledger.rootId, 'rootId');
    if (root.parentId !== null) {
        throw new BudgetLedgerError('CORRUPT_TREE', 'Root account must have null parentId');
    }
    if (root.budgetMicros !== ledger.rootCeilingMicros) {
        throw new BudgetLedgerError('CORRUPT_TREE', 'Root budgetMicros must equal rootCeilingMicros', {
            rootBudgetMicros: root.budgetMicros,
            rootCeilingMicros: ledger.rootCeilingMicros,
        });
    }
    let accountsChecked = 0;
    for (const account of Object.values(ledger.accounts)) {
        assertIntegerMicros(account.budgetMicros, `${account.id}.budgetMicros`, { allowZero: true });
        assertIntegerMicros(account.directSpentMicros, `${account.id}.directSpentMicros`, { allowZero: true });
        accountBalances(ledger, account.id);
        accountsChecked += 1;
    }
    return { ok: true, accountsChecked };
}
