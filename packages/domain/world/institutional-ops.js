/**
 * INSTITUTIONAL OPERATIONS ECOSYSTEM — 9-DOMAIN STATE MACHINES, LEGAL GUARDS, EVIDENTIARY HASH CHAINS,
 * AUTHORITY MATRIX & CAPABILITY GRAPH CONSOLIDATION (docs/institutional-operations.md).
 *
 * Consolidates and builds on CommandAGI's existing domain modules (`company.js`, `company-formation.js`,
 * `company-governance.js`, `company-equity.js`, `company-people.js`, `company-finance.js`,
 * `company-filing-taxes.js`, `company-deals.js`, `company-sales.js`, `company-entities.js`,
 * `company-papers.js`, `procurement.js`, `logistics.js`, `seals.js`, `grants.js`, `identity.js`,
 * `org-seats.js`, `world-authority.js`).
 *
 * Pure: no DOM, no network, no wall-clock reads (pass `asOf` / `timestamp` explicitly).
 */
import { sha256, canonical, hex } from './seals.js';
import { validDate, addDays, addBusinessDays } from './company.js';
import { privacyProblems } from './company-people.js';
import { THRESHOLDS, POLICY_KINDS } from './company-governance.js';
import {
    EXTERNAL_OUTCOME_STATES,
    EXTERNAL_OUTCOME_TRANSITIONS,
    DIFFICULTY_SOURCES,
    EXECUTION_LEVELS,
    INSTITUTIONAL_CAPABILITY_DOMAINS,
    CAPABILITY_NODES,
    transitionExternalOutcome,
    getCapabilityNode,
    evaluateCapabilityReadiness,
    planCapabilityAcquisition,
    listOrgCapabilities,
} from './institutional-capability-graph.js';

export {
    EXTERNAL_OUTCOME_STATES,
    EXTERNAL_OUTCOME_TRANSITIONS,
    DIFFICULTY_SOURCES,
    EXECUTION_LEVELS,
    INSTITUTIONAL_CAPABILITY_DOMAINS,
    CAPABILITY_NODES,
    transitionExternalOutcome,
    getCapabilityNode,
    evaluateCapabilityReadiness,
    planCapabilityAcquisition,
    listOrgCapabilities,
};

// ── CANONICAL 9-DOMAIN REGISTRY & HONEST OPERATIONAL vs SIMULATED INTEGRATION MATRIX ───────────────────────────────

export const INSTITUTIONAL_DOMAINS = Object.freeze([
    Object.freeze({
        id: 'documents_custody',
        number: 1,
        name: 'Document and contract management, signatures, consent, and custody',
        existingModules: [
            'packages/domain/world/company-papers.js',
            'packages/domain/world/seals.js',
            'packages/applets/contract/',
            'deployments/platform/cloudflare/api-worker/src/data/contract-signing.ts',
            'deployments/platform/cloudflare/api-worker/src/data/contract-seals.ts',
            'deployments/platform/cloudflare/api-worker/src/data/contract-anchor.ts',
            'deployments/platform/cloudflare/api-worker/src/data/service-contract-document.ts',
        ],
        newCapabilities: ['DocumentCustodyChain', 'ESIGN/UETA/eIDAS consent verification', 'multi-party signing order & authority guard', 'SHA-256 evidentiary bundle assembly'],
        primaryExternalOutcomes: ['contract_execution', 'notarial_certificate', 'evidentiary_production'],
    }),
    Object.freeze({
        id: 'corporate_governance',
        number: 2,
        name: 'Corporate governance, entity formation, cap tables, equity, and board resolutions',
        existingModules: [
            'packages/domain/world/company-formation.js',
            'packages/domain/world/company-governance.js',
            'packages/domain/world/company-equity.js',
            'packages/domain/world/company-entities.js',
            'packages/domain/world/company-waterfall.js',
            'packages/domain/world/company-governance-operations.js',
            'packages/domain/world/company-equity-operations.js',
            'packages/domain/world/company-filing-operations.js',
        ],
        newCapabilities: ['GovernanceWorkflow prerequisite gates', 'adoptResolution quorum/conflict/seal enforcement', 'issueEquityChecked statutory gate'],
        primaryExternalOutcomes: ['entity_formation', 'board_resolution', 'equity_issuance', 'transfer_agent_registration'],
    }),
    Object.freeze({
        id: 'employment_people',
        number: 3,
        name: 'Employee management, recruiting, onboarding, payroll, benefits, and compliance',
        existingModules: [
            'packages/domain/world/company-people.js',
            'packages/domain/world/company-people-operations.js',
        ],
        newCapabilities: ['EmploymentLifecycle 10-stage state machine', 'I-9/W-4/IP onboarding & COBRA/access offboarding guards', 'validatePayrollRun gross-to-net + FICA/FUTA/SUTA validator'],
        primaryExternalOutcomes: ['employment_offer_execution', 'i9_verification', 'payroll_disbursement', 'benefits_enrollment'],
    }),
    Object.freeze({
        id: 'case_management',
        number: 4,
        name: 'Institutional case management, dockets, deadlines, evidence, and appeals',
        existingModules: [
            'deployments/platform/cloudflare/api-worker/src/data/contract-cases.ts',
            'packages/domain/world/company-operations.js (newMatterOperation)',
        ],
        newCapabilities: ['InstitutionalCase 11-state engine', 'statutory business-day deadline tracker', 'custody-verified exhibits', 'deadline-guarded appeal preparation'],
        primaryExternalOutcomes: ['agency_submission', 'docket_acknowledgment', 'administrative_decision', 'formal_appeal'],
    }),
    Object.freeze({
        id: 'finance_taxation',
        number: 5,
        name: 'Financial accounts, bookkeeping, payments, invoicing, reconciliation, budgeting, and taxation',
        existingModules: [
            'packages/domain/world/company.js (hledger)',
            'packages/domain/world/company-finance.js',
            'packages/domain/world/company-filing-taxes.js',
            'packages/domain/world/company-sales.js',
            'packages/domain/world/stripe-tax-codes.js',
            'deployments/platform/cloudflare/api-worker/src/data/billing-stripe.ts',
            'deployments/platform/cloudflare/api-worker/src/data/org-billing.ts',
        ],
        newCapabilities: ['reconcileLedgerToStatement', 'evaluateBudgetVariance', 'Invoice lifecycle state machine', 'Tax compliance obligation calendar'],
        primaryExternalOutcomes: ['bank_settlement', 'stripe_payout', 'tax_remittance', 'audited_financial_close'],
    }),
    Object.freeze({
        id: 'stakeholders_crm',
        number: 6,
        name: 'Customer, vendor, partner, and stakeholder relationship management',
        existingModules: [
            'packages/domain/world/company-deals.js',
            'packages/domain/world/company-sales.js',
            'packages/domain/world/identity.js',
            'packages/applets/contacts/',
            'packages/applets/sell/',
        ],
        newCapabilities: ['StakeholderRegistry unified graph', 'KYC/W-9/sanctions readiness scoring', 'SLA & obligation health rollups'],
        primaryExternalOutcomes: ['counterparty_onboarding', 'kyb_clearance', 'sla_renewal'],
    }),
    Object.freeze({
        id: 'procurement_logistics',
        number: 7,
        name: 'Procurement, inventory, assets, logistics, and fulfillment',
        existingModules: [
            'packages/domain/world/procurement.js',
            'packages/domain/world/logistics.js',
            'packages/appkit/workbench/editors/logistics.js',
            'packages/appkit/workbench/editors/supplier.js',
        ],
        newCapabilities: ['InstitutionalProcurementCycle', 'deterministic 3-way PO/Receipt/Invoice match', 'fixed-asset capitalization & fulfillment dispatch'],
        primaryExternalOutcomes: ['supplier_po_confirmation', 'physical_receipt', 'customs_clearance', 'carrier_delivery'],
    }),
    Object.freeze({
        id: 'regulatory_insurance',
        number: 8,
        name: 'Regulatory filings, licensing, accreditation, insurance, and compliance',
        existingModules: [
            'packages/domain/world/company-governance.js',
            'packages/domain/world/company-formation.js',
            'deployments/platform/cloudflare/api-worker/src/data/compliance.ts',
        ],
        newCapabilities: ['ComplianceObligationEngine', 'insurance coverage gap detection', 'cross-domain operational blocking (hiring/shipping/equity)'],
        primaryExternalOutcomes: ['regulatory_filing_acceptance', 'active_license', 'bound_insurance_policy', 'accreditation'],
    }),
    Object.freeze({
        id: 'identity_authority_comms',
        number: 9,
        name: 'Institutional identities, credentials, delegated authority, and organizational communication',
        existingModules: [
            'packages/domain/world/grants.js',
            'packages/domain/world/identity.js',
            'packages/domain/world/org-seats.js',
            'packages/domain/world/world-authority.js',
            'deployments/platform/cloudflare/api-worker/src/data/account-credentials.ts',
            'deployments/platform/cloudflare/api-worker/src/data/standing-grants.ts',
            'deployments/platform/cloudflare/api-worker/src/data/email.ts',
            'deployments/platform/cloudflare/api-worker/src/data/postal.ts',
            'packages/appkit/workbench/editors/mail.js',
            'packages/appkit/workbench/editors/postal.js',
            'packages/appkit/workbench/editors/phone.js',
        ],
        newCapabilities: ['AuthorityMatrix principal x action evaluator', 'monetary cap & dual-control enforcement', 'mandatory human-in-the-loop sign-off tickets', 'SHA-256 auditable AuthorityDecision'],
        primaryExternalOutcomes: ['verified_email_delivery', 'certified_postal_dispatch', 'standing_grant_authorization', 'credential_revocation'],
    }),
]);

