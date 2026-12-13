/**
 * Workbench Process Intelligence & Operational Outcome Ledger Console for `process.tsx`,
 * `*.process.json`, and `outcomes.jsonl`.
 *
 * Displays:
 *   1. Process definition, steps, human gates, and categorical Data Scope badge
 *      (`Org-Private`, `Public & Platform`, `Opt-In Benchmarks` — never ordinal tiers).
 *   2. Quantified Priors & Reliability (completion rate, quoted vs actual cost/lead-time drift,
 *      counterparty & integration reliability, top failure modes, institutional blockers) with
 *      interactive categorical scope filtering.
 *   3. Hash-chained Runs & Outcomes Ledger with live SHA-256 chain verification and 1-click
 *      "Record outcome".
 *   4. Linked Notes & Playbook viewer.
 */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import {
    DATA_SCOPE_IDS,
    PROCESS_OUTCOMES,
    parseProcessSource,
    parseOutcomesJsonl,
    serializeOutcomeJsonl,
    recordOperationalOutcome,
    verifyOutcomeLedger,
    summarizeProcessIntelligence,
} from '../../../domain/world/process-intelligence.js';

const decode = bytes => new TextDecoder().decode(bytes);
const encode = text => new TextEncoder().encode(text);

const isOutcomesFile = path => /(?:^|\/)outcomes\.jsonl$/i.test(String(path ?? ''));
const isJsonProcessFile = path => /\.process\.json$/i.test(String(path ?? ''));

function dirOf(path) {
    const clean = String(path ?? '').replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(0, idx) : '';
}

function joinSibling(basePath, rel) {
    const d = dirOf(basePath);
    return d ? `${d}/${rel}` : rel;
}

