/**
 * Institutional Operations & Capability Graph Command Console for `.institution.json` / `.orgops.json`
 * (and "Open with" view for `.company.tsx` workspaces). Covers all 9 institutional domains, explicit
 * External Outcome vs Internal Draft badges, live Operational vs Adapter ready vs Simulated integration
 * boundaries, interactive Capability Graph acquisition planning, and Authority Matrix evaluation.
 */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import {
    CAPABILITY_NODES,
    INSTITUTIONAL_ACTIONS,
    parseInstitutionalWorkspace,
    buildInstitutionalSnapshot,
    verifyCustodyChain,
    evaluateOnboardingCompliance,
    evaluateOffboardingCompliance,
    createCase,
    advanceCaseState,
    performThreeWayMatch,
    evaluateAuthority,
    evaluateCapabilityReadiness,
    planCapabilityAcquisition,
    issueEquityChecked,
} from '../../../domain/world/institutional-ops.js';

const decode = bytes => new TextDecoder().decode(bytes);
const encode = text => new TextEncoder().encode(text);
const fmtCents = c => (typeof c === 'number' && Number.isFinite(c) ? `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const fmtNum = v => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US') : '—');

const section = (key, title, ...children) => h('section', { class: 'tp-section', 'data-inst-section': key }, h('h3', {}, title), ...children);
const facts = entries => h('dl', { class: 'ds-facts' }, entries.flatMap(([label, value]) => [h('dt', {}, label), h('dd', { style: { overflowWrap: 'anywhere' } }, value === null || value === undefined || value === '' ? '—' : String(value))]));

function dataTable(headers, rows, attrs = {}) {
    return h('table', { class: 'tp-table', ...attrs },
        h('thead', {}, h('tr', {}, headers.map(col => h('th', {}, col)))),
        h('tbody', {}, rows.map(r => h('tr', r.attrs ?? {}, r.cells.map(c => h('td', {}, c))))),
    );
}

const integrationBadge = status => ({
    operational: l10n('workbench.ui.inst-int-operational', 'Operational'),
    adapter_ready: l10n('workbench.ui.inst-int-adapter', 'Adapter ready'),
    simulated: l10n('workbench.ui.inst-int-simulated', 'Simulated'),
})[status] ?? String(status ?? '—');

const externalStateBadge = state => h('span', { class: 'tp-badge', 'data-ext-state': state ?? 'intended' }, `${l10n('workbench.ui.inst-ext-prefix', 'External:')} ${state ?? 'intended'}`);

function parseMaybeCompany(text, fileName) {
    try {
        return { doc: parseInstitutionalWorkspace(JSON.parse(text)), fromCompanyOverlay: false, error: null };
    } catch (err) {
        if (/\.company\.tsx$/i.test(String(fileName ?? ''))) {
            const nameMatch = /name:\s*['"]([^'"]+)['"]/.exec(text);
            const jurMatch = /jurisdiction:\s*['"]([^'"]+)['"]/.exec(text);
            return {
                doc: parseInstitutionalWorkspace({
                    organization: {
                        id: String(fileName).replace(/\.company\.tsx$/i, ''),
                        name: nameMatch?.[1] ?? String(fileName).replace(/\.company\.tsx$/i, ''),
                        jurisdiction: jurMatch?.[1] ?? 'US-DE',
                        externalState: 'prepared',
                    },
                }),
                fromCompanyOverlay: true,
                error: null,
            };
        }
        return { doc: null, fromCompanyOverlay: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function mountInstitutionalOps(container, file, ctx = {}) {
    const root = h('div', { class: 'ev-flow tp-plan ds-view', 'data-inst-view': '', style: { overflowWrap: 'anywhere' } });
    container.append(root);

    let stopped = false;
    let readGeneration = 0;
    let activeTab = ctx.state?.tab ?? 'overview';
    let currentDoc = null;
    let currentSnapshot = null;
    let fromCompanyOverlay = false;

    // Interactive panel states
    const custodyVerifyResults = new Map();
    let equityCheckResult = null;
    let selectedCapabilityId = 'sec_transfer_agent_us';
    let generatedAcquisitionPlan = null;
    let authPrincipal = 'agent:ops-1';
    let authAction = 'issue_equity';
    let authAmountUsd = '25000';
    let authDecision = null;

    const editRaw = () => (ctx.writable && ctx.openWith
        ? button(l10n('workbench.ui.inst-edit-raw', 'Edit workspace file'), () => ctx.openWith('text'), { class: 'quiet', 'data-inst-edit': '' })
        : null);

    async function persistDoc(nextDoc) {
        currentDoc = parseInstitutionalWorkspace(nextDoc);
        currentSnapshot = buildInstitutionalSnapshot(currentDoc);
        render();
        if (!fromCompanyOverlay && ctx.writable && typeof ctx.save === 'function') {
            await ctx.save(encode(JSON.stringify(currentDoc, null, 2) + '\n'), { type: 'application/json' });
        }
    }

    function decideSignOff(ticketId, status) {
        if (!currentDoc) return;
        const nextSignOffs = currentDoc.authority.pendingSignOffs.map(t => (
            t.id === ticketId
                ? { ...t, status, decidedBy: ctx.services?.me ?? 'person:owner', decidedAt: currentSnapshot.asOf }
                : t
        ));
        ctx.toast?.(l10n('workbench.ui.inst-signoff-recorded', 'Recorded {status} for sign-off {id}', { status, id: ticketId }));
        void persistDoc({ ...currentDoc, authority: { ...currentDoc.authority, pendingSignOffs: nextSignOffs } });
    }

    async function runCustodyVerify(chain) {
        const res = await verifyCustodyChain(chain);
        custodyVerifyResults.set(chain.id, res);
        ctx.toast?.(res.valid
            ? l10n('workbench.ui.inst-custody-valid', 'Custody chain verified ({count} entries)', { count: res.entryCount })
            : l10n('workbench.ui.inst-custody-invalid', 'Custody chain tampering detected on {id}', { id: chain.id }));
        render();
    }

    function recordContractApproval(chainId) {
        if (!currentDoc) return;
        const nextChains = currentDoc.custodyChains.map(c => (
            c.id === chainId ? { ...c, externalState: c.externalState === 'intended' ? 'authorized' : c.externalState } : c
        ));
        ctx.toast?.(l10n('workbench.ui.inst-contract-approved', 'Recorded human approval for {id}', { id: chainId }));
        void persistDoc({ ...currentDoc, custodyChains: nextChains });
    }

    function openQuickCase() {
        if (!currentDoc) return;
        const id = `case-${currentDoc.cases.length + 1}`;
        const nextCase = createCase({
            id,
            title: l10n('workbench.ui.institutional-filing-review-value', 'Institutional filing review {value}', { value: currentDoc.cases.length + 1 }),
            authority: l10n('workbench.ui.state-regulatory-office', 'State Regulatory Office'),
            jurisdiction: currentDoc.organization.jurisdiction,
            openedOn: currentSnapshot.asOf,
        });
        ctx.toast?.(l10n('workbench.ui.inst-case-opened', 'Opened institutional case {id}', { id }));
        void persistDoc({ ...currentDoc, cases: [...currentDoc.cases, nextCase] });
    }

    function advanceCase(caseItem) {
        if (!currentDoc) return;
        const nextOrder = { intake: 'drafted', drafted: 'submitted', submitted: 'acknowledged', acknowledged: 'under_review', under_review: 'decision_issued', decision_issued: 'appeal_window' };
        const nextState = nextOrder[caseItem.state];
        if (!nextState) return;
        const res = advanceCaseState(caseItem, nextState, {
            actor: ctx.services?.me ?? 'person:owner',
            docketId: caseItem.docketId ?? `DKT-${caseItem.id.toUpperCase()}`,
            decisionSummary: l10n('workbench.ui.agency-determination-recorded', 'Agency determination recorded'),
            asOf: currentSnapshot.asOf,
        });
        if (!res.ok) {
            ctx.toast?.(res.reason, true);
            return;
        }
        const nextCases = currentDoc.cases.map(c => (c.id === caseItem.id ? res.caseRecord : c));
        ctx.toast?.(l10n('workbench.ui.inst-case-advanced', 'Case {id} advanced to {state}', { id: caseItem.id, state: nextState }));
        void persistDoc({ ...currentDoc, cases: nextCases });
    }

    async function runAuthorityEval() {
        if (!currentDoc) return;
        const amountCents = Math.max(0, Math.round((Number(authAmountUsd) || 0) * 100));
        const match = currentDoc.authority.principals.find(p => p.principal === authPrincipal);
        const roles = match?.roles ?? (authPrincipal.startsWith('agent:') ? ['ops_agent'] : ['officer']);
        authDecision = await evaluateAuthority({
            principal: authPrincipal,
            action: authAction,
            monetaryAmountCents: amountCents,
            jurisdiction: currentDoc.organization.jurisdiction,
            roles,
            delegations: currentDoc.authority.delegations,
            policies: currentDoc.authority.policies,
            asOf: currentSnapshot.asOf,
        });
        render();
    }

    function renderOverview(snap) {
        const scorecard = section(l10n('workbench.ui.readiness', 'Readiness'), l10n('workbench.ui.inst-readiness-title', 'Command and readiness overview'),
            facts([
                [l10n('workbench.ui.inst-health-score', 'Institutional readiness score'), `${snap.healthScore} / 100`],
                [l10n('workbench.ui.inst-org-state', 'Entity external standing'), snap.organization.externalState],
                [l10n('workbench.ui.inst-jurisdiction', 'Primary jurisdiction'), snap.organization.jurisdiction],
                [l10n('workbench.ui.inst-pending-signoffs', 'Pending human sign-offs'), fmtNum(snap.pendingSignOffs.length)],
                [l10n('workbench.ui.inst-urgent-deadlines', 'Urgent and overdue deadlines'), fmtNum(snap.urgentDeadlines.length)],
                [l10n('workbench.ui.inst-operational-blocks', 'Active operational blocks'), fmtNum(snap.compliance.operationalBlocks.blocks.length)],
                [l10n('workbench.ui.inst-cap-effective', 'Effective external capabilities'), `${snap.capabilities.summary.effective} / ${snap.capabilities.summary.total}`],
                [l10n('workbench.ui.inst-int-strip', 'Integration boundaries'), `${snap.integrationCounts.operational} ${integrationBadge('operational')} · ${snap.integrationCounts.adapter_ready} ${integrationBadge('adapter_ready')} · ${snap.integrationCounts.simulated} ${integrationBadge('simulated')}`],
            ]),
        );

        const signOffSec = section(l10n('workbench.ui.signoffs', 'Signoffs'), l10n('workbench.ui.inst-signoff-queue', 'Pending human sign-off queue'),
            snap.pendingSignOffs.length
                ? dataTable([
                    l10n('workbench.ui.inst-col-id', 'ID'),
                    l10n('workbench.ui.inst-col-action', 'Action'),
                    l10n('workbench.ui.inst-col-requester', 'Requested by'),
                    l10n('workbench.ui.inst-col-summary', 'Summary'),
                    l10n('workbench.ui.inst-col-gate', 'Required gate'),
                    l10n('workbench.ui.inst-col-decision', 'Decision'),
                ], snap.pendingSignOffs.map(t => ({
                    attrs: { 'data-inst-signoff': t.id },
                    cells: [
                        t.id,
                        t.action,
                        t.requestedBy,
                        t.summary,
                        t.requiredGate ?? 'require_human_signoff',
                        h('div', { class: 'tp-row' }, [
                            button(l10n('workbench.ui.inst-approve', 'Approve'), () => decideSignOff(t.id, 'approved'), { class: 'primary', 'data-inst-approve': t.id }),
                            button(l10n('workbench.ui.inst-reject', 'Reject'), () => decideSignOff(t.id, 'rejected'), { class: 'quiet', 'data-inst-reject': t.id }),
                        ]),
                    ],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-signoffs', 'No agent-prepared actions are waiting for human approval.')));

        const deadlinesSec = section(l10n('workbench.ui.deadlines-2', 'Deadlines'), l10n('workbench.ui.inst-deadlines-title', 'Urgent legal, case, and tax deadlines'),
            snap.urgentDeadlines.length
                ? dataTable([
                    l10n('workbench.ui.inst-col-label', 'Obligation'),
                    l10n('workbench.ui.inst-col-due', 'Due date'),
                    l10n('workbench.ui.inst-col-status', 'Status'),
                    l10n('workbench.ui.inst-col-days', 'Days remaining'),
                ], snap.urgentDeadlines.map(d => ({
                    cells: [d.label ?? d.caseTitle ?? d.id, d.dueOn ?? '—', d.status, d.remainingDays !== null && d.remainingDays !== undefined ? String(d.remainingDays) : '—'],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-deadlines', 'No urgent or overdue statutory deadlines.')));

        const intSec = section(l10n('workbench.ui.integrations', 'Integrations'), l10n('workbench.ui.inst-integrations-title', 'Operational vs adapter-ready vs simulated integration matrix'),
            dataTable([
                l10n('workbench.ui.inst-col-system', 'External system'),
                l10n('workbench.ui.inst-col-boundary-status', 'Boundary status'),
                l10n('workbench.ui.inst-col-notes', 'Honest capability scope'),
            ], snap.integrations.map(b => ({
                attrs: { 'data-inst-integration': b.id, 'data-int-status': b.status },
                cells: [b.name, integrationBadge(b.status), b.notes],
            }))));

        return [scorecard, signOffSec, deadlinesSec, intSec];
    }

    function renderCapabilities(snap) {
        const capSummary = section(l10n('workbench.ui.cap-summary', 'Cap-summary'), l10n('workbench.ui.inst-cap-overview', 'Institutional capability graph and external recognition'),
            facts([
                [l10n('workbench.ui.inst-cap-effective', 'Effective external capabilities'), fmtNum(snap.capabilities.summary.effective)],
                [l10n('workbench.ui.inst-cap-progress', 'In progress'), fmtNum(snap.capabilities.summary.in_progress)],
                [l10n('workbench.ui.inst-cap-blocked', 'Blocked on non-software requirements'), fmtNum(snap.capabilities.summary.blocked)],
                [l10n('workbench.ui.inst-cap-expiring', 'Expiring or revoked'), fmtNum(snap.capabilities.summary.expiring_or_revoked)],
            ]),
        );

        const capIds = Object.keys(CAPABILITY_NODES);
        const select = h('select', { 'data-inst-cap-select': '' }, capIds.map(id => {
            const opt = h('option', { value: id }, `${CAPABILITY_NODES[id].name} (${id})`);
            if (id === selectedCapabilityId) opt.selected = true;
            return opt;
        }));
        select.addEventListener('change', () => {
            selectedCapabilityId = select.value;
            generatedAcquisitionPlan = null;
            render();
        });

        const readiness = evaluateCapabilityReadiness(currentDoc.capabilityState, selectedCapabilityId, {
            jurisdiction: snap.organization.jurisdiction,
            asOf: snap.asOf,
        });
        const planBtn = button(l10n('workbench.ui.inst-gen-plan', 'Generate acquisition plan'), () => {
            generatedAcquisitionPlan = planCapabilityAcquisition(currentDoc.capabilityState, selectedCapabilityId, {
                jurisdiction: snap.organization.jurisdiction,
                asOf: snap.asOf,
            });
            render();
        }, { class: 'primary', 'data-inst-gen-plan': '' });

        const planner = section(l10n('workbench.ui.cap-planner', 'Cap-planner'), l10n('workbench.ui.inst-cap-planner', 'Capability readiness and acquisition planner'),
            h('div', { class: 'tp-row' }, [select, planBtn]),
            facts([
                [l10n('workbench.ui.inst-col-status', 'Status'), readiness.ready ? l10n('workbench.ui.inst-ready', 'Ready (externally effective)') : l10n('workbench.ui.inst-not-ready', 'Blocked on institutional prerequisites')],
                [l10n('workbench.ui.inst-ext-state', 'External outcome state'), readiness.currentExternalState],
                [l10n('workbench.ui.inst-missing-prereqs', 'Missing prerequisite nodes'), readiness.missingPrerequisites.length ? readiness.missingPrerequisites.join(', ') : l10n('workbench.ui.inst-none', 'None')],
            ]),
            readiness.blockers.length
                ? dataTable([
                    l10n('workbench.ui.inst-col-blocker', 'Blocker'),
                    l10n('workbench.ui.inst-col-source', 'Non-software source'),
                    l10n('workbench.ui.inst-col-path', 'Routing path'),
                    l10n('workbench.ui.inst-col-detail', 'Detail'),
                ], readiness.blockers.map(b => ({
                    cells: [b.kind, b.source, b.acquisitionPath, b.detail],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-blockers', 'No institutional blockers remain for this capability.')),
            dataTable([
                l10n('workbench.ui.inst-col-level', 'Execution level'),
                l10n('workbench.ui.inst-col-approach', 'Own vs orchestrate vs marketplace approach'),
            ], readiness.availableLevels.map(lvl => ({
                cells: [lvl.label, lvl.approach],
            }))),
            generatedAcquisitionPlan
                ? h('div', { 'data-inst-acq-plan': '' },
                    h('h4', {}, l10n('workbench.ui.inst-acq-plan-title', 'Topological acquisition plan ({count} steps)', { count: generatedAcquisitionPlan.steps.length })),
                    dataTable([
                        l10n('workbench.ui.inst-col-step', 'Step'),
                        l10n('workbench.ui.inst-col-capability', 'Capability'),
                        l10n('workbench.ui.inst-col-status', 'Status'),
                        l10n('workbench.ui.inst-col-evidence', 'Required external evidence'),
                    ], generatedAcquisitionPlan.steps.map(s => ({
                        cells: [String(s.step), s.name, s.status, (s.requiredEvidence ?? []).join(', ')],
                    }))),
                )
                : null,
        );

        return [capSummary, planner];
    }

    function renderContracts(snap) {
        return [
            section(l10n('workbench.ui.contracts', 'Contracts'), l10n('workbench.ui.inst-contracts-title', 'Contracts, electronic consent, and custody chains'),
                snap.custodyChains.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-title', 'Document'),
                        l10n('workbench.ui.inst-col-stage', 'Internal stage'),
                        l10n('workbench.ui.inst-ext-state', 'External outcome state'),
                        l10n('workbench.ui.inst-col-consents', 'ESIGN consents'),
                        l10n('workbench.ui.inst-col-verify', 'Custody check'),
                        l10n('workbench.ui.inst-col-actions', 'Actions'),
                    ], snap.custodyChains.map(c => {
                        const v = custodyVerifyResults.get(c.id);
                        return {
                            attrs: { 'data-inst-chain': c.id },
                            cells: [
                                c.title,
                                c.stage ?? 'created',
                                externalStateBadge(c.externalState),
                                `${(c.consents ?? []).length} / ${(c.requiredSigners ?? []).length}`,
                                v ? (v.valid ? l10n('workbench.ui.inst-verified', 'Verified') : l10n('workbench.ui.inst-tampered', 'Tampered')) : l10n('workbench.ui.inst-unchecked', 'Not verified yet'),
                                h('div', { class: 'tp-row' }, [
                                    button(l10n('workbench.ui.inst-verify-chain', 'Verify custody chain'), () => { void runCustodyVerify(c); }, { class: 'quiet', 'data-inst-verify': c.id }),
                                    button(l10n('workbench.ui.inst-record-approval', 'Record approval'), () => recordContractApproval(c.id), { class: 'primary', 'data-inst-approve-doc': c.id }),
                                ]),
                            ],
                        };
                    }))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-contracts', 'No custody chains recorded yet.'))),
        ];
    }

    function renderGovernance(snap) {
        const g = snap.governance;
        const gateBtn = button(l10n('workbench.ui.inst-check-equity-gate', 'Check equity issuance prerequisites'), () => {
            const cls = g.stockClasses[0];
            const res = g.resolutions[0];
            equityCheckResult = issueEquityChecked({
                entity: snap.organization,
                stockClasses: g.stockClasses,
                resolutions: g.resolutions,
                valuation409A: g.valuation409A,
            }, {
                stakeholderId: 'sh-1',
                stockClassId: cls?.id ?? 'common',
                kind: 'option',
                quantity: 10000,
                exercisePriceCents: g.valuation409A?.fmvCents ?? 10,
                boardResolutionId: res?.id ?? '',
                grantDate: snap.asOf,
            });
            render();
        }, { class: 'primary', 'data-inst-equity-gate': '' });

        return [
            section(l10n('workbench.ui.governance-2', 'Governance'), l10n('workbench.ui.inst-gov-title', 'Corporate governance, cap table, and board resolutions'),
                facts([
                    [l10n('workbench.ui.inst-org-state', 'Entity external standing'), snap.organization.externalState],
                    [l10n('workbench.ui.inst-seats', 'Active governance seats'), fmtNum(g.seats.length)],
                    [l10n('workbench.ui.inst-resolutions', 'Board resolutions'), fmtNum(g.resolutions.length)],
                    [l10n('workbench.ui.inst-409a', 'Latest 409A valuation'), g.valuation409A ? `${fmtCents(g.valuation409A.fmvCents)} (${g.valuation409A.effectiveDate})` : '—'],
                ]),
                gateBtn,
                equityCheckResult
                    ? notice(
                        equityCheckResult.ok
                            ? l10n('workbench.ui.inst-equity-ok', 'Equity issuance prerequisites satisfied.')
                            : `${l10n('workbench.ui.inst-equity-blocked', 'Equity issuance refused:')} ${equityCheckResult.reasons.join(' ')}`,
                        equityCheckResult.ok ? 'info' : 'error',
                    )
                    : null,
                g.stockClasses.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-class', 'Stock class'),
                        l10n('workbench.ui.inst-col-authorized', 'Authorized'),
                        l10n('workbench.ui.inst-col-issued', 'Issued'),
                    ], g.stockClasses.map(c => ({
                        cells: [c.name ?? c.id, fmtNum(c.authorizedShares), fmtNum(c.issuedShares)],
                    })))
                    : null,
            ),
        ];
    }

    function renderPeople(snap) {
        const pr = snap.payrollCheck;
        return [
            section(l10n('workbench.ui.people-2', 'People'), l10n('workbench.ui.inst-people-title', 'Employment lifecycle, onboarding compliance, and payroll'),
                snap.employees.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-employee', 'Employee'),
                        l10n('workbench.ui.inst-col-lifecycle', 'Lifecycle state'),
                        l10n('workbench.ui.inst-col-onboarding', 'Onboarding compliance'),
                        l10n('workbench.ui.inst-col-offboarding', 'Offboarding controls'),
                    ], snap.employees.map(e => {
                        const ob = evaluateOnboardingCompliance(e);
                        const off = evaluateOffboardingCompliance(e);
                        return {
                            cells: [e.name ?? e.id, e.state, `${ob.completedCount} / ${ob.total}`, `${off.completedCount} / ${off.total}`],
                        };
                    }))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-employees', 'No employees recorded.')),
                facts([
                    [l10n('workbench.ui.inst-payroll-mode', 'Payroll disbursement mode'), integrationBadge(pr.integrationStatus)],
                    [l10n('workbench.ui.inst-payroll-gross', 'Validated gross payroll'), fmtCents(pr.totals?.grossCents ?? 0)],
                    [l10n('workbench.ui.inst-payroll-net', 'Validated net payroll'), fmtCents(pr.totals?.netCents ?? 0)],
                    [l10n('workbench.ui.inst-payroll-employer-tax', 'Employer FICA, FUTA, and SUTA'), fmtCents(pr.totals?.employerTaxesCents ?? 0)],
                ]),
            ),
        ];
    }

    function renderCases(snap) {
        return [
            section(l10n('workbench.ui.cases', 'Cases'), l10n('workbench.ui.inst-cases-title', 'Institutional cases, dockets, deadlines, and appeals'),
                button(l10n('workbench.ui.inst-open-case', 'Open case'), openQuickCase, { class: 'primary', 'data-inst-open-case': '' }),
                snap.cases.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-case', 'Case'),
                        l10n('workbench.ui.inst-col-authority', 'Authority'),
                        l10n('workbench.ui.inst-col-docket', 'Docket ID'),
                        l10n('workbench.ui.inst-col-case-state', 'Case state'),
                        l10n('workbench.ui.inst-ext-state', 'External outcome state'),
                        l10n('workbench.ui.inst-col-exhibits', 'Exhibits'),
                        l10n('workbench.ui.inst-col-actions', 'Actions'),
                    ], snap.cases.map(c => ({
                        attrs: { 'data-inst-case': c.id },
                        cells: [
                            c.title,
                            c.authority,
                            c.docketId ?? '—',
                            c.state,
                            externalStateBadge(c.externalState),
                            fmtNum((c.exhibits ?? []).length),
                            button(l10n('workbench.ui.inst-advance-case', 'Advance state'), () => advanceCase(c), { class: 'quiet', 'data-inst-advance-case': c.id }),
                        ],
                    })))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-cases', 'No institutional cases open.'))),
        ];
    }

    function renderFinance(snap) {
        const rec = snap.finance.reconciliation;
        const bud = snap.finance.budget;
        return [
            section(l10n('workbench.ui.finance-2', 'Finance'), l10n('workbench.ui.inst-finance-title', 'Bank reconciliation, budget variance, and tax calendar'),
                facts([
                    [l10n('workbench.ui.inst-reconciled', 'Ledger-to-bank status'), rec.reconciled ? l10n('workbench.ui.inst-reconciled-yes', 'Reconciled') : l10n('workbench.ui.inst-reconciled-no', 'Unreconciled variance')],
                    [l10n('workbench.ui.inst-matched-tx', 'Matched transactions'), fmtNum(rec.matched.length)],
                    [l10n('workbench.ui.inst-timing-diffs', 'Timing differences'), fmtNum(rec.timingDifferences.length)],
                    [l10n('workbench.ui.inst-variance', 'Ledger vs bank variance'), fmtCents(rec.varianceCents)],
                    [l10n('workbench.ui.inst-budget-total', 'Total budgeted spend'), fmtCents(bud.totalBudgetCents)],
                    [l10n('workbench.ui.inst-actual-total', 'Total actual spend'), fmtCents(bud.totalActualCents)],
                ]),
                bud.rows.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-dept', 'Department'),
                        l10n('workbench.ui.inst-col-category', 'Category'),
                        l10n('workbench.ui.inst-col-budget', 'Budget'),
                        l10n('workbench.ui.inst-col-actual', 'Actual'),
                        l10n('workbench.ui.inst-col-alert', 'Alert'),
                    ], bud.rows.map(r => ({
                        cells: [r.department, r.category, fmtCents(r.budgetCents), fmtCents(r.actualCents), r.alert],
                    })))
                    : null,
                snap.finance.taxCalendar.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-authority', 'Authority'),
                        l10n('workbench.ui.inst-col-form', 'Tax obligation'),
                        l10n('workbench.ui.inst-col-due', 'Due date'),
                        l10n('workbench.ui.inst-col-status', 'Status'),
                    ], snap.finance.taxCalendar.slice(0, 8).map(t => ({
                        cells: [t.authority, t.form, t.dueOn, t.status],
                    })))
                    : null,
            ),
        ];
    }

    function renderStakeholders(snap) {
        const matchRows = snap.procurements.map(p => {
            const m = performThreeWayMatch({ purchaseOrder: p.purchaseOrder, receipt: p.receipt, invoice: p.invoice });
            return { id: p.id, vendor: p.vendor ?? '—', status: m.status, discrepancies: m.discrepancies.length, varianceCents: m.varianceCents };
        });
        return [
            section(l10n('workbench.ui.stakeholders', 'Stakeholders'), l10n('workbench.ui.inst-stakeholders-title', 'Stakeholders, vendors, and three-way procurement match'),
                facts([
                    [l10n('workbench.ui.inst-stakeholder-total', 'Registered stakeholders'), fmtNum(snap.stakeholders.total)],
                    [l10n('workbench.ui.inst-stakeholder-ready', 'Compliance-ready counterparties'), fmtNum(snap.stakeholders.readyCount)],
                    [l10n('workbench.ui.inst-stakeholder-blocked', 'Sanctions or risk blocked'), fmtNum(snap.stakeholders.blockedCount)],
                ]),
                snap.stakeholders.stakeholders.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-name', 'Legal name'),
                        l10n('workbench.ui.inst-col-role', 'Role'),
                        l10n('workbench.ui.inst-col-risk', 'Risk tier'),
                        l10n('workbench.ui.inst-col-issues', 'Compliance findings'),
                    ], snap.stakeholders.stakeholders.map(s => ({
                        cells: [s.legalName, s.role, s.riskTier, s.issues.length ? s.issues.join(' ') : l10n('workbench.ui.inst-none', 'None')],
                    })))
                    : null,
                matchRows.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-po', 'Procurement ID'),
                        l10n('workbench.ui.inst-col-vendor', 'Vendor'),
                        l10n('workbench.ui.inst-col-match', 'Three-way match'),
                        l10n('workbench.ui.inst-col-variance', 'Variance'),
                    ], matchRows.map(r => ({
                        cells: [r.id, r.vendor, `${r.status} (${r.discrepancies})`, fmtCents(r.varianceCents)],
                    })))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-procurements', 'No procurement cycles recorded.'))),
        ];
    }

    function renderCompliance(snap) {
        const comp = snap.compliance;
        return [
            section(l10n('workbench.ui.compliance-2', 'Compliance'), l10n('workbench.ui.inst-compliance-title', 'Regulatory filings, licensing, accreditation, and insurance'),
                facts([
                    [l10n('workbench.ui.inst-comp-active', 'Active obligations'), fmtNum(comp.obligations.activeCount)],
                    [l10n('workbench.ui.inst-comp-renewal', 'Renewal due soon'), fmtNum(comp.obligations.renewalDueCount)],
                    [l10n('workbench.ui.inst-comp-expired', 'Expired or revoked'), fmtNum(comp.obligations.expiredCount)],
                    [l10n('workbench.ui.inst-comp-gaps', 'Insurance coverage gaps'), fmtNum(comp.coverageGaps.gaps.length)],
                ]),
                comp.operationalBlocks.blocks.length
                    ? notice(comp.operationalBlocks.blocks.map(b => `${b.blockedAction}: ${b.reason}`).join(' | '), 'error')
                    : null,
                comp.obligations.items.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-category', 'Category'),
                        l10n('workbench.ui.inst-col-item-name', 'Name'),
                        l10n('workbench.ui.inst-col-status', 'Status'),
                        l10n('workbench.ui.inst-ext-state', 'External outcome state'),
                    ], comp.obligations.items.map(i => ({
                        cells: [i.category, i.name ?? i.kind ?? i.id, i.status, externalStateBadge(i.externalState)],
                    })))
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-no-compliance', 'No licenses, filings, or insurance policies tracked.'))),
        ];
    }

    function renderAuthority(snap) {
        const principalInput = h('input', { type: 'text', value: authPrincipal, 'data-inst-auth-principal': '' });
        principalInput.addEventListener('input', () => { authPrincipal = principalInput.value; });

        const actionSelect = h('select', { 'data-inst-auth-action': '' }, INSTITUTIONAL_ACTIONS.map(a => {
            const opt = h('option', { value: a }, a);
            if (a === authAction) opt.selected = true;
            return opt;
        }));
        actionSelect.addEventListener('change', () => { authAction = actionSelect.value; });

        const amountInput = h('input', { type: 'number', value: authAmountUsd, 'data-inst-auth-amount': '' });
        amountInput.addEventListener('input', () => { authAmountUsd = amountInput.value; });

        const evalBtn = button(l10n('workbench.ui.inst-eval-authority', 'Evaluate authority'), () => { void runAuthorityEval(); }, { class: 'primary', 'data-inst-eval-authority': '' });

        return [
            section(l10n('workbench.ui.authority-2', 'Authority'), l10n('workbench.ui.inst-authority-title', 'Institutional authority matrix and delegation evaluator'),
                h('div', { class: 'tp-row' }, [principalInput, actionSelect, amountInput, evalBtn]),
                authDecision
                    ? h('div', { 'data-inst-auth-result': authDecision.outcome },
                        facts([
                            [l10n('workbench.ui.inst-auth-outcome', 'Authority decision'), authDecision.outcome],
                            [l10n('workbench.ui.inst-auth-human', 'Human sign-off required'), authDecision.requiresHumanSignOff ? l10n('workbench.ui.inst-yes', 'Yes') : l10n('workbench.ui.inst-no', 'No')],
                            [l10n('workbench.ui.inst-auth-dual', 'Dual control required'), authDecision.requiresDualControl ? l10n('workbench.ui.inst-yes', 'Yes') : l10n('workbench.ui.inst-no', 'No')],
                            [l10n('workbench.ui.inst-auth-hash', 'Auditable decision hash'), authDecision.decisionHash],
                            [l10n('workbench.ui.inst-auth-reasons', 'Reasons'), authDecision.reasons.length ? authDecision.reasons.join(' ') : l10n('workbench.ui.inst-none', 'None')],
                        ]),
                    )
                    : h('p', { class: 'muted' }, l10n('workbench.ui.inst-auth-prompt', 'Select a principal, action, and dollar amount to evaluate autonomous vs human-gated authority.')),
                snap.authority.delegations.length
                    ? dataTable([
                        l10n('workbench.ui.inst-col-grantee', 'Grantee'),
                        l10n('workbench.ui.inst-col-permitted-actions', 'Permitted actions'),
                        l10n('workbench.ui.inst-col-cap', 'Monetary cap'),
                        l10n('workbench.ui.inst-col-expires', 'Expires on'),
                    ], snap.authority.delegations.map(d => ({
                        cells: [d.grantee, (d.actions ?? []).join(', '), d.maxAmountCents !== undefined ? fmtCents(d.maxAmountCents) : '—', d.expiresOn ?? '—'],
                    })))
                    : null,
            ),
        ];
    }

    function render() {
        if (stopped || !currentSnapshot) return;
        const snap = currentSnapshot;
        const tabs = [
            ['overview', l10n('workbench.ui.inst-tab-overview', 'Command and readiness')],
            ['capabilities', l10n('workbench.ui.inst-tab-capabilities', 'Capability graph')],
            ['contracts', l10n('workbench.ui.inst-tab-contracts', 'Contracts and custody')],
            ['governance', l10n('workbench.ui.inst-tab-governance', 'Governance and equity')],
            ['people', l10n('workbench.ui.inst-tab-people', 'People and payroll')],
            ['cases', l10n('workbench.ui.inst-tab-cases', 'Cases and filings')],
            ['finance', l10n('workbench.ui.inst-tab-finance', 'Finance and tax')],
            ['stakeholders', l10n('workbench.ui.inst-tab-stakeholders', 'Stakeholders and procurement')],
            ['compliance', l10n('workbench.ui.inst-tab-compliance', 'Regulatory and insurance')],
            ['authority', l10n('workbench.ui.inst-tab-authority', 'Authority and delegations')],
        ];
        const nav = h('nav', { class: 'tp-row', 'data-inst-tabs': '' }, tabs.map(([id, label]) =>
            button(label, () => {
                activeTab = id;
                ctx.onState?.({ ...(ctx.state ?? {}), tab: id });
                render();
            }, { class: activeTab === id ? 'primary' : 'quiet', 'data-inst-tab': id }),
        ));

        const renderers = {
            overview: renderOverview,
            capabilities: renderCapabilities,
            contracts: renderContracts,
            governance: renderGovernance,
            people: renderPeople,
            cases: renderCases,
            finance: renderFinance,
            stakeholders: renderStakeholders,
            compliance: renderCompliance,
            authority: renderAuthority,
        };
        const body = (renderers[activeTab] ?? renderOverview)(snap);

        root.dataset.state = 'ready';
        root.dataset.tab = activeTab;
        root.replaceChildren(
            h('header', {}, h('h2', { 'data-inst-name': '' }, `${snap.organization.name} · ${snap.organization.jurisdiction}`), editRaw()),
            fromCompanyOverlay ? notice(l10n('workbench.ui.inst-company-overlay', 'Opened as a read-only institutional operations overlay for a company file. Save a .institution.json workspace to persist edits.'), 'info') : null,
            nav,
            ...body,
        );
    }

    function draw(bytes) {
        if (stopped) return;
        const parsed = parseMaybeCompany(decode(bytes), file?.name ?? file?.path);
        if (!parsed.doc) {
            root.dataset.state = 'invalid';
            root.replaceChildren(
                h('h2', {}, l10n('workbench.ui.inst-invalid', 'Institutional operations workspace needs attention')),
                notice(l10n('workbench.ui.inst-invalid-detail', 'This file could not be parsed as an institutional operations workspace: {error}', { error: parsed.error }), 'error'),
                editRaw(),
            );
            return;
        }
        fromCompanyOverlay = parsed.fromCompanyOverlay;
        currentDoc = parsed.doc;
        currentSnapshot = buildInstitutionalSnapshot(currentDoc);
        render();
    }

    draw(file.bytes);
    const stopWatch = ctx.watch?.(async () => {
        const generation = ++readGeneration;
        try {
            const bytes = await ctx.reread();
            if (generation === readGeneration) draw(bytes);
        } catch {
            if (!stopped && generation === readGeneration) {
                root.dataset.state = 'unavailable';
                root.replaceChildren(notice(l10n('workbench.ui.inst-read-failed', 'The institutional operations file could not be read. Reopen it to try again.'), 'error'));
            }
        }
    });
    return () => { stopped = true; stopWatch?.(); root.remove(); };
}
