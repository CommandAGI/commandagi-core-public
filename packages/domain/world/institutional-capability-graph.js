/**
 * GENERALIZED INSTITUTIONAL CAPABILITY GRAPH & EXTERNAL OUTCOME LIFECYCLE
 * (docs/institutional-operations.md, working/home+org-commandagi/companies/commandagi/strategy/institutional-authority-and-execution.md)
 *
 * Models the structural boundary between internal software state and externally recognized institutional reality:
 * a database saying a company exists does not incorporate a company; recording a payment locally does not settle
 * funds; drafting a filing does not make it legally effective.
 *
 * Pure: no DOM, no network, no wall-clock reads (pass `asOf` / `timestamp` explicitly).
 */

/** Canonical 10-state external recognition lifecycle separating internal drafts from institutional reality. */
export const EXTERNAL_OUTCOME_STATES = Object.freeze([
    'intended',
    'prepared',
    'authorized',
    'submitted',
    'acknowledged',
    'accepted',
    'effective',
    'disputed',
    'expired',
    'revoked',
]);

/** Directed legal/institutional state transitions for an external outcome record. */
export const EXTERNAL_OUTCOME_TRANSITIONS = Object.freeze({
    intended: Object.freeze(['prepared', 'revoked']),
    prepared: Object.freeze(['authorized', 'intended', 'revoked']),
    authorized: Object.freeze(['submitted', 'prepared', 'revoked']),
    submitted: Object.freeze(['acknowledged', 'accepted', 'disputed', 'revoked']),
    acknowledged: Object.freeze(['accepted', 'effective', 'disputed', 'revoked']),
    accepted: Object.freeze(['effective', 'disputed', 'expired', 'revoked']),
    effective: Object.freeze(['disputed', 'expired', 'revoked']),
    disputed: Object.freeze(['acknowledged', 'accepted', 'effective', 'revoked']),
    expired: Object.freeze(['prepared', 'revoked']),
    revoked: Object.freeze([]),
});

/** Eight non-software sources of institutional difficulty that software alone cannot wish away. */
export const DIFFICULTY_SOURCES = Object.freeze({
    legal_authority: Object.freeze({
        id: 'legal_authority',
        label: 'Legal authority and standing',
        description: 'Statutory or fiduciary standing required to bind an entity, file with a sovereign authority, or issue legal instruments.',
    }),
    institutional_recognition: Object.freeze({
        id: 'institutional_recognition',
        label: 'Institutional recognition',
        description: 'Acceptance and registry entry by an external authoritative institution (Secretary of State, IRS, SEC, ICANN, CBP, courts).',
    }),
    licensure_accreditation: Object.freeze({
        id: 'licensure_accreditation',
        label: 'Licensure and accreditation',
        description: 'Regulated licenses, examinations, suitability reviews, or formal accreditation required before operating.',
    }),
    contractual_access: Object.freeze({
        id: 'contractual_access',
        label: 'Contractual and network access',
        description: 'Bilateral agreements, bank sponsorship, card network/acquirer contracts, registry agreements, or API onboarding.',
    }),
    financial_guarantees: Object.freeze({
        id: 'financial_guarantees',
        label: 'Financial guarantees, capital, and insurance',
        description: 'Surety bonds, reserve accounts, minimum net capital, escrow deposits, and mandatory liability or workers-comp insurance.',
    }),
    physical_execution: Object.freeze({
        id: 'physical_execution',
        label: 'Physical and real-world execution',
        description: 'Wet ink or live audiovisual sessions, physical mail/shipping, customs inspection, hardware custody, or on-site verification.',
    }),
    human_judgment: Object.freeze({
        id: 'human_judgment',
        label: 'Human and professional judgment',
        description: 'Licensed counsel, CPA, commissioned notary, customs broker, fiduciary director, or responsible officer sign-off.',
    }),
    ongoing_obligations: Object.freeze({
        id: 'ongoing_obligations',
        label: 'Ongoing compliance and renewals',
        description: 'Recurring filings, annual reports, data escrow, continuing education, audit trails, and policy renewals that cause lapse if missed.',
    }),
});

/** Four-level business model progression for acquiring and delivering institutional capabilities. */
export const EXECUTION_LEVELS = Object.freeze([
    Object.freeze({
        id: 'level_1_software',
        level: 1,
        label: 'Level 1: Process software',
        description: 'Software for modeling, preparing, tracking, and auditing institutional workflows and evidence.',
    }),
    Object.freeze({
        id: 'level_2_orchestration',
        level: 2,
        label: 'Level 2: Provider orchestration',
        description: 'Programmatic orchestration of existing accredited/licensed service providers via APIs and standardized artifacts.',
    }),
    Object.freeze({
        id: 'level_3_marketplace',
        level: 3,
        label: 'Level 3: Regulated service marketplace',
        description: 'Integrated marketplace coordinating vetted licensed professionals and regulated counterparties with scoped contracts.',
    }),
    Object.freeze({
        id: 'level_4_operator',
        level: 4,
        label: 'Level 4: Direct institutional infrastructure',
        description: 'Directly operating regulated institutional infrastructure through appropriately licensed and capitalized entities.',
    }),
]);

