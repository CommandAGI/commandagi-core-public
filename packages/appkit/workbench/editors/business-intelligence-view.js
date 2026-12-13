/**
 * Business intelligence & market command surface for `.bi.json` / `.business-intelligence.json` files.
 * Executive and entrepreneur metrics come first (unit economics, market & competitor radar, revenue funnels
 * priced in dollars at risk, AI session readings with 1-click bounded command creation); raw developer
 * telemetry is neatly tucked into a secondary "Instrumentation and events" tab.
 */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import {
    parseBusinessWorkspace,
    buildBusinessSnapshot,
    commandFromSessionOpportunity,
    filterDatasets,
} from '../../../domain/world/business-intelligence.js';

const decode = bytes => new TextDecoder().decode(bytes);
const encode = text => new TextEncoder().encode(text);
const fmtMoney = v => (typeof v === 'number' && Number.isFinite(v) ? `$${Math.round(v).toLocaleString('en-US')}` : '—');
const fmtMoneyPrecise = v => (typeof v === 'number' && Number.isFinite(v) ? `$${v.toFixed(2)}` : '—');
const fmtPct = v => (typeof v === 'number' && Number.isFinite(v) ? `${v}%` : '—');
const fmtNum = v => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US') : '—');
const fmtMult = v => (typeof v === 'number' && Number.isFinite(v) ? `${v}x` : '—');

const DATASET_FILTER_KEYS = ['all', 'observed', 'derived', 'modeled', 'planned']; // i18n-ignore: internal provenance filter ids

const biSection = (key, title, ...children) => h('section', { class: 'tp-section', 'data-bi-section': key }, h('h3', {}, title), ...children);
const facts = entries => h('dl', { class: 'ds-facts' }, entries.flatMap(([label, value]) => [h('dt', {}, label), h('dd', { style: { overflowWrap: 'anywhere' } }, value === null || value === undefined || value === '' ? '—' : String(value))]));

function dataTable(headers, rows, attrs = {}) {
    return h('table', { class: 'tp-table', ...attrs },
        h('thead', {}, h('tr', {}, headers.map(col => h('th', {}, col)))),
        h('tbody', {}, rows.map(r => h('tr', r.attrs ?? {}, r.cells.map(c => h('td', {}, c))))),
    );
}

const provenanceLabel = status => ({
    observed: l10n('workbench.ui.bi-prov-observed', 'Observed'),
    derived: l10n('workbench.ui.bi-prov-derived', 'Derived'),
    modeled: l10n('workbench.ui.bi-prov-modeled', 'Modeled'),
    planned: l10n('workbench.ui.bi-prov-planned', 'Planned'),
})[status] ?? String(status ?? '—');

