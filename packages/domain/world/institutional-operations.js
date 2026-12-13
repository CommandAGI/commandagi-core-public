/**
 * DECLARATIVE AGENT-CALLABLE INSTITUTIONAL OPERATIONS (docs/institutional-operations.md).
 *
 * Follows the exact contract of `./company-operations.js` and `./company-governance-operations.js`:
 * each operation declares JSON-schema `params`, `defaults(ctx)`, and a pure `run(params, ctx)` that
 * checks scoped authority and legal/institutional guards before writing to `ctx.saveWorkspace(next)`.
 *
 * Binding legal, financial, governance, employment, and regulatory acts attempted by an `agent:*`
 * principal are NEVER executed autonomously: they emit an auditable `pending_human_approval` ticket
 * with a SHA-256 `AuthorityDecision` digest so a human officer can review and sign off.
 *
 * Pure: no DOM, no network.
 */
import {
    CAPABILITY_NODES,
    INSTITUTIONAL_ACTIONS,
    parseInstitutionalWorkspace,
    createCustodyChain,
    recordConsent,
    sealCustodyDocument,
    verifyCustodyChain,
    createCase,
    advanceCaseState,
    evaluateCaseDeadlines,
    prepareAppeal,
    validatePayrollRun,
    reconcileLedgerToStatement,
    evaluateBudgetVariance,
    performThreeWayMatch,
    evaluateComplianceObligations,
    detectCoverageGaps,
    checkOperationalBlocks,
    evaluateAuthority,
    evaluateCapabilityReadiness,
    planCapabilityAcquisition,
    transitionExternalOutcome,
} from './institutional-ops.js';

export const INSTITUTIONAL_ROOT = 'workbench.institutional';

