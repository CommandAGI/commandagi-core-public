/**
 * One script, opened from its file (`<name>.script.tsx`, `.py`, `.rs`; docs/scripts.md): what it reads (its sources
 * and the files it tails), what it derives and makes, when it wakes an agent, its judge, its params, and its run: the
 * run's state and last records, with the tools to pause it, resume it and read its sources now. Every edit is written
 * into the script's code at once as the smallest edit (surface-kit.js codeSurface); its code is "View code" in the
 * pane's ⋯.
 *
 * The run is the run whose `of` is the file (docs/scripts.md § the run): a run folder beside it (`runs/<id>/run.json`),
 * its records the `records` stream there (shown by the run view's records table, script-records.js, with its terms
 * rules), else the platform's thread found by the apply's dry run. The run's state (running or paused) is the
 * platform's; a page that cannot reach the platform says it is unknown. Pause, resume and "read now" are acts on the
 * run, not edits of the file: the file says what the script reads, and the run is where it runs
 * (`POST /threads/:id/script-control`). The platform records each act with the caller that made it; the reads
 * themselves are made as the script's own principal, `script:<Drive path>` (docs/scripts.md § authority and grants).
 */
import { h, tool } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { canWrite } from './save.js';
import { scriptRecordsView } from './script-records.js';
import { dirOf } from './plan-shared.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, fileLink, none, unknown, refFrom } from './surface-kit.js';

const SCRIPT = codeFile('\\.script', 'i');
const dec = new TextDecoder();
const token = () => globalThis.document?.querySelector('meta[name="commandagi-window"]')?.content ?? '';

