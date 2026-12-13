/**
 * One scout's comparison, opened from its file (`<name>.scout.tsx`, `.py`, `.rs`; docs/scouts.md, docs/formats.md § a
 * scout's comparison): the configurations it measures (the incumbent, the one in use today, and the candidates), the
 * workloads and their cases, the judges, the rules of the verdict, what one run costs in calls, and what its runs found:
 * the newest run's verdicts, each candidate against the incumbent on each workload, read from the run's records beside
 * the file (`results/<stem>/<run>.jsonl`, `scout.verdict` and `scout.call`, appended by scripts/workbench/scout.mjs).
 *
 * Every edit is written into the scout's code at once as the smallest edit (surface-kit.js codeSurface); its code is
 * "View code" in the pane's ⋯. A workload's cases are usually computed (`{KNOWLEDGE.map(…)}` over a file beside it),
 * so they are shown and counted, never written here. A verdict is the record's, as the runner decided it
 * (packages/domain/world/scouts.js `decide`); nothing here decides one.
 */
import { h, tool } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { SCOUT_DEFAULTS, AXES, settingsOf, incumbentOf, planCalls } from '../../../domain/world/scouts.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, addRow, fileLink, none, unknown } from './surface-kit.js';
import { dirOf } from './plan-shared.js';

const SCOUT = codeFile('\\.scout', 'i');
const dec = new TextDecoder();
const RULES = ['margin', 'relativeMargin', 'errorFloor', 'minCalls', 'minCases', 'resamples', 'alpha', 'maxCases'];
const TONE = { dominates: 'good', equivalent: 'good', frontier: '', undecided: '', dominated: 'warn', 'not-comparable': 'warn' };