export const INSTITUTIONAL_MESSAGES = Object.freeze({
    operations: Object.freeze({
        evaluateAuthority: Object.freeze({
            label: 'Evaluate institutional authority',
            description: 'Check whether a person or agent principal may perform an institutional action under roles, monetary limits, delegation chains, dual-control rules, and mandatory human sign-off gates.',
            params: { principal: 'Principal', action: 'Action', monetaryAmountCents: 'Amount (cents)', jurisdiction: 'Jurisdiction', dualControlApprover: 'Second approver' },
        }),
        recordConsent: Object.freeze({
            label: 'Record electronic consent',
            description: 'Record affirmative ESIGN/UETA/eIDAS consent disclosure on a document custody chain before signature execution.',
            params: { documentId: 'Document ID', principal: 'Principal', framework: 'Legal framework', disclosureVersion: 'Disclosure version', affirmative: 'Affirmative consent' },
        }),
        sealDocument: Object.freeze({
            label: 'Seal document custody chain',
            description: 'Seal a fully signed document custody chain with canonical SHA-256 digest and optional external anchor or notarization reference. Agents escalate for human sign-off.',
            params: { documentId: 'Document ID', anchorRef: 'External anchor ref', notarizationRef: 'Notarization certificate ref' },
        }),
        verifyCustody: Object.freeze({
            label: 'Verify custody chain',
            description: 'Cryptographically verify every hash-chain link and digest on a document custody chain to detect tampering.',
            params: { documentId: 'Document ID' },
        }),
        openCase: Object.freeze({
            label: 'Open institutional case',
            description: 'Create an institutional case record for a regulatory filing, agency inquiry, dispute, or legal matter with docket tracking and statutory deadlines.',
            params: { id: 'Case ID', title: 'Case title', authority: 'External authority', docketId: 'Docket ID', jurisdiction: 'Jurisdiction' },
        }),
        advanceCase: Object.freeze({
            label: 'Advance case state',
            description: 'Transition an institutional case through its legal state machine while recording external docket acknowledgments, decisions, or appeal windows.',
            params: { caseId: 'Case ID', nextState: 'Next state', docketId: 'Docket ID', decisionSummary: 'Decision summary', appealWindowDays: 'Appeal window (days)' },
        }),
        prepareAppeal: Object.freeze({
            label: 'Prepare formal appeal',
            description: 'Assemble an appeal packet for an eligible case, refusing past statutory deadlines unless a documented good-cause waiver is attached. Escalates for mandatory human sign-off.',
            params: { caseId: 'Case ID', grounds: 'Appeal grounds', goodCauseReason: 'Good-cause waiver reason' },
        }),
        validatePayroll: Object.freeze({
            label: 'Validate payroll run',
            description: 'Validate active employment status, onboarding tax completeness, privacy rules, gross-to-net withholdings, and employer FICA/FUTA/SUTA taxes (disbursement is simulated).',
            params: { payDate: 'Pay date', approveRelease: 'Human officer approval' },
        }),
        reconcileStatement: Object.freeze({
            label: 'Reconcile ledger to bank statement',
            description: 'Run deterministic matching between ledger journal entries and bank transactions, reporting unmatched items, timing differences, and variance.',
            params: { dateToleranceDays: 'Date tolerance (days)' },
        }),
        evaluateBudget: Object.freeze({
            label: 'Evaluate budget variance',
            description: 'Compare budgeted allocations against actual spend by department and category with warning and critical threshold alerts.',
            params: { warningThresholdPct: 'Warning threshold (%)', criticalThresholdPct: 'Critical threshold (%)' },
        }),
        threeWayMatch: Object.freeze({
            label: 'Run three-way procurement match',
            description: 'Compare Purchase Order, Receiving Report, and Supplier Invoice line-by-line within price and quantity tolerances.',
            params: { procurementId: 'Procurement ID', priceTolerancePct: 'Price tolerance (%)', qtyTolerance: 'Quantity tolerance' },
        }),
        evaluateCompliance: Object.freeze({
            label: 'Evaluate regulatory and insurance compliance',
            description: 'Audit licenses, accreditations, regulatory filings, insurance coverage gaps, and cross-domain operational blocks.',
            params: {},
        }),
        evaluateCapability: Object.freeze({
            label: 'Evaluate institutional capability readiness',
            description: 'Inspect external recognition status, missing DAG prerequisites, non-software blockers, and 4-level execution options for a target institutional capability.',
            params: { capabilityId: 'Capability ID', jurisdiction: 'Jurisdiction' },
        }),
        planCapabilityAcquisition: Object.freeze({
            label: 'Plan capability acquisition',
            description: 'Topologically resolve prerequisite institutional capabilities and generate an ordered agent + human-intermediary acquisition plan.',
            params: { targetCapabilityId: 'Target capability ID', jurisdiction: 'Jurisdiction' },
        }),
        recordHumanApproval: Object.freeze({
            label: 'Record human officer approval',
            description: 'Approve or reject a pending agent-prepared institutional sign-off ticket. Only a human principal (person:*) may execute this operation.',
            params: { ticketId: 'Sign-off ticket ID', decision: 'Decision', note: 'Review note' },
        }),
    }),
    errors: Object.freeze({
        notFound: '{kind} "{id}" was not found in the workspace.',
        refused: 'Operation refused: {why}',
        humanOnly: 'Only a human principal (person:*) may record binding approval on ticket "{ticketId}".',
    }),
});

const label = id => `${INSTITUTIONAL_ROOT}.operations.${id}.label`;
const refused = (why, extra = {}) => Object.assign(new Error(why), { human: true, ...extra });

function loadWorkspace(ctx) {
    return parseInstitutionalWorkspace(ctx?.workspace ?? {});
}

function actorOf(ctx, fallback = 'person:owner') {
    return ctx?.principal ?? fallback;
}

function rolesFor(ws, principal) {
    const match = (ws.authority?.principals ?? []).find(p => p.principal === principal);
    return match?.roles ?? (String(principal).startsWith('agent:') ? ['ops_agent'] : ['officer']);
}

async function saveIfAvailable(ctx, next) {
    if (typeof ctx?.saveWorkspace === 'function') await ctx.saveWorkspace(next);
    return next;
}

async function checkOrEscalate(ws, ctx, { action, monetaryAmountCents = 0, summary, payload }) {
    const principal = actorOf(ctx);
    const asOf = ctx?.today?.() ?? ws.organization.asOf;
    const timestamp = ctx?.now?.() ?? null;
    const decision = await evaluateAuthority({
        principal,
        action,
        monetaryAmountCents,
        jurisdiction: ws.organization.jurisdiction,
        roles: rolesFor(ws, principal),
        delegations: ws.authority.delegations,
        policies: ws.authority.policies,
        dualControlApprover: ctx?.dualControlApprover ?? null,
        asOf,
        timestamp,
    });
    if (decision.outcome === 'deny') {
        throw refused(decision.reasons.join(' '), { code: 'AUTHORITY_DENIED', decision });
    }
    if (decision.outcome === 'require_human_signoff' || decision.outcome === 'require_dual_control') {
        const ticket = {
            id: ctx?.uuid?.() ?? `signoff-${action}-${(ws.authority.pendingSignOffs.length) + 1}`,
            action,
            requestedBy: principal,
            summary,
            monetaryAmountCents,
            requiredGate: decision.outcome,
            status: 'pending_human_approval',
            decisionHash: decision.decisionHash,
            reasons: decision.reasons,
            payload,
            createdAt: timestamp ?? asOf,
        };
        const next = {
            ...ws,
            authority: {
                ...ws.authority,
                pendingSignOffs: [...ws.authority.pendingSignOffs, ticket],
            },
        };
        await saveIfAvailable(ctx, next);
        return { escalated: true, status: 'pending_human_approval', ticket, decision, workspace: next };
    }
    return { escalated: false, decision };
}