/** All 22 institutional capability domains contrasting software layers against non-software institutional layers. */
export const INSTITUTIONAL_CAPABILITY_DOMAINS = Object.freeze([
    Object.freeze({
        id: 'banking',
        name: 'Banking and custody',
        softwareLayer: 'Ledger sync, treasury dashboards, statement reconciliation, payment initiation workflows',
        nonSoftwareLayer: 'Bank charter or sponsor-bank FBO agreement, KYC/AML program, Fedwire/ACH settlement access, FDIC pass-through rules',
        difficultySources: ['contractual_access', 'licensure_accreditation', 'financial_guarantees', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'payments',
        name: 'Payments and acquiring',
        softwareLayer: 'Checkout sessions, invoicing, ledger webhooks, refund workflows, tax code tagging',
        nonSoftwareLayer: 'Card network registration, acquiring bank underwriting, PCI-DSS compliance, reserve holds, chargeback arbitration',
        difficultySources: ['contractual_access', 'financial_guarantees', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'lending',
        name: 'Lending and credit',
        softwareLayer: 'Underwriting models, amortization schedules, covenant monitors, servicing ledgers',
        nonSoftwareLayer: 'State lender licenses or bank partnership, usury/TILA/ECOA compliance, balance-sheet capital, collections authority',
        difficultySources: ['licensure_accreditation', 'financial_guarantees', 'legal_authority', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'insurance',
        name: 'Insurance and underwriting',
        softwareLayer: 'Policy registers, coverage gap checks, certificate tracking, claims intake workflows',
        nonSoftwareLayer: 'Carrier/MGA licensing, actuarial rate filings, statutory surplus capital, reinsurance treaties, licensed adjusters',
        difficultySources: ['licensure_accreditation', 'financial_guarantees', 'human_judgment', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'securities',
        name: 'Securities and transfer agency',
        softwareLayer: 'OCF cap tables, vesting calculators, 409A tracking, pro forma round modeling',
        nonSoftwareLayer: 'SEC Form TA-1 transfer agent registration, broker-dealer/ATS licensing, Blue Sky/Form D filings, legal opinions, official share ledger custody',
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'legal_authority', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'incorporation',
        name: 'Corporate formation and filings',
        softwareLayer: 'Entity templates, charter/bylaw generators, annual-report reminders, registered-agent trackers',
        nonSoftwareLayer: 'Secretary of State filing acceptance, registered agent statutory presence, certified good-standing issuance, foreign qualification',
        difficultySources: ['institutional_recognition', 'legal_authority', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'signatures',
        name: 'Electronic signatures and notarization',
        softwareLayer: 'SHA-256 hash chains, ESIGN/eIDAS consent logs, Ed25519/ECDSA signing, evidentiary bundles',
        nonSoftwareLayer: 'Commissioned human notary public, state RON authorization, KBA/credential proofing compliance, tamper-evident A/V journal retention',
        difficultySources: ['legal_authority', 'licensure_accreditation', 'human_judgment', 'physical_execution'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'litigation',
        name: 'Litigation, disputes, and administrative cases',
        softwareLayer: 'Case state machines, statutory deadline calculators, exhibit custody logs, correspondence archives',
        nonSoftwareLayer: 'Bar-admitted counsel, court/agency e-filing standing (PACER/ECF), formal service of process, judicial/agency adjudication',
        difficultySources: ['legal_authority', 'institutional_recognition', 'human_judgment', 'physical_execution'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'taxation',
        name: 'Taxation and statutory reporting',
        softwareLayer: 'Franchise tax calculators, nexus monitors, 941/1099/W-2 schedules, journal exports',
        nonSoftwareLayer: 'IRS Authorized e-File Provider (EFIN), responsible official suitability checks, MeF assurance testing, tax authority remittance settlement',
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'human_judgment', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'employment',
        name: 'Employment, payroll, and benefits',
        softwareLayer: 'ATS pipelines, onboarding/offboarding checklists, gross-to-net tax models, vCard/engagement files',
        nonSoftwareLayer: 'State/federal employer tax registrations, Form I-9 physical/authorized identity verification, payroll tax EFTPS remittance, workers-comp coverage, carrier benefit contracts',
        difficultySources: ['legal_authority', 'contractual_access', 'financial_guarantees', 'physical_execution', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'immigration',
        name: 'Immigration and work authorization',
        softwareLayer: 'Visa expiry trackers, LCA posting checklists, document assembly templates',
        nonSoftwareLayer: 'DOL/USCIS petition filing, E-Verify MOU enrollment, immigration attorney representation, consular adjudication and physical biometrics',
        difficultySources: ['institutional_recognition', 'human_judgment', 'physical_execution', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'telecommunications',
        name: 'Telecommunications and messaging',
        softwareLayer: 'Call/SMS routing, conversation records, STOP/HELP compliance handlers, pass-through metering',
        nonSoftwareLayer: 'Carrier interconnects, STIR/SHAKEN attestation, A2P 10DLC campaign vetting, FCC/telecom carrier registration',
        difficultySources: ['contractual_access', 'licensure_accreditation', 'ongoing_obligations'],
        jurisdictionSensitivity: 'medium',
    }),
    Object.freeze({
        id: 'internet',
        name: 'Internet naming and DNS infrastructure',
        softwareLayer: 'DNS zone automation, DKIM/SPF/DMARC verification, WHOIS/RDAP monitoring, domain lifecycle hooks',
        nonSoftwareLayer: 'ICANN Registrar Accreditation Agreement (RAA), TLD registry contracts, accredited data escrow, commercial liability insurance, abuse operations',
        difficultySources: ['institutional_recognition', 'contractual_access', 'financial_guarantees', 'ongoing_obligations'],
        jurisdictionSensitivity: 'medium',
    }),
    Object.freeze({
        id: 'real_estate',
        name: 'Real estate, leases, and title',
        softwareLayer: 'Lease trackers, rent/CAM schedules, geospatial parcel overlays, disclosure checklists',
        nonSoftwareLayer: 'County recorder deed filing, title insurance underwriting, licensed real estate brokerage/escrow, physical property inspection',
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'physical_execution', 'financial_guarantees'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'logistics',
        name: 'Logistics, customs, and fulfillment',
        softwareLayer: 'Multi-carrier rate shopping, BOM rollup, 3-way PO matching, tracking webhooks',
        nonSoftwareLayer: 'US CBP licensed customs broker, customs surety bonds, physical warehousing/freight haulage, export control (EAR/ITAR) clearance',
        difficultySources: ['licensure_accreditation', 'financial_guarantees', 'physical_execution', 'institutional_recognition'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'manufacturing',
        name: 'Manufacturing and hardware compliance',
        softwareLayer: 'CAD/EDA design, DFM/FEA gates, Gerber/BOM generation, supplier RFQ quoting',
        nonSoftwareLayer: 'Physical fabrication/assembly lines, UL/FCC/CE lab testing and certification, ISO 9001/13485 quality audits, physical QA inspection',
        difficultySources: ['physical_execution', 'licensure_accreditation', 'contractual_access', 'ongoing_obligations'],
        jurisdictionSensitivity: 'medium',
    }),
    Object.freeze({
        id: 'healthcare',
        name: 'Healthcare and clinical operations',
        softwareLayer: 'Scheduling, intake forms, audit logging, encrypted clinical records',
        nonSoftwareLayer: 'Licensed clinicians, HIPAA Business Associate Agreements, DEA/state facility licensing, payer credentialing, malpractice insurance',
        difficultySources: ['licensure_accreditation', 'human_judgment', 'financial_guarantees', 'physical_execution', 'ongoing_obligations'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'education',
        name: 'Education and credentialing',
        softwareLayer: 'Course delivery, assessment grading, digital transcript signing, learner portals',
        nonSoftwareLayer: 'Regional/national accreditation bodies, state authorization, Title IV eligibility, proctored examination integrity',
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'ongoing_obligations'],
        jurisdictionSensitivity: 'medium',
    }),
    Object.freeze({
        id: 'government_contracting',
        name: 'Government contracting and grants',
        softwareLayer: 'Opportunity discovery (SAM/SBIR/Grants.gov), proposal assembly, FAR/DFARS deadline trackers',
        nonSoftwareLayer: 'SAM.gov entity registration, UEI & CAGE assignment, DCAA-compliant accounting, security clearances, contracting officer award',
        difficultySources: ['institutional_recognition', 'ongoing_obligations', 'human_judgment', 'financial_guarantees'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'energy',
        name: 'Energy, grid, and environmental compliance',
        softwareLayer: 'Telemetry metering, market dispatch modeling, REC/emissions ledgers',
        nonSoftwareLayer: 'Utility interconnection agreements, FERC/ISO market participant qualification, environmental permits, physical grid hardware',
        difficultySources: ['institutional_recognition', 'contractual_access', 'physical_execution', 'financial_guarantees'],
        jurisdictionSensitivity: 'high',
    }),
    Object.freeze({
        id: 'robotics',
        name: 'Robotics and physical autonomy',
        softwareLayer: 'Simulation twins, motion planning, standing grants, sealed telemetry streams',
        nonSoftwareLayer: 'Physical commissioning, OSHA/ANSI safety certification, physical deployment liability insurance, site safety sign-off',
        difficultySources: ['physical_execution', 'financial_guarantees', 'human_judgment', 'licensure_accreditation'],
        jurisdictionSensitivity: 'medium',
    }),
    Object.freeze({
        id: 'publishing',
        name: 'Publishing, media, and intellectual property',
        softwareLayer: 'Site builds, distribution pipelines, copyright/trademark docket tracking, content provenance',
        nonSoftwareLayer: 'USPTO/copyright office examination, DMCA designated agent registration, music/media rights licensing, press/broadcast compliance',
        difficultySources: ['institutional_recognition', 'legal_authority', 'contractual_access', 'ongoing_obligations'],
        jurisdictionSensitivity: 'medium',
    }),
]);

/**
 * Generalized cross-industry capability blueprints forming a DAG of organizational & regulated institutional capabilities.
 * Includes core org prerequisites plus the 6 canonical deeper-plumbing tracks.
 */
export const CAPABILITY_NODES = Object.freeze({
    entity_incorporation: Object.freeze({
        id: 'entity_incorporation',
        name: 'Legal Entity Formation & Good Standing',
        domain: 'incorporation',
        jurisdictions: ['US-DE', 'US-TX', 'US-CA', 'US-WY', 'US', 'GLOBAL'],
        prerequisites: [],
        requiredCredentials: ['registered_agent_appointment'],
        requiredLicenses: [],
        requiredInsurance: [],
        requiredCapitalOrBond: null,
        requiredProfessionals: ['incorporator_or_counsel'],
        physicalInfrastructure: ['registered_office_address'],
        authoritativeExternalSystems: ['Secretary of State Business Registry'],
        processes: {
            application: 'Prepare and file Certificate of Incorporation / Formation with Secretary of State',
            verification: 'Confirm file number and certified copy on state registry',
            approval: 'State stamps and issues Certificate of Formation / Good Standing',
            renewal: 'Annual report and state franchise tax remittance',
            revocation: 'Administrative dissolution or forfeiture for non-filing or lack of registered agent',
        },
        accountablePrincipals: ['founder', 'officer', 'director'],
        permissibleDelegation: 'Agents may prepare formation drafts and monitor deadlines; human principal or authorized incorporator submits and signs.',
        requiredInterventions: ['human', 'financial'],
        verifiableEvidenceRequirements: ['certified_formation_filing_receipt', 'state_file_number'],
        difficultySources: ['institutional_recognition', 'legal_authority', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Draft formation packages, bylaws, and track state filing deadlines (company-formation.js)',
            level_2_orchestration: 'Submit via registered-agent or incorporation API provider',
            level_3_marketplace: 'Engage startup counsel for bespoke multi-class charters and international entities',
            level_4_operator: 'Operate licensed registered-agent offices across jurisdictions',
        },
    }),

    ein_registration: Object.freeze({
        id: 'ein_registration',
        name: 'Federal Tax Identification (EIN / Tax ID)',
        domain: 'taxation',
        jurisdictions: ['US', 'US-DE', 'US-TX', 'US-CA', 'US-WY'],
        prerequisites: ['entity_incorporation'],
        requiredCredentials: ['responsible_party_identity'],
        requiredLicenses: [],
        requiredInsurance: [],
        requiredCapitalOrBond: null,
        requiredProfessionals: ['responsible_party'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['IRS EIN Modernization / SS-4 Processing'],
        processes: {
            application: 'Submit Form SS-4 naming an individual responsible party',
            verification: 'Validate entity legal name against state formation record',
            approval: 'IRS issues CP 575 / Letter 147C assignment notice',
            renewal: 'Non-expiring; update Form 8822-B within 60 days of responsible-party change',
            revocation: 'Account closure only upon dissolution and final tax returns',
        },
        accountablePrincipals: ['responsible_party', 'officer'],
        permissibleDelegation: 'Agents may assemble non-PII SS-4 draft fields; responsible party supplies personal tax ID directly at IRS portal.',
        requiredInterventions: ['human'],
        verifiableEvidenceRequirements: ['irs_cp575_or_147c_letter'],
        difficultySources: ['institutional_recognition', 'legal_authority'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Generate SS-4 field checklists while enforcing zero-SSN storage rules',
            level_2_orchestration: 'Coordinate authorized third-party designee filing',
            level_3_marketplace: 'Engage CPA / international tax specialist for foreign responsible parties',
            level_4_operator: 'Not applicable — sovereign tax authority monopoly',
        },
    }),

    general_liability_do_insurance: Object.freeze({
        id: 'general_liability_do_insurance',
        name: 'Commercial Insurance Program (CGL, D&O, E&O, Cyber)',
        domain: 'insurance',
        jurisdictions: ['US', 'US-DE', 'US-TX', 'US-CA', 'GLOBAL'],
        prerequisites: ['entity_incorporation'],
        requiredCredentials: [],
        requiredLicenses: [],
        requiredInsurance: ['general-liability', 'directors-and-officers'],
        requiredCapitalOrBond: 'Annual premium and deductible reserves',
        requiredProfessionals: ['licensed_insurance_broker'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['Licensed Insurance Carrier Underwriting & COI Issuance'],
        processes: {
            application: 'Submit underwriting application, revenue/headcount disclosures, and security posture',
            verification: 'Underwriter reviews loss runs and risk profile',
            approval: 'Carrier binds policy and issues Declarations + ACORD Certificate of Insurance (COI)',
            renewal: 'Annual underwriting renewal 30–60 days prior to expiration',
            revocation: 'Cancellation for non-payment or material misrepresentation',
        },
        accountablePrincipals: ['officer', 'cfo'],
        permissibleDelegation: 'Agents may assemble application data and alert 60/30/14 days before expiry; officer authorizes binding and premium payment.',
        requiredInterventions: ['human', 'professional', 'financial'],
        verifiableEvidenceRequirements: ['bound_policy_declarations', 'active_acord_coi'],
        difficultySources: ['financial_guarantees', 'contractual_access', 'human_judgment', 'ongoing_obligations'],
        integrationStatus: 'simulated',
        executionLevels: {
            level_1_software: 'Track policy limits, expiry windows, and operational coverage gaps',
            level_2_orchestration: 'Quote and bind standard policies via embedded commercial insurance APIs',
            level_3_marketplace: 'Broker specialized D&O, cyber, E&O, and hardware liability placements',
            level_4_operator: 'Operate a licensed MGA or captive insurer with statutory surplus',
        },
    }),

    bank_sponsorship_account: Object.freeze({
        id: 'bank_sponsorship_account',
        name: 'Operating Bank Account & Settlement Rails',
        domain: 'banking',
        jurisdictions: ['US', 'US-DE', 'US-TX', 'US-CA', 'GLOBAL'],
        prerequisites: ['entity_incorporation', 'ein_registration'],
        requiredCredentials: ['kyb_beneficial_ownership_pack'],
        requiredLicenses: [],
        requiredInsurance: [],
        requiredCapitalOrBond: 'Opening deposit / reserve requirements as required by institution',
        requiredProfessionals: ['authorized_signer'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['Commercial Bank KYB/AML', 'ACH / Fedwire Settlement Networks'],
        processes: {
            application: 'Submit formation docs, EIN notice, beneficial owners (>25% KYC), and banking resolution',
            verification: 'Bank executes FinCEN CDD/KYB, OFAC sanctions, and identity verification',
            approval: 'Account opened with routing/account assignment and signer permissions',
            renewal: 'Ongoing AML monitoring and periodic KYB refreshes',
            revocation: 'Account freeze or closure on compliance breach or unverified activity',
        },
        accountablePrincipals: ['officer', 'treasurer', 'director'],
        permissibleDelegation: 'Agents may prepare KYB packets and reconcile statements; human signers complete identity verification and wire approvals.',
        requiredInterventions: ['human', 'financial'],
        verifiableEvidenceRequirements: ['bank_account_opening_letter', 'board_banking_resolution'],
        difficultySources: ['contractual_access', 'institutional_recognition', 'financial_guarantees', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Statement reconciliation, burn/runway modeling, hledger integration',
            level_2_orchestration: 'Connect business banking & treasury APIs under scoped read/initiate tokens',
            level_3_marketplace: 'Curate sponsor banks and specialized treasury/FX partners',
            level_4_operator: 'Operate direct sponsor-bank FBO program with full BSA/AML compliance',
        },
    }),

    payment_acquiring: Object.freeze({
        id: 'payment_acquiring',
        name: 'Merchant Payment Acquiring & Payouts',
        domain: 'payments',
        jurisdictions: ['US', 'EU', 'GLOBAL'],
        prerequisites: ['entity_incorporation', 'ein_registration', 'bank_sponsorship_account'],
        requiredCredentials: ['stripe_account_kyb'],
        requiredLicenses: [],
        requiredInsurance: [],
        requiredCapitalOrBond: 'Rolling reserve if required by merchant risk tier',
        requiredProfessionals: ['authorized_officer'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['Stripe Billing & Connect', 'Card Networks (Visa/Mastercard)'],
        processes: {
            application: 'Complete merchant underwriting, descriptors, refund policy, and bank payout link',
            verification: 'Acquirer verifies entity, website compliance, and beneficial owners',
            approval: 'Live charges and payouts enabled',
            renewal: 'Continuous chargeback ratio (<0.75%) and PCI compliance attestation',
            revocation: 'Payout hold or MATCH-list termination on excessive disputes or prohibited goods',
        },
        accountablePrincipals: ['officer', 'cfo'],
        permissibleDelegation: 'Agents may create draft invoices and monitor Stripe ledger webhooks; human officer owns merchant agreement and dispute policy.',
        requiredInterventions: ['human', 'financial'],
        verifiableEvidenceRequirements: ['acquirer_charges_enabled_attestation', 'payout_bank_verification'],
        difficultySources: ['contractual_access', 'financial_guarantees', 'ongoing_obligations'],
        integrationStatus: 'operational',
        executionLevels: {
            level_1_software: 'Invoicing, tax-code tagging, ledger reconciliation',
            level_2_orchestration: 'Live Stripe billing, credit receipts, transfers, and webhooks (operational today)',
            level_3_marketplace: 'Multi-acquirer orchestration across high-risk/global merchant categories',
            level_4_operator: 'Registered Payment Facilitator (PayFac) with dedicated risk/underwriting ops',
        },
    }),

    equity_issuance: Object.freeze({
        id: 'equity_issuance',
        name: 'Authorized Equity Issuance & Cap Table Administration',
        domain: 'securities',
        jurisdictions: ['US-DE', 'US-TX', 'US-CA', 'US', 'GLOBAL'],
        prerequisites: ['entity_incorporation'],
        requiredCredentials: ['signed_board_resolution', 'current_409a_or_exemption'],
        requiredLicenses: [],
        requiredInsurance: [],
        requiredCapitalOrBond: null,
        requiredProfessionals: ['corporate_counsel', 'valuation_provider'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['Board of Directors', 'SEC EDGAR Form D / State Blue Sky'],
        processes: {
            application: 'Confirm charter authorized shares, obtain 409A/exemption, adopt board consent',
            verification: 'Check share pool headroom, vesting terms, and accredited/rule-701 eligibility',
            approval: 'Board executes resolution and parties sign purchase/grant agreements',
            renewal: '83(b) election within 30 days, Form D within 15 days of first sale, annual 409A refresh',
            revocation: 'Cancellation, repurchase, or statutory rescission on defective issuance',
        },
        accountablePrincipals: ['board', 'officer', 'corporate_secretary'],
        permissibleDelegation: 'Agents prepare OCF cap table drafts and check prerequisite gates; board directors and officers execute binding issuances.',
        requiredInterventions: ['human', 'professional'],
        verifiableEvidenceRequirements: ['adopted_board_resolution_evidence', 'executed_grant_agreement', 'ocf_issuance_record'],
        difficultySources: ['legal_authority', 'human_judgment', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'OCF 1.2.0 cap table, vesting schedules, pro forma rounds, prerequisite guardrails',
            level_2_orchestration: 'Trigger e-signing, 83(b) certified postal mailing, and Form D draft export',
            level_3_marketplace: 'Connect independent 409A appraisers and startup securities counsel',
            level_4_operator: 'Operate an SEC-registered transfer agent for official shareholder ledgers',
        },
    }),

    employer_payroll_registration: Object.freeze({
        id: 'employer_payroll_registration',
        name: 'Employer Payroll, Withholding & Workers-Comp Readiness',
        domain: 'employment',
        jurisdictions: ['US', 'US-TX', 'US-CA', 'US-DE'],
        prerequisites: ['entity_incorporation', 'ein_registration', 'bank_sponsorship_account'],
        requiredCredentials: ['state_withholding_account', 'state_unemployment_account', 'eftps_enrollment'],
        requiredLicenses: [],
        requiredInsurance: ['workers-compensation'],
        requiredCapitalOrBond: 'Payroll funding float and tax escrow',
        requiredProfessionals: ['hr_or_payroll_administrator'],
        physicalInfrastructure: [],
        authoritativeExternalSystems: ['IRS EFTPS', 'State Workforce & Revenue Agencies', 'Workers-Comp Carrier'],
        processes: {
            application: 'Register state withholding/SUTA accounts, enroll EFTPS, bind workers-comp policy',
            verification: 'Confirm active agency account numbers and I-9/W-4 employee documentation',
            approval: 'Employer cleared to run payroll and remit statutory withholdings',
            renewal: 'Quarterly Form 941/state wage filings, annual W-2/FUTA 940, annual workers-comp audit',
            revocation: 'Penalty assessments, stop-work orders for lapsed workers-comp, or tax liens',
        },
        accountablePrincipals: ['officer', 'payroll_admin'],
        permissibleDelegation: 'Agents validate onboarding compliance and compute gross-to-net checks; human officer approves disbursement and payroll tax remittance.',
        requiredInterventions: ['human', 'financial', 'ongoing_obligations'],
        verifiableEvidenceRequirements: ['state_employer_account_notice', 'workers_comp_coi', 'payroll_register_receipt'],
        difficultySources: ['institutional_recognition', 'financial_guarantees', 'ongoing_obligations', 'physical_execution'],
        integrationStatus: 'simulated',
        executionLevels: {
            level_1_software: 'Lifecycle state machine, I-9/W-4 tracking, gross-to-net validator, hledger booking',
            level_2_orchestration: 'Sync approved payroll batches to Gusto/Rippling/Check payroll APIs',
            level_3_marketplace: 'Engage PEOs, EORs, and multi-state employment counsel',
            level_4_operator: 'Operate direct ACH payroll disbursement and certified tax-filing infrastructure',
        },
    }),

    // ── THE 6 CANONICAL DEEPER-PLUMBING INSTITUTIONAL TRACKS ────────────────────────────────────────────────────────

    ron_notarization_us_tx: Object.freeze({
        id: 'ron_notarization_us_tx',
        name: 'Texas Remote Online Notarization (RON)',
        domain: 'signatures',
        jurisdictions: ['US-TX'],
        prerequisites: ['entity_incorporation', 'general_liability_do_insurance'],
        requiredCredentials: ['tx_sos_online_notary_commission', 'x509_digital_signing_certificate', 'electronic_notary_seal'],
        requiredLicenses: ['texas_traditional_notary_commission', 'texas_online_notary_public_commission'],
        requiredInsurance: ['notary_surety_bond_10000', 'errors-and-omissions'],
        requiredCapitalOrBond: '$10,000 Texas statutory notary surety bond',
        requiredProfessionals: ['commissioned_texas_online_notary'],
        physicalInfrastructure: ['tamper_evident_av_recording_archive', 'kba_credential_analysis_engine'],
        authoritativeExternalSystems: ['Texas Secretary of State Notary Public Unit'],
        processes: {
            application: 'Commission human notary (Form 2301), bind $10k surety bond, obtain X.509 cert & e-seal, file Online Notary Application with TX SOS',
            verification: 'TX SOS verifies traditional commission, digital certificate compliance, and identity-proofing / credential-analysis capabilities',
            approval: 'TX SOS issues Online Notary Public Commission authorizing remote acts while notary is physically located in Texas',
            renewal: '4-year commission renewal, continuous X.509 cert validity, and 5-year electronic journal & A/V retention',
            revocation: 'Commission suspension/revocation for identity-proofing failure, out-of-state execution, or record retention breach',
        },
        accountablePrincipals: ['commissioned_notary', 'compliance_officer'],
        permissibleDelegation: 'Agents may schedule sessions, run pre-checks, and archive tamper-evident logs; ONLY the commissioned human notary physically in Texas may perform the notarial act.',
        requiredInterventions: ['human', 'professional', 'physical', 'financial'],
        verifiableEvidenceRequirements: ['tx_sos_online_notary_certificate', 'notary_surety_bond_filing', 'x509_public_cert', 'av_journal_hash_anchor'],
        difficultySources: ['legal_authority', 'licensure_accreditation', 'human_judgment', 'physical_execution', 'financial_guarantees', 'ongoing_obligations'],
        integrationStatus: 'simulated',
        executionLevels: {
            level_1_software: 'Consent logs, document hash chains (seals.js), session packet preparation, and retention tracking',
            level_2_orchestration: 'Dispatch signing sessions to accredited RON provider APIs (Proof/Notarize, BlueNotary)',
            level_3_marketplace: 'On-demand network of independently commissioned state-qualified online notaries',
            level_4_operator: 'Operate TX-compliant RON platform employing commissioned notaries with certified KBA, credential analysis, and tamper-evident A/V vaults',
        },
    }),

    irs_efile_provider_us: Object.freeze({
        id: 'irs_efile_provider_us',
        name: 'IRS Authorized e-File Provider (EFIN & MeF)',
        domain: 'taxation',
        jurisdictions: ['US'],
        prerequisites: ['entity_incorporation', 'ein_registration'],
        requiredCredentials: ['irs_e_services_account', 'efin_assignment', 'etin_transmitter_id'],
        requiredLicenses: ['irs_authorized_efile_provider'],
        requiredInsurance: ['cyber', 'errors-and-omissions'],
        requiredCapitalOrBond: null,
        requiredProfessionals: ['irs_responsible_official', 'delegated_user'],
        physicalInfrastructure: ['nist_800_53_tax_security_controls', 'mef_transmission_gateway'],
        authoritativeExternalSystems: ['IRS e-Services', 'IRS Modernized e-File (MeF) Assurance Testing System (ATS)'],
        processes: {
            application: 'Register Responsible Officials in IRS e-Services, submit IRS e-File Application, complete fingerprinting/suitability checks',
            verification: 'IRS conducts tax compliance, criminal background, credit, and prior e-file suitability checks on principals and Responsible Officials',
            approval: 'IRS issues Electronic Filing Identification Number (EFIN); software passes annual MeF Assurance Testing System (ATS)',
            renewal: 'Annual ATS schema recertification, continuous Publication 4557/3112 safeguarding, immediate update of Responsible Official changes',
            revocation: 'EFIN suspension or expulsion for suitability failure, security incident, or unapproved transmissions',
        },
        accountablePrincipals: ['responsible_official', 'tax_officer'],
        permissibleDelegation: 'Agents may prepare return schedules, validate XML schemas, and track ATS test cases; Responsible Officials own suitability attestation and filing authorization.',
        requiredInterventions: ['human', 'professional', 'physical'],
        verifiableEvidenceRequirements: ['irs_efin_acceptance_letter', 'responsible_official_suitability_clearance', 'mef_ats_pass_confirmation'],
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'human_judgment', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Tax obligation calendars, franchise calculators, journal-to-return workpapers',
            level_2_orchestration: 'Transmit via authorized e-file API partners (TaxBandits, Column Tax, Sovos)',
            level_3_marketplace: 'Coordinate CPAs and Enrolled Agents for review, sign-off, and filing',
            level_4_operator: 'Hold direct IRS EFIN/ETIN and operate MeF-certified transmission infrastructure',
        },
    }),

    icann_registrar_global: Object.freeze({
        id: 'icann_registrar_global',
        name: 'ICANN Accredited Domain Registrar',
        domain: 'internet',
        jurisdictions: ['GLOBAL', 'US'],
        prerequisites: ['entity_incorporation', 'bank_sponsorship_account', 'general_liability_do_insurance'],
        requiredCredentials: ['icann_iana_registrar_id', 'epp_registry_credentials', 'rdap_service_endpoint'],
        requiredLicenses: ['icann_raa_accreditation'],
        requiredInsurance: ['commercial_general_liability_500k'],
        requiredCapitalOrBond: 'Working capital >= $70,000 USD plus ICANN application ($3,500) & annual accreditation ($4,000+) fees',
        requiredProfessionals: ['primary_registrar_contact', 'abuse_point_of_contact'],
        physicalInfrastructure: ['epp_client_infrastructure', 'icann_approved_data_escrow_deposits', '24x7_abuse_desk'],
        authoritativeExternalSystems: ['ICANN Registrar Accreditation', 'gTLD Registries (Verisign/PIR/Identity Digital)', 'Accredited Data Escrow Agent'],
        processes: {
            application: 'Start operationally as a reseller; when graduating, submit ICANN Registrar Accreditation Application with financials, technical plan, and officer disclosures',
            verification: 'ICANN evaluates financial liquidity ($70k+ working capital), technical/operational competence, and background checks',
            approval: 'Execute Registrar Accreditation Agreement (RAA), bind $500k+ CGL insurance, onboard data escrow agent, pass registry OT&E tests',
            renewal: 'Annual RAA fees, daily/weekly registrar data escrow deposits, RDAP/WHOIS SLA, UDRP & transfer-policy compliance',
            revocation: 'Notice of Breach and RAA termination for data escrow failure, unpaid fees, or abuse-handling violations',
        },
        accountablePrincipals: ['officer', 'registrar_primary_contact'],
        permissibleDelegation: 'Agents may run DNS checks, renewals, and abuse triage; corporate officers execute the RAA and registry contracts.',
        requiredInterventions: ['human', 'financial', 'ongoing_obligations'],
        verifiableEvidenceRequirements: ['executed_icann_raa', 'iana_id_assignment', 'data_escrow_agreement', 'cgl_500k_certificate'],
        difficultySources: ['institutional_recognition', 'contractual_access', 'financial_guarantees', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Domain portfolio tracking, DNS/DKIM/DMARC verification, renewal alerts (mail-domains.md)',
            level_2_orchestration: 'Operate immediately via accredited registrar reseller APIs (Cloudflare Registrar, Tucows/OpenSRS, Namecheap)',
            level_3_marketplace: 'Broker premium/ccTLD corporate domain management and brand-protection counsel',
            level_4_operator: 'Graduate to direct ICANN-accredited registrar with RAA, IANA ID, registry EPP links, and data escrow',
        },
    }),

    sec_transfer_agent_us: Object.freeze({
        id: 'sec_transfer_agent_us',
        name: 'SEC Registered Securities Transfer Agent',
        domain: 'securities',
        jurisdictions: ['US'],
        prerequisites: ['entity_incorporation', 'ein_registration', 'general_liability_do_insurance'],
        requiredCredentials: ['sec_edgar_cik', 'sec_ta1_registration_number'],
        requiredLicenses: ['sec_transfer_agent_registration'],
        requiredInsurance: ['errors-and-omissions', 'fidelity_bond_or_cyber'],
        requiredCapitalOrBond: 'Operational reserves & fidelity/E&O coverage for share-record liability',
        requiredProfessionals: ['chief_compliance_officer', 'securities_counsel'],
        physicalInfrastructure: ['immutable_master_securityholder_file', 'disaster_recovery_backup_ledger', 'lost_securityholder_search_pipeline'],
        authoritativeExternalSystems: ['SEC EDGAR (Form TA-1, TA-2, TA-W)', 'DTC / Medallion Signature Guarantee Program'],
        processes: {
            application: 'Obtain EDGAR access codes, prepare and file Form TA-1 via EDGAR detailing control persons, written supervisory procedures, and recordkeeping',
            verification: 'SEC Division of Trading and Markets reviews Form TA-1 within 45 days (may extend or request amendments)',
            approval: 'Form TA-1 becomes effective; entity authorized to maintain official master securityholder files and process transfers under Exchange Act §17A',
            renewal: 'Annual Form TA-2 filing (due March 31), Rule 17Ad-13 annual internal accounting control report, SEC examination readiness',
            revocation: 'SEC censure, suspension, or revocation under §17A(c)(3) for turnaround, recordkeeping, or safeguarding failures',
        },
        accountablePrincipals: ['chief_compliance_officer', 'officer'],
        permissibleDelegation: 'Agents may reconcile OCF cap tables, flag turnaround SLAs (Rule 17Ad-2), and prepare TA-2 drafts; CCO and authorized officers certify official transfers and SEC filings.',
        requiredInterventions: ['human', 'professional', 'financial'],
        verifiableEvidenceRequirements: ['sec_ta1_effective_order', 'edgar_cik_confirmation', 'written_supervisory_procedures', 'rule_17ad13_audit_report'],
        difficultySources: ['institutional_recognition', 'licensure_accreditation', 'legal_authority', 'human_judgment', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'OCF 1.2.0 cap table ledger, vesting/exercise math, board-approval gates',
            level_2_orchestration: 'Sync official share issuances and transfers with registered transfer-agent APIs (Carta, Equiniti, Computershare)',
            level_3_marketplace: 'Coordinate securities counsel for Rule 144 legends, secondary transfers, and 409A opinions',
            level_4_operator: 'Register subsidiary via Form TA-1 as an SEC-registered transfer agent maintaining legally authoritative ownership records',
        },
    }),

    cbp_customs_broker_us: Object.freeze({
        id: 'cbp_customs_broker_us',
        name: 'US CBP Licensed Customs Broker',
        domain: 'logistics',
        jurisdictions: ['US'],
        prerequisites: ['entity_incorporation', 'ein_registration', 'general_liability_do_insurance'],
        requiredCredentials: ['cbp_ace_portal_account', 'cbp_filer_code', 'national_broker_permit'],
        requiredLicenses: ['cbp_individual_customs_broker_license', 'cbp_corporate_customs_broker_license'],
        requiredInsurance: ['customs_continuous_bond', 'errors-and-omissions'],
        requiredCapitalOrBond: 'CBP continuous activity bond (minimum $50,000 importer/broker bond)',
        requiredProfessionals: ['licensed_individual_customs_broker_officer'],
        physicalInfrastructure: ['ace_abi_edi_gateway', '5_year_entry_recordkeeping_archive'],
        authoritativeExternalSystems: ['U.S. Customs and Border Protection (CBP)', 'Automated Commercial Environment (ACE / ABI)'],
        processes: {
            application: 'Qualify a corporate officer who passed the CBP Customs Broker License Exam (CBLE) and holds an individual license; submit corporate license & national permit application (19 CFR Part 111)',
            verification: 'CBP executes background investigation, financial integrity check, and responsible supervision & control verification',
            approval: 'CBP issues Corporate Customs Broker License, National Permit, and 3-character ABI Filer Code',
            renewal: 'Triennial status report & fee, annual national permit user fee, 36 hours continuing education per triennium, continuous power-of-attorney verification',
            revocation: 'License suspension/revocation or civil monetary penalties for failure to exercise responsible supervision and control',
        },
        accountablePrincipals: ['licensed_broker_officer', 'compliance_officer'],
        permissibleDelegation: 'Agents may classify HTS codes provisionally, assemble commercial invoices/packing lists, and monitor ACE status; the licensed customs broker officer retains statutory responsible supervision and control.',
        requiredInterventions: ['human', 'professional', 'physical', 'financial'],
        verifiableEvidenceRequirements: ['cbp_corporate_broker_license', 'cbp_national_permit', 'cbp_filer_code_notice', 'active_customs_bond'],
        difficultySources: ['licensure_accreditation', 'institutional_recognition', 'human_judgment', 'financial_guarantees', 'physical_execution', 'ongoing_obligations'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'BOM customs valuation, HTS/tariff lookups (USITC live data), commercial invoice packets',
            level_2_orchestration: 'Submit entries via licensed digital customs broker APIs (Flexport, EasyPost customs, DHL/UPS brokerage)',
            level_3_marketplace: 'Match shipments with licensed customs brokers and trade-compliance attorneys by port/HS chapter',
            level_4_operator: 'Obtain corporate CBP broker license under a licensed corporate officer and file directly over ACE/ABI',
        },
    }),

    sam_gov_procurement_us: Object.freeze({
        id: 'sam_gov_procurement_us',
        name: 'SAM.gov Federal Procurement & Grant Eligibility',
        domain: 'government_contracting',
        jurisdictions: ['US'],
        prerequisites: ['entity_incorporation', 'ein_registration', 'bank_sponsorship_account'],
        requiredCredentials: ['sam_uei', 'dla_cage_code', 'sam_active_registration', 'far_reps_and_certs'],
        requiredLicenses: [],
        requiredInsurance: ['general-liability'],
        requiredCapitalOrBond: 'Performance/payment bonds where required by specific solicitation',
        requiredProfessionals: ['entity_administrator'],
        physicalInfrastructure: ['verified_physical_business_address'],
        authoritativeExternalSystems: ['SAM.gov (GSA)', 'Defense Logistics Agency (DLA) CAGE', 'IRS TIN Match'],
        processes: {
            application: 'Request Unique Entity ID (UEI) on SAM.gov, validate legal name & physical address, submit IRS TIN match, banking EFT details, NAICS codes, and FAR/DFARS representations',
            verification: 'GSA validates entity existence/address, IRS validates TIN/name match, DLA validates and assigns 5-character CAGE code',
            approval: 'SAM.gov registration switches to Active; entity eligible to bid on federal contracts and receive federal grants (SBIR/STTR/Grants.gov)',
            renewal: 'Mandatory annual renewal before 365-day expiration (start 60 days early to prevent award-ineligibility lapse)',
            revocation: 'Expiration lapse or federal exclusion/debarment listing on SAM.gov',
        },
        accountablePrincipals: ['entity_administrator', 'officer'],
        permissibleDelegation: 'Agents may discover solicitations, draft proposals, and monitor the 365-day renewal clock; the designated Entity Administrator submits attestations and binding FAR representations.',
        requiredInterventions: ['human', 'ongoing_obligations'],
        verifiableEvidenceRequirements: ['sam_uei_assignment', 'cage_code_confirmation', 'sam_active_registration_pdf'],
        difficultySources: ['institutional_recognition', 'legal_authority', 'ongoing_obligations', 'human_judgment'],
        integrationStatus: 'adapter_ready',
        executionLevels: {
            level_1_software: 'Opportunity discovery (Grants.gov/SBIR/SAM), eligibility checks, renewal tracking (capital.md)',
            level_2_orchestration: 'Export compliant proposal/representation packets and monitor public award APIs',
            level_3_marketplace: 'Engage GovCon proposal specialists, DCAA accountants, and federal contracting counsel',
            level_4_operator: 'Maintain active prime-contractor SAM/CAGE standing, DCAA-compliant books, and direct agency awards',
        },
    }),
});

/** Valid external state transition check + strict external-evidence enforcement (never fabricates external outcomes). */
export function transitionExternalOutcome(record, nextState, options = {}) {
    if (!record || typeof record !== 'object') {
        return { ok: false, code: 'INVALID_RECORD', reason: 'External outcome record must be an object.' };
    }
    const current = record.externalState ?? 'intended';
    if (!EXTERNAL_OUTCOME_STATES.includes(current)) {
        return { ok: false, code: 'UNKNOWN_CURRENT_STATE', reason: `Unknown current external state "${current}".` };
    }
    if (!EXTERNAL_OUTCOME_STATES.includes(nextState)) {
        return { ok: false, code: 'UNKNOWN_TARGET_STATE', reason: `Unknown target external state "${nextState}".` };
    }
    const allowed = EXTERNAL_OUTCOME_TRANSITIONS[current] ?? [];
    if (!allowed.includes(nextState)) {
        return {
            ok: false,
            code: 'ILLEGAL_TRANSITION',
            reason: `Cannot transition external outcome from "${current}" to "${nextState}" (allowed: ${allowed.join(', ') || 'none'}).`,
        };
    }

    const { actor, evidence, externalRef, timestamp, reason } = options;
    if (nextState === 'authorized' && !actor) {
        return { ok: false, code: 'MISSING_AUTHORIZER', reason: 'Transitioning to "authorized" requires naming the authorizing principal.' };
    }
    if (nextState === 'submitted' && !actor) {
        return { ok: false, code: 'MISSING_SUBMITTER', reason: 'Transitioning to "submitted" requires naming the submitting principal or channel.' };
    }
    if (nextState === 'acknowledged' && !externalRef && !evidence) {
        return {
            ok: false,
            code: 'MISSING_EXTERNAL_ACKNOWLEDGMENT',
            reason: 'Transitioning to "acknowledged" requires an external docket/reference ID or acknowledgment receipt.',
        };
    }
    if ((nextState === 'accepted' || nextState === 'effective') && (!evidence || (Array.isArray(evidence) && evidence.length === 0))) {
        return {
            ok: false,
            code: 'FABRICATED_EXTERNAL_STATE_REFUSED',
            reason: `Refusing to mark external state "${nextState}" without verifiable external evidence (receipt, certificate, or authoritative registry confirmation).`,
        };
    }
    if ((nextState === 'disputed' || nextState === 'revoked') && !reason) {
        return {
            ok: false,
            code: 'MISSING_REASON',
            reason: `Transitioning to "${nextState}" requires a documented reason.`,
        };
    }

    const evList = Array.isArray(evidence) ? evidence : (evidence ? [evidence] : []);
    const mergedEvidence = [...(record.externalEvidence ?? []), ...evList];
    const historyEntry = {
        from: current,
        to: nextState,
        actor: actor ?? null,
        externalRef: externalRef ?? record.externalRef ?? null,
        evidenceAdded: evList,
        reason: reason ?? null,
        at: timestamp ?? null,
    };
    return {
        ok: true,
        record: {
            ...record,
            externalState: nextState,
            externalRef: externalRef ?? record.externalRef ?? null,
            externalEvidence: mergedEvidence,
            history: [...(record.history ?? []), historyEntry],
        },
    };
}

/** Look up a capability blueprint by ID. */
export function getCapabilityNode(capabilityId) {
    return CAPABILITY_NODES[capabilityId] ?? null;
}

const normalizeJurisdiction = j => String(j ?? '').trim().toUpperCase();

function jurisdictionMatches(nodeJurisdictions, requested) {
    if (!requested) return true;
    const req = normalizeJurisdiction(requested);
    const list = (nodeJurisdictions ?? []).map(normalizeJurisdiction);
    if (list.includes('GLOBAL') || list.includes(req)) return true;
    // Match country prefix e.g. US-TX satisfies US capability
    const country = req.split('-')[0];
    return list.includes(country);
}

function isEffectiveExternal(entry, asOf) {
    if (!entry) return false;
    if (entry.externalState !== 'effective') return false;
    if (asOf && entry.expiresOn && entry.expiresOn < asOf) return false;
    return true;
}

/**
 * Evaluate whether an organization currently holds an institutional capability, surfacing all non-software blockers
 * mapped to the 8 DIFFICULTY_SOURCES and routing each blocker honestly to capability acquisition, provider integration,
 * or qualified human intermediary coordination.
 */
export function evaluateCapabilityReadiness(orgState = {}, capabilityId, options = {}) {
    const node = getCapabilityNode(capabilityId);
    if (!node) {
        return {
            ok: false,
            capabilityId,
            ready: false,
            currentExternalState: 'unknown',
            blockers: [{
                kind: 'unknown_capability',
                source: 'institutional_recognition',
                detail: `Capability "${capabilityId}" is not declared in CAPABILITY_NODES.`,
                requiredEvidence: [],
                acquisitionPath: 'human_intermediary',
            }],
            missingPrerequisites: [],
            recommendedAcquisitionTasks: [],
            availableLevels: EXECUTION_LEVELS,
        };
    }

    const asOf = options.asOf ?? orgState.asOf ?? null;
    const jurisdiction = options.jurisdiction ?? orgState.jurisdiction ?? null;
    const heldCapabilities = orgState.capabilities ?? {};
    const entry = heldCapabilities[capabilityId] ?? null;
    const rawState = entry?.externalState ?? 'intended';
    const expiredByDate = Boolean(asOf && entry?.expiresOn && entry.expiresOn < asOf);
    const currentExternalState = expiredByDate && rawState === 'effective' ? 'expired' : rawState;

    const blockers = [];
    const missingPrerequisites = [];
    const recommendedAcquisitionTasks = [];

    // 1. Jurisdiction compatibility check
    if (jurisdiction && !jurisdictionMatches(node.jurisdictions, jurisdiction)) {
        blockers.push({
            kind: 'jurisdiction_mismatch',
            source: 'legal_authority',
            detail: `${node.name} applies to [${node.jurisdictions.join(', ')}], not requested jurisdiction "${jurisdiction}".`,
            requiredEvidence: ['jurisdiction_specific_authorization'],
            acquisitionPath: 'human_intermediary',
        });
    }

    // 2. Prerequisite capabilities must be externally `effective` (never draft/submitted!)
    for (const prereqId of node.prerequisites) {
        const prereqEntry = heldCapabilities[prereqId];
        if (!isEffectiveExternal(prereqEntry, asOf)) {
            missingPrerequisites.push(prereqId);
            const prereqNode = getCapabilityNode(prereqId);
            blockers.push({
                kind: 'missing_prerequisite_capability',
                source: 'institutional_recognition',
                detail: `Prerequisite "${prereqNode?.name ?? prereqId}" is currently "${prereqEntry?.externalState ?? 'intended'}" (must be externally "effective").`,
                requiredEvidence: prereqNode?.verifiableEvidenceRequirements ?? [],
                acquisitionPath: 'capability_acquisition',
            });
        }
    }

    // 3. Credentials
    const heldCredentials = new Set(orgState.credentials ?? []);
    for (const cred of node.requiredCredentials) {
        if (!heldCredentials.has(cred)) {
            blockers.push({
                kind: 'missing_credential',
                source: 'institutional_recognition',
                detail: `Required institutional credential "${cred}" is not on file.`,
                requiredEvidence: [cred],
                acquisitionPath: node.integrationStatus === 'operational' ? 'provider_integration' : 'capability_acquisition',
            });
            recommendedAcquisitionTasks.push({
                task: `Acquire institutional credential: ${cred}`,
                capabilityId,
                ownerKind: 'human_and_agent',
                acquisitionPath: 'capability_acquisition',
            });
        }
    }

    // 4. Licenses & accreditations
    const heldLicenses = new Set(
        (orgState.licenses ?? [])
            .filter(l => typeof l === 'string' || (l.externalState === 'effective' && (!asOf || !l.expiresOn || l.expiresOn >= asOf)))
            .map(l => (typeof l === 'string' ? l : l.kind ?? l.id)),
    );
    for (const lic of node.requiredLicenses) {
        if (!heldLicenses.has(lic)) {
            blockers.push({
                kind: 'missing_license',
                source: 'licensure_accreditation',
                detail: `Active license/accreditation "${lic}" is required before operating directly.`,
                requiredEvidence: [lic],
                acquisitionPath: 'capability_acquisition',
            });
            recommendedAcquisitionTasks.push({
                task: `Apply for and obtain active license/accreditation: ${lic}`,
                capabilityId,
                ownerKind: 'human_intermediary',
                acquisitionPath: 'capability_acquisition',
            });
        }
    }

    // 5. Insurance & financial guarantees
    const heldPolicies = new Set(
        (orgState.insurancePolicies ?? [])
            .filter(p => typeof p === 'string' || ((p.externalState ?? 'effective') === 'effective' && (!asOf || !p.expiresOn || p.expiresOn >= asOf)))
            .map(p => (typeof p === 'string' ? p : p.kind)),
    );
    for (const ins of node.requiredInsurance) {
        if (!heldPolicies.has(ins)) {
            blockers.push({
                kind: 'missing_insurance',
                source: 'financial_guarantees',
                detail: `Active "${ins}" coverage or statutory surety bond is required.`,
                requiredEvidence: [`active_${ins}_certificate`],
                acquisitionPath: 'provider_integration',
            });
            recommendedAcquisitionTasks.push({
                task: `Bind required insurance or bond coverage: ${ins}`,
                capabilityId,
                ownerKind: 'human_intermediary',
                acquisitionPath: 'provider_integration',
            });
        }
    }

    // 6. Qualified professionals
    const heldProfessionals = new Set(orgState.professionals ?? []);
    for (const prof of node.requiredProfessionals) {
        if (!heldProfessionals.has(prof)) {
            blockers.push({
                kind: 'missing_qualified_professional',
                source: 'human_judgment',
                detail: `Qualified professional or accountable officer "${prof}" is not designated.`,
                requiredEvidence: [`${prof}_engagement_or_commission`],
                acquisitionPath: 'human_intermediary',
            });
            recommendedAcquisitionTasks.push({
                task: `Engage or designate qualified professional: ${prof}`,
                capabilityId,
                ownerKind: 'human_intermediary',
                acquisitionPath: 'human_intermediary',
            });
        }
    }

    // 7. Physical / specialized infrastructure
    const heldInfra = new Set(orgState.infrastructure ?? []);
    for (const infra of node.physicalInfrastructure) {
        if (!heldInfra.has(infra)) {
            blockers.push({
                kind: 'missing_infrastructure',
                source: 'physical_execution',
                detail: `Required operational/physical infrastructure "${infra}" is not provisioned.`,
                requiredEvidence: [infra],
                acquisitionPath: 'provider_integration',
            });
            recommendedAcquisitionTasks.push({
                task: `Provision operational infrastructure: ${infra}`,
                capabilityId,
                ownerKind: 'human_and_agent',
                acquisitionPath: 'provider_integration',
            });
        }
    }

    // 8. Verifiable external evidence & external recognition state
    const heldEvidence = new Set([...(orgState.evidence ?? []), ...(entry?.externalEvidence ?? [])]);
    const missingEvidence = node.verifiableEvidenceRequirements.filter(ev => !heldEvidence.has(ev));
    if (missingEvidence.length > 0) {
        blockers.push({
            kind: 'missing_verifiable_evidence',
            source: 'institutional_recognition',
            detail: `Missing authoritative external evidence for ${node.name}: ${missingEvidence.join(', ')}.`,
            requiredEvidence: missingEvidence,
            acquisitionPath: 'capability_acquisition',
        });
    }

    if (currentExternalState !== 'effective') {
        blockers.push({
            kind: currentExternalState === 'expired' ? 'capability_expired' : 'not_externally_effective',
            source: currentExternalState === 'expired' ? 'ongoing_obligations' : 'institutional_recognition',
            detail: `${node.name} is externally "${currentExternalState}" rather than "effective". Internal preparation does not confer institutional standing.`,
            requiredEvidence: node.verifiableEvidenceRequirements,
            acquisitionPath: currentExternalState === 'expired' ? 'capability_acquisition' : 'provider_integration',
        });
    }

    const ready = blockers.length === 0 && currentExternalState === 'effective';
    return {
        ok: true,
        capabilityId,
        name: node.name,
        domain: node.domain,
        integrationStatus: node.integrationStatus,
        ready,
        currentExternalState,
        blockers,
        missingPrerequisites,
        recommendedAcquisitionTasks,
        availableLevels: EXECUTION_LEVELS.map(lvl => ({
            ...lvl,
            approach: node.executionLevels[lvl.id] ?? '',
            currentlyViable: lvl.level === 1 || (lvl.level === 2 && node.integrationStatus !== 'simulated') || (lvl.level === 4 && ready),
        })),
    };
}

/**
 * Topologically resolve all prerequisites for a target capability and emit an ordered acquisition plan
 * combining agent-preparable workflows with mandatory human/professional/external steps.
 */
export function planCapabilityAcquisition(orgState = {}, targetCapabilityId, options = {}) {
    const target = getCapabilityNode(targetCapabilityId);
    if (!target) {
        return {
            ok: false,
            targetCapabilityId,
            reason: `Capability "${targetCapabilityId}" is not declared in CAPABILITY_NODES.`,
            orderedCapabilityIds: [],
            steps: [],
        };
    }

    const visited = new Set();
    const visiting = new Set();
    const ordered = [];

    function visit(id) {
        if (visited.has(id)) return;
        if (visiting.has(id)) throw new Error(`Cycle detected in capability graph at "${id}"`);
        visiting.add(id);
        const node = getCapabilityNode(id);
        if (node) {
            for (const prereq of node.prerequisites) visit(prereq);
            ordered.push(id);
        }
        visiting.delete(id);
        visited.add(id);
    }

    visit(targetCapabilityId);

    const steps = [];
    let stepIndex = 1;
    for (const id of ordered) {
        const evaluation = evaluateCapabilityReadiness(orgState, id, options);
        const node = getCapabilityNode(id);
        if (evaluation.ready) {
            steps.push({
                step: stepIndex++,
                capabilityId: id,
                name: node.name,
                status: 'already_effective',
                currentExternalState: evaluation.currentExternalState,
                blockerCount: 0,
                actions: [],
                requiredEvidence: node.verifiableEvidenceRequirements,
                fallbackOptions: evaluation.availableLevels,
            });
            continue;
        }
        steps.push({
            step: stepIndex++,
            capabilityId: id,
            name: node.name,
            status: 'acquisition_required',
            currentExternalState: evaluation.currentExternalState,
            blockerCount: evaluation.blockers.length,
            difficultySources: [...new Set(evaluation.blockers.map(b => b.source))],
            accountablePrincipals: node.accountablePrincipals,
            permissibleDelegation: node.permissibleDelegation,
            requiredInterventions: node.requiredInterventions,
            authoritativeExternalSystems: node.authoritativeExternalSystems,
            process: node.processes,
            actions: [
                ...evaluation.recommendedAcquisitionTasks,
                {
                    task: `Complete external recognition process (${node.processes.application}) and file verifiable evidence`,
                    capabilityId: id,
                    ownerKind: 'human_and_agent',
                    acquisitionPath: 'capability_acquisition',
                },
            ],
            requiredEvidence: node.verifiableEvidenceRequirements,
            fallbackOptions: evaluation.availableLevels,
        });
    }

    const remainingSteps = steps.filter(s => s.status === 'acquisition_required');
    return {
        ok: true,
        targetCapabilityId,
        targetName: target.name,
        alreadyReady: remainingSteps.length === 0,
        orderedCapabilityIds: ordered,
        totalSteps: steps.length,
        remainingStepsCount: remainingSteps.length,
        steps,
    };
}

/** Partition all declared capabilities for an organization into effective, in_progress, blocked, and expiring_or_revoked. */
export function listOrgCapabilities(orgState = {}, options = {}) {
    const asOf = options.asOf ?? orgState.asOf ?? null;
    const effective = [];
    const in_progress = [];
    const blocked = [];
    const expiring_or_revoked = [];

    for (const id of Object.keys(CAPABILITY_NODES)) {
        const evalResult = evaluateCapabilityReadiness(orgState, id, options);
        const held = orgState.capabilities?.[id];
        const state = evalResult.currentExternalState;
        const expiresSoon = Boolean(asOf && held?.expiresOn && held.expiresOn >= asOf && dayDiff(asOf, held.expiresOn) <= 60);

        const row = {
            capabilityId: id,
            name: evalResult.name,
            domain: evalResult.domain,
            integrationStatus: evalResult.integrationStatus,
            currentExternalState: state,
            expiresOn: held?.expiresOn ?? null,
            blockerCount: evalResult.blockers.length,
            missingPrerequisites: evalResult.missingPrerequisites,
        };

        if (state === 'expired' || state === 'revoked' || state === 'disputed' || (evalResult.ready && expiresSoon)) {
            expiring_or_revoked.push({ ...row, expiresSoon });
        } else if (evalResult.ready) {
            effective.push(row);
        } else if (['prepared', 'authorized', 'submitted', 'acknowledged', 'accepted'].includes(state)) {
            in_progress.push(row);
        } else {
            blocked.push(row);
        }
    }

    return {
        effective,
        in_progress,
        blocked,
        expiring_or_revoked,
        summary: {
            total: Object.keys(CAPABILITY_NODES).length,
            effective: effective.length,
            in_progress: in_progress.length,
            blocked: blocked.length,
            expiring_or_revoked: expiring_or_revoked.length,
        },
    };
}

function dayDiff(fromYmd, toYmd) {
    const a = Date.parse(`${fromYmd}T00:00:00Z`);
    const b = Date.parse(`${toYmd}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
    return Math.round((b - a) / 86400000);
}