export function mountBusinessIntelligence(container, file, ctx) {
    const root = h('div', { class: 'ev-flow tp-plan ds-view', 'data-bi-view': '', style: { overflowWrap: 'anywhere' } });
    container.append(root);

    let stopped = false;
    let readGeneration = 0;
    let activeTab = ctx.state?.tab ?? 'overview';
    let datasetFilter = 'all';
    let currentDoc = null;
    let currentSnapshot = null;

    const editRaw = () => (ctx.writable && ctx.openWith
        ? button(l10n('workbench.ui.bi-edit-json', 'Edit workspace file'), () => ctx.openWith('text'), { class: 'quiet', 'data-bi-edit': '' })
        : null);

    async function persistDoc(nextDoc) {
        currentDoc = nextDoc;
        currentSnapshot = buildBusinessSnapshot(nextDoc);
        render();
        if (ctx.writable && typeof ctx.save === 'function') {
            await ctx.save(encode(JSON.stringify(nextDoc, null, 2) + '\n'), { type: 'application/json' });
        }
    }

    function createFixCommand(opp) {
        if (!currentDoc) return;
        const cmd = commandFromSessionOpportunity(opp);
        const existing = Array.isArray(currentDoc.commands) ? currentDoc.commands : [];
        const nextDoc = { ...currentDoc, commands: [...existing, cmd] };
        ctx.toast?.(l10n('workbench.ui.bi-command-created', 'Created bounded command: {title}', { title: cmd.title }));
        void persistDoc(nextDoc);
    }

    function renderOverview(snap) {
        const e = snap.economics;
        const m = snap.market;
        const f = snap.funnel;
        const kpis = biSection('kpis', l10n('workbench.ui.bi-executive-kpis', 'Executive scorecard'), facts([
            [l10n('workbench.ui.bi-mrr', 'Monthly recurring revenue'), fmtMoney(e.mrrUsd)],
            [l10n('workbench.ui.bi-arr', 'Annualized run rate'), fmtMoney(e.arrUsd)],
            [l10n('workbench.ui.bi-gmv', 'Gross merchandise volume'), fmtMoney(e.gmvUsd)],
            [l10n('workbench.ui.bi-gross-margin', 'Gross margin'), fmtPct(e.grossMarginPct)],
            [l10n('workbench.ui.bi-ltv-cac', 'LTV to CAC ratio'), fmtMult(e.ltvToCac)],
            [l10n('workbench.ui.bi-payback', 'CAC payback months'), e.paybackMonths !== null ? `${e.paybackMonths} mo` : '—'],
            [l10n('workbench.ui.bi-ndr', 'Net dollar retention'), fmtPct(e.netDollarRetentionPct)],
            [l10n('workbench.ui.bi-burn-multiple', 'Burn multiple'), fmtMult(e.burnMultiple)],
            [l10n('workbench.ui.bi-category-share', 'Category market share'), m.selfSharePct !== null ? `${m.selfSharePct}% (#${m.selfRank})` : '—'],
            [l10n('workbench.ui.bi-revenue-at-risk', 'Funnel revenue at risk'), fmtMoney(f.totalRevenueAtRiskUsd)],
            [l10n('workbench.ui.bi-recoverable-rev', 'Recoverable funnel revenue'), fmtMoney(f.totalRecoverableRevenueUsd)],
            [l10n('workbench.ui.bi-active-commands', 'Bounded commands queued'), fmtNum(snap.commands.length)],
        ]));

        const signalsSection = biSection('signals', l10n('workbench.ui.bi-market-signals', 'Active market and revenue signals'),
            snap.signals.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-metric', 'Metric'),
                    l10n('workbench.ui.bi-col-direction', 'Direction'),
                    l10n('workbench.ui.bi-col-latest', 'Latest'),
                    l10n('workbench.ui.bi-col-change', 'Change'),
                    l10n('workbench.ui.bi-col-provenance', 'Provenance'),
                ], snap.signals.map(s => ({
                    attrs: { 'data-bi-signal': s.id },
                    cells: [s.name, s.direction, fmtNum(s.latestValue), fmtPct(s.deltaPct), provenanceLabel(s.provenance.status)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-signals', 'No trend signals detected yet.')));

        const channelsSection = biSection('channels', l10n('workbench.ui.bi-channel-mix', 'Acquisition channel contribution'),
            snap.channelMix.channels.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-channel', 'Channel'),
                    l10n('workbench.ui.bi-col-spend', 'Spend'),
                    l10n('workbench.ui.bi-col-revenue', 'Revenue'),
                    l10n('workbench.ui.bi-col-roas', 'ROAS'),
                    l10n('workbench.ui.bi-col-cac', 'CAC'),
                    l10n('workbench.ui.bi-col-contribution', 'Net contribution'),
                ], snap.channelMix.channels.map(c => ({
                    attrs: { 'data-bi-channel': c.id },
                    cells: [c.name, fmtMoney(c.spendUsd), fmtMoney(c.revenueUsd), fmtMult(c.roas), fmtMoney(c.cacUsd), fmtMoney(c.contributionUsd)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-channels', 'No acquisition channels declared.')));

        return [kpis, signalsSection, channelsSection];
    }

    function renderMarket(snap) {
        const m = snap.market;
        const summary = biSection('market-summary', l10n('workbench.ui.bi-category-radar', 'Category and competitor radar'),
            facts([
                [l10n('workbench.ui.bi-category', 'Category'), `${m.category.name} (${m.category.region})`],
                [l10n('workbench.ui.bi-lens', 'Intelligence lens'), m.category.lens],
                [l10n('workbench.ui.bi-category-rev', 'Category monthly revenue'), fmtMoney(m.totalMonthlyRevenueUsd)],
                [l10n('workbench.ui.bi-concentration', 'Market concentration (HHI)'), `${m.hhi} (${m.concentration})`],
            ]),
            m.competitors.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-rank', 'Rank'),
                    l10n('workbench.ui.bi-col-competitor', 'Competitor'),
                    l10n('workbench.ui.bi-col-est-rev', 'Estimated monthly revenue'),
                    l10n('workbench.ui.bi-col-share', 'Share'),
                    l10n('workbench.ui.bi-col-provenance', 'Provenance'),
                ], m.competitors.map(c => ({
                    attrs: { 'data-bi-competitor': c.id, 'data-self': c.isSelf ? 'yes' : 'no' },
                    cells: [`#${c.rank}`, c.isSelf ? `${c.name} ★` : c.name, fmtMoney(c.estimatedMonthlyRevenueUsd), fmtPct(c.sharePct), provenanceLabel(c.provenance.status)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-competitors', 'No competitors tracked in this category yet.')));

        const pricing = biSection('pricing', l10n('workbench.ui.bi-pricing-moves', 'Competitor pricing moves'),
            snap.pricing.moves.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-competitor', 'Competitor'),
                    l10n('workbench.ui.bi-col-plan', 'Plan'),
                    l10n('workbench.ui.bi-col-price-change', 'Price change'),
                    l10n('workbench.ui.bi-col-provenance', 'Provenance'),
                ], snap.pricing.moves.map(p => ({
                    cells: [p.competitor, p.plan, `${fmtMoney(p.oldPriceUsd)} → ${fmtMoney(p.newPriceUsd)} (${fmtPct(p.pctChange)})`, provenanceLabel(p.provenance.status)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-pricing-moves', 'No competitor pricing moves recorded.')));

        const filteredDs = datasetFilter === 'all' ? snap.datasets : filterDatasets(snap.datasets, { status: datasetFilter });
        const filterBar = h('div', { class: 'tp-row', 'data-bi-dataset-filters': '' },
            DATASET_FILTER_KEYS.map(st =>
                button(st === 'all' ? l10n('workbench.ui.bi-filter-all', 'All') : provenanceLabel(st), () => {
                    datasetFilter = st;
                    render();
                }, { class: datasetFilter === st ? 'primary' : 'quiet', 'data-bi-ds-filter': st }),
            ),
        );
        const datasets = biSection('datasets', l10n('workbench.ui.bi-dataset-browser', 'Intelligence dataset browser'),
            filterBar,
            filteredDs.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-dataset', 'Dataset'),
                    l10n('workbench.ui.bi-col-lens', 'Lens'),
                    l10n('workbench.ui.bi-col-cadence', 'Cadence'),
                    l10n('workbench.ui.bi-col-provenance', 'Provenance'),
                ], filteredDs.map(d => ({
                    attrs: { 'data-bi-dataset': d.id },
                    cells: [d.name, d.lens, d.cadence, provenanceLabel(d.provenance.status)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-datasets', 'No datasets match the selected provenance filter.')));

        return [summary, pricing, datasets];
    }

    function renderFunnels(snap) {
        const f = snap.funnel;
        const funnelSec = biSection('funnel', l10n('workbench.ui.bi-revenue-funnel', 'Revenue funnel and dollars at risk'),
            facts([
                [l10n('workbench.ui.bi-overall-conv', 'Overall conversion'), fmtPct(f.overallConversionRatePct)],
                [l10n('workbench.ui.bi-observed-rev', 'Observed funnel revenue'), fmtMoney(f.observedRevenueUsd)],
                [l10n('workbench.ui.bi-revenue-at-risk', 'Funnel revenue at risk'), fmtMoney(f.totalRevenueAtRiskUsd)],
                [l10n('workbench.ui.bi-recoverable-rev', 'Recoverable funnel revenue'), fmtMoney(f.totalRecoverableRevenueUsd)],
            ]),
            f.steps.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-step', 'Step'),
                    l10n('workbench.ui.bi-col-visitors', 'Visitors'),
                    l10n('workbench.ui.bi-col-step-conv', 'Step conversion'),
                    l10n('workbench.ui.bi-col-at-risk', 'Dollars at risk'),
                    l10n('workbench.ui.bi-col-recoverable', 'Recoverable'),
                ], f.steps.map(st => ({
                    attrs: { 'data-bi-funnel-step': st.id, 'data-biggest-leak': st.id === f.biggestLeakStepId ? 'yes' : 'no' },
                    cells: [
                        st.id === f.biggestLeakStepId ? l10n('workbench.ui.bi-step-biggest-leak', '{name} (biggest leak)', { name: st.name }) : st.name,
                        fmtNum(st.visitors),
                        fmtPct(st.conversionRatePct),
                        fmtMoney(st.revenueAtRiskUsd),
                        fmtMoney(st.recoverableRevenueUsd),
                    ],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-funnel', 'No funnel steps configured.')));

        const opps = snap.sessionOpportunities.opportunities;
        const sessionsSec = biSection('sessions', l10n('workbench.ui.bi-session-opps', 'AI session readings tied to revenue'),
            opps.length
                ? h('ul', { 'data-bi-opportunities': '' }, opps.map(opp => h('li', { 'data-bi-opp': opp.id },
                    h('strong', {}, l10n('workbench.ui.bi-opp-heading', '{path} · {loss}/mo', { path: opp.path, loss: fmtMoney(opp.estimatedMonthlyLossUsd) })),
                    h('p', {}, opp.summary || opp.findingKind),
                    h('p', { class: 'muted' }, opp.recommendedFix),
                    button(l10n('workbench.ui.bi-create-command', 'Create bounded command'), () => createFixCommand(opp), { class: 'quiet', 'data-bi-create-cmd': opp.id }),
                )))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-sessions', 'No AI session opportunities recorded.')));

        const expsSec = biSection('experiments', l10n('workbench.ui.bi-experiments', 'Revenue experiments (RPV lift)'),
            snap.experiments.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-experiment', 'Experiment'),
                    l10n('workbench.ui.bi-col-rpv', 'Control vs variant RPV'),
                    l10n('workbench.ui.bi-col-annual-impact', 'Annualized impact'),
                    l10n('workbench.ui.bi-col-confidence', 'Confidence'),
                    l10n('workbench.ui.bi-col-decision', 'Decision'),
                ], snap.experiments.map(ex => ({
                    attrs: { 'data-bi-exp': ex.id },
                    cells: [ex.name, `${fmtMoneyPrecise(ex.control.rpvUsd)} → ${fmtMoneyPrecise(ex.variant.rpvUsd)}`, fmtMoney(ex.estimatedAnnualImpactUsd), fmtPct(ex.confidencePct), ex.decision],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-experiments', 'No revenue experiments tracked yet.')));

        const cmdSec = biSection('commands', l10n('workbench.ui.bi-commands', 'Bounded business commands'),
            snap.commands.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-command', 'Command'),
                    l10n('workbench.ui.bi-col-risk', 'Risk'),
                    l10n('workbench.ui.bi-col-policy', 'Approval'),
                    l10n('workbench.ui.bi-col-limit', 'Spend limit'),
                    l10n('workbench.ui.bi-col-impact', 'Expected impact'),
                ], snap.commands.map(c => ({
                    attrs: { 'data-bi-cmd': c.id },
                    cells: [c.title, c.riskClass, c.approvalPolicy, fmtMoney(c.spendLimitUsd), fmtMoney(c.expectedImpactUsd)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-commands', 'No bounded commands queued yet.')));

        return [funnelSec, sessionsSec, expsSec, cmdSec];
    }

    function renderTelemetry(snap) {
        const t = snap.telemetry.telemetrySummary;
        const b = snap.telemetry.businessRollup;
        const note = h('p', { class: 'muted' }, l10n('workbench.ui.bi-telemetry-note', 'Developer instrumentation is a secondary ingestion layer rolled up into the business scorecards and revenue funnels above.'));
        const summary = biSection('telemetry-summary', l10n('workbench.ui.bi-telemetry-summary', 'Instrumentation summary'),
            note,
            facts([
                [l10n('workbench.ui.bi-total-events', 'Total captured events'), fmtNum(t.totalEvents)],
                [l10n('workbench.ui.bi-unique-sessions', 'Unique sessions'), fmtNum(t.uniqueSessions)],
                [l10n('workbench.ui.bi-pageviews', 'Pageviews'), fmtNum(t.pageviews)],
                [l10n('workbench.ui.bi-rage-clicks', 'Rage clicks'), fmtNum(t.rageClicks)],
                [l10n('workbench.ui.bi-dead-clicks', 'Dead clicks'), fmtNum(t.deadClicks)],
                [l10n('workbench.ui.bi-js-errors', 'Errors'), `${fmtNum(t.errors)} (${fmtPct(t.errorRatePct)})`],
                [l10n('workbench.ui.bi-p95-latency', 'p95 latency'), t.p95LatencyMs !== null ? `${t.p95LatencyMs} ms` : '—'],
                [l10n('workbench.ui.bi-rev-per-session', 'Observed revenue per session'), fmtMoneyPrecise(b.revenuePerSessionUsd)],
            ]));

        const hotspots = biSection('telemetry-hotspots', l10n('workbench.ui.bi-friction-hotspots', 'Friction hotspots'),
            b.frictionHotspots.length
                ? dataTable([
                    l10n('workbench.ui.bi-col-path', 'Path'),
                    l10n('workbench.ui.bi-col-pageviews', 'Pageviews'),
                    l10n('workbench.ui.bi-col-rage', 'Rage clicks'),
                    l10n('workbench.ui.bi-col-errors', 'Errors'),
                    l10n('workbench.ui.bi-col-rev-drag', 'Estimated revenue drag'),
                ], b.frictionHotspots.map(r => ({
                    cells: [r.path, fmtNum(r.pageviews), fmtNum(r.rageClicks), fmtNum(r.errors), fmtMoney(r.estimatedRevenueDragUsd)],
                })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.bi-no-hotspots', 'No friction hotspots detected in captured events.')));

        return [summary, hotspots];
    }

    function render() {
        if (stopped || !currentSnapshot) return;
        const snap = currentSnapshot;
        const tabs = [
            ['overview', l10n('workbench.ui.bi-tab-overview', 'Executive overview')],
            ['market', l10n('workbench.ui.bi-tab-market', 'Market and competitors')],
            ['funnels', l10n('workbench.ui.bi-tab-funnels', 'Funnels and AI sessions')],
            ['telemetry', l10n('workbench.ui.bi-tab-telemetry', 'Instrumentation and events')],
        ];
        const nav = h('nav', { class: 'tp-row', 'data-bi-tabs': '' }, tabs.map(([id, label]) =>
            button(label, () => {
                activeTab = id;
                ctx.onState?.({ ...(ctx.state ?? {}), tab: id });
                render();
            }, { class: activeTab === id ? 'primary' : 'quiet', 'data-bi-tab': id }),
        ));

        const body = activeTab === 'market'
            ? renderMarket(snap)
            : activeTab === 'funnels'
                ? renderFunnels(snap)
                : activeTab === 'telemetry'
                    ? renderTelemetry(snap)
                    : renderOverview(snap);

        root.dataset.state = 'ready';
        root.dataset.tab = activeTab;
        root.replaceChildren(
            h('header', {}, h('h2', { 'data-bi-name': '' }, `${snap.profile.name} · ${snap.profile.category}`), editRaw()),
            nav,
            ...body,
        );
    }

    function draw(bytes) {
        if (stopped) return;
        const { doc, snapshot, problems } = parseBusinessWorkspace(decode(bytes));
        if (!snapshot) {
            root.dataset.state = 'invalid';
            root.replaceChildren(
                h('h2', {}, l10n('workbench.ui.bi-invalid', 'Business intelligence workspace needs attention')),
                notice(l10n('workbench.ui.bi-invalid-detail', 'This file does not declare a valid business intelligence workspace.'), 'error'),
                h('ul', {}, problems.map(p => h('li', {}, p))),
                editRaw(),
            );
            return;
        }
        currentDoc = doc;
        currentSnapshot = snapshot;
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
                root.replaceChildren(notice(l10n('workbench.ui.bi-read-failed', 'The business intelligence file could not be read. Reopen it to try again.'), 'error'));
            }
        }
    });
    return () => { stopped = true; stopWatch?.(); root.remove(); };
}