export const evaluateAuthorityOperation = Object.freeze({
    id: 'evaluateAuthority',
    label: label('evaluateAuthority'),
    icon: 'shield',
    params: {
        type: 'object',
        properties: {
            principal: { type: 'string', pattern: '^(person|user|agent):\\S+$' },
            action: { type: 'string', enum: [...INSTITUTIONAL_ACTIONS] },
            monetaryAmountCents: { type: 'integer', minimum: 0, default: 0 },
            jurisdiction: { type: 'string' },
            dualControlApprover: { type: 'string' },
        },
        required: ['principal', 'action'],
        additionalProperties: false,
    },
    defaults: ctx => ({ principal: actorOf(ctx), action: 'draft', monetaryAmountCents: 0 }),
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const asOf = ctx?.today?.() ?? ws.organization.asOf;
        return evaluateAuthority({
            principal: p.principal,
            action: p.action,
            monetaryAmountCents: p.monetaryAmountCents ?? 0,
            jurisdiction: p.jurisdiction ?? ws.organization.jurisdiction,
            roles: rolesFor(ws, p.principal),
            delegations: ws.authority.delegations,
            policies: ws.authority.policies,
            dualControlApprover: p.dualControlApprover ?? null,
            asOf,
            timestamp: ctx?.now?.() ?? null,
        });
    },
});

export const recordConsentOperation = Object.freeze({
    id: 'recordConsent',
    label: label('recordConsent'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            documentId: { type: 'string', minLength: 1 },
            principal: { type: 'string', minLength: 1 },
            framework: { type: 'string', enum: ['ESIGN_UETA', 'eIDAS'], default: 'ESIGN_UETA' },
            disclosureVersion: { type: 'string', default: '1.0' },
            affirmative: { type: 'boolean', default: true },
        },
        required: ['documentId', 'principal', 'affirmative'],
        additionalProperties: false,
    },
    defaults: ctx => ({ principal: actorOf(ctx), framework: 'ESIGN_UETA', disclosureVersion: '1.0', affirmative: true }),
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const idx = ws.custodyChains.findIndex(c => c.id === p.documentId);
        if (idx < 0) throw refused(`Document custody chain "${p.documentId}" was not found.`);
        const res = await recordConsent(ws.custodyChains[idx], {
            principal: p.principal,
            framework: p.framework ?? 'ESIGN_UETA',
            disclosureVersion: p.disclosureVersion ?? '1.0',
            affirmative: p.affirmative,
            timestamp: ctx?.now?.() ?? null,
        });
        if (!res.ok) throw refused(res.reason, { code: res.code });
        const nextChains = ws.custodyChains.map((c, i) => (i === idx ? res.chain : c));
        const next = await saveIfAvailable(ctx, { ...ws, custodyChains: nextChains });
        return { ok: true, chain: res.chain, workspace: next };
    },
});