const fmtUsd = v => (typeof v === 'number' && Number.isFinite(v)
    ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—');
const fmtHours = v => (typeof v === 'number' && Number.isFinite(v) ? `${v}h` : '—');
const fmtPct = v => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : '—');
const fmtSignedPct = v => (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${Math.round(v * 10) / 10}%` : '—');
const fmtSignedUsd = v => (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '-' : ''}${fmtUsd(Math.abs(v))}` : '—');
const fmtSignedHours = v => (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v}h` : '—');

const panelSection = (key, title, ...children) => h('section', { class: 'tp-section', 'data-pi-section': key }, h('h3', {}, title), ...children);
const facts = entries => h('dl', { class: 'ds-facts' }, entries.flatMap(([label, value]) => [
    h('dt', {}, label),
    h('dd', { style: { overflowWrap: 'anywhere' } }, value === null || value === undefined || value === '' ? '—' : value),
]));

function dataTable(headers, rows, attrs = {}) {
    return h('table', { class: 'tp-table', ...attrs },
        h('thead', {}, h('tr', {}, headers.map(col => h('th', {}, col)))),
        h('tbody', {}, rows.map(r => h('tr', r.attrs ?? {}, r.cells.map(c => h('td', {}, c))))),
    );
}

function scopeLabel(scopeId) {
    if (scopeId === 'org_private') return l10n('workbench.ui.pi-scope-org-private', 'Org-Private');
    if (scopeId === 'public_and_platform') return l10n('workbench.ui.pi-scope-public-platform', 'Public & Platform');
    if (scopeId === 'benchmark_opt_in') return l10n('workbench.ui.pi-scope-benchmark-opt-in', 'Opt-In Benchmarks');
    return String(scopeId ?? '—');
}

function scopeFullLabel(scopeId) {
    if (scopeId === 'org_private') return l10n('workbench.ui.pi-scope-org-private-full', 'Org-Private Operational Intelligence');
    if (scopeId === 'public_and_platform') return l10n('workbench.ui.pi-scope-public-platform-full', 'Public & Platform Corpus');
    if (scopeId === 'benchmark_opt_in') return l10n('workbench.ui.pi-scope-benchmark-opt-in-full', 'Opt-In Anonymized Benchmarks');
    return String(scopeId ?? '—');
}

function scopeBadge(scopeId) {
    return h('span', { class: 'tp-badge', 'data-pi-scope': scopeId ?? 'unknown' }, scopeLabel(scopeId));
}

function outcomeLabel(outcome) {
    if (outcome === 'succeeded') return l10n('workbench.ui.pi-outcome-succeeded', 'Succeeded');
    if (outcome === 'partial') return l10n('workbench.ui.pi-outcome-partial', 'Partial');
    if (outcome === 'failed') return l10n('workbench.ui.pi-outcome-failed', 'Failed');
    if (outcome === 'blocked') return l10n('workbench.ui.pi-outcome-blocked', 'Blocked');
    return String(outcome ?? '—');
}

function statusLabel(status) {
    if (status === 'reliable') return l10n('workbench.ui.pi-status-reliable', 'Reliable');
    if (status === 'watch') return l10n('workbench.ui.pi-status-watch', 'Watch');
    if (status === 'unreliable') return l10n('workbench.ui.pi-status-unreliable', 'Unreliable');
    return l10n('workbench.ui.pi-status-unobserved', 'Unobserved');
}

function confidenceLabel(conf) {
    if (conf === 'high') return l10n('workbench.ui.pi-conf-high', 'High');
    if (conf === 'moderate') return l10n('workbench.ui.pi-conf-moderate', 'Moderate');
    if (conf === 'low') return l10n('workbench.ui.pi-conf-low', 'Low');
    return l10n('workbench.ui.pi-conf-unobserved', 'Unobserved');
}

function queryScopesForPreset(preset) {
    if (preset === 'public_and_platform') return ['public_and_platform'];
    if (preset === 'benchmark_opt_in') return ['benchmark_opt_in'];
    return ['org_private', 'public_and_platform', 'benchmark_opt_in'];
}

export function mountProcessIntelligence(container, file, ctx = {}) {
    const root = h('div', { class: 'ev-flow tp-plan ds-view', 'data-pi-view': '', style: { overflowWrap: 'anywhere' } });
    container.append(root);

    const filePath = file?.path ?? file?.name ?? '';
    const ledgerMode = isOutcomesFile(filePath);
    const jsonMode = isJsonProcessFile(filePath);

    let stopped = false;
    let readGeneration = 0;
    let activeTab = ctx.state?.tab ?? (ledgerMode ? 'ledger' : 'definition');
    let scopeFilterPreset = ctx.state?.scopePreset ?? 'all_org_authorized';

    let currentProcess = null;
    let currentOutcomes = [];
    let currentPlaybook = null;
    let chainVerification = { valid: true, entryCount: 0, headHash: null, problems: [] };
    let parseError = null;
    let rawJsonDoc = null;

    // 1-click "Record outcome" form state
    let draftOutcome = 'succeeded';
    let draftScope = 'org_private';
    let draftRelationshipId = '';
    let draftIntegrationId = '';
    let draftQuotedCost = '';
    let draftActualCost = '';
    let draftQuotedLead = '';
    let draftActualLead = '';
    let draftFailureMode = '';
    let draftBlockerSource = '';
    let draftEvidenceRef = '';

    const editRaw = () => (ctx.writable && ctx.openWith
        ? button(l10n('workbench.ui.pi-edit-source', 'Edit source file'), () => ctx.openWith('text'), { class: 'quiet', 'data-pi-edit': '' })
        : null);

    async function readSiblingText(rel) {
        if (!filePath || typeof ctx.source?.read !== 'function') return null;
        try {
            const target = joinSibling(filePath, rel);
            const res = await ctx.source.read(target);
            return res?.bytes ? decode(res.bytes) : null;
        } catch {
            return null;
        }
    }

    async function refreshVerification() {
        chainVerification = await verifyOutcomeLedger(currentOutcomes);
        if (!stopped) render();
    }

    async function handleRecordOutcome() {
        const slug = currentProcess?.slug ?? currentOutcomes[0]?.processSlug ?? 'unnamed-process';
        const seq = currentOutcomes.length + 1;
        const nowIso = new Date().toISOString();
        const entryInput = {
            id: `outcome-${seq}-${Date.now().toString(36)}`,
            processSlug: slug,
            runRef: `runs/run-${String(seq).padStart(3, '0')}`,
            recordedAt: nowIso,
            outcome: draftOutcome,
            dataScope: draftScope,
            ...(draftRelationshipId.trim() ? { relationshipId: draftRelationshipId.trim() } : {}),
            ...(draftIntegrationId.trim() ? { integrationId: draftIntegrationId.trim() } : {}),
            ...(draftQuotedCost !== '' && Number.isFinite(Number(draftQuotedCost)) ? { quotedCostUsd: Number(draftQuotedCost) } : {}),
            ...(draftActualCost !== '' && Number.isFinite(Number(draftActualCost)) ? { actualCostUsd: Number(draftActualCost) } : {}),
            ...(draftQuotedLead !== '' && Number.isFinite(Number(draftQuotedLead)) ? { quotedLeadTimeHours: Number(draftQuotedLead) } : {}),
            ...(draftActualLead !== '' && Number.isFinite(Number(draftActualLead)) ? { actualLeadTimeHours: Number(draftActualLead) } : {}),
            ...(draftFailureMode.trim() ? { failureMode: draftFailureMode.trim() } : {}),
            ...(draftBlockerSource.trim() ? { blockerSource: draftBlockerSource.trim() } : {}),
            ...(draftEvidenceRef.trim() ? { evidenceRef: draftEvidenceRef.trim() } : {}),
        };
        try {
            const { entry, entries } = await recordOperationalOutcome(currentOutcomes, entryInput);
            currentOutcomes = [...entries];
            chainVerification = await verifyOutcomeLedger(currentOutcomes);
            draftFailureMode = '';
            draftBlockerSource = '';
            draftEvidenceRef = '';

            if (ctx.writable && typeof ctx.save === 'function') {
                if (ledgerMode) {
                    await ctx.save(encode(serializeOutcomeJsonl(currentOutcomes)), { type: 'application/x-ndjson' });
                } else if (jsonMode) {
                    const nextDoc = {
                        ...(rawJsonDoc ?? {}),
                        ...(currentProcess ?? {}),
                        outcomes: currentOutcomes,
                        ...(currentPlaybook !== null ? { playbook: currentPlaybook } : {}),
                    };
                    rawJsonDoc = nextDoc;
                    await ctx.save(encode(JSON.stringify(nextDoc, null, 2) + '\n'), { type: 'application/json' });
                }
            }
            ctx.toast?.(l10n('workbench.ui.pi-outcome-recorded', 'Recorded hash-chained outcome {id}', { id: entry.id }));
            render();
        } catch (err) {
            ctx.toast?.(err instanceof Error ? err.message : String(err), true);
        }
    }

    function renderDefinition() {
        if (!currentProcess) {
            return [
                panelSection('definition', l10n('workbench.ui.pi-def-missing-title', 'Process definition'),
                    h('p', { class: 'muted' }, l10n('workbench.ui.pi-def-missing-body', 'No process.tsx definition is loaded beside this outcomes ledger. Open the folder process.tsx to view declared steps and gates.')),
                ),
            ];
        }
        const p = currentProcess;
        const overview = panelSection('definition', l10n('workbench.ui.pi-def-overview', 'Process definition and categorical data rights'),
            facts([
                [l10n('workbench.ui.pi-field-slug', 'Process slug'), p.slug],
                [l10n('workbench.ui.pi-field-domain', 'Domain'), p.domain],
                [l10n('workbench.ui.pi-field-capability', 'Linked capability'), p.capabilityRef ?? '—'],
                [l10n('workbench.ui.pi-field-scope', 'Categorical data scope'), scopeBadge(p.dataScope)],
                [l10n('workbench.ui.pi-field-scope-rights', 'Data-rights classification'), scopeFullLabel(p.dataScope)],
                [l10n('workbench.ui.pi-field-expected-cost', 'Baseline expected cost'), fmtUsd(p.expectedCostUsd)],
                [l10n('workbench.ui.pi-field-expected-lead', 'Baseline expected lead time'), fmtHours(p.expectedLeadTimeHours)],
                [l10n('workbench.ui.pi-field-external-systems', 'External systems'), p.externalSystems.length ? p.externalSystems.join(', ') : l10n('workbench.ui.pi-none', 'None')],
            ]),
        );

        const stepsSec = panelSection('steps', l10n('workbench.ui.pi-steps-title', 'Declared execution steps and human gates'),
            dataTable([
                l10n('workbench.ui.pi-col-step', 'Step'),
                l10n('workbench.ui.pi-col-action', 'Action'),
                l10n('workbench.ui.pi-col-actor', 'Actor'),
                l10n('workbench.ui.pi-col-system', 'External system'),
                l10n('workbench.ui.pi-col-gate', 'Human gate'),
            ], p.steps.map((s, idx) => ({
                attrs: { 'data-pi-step': s.id },
                cells: [
                    String(idx + 1),
                    s.title,
                    s.actor,
                    s.externalSystem ?? '—',
                    s.humanGate
                        ? h('span', { class: 'tp-badge', 'data-pi-human-gate': 'required' }, l10n('workbench.ui.pi-gate-required', 'Required'))
                        : l10n('workbench.ui.pi-gate-optional', 'None'),
                ],
            }))),
        );

        const gatesAndCriteria = panelSection('criteria', l10n('workbench.ui.pi-criteria-title', 'Human approval gates and success criteria'),
            h('h4', {}, l10n('workbench.ui.pi-human-gates-heading', 'Human gates')),
            p.humanGates.length
                ? h('ul', {}, p.humanGates.map(g => h('li', {}, g)))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-gates', 'No explicit human gates listed.')),
            h('h4', {}, l10n('workbench.ui.pi-success-criteria-heading', 'Success criteria')),
            p.successCriteria.length
                ? h('ul', {}, p.successCriteria.map(c => h('li', {}, c)))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-criteria', 'No explicit success criteria listed.')),
        );

        return [overview, stepsSec, gatesAndCriteria];
    }

    function renderPriors() {
        const allowedScopes = queryScopesForPreset(scopeFilterPreset);
        const summary = summarizeProcessIntelligence(currentProcess, currentOutcomes, { allowedScopes });

        const scopeSelect = h('select', { 'data-pi-scope-filter': '' }, [
            ['all_org_authorized', l10n('workbench.ui.pi-filter-all', 'Org-authorized (Org-Private + Public & Platform + Opt-In Benchmarks)')],
            ['public_and_platform', l10n('workbench.ui.pi-filter-public', 'Public & Platform Corpus only (excludes Org-Private)')],
            ['benchmark_opt_in', l10n('workbench.ui.pi-filter-benchmark', 'Opt-In Anonymized Benchmarks only (excludes Org-Private)')],
        ].map(([val, label]) => {
            const opt = h('option', { value: val }, label);
            if (val === scopeFilterPreset) opt.selected = true;
            return opt;
        }));
        scopeSelect.addEventListener('change', () => {
            scopeFilterPreset = scopeSelect.value;
            ctx.onState?.({ ...(ctx.state ?? {}), tab: activeTab, scopePreset: scopeFilterPreset });
            render();
        });

        const scopeSec = panelSection('scope-filter', l10n('workbench.ui.pi-priors-title', 'Quantified execution priors and categorical scope isolation'),
            h('div', { class: 'tp-row' }, [
                h('label', {}, l10n('workbench.ui.pi-query-scope-label', 'Active intelligence query scope')),
                scopeSelect,
            ]),
            summary.excludedByScopeCount > 0
                ? notice(l10n('workbench.ui.pi-scope-excluded-notice', '{count} outcomes excluded by categorical data-rights boundary.', { count: summary.excludedByScopeCount }), 'info')
                : null,
            facts([
                [l10n('workbench.ui.pi-metric-runs', 'Observed runs in scope'), String(summary.includedCount)],
                [l10n('workbench.ui.pi-metric-confidence', 'Prior confidence'), confidenceLabel(summary.priors.confidence)],
                [l10n('workbench.ui.pi-metric-completion', 'Completion rate'), fmtPct(summary.completionRate)],
                [l10n('workbench.ui.pi-metric-cost-prior', 'Updated expected cost (median / p90)'), `${fmtUsd(summary.priors.updatedExpectedCostUsd)} / ${fmtUsd(summary.priors.p90ExpectedCostUsd)}`],
                [l10n('workbench.ui.pi-metric-cost-drift', 'Cost variance vs quote (median / p90)'), `${fmtSignedUsd(summary.cost.medianVarianceUsd)} (${fmtSignedPct(summary.cost.medianVariancePct)}) / ${fmtSignedUsd(summary.cost.p90VarianceUsd)}`],
                [l10n('workbench.ui.pi-metric-lead-prior', 'Updated expected lead time (median / p90)'), `${fmtHours(summary.priors.updatedExpectedLeadTimeHours)} / ${fmtHours(summary.priors.p90ExpectedLeadTimeHours)}`],
                [l10n('workbench.ui.pi-metric-lead-drift', 'Lead-time slippage (median / p90)'), `${fmtSignedHours(summary.leadTime.medianSlippageHours)} (${fmtSignedPct(summary.leadTime.medianSlippagePct)}) / ${fmtSignedHours(summary.leadTime.p90SlippageHours)}`],
            ]),
            summary.priors.recommendedFocus.length
                ? h('ul', { 'data-pi-focus-list': '' }, summary.priors.recommendedFocus.map(f => h('li', {}, f)))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-observations', 'Record real operational runs to calibrate cost, lead-time, and reliability priors.')),
        );

        const cpSec = panelSection('counterparties', l10n('workbench.ui.pi-counterparties-title', 'Counterparty and relationship reliability'),
            summary.counterparties.length
                ? dataTable([
                    l10n('workbench.ui.pi-col-relationship', 'Counterparty'),
                    l10n('workbench.ui.pi-col-runs', 'Runs'),
                    l10n('workbench.ui.pi-col-completion', 'Completion'),
                    l10n('workbench.ui.pi-col-ontime', 'On-time'),
                    l10n('workbench.ui.pi-col-onbudget', 'On-budget'),
                    l10n('workbench.ui.pi-col-score', 'Reliability'),
                ], summary.counterparties.map(c => ({
                    attrs: { 'data-pi-counterparty': c.relationshipId },
                    cells: [
                        c.relationshipId,
                        String(c.runCount),
                        fmtPct(c.completionRate),
                        fmtPct(c.onTimeRate),
                        fmtPct(c.onBudgetRate),
                        `${c.reliabilityScore ?? '—'} (${statusLabel(c.status)})`,
                    ],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-counterparties', 'No counterparty outcomes recorded in the active scope.')),
        );

        const intSec = panelSection('integrations', l10n('workbench.ui.pi-integrations-title', 'Operational integration reliability'),
            summary.integrations.length
                ? dataTable([
                    l10n('workbench.ui.pi-col-integration', 'Integration'),
                    l10n('workbench.ui.pi-col-runs', 'Runs'),
                    l10n('workbench.ui.pi-col-completion', 'Completion'),
                    l10n('workbench.ui.pi-col-failure', 'Failure rate'),
                    l10n('workbench.ui.pi-col-blocked', 'Blocked rate'),
                    l10n('workbench.ui.pi-col-score', 'Reliability'),
                ], summary.integrations.map(i => ({
                    attrs: { 'data-pi-integration': i.integrationId },
                    cells: [
                        i.integrationId,
                        String(i.runCount),
                        fmtPct(i.completionRate),
                        fmtPct(i.failureRate),
                        fmtPct(i.blockedRate),
                        `${i.reliabilityScore ?? '—'} (${statusLabel(i.status)})`,
                    ],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-integrations', 'No integration outcomes recorded in the active scope.')),
        );

        const failuresSec = panelSection('failures', l10n('workbench.ui.pi-failures-title', 'Top failure modes and institutional blockers'),
            summary.topFailureModes.length
                ? dataTable([
                    l10n('workbench.ui.pi-col-failure-mode', 'Failure mode'),
                    l10n('workbench.ui.pi-col-count', 'Count'),
                    l10n('workbench.ui.pi-col-share', 'Share'),
                ], summary.topFailureModes.map(f => ({ cells: [f.mode, String(f.count), fmtPct(f.share)] })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-failures', 'No failure modes observed in the active scope.')),
            summary.institutionalBlockers.length
                ? dataTable([
                    l10n('workbench.ui.pi-col-blocker', 'Institutional blocker source'),
                    l10n('workbench.ui.pi-col-count', 'Count'),
                    l10n('workbench.ui.pi-col-share', 'Share'),
                ], summary.institutionalBlockers.map(b => ({ cells: [b.source, String(b.count), fmtPct(b.share)] })))
                : null,
        );

        return [scopeSec, cpSec, intSec, failuresSec];
    }

    function renderLedger() {
        const chainBanner = chainVerification.valid
            ? notice(
                chainVerification.entryCount > 0
                    ? l10n('workbench.ui.pi-chain-verified', 'SHA-256 outcome ledger verified ({count} chained entries).', { count: chainVerification.entryCount })
                    : l10n('workbench.ui.pi-chain-empty', 'Outcome ledger is empty and ready for real observed runs.'),
                'info',
            )
            : notice(
                l10n('workbench.ui.pi-chain-tampered', 'Outcome ledger integrity failure: {count} verification problem(s) detected.', { count: chainVerification.problems.length }),
                'error',
            );

        const outcomeSelect = h('select', { 'data-pi-draft-outcome': '' }, PROCESS_OUTCOMES.map(o => {
            const opt = h('option', { value: o }, outcomeLabel(o));
            if (o === draftOutcome) opt.selected = true;
            return opt;
        }));
        outcomeSelect.addEventListener('change', () => { draftOutcome = outcomeSelect.value; });

        const scopeSelect = h('select', { 'data-pi-draft-scope': '' }, DATA_SCOPE_IDS.map(s => {
            const opt = h('option', { value: s }, scopeLabel(s));
            if (s === draftScope) opt.selected = true;
            return opt;
        }));
        scopeSelect.addEventListener('change', () => { draftScope = scopeSelect.value; });

        const relInput = h('input', { type: 'text', value: draftRelationshipId, placeholder: l10n('workbench.ui.pi-ph-relationship', 'Counterparty ID (optional)'), 'data-pi-draft-relationship': '' });
        relInput.addEventListener('input', () => { draftRelationshipId = relInput.value; });

        const intInput = h('input', { type: 'text', value: draftIntegrationId, placeholder: l10n('workbench.ui.pi-ph-integration', 'Integration ID (optional)'), 'data-pi-draft-integration': '' });
        intInput.addEventListener('input', () => { draftIntegrationId = intInput.value; });

        const qCostInput = h('input', { type: 'number', value: draftQuotedCost, placeholder: l10n('workbench.ui.pi-ph-quoted-cost', 'Quoted USD'), 'data-pi-draft-quoted-cost': '' });
        qCostInput.addEventListener('input', () => { draftQuotedCost = qCostInput.value; });

        const aCostInput = h('input', { type: 'number', value: draftActualCost, placeholder: l10n('workbench.ui.pi-ph-actual-cost', 'Actual USD'), 'data-pi-draft-actual-cost': '' });
        aCostInput.addEventListener('input', () => { draftActualCost = aCostInput.value; });

        const qLeadInput = h('input', { type: 'number', value: draftQuotedLead, placeholder: l10n('workbench.ui.pi-ph-quoted-lead', 'Quoted hours'), 'data-pi-draft-quoted-lead': '' });
        qLeadInput.addEventListener('input', () => { draftQuotedLead = qLeadInput.value; });

        const aLeadInput = h('input', { type: 'number', value: draftActualLead, placeholder: l10n('workbench.ui.pi-ph-actual-lead', 'Actual hours'), 'data-pi-draft-actual-lead': '' });
        aLeadInput.addEventListener('input', () => { draftActualLead = aLeadInput.value; });

        const failInput = h('input', { type: 'text', value: draftFailureMode, placeholder: l10n('workbench.ui.pi-ph-failure', 'Failure mode (optional)'), 'data-pi-draft-failure': '' });
        failInput.addEventListener('input', () => { draftFailureMode = failInput.value; });

        const blockerInput = h('input', { type: 'text', value: draftBlockerSource, placeholder: l10n('workbench.ui.pi-ph-blocker', 'Blocker source (optional)'), 'data-pi-draft-blocker': '' });
        blockerInput.addEventListener('input', () => { draftBlockerSource = blockerInput.value; });

        const evidenceInput = h('input', { type: 'text', value: draftEvidenceRef, placeholder: l10n('workbench.ui.pi-ph-evidence', 'Evidence ref (optional)'), 'data-pi-draft-evidence': '' });
        evidenceInput.addEventListener('input', () => { draftEvidenceRef = evidenceInput.value; });

        const recordBtn = button(l10n('workbench.ui.pi-record-outcome', 'Record outcome'), () => { void handleRecordOutcome(); }, { class: 'primary', 'data-pi-record-submit': '' });
        const verifyBtn = button(l10n('workbench.ui.pi-verify-chain', 'Verify chain'), () => { void refreshVerification(); }, { class: 'quiet', 'data-pi-verify-chain': '' });

        const formSec = panelSection('record-outcome', l10n('workbench.ui.pi-record-title', 'Record operational outcome'),
            chainBanner,
            h('div', { class: 'tp-row' }, [outcomeSelect, scopeSelect, relInput, intInput]),
            h('div', { class: 'tp-row' }, [qCostInput, aCostInput, qLeadInput, aLeadInput]),
            h('div', { class: 'tp-row' }, [failInput, blockerInput, evidenceInput, recordBtn, verifyBtn]),
        );

        const tableSec = panelSection('ledger-entries', l10n('workbench.ui.pi-ledger-title', 'Recorded runs and hash-chained outcomes'),
            currentOutcomes.length
                ? dataTable([
                    l10n('workbench.ui.pi-col-id', 'ID'),
                    l10n('workbench.ui.pi-col-date', 'Recorded at'),
                    l10n('workbench.ui.pi-col-outcome', 'Outcome'),
                    l10n('workbench.ui.pi-col-scope', 'Data scope'),
                    l10n('workbench.ui.pi-col-cost', 'Quoted / actual USD'),
                    l10n('workbench.ui.pi-col-lead', 'Quoted / actual hours'),
                    l10n('workbench.ui.pi-col-notes', 'Failure or blocker'),
                    l10n('workbench.ui.pi-col-hash', 'Chain hash'),
                ], currentOutcomes.map(e => ({
                    attrs: { 'data-pi-entry': e.id },
                    cells: [
                        e.id,
                        e.recordedAt,
                        outcomeLabel(e.outcome),
                        scopeBadge(e.dataScope),
                        `${fmtUsd(e.quotedCostUsd)} / ${fmtUsd(e.actualCostUsd)}`,
                        `${fmtHours(e.quotedLeadTimeHours)} / ${fmtHours(e.actualLeadTimeHours)}`,
                        [e.failureMode, e.blockerSource].filter(Boolean).join(' · ') || '—',
                        typeof e.hash === 'string' ? e.hash.slice(0, 12) : '—',
                    ],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-outcomes', 'No operational outcomes recorded yet.')),
        );

        return [formSec, tableSec];
    }

    function renderPlaybook() {
        const actions = [];
        if (typeof ctx.openFile === 'function' && filePath) {
            actions.push(button(l10n('workbench.ui.pi-open-playbook', 'Open notes/playbook.md'), () => ctx.openFile(joinSibling(filePath, 'notes/playbook.md')), { class: 'quiet', 'data-pi-open-playbook': '' }));
            actions.push(button(l10n('workbench.ui.pi-open-ledger', 'Open outcomes.jsonl'), () => ctx.openFile(joinSibling(filePath, 'outcomes.jsonl')), { class: 'quiet', 'data-pi-open-ledger': '' }));
            actions.push(button(l10n('workbench.ui.pi-open-runs', 'Open runs/README.md'), () => ctx.openFile(joinSibling(filePath, 'runs/README.md')), { class: 'quiet', 'data-pi-open-runs': '' }));
        }
        return [
            panelSection('playbook', l10n('workbench.ui.pi-playbook-title', 'Operational notes and playbook'),
                actions.length ? h('div', { class: 'tp-row' }, actions) : null,
                currentPlaybook
                    ? h('pre', { class: 'ds-code', 'data-pi-playbook-text': '', style: { whiteSpace: 'pre-wrap' } }, currentPlaybook)
                    : h('p', { class: 'muted' }, l10n('workbench.ui.pi-no-playbook', 'No sibling notes/playbook.md found for this process folder.')),
            ),
        ];
    }

    function render() {
        if (stopped) return;
        if (parseError) {
            root.dataset.state = 'invalid';
            root.replaceChildren(
                h('h2', {}, l10n('workbench.ui.pi-invalid-title', 'Process intelligence file needs attention')),
                notice(l10n('workbench.ui.pi-invalid-detail', 'This file could not be parsed as a process definition or outcome ledger: {error}', { error: parseError }), 'error'),
                editRaw(),
            );
            return;
        }

        const tabs = [
            ['definition', l10n('workbench.ui.pi-tab-definition', 'Definition and gates')],
            ['priors', l10n('workbench.ui.pi-tab-priors', 'Priors and reliability')],
            ['ledger', l10n('workbench.ui.pi-tab-ledger', 'Runs and outcomes ledger')],
            ['playbook', l10n('workbench.ui.pi-tab-playbook', 'Notes and playbook')],
        ];
        const nav = h('nav', { class: 'tp-row', 'data-pi-tabs': '' }, tabs.map(([id, label]) =>
            button(label, () => {
                activeTab = id;
                ctx.onState?.({ ...(ctx.state ?? {}), tab: id, scopePreset: scopeFilterPreset });
                render();
            }, { class: activeTab === id ? 'primary' : 'quiet', 'data-pi-tab': id }),
        ));

        const titleText = currentProcess?.title ?? (file?.name || l10n('workbench.ui.pi-default-title', 'Process intelligence'));
        const chainBadge = h('span', {
            class: 'tp-badge',
            'data-pi-chain-status': chainVerification.valid ? (chainVerification.entryCount ? 'verified' : 'empty') : 'tampered',
        }, chainVerification.valid
            ? (chainVerification.entryCount
                ? l10n('workbench.ui.pi-badge-verified', 'Chain verified ({count})', { count: chainVerification.entryCount })
                : l10n('workbench.ui.pi-badge-empty', 'No runs yet'))
            : l10n('workbench.ui.pi-badge-tampered', 'Chain tampered'));

        const renderers = {
            definition: renderDefinition,
            priors: renderPriors,
            ledger: renderLedger,
            playbook: renderPlaybook,
        };
        const body = (renderers[activeTab] ?? renderDefinition)();

        root.dataset.state = 'ready';
        root.dataset.tab = activeTab;
        root.replaceChildren(
            h('header', {}, [
                h('h2', { 'data-pi-title': '' }, titleText),
                currentProcess ? scopeBadge(currentProcess.dataScope) : null,
                chainBadge,
                editRaw(),
            ]),
            nav,
            ...body,
        );
    }

    async function draw(bytes) {
        if (stopped) return;
        const generation = ++readGeneration;
        const text = decode(bytes);
        parseError = null;
        rawJsonDoc = null;

        if (ledgerMode) {
            const parsedLedger = parseOutcomesJsonl(text);
            if (parsedLedger.errors.length && !parsedLedger.entries.length) {
                parseError = parsedLedger.errors[0].message;
                render();
                return;
            }
            currentOutcomes = parsedLedger.entries;
            const siblingProc = await readSiblingText('process.tsx');
            if (generation !== readGeneration || stopped) return;
            if (siblingProc) {
                const parsedProc = parseProcessSource(siblingProc, 'process.tsx');
                currentProcess = parsedProc.ok ? parsedProc.process : null;
            }
            currentPlaybook = await readSiblingText('notes/playbook.md');
            if (generation !== readGeneration || stopped) return;
        } else {
            const parsedProc = parseProcessSource(text, filePath);
            if (!parsedProc.ok) {
                parseError = parsedProc.errors.join(' ');
                render();
                return;
            }
            currentProcess = parsedProc.process;
            draftScope = currentProcess.dataScope;
            if (jsonMode) {
                try { rawJsonDoc = JSON.parse(text); } catch { rawJsonDoc = null; }
            }
            if (Array.isArray(parsedProc.outcomes)) {
                currentOutcomes = parsedProc.outcomes;
            } else {
                const siblingLedger = await readSiblingText('outcomes.jsonl');
                if (generation !== readGeneration || stopped) return;
                currentOutcomes = siblingLedger ? parseOutcomesJsonl(siblingLedger).entries : [];
            }
            if (typeof parsedProc.playbook === 'string') {
                currentPlaybook = parsedProc.playbook;
            } else {
                currentPlaybook = await readSiblingText('notes/playbook.md');
                if (generation !== readGeneration || stopped) return;
            }
        }

        chainVerification = await verifyOutcomeLedger(currentOutcomes);
        if (generation !== readGeneration || stopped) return;
        render();
    }

    void draw(file.bytes);
    const stopWatch = ctx.watch?.(async () => {
        try {
            const bytes = await ctx.reread();
            await draw(bytes);
        } catch {
            if (!stopped) {
                root.dataset.state = 'unavailable';
                root.replaceChildren(notice(l10n('workbench.ui.pi-read-failed', 'The process intelligence file could not be read. Reopen it to try again.'), 'error'));
            }
        }
    });
    return () => { stopped = true; stopWatch?.(); root.remove(); };
}