/** Explicit honest boundary ledger distinguishing live operational integrations from adapter-ready and simulated flows. */
export const INTEGRATION_BOUNDARIES = Object.freeze([
    Object.freeze({ id: 'stripe_billing', domain: 'finance_taxation', name: 'Stripe billing, credit receipts, and transfers', status: 'operational', backing: 'deployments/platform/cloudflare/api-worker/src/data/billing-stripe.ts', notes: 'Live Stripe checkout, webhooks, refunds, and credit ledger.' }),
    Object.freeze({ id: 'crypto_seals_signing', domain: 'documents_custody', name: 'Cryptographic seals (SHA-256/Merkle/Ed25519) and contract signing', status: 'operational', backing: 'packages/domain/world/seals.js + api-worker/src/data/contract-signing.ts', notes: 'Live hash-chained signing, anchoring, and verification.' }),
    Object.freeze({ id: 'managed_email_dkim', domain: 'identity_authority_comms', name: 'Managed email domains, DKIM/SPF, and threads', status: 'operational', backing: 'deployments/platform/cloudflare/api-worker/src/data/email.ts', notes: 'Live production domain mail on commandagi.email and custom org domains.' }),
    Object.freeze({ id: 'grants_credentials', domain: 'identity_authority_comms', name: 'Standing grants, account credentials, and org seats', status: 'operational', backing: 'packages/domain/world/grants.js + api-worker/src/data/standing-grants.ts', notes: 'Enforced in API worker, MCP server, and local host.' }),
    Object.freeze({ id: 'postal_mail_certified', domain: 'identity_authority_comms', name: 'Postal certified mail (Lob / Click2Mail)', status: 'adapter_ready', backing: 'deployments/platform/cloudflare/api-worker/src/data/postal.ts', notes: 'Provider adapter built and tested against fakes; requires live org Lob/Click2Mail credentials.' }),
    Object.freeze({ id: 'phone_sms_twilio', domain: 'identity_authority_comms', name: 'Business phone and SMS (Twilio)', status: 'adapter_ready', backing: 'deployments/platform/cloudflare/api-worker/src/data/phone-billing.ts', notes: 'Twilio provider built and tested against fakes; requires live Twilio account.' }),
    Object.freeze({ id: 'hledger_books', domain: 'finance_taxation', name: 'Plain-text hledger double-entry bookkeeping', status: 'adapter_ready', backing: 'packages/domain/world/company.js + company-finance.js', notes: 'Full hledger parser, journal writer, and bank-statement reconciler; bank feed import uses exported statements.' }),
    Object.freeze({ id: 'ocf_cap_table', domain: 'corporate_governance', name: 'Open Cap Table Format (OCF 1.2.0)', status: 'adapter_ready', backing: 'packages/domain/world/company.js + company-equity.js', notes: 'Standard OCF files ready for legal/transfer-agent handoff; SEC Form TA-1 filing is external.' }),
    Object.freeze({ id: 'vcards_engagements', domain: 'employment_people', name: 'vCard 3.0 people & engagement records', status: 'adapter_ready', backing: 'packages/domain/world/company-people.js', notes: 'Privacy-enforced file format; external E-Verify / HRIS sync requires org provider credentials.' }),
    Object.freeze({ id: 'tax_state_filings', domain: 'regulatory_insurance', name: 'IRS / Secretary of State filing packets and franchise calculators', status: 'adapter_ready', backing: 'packages/domain/world/company-formation.js + company-filing-taxes.js', notes: 'Generates compliant filing packets and calculates statutory taxes; submission occurs at authority portal or via EFIN partner.' }),
    Object.freeze({ id: 'procurement_shipping_apis', domain: 'procurement_logistics', name: 'Supplier quoting (DigiKey/MakePartsNow) & EasyPost shipping', status: 'adapter_ready', backing: 'packages/domain/world/procurement.js + logistics.js', notes: 'Live quotes tested; live ordering and label purchase require org purchase/shipping grant and payment method.' }),
    Object.freeze({ id: 'payroll_disbursement', domain: 'employment_people', name: 'Payroll ACH disbursement and tax EFTPS remittance', status: 'simulated', backing: 'packages/domain/world/institutional-ops.js (validatePayrollRun)', notes: 'Deterministic gross-to-net + employer tax modeling and approval gate only; no live ACH disbursement.' }),
    Object.freeze({ id: 'benefits_carrier_sync', domain: 'employment_people', name: 'Benefits carrier EDI 834 enrollment sync', status: 'simulated', backing: 'packages/domain/world/institutional-ops.js (EmploymentLifecycle)', notes: 'Local enrollment tracking and COBRA checklist only; no live carrier EDI connection.' }),
    Object.freeze({ id: 'court_agency_dockets', domain: 'case_management', name: 'Court/agency docket polling (PACER/ECF, regulatory portals)', status: 'simulated', backing: 'packages/domain/world/institutional-ops.js (InstitutionalCase)', notes: 'State machine, statutory deadlines, and exhibit custody are real; external docket status updates are recorded manually or simulated.' }),
    Object.freeze({ id: 'insurance_underwriting', domain: 'regulatory_insurance', name: 'Commercial insurance quoting, underwriting, and COI binding', status: 'simulated', backing: 'packages/domain/world/institutional-ops.js (ComplianceObligationEngine)', notes: 'Coverage gap analysis and expiry blocking are live; carrier underwriting/binding is external/simulated.' }),
    Object.freeze({ id: 'ron_notarization_live', domain: 'documents_custody', name: 'Texas Remote Online Notarization (RON) live session', status: 'simulated', backing: 'packages/domain/world/institutional-capability-graph.js (ron_notarization_us_tx)', notes: 'Requires commissioned human notary, $10k bond, X.509 cert, and accredited KBA/A/V vault.' }),
]);