export const sealDocumentOperation = Object.freeze({
    id: 'sealDocument',
    label: label('sealDocument'),
    icon: 'lock',
    params: {
        type: 'object',
        properties: {
            documentId: { type: 'string', minLength: 1 },
            anchorRef: { type: 'string' },
            notarizationRef: { type: 'string' },
        },
        required: ['documentId'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const idx = ws.custodyChains.findIndex(c => c.id === p.documentId);
        if (idx < 0) throw refused(`Document custody chain "${p.documentId}" was not found.`);
        const gate = await checkOrEscalate(ws, ctx, {
            action: 'sign',
            summary: `Seal document custody chain "${p.documentId}"`,
            payload: p,
        });
        if (gate.escalated) return gate;
        const res = await sealCustodyDocument(ws.custodyChains[idx], {
            sealerPrincipal: actorOf(ctx),
            anchorRef: p.anchorRef ?? null,
            notarizationRef: p.notarizationRef ?? null,
            timestamp: ctx?.now?.() ?? null,
        });
        if (!res.ok) throw refused(res.reason, { code: res.code });
        const nextChains = ws.custodyChains.map((c, i) => (i === idx ? res.chain : c));
        const next = await saveIfAvailable(ctx, { ...ws, custodyChains: nextChains });
        return { ok: true, sealedDigest: res.sealedDigest, chain: res.chain, decision: gate.decision, workspace: next };
    },
});

export const verifyCustodyOperation = Object.freeze({
    id: 'verifyCustody',
    label: label('verifyCustody'),
    icon: 'check',
    params: {
        type: 'object',
        properties: { documentId: { type: 'string', minLength: 1 } },
        required: ['documentId'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const chain = ws.custodyChains.find(c => c.id === p.documentId);
        if (!chain) throw refused(`Document custody chain "${p.documentId}" was not found.`);
        return verifyCustodyChain(chain);
    },
});

export const openCaseOperation = Object.freeze({
    id: 'openCase',
    label: label('openCase'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            id: { type: 'string', minLength: 1 },
            title: { type: 'string', minLength: 1 },
            authority: { type: 'string', minLength: 1 },
            docketId: { type: 'string' },
            jurisdiction: { type: 'string' },
        },
        required: ['id', 'title', 'authority'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const gate = await checkOrEscalate(ws, ctx, {
            action: 'draft',
            summary: `Open institutional case "${p.title}" before ${p.authority}`,
            payload: p,
        });
        if (gate.escalated) return gate;
        const record = createCase({
            id: p.id,
            title: p.title,
            authority: p.authority,
            docketId: p.docketId ?? null,
            jurisdiction: p.jurisdiction ?? ws.organization.jurisdiction,
            openedOn: ctx?.today?.() ?? ws.organization.asOf,
        });
        const next = await saveIfAvailable(ctx, { ...ws, cases: [...ws.cases, record] });
        return { ok: true, caseRecord: record, workspace: next };
    },
});

export const advanceCaseOperation = Object.freeze({
    id: 'advanceCase',
    label: label('advanceCase'),
    icon: 'arrow-right',
    params: {
        type: 'object',
        properties: {
            caseId: { type: 'string', minLength: 1 },
            nextState: { type: 'string', minLength: 1 },
            docketId: { type: 'string' },
            decisionSummary: { type: 'string' },
            appealWindowDays: { type: 'integer', minimum: 1 },
        },
        required: ['caseId', 'nextState'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const idx = ws.cases.findIndex(c => c.id === p.caseId);
        if (idx < 0) throw refused(`Case "${p.caseId}" was not found.`);
        if (p.nextState === 'submitted' || p.nextState === 'appealed') {
            const gate = await checkOrEscalate(ws, ctx, {
                action: p.nextState === 'appealed' ? 'file_appeal' : 'file_regulatory',
                summary: `Advance case "${p.caseId}" to external state "${p.nextState}"`,
                payload: p,
            });
            if (gate.escalated) return gate;
        }
        const res = advanceCaseState(ws.cases[idx], p.nextState, {
            actor: actorOf(ctx),
            docketId: p.docketId,
            decisionSummary: p.decisionSummary,
            appealWindowDays: p.appealWindowDays,
            asOf: ctx?.today?.() ?? ws.organization.asOf,
            timestamp: ctx?.now?.() ?? null,
        });
        if (!res.ok) throw refused(res.reason, { code: res.code });
        const nextCases = ws.cases.map((c, i) => (i === idx ? res.caseRecord : c));
        const next = await saveIfAvailable(ctx, { ...ws, cases: nextCases });
        return { ok: true, caseRecord: res.caseRecord, deadlines: evaluateCaseDeadlines(res.caseRecord, { asOf: ctx?.today?.() ?? ws.organization.asOf }), workspace: next };
    },
});

export const prepareAppealOperation = Object.freeze({
    id: 'prepareAppeal',
    label: label('prepareAppeal'),
    icon: 'alert',
    params: {
        type: 'object',
        properties: {
            caseId: { type: 'string', minLength: 1 },
            grounds: { type: 'string', minLength: 10 },
            goodCauseReason: { type: 'string' },
        },
        required: ['caseId', 'grounds'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const record = ws.cases.find(c => c.id === p.caseId);
        if (!record) throw refused(`Case "${p.caseId}" was not found.`);
        const prepared = prepareAppeal(record, {
            asOf: ctx?.today?.() ?? ws.organization.asOf,
            grounds: p.grounds,
            appellantPrincipal: actorOf(ctx),
            goodCauseWaiver: p.goodCauseReason ? { reason: p.goodCauseReason } : null,
        });
        if (!prepared.ok) throw refused(prepared.reason, { code: prepared.code });
        const gate = await checkOrEscalate(ws, ctx, {
            action: 'file_appeal',
            summary: `Approve and file formal appeal for case "${record.id}" (${record.authority})`,
            payload: prepared.appealPacket,
        });
        return gate.escalated ? { ...gate, appealPacket: prepared.appealPacket } : { ok: true, appealPacket: prepared.appealPacket, decision: gate.decision };
    },
});

export const validatePayrollOperation = Object.freeze({
    id: 'validatePayroll',
    label: label('validatePayroll'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            payDate: { type: 'string' },
            approveRelease: { type: 'boolean', default: false },
        },
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const run = { ...ws.payrollRun, payDate: p.payDate ?? ws.payrollRun.payDate };
        const actor = actorOf(ctx);
        const isPerson = String(actor).startsWith('person:') || String(actor).startsWith('user:');
        if (p.approveRelease) {
            const gate = await checkOrEscalate(ws, ctx, {
                action: 'disburse',
                monetaryAmountCents: (run.entries ?? []).reduce((s, e) => s + Math.round(Number(e.grossCents) || 0), 0),
                summary: `Approve payroll release for ${run.payDate ?? 'scheduled cycle'}`,
                payload: p,
            });
            if (gate.escalated) return gate;
        }
        return validatePayrollRun(run, ws.employees, {
            asOf: ctx?.today?.() ?? ws.organization.asOf,
            humanApproval: p.approveRelease && isPerson ? { approved: true, approver: actor } : null,
        });
    },
});

export const reconcileStatementOperation = Object.freeze({
    id: 'reconcileStatement',
    label: label('reconcileStatement'),
    icon: 'table',
    params: {
        type: 'object',
        properties: { dateToleranceDays: { type: 'integer', minimum: 0, default: 3 } },
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        return reconcileLedgerToStatement(ws.finance.journalEntries, ws.finance.bankTransactions, {
            dateToleranceDays: p.dateToleranceDays ?? 3,
        });
    },
});

export const evaluateBudgetOperation = Object.freeze({
    id: 'evaluateBudget',
    label: label('evaluateBudget'),
    icon: 'chart',
    params: {
        type: 'object',
        properties: {
            warningThresholdPct: { type: 'number', minimum: 0, default: 10 },
            criticalThresholdPct: { type: 'number', minimum: 0, default: 20 },
        },
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        return evaluateBudgetVariance(ws.finance.budgetLines, ws.finance.actuals, {
            warningThresholdPct: p.warningThresholdPct ?? 10,
            criticalThresholdPct: p.criticalThresholdPct ?? 20,
        });
    },
});

export const threeWayMatchOperation = Object.freeze({
    id: 'threeWayMatch',
    label: label('threeWayMatch'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            procurementId: { type: 'string', minLength: 1 },
            priceTolerancePct: { type: 'number', minimum: 0, default: 2 },
            qtyTolerance: { type: 'integer', minimum: 0, default: 0 },
        },
        required: ['procurementId'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        const order = ws.procurements.find(o => o.id === p.procurementId);
        if (!order) throw refused(`Procurement order "${p.procurementId}" was not found.`);
        return performThreeWayMatch({
            purchaseOrder: order.purchaseOrder,
            receipt: order.receipt,
            invoice: order.invoice,
            priceTolerancePct: p.priceTolerancePct ?? 2,
            qtyTolerance: p.qtyTolerance ?? 0,
        });
    },
});

export const evaluateComplianceOperation = Object.freeze({
    id: 'evaluateCompliance',
    label: label('evaluateCompliance'),
    icon: 'shield',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run(_p, ctx) {
        const ws = loadWorkspace(ctx);
        const asOf = ctx?.today?.() ?? ws.organization.asOf;
        return {
            obligations: evaluateComplianceObligations({ ...ws.compliance, asOf }),
            coverageGaps: detectCoverageGaps(ws.compliance.insurancePolicies, ws.compliance.requiredPolicies, { asOf }),
            operationalBlocks: checkOperationalBlocks({ ...ws.compliance, entityExternalState: ws.organization.externalState }, { asOf }),
        };
    },
});

export const evaluateCapabilityOperation = Object.freeze({
    id: 'evaluateCapability',
    label: label('evaluateCapability'),
    icon: 'graph',
    params: {
        type: 'object',
        properties: {
            capabilityId: { type: 'string', enum: Object.keys(CAPABILITY_NODES) },
            jurisdiction: { type: 'string' },
        },
        required: ['capabilityId'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        return evaluateCapabilityReadiness(ws.capabilityState, p.capabilityId, {
            jurisdiction: p.jurisdiction ?? ws.organization.jurisdiction,
            asOf: ctx?.today?.() ?? ws.organization.asOf,
        });
    },
});

export const planCapabilityAcquisitionOperation = Object.freeze({
    id: 'planCapabilityAcquisition',
    label: label('planCapabilityAcquisition'),
    icon: 'graph',
    params: {
        type: 'object',
        properties: {
            targetCapabilityId: { type: 'string', enum: Object.keys(CAPABILITY_NODES) },
            jurisdiction: { type: 'string' },
        },
        required: ['targetCapabilityId'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const ws = loadWorkspace(ctx);
        return planCapabilityAcquisition(ws.capabilityState, p.targetCapabilityId, {
            jurisdiction: p.jurisdiction ?? ws.organization.jurisdiction,
            asOf: ctx?.today?.() ?? ws.organization.asOf,
        });
    },
});

export const recordHumanApprovalOperation = Object.freeze({
    id: 'recordHumanApproval',
    label: label('recordHumanApproval'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            ticketId: { type: 'string', minLength: 1 },
            decision: { type: 'string', enum: ['approved', 'rejected'] },
            note: { type: 'string', default: '' },
        },
        required: ['ticketId', 'decision'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const actor = actorOf(ctx);
        if (!String(actor).startsWith('person:') && !String(actor).startsWith('user:')) {
            throw refused(`Only a human principal (person:*) may approve or reject sign-off ticket "${p.ticketId}".`, { code: 'HUMAN_PRINCIPAL_REQUIRED' });
        }
        const ws = loadWorkspace(ctx);
        const idx = ws.authority.pendingSignOffs.findIndex(t => t.id === p.ticketId);
        if (idx < 0) throw refused(`Sign-off ticket "${p.ticketId}" was not found.`);
        const updated = {
            ...ws.authority.pendingSignOffs[idx],
            status: p.decision,
            decidedBy: actor,
            decisionNote: p.note ?? '',
            decidedAt: ctx?.now?.() ?? ctx?.today?.() ?? ws.organization.asOf,
        };
        const nextSignOffs = ws.authority.pendingSignOffs.map((t, i) => (i === idx ? updated : t));
        const next = await saveIfAvailable(ctx, {
            ...ws,
            authority: { ...ws.authority, pendingSignOffs: nextSignOffs },
        });
        return { ok: true, ticket: updated, workspace: next };
    },
});

export const INSTITUTIONAL_OPERATIONS = Object.freeze([
    evaluateAuthorityOperation,
    recordConsentOperation,
    sealDocumentOperation,
    verifyCustodyOperation,
    openCaseOperation,
    advanceCaseOperation,
    prepareAppealOperation,
    validatePayrollOperation,
    reconcileStatementOperation,
    evaluateBudgetOperation,
    threeWayMatchOperation,
    evaluateComplianceOperation,
    evaluateCapabilityOperation,
    planCapabilityAcquisitionOperation,
    recordHumanApprovalOperation,
]);

export const INSTITUTIONAL_AGENT = Object.freeze(
    Object.fromEntries(INSTITUTIONAL_OPERATIONS.map(op => [`institutional_${op.id.replace(/[A-Z]/g, m => `_${m.toLowerCase()}`)}`, op])),
);

export const INSTITUTIONAL_DECLARED = Object.freeze({
    root: INSTITUTIONAL_ROOT,
    messages: INSTITUTIONAL_MESSAGES,
    operations: INSTITUTIONAL_OPERATIONS,
    agent: INSTITUTIONAL_AGENT,
});

export const INSTITUTIONAL = Object.freeze({
    ...INSTITUTIONAL_DECLARED,
    createCustodyChain,
    transitionExternalOutcome,
});
