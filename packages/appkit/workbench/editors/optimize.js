/**
 * An optimization of generated media, opened from its file (`<name>.optimize.tsx`; docs/optimization.md): the brief,
 * how a reader meets the text (the glance), the three objectives with their evaluators and gates, the selection rule
 * and the budget; and the newest run beside the file: each candidate as the judge saw it, its three objectives side
 * by side (never one score), and the winner with the rule's reason.
 *
 * Every edit is written into the file's code at once as one attribute (surface-kit.js codeSurface); its code is "View
 * code" in the pane's ⋯. A run is made by `commandagi optimize <file>` (the host's runner), never by this view.
 */
import { h } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { entriesOf, OBJECTIVES } from '../../../domain/world/optimize.js';
import { codeSurface, surfaceHead, chip, card, field, choice, table, none } from './surface-kit.js';

const OPTIMIZE = codeFile('\\.optimize', 'i');
const folderOf = p => p.split('/').slice(0, -1).join('/');
const join = (...xs) => xs.filter(Boolean).join('/');
const shown = x => (x == null ? l10n('workbench.ui.optimize-unmeasured', 'Unmeasured') : x.toFixed(2));
const OBJECTIVE_NAMES = () => ({ quality: l10n('workbench.ui.optimize-quality', 'Quality'), distribution: l10n('workbench.ui.optimize-distribution', 'Distribution'), impact: l10n('workbench.ui.optimize-impact', 'Impact') });

/** The newest run of this file beside it: its entries and its folder, or null. */
async function lastRun(s) {
    const runs = join(folderOf(s.path), 'runs');
    const name = s.path.split('/').pop();
    const dirs = (await s.ctx.source?.list?.(runs).catch(() => []) ?? []).filter(e => e.kind === 'directory').map(e => e.name).sort().reverse();
    const text = async p => { const f = await s.ctx.source.read(p).catch(() => null); return f?.bytes ? new TextDecoder().decode(f.bytes) : null; };
    for (const d of dirs.slice(0, 20)) {
        const meta = JSON.parse(await text(join(runs, d, 'run.json')) ?? 'null');
        if (meta?.of !== name || meta?.simulator?.driver !== 'optimize') continue;
        const strands = (await s.ctx.source.list(join(runs, d, 'streams')).catch(() => [])).filter(e => e.name.startsWith('experiment@'));
        const lines = [];
        for (const st of strands)
            for (const l of (await text(join(runs, d, 'streams', st.name, 'records.jsonl')) ?? '').split('\n'))
                if (l.trim()) lines.push(JSON.parse(l));
        return { dir: join(runs, d), id: d, entries: entriesOf(lines.sort((a, b) => String(a.hlc).localeCompare(String(b.hlc)))) };
    }
    return null;
}