const sha256Hex = async value => hex(await sha256(typeof value === 'string' ? value : canonical(value)));
const dayDiff = (fromYmd, toYmd) => {
    const a = Date.parse(`${fromYmd}T00:00:00Z`);
    const b = Date.parse(`${toYmd}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.round((b - a) / 86400000);
};
const roundCents = n => Math.round(Number(n) || 0);

// ── DOMAIN 1: DOCUMENT & CONTRACT MANAGEMENT, ELECTRONIC SIGNATURES, CONSENT & CHAIN OF CUSTODY ─────────────────

export const CUSTODY_STAGES = Object.freeze([
    'created',
    'reviewed',
    'consent_recorded',
    'signed',
    'sealed',
    'notarized',
    'anchored',
    'archived',
    'produced',
]);

async function appendCustodyEntry(chain, { stage, actor, detail, timestamp }) {
    const prevHash = chain.entries.length ? chain.entries[chain.entries.length - 1].entryHash : '0'.repeat(64);
    const payload = {
        seq: chain.entries.length + 1,
        documentId: chain.id,
        stage,
        actor,
        detail: detail ?? {},
        timestamp: timestamp ?? null,
        prevHash,
    };
    const entryHash = await sha256Hex(payload);
    return {
        ...chain,
        stage,
        entries: [...chain.entries, { ...payload, entryHash }],
    };
}

/** Initialize a SHA-256 hash-linked DocumentCustodyChain over document content and attachments. */
export async function createCustodyChain({
    id,
    title,
    content,
    attachments = [],
    requiredSigners = [],
    jurisdiction = 'US',
    actor = 'person:owner',
    timestamp = null,
}) {
    if (!id || !title || typeof content !== 'string') {
        throw new Error('createCustodyChain requires id, title, and string content.');
    }
    const contentDigest = await sha256Hex(content);
    const attachmentDigests = [];
    for (const att of attachments) {
        const digest = att.digest ?? await sha256Hex(att.content ?? '');
        attachmentDigests.push({ name: att.name, mime: att.mime ?? 'application/octet-stream', digest });
    }
    const base = {
        id,
        title,
        jurisdiction,
        contentDigest,
        attachments: attachmentDigests,
        requiredSigners: requiredSigners.map((s, idx) => (
            typeof s === 'string'
                ? { principal: s, role: 'signer', order: idx + 1 }
                : { principal: s.principal, role: s.role ?? 'signer', order: s.order ?? idx + 1 }
        )),
        consents: [],
        signatures: [],
        stage: 'created',
        externalState: 'intended',
        externalEvidence: [],
        sealedDigest: null,
        entries: [],
    };
    return appendCustodyEntry(base, {
        stage: 'created',
        actor,
        detail: { contentDigest, attachmentCount: attachmentDigests.length },
        timestamp,
    });
}

/** Record explicit ESIGN / UETA / eIDAS electronic-record disclosure and affirmative consent for a signer. */
export async function recordConsent(chain, {
    principal,
    framework = 'ESIGN_UETA',
    disclosureVersion = '1.0',
    affirmative = false,
    sessionDigest = null,
    timestamp = null,
}) {
    if (!principal) return { ok: false, code: 'MISSING_PRINCIPAL', reason: 'Consent must name a principal.' };
    if (!affirmative) {
        return {
            ok: false,
            code: 'AFFIRMATIVE_CONSENT_REQUIRED',
            reason: `ESIGN/UETA/eIDAS requires affirmative consent from "${principal}" before electronic execution.`,
        };
    }
    if (!disclosureVersion) {
        return { ok: false, code: 'MISSING_DISCLOSURE', reason: 'Consent record must cite the disclosureVersion presented.' };
    }
    const consent = { principal, framework, disclosureVersion, affirmative: true, sessionDigest, timestamp };
    const next = await appendCustodyEntry(
        {
            ...chain,
            consents: [...chain.consents.filter(c => c.principal !== principal), consent],
            externalState: chain.externalState === 'intended' ? 'prepared' : chain.externalState,
        },
        { stage: 'consent_recorded', actor: principal, detail: { framework, disclosureVersion, sessionDigest }, timestamp },
    );
    return { ok: true, chain: next };
}

/** Execute a multi-party signature, enforcing consent, authority verification, and sequential signing order. */
export async function executeSignature(chain, {
    principal,
    role = 'signer',
    authorityVerified = false,
    signatureMethod = 'electronic',
    signatureEvidence = null,
    timestamp = null,
}) {
    const req = chain.requiredSigners.find(s => s.principal === principal);
    if (!req) {
        return { ok: false, code: 'UNAUTHORIZED_SIGNER', reason: `"${principal}" is not a declared required signer on document "${chain.id}".` };
    }
    if (!authorityVerified) {
        return { ok: false, code: 'SIGNING_AUTHORITY_UNVERIFIED', reason: `Signing authority for "${principal}" must be verified before execution.` };
    }
    const hasConsent = chain.consents.some(c => c.principal === principal && c.affirmative === true);
    if (!hasConsent) {
        return { ok: false, code: 'CONSENT_REQUIRED', reason: `"${principal}" must record affirmative ESIGN/eIDAS consent before signing.` };
    }
    if (chain.signatures.some(s => s.principal === principal)) {
        return { ok: false, code: 'DUPLICATE_SIGNATURE', reason: `"${principal}" has already signed document "${chain.id}".` };
    }
    // Enforce signing order: every lower-order required signer must have signed first.
    const priorUnsigned = chain.requiredSigners.filter(
        s => s.order < req.order && !chain.signatures.some(sig => sig.principal === s.principal),
    );
    if (priorUnsigned.length > 0) {
        return {
            ok: false,
            code: 'OUT_OF_SIGNING_ORDER',
            reason: `Signing order violated: waiting on earlier signer(s) ${priorUnsigned.map(s => s.principal).join(', ')}.`,
        };
    }

    const sigDigest = await sha256Hex({
        documentId: chain.id,
        contentDigest: chain.contentDigest,
        principal,
        role,
        signatureMethod,
        timestamp,
    });
    const sig = { principal, role, signatureMethod, authorityVerified: true, signatureEvidence, sigDigest, timestamp };
    const signatures = [...chain.signatures, sig];
    const allSigned = chain.requiredSigners.every(s => signatures.some(x => x.principal === s.principal));
    const next = await appendCustodyEntry(
        {
            ...chain,
            signatures,
            externalState: allSigned ? 'authorized' : 'prepared',
        },
        { stage: 'signed', actor: principal, detail: { role, signatureMethod, sigDigest, allSigned }, timestamp },
    );
    return { ok: true, allSigned, chain: next };
}

/** Seal a fully signed custody chain with an optional external anchor or notarization reference. */
export async function sealCustodyDocument(chain, {
    sealerPrincipal = 'person:owner',
    anchorRef = null,
    notarizationRef = null,
    timestamp = null,
} = {}) {
    const unsigned = chain.requiredSigners.filter(s => !chain.signatures.some(sig => sig.principal === s.principal));
    if (unsigned.length > 0) {
        return {
            ok: false,
            code: 'INCOMPLETE_SIGNATURES',
            reason: `Cannot seal document "${chain.id}" while required signer(s) remain unsigned: ${unsigned.map(u => u.principal).join(', ')}.`,
        };
    }
    const sealedDigest = await sha256Hex({
        id: chain.id,
        contentDigest: chain.contentDigest,
        attachments: chain.attachments,
        consents: chain.consents,
        signatures: chain.signatures,
        anchorRef,
        notarizationRef,
    });
    let next = await appendCustodyEntry(
        { ...chain, sealedDigest },
        { stage: 'sealed', actor: sealerPrincipal, detail: { sealedDigest, anchorRef, notarizationRef }, timestamp },
    );
    if (notarizationRef) {
        next = await appendCustodyEntry(next, { stage: 'notarized', actor: sealerPrincipal, detail: { notarizationRef }, timestamp });
    }
    if (anchorRef) {
        next = await appendCustodyEntry(next, { stage: 'anchored', actor: sealerPrincipal, detail: { anchorRef }, timestamp });
    }
    const extEvidence = [...(next.externalEvidence ?? [])];
    if (anchorRef) extEvidence.push(anchorRef);
    if (notarizationRef) extEvidence.push(notarizationRef);
    next = {
        ...next,
        externalEvidence: extEvidence,
        externalState: (anchorRef || notarizationRef) ? 'effective' : 'accepted',
    };
    return { ok: true, sealedDigest, chain: next };
}

/** Cryptographically verify every hash link and optional current content/attachment digests. */
export async function verifyCustodyChain(chain, { currentContent = null, currentAttachments = null } = {}) {
    const errors = [];
    if (!chain || !Array.isArray(chain.entries) || chain.entries.length === 0) {
        return { valid: false, errors: ['Custody chain has no entries.'], entryCount: 0 };
    }
    let expectedPrev = '0'.repeat(64);
    for (let i = 0; i < chain.entries.length; i++) {
        const entry = chain.entries[i];
        if (entry.seq !== i + 1) errors.push(`Entry ${i + 1}: sequence number mismatch (got ${entry.seq}).`);
        if (entry.prevHash !== expectedPrev) errors.push(`Entry ${i + 1}: broken hash chain link.`);
        const recomputed = await sha256Hex({
            seq: entry.seq,
            documentId: entry.documentId,
            stage: entry.stage,
            actor: entry.actor,
            detail: entry.detail,
            timestamp: entry.timestamp,
            prevHash: entry.prevHash,
        });
        if (recomputed !== entry.entryHash) {
            errors.push(`Entry ${i + 1} (${entry.stage}): entryHash tampered or corrupted.`);
        }
        expectedPrev = entry.entryHash;
    }
    if (typeof currentContent === 'string') {
        const actualDigest = await sha256Hex(currentContent);
        if (actualDigest !== chain.contentDigest) {
            errors.push('Document content digest mismatch: content was modified after custody creation.');
        }
    }
    if (Array.isArray(currentAttachments)) {
        for (const att of currentAttachments) {
            const declared = (chain.attachments ?? []).find(a => a.name === att.name);
            if (!declared) {
                errors.push(`Attachment "${att.name}" is not registered in the custody chain.`);
                continue;
            }
            const digest = att.digest ?? await sha256Hex(att.content ?? '');
            if (digest !== declared.digest) {
                errors.push(`Attachment "${att.name}" digest mismatch: attachment was altered.`);
            }
        }
    }
    return {
        valid: errors.length === 0,
        errors,
        entryCount: chain.entries.length,
        headHash: chain.entries[chain.entries.length - 1].entryHash,
        sealedDigest: chain.sealedDigest ?? null,
    };
}

/** Produce a tamper-evident evidentiary bundle for courts, regulators, or counterparties. */
export async function assembleEvidentiaryBundle(chain, { requestedBy = 'person:owner', purpose = 'evidentiary_production', timestamp = null } = {}) {
    const verification = await verifyCustodyChain(chain);
    if (!verification.valid) {
        return {
            ok: false,
            code: 'CUSTODY_CHAIN_INVALID',
            reason: `Refusing to produce evidentiary bundle: ${verification.errors.join(' ')}`,
            verification,
        };
    }
    const producedChain = await appendCustodyEntry(chain, {
        stage: 'produced',
        actor: requestedBy,
        detail: { purpose, verifiedHeadHash: verification.headHash },
        timestamp,
    });
    const manifest = {
        documentId: chain.id,
        title: chain.title,
        jurisdiction: chain.jurisdiction,
        purpose,
        requestedBy,
        producedAt: timestamp,
        contentDigest: chain.contentDigest,
        attachments: chain.attachments,
        consents: chain.consents,
        signatures: chain.signatures,
        sealedDigest: chain.sealedDigest,
        externalState: chain.externalState,
        externalEvidence: chain.externalEvidence,
        custodyHeadHash: producedChain.entries[producedChain.entries.length - 1].entryHash,
        entryCount: producedChain.entries.length,
    };
    const bundleDigest = await sha256Hex(manifest);
    return { ok: true, bundleDigest, manifest, chain: producedChain };
}

// ── DOMAIN 2: CORPORATE GOVERNANCE, ENTITY FORMATION, CAP TABLES & EQUITY ───────────────────────────────────────

/**
 * Adopt a corporate resolution enforcing quorum, director conflict disclosure & recusal,
 * voting threshold, signed vote evidence, and minutes seal.
 */
export function adoptResolution(resolution, {
    seats = [],
    votes = [],
    disclosures = [],
    quorumFraction = 0.5,
    threshold = 'majority-of-seats',
    minutesSealHash = null,
    asOf = null,
} = {}) {
    const reasons = [];
    if (!THRESHOLDS.includes(threshold)) {
        reasons.push(`Unsupported voting threshold "${threshold}".`);
    }
    const activeSeats = seats.filter(s => (!asOf || (!s.start || s.start <= asOf) && (!s.end || s.end >= asOf)));
    if (activeSeats.length === 0) {
        reasons.push('No active seats exist on the governing body.');
    }

    // Conflict-of-interest checks: every conflicted seat holder must have disclosed and recused.
    const conflictedHolders = new Set();
    for (const d of disclosures) {
        if (d.conflicted) {
            if (!d.disclosed) reasons.push(`Undisclosed director/officer conflict for "${d.holder}".`);
            conflictedHolders.add(d.holder);
        }
    }
    const eligibleSeats = activeSeats.filter(s => !conflictedHolders.has(s.holder));
    const eligibleSet = new Set(eligibleSeats.map(s => s.holder));

    const countedVotes = [];
    for (const v of votes) {
        if (conflictedHolders.has(v.holder) && v.choice !== 'abstain') {
            reasons.push(`Conflicted holder "${v.holder}" voted "${v.choice}" instead of recusing/abstaining.`);
            continue;
        }
        if (!eligibleSet.has(v.holder)) continue;
        if (!v.evidence) {
            reasons.push(`Vote by "${v.holder}" lacks signed evidence file and cannot be counted.`);
            continue;
        }
        countedVotes.push(v);
    }

    const participatingCount = countedVotes.length;
    const quorumRequired = Math.max(1, Math.ceil(eligibleSeats.length * quorumFraction));
    if (participatingCount < quorumRequired) {
        reasons.push(`Quorum not met: ${participatingCount} signed eligible votes cast, need at least ${quorumRequired}.`);
    }

    const forVotes = countedVotes.filter(v => v.choice === 'for').length;
    const againstVotes = countedVotes.filter(v => v.choice === 'against').length;
    let passed = false;
    if (threshold === 'unanimous') passed = eligibleSeats.length > 0 && forVotes === eligibleSeats.length;
    else if (threshold === 'two-thirds-of-seats') passed = forVotes * 3 >= eligibleSeats.length * 2;
    else if (threshold === 'majority-of-seats') passed = forVotes * 2 > eligibleSeats.length;
    else if (threshold === 'majority-of-votes') passed = (forVotes + againstVotes) > 0 && forVotes > againstVotes;

    if (!passed) {
        reasons.push(`Threshold "${threshold}" not met (${forVotes} for / ${againstVotes} against / ${eligibleSeats.length} eligible seats).`);
    }
    if (!minutesSealHash) {
        reasons.push('Resolution adoption requires a sealed minutes or unanimous-consent hash (minutesSealHash).');
    }

    const ok = reasons.length === 0;
    return {
        ok,
        status: ok ? 'adopted' : 'refused',
        externalState: ok ? 'effective' : 'prepared',
        tally: {
            activeSeats: activeSeats.length,
            eligibleSeats: eligibleSeats.length,
            recusedConflicts: conflictedHolders.size,
            forVotes,
            againstVotes,
            quorumRequired,
            participatingCount,
        },
        reasons,
        resolution: ok
            ? { ...resolution, status: 'adopted', externalState: 'effective', minutesSealHash, adoptedAt: asOf }
            : { ...resolution, status: 'refused', externalState: 'prepared' },
    };
}

/**
 * Enforce legal prerequisites before issuing equity:
 * 1) Entity formed & externally effective, 2) Authorized shares cover issuance,
 * 3) Adopted & sealed board resolution approves it, 4) Valid 409A valuation or securities exemption recorded.
 */
export function issueEquityChecked(companyState, grant) {
    const reasons = [];
    const entity = companyState?.entity ?? {};
    if (entity.externalState !== 'effective') {
        reasons.push(`Entity formation is "${entity.externalState ?? 'intended'}": equity cannot be issued until entity formation is externally effective.`);
    }

    const stockClass = (companyState?.stockClasses ?? []).find(c => c.id === grant.stockClassId);
    if (!stockClass) {
        reasons.push(`Stock class "${grant.stockClassId}" is not authorized in the charter.`);
    } else {
        const remaining = Number(stockClass.authorizedShares ?? 0) - Number(stockClass.issuedShares ?? 0);
        if (Number(grant.quantity ?? 0) <= 0) {
            reasons.push('Grant quantity must be a positive number of shares.');
        } else if (Number(grant.quantity) > remaining) {
            reasons.push(`Authorized shares exceeded for "${stockClass.name ?? stockClass.id}": requested ${grant.quantity}, only ${remaining} remaining.`);
        }
    }

    const resolution = (companyState?.resolutions ?? []).find(r => r.id === grant.boardResolutionId);
    if (!resolution || resolution.status !== 'adopted' || !resolution.minutesSealHash) {
        reasons.push(`Signed, adopted board resolution "${grant.boardResolutionId ?? '(none)'}" with sealed minutes is required before issuing equity.`);
    }

    const isOption = grant.kind === 'option' || grant.kind === 'OPTION_ISO' || grant.kind === 'OPTION_NSO';
    if (isOption) {
        const val = companyState?.valuation409A;
        if (!val || !validDate(val.effectiveDate) || typeof val.fmvCents !== 'number') {
            reasons.push('Option grant requires a current 409A valuation with effectiveDate and fmvCents.');
        } else {
            const ageDays = grant.grantDate ? dayDiff(val.effectiveDate, grant.grantDate) : 0;
            if (ageDays !== null && ageDays > 365) {
                reasons.push(`409A valuation from ${val.effectiveDate} is stale (${ageDays} days old > 365 days).`);
            }
            if (typeof grant.exercisePriceCents !== 'number' || grant.exercisePriceCents < val.fmvCents) {
                reasons.push(`Option exercise price (${grant.exercisePriceCents ?? 'unset'}c) is below 409A FMV (${val.fmvCents}c).`);
            }
        }
    } else if (!grant.exemption && !grant.valuation409ARef) {
        reasons.push('Equity issuance requires securities exemption metadata (e.g., rule701, regD_506b, founder_purchase) or valuation reference.');
    }

    if (reasons.length > 0) {
        return { ok: false, code: 'EQUITY_PREREQUISITE_FAILED', reasons, issuance: null };
    }

    return {
        ok: true,
        code: 'AUTHORIZED_FOR_EXECUTION',
        reasons: [],
        issuance: {
            id: grant.id ?? `iss-${grant.stakeholderId}-${grant.stockClassId}`,
            stakeholderId: grant.stakeholderId,
            stockClassId: grant.stockClassId,
            kind: grant.kind ?? 'stock',
            quantity: Number(grant.quantity),
            pricePerShareCents: grant.pricePerShareCents ?? grant.exercisePriceCents ?? 0,
            boardResolutionId: grant.boardResolutionId,
            exemption: grant.exemption ?? null,
            grantDate: grant.grantDate ?? null,
            externalState: 'authorized',
        },
    };
}

// ── DOMAIN 3: EMPLOYMENT LIFECYCLE, ONBOARDING, PAYROLL & COMPLIANCE ────────────────────────────────────────────

export const EMPLOYMENT_STATES = Object.freeze([
    'requisition',
    'candidate',
    'offer_extended',
    'offer_accepted',
    'onboarding',
    'active',
    'review_cycle',
    'leave',
    'offboarding',
    'separated',
]);

export const EMPLOYMENT_TRANSITIONS = Object.freeze({
    requisition: Object.freeze(['candidate']),
    candidate: Object.freeze(['offer_extended']),
    offer_extended: Object.freeze(['offer_accepted', 'candidate']),
    offer_accepted: Object.freeze(['onboarding']),
    onboarding: Object.freeze(['active']),
    active: Object.freeze(['review_cycle', 'leave', 'offboarding']),
    review_cycle: Object.freeze(['active', 'offboarding']),
    leave: Object.freeze(['active', 'offboarding']),
    offboarding: Object.freeze(['separated']),
    separated: Object.freeze([]),
});

export const REQUIRED_ONBOARDING_ITEMS = Object.freeze([
    'i9_verified',
    'w4_submitted',
    'direct_deposit_enrolled',
    'handbook_consent',
    'ip_assignment_signed',
]);

export const REQUIRED_OFFBOARDING_ITEMS = Object.freeze([
    'final_pay_scheduled',
    'cobra_notice_sent',
    'access_revoked',
    'ip_reaffirmation_signed',
]);

export function evaluateOnboardingCompliance(record) {
    const checklist = record?.onboarding ?? {};
    const missing = REQUIRED_ONBOARDING_ITEMS.filter(k => !checklist[k]);
    return { complete: missing.length === 0, missing, completedCount: REQUIRED_ONBOARDING_ITEMS.length - missing.length, total: REQUIRED_ONBOARDING_ITEMS.length };
}

export function evaluateOffboardingCompliance(record) {
    const checklist = record?.offboarding ?? {};
    const missing = REQUIRED_OFFBOARDING_ITEMS.filter(k => !checklist[k]);
    return { complete: missing.length === 0, missing, completedCount: REQUIRED_OFFBOARDING_ITEMS.length - missing.length, total: REQUIRED_OFFBOARDING_ITEMS.length };
}

/** Advance an employment lifecycle record with privacy scrubbing and statutory onboarding/offboarding guards. */
export function advanceEmploymentState(record, nextState, context = {}) {
    const pii = privacyProblems({ record, context });
    if (pii.length > 0) {
        return { ok: false, code: 'PRIVACY_VIOLATION', reason: pii.join(' ') };
    }
    const current = record?.state ?? 'requisition';
    const allowed = EMPLOYMENT_TRANSITIONS[current] ?? [];
    if (!allowed.includes(nextState)) {
        return { ok: false, code: 'ILLEGAL_EMPLOYMENT_TRANSITION', reason: `Cannot transition employment record from "${current}" to "${nextState}".` };
    }
    if (nextState === 'active' && current === 'onboarding') {
        const ob = evaluateOnboardingCompliance(record);
        if (!ob.complete) {
            return {
                ok: false,
                code: 'ONBOARDING_INCOMPLETE',
                reason: `Cannot activate employee before completing mandatory onboarding compliance: ${ob.missing.join(', ')}.`,
                missing: ob.missing,
            };
        }
    }
    if (nextState === 'separated' && current === 'offboarding') {
        const off = evaluateOffboardingCompliance(record);
        if (!off.complete) {
            return {
                ok: false,
                code: 'OFFBOARDING_INCOMPLETE',
                reason: `Cannot finalize separation before completing mandatory offboarding controls: ${off.missing.join(', ')}.`,
                missing: off.missing,
            };
        }
    }
    return {
        ok: true,
        record: {
            ...record,
            state: nextState,
            history: [...(record.history ?? []), { from: current, to: nextState, actor: context.actor ?? null, at: context.timestamp ?? null }],
        },
    };
}

/**
 * Deterministic payroll run validator: checks active status, onboarding/tax withholding completeness,
 * PII/privacy rules, gross-to-net + employer FICA/FUTA/SUTA calculation, and human approval gate.
 * Explicitly declares `integrationStatus: 'simulated'` for disbursement.
 */
export function validatePayrollRun(run, employees = [], options = {}) {
    const pii = privacyProblems({ run, employees });
    if (pii.length > 0) {
        return { ok: false, code: 'PRIVACY_VIOLATION', errors: pii, integrationStatus: 'simulated' };
    }
    const errors = [];
    const warnings = [];
    const lines = [];

    const sutaRate = options.sutaRate ?? 0.027;
    const futaRate = options.futaRate ?? 0.006;
    const ssRate = 0.062;
    const medicareRate = 0.0145;
    const ssWageBaseCents = 17610000; // $176,100
    const futaWageBaseCents = 700000; // $7,000

    let totalGrossCents = 0;
    let totalNetCents = 0;
    let totalEmployeeTaxesCents = 0;
    let totalEmployerTaxesCents = 0;
    let totalBenefitDeductionsCents = 0;

    const empMap = new Map(employees.map(e => [e.id, e]));
    for (const item of run.entries ?? []) {
        const emp = empMap.get(item.employeeId);
        if (!emp) {
            errors.push(`Unknown employee "${item.employeeId}" in payroll run.`);
            continue;
        }
        if (!['active', 'review_cycle', 'leave'].includes(emp.state)) {
            errors.push(`Employee "${emp.name ?? emp.id}" is in state "${emp.state}" and ineligible for regular payroll.`);
            continue;
        }
        const ob = evaluateOnboardingCompliance(emp);
        if (!ob.complete) {
            errors.push(`Employee "${emp.name ?? emp.id}" missing required tax/onboarding items: ${ob.missing.join(', ')}.`);
            continue;
        }
        const grossCents = roundCents(item.grossCents);
        if (grossCents <= 0) {
            errors.push(`Employee "${emp.name ?? emp.id}" has non-positive gross pay (${grossCents}).`);
            continue;
        }
        const ytdPrior = roundCents(item.ytdGrossPriorCents ?? 0);
        const ssTaxable = Math.max(0, Math.min(grossCents, ssWageBaseCents - ytdPrior));
        const futaTaxable = Math.max(0, Math.min(grossCents, futaWageBaseCents - ytdPrior));

        const fedWithholding = roundCents(grossCents * (item.federalWithholdingRate ?? 0.15));
        const stateWithholding = roundCents(grossCents * (item.stateWithholdingRate ?? 0.04));
        const empSS = roundCents(ssTaxable * ssRate);
        const empMedicare = roundCents(grossCents * medicareRate);
        const benefitDeductions = roundCents(item.benefitDeductionsCents ?? 0);
        const employeeTaxes = fedWithholding + stateWithholding + empSS + empMedicare;
        const netCents = grossCents - employeeTaxes - benefitDeductions;
        if (netCents < 0) {
            errors.push(`Employee "${emp.name ?? emp.id}" net pay is negative (${netCents}c).`);
            continue;
        }

        const erSS = roundCents(ssTaxable * ssRate);
        const erMedicare = roundCents(grossCents * medicareRate);
        const erFuta = roundCents(futaTaxable * futaRate);
        const erSuta = roundCents(futaTaxable * sutaRate);
        const employerTaxes = erSS + erMedicare + erFuta + erSuta;

        totalGrossCents += grossCents;
        totalNetCents += netCents;
        totalEmployeeTaxesCents += employeeTaxes;
        totalEmployerTaxesCents += employerTaxes;
        totalBenefitDeductionsCents += benefitDeductions;

        lines.push({
            employeeId: emp.id,
            name: emp.name ?? emp.id,
            grossCents,
            federalWithholdingCents: fedWithholding,
            stateWithholdingCents: stateWithholding,
            employeeFicaCents: empSS + empMedicare,
            benefitDeductionsCents: benefitDeductions,
            netCents,
            employerFicaCents: erSS + erMedicare,
            employerFutaCents: erFuta,
            employerSutaCents: erSuta,
            employerTotalTaxesCents: employerTaxes,
        });
    }

    const humanApproved = Boolean(options.humanApproval?.approved && String(options.humanApproval?.approver ?? '').startsWith('person:'));
    if (!humanApproved) {
        warnings.push('Human officer sign-off is required before payroll release (disbursement remains simulated until integrated with a live payroll rail).');
    }

    return {
        ok: errors.length === 0,
        readyForRelease: errors.length === 0 && humanApproved,
        requiresHumanSignOff: !humanApproved,
        integrationStatus: 'simulated',
        externalState: errors.length === 0 ? (humanApproved ? 'authorized' : 'prepared') : 'intended',
        payDate: run.payDate ?? null,
        totals: {
            grossCents: totalGrossCents,
            netCents: totalNetCents,
            employeeTaxesCents: totalEmployeeTaxesCents,
            employerTaxesCents: totalEmployerTaxesCents,
            benefitDeductionsCents: totalBenefitDeductionsCents,
            totalCashOutlayCents: totalGrossCents + totalEmployerTaxesCents,
        },
        lines,
        errors,
        warnings,
    };
}

// ── DOMAIN 4: INSTITUTIONAL CASE MANAGEMENT ─────────────────────────────────────────────────────────────────────

export const CASE_STATES = Object.freeze([
    'intake',
    'drafted',
    'submitted',
    'acknowledged',
    'under_review',
    'info_requested',
    'decision_issued',
    'appeal_window',
    'appealed',
    'resolved',
    'closed',
]);

export const CASE_TRANSITIONS = Object.freeze({
    intake: Object.freeze(['drafted', 'closed']),
    drafted: Object.freeze(['submitted', 'intake', 'closed']),
    submitted: Object.freeze(['acknowledged', 'under_review', 'closed']),
    acknowledged: Object.freeze(['under_review', 'info_requested', 'decision_issued']),
    under_review: Object.freeze(['info_requested', 'decision_issued', 'resolved']),
    info_requested: Object.freeze(['under_review', 'decision_issued']),
    decision_issued: Object.freeze(['appeal_window', 'resolved', 'closed']),
    appeal_window: Object.freeze(['appealed', 'resolved', 'closed']),
    appealed: Object.freeze(['acknowledged', 'under_review', 'decision_issued', 'resolved']),
    resolved: Object.freeze(['closed']),
    closed: Object.freeze([]),
});

export function createCase({
    id,
    title,
    authority,
    docketId = null,
    jurisdiction = 'US',
    openedOn = null,
    deadlines = [],
    correspondence = [],
    exhibits = [],
    obligations = [],
}) {
    if (!id || !title || !authority) {
        throw new Error('createCase requires id, title, and authority.');
    }
    return {
        id,
        title,
        authority,
        docketId,
        jurisdiction,
        openedOn,
        state: 'intake',
        externalState: 'intended',
        appealDeadline: null,
        deadlines: [...deadlines],
        correspondence: [...correspondence],
        exhibits: [...exhibits],
        obligations: [...obligations],
        history: [],
    };
}

export function advanceCaseState(caseRecord, nextState, options = {}) {
    const current = caseRecord?.state ?? 'intake';
    const allowed = CASE_TRANSITIONS[current] ?? [];
    if (!allowed.includes(nextState)) {
        return { ok: false, code: 'ILLEGAL_CASE_TRANSITION', reason: `Cannot transition case "${caseRecord?.id}" from "${current}" to "${nextState}".` };
    }
    if (nextState === 'acknowledged' && !options.docketId && !caseRecord.docketId) {
        return { ok: false, code: 'MISSING_DOCKET_ID', reason: 'Acknowledged cases must record an external agency/court docketId.' };
    }
    if (nextState === 'decision_issued' && !options.decisionSummary && !options.evidence) {
        return { ok: false, code: 'MISSING_DECISION_RECORD', reason: 'Decision issued state requires decisionSummary or external decision evidence.' };
    }

    let appealDeadline = caseRecord.appealDeadline ?? null;
    if (nextState === 'appeal_window') {
        const baseDate = options.decisionDate ?? options.asOf ?? caseRecord.openedOn;
        const windowDays = options.appealWindowDays ?? 30;
        if (validDate(baseDate)) {
            appealDeadline = options.businessDays ? addBusinessDays(baseDate, windowDays) : addDays(baseDate, windowDays);
        }
    }

    const externalMap = {
        intake: 'intended',
        drafted: 'prepared',
        submitted: 'submitted',
        acknowledged: 'acknowledged',
        under_review: 'acknowledged',
        info_requested: 'acknowledged',
        decision_issued: 'accepted',
        appeal_window: 'disputed',
        appealed: 'submitted',
        resolved: 'effective',
        closed: 'effective',
    };

    const nextDeadlines = [...(caseRecord.deadlines ?? [])];
    if (nextState === 'appeal_window' && appealDeadline) {
        nextDeadlines.push({ id: `${caseRecord.id}-appeal-deadline`, label: 'Statutory appeal deadline', dueOn: appealDeadline, statutory: true });
    }

    return {
        ok: true,
        caseRecord: {
            ...caseRecord,
            state: nextState,
            docketId: options.docketId ?? caseRecord.docketId ?? null,
            externalState: externalMap[nextState] ?? caseRecord.externalState,
            appealDeadline,
            deadlines: nextDeadlines,
            history: [...(caseRecord.history ?? []), {
                from: current,
                to: nextState,
                actor: options.actor ?? null,
                reason: options.reason ?? options.decisionSummary ?? null,
                evidence: options.evidence ?? null,
                at: options.timestamp ?? null,
            }],
        },
    };
}

export function addCaseCorrespondence(caseRecord, { channel = 'email', direction = 'outbound', ref, subject, sentAt = null, summary = '' }) {
    if (!ref || !subject) throw new Error('Case correspondence requires ref and subject.');
    return {
        ...caseRecord,
        correspondence: [...(caseRecord.correspondence ?? []), { channel, direction, ref, subject, sentAt, summary }],
    };
}

export async function attachCaseExhibit(caseRecord, { exhibitId, label, custodyChain }) {
    if (!exhibitId || !label || !custodyChain) {
        return { ok: false, code: 'INVALID_EXHIBIT', reason: 'Exhibit requires exhibitId, label, and custodyChain.' };
    }
    const verification = await verifyCustodyChain(custodyChain);
    if (!verification.valid) {
        return { ok: false, code: 'TAMPERED_EXHIBIT', reason: `Exhibit "${exhibitId}" failed custody verification: ${verification.errors.join(' ')}` };
    }
    return {
        ok: true,
        caseRecord: {
            ...caseRecord,
            exhibits: [...(caseRecord.exhibits ?? []), {
                exhibitId,
                label,
                documentId: custodyChain.id,
                headHash: verification.headHash,
                sealedDigest: verification.sealedDigest,
                verified: true,
            }],
        },
    };
}

export function evaluateCaseDeadlines(caseRecord, { asOf } = {}) {
    const out = [];
    for (const d of caseRecord?.deadlines ?? []) {
        const remainingDays = (validDate(asOf) && validDate(d.dueOn)) ? dayDiff(asOf, d.dueOn) : null;
        let status = 'upcoming';
        if (d.completed) status = 'completed';
        else if (remainingDays !== null && remainingDays < 0) status = 'overdue';
        else if (remainingDays !== null && remainingDays <= 7) status = 'urgent';
        out.push({ ...d, remainingDays, status });
    }
    return {
        caseId: caseRecord?.id,
        deadlines: out,
        overdueCount: out.filter(x => x.status === 'overdue').length,
        urgentCount: out.filter(x => x.status === 'urgent').length,
    };
}

/** Prepare a formal appeal, strictly refusing filing past the statutory deadline unless a good-cause waiver is documented. */
export function prepareAppeal(caseRecord, { asOf, grounds, appellantPrincipal = 'person:owner', goodCauseWaiver = null }) {
    if (!['decision_issued', 'appeal_window'].includes(caseRecord?.state)) {
        return { ok: false, code: 'APPEAL_NOT_ELIGIBLE', reason: `Case "${caseRecord?.id}" is in state "${caseRecord?.state}" and not open for appeal.` };
    }
    if (!grounds || String(grounds).trim().length < 10) {
        return { ok: false, code: 'MISSING_APPEAL_GROUNDS', reason: 'Formal appeal requires documented substantive or procedural grounds.' };
    }
    const pastDeadline = Boolean(validDate(asOf) && validDate(caseRecord.appealDeadline) && asOf > caseRecord.appealDeadline);
    if (pastDeadline && !goodCauseWaiver?.reason) {
        return {
            ok: false,
            code: 'APPEAL_DEADLINE_EXPIRED',
            reason: `Statutory appeal deadline (${caseRecord.appealDeadline}) passed as of ${asOf}; refusing appeal without a documented good-cause waiver.`,
        };
    }
    return {
        ok: true,
        requiresHumanSignOff: true,
        externalState: 'prepared',
        appealPacket: {
            caseId: caseRecord.id,
            docketId: caseRecord.docketId,
            authority: caseRecord.authority,
            appellantPrincipal,
            grounds,
            lateWithGoodCauseWaiver: pastDeadline,
            goodCauseWaiver: pastDeadline ? goodCauseWaiver : null,
            exhibitCount: (caseRecord.exhibits ?? []).length,
            preparedOn: asOf ?? null,
        },
    };
}

// ── DOMAIN 5: FINANCIAL OPERATIONS, RECONCILIATION, BUDGETING, INVOICING & TAXATION ─────────────────────────────

/** Deterministic bank-statement-to-ledger reconciliation with timing-difference diagnostics. */
export function reconcileLedgerToStatement(journalEntries = [], bankTransactions = [], { dateToleranceDays = 3 } = {}) {
    const usedBank = new Set();
    const matched = [];
    const timingDifferences = [];
    const unmatchedLedger = [];

    for (const entry of journalEntries) {
        const entryCents = roundCents(entry.amountCents);
        let matchIdx = -1;
        let bestDelta = Infinity;

        for (let i = 0; i < bankTransactions.length; i++) {
            if (usedBank.has(i)) continue;
            const tx = bankTransactions[i];
            if (roundCents(tx.amountCents) !== entryCents) continue;
            const delta = (validDate(entry.date) && validDate(tx.date)) ? Math.abs(dayDiff(entry.date, tx.date)) : 0;
            if (delta <= dateToleranceDays && delta < bestDelta) {
                bestDelta = delta;
                matchIdx = i;
            }
        }

        if (matchIdx >= 0) {
            usedBank.add(matchIdx);
            const tx = bankTransactions[matchIdx];
            matched.push({ ledgerId: entry.id, bankId: tx.id, amountCents: entryCents, dateDeltaDays: bestDelta });
            if (bestDelta > 0) {
                timingDifferences.push({ ledgerId: entry.id, bankId: tx.id, amountCents: entryCents, ledgerDate: entry.date, bankDate: tx.date, dateDeltaDays: bestDelta });
            }
        } else {
            unmatchedLedger.push(entry);
        }
    }

    const unmatchedBank = bankTransactions.filter((_, i) => !usedBank.has(i));
    const ledgerTotalCents = journalEntries.reduce((s, e) => s + roundCents(e.amountCents), 0);
    const bankTotalCents = bankTransactions.reduce((s, t) => s + roundCents(t.amountCents), 0);
    const varianceCents = ledgerTotalCents - bankTotalCents;

    return {
        reconciled: unmatchedLedger.length === 0 && unmatchedBank.length === 0 && varianceCents === 0,
        matched,
        timingDifferences,
        unmatchedLedger,
        unmatchedBank,
        ledgerTotalCents,
        bankTotalCents,
        varianceCents,
    };
}

/** Evaluate budget vs actuals across departments/categories with burn summary and alert thresholds. */
export function evaluateBudgetVariance(budgetLines = [], actuals = [], { warningThresholdPct = 10, criticalThresholdPct = 20 } = {}) {
    const actualByKey = new Map();
    for (const a of actuals) {
        const key = `${a.department ?? 'general'}:${a.category}`;
        actualByKey.set(key, (actualByKey.get(key) ?? 0) + roundCents(a.amountCents));
    }

    let totalBudgetCents = 0;
    let totalActualCents = 0;
    const rows = [];

    for (const line of budgetLines) {
        const key = `${line.department ?? 'general'}:${line.category}`;
        const budgetCents = roundCents(line.budgetCents);
        const actualCents = actualByKey.get(key) ?? 0;
        const varianceCents = actualCents - budgetCents;
        const variancePct = budgetCents > 0 ? Math.round((varianceCents / budgetCents) * 1000) / 10 : (actualCents > 0 ? 100 : 0);
        let alert = 'ok';
        if (variancePct >= criticalThresholdPct) alert = 'critical';
        else if (variancePct >= warningThresholdPct) alert = 'warning';

        totalBudgetCents += budgetCents;
        totalActualCents += actualCents;
        rows.push({
            department: line.department ?? 'general',
            category: line.category,
            budgetCents,
            actualCents,
            varianceCents,
            variancePct,
            alert,
        });
    }

    const totalVarianceCents = totalActualCents - totalBudgetCents;
    return {
        totalBudgetCents,
        totalActualCents,
        totalVarianceCents,
        totalVariancePct: totalBudgetCents > 0 ? Math.round((totalVarianceCents / totalBudgetCents) * 1000) / 10 : 0,
        alerts: rows.filter(r => r.alert !== 'ok'),
        rows,
    };
}

export const INVOICE_STATES = Object.freeze(['draft', 'issued', 'partial', 'paid', 'overdue', 'collections', 'void']);

const INVOICE_TRANSITIONS = Object.freeze({
    draft: Object.freeze(['issued', 'void']),
    issued: Object.freeze(['partial', 'paid', 'overdue', 'void']),
    partial: Object.freeze(['paid', 'overdue', 'collections']),
    overdue: Object.freeze(['partial', 'paid', 'collections', 'void']),
    collections: Object.freeze(['partial', 'paid', 'void']),
    paid: Object.freeze([]),
    void: Object.freeze([]),
});

export function advanceInvoiceState(invoice, nextState, { amountPaidCents = 0, paymentRef = null } = {}) {
    const current = invoice?.state ?? 'draft';
    if (!(INVOICE_TRANSITIONS[current] ?? []).includes(nextState)) {
        return { ok: false, code: 'ILLEGAL_INVOICE_TRANSITION', reason: `Cannot move invoice "${invoice?.id}" from "${current}" to "${nextState}".` };
    }
    const newPaid = roundCents(invoice.paidCents ?? 0) + roundCents(amountPaidCents);
    const total = roundCents(invoice.totalCents ?? 0);
    if (nextState === 'paid' && (newPaid < total || !paymentRef)) {
        return { ok: false, code: 'UNSETTLED_INVOICE', reason: 'Invoice cannot be marked "paid" without full settled amount and external paymentRef.' };
    }
    return {
        ok: true,
        invoice: {
            ...invoice,
            state: nextState,
            paidCents: newPaid,
            externalState: nextState === 'paid' ? 'effective' : (nextState === 'issued' ? 'submitted' : invoice.externalState ?? 'prepared'),
            paymentRefs: paymentRef ? [...(invoice.paymentRefs ?? []), paymentRef] : (invoice.paymentRefs ?? []),
        },
    };
}

export function buildTaxObligationCalendar({
    year,
    jurisdiction = 'US-DE',
    entityForm = 'c-corp',
    hasEmployees = false,
    hasContractors = false,
    nexusStates = [],
    asOf = null,
}) {
    const y = Number(year);
    const obligations = [];
    if (String(jurisdiction).startsWith('US-DE') && entityForm === 'c-corp') {
        obligations.push({ id: `de-franchise-${y}`, authority: 'Delaware Division of Corporations', form: 'DE Annual Report & Franchise Tax', dueOn: `${y}-03-01` });
    }
    obligations.push({ id: `fed-corp-return-${y}`, authority: 'IRS', form: entityForm === 'c-corp' ? 'Form 1120' : 'Form 1065/1120-S', dueOn: entityForm === 'c-corp' ? `${y}-04-15` : `${y}-03-15` });
    for (const [q, dueOn] of [['Q1', `${y}-04-15`], ['Q2', `${y}-06-15`], ['Q3', `${y}-09-15`], ['Q4', `${y}-12-15`]]) {
        obligations.push({ id: `fed-est-${q}-${y}`, authority: 'IRS', form: `Estimated Corporate Tax ${q}`, dueOn });
    }
    if (hasEmployees) {
        obligations.push({ id: `w2-filing-${y}`, authority: 'SSA / IRS', form: 'Form W-2 / W-3', dueOn: `${y}-01-31` });
        for (const [q, dueOn] of [['Q1', `${y}-04-30`], ['Q2', `${y}-07-31`], ['Q3', `${y}-10-31`], ['Q4', `${y + 1}-01-31`]]) {
            obligations.push({ id: `irs-941-${q}-${y}`, authority: 'IRS', form: `Form 941 Quarterly Payroll ${q}`, dueOn });
        }
    }
    if (hasContractors) {
        obligations.push({ id: `1099-nec-${y}`, authority: 'IRS', form: 'Form 1099-NEC', dueOn: `${y}-01-31` });
    }
    for (const st of nexusStates) {
        obligations.push({ id: `sales-tax-${st}-${y}`, authority: `${st} Revenue`, form: `${st} Sales/VAT Nexus Return`, dueOn: `${y}-04-20` });
    }
    return obligations.map(o => {
        const days = validDate(asOf) ? dayDiff(asOf, o.dueOn) : null;
        return {
            ...o,
            remainingDays: days,
            status: days === null ? 'scheduled' : (days < 0 ? 'overdue' : (days <= 30 ? 'due_soon' : 'scheduled')),
        };
    });
}

// ── DOMAIN 6: STAKEHOLDER, CUSTOMER, VENDOR & PARTNER RELATIONSHIP MANAGEMENT ─────────────────────────────────────

export const STAKEHOLDER_ROLES = Object.freeze(['customer', 'vendor', 'partner', 'investor', 'regulator', 'counsel', 'auditor']);

export function evaluateStakeholderReadiness(stakeholder, { asOf = null } = {}) {
    const issues = [];
    if (!stakeholder?.legalName) issues.push('Missing legal entity name.');
    if (!STAKEHOLDER_ROLES.includes(stakeholder?.role)) issues.push(`Invalid stakeholder role "${stakeholder?.role}".`);
    if (stakeholder?.sanctionsStatus === 'flagged') issues.push('Sanctions/OFAC screening flagged — counterparty blocked.');
    else if (stakeholder?.sanctionsStatus !== 'cleared') issues.push('Sanctions/OFAC screening not cleared.');
    if (['vendor', 'partner', 'contractor'].includes(stakeholder?.role) && !stakeholder?.w9OnFile) {
        issues.push('W-9 / W-8BEN-E tax form missing on file.');
    }
    if (['customer', 'investor', 'vendor', 'partner'].includes(stakeholder?.role) && stakeholder?.kycStatus !== 'verified') {
        issues.push(`KYC/KYB status is "${stakeholder?.kycStatus ?? 'unverified'}".`);
    }
    const expiredSla = (stakeholder?.contracts ?? []).some(c => validDate(asOf) && validDate(c.expiresOn) && c.expiresOn < asOf);
    if (expiredSla) issues.push('One or more linked contracts/SLAs are expired.');

    let riskTier = 'low';
    if (stakeholder?.sanctionsStatus === 'flagged') riskTier = 'blocked';
    else if (issues.length >= 3) riskTier = 'high';
    else if (issues.length >= 1) riskTier = 'medium';

    return {
        id: stakeholder?.id,
        legalName: stakeholder?.legalName ?? stakeholder?.name ?? '',
        role: stakeholder?.role ?? 'unknown',
        ready: issues.length === 0,
        riskTier,
        issues,
        activeContracts: (stakeholder?.contracts ?? []).length,
        communicationCount: (stakeholder?.communications ?? []).length,
    };
}

export function summarizeStakeholders(stakeholders = [], options = {}) {
    const evaluated = stakeholders.map(s => evaluateStakeholderReadiness(s, options));
    const byRole = {};
    for (const s of evaluated) byRole[s.role] = (byRole[s.role] ?? 0) + 1;
    return {
        total: evaluated.length,
        readyCount: evaluated.filter(s => s.ready).length,
        blockedCount: evaluated.filter(s => s.riskTier === 'blocked').length,
        highRiskCount: evaluated.filter(s => s.riskTier === 'high').length,
        byRole,
        stakeholders: evaluated,
    };
}

// ── DOMAIN 7: PROCUREMENT, INVENTORY, ASSETS, LOGISTICS & FULFILLMENT ───────────────────────────────────────────

export const PROCUREMENT_CYCLE_STATES = Object.freeze([
    'requisition',
    'budget_checked',
    'vendor_qualified',
    'po_issued',
    'received',
    'three_way_matched',
    'capitalized',
    'dispatched',
    'closed',
    'disputed',
]);

/** Deterministic 3-way match comparing Purchase Order, Receiving Report, and Supplier Invoice. */
export function performThreeWayMatch({ purchaseOrder, receipt, invoice, priceTolerancePct = 2, qtyTolerance = 0 }) {
    const discrepancies = [];
    const poLines = new Map((purchaseOrder?.lines ?? []).map(l => [l.sku, l]));
    const recLines = new Map((receipt?.lines ?? []).map(l => [l.sku, l]));
    const invLines = new Map((invoice?.lines ?? []).map(l => [l.sku, l]));
    const allSkus = new Set([...poLines.keys(), ...recLines.keys(), ...invLines.keys()]);

    let poTotalCents = 0;
    let receiptTotalCents = 0;
    let invoiceTotalCents = 0;

    for (const sku of allSkus) {
        const po = poLines.get(sku);
        const rec = recLines.get(sku);
        const inv = invLines.get(sku);

        if (!po) {
            discrepancies.push({ sku, kind: 'unordered_item', detail: `SKU "${sku}" appears on receipt/invoice without a Purchase Order line.` });
            if (inv) invoiceTotalCents += roundCents(inv.qty * inv.unitCents);
            continue;
        }
        poTotalCents += roundCents(po.qty * po.unitCents);

        const recQty = rec ? Number(rec.qty) : 0;
        const invQty = inv ? Number(inv.qty) : 0;
        receiptTotalCents += roundCents(recQty * po.unitCents);
        if (inv) invoiceTotalCents += roundCents(invQty * inv.unitCents);

        if (Math.abs(recQty - po.qty) > qtyTolerance) {
            discrepancies.push({ sku, kind: 'quantity_receipt_mismatch', detail: `SKU "${sku}": PO qty ${po.qty} != received qty ${recQty}.` });
        }
        if (Math.abs(invQty - recQty) > qtyTolerance) {
            discrepancies.push({ sku, kind: 'quantity_invoice_mismatch', detail: `SKU "${sku}": invoiced qty ${invQty} != received qty ${recQty}.` });
        }
        if (inv && po.unitCents > 0) {
            const pctDiff = Math.abs(inv.unitCents - po.unitCents) / po.unitCents * 100;
            if (pctDiff > priceTolerancePct) {
                discrepancies.push({
                    sku,
                    kind: 'unit_price_variance',
                    detail: `SKU "${sku}": invoice unit price ${inv.unitCents}c exceeds PO ${po.unitCents}c by ${pctDiff.toFixed(1)}% (tolerance ${priceTolerancePct}%).`,
                });
            }
        }
    }

    const matched = discrepancies.length === 0;
    return {
        matched,
        status: matched ? 'three_way_matched' : 'disputed',
        discrepancies,
        poTotalCents,
        receiptTotalCents,
        invoiceTotalCents,
        varianceCents: invoiceTotalCents - poTotalCents,
    };
}

/** Route a 3-way matched procurement record to fixed-asset capitalization or inventory/fulfillment dispatch. */
export function capitalizeOrDispatch(record, {
    disposition = 'auto',
    assetTag = null,
    custodian = null,
    trackingRef = null,
    capitalizationThresholdCents = 250000,
} = {}) {
    if (record?.state !== 'three_way_matched') {
        return { ok: false, code: 'THREE_WAY_MATCH_REQUIRED', reason: 'Procurement order must pass 3-way match before capitalization or dispatch.' };
    }
    const mode = disposition === 'auto'
        ? (roundCents(record.totalCents) >= capitalizationThresholdCents ? 'fixed_asset' : 'fulfillment')
        : disposition;

    if (mode === 'fixed_asset') {
        if (!assetTag || !custodian) {
            return { ok: false, code: 'MISSING_ASSET_CUSTODY', reason: 'Fixed-asset capitalization requires assetTag and custodian assignment.' };
        }
        return {
            ok: true,
            state: 'capitalized',
            assetRecord: { assetTag, custodian, costBasisCents: roundCents(record.totalCents), procurementId: record.id },
        };
    }
    if (!trackingRef) {
        return { ok: false, code: 'MISSING_TRACKING_REF', reason: 'Fulfillment dispatch requires a shipment/inventory trackingRef.' };
    }
    return {
        ok: true,
        state: 'dispatched',
        shipmentRecord: { trackingRef, procurementId: record.id },
    };
}

// ── DOMAIN 8: REGULATORY FILINGS, LICENSING, ACCREDITATION & INSURANCE ──────────────────────────────────────────

export function evaluateComplianceObligations({ licenses = [], accreditations = [], filings = [], insurancePolicies = [], asOf = null } = {}) {
    const classify = (items, category) => items.map(item => {
        const exp = item.expiresOn ?? item.dueOn ?? null;
        const leadDays = item.renewalLeadDays ?? 45;
        const days = (validDate(asOf) && validDate(exp)) ? dayDiff(asOf, exp) : null;
        let status = 'active';
        if (item.externalState === 'revoked') status = 'revoked';
        else if (!item.evidence) status = 'missing_evidence';
        else if (days !== null && days < 0) status = 'expired';
        else if (days !== null && days <= leadDays) status = 'renewal_due';
        return { ...item, category, remainingDays: days, status };
    });

    const all = [
        ...classify(licenses, 'license'),
        ...classify(accreditations, 'accreditation'),
        ...classify(filings, 'filing'),
        ...classify(insurancePolicies, 'insurance'),
    ];
    return {
        items: all,
        activeCount: all.filter(i => i.status === 'active').length,
        renewalDueCount: all.filter(i => i.status === 'renewal_due').length,
        expiredCount: all.filter(i => i.status === 'expired' || i.status === 'revoked').length,
        missingEvidenceCount: all.filter(i => i.status === 'missing_evidence').length,
    };
}

export function detectCoverageGaps(insurancePolicies = [], requiredPolicies = [], { asOf = null } = {}) {
    const gaps = [];
    for (const req of requiredPolicies) {
        const kind = typeof req === 'string' ? req : req.kind;
        const minLimitCents = typeof req === 'object' ? roundCents(req.minLimitCents ?? 0) : 0;
        const match = insurancePolicies.find(p => p.kind === kind && p.externalState !== 'revoked');
        if (!match) {
            gaps.push({ kind, reason: `Required insurance policy "${kind}" is missing.`, severity: 'blocking' });
            continue;
        }
        if (validDate(asOf) && validDate(match.expiresOn) && match.expiresOn < asOf) {
            gaps.push({ kind, reason: `Insurance policy "${kind}" expired on ${match.expiresOn}.`, severity: 'blocking' });
            continue;
        }
        if (minLimitCents > 0 && roundCents(match.limitCents ?? 0) < minLimitCents) {
            gaps.push({ kind, reason: `Policy "${kind}" limit (${match.limitCents}c) is below required minimum (${minLimitCents}c).`, severity: 'warning' });
        }
    }
    return { compliant: gaps.length === 0, gaps, supportedKinds: POLICY_KINDS };
}

/** Detect cross-domain operational blocks triggered by expired licenses, missing insurance, or lapsed entity standing. */
export function checkOperationalBlocks(complianceState = {}, { asOf = null } = {}) {
    const blocks = [];
    const policies = complianceState.insurancePolicies ?? [];
    const licenses = complianceState.licenses ?? [];
    const entityState = complianceState.entityExternalState ?? 'effective';

    const hasActivePolicy = kind => policies.some(
        p => p.kind === kind && p.externalState === 'effective' && (!validDate(asOf) || !validDate(p.expiresOn) || p.expiresOn >= asOf),
    );
    const hasActiveLicense = kind => licenses.some(
        l => l.kind === kind && l.externalState === 'effective' && (!validDate(asOf) || !validDate(l.expiresOn) || l.expiresOn >= asOf),
    );

    if (entityState !== 'effective') {
        blocks.push({ blockedAction: 'issue_equity', domain: 'corporate_governance', reason: `Entity standing is "${entityState}" (not externally effective).` });
    }
    if (complianceState.hasEmployees && !hasActivePolicy('workers-compensation')) {
        blocks.push({ blockedAction: 'hire', domain: 'employment_people', reason: 'Missing or expired Workers-Compensation insurance blocks hiring and payroll operations.' });
        blocks.push({ blockedAction: 'run_payroll', domain: 'employment_people', reason: 'Missing or expired Workers-Compensation insurance blocks payroll release.' });
    }
    if (complianceState.shipsRegulatedGoods && !hasActiveLicense('business_or_export_license')) {
        blocks.push({ blockedAction: 'ship_regulated', domain: 'procurement_logistics', reason: 'Expired or missing business/export license blocks regulated shipments.' });
    }
    if (complianceState.requiresCustomBroker && !hasActiveLicense('cbp_corporate_customs_broker_license')) {
        blocks.push({ blockedAction: 'file_customs_entry', domain: 'procurement_logistics', reason: 'Missing active CBP customs broker license blocks direct ACE entry filing.' });
    }
    return { blocked: blocks.length > 0, blocks };
}

// ── DOMAIN 9: INSTITUTIONAL IDENTITIES, DELEGATED AUTHORITY & HUMAN-IN-THE-LOOP GATES ───────────────────────────

export const INSTITUTIONAL_ACTIONS = Object.freeze([
    'draft',
    'review',
    'submit',
    'sign',
    'disburse',
    'issue_equity',
    'hire',
    'terminate',
    'revoke_access',
    'file_regulatory',
    'file_appeal',
    'bind_insurance',
    'execute_po',
]);

/** Binding institutional acts that an autonomous agent may NEVER execute without explicit human sign-off. */
export const HUMAN_MANDATORY_ACTIONS = Object.freeze([
    'sign',
    'disburse',
    'issue_equity',
    'hire',
    'terminate',
    'file_regulatory',
    'file_appeal',
    'bind_insurance',
]);

const ROLE_DEFAULT_ACTIONS = Object.freeze({
    board: Object.freeze(['draft', 'review', 'sign', 'issue_equity', 'terminate', 'file_regulatory', 'file_appeal', 'bind_insurance']),
    officer: Object.freeze(['draft', 'review', 'submit', 'sign', 'disburse', 'hire', 'terminate', 'revoke_access', 'file_regulatory', 'file_appeal', 'bind_insurance', 'execute_po']),
    cfo: Object.freeze(['draft', 'review', 'submit', 'sign', 'disburse', 'bind_insurance', 'execute_po', 'file_regulatory']),
    counsel: Object.freeze(['draft', 'review', 'submit', 'file_regulatory', 'file_appeal']),
    hr_admin: Object.freeze(['draft', 'review', 'hire', 'revoke_access']),
    ops_agent: Object.freeze(['draft', 'review', 'execute_po']),
});

/**
 * Evaluate whether a principal (`person:<id>` or `agent:<id>`) may execute an institutional action
 * against roles, monetary caps, delegation chains, dual-control thresholds, and mandatory human sign-off rules.
 * Returns a cryptographically auditable `AuthorityDecision` with a SHA-256 `decisionHash`.
 */
export async function evaluateAuthority({
    principal,
    action,
    monetaryAmountCents = 0,
    jurisdiction = 'US',
    roles = [],
    delegations = [],
    policies = {},
    dualControlApprover = null,
    asOf = null,
    timestamp = null,
}) {
    const isAgent = String(principal ?? '').startsWith('agent:');
    const isPerson = String(principal ?? '').startsWith('person:') || String(principal ?? '').startsWith('user:');
    const reasons = [];

    if (!principal || (!isAgent && !isPerson)) {
        reasons.push('Principal must be formatted as person:<id>, user:<id>, or agent:<id>.');
    }
    if (!INSTITUTIONAL_ACTIONS.includes(action)) {
        reasons.push(`Unknown institutional action "${action}".`);
    }

    const monetaryLimitCents = roundCents(policies.monetaryLimitCents ?? 500000); // $5,000 default
    const dualControlThresholdCents = roundCents(policies.dualControlThresholdCents ?? 1000000); // $10,000 default
    const amountCents = roundCents(monetaryAmountCents);

    // Check role grants & active non-expired delegations
    const allowedByRole = roles.some(r => (ROLE_DEFAULT_ACTIONS[r] ?? []).includes(action));
    const activeDelegation = delegations.find(d =>
        d.grantee === principal
        && (d.actions ?? []).includes(action)
        && (!d.jurisdiction || d.jurisdiction === jurisdiction || d.jurisdiction === 'GLOBAL')
        && (!validDate(asOf) || !validDate(d.expiresOn) || d.expiresOn >= asOf)
        && (d.maxAmountCents === undefined || amountCents <= roundCents(d.maxAmountCents)),
    );
    const expiredDelegation = !activeDelegation && delegations.some(
        d => d.grantee === principal && (d.actions ?? []).includes(action) && validDate(asOf) && validDate(d.expiresOn) && d.expiresOn < asOf,
    );

    if (expiredDelegation) {
        reasons.push(`Delegation for "${principal}" on "${action}" expired prior to ${asOf}.`);
    }
    if (!allowedByRole && !activeDelegation) {
        reasons.push(`Principal "${principal}" holds neither a role nor an active delegation covering "${action}" in "${jurisdiction}".`);
    }
    if (amountCents > monetaryLimitCents && !activeDelegation) {
        reasons.push(`Amount ${amountCents}c exceeds single-principal limit (${monetaryLimitCents}c).`);
    }

    const requiresHumanSignOff = isAgent && HUMAN_MANDATORY_ACTIONS.includes(action);
    const requiresDualControl = (amountCents >= dualControlThresholdCents) || ['issue_equity', 'terminate'].includes(action);
    const hasValidDualApprover = Boolean(
        dualControlApprover
        && dualControlApprover !== principal
        && (String(dualControlApprover).startsWith('person:') || String(dualControlApprover).startsWith('user:')),
    );

    let outcome = 'allow';
    if (reasons.length > 0 && !requiresHumanSignOff) {
        outcome = 'deny';
    } else if (requiresHumanSignOff) {
        outcome = 'require_human_signoff';
        reasons.push(`Binding institutional action "${action}" cannot be executed autonomously by an agent; escalating for human officer sign-off.`);
    } else if (requiresDualControl && !hasValidDualApprover) {
        outcome = 'require_dual_control';
        reasons.push(`Action "${action}" (${amountCents}c) requires a second distinct human approver (dual control).`);
    }

    const decisionBody = {
        principal,
        principalKind: isAgent ? 'agent' : (isPerson ? 'person' : 'unknown'),
        action,
        monetaryAmountCents: amountCents,
        jurisdiction,
        outcome,
        allowed: outcome === 'allow',
        requiresHumanSignOff,
        requiresDualControl,
        dualControlApprover: hasValidDualApprover ? dualControlApprover : null,
        delegationId: activeDelegation?.id ?? null,
        reasons,
        asOf,
        timestamp,
    };
    const decisionHash = await sha256Hex(decisionBody);
    return { ...decisionBody, decisionHash };
}

// ── WORKSPACE PARSER & CROSS-DOMAIN COMMAND SNAPSHOT ────────────────────────────────────────────────────────────

export function parseInstitutionalWorkspace(raw) {
    const doc = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {});
    return {
        kind: doc.kind ?? 'institutional-ops',
        organization: {
            id: doc.organization?.id ?? 'org-default',
            name: doc.organization?.name ?? 'Untitled Institution',
            jurisdiction: doc.organization?.jurisdiction ?? 'US-DE',
            entityForm: doc.organization?.entityForm ?? 'c-corp',
            externalState: doc.organization?.externalState ?? 'intended',
            asOf: doc.organization?.asOf ?? '2026-12-01',
        },
        custodyChains: Array.isArray(doc.custodyChains) ? doc.custodyChains : [],
        governance: {
            seats: Array.isArray(doc.governance?.seats) ? doc.governance.seats : [],
            stockClasses: Array.isArray(doc.governance?.stockClasses) ? doc.governance.stockClasses : [],
            resolutions: Array.isArray(doc.governance?.resolutions) ? doc.governance.resolutions : [],
            valuation409A: doc.governance?.valuation409A ?? null,
        },
        employees: Array.isArray(doc.employees) ? doc.employees : [],
        payrollRun: doc.payrollRun ?? { payDate: null, entries: [] },
        cases: Array.isArray(doc.cases) ? doc.cases : [],
        finance: {
            journalEntries: Array.isArray(doc.finance?.journalEntries) ? doc.finance.journalEntries : [],
            bankTransactions: Array.isArray(doc.finance?.bankTransactions) ? doc.finance.bankTransactions : [],
            budgetLines: Array.isArray(doc.finance?.budgetLines) ? doc.finance.budgetLines : [],
            actuals: Array.isArray(doc.finance?.actuals) ? doc.finance.actuals : [],
            invoices: Array.isArray(doc.finance?.invoices) ? doc.finance.invoices : [],
            nexusStates: Array.isArray(doc.finance?.nexusStates) ? doc.finance.nexusStates : [],
        },
        stakeholders: Array.isArray(doc.stakeholders) ? doc.stakeholders : [],
        procurements: Array.isArray(doc.procurements) ? doc.procurements : [],
        compliance: {
            licenses: Array.isArray(doc.compliance?.licenses) ? doc.compliance.licenses : [],
            accreditations: Array.isArray(doc.compliance?.accreditations) ? doc.compliance.accreditations : [],
            filings: Array.isArray(doc.compliance?.filings) ? doc.compliance.filings : [],
            insurancePolicies: Array.isArray(doc.compliance?.insurancePolicies) ? doc.compliance.insurancePolicies : [],
            requiredPolicies: Array.isArray(doc.compliance?.requiredPolicies) ? doc.compliance.requiredPolicies : ['general-liability', 'directors-and-officers'],
            hasEmployees: doc.compliance?.hasEmployees ?? (Array.isArray(doc.employees) && doc.employees.length > 0),
            shipsRegulatedGoods: doc.compliance?.shipsRegulatedGoods ?? false,
        },
        authority: {
            principals: Array.isArray(doc.authority?.principals) ? doc.authority.principals : [],
            delegations: Array.isArray(doc.authority?.delegations) ? doc.authority.delegations : [],
            pendingSignOffs: Array.isArray(doc.authority?.pendingSignOffs) ? doc.authority.pendingSignOffs : [],
            policies: doc.authority?.policies ?? {},
        },
        capabilityState: doc.capabilityState ?? {
            jurisdiction: doc.organization?.jurisdiction ?? 'US-DE',
            capabilities: {},
            credentials: [],
            licenses: [],
            insurancePolicies: [],
            professionals: [],
            infrastructure: [],
            evidence: [],
        },
    };
}

/** Build a unified cross-domain executive & institutional operations snapshot across all 9 domains + Capability Graph. */
export function buildInstitutionalSnapshot(rawDoc, { asOf: overrideAsOf = null } = {}) {
    const doc = parseInstitutionalWorkspace(rawDoc);
    const asOf = overrideAsOf ?? doc.organization.asOf;

    const reconciliation = reconcileLedgerToStatement(doc.finance.journalEntries, doc.finance.bankTransactions);
    const budget = evaluateBudgetVariance(doc.finance.budgetLines, doc.finance.actuals);
    const year = validDate(asOf) ? Number(asOf.slice(0, 4)) : 2026;
    const taxCalendar = buildTaxObligationCalendar({
        year,
        jurisdiction: doc.organization.jurisdiction,
        entityForm: doc.organization.entityForm,
        hasEmployees: doc.compliance.hasEmployees,
        hasContractors: doc.stakeholders.some(s => s.role === 'vendor'),
        nexusStates: doc.finance.nexusStates,
        asOf,
    });

    const payrollCheck = validatePayrollRun(doc.payrollRun, doc.employees, { asOf });
    const stakeholderSummary = summarizeStakeholders(doc.stakeholders, { asOf });
    const complianceSummary = evaluateComplianceObligations({ ...doc.compliance, asOf });
    const coverageGaps = detectCoverageGaps(doc.compliance.insurancePolicies, doc.compliance.requiredPolicies, { asOf });
    const operationalBlocks = checkOperationalBlocks({
        ...doc.compliance,
        entityExternalState: doc.organization.externalState,
    }, { asOf });

    const caseDeadlines = doc.cases.flatMap(c => evaluateCaseDeadlines(c, { asOf }).deadlines.map(d => ({ ...d, caseId: c.id, caseTitle: c.title })));
    const urgentDeadlines = [
        ...caseDeadlines.filter(d => d.status === 'overdue' || d.status === 'urgent'),
        ...taxCalendar.filter(t => t.status === 'overdue' || t.status === 'due_soon').map(t => ({ id: t.id, label: t.form, dueOn: t.dueOn, status: t.status, remainingDays: t.remainingDays, authority: t.authority })),
    ];

    const capabilities = listOrgCapabilities({ ...doc.capabilityState, asOf }, { asOf, jurisdiction: doc.organization.jurisdiction });

    const pendingSignOffs = doc.authority.pendingSignOffs.filter(s => s.status !== 'approved' && s.status !== 'rejected');

    // Compute honest institutional readiness score (0..100) penalizing blockers, gaps, overdue items, and unreconciled variances.
    let score = 100;
    score -= operationalBlocks.blocks.length * 15;
    score -= coverageGaps.gaps.length * 10;
    score -= urgentDeadlines.filter(d => d.status === 'overdue').length * 12;
    score -= complianceSummary.expiredCount * 10;
    if (!reconciliation.reconciled && (doc.finance.journalEntries.length || doc.finance.bankTransactions.length)) score -= 8;
    if (budget.alerts.some(a => a.alert === 'critical')) score -= 6;
    if (stakeholderSummary.blockedCount > 0) score -= 10;
    const healthScore = Math.max(0, Math.min(100, score));

    const integrationCounts = {
        operational: INTEGRATION_BOUNDARIES.filter(b => b.status === 'operational').length,
        adapter_ready: INTEGRATION_BOUNDARIES.filter(b => b.status === 'adapter_ready').length,
        simulated: INTEGRATION_BOUNDARIES.filter(b => b.status === 'simulated').length,
    };

    return {
        asOf,
        organization: doc.organization,
        healthScore,
        domains: INSTITUTIONAL_DOMAINS,
        integrations: INTEGRATION_BOUNDARIES,
        integrationCounts,
        pendingSignOffs,
        urgentDeadlines,
        custodyChains: doc.custodyChains,
        governance: doc.governance,
        employees: doc.employees,
        payrollCheck,
        cases: doc.cases,
        caseDeadlines,
        finance: {
            reconciliation,
            budget,
            invoices: doc.finance.invoices,
            taxCalendar,
        },
        stakeholders: stakeholderSummary,
        procurements: doc.procurements,
        compliance: {
            obligations: complianceSummary,
            coverageGaps,
            operationalBlocks,
        },
        authority: doc.authority,
        capabilities,
    };
}