function mountScout(container, file, ctx) {
    // The runs beside the file, oldest first, and the newest one's records. null: being read.
    let runs = null, newest = null;

    async function readRuns(s) {
        const stem = s.path.split('/').pop().replace(/\.scout\.[a-z]+$/i, '');
        const folder = [dirOf(s.path), 'results', stem].filter(Boolean).join('/');
        const entries = await ctx.source?.list?.(folder).catch(() => []) ?? [];
        runs = entries.filter(e => e.kind !== 'directory' && e.name.endsWith('.jsonl')).map(e => `${folder}/${e.name}`).sort();
        s.draw();
        if (!runs.length)
            return;
        const at = runs[runs.length - 1], f = await ctx.source?.read?.(at).catch(() => null);
        const records = [];
        // A line cut short by a stopped run is not a record.
        for (const line of f ? dec.decode(f.bytes).split('\n') : [])
            try { if (line.trim()) records.push(JSON.parse(line)); } catch { /* cut short */ }
        newest = {
            path: at, run: at.split('/').pop().replace(/\.jsonl$/, ''),
            verdicts: records.filter(r => r.class === 'scout.verdict').map(r => r.data),
            calls: records.filter(r => r.class === 'scout.call').map(r => r.data),
        };
        s.draw();
    }

    function render(s) {
        const d = s.doc, list = s.list, set = settingsOf(d);
        const confs = list('configurations'), workloads = list('workloads');
        const incumbent = confs.length ? incumbentOf({ configurations: confs }) : null;
        let planned = null;
        try { planned = planCalls({ ...d, configurations: confs, workloads: workloads.map(w => ({ ...w, cases: Array.isArray(w.cases) ? w.cases : [] })) }).length; }
        catch { planned = null; }
        const head = surfaceHead({
            glyph: 'telescope', title: d.title || s.path.split('/').pop().replace(/\.scout\.[a-z]+$/i, ''), data: { 'data-scout-title': '' },
            sub: incumbent ? l10n('workbench.ui.scout-sub', '{n, plural, one {# candidate} other {# candidates}} against {incumbent}', { n: Math.max(0, confs.length - 1), incumbent: incumbent.id }) : null,
            chips: [
                d.budget !== undefined ? chip(l10n('workbench.ui.scout-budget-chip', 'At most {usd} USD a run', { usd: d.budget }), { glyph: 'wallet' }) : null,
                planned !== null ? chip(l10n('workbench.ui.scout-planned', '{n, plural, one {# call} other {# calls}} a run', { n: planned }), { glyph: 'chat', title: l10n('workbench.ui.scout-planned-why', 'Every configuration on every chosen case, {repeats} times; an undecided workload grows while the budget lasts', { repeats: set.repeats }), data: { 'data-planned': planned } }) : null,
                runs ? chip(l10n('workbench.ui.scout-n-runs', '{n, plural, one {# run} other {# runs}}', { n: runs.length }), { glyph: 'history' }) : null,
            ],
        });

        const about = card('about', 'telescope', l10n('workbench.ui.scout-section-about', 'The comparison'),
            field(l10n('workbench.ui.scout-title', 'Title'), d.title, v => v && s.set('title', v), { data: 'title' }),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.scout-budget', 'Budget, USD a run'), d.budget, v => s.set('budget', v), { kind: 'number', data: 'budget' }),
                field(l10n('workbench.ui.scout-repeats', 'Repeats of each case'), d.repeats, v => s.set('repeats', v), { kind: 'number', data: 'repeats', placeholder: String(SCOUT_DEFAULTS.repeats) }),
                field(l10n('workbench.ui.scout-seed', 'Seed'), d.seed, v => s.set('seed', v), { kind: 'number', data: 'seed', placeholder: String(SCOUT_DEFAULTS.seed) })));

        const configurations = card('configurations', 'bot', l10n('workbench.ui.scout-section-configurations', 'What it measures'),
            confs.length ? table([l10n('workbench.ui.scout-conf', 'Configuration'), l10n('workbench.ui.scout-model', 'Model'), l10n('workbench.ui.scout-effort', 'Effort'), l10n('workbench.ui.scout-harness', 'Called by'), ''],
                confs.map((c, i) => ({ data: { 'data-configuration': c.id }, cells: [
                    h('span', { class: 'ds-line' }, h('strong', {}, c.id), c === incumbent ? chip(l10n('workbench.ui.scout-incumbent', 'In use today'), { glyph: 'pin', tone: 'good', data: { 'data-incumbent': '' } }) : null),
                    h('code', {}, c.model),
                    field(l10n('workbench.ui.scout-effort-of', 'The effort of {id}', { id: c.id }), c.effort, v => s.setIn('configurations', i, 'effort', v), { data: `configurations.${i}.effort`, placeholder: l10n('workbench.ui.scout-effort-default', 'The model\'s') }),
                    c.harness ?? 'api',
                    h('span', { class: 'toolbar' },
                        c === incumbent ? null : tool('pin', l10n('workbench.ui.scout-make-incumbent', 'Make {id} the one in use today', { id: c.id }), () => s.write({ ...d, configurations: confs.map(x => (x === c ? { ...x, incumbent: true } : (({ incumbent: _, ...rest }) => rest)(x))) })),
                        removeTool(c.id, () => s.remove('configurations', i)))] })))
                : none(l10n('workbench.ui.scout-no-configurations', 'No configuration yet: a comparison needs the one in use today and a candidate.')),
            addRow(l10n('workbench.ui.scout-add-configuration', 'Add a candidate'), [[l10n('workbench.ui.scout-conf', 'Configuration'), 'haiku'], [l10n('workbench.ui.scout-model', 'Model'), 'anthropic/claude-haiku-5-5']],
                ([id, model]) => model && !confs.some(c => c.id === id) && s.add('configurations', { id, model })));

        const work = card('workloads', 'list', l10n('workbench.ui.scout-section-workloads', 'On what'),
            workloads.length ? h('ul', { class: 'ds-list', 'data-workloads': '' }, workloads.map(w => {
                const cases = Array.isArray(w.cases) ? w.cases : [];
                const from = {};
                for (const c of cases)
                    from[c.from ?? '?'] = (from[c.from ?? '?'] ?? 0) + 1;
                return h('li', { class: 'ds-sub', 'data-workload': w.id, 'data-cases': cases.length },
                    h('div', { class: 'ds-line' }, h('strong', {}, w.title ?? w.id),
                        chip(l10n('workbench.ui.scout-n-cases', '{n, plural, one {# case} other {# cases}}', { n: cases.length }), { glyph: 'list' }),
                        chip(l10n('workbench.ui.scout-sample', '{n} a run', { n: Math.min(cases.length, w.sample ?? set.sample, set.maxCases) }), { title: l10n('workbench.ui.scout-sample-why', 'The cases a run starts with, chosen by the seed') }),
                        ...(Array.isArray(w.needs) ? w.needs : []).map(n => chip(l10n('workbench.ui.scout-needs', 'Needs {what}', { what: n }), { glyph: 'checks' }))),
                    Object.keys(from).length ? h('p', { class: 'muted' }, Object.entries(from).map(([k, n]) => `${n} ${k}`).join(' · ')) : null);
            })) : none(l10n('workbench.ui.scout-no-workloads', 'No workload yet.')),
            list('judges').length ? h('p', { class: 'ds-line', 'data-judges': '' }, icon('checks', 12), l10n('workbench.ui.scout-judges', 'A rubric goes to a panel of judges from other model makers:'), ' ',
                list('judges').map(j => chip(j.model, { glyph: 'brain', data: { 'data-judge': j.model } }))) : null);

        const rules = card('rules', 'adjust', l10n('workbench.ui.scout-section-rules', 'The rules of the verdict'),
            h('div', { class: 'tp-row ds-wrap' }, RULES.map(k => field(({
                margin: l10n('workbench.ui.scout-margin', 'Margin, points of quality'),
                relativeMargin: l10n('workbench.ui.scout-relative-margin', 'Margin of cost and latency, a share'),
                errorFloor: l10n('workbench.ui.scout-error-floor', 'Most errors allowed, a share'),
                minCalls: l10n('workbench.ui.scout-min-calls', 'Calls before errors count'),
                minCases: l10n('workbench.ui.scout-min-cases', 'Cases a verdict needs'),
                resamples: l10n('workbench.ui.scout-resamples', 'Bootstrap resamples'),
                alpha: l10n('workbench.ui.scout-alpha', 'Level (alpha)'),
                maxCases: l10n('workbench.ui.scout-max-cases', 'Most cases a workload grows to'),
            })[k], d[k], v => s.set(k, v), { kind: 'number', data: k, placeholder: String(SCOUT_DEFAULTS[k]) }))),
            h('p', { class: 'muted' }, l10n('workbench.ui.scout-rules-why', 'An empty field takes the default shown in it. A candidate dominates when it is better on one axis and worse on none beyond its margin.')));

        const found = card('results', 'chart', l10n('workbench.ui.scout-section-results', 'What it found'),
            runs === null ? none(l10n('workbench.ui.scout-finding-runs', 'Reading its runs…'))
                : !runs.length ? none(l10n('workbench.ui.scout-no-runs', 'It has not run yet. A run appends its records to results/ beside this file.'))
                    : newest === null ? none(l10n('workbench.ui.scout-reading-run', 'Reading the newest run…'))
                        : h('div', { 'data-run': newest.run },
                            h('p', { class: 'ds-line' }, icon('history', 12), l10n('workbench.ui.scout-newest', 'The newest run:'), ' ', fileLink(s, newest.path),
                                newest.calls.length ? h('span', { class: 'muted' }, l10n('workbench.ui.scout-run-calls', '{n, plural, one {# call} other {# calls}}, {usd} USD', { n: newest.calls.length, usd: newest.calls.reduce((a, c) => a + (Number(c.usd) || 0), 0).toFixed(4) })) : null),
                            newest.verdicts.length ? table([l10n('workbench.ui.scout-candidate', 'Candidate'), l10n('workbench.ui.scout-workload', 'Workload'), l10n('workbench.ui.scout-verdict', 'Verdict'), ...AXES.map(a => ({ quality: l10n('workbench.ui.scout-axis-quality', 'Quality'), cost: l10n('workbench.ui.scout-axis-cost', 'Cost'), latency: l10n('workbench.ui.scout-axis-latency', 'Latency'), reliability: l10n('workbench.ui.scout-axis-reliability', 'Reliability') })[a]), l10n('workbench.ui.scout-cases', 'Cases')],
                                newest.verdicts.map(v => ({ data: { 'data-verdict': `${v.workload}:${v.candidate}` }, cells: [
                                    l10n('workbench.ui.scout-against', '{candidate} against {incumbent}', { candidate: v.candidate, incumbent: v.incumbent }), v.workload,
                                    chip(v.verdict, { tone: TONE[v.verdict] ?? '', title: v.reason ?? v.verdict, data: { 'data-call': v.verdict } }),
                                    ...AXES.map(a => (v.axes?.[a]?.call ? h('span', { class: v.axes[a].call === 'better' ? '' : 'muted', title: `${v.axes[a].delta ?? ''}` }, v.axes[a].call) : unknown(l10n('workbench.ui.scout-axis-unknown', 'Not measured in this run')))),
                                    String(v.cases ?? ''),
                                ] })))
                                : none(l10n('workbench.ui.scout-no-verdicts', 'The newest run has no verdict yet: it stopped before deciding, or is still running.'))));

        return [head, about, found, configurations, work, rules];
    }

    return codeSurface(container, file, ctx, { id: 'scout', render, ready: readRuns });
}

export default {
    id: 'scout', name: 'Scout', icon: 'telescope', extensions: [], match: path => SCOUT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountScout(container, file, ctx),
};
