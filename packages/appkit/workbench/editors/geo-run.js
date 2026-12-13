/**
 * A geo project's run, opened (`<name>.simulation`, docs/formats.md § a geo project's documents and records): the run
 * read as a comparison of the baseline and the scenario (docs/matrix/planning.md § reading a comparison).
 *
 *   the question  the scenario it ran, its status and when, its draws
 *   comparison    a row per place and quantity: the baseline, the scenario (the median of the draws), the 10th to
 *                 90th percentile when the model drew it, the change, the unit; a row with no spread is the data's
 *                 own number, and says so
 *   why           the steps the model attributes the result to (its causal trace)
 *   sources       one line per dataset it read: source, address, licence, when it was read, the rows it used
 *   assumptions   what the model assumed, and what it does not know (as its file said them when it ran)
 *   warnings      what the run itself said
 *
 * A run is recorded data, written by the run: this surface reads it and writes nothing. The same reading is the
 * geoeconomics applet's `comparisonOf` (planning/compare.ts), which the MCP tool and the api answer with.
 */
import { h, tool } from '../dom.js';
import { l10n } from '../i18n.js';
import { surfaceHead, chip, card, table, none } from './surface-kit.js';

const RUN = /\.simulation$/i;
const dec = new TextDecoder();
const list = v => (Array.isArray(v) ? v : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** A number for a person: grouped thousands, about three significant figures. */
export function formatNumber(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    // Grouped by commas here, not by the environment's locale: the run's words are English (docs/matrix/planning.md).
    const a = Math.abs(v), digits = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
    const [whole, frac = ''] = a.toFixed(digits).split('.');
    const tail = frac.replace(/0+$/, '');
    return `${v < 0 && Number(a.toFixed(digits)) !== 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${tail ? `.${tail}` : ''}`;
}

/** A row's place in words: its label, a geo: URI's coordinates, a link's two ends, else its id. */
export function placeOf(d) {
    if (d.label) return d.label;
    const e = String(d.entity ?? '');
    const g = /^geo:(-?[\d.]+),(-?[\d.]+)/.exec(e);
    if (g) return `${Number(g[1]).toFixed(4)}, ${Number(g[2]).toFixed(4)}`;
    if (e.startsWith('link:')) return e.slice(5).split('>').map(x => placeOf({ entity: x })).join(' → ');
    if (e.startsWith('lane:')) return l10n('workbench.ui.geo-run-lane', 'Lane {lane}', { lane: e.slice(5) });
    return e.replace(/^(country|plant):/, '');
}

/** The comparison rows of a run's record (its `output.deltas`). */
export function comparisonRows(sim) {
    return list(obj(sim.output).deltas).map(d => ({
        place: placeOf(d), variable: d.variable, unit: d.unit ?? '', baseline: d.baseline, scenario: d.scenario,
        low: d.low, high: d.high, change: d.scenario - d.baseline,
    }));
}

function render(container, file, ctx) {
    let doc;
    try {
        doc = JSON.parse(dec.decode(file.bytes));
    }
    catch (e) {
        container.append(h('div', { class: 'ev-flow ds-view geo-run-view' }, none(l10n('workbench.ui.geo-run-unreadable', 'This run cannot be read: {message}', { message: e.message }))));
        return;
    }
    const sim = obj(doc.data);
    const rows = comparisonRows(sim);
    const draws = sim.draws ?? 1;
    const scenario = String(sim.scenarioPath ?? '');
    const head = surfaceHead({
        glyph: 'globe', title: scenario.split('/').slice(-2, -1)[0] || doc.name || file.name, data: { 'data-geo-run': sim.status ?? '' },
        sub: l10n('workbench.ui.geo-run-sub', 'A run of {scenario}, started {started}', { scenario: scenario.split('/').pop(), started: String(sim.startedAt ?? '').slice(0, 16).replace('T', ' ') }),
        chips: [chip(String(sim.status ?? '?'), { tone: sim.status === 'complete' ? 'ok' : sim.status === 'failed' ? 'warn' : undefined }),
            chip(l10n('workbench.ui.geo-run-draws', '{n, plural, one {# draw} other {# draws}}', { n: draws }), { glyph: 'scatter' })],
        tools: [scenario && ctx.openFile ? tool('file', l10n('workbench.ui.geo-run-open-scenario', 'Open the scenario'), () => ctx.openFile(scenario), { 'data-open-scenario': scenario }) : null],
    });
    const spread = r => (r.low !== undefined && r.high !== undefined
        ? h('span', { 'data-spread': `${r.low}..${r.high}` }, l10n('workbench.ui.geo-run-spread', '{low} to {high}', { low: formatNumber(r.low), high: formatNumber(r.high) }))
        : h('span', { class: 'muted', 'data-spread': '' }, l10n('workbench.ui.geo-run-no-spread', 'No spread')));
    const comparison = card('comparison', 'columns', l10n('workbench.ui.geo-run-comparison', 'Baseline and scenario'),
        rows.length ? table([l10n('workbench.ui.geo-run-place', 'Place'), l10n('workbench.ui.geo-run-quantity', 'Quantity'), l10n('workbench.ui.geo-run-baseline', 'Baseline'), l10n('workbench.ui.geo-run-scenario', 'Scenario'), l10n('workbench.ui.geo-run-range', '10th–90th percentile'), l10n('workbench.ui.geo-run-change', 'Change'), l10n('workbench.ui.geo-run-unit', 'Unit')],
            rows.map(r => ({ data: { 'data-row': `${r.place}/${r.variable}` }, cells: [r.place, r.variable, formatNumber(r.baseline), formatNumber(r.scenario), spread(r), `${r.change > 0 ? '+' : ''}${formatNumber(r.change)}`, r.unit] })))
            : none(l10n('workbench.ui.geo-run-no-rows', 'The run computed nothing: its warnings say why.')),
        h('p', { class: 'muted' }, l10n('workbench.ui.geo-run-spread-note', 'The scenario is the median of {n, plural, one {# draw} other {# draws}} of the uncertain parameters. A row with no spread is the data\'s own number, or follows from it with no uncertain parameter.', { n: draws })));
    const lines = (id, glyph, title, xs, empty) => card(id, glyph, title, xs.length ? h('ul', { class: 'geo-run-lines', [`data-${id}`]: String(xs.length) }, xs.map(x => h('li', {}, x))) : none(empty));
    const causal = list(obj(sim.output).causal).map(c => `${c.step} (${c.via})`);
    container.append(h('div', { class: 'ev-flow ds-view geo-run-view', 'data-surface': 'geo-run', 'data-geo-run-rows': String(rows.length) },
        head,
        comparison,
        lines('why', 'path', l10n('workbench.ui.geo-run-why', 'Why'), causal, l10n('workbench.ui.geo-run-no-why', 'The model gave no steps.')),
        lines('sources', 'library', l10n('workbench.ui.geo-run-sources', 'Sources'), list(sim.citations), l10n('workbench.ui.geo-run-no-sources', 'It read no dataset.')),
        lines('assumptions', 'list', l10n('workbench.ui.geo-run-assumptions', 'Assumptions'), list(sim.assumptions), l10n('workbench.ui.geo-run-no-assumptions', 'The run recorded no assumption.')),
        lines('unknowns', 'question', l10n('workbench.ui.geo-run-unknowns', 'What the model does not know'), list(sim.limitations), l10n('workbench.ui.geo-run-no-unknowns', 'The run recorded no limitation.')),
        list(sim.warnings).length ? lines('warnings', 'info', l10n('workbench.ui.geo-run-warnings', 'Warnings'), list(sim.warnings), '') : null));
}

export default {
    id: 'geo-run', name: 'Geo run', icon: 'globe', extensions: [], match: path => RUN.test(String(path ?? '')), defaults: true, capabilities: { edit: false },
    async mount(container, file, ctx) {
        render(container, file, ctx);
        return () => { };
    },
};