/** The platform door (`/platform/v1`) → the answer's JSON, or throws the worker's own refusal. */
async function platform(method, path, body) {
    const r = await fetch(`/platform/v1${path}`, { method, cache: 'no-store', headers: { ...(token() ? { 'x-commandagi-window': token() } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = await r.json().catch(() => null);
    if (!r.ok)
        throw Object.assign(Error(json?.detail ?? json?.error ?? l10n('workbench.ui.http-status', 'HTTP {status}', { status: r.status })), { status: r.status });
    return json;
}

/** A value of a part as short text: a word as it is, a list or a predicate as compact JSON. */
const shortly = v => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The run beside the script: `runs/<id>/run.json` whose `of` names this file, and its records strands. */
async function runBeside(s) {
    const src = s.ctx.source, dir = dirOf(s.path), runs = dir ? `${dir}/runs` : 'runs';
    const entries = await src?.list?.(runs).catch(() => []) ?? [];
    for (const e of entries.filter(x => x.kind === 'directory')) {
        const at = `${runs}/${e.name}`;
        const f = await src.read(`${at}/run.json`).catch(() => null);
        let run = null;
        try { run = f ? JSON.parse(dec.decode(f.bytes)) : null; } catch { run = null; }
        if (!run || refFrom(`${at}/run.json`, run.of) !== s.path)
            continue;
        const streams = await src.list(`${at}/streams`).catch(() => []);
        const strands = [];
        for (const st of streams.filter(x => x.kind === 'directory' && /^records@/.test(x.name))) {
            const p = `${at}/streams/${st.name}/records.jsonl`;
            const r = await src.read(p).catch(() => null);
            if (!r)
                continue;
            // A drive that can follow the file hands the records table everything from its start, once (its follower
            // reads it); one that cannot gets the lines read here. Lines read here and followed from their end showed
            // twice in a browser on 2026-11-06.
            if (typeof src.readBytes === 'function' && (typeof src.watch === 'function' || String(src.id ?? '').startsWith('cloud://'))) {
                strands.push({ path: p, from: 0, records: [] });
                continue;
            }
            const text = dec.decode(r.bytes);
            strands.push({ path: p, from: r.bytes.length, records: text.split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }) });
        }
        return { folder: at, run, strands };
    }
    return null;
}

function mountScript(container, file, ctx) {
    // The run: what is beside the file, the platform's thread and its state, and the records view while it is shown.
    const run = { beside: undefined, thread: null, state: null, why: null, view: null, busy: false };
    let lastViewFor = null;

    const stateWords = () => run.state === 'running' ? l10n('workbench.ui.script-running', 'Running')
        : run.state === 'paused' ? l10n('workbench.ui.script-paused', 'Paused')
            : null;

    async function control(s, action) {
        if (!run.thread || run.busy)
            return;
        run.busy = true;
        try {
            const out = await platform('POST', `/threads/${encodeURIComponent(run.thread)}/script-control`, { action });
            if (out?.status)
                run.state = out.status;
            s.say(action === 'run-now' ? l10n('workbench.ui.script-read-now-asked', 'Its sources read now, as {principal}: {count, plural, one {# source} other {# sources}}.', { principal: `script:${s.path}`, count: out?.due ?? 0 }) : '');
        }
        catch (e) {
            s.say(e.message, 'error');
        }
        finally {
            run.busy = false;
            s.draw();
        }
    }

    async function findRun(s) {
        run.beside = await runBeside(s).catch(() => null);
        run.thread = run.beside?.run?.thread ?? null;
        s.draw();
        // The platform's thread of the file (its `of`), and its state. A page with no platform door says unknown.
        try {
            if (!run.thread && String(ctx.source?.id ?? '').startsWith('cloud://home/')) {
                const plan = await platform('POST', '/me/scripts/apply', { path: s.path, dryRun: true });
                run.thread = plan?.scripts?.find(x => x.path === s.path)?.threadId ?? null;
            }
            if (run.thread) {
                const t = await platform('GET', `/threads/${encodeURIComponent(run.thread)}`);
                run.state = t?.status ?? null;
            }
        }
        catch (e) {
            run.why = e.message;
        }
        s.draw();
    }

    function runCard(s) {
        const b = run.beside;
        const words = stateWords();
        const state = h('p', { class: 'ds-run-state', 'data-run-state': run.state ?? 'unknown' },
            l10n('workbench.ui.script-state', 'State:'), ' ',
            words ? chip(words, { glyph: run.state === 'paused' ? 'pause' : 'play', tone: run.state === 'paused' ? 'warn' : 'good' })
                : unknown(run.thread ? (run.why ?? l10n('workbench.ui.script-state-unread', 'The platform did not say')) : l10n('workbench.ui.script-no-thread', 'No run of this file is known yet: its run is made when the file is applied')));
        if (b === undefined)
            return card('run', 'history', l10n('workbench.ui.script-section-run', 'Its run'), state, none(l10n('workbench.ui.script-finding-run', 'Finding its run…')));
        let records;
        if (b?.strands.length) {
            // The run view's own records table: the same rows, terms and follow (docs/scripts.md § the run's view).
            if (lastViewFor !== b.folder) {
                run.view?.close();
                run.view = scriptRecordsView({ source: ctx.source, strands: b.strands, holder: canWrite(ctx.source) });
                lastViewFor = b.folder;
            }
            records = run.view.el;
        }
        else
            records = none(b ? l10n('workbench.ui.script-no-records', 'No records yet.') : l10n('workbench.ui.script-no-run-here', 'No run beside this file. The platform keeps its run when the file is in a cloud Drive.'));
        return card('run', 'history', l10n('workbench.ui.script-section-run', 'Its run'),
            h('div', { class: 'tp-row' }, state, b ? fileLink(s, `${b.folder}/run.json`, l10n('workbench.ui.script-open-run', 'Open its run')) : null),
            records);
    }

    function render(s) {
        const d = s.doc, list = s.list;
        const name = d.title || s.path.split('/').pop().replace(/\.script\.[a-z]+$/i, '');
        const principal = `script:${s.path}`;
        const paused = run.state === 'paused';
        const pause = tool(paused ? 'play' : 'pause', paused ? l10n('workbench.ui.script-resume', 'Resume') : l10n('workbench.ui.script-pause', 'Pause'), () => void control(s, paused ? 'resume' : 'pause'),
            { title: paused ? l10n('workbench.ui.script-resume-why', 'Its sources read and its wakes fire again') : l10n('workbench.ui.script-pause-why', 'No source reads and no wake fires until it is resumed; the file stays as it is'), 'data-script-control': paused ? 'resume' : 'pause', disabled: !run.thread || run.busy });
        const now = tool('fast-forward', l10n('workbench.ui.script-run-now', 'Read its sources now'), () => void control(s, 'run-now'),
            { title: l10n('workbench.ui.script-run-now-why', 'Each source reads at once, as {principal}', { principal }), 'data-script-control': 'run-now', disabled: !run.thread || run.busy || paused || !list('sources').length });

        const head = surfaceHead({
            glyph: 'zap', title: name, data: { 'data-script-title': '' },
            sub: [d.class, d.about].filter(Boolean).join(' · ') || null,
            chips: [chip(principal, { glyph: 'person', title: l10n('workbench.ui.script-principal-why', 'Its reads are made as this principal: a standing grant to it reaches a phone or a signed-in browser') })],
            tools: [pause, now],
        });
        if (!run.thread) {
            pause.title = `${pause.title.split('\n')[0]}\n${l10n('workbench.ui.script-controls-need-run', 'its run is not known yet: its run is made when the file is applied')}`;
            now.title = `${now.title.split('\n')[0]}\n${l10n('workbench.ui.script-controls-need-run', 'its run is not known yet: its run is made when the file is applied')}`;
        }

        const about = card('about', 'doc', l10n('workbench.ui.script-section-about', 'What it follows'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.script-title', 'Title'), d.title, v => s.set('title', v), { data: 'title' }),
                field(l10n('workbench.ui.script-class', 'Class'), d.class, v => s.set('class', v), { data: 'class' }),
                field(l10n('workbench.ui.script-about', 'About (a subject: cik:0001045810)'), d.about, v => s.set('about', v), { data: 'about' })),
            d.readme ? h('p', {}, l10n('workbench.ui.script-readme', 'Read me:'), ' ', fileLink(s, refFrom(s.path, d.readme) ?? d.readme)) : null);

        const sources = list('sources').length ? table(
            [l10n('workbench.ui.script-source', 'Source'), l10n('workbench.ui.script-adapter', 'Adapter'), l10n('workbench.ui.script-every', 'Every'), l10n('workbench.ui.script-via', 'Via'), l10n('workbench.ui.script-params', 'Params'), ''],
            list('sources').map((x, i) => ({ data: { 'data-source': x.id }, cells: [
                x.id, x.adapter,
                field(l10n('workbench.ui.script-every-of', 'Every, for {source}', { source: x.id }), x.every, v => s.setIn('sources', i, 'every', v), { data: `sources.${i}.every` }),
                x.via ?? h('span', { class: 'muted' }, l10n('workbench.ui.worker', 'Worker')),
                h('code', {}, shortly(x.params)),
                removeTool(x.id, () => s.remove('sources', i)),
            ] }))) : null;
        const tails = list('tails').length ? h('ul', { class: 'ds-list', 'data-tails': '' }, list('tails').map((t, i) => {
            const target = refFrom(s.path, t.of);
            return h('li', { 'data-tail': t.of }, l10n('workbench.ui.script-tails', 'Tails'), ' ',
                target && !/^[a-z][a-z0-9-]*:/.test(t.of) ? fileLink(s, target, t.of) : h('code', {}, t.of),
                t.when ? h('span', { class: 'muted' }, ` ${l10n('workbench.ui.script-when', 'When')} ${shortly(t.when)}`) : null,
                removeTool(t.of, () => s.remove('tails', i)));
        })) : null;
        const reads = card('reads', 'download', l10n('workbench.ui.script-section-reads', 'What it reads'), sources, tails,
            !sources && !tails ? none(l10n('workbench.ui.script-reads-nothing', 'It reads no source and tails no file.')) : null);

        const derives = list('derives').length ? table(
            [l10n('workbench.ui.script-derive', 'Derives'), l10n('workbench.ui.script-op', 'Operator'), l10n('workbench.ui.script-inputs', 'Inputs'), ''],
            list('derives').map((x, i) => ({ data: { 'data-derive': x.id }, cells: [x.id, x.op, h('code', {}, shortly(x.inputs)), removeTool(x.id, () => s.remove('derives', i))] }))) : null;
        const discovers = list('discovers').length ? h('ul', { class: 'ds-list' }, list('discovers').map(x => h('li', { 'data-discover': x.into }, l10n('workbench.ui.script-discovers', 'Writes a script for each new thing into {into}', { into: x.into })))) : null;
        const makes = card('derives', 'atom', l10n('workbench.ui.script-section-derives', 'What it derives'), derives, discovers,
            !derives && !discovers ? none(l10n('workbench.ui.script-derives-nothing', 'It derives nothing: its records are what it reads.')) : null);

        const wakes = card('wakes', 'loop', l10n('workbench.ui.script-section-wakes', 'When it wakes an agent'),
            list('wakes').length ? list('wakes').map((w, i) => h('div', { class: 'ds-sub', 'data-wake': String(i) },
                h('div', { class: 'tp-row' },
                    w.when !== undefined ? h('span', {}, l10n('workbench.ui.script-wake-when', 'When a record matches'), ' ', h('code', {}, shortly(w.when))) : null,
                    w.every !== undefined || w.when === undefined ? field(l10n('workbench.ui.script-wake-every', 'Every'), w.every, v => s.setIn('wakes', i, 'every', v), { data: `wakes.${i}.every`, placeholder: '7d' }) : null,
                    field(l10n('workbench.ui.script-wake-max-spend', 'Most it spends a wake, USD'), w.maxSpend, v => s.setIn('wakes', i, 'maxSpend', v), { kind: 'number', data: `wakes.${i}.maxSpend` }),
                    w.agent ? chip(w.agent, { glyph: 'bot' }) : chip(l10n('workbench.ui.script-wake-default-agent', 'The account\'s agent'), { glyph: 'bot' }),
                    removeTool(l10n('workbench.ui.script-this-wake', 'This wake'), () => s.remove('wakes', i))),
                field(l10n('workbench.ui.script-wake-prompt', 'What the agent is asked'), w.prompt, v => s.setIn('wakes', i, 'prompt', v), { kind: 'long', data: `wakes.${i}.prompt` })))
                : none(l10n('workbench.ui.script-wakes-none', 'It wakes no agent: it costs no model.')));

        // A publish folds the run's own records into files by a rule, by program (docs/scripts.md § the publish effect).
        const ruleText = rule => rule === 'capital' ? l10n('workbench.ui.script-publish-capital', 'A capital faucet\'s cycle files, their events, Form D\'s series and funds') : rule;
        const publishes = card('publishes', 'upload', l10n('workbench.ui.script-section-publishes', 'What it publishes'),
            list('publishes').length ? h('ul', { class: 'ds-list', 'data-publishes': '' }, list('publishes').map((p, i) => h('li', { 'data-publish': p.rule },
                chip(p.rule, { glyph: 'upload', title: ruleText(p.rule) }), ' ', ruleText(p.rule),
                p.when ? h('span', { class: 'muted' }, ` ${l10n('workbench.ui.script-when', 'When')} ${shortly(p.when)}`) : null,
                h('span', { class: 'muted' }, ` ${l10n('workbench.ui.script-publish-every', 'Each hour, by a program: no model')}`),
                removeTool(p.rule, () => s.remove('publishes', i)))))
                : none(l10n('workbench.ui.script-publishes-none', 'It publishes no files: its records stay in its run.')));

        const judges = card('judge', 'checks', l10n('workbench.ui.script-section-judge', 'Its judge'),
            list('judges').length ? list('judges').map((j, i) => h('div', { class: 'ds-sub', 'data-judge': j.id },
                h('div', { class: 'tp-row' }, chip(j.of === 'task' ? l10n('workbench.ui.script-judge-task', 'Each turn on a task') : l10n('workbench.ui.script-judge-turn', 'Each turn of its agents'), { glyph: 'checks' }),
                    field(l10n('workbench.ui.script-judge-model', 'Model'), j.model, v => v && s.setIn('judges', i, 'model', v), { data: `judges.${i}.model` }),
                    j.rubric ? h('span', {}, l10n('workbench.ui.script-judge-rubric', 'By the rubric'), ' ', fileLink(s, refFrom(s.path, j.rubric) ?? j.rubric)) : null,
                    removeTool(j.id, () => s.remove('judges', i)))))
                : none(l10n('workbench.ui.script-judge-none', 'No judge: no model judges its agents\' turns.')));

        const params = card('params', 'sliders', l10n('workbench.ui.script-section-params', 'Params'),
            list('params').length ? table(
                [l10n('workbench.ui.script-param', 'Param'), l10n('workbench.ui.script-param-type', 'Type'), l10n('workbench.ui.script-param-label', 'What it is'), l10n('workbench.ui.script-param-default', 'Default'), ''],
                list('params').map((p, i) => ({ data: { 'data-param': p.id }, cells: [
                    h('code', {}, `\${${p.id}}`), p.type,
                    field(l10n('workbench.ui.script-param-label-of', 'What {param} is', { param: p.id }), p.label, v => s.setIn('params', i, 'label', v), { data: `params.${i}.label` }),
                    shortly(p.default), removeTool(p.id, () => s.remove('params', i)),
                ] })))
                : none(l10n('workbench.ui.script-params-none', 'No params: it is a script, not a template.')));

        return [head, about, runCard(s), reads, makes, publishes, wakes, judges, params];
    }

    return codeSurface(container, file, ctx, {
        id: 'script', render,
        ready: async s => { s.onStop(() => run.view?.close()); await findRun(s); },
    });
}

export default {
    id: 'script', name: 'Script', icon: 'zap', extensions: [], match: path => SCRIPT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountScript(container, file, ctx),
};