function runCard(s, run) {
    if (!run) return card('run', 'history', l10n('workbench.ui.optimize-last-run', 'Last run'), none(l10n('workbench.ui.optimize-no-run', 'No run yet: commandagi optimize runs this file and records each step beside it.')));
    const sel = run.entries.find(e => e.event === 'experiment.selection');
    const end = run.entries.find(e => e.event === 'experiment.end');
    const shots = new Map(run.entries.filter(e => e.event === 'experiment.execution' && e.file).map(e => [e.candidate, join(run.dir, e.file)]));
    const names = OBJECTIVE_NAMES();
    const rows = run.entries.filter(e => e.event === 'experiment.candidate').map(c => {
        const r = sel?.table.find(x => x.candidate === c.candidate) ?? {};
        const img = h('img', { class: 'optimize-shot', alt: c.text, 'data-shot': c.candidate });
        const p = shots.get(c.candidate);
        if (p) void s.ctx.source.read(p).then(f => { if (f?.bytes) img.src = URL.createObjectURL(new Blob([f.bytes], { type: 'image/png' })); }, () => {});
        return { data: { 'data-candidate': c.candidate, ...(sel?.winner === c.candidate ? { 'data-winner': '' } : {}) },
            cells: [c.candidate + (c.parent ? ` ← ${c.parent}` : ''), p ? img : h('pre', {}, c.text),
                ...OBJECTIVES.map(n => h('span', { [`data-${n}`]: String(r[n] ?? '') }, shown(r[n]))),
                r.passed ? l10n('workbench.ui.optimize-passed', 'Passed') : h('span', { class: 'muted', title: (r.misses ?? []).join('; ') }, l10n('workbench.ui.optimize-failed', 'Failed'))] };
    });
    return card('run', 'history', l10n('workbench.ui.optimize-run-title', 'Last run: {id}', { id: run.id }),
        sel ? h('p', { 'data-selection': sel.winner ?? '' }, sel.winner
            ? l10n('workbench.ui.optimize-winner', '{winner} wins by the rule {rule}: {reason}', { winner: sel.winner, rule: sel.rule, reason: sel.reason })
            : l10n('workbench.ui.optimize-no-winner', 'No winner by the rule {rule}: {reason}', { rule: sel.rule, reason: sel.reason })) : null,
        end ? h('p', { class: 'muted', 'data-spent': String(end.spentUsd) }, l10n('workbench.ui.optimize-spent', '{calls} model calls, ${usd}{stopped}', { calls: end.calls, usd: end.spentUsd.toFixed(4), stopped: end.stopped ? ` · ${end.stopped}` : '' })) : null,
        table([l10n('workbench.ui.optimize-candidate', 'Candidate'), l10n('workbench.ui.optimize-as-seen', 'As the judge saw it'), names.quality, names.distribution, names.impact, l10n('workbench.ui.optimize-gates', 'Gates')], rows, { 'data-candidates': '' }));
}

function mountOptimize(container, file, ctx) {
    let run, asked = false;
    function render(s) {
        if (!asked) {
            asked = true;
            void lastRun(s).then(r => { run = r ?? null; if (!s.stopped) s.draw(); }, () => { run = null; });
        }
        const d = s.doc, g = d.glance ?? {};
        const names = OBJECTIVE_NAMES();
        const head = surfaceHead({
            glyph: 'chart', title: d.name ?? s.path.split('/').pop().replace(OPTIMIZE, ''), data: { 'data-optimize-name': '' },
            sub: d.generator ? l10n('workbench.ui.optimize-generator', 'Written and revised by {model}', { model: d.generator }) : null,
            chips: [d.medium ? chip(d.medium === 'video' ? l10n('workbench.ui.optimize-video', 'Video') : l10n('workbench.ui.optimize-text', 'Glanceable text'), { glyph: d.medium === 'video' ? 'film' : 'type', data: { 'data-medium': d.medium } }) : null,
                d.select ? chip(d.select.rule, { glyph: 'filter', data: { 'data-rule': d.select.rule } }) : null],
        });
        const brief = card('brief', 'doc', l10n('workbench.ui.optimize-brief', 'The brief'),
            field(l10n('workbench.ui.optimize-brief-field', 'Brief'), d.brief, v => v && s.set('brief', v), { kind: 'long', data: 'brief' }),
            d.medium === 'text' ? field(l10n('workbench.ui.optimize-message', 'What a reader must take away'), d.message, v => v && s.set('message', v), { kind: 'long', data: 'message' }) : null,
            field(l10n('workbench.ui.optimize-audience', 'Audience'), d.audience, v => s.set('audience', v || undefined), { data: 'audience' }));
        const glance = d.glance ? card('glance', 'eye', l10n('workbench.ui.optimize-glance', 'How a reader meets it'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.optimize-seconds', 'Glance (s)'), g.seconds, v => Number(v) > 0 && s.set('glance', { ...g, seconds: Number(v) }), { kind: 'number', data: 'glance.seconds' }),
                field(l10n('workbench.ui.optimize-distance', 'Distance (m)'), g.distanceM, v => Number(v) > 0 && s.set('glance', { ...g, distanceM: Number(v) }), { kind: 'number', data: 'glance.distanceM' }),
                field(l10n('workbench.ui.optimize-letter', 'Largest letter (mm)'), g.letterMm, v => Number(v) > 0 && s.set('glance', { ...g, letterMm: Number(v) }), { kind: 'number', data: 'glance.letterMm' })),
            h('p', { class: 'muted' }, l10n('workbench.ui.optimize-panel', 'Panel {w} x {h} mm, {fg} on {bg}', { w: g.panelMm?.[0], h: g.panelMm?.[1], fg: g.foreground, bg: g.background }))) : null;
        const objectives = s.list('objectives');
        const setGate = (oi, ei, v) => {
            const gate = v === '' ? undefined : Number(v);
            if (gate !== undefined && !(gate >= 0 && gate <= 1)) return s.draw();
            s.write({ ...d, objectives: objectives.map((o, i) => (i !== oi ? o : { ...o, evaluators: o.evaluators.map((e, j) => (j !== ei ? e : (gate === undefined ? (({ gate: _, ...rest }) => rest)(e) : { ...e, gate }))) })) });
        };
        const objectiveCards = OBJECTIVES.map(n => {
            const oi = objectives.findIndex(o => o.name === n);
            const o = objectives[oi];
            const rows = (o?.evaluators ?? []).map((e, ei) => ({ data: { 'data-evaluator': e.id }, cells: [e.id, e.kind, e.model ?? l10n('workbench.ui.optimize-measured', 'Measured'),
                field(l10n('workbench.ui.optimize-gate-of', 'The gate of {id}', { id: e.id }), e.gate ?? '', v => setGate(oi, ei, v), { kind: 'number', data: `objectives.${n}.${e.id}.gate` })] }));
            return card(`objective-${n}`, n === 'quality' ? 'checks' : n === 'distribution' ? 'share' : 'wallet', names[n],
                rows.length ? table([l10n('workbench.ui.optimize-evaluator', 'Evaluator'), l10n('workbench.ui.optimize-kind', 'Kind'), l10n('workbench.ui.optimize-by', 'By'), l10n('workbench.ui.optimize-gate', 'Gate (0-1)')], rows, { [`data-objective`]: n })
                    : none(l10n('workbench.ui.optimize-objective-unmeasured', 'No evaluator: this objective is reported as unmeasured, never guessed.')));
        });
        const sel = d.select ?? {};
        const rule = card('select', 'filter', l10n('workbench.ui.optimize-select', 'Selection and budget'),
            h('div', { class: 'tp-row' },
                choice(l10n('workbench.ui.optimize-rule', 'Rule'), sel.rule ?? 'quality-gated', [['quality-gated', l10n('workbench.ui.optimize-rule-gated', 'Quality-gated')], ['pareto', l10n('workbench.ui.optimize-rule-pareto', 'Pareto frontier')]], v => s.set('select', { ...sel, rule: v, ...(v === 'quality-gated' ? { gate: sel.gate ?? 0.75 } : {}) }), { data: 'select.rule' }),
                sel.rule === 'quality-gated' ? field(l10n('workbench.ui.optimize-quality-gate', 'Quality gate'), sel.gate, v => Number(v) >= 0 && Number(v) <= 1 && s.set('select', { ...sel, gate: Number(v) }), { kind: 'number', data: 'select.gate' }) : null,
                field(l10n('workbench.ui.optimize-budget', 'Budget (USD)'), d.budget?.usd, v => Number(v) > 0 && s.set('budget', { ...d.budget, usd: Number(v) }), { kind: 'number', data: 'budget.usd' })),
            d.publish ? h('p', { 'data-publish': d.publish.to }, l10n('workbench.ui.optimize-publish', 'A winner goes to {to} only after a principal approves its proposed task.', { to: d.publish.to })) : null);
        return [head, brief, glance, ...objectiveCards, rule, run === undefined ? null : runCard(s, run)];
    }
    return codeSurface(container, file, ctx, { id: 'optimize', render });
}

export default {
    id: 'optimize', name: 'Optimize', icon: 'chart', extensions: [], match: path => OPTIMIZE.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountOptimize(container, file, ctx),
};
