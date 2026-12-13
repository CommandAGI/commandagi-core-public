/**
 * The evals of an account agent's view (agents.jsx; docs/agents.md § one agent's view): ONE list of the evals assigned
 * to it, each row an eval in the state it is in now.
 *
 *   empty      an empty list whose one link assigns an eval (a manager); the title's + does the same later
 *   assigned   the eval's name, how many cases it has, and "not run yet"; ▶ runs it on this agent
 *   running    the run's state (queued, running) and how many attempts are done, read again every few seconds
 *   result     its best score (a number and a meter) and its last run's verdict; the row opens to its last runs on
 *              this agent (score, cases passed, cost a task), and a run opens to its attempts, each opening its thread
 *
 * Assigning offers the caller's own evals and the published benchmarks in the shell's one menu, and "New eval". The
 * routes: `GET|POST /agents/:id/evals`, `DELETE /agents/:id/evals/:evalId` (assignment and the best scores),
 * `GET /evals/:id` (its cases and runs), `POST /evals/:id/run` with this agent as the subject (cases with no world are
 * scored in the call; a snapshot's go to the live harness and the run comes back queued), and
 * `GET /eval-runs/:id/children` (a run's attempts). A cost nobody measured reads "not measured", never $0.
 */
import { createElement as h, useEffect, useRef, useState } from 'react';
import { Badge, Icons } from '@commandagi/ui';
import { agentEvalsApi, evalsApi } from '@/lib/api';
import { IconAction } from '../../../appkit-ui/studio/creative/index.ts';
import { openMenu } from '../../menu.js';
import { l10n } from '../../i18n.js';
import { bad, emptyList, listFrame, muted, refusedWords, section, textLink, toolbar, useRead, when } from './agent-sections.jsx';

const icon = (I, extra = '') => h(I, { className: `h-4 w-4 ${extra}` });
const pct = n => `${Math.round(Math.max(0, Math.min(1, Number(n) || 0)) * 100)}%`;
const usd = n => (n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
/** A run that has not ended (the platform's words for a run's state). */
const LIVE = new Set(['queued', 'running']);
const isLive = run => LIVE.has(run?.status);
const STATUS = () => ({ queued: l10n('workbench.ui.eval-queued', 'Queued'), running: l10n('workbench.ui.eval-running', 'Running'), passed: l10n('workbench.ui.eval-passed', 'Passed'), failed: l10n('workbench.ui.eval-failed', 'Failed'), errored: l10n('workbench.ui.eval-errored', 'Errored'), partial: l10n('workbench.ui.eval-partial', 'Partial') });
// i18n-ignore: the kit's badge tones by a run's state, not words
const TONE = { passed: 'good', failed: 'bad', errored: 'bad', partial: 'warn', queued: 'neutral', running: 'accent' };
const POLL_MS = 4000, RUNS_SHOWN = 5, CHOICES = 12;

/** A run's state as a badge; a run in flight turns its glyph. */
const verdict = status => h(Badge, { tone: TONE[status] ?? 'neutral', 'data-run-status': status }, isLive({ status }) ? h(Icons.Spinner, { className: 'h-3 w-3 animate-spin' }) : null, STATUS()[status] ?? status);
const meter = value => h('span', { className: 'bg-panel-2 block h-1 w-16 overflow-hidden rounded-full', 'aria-hidden': 'true' },
    h('span', { className: 'bg-accent block h-full rounded-full', style: { width: pct(value) } }));

/** A run's attempts (one a case and a repeat), read again while any is in flight; each with a thread opens it. */
function Attempts({ uid, run, cases, workbench }) {
    const [rows, setRows] = useState(null);
    useEffect(() => {
        let alive = true, timer = null;
        const read = () => evalsApi.runChildren(uid, run.id).then(r => r.children ?? [], () => []).then(list => {
            if (!alive)
                return;
            setRows(list);
            if (list.some(isLive))
                timer = setTimeout(read, POLL_MS);
        });
        read();
        return () => { alive = false; clearTimeout(timer); };
    }, [run.id, run.status]);
    if (!rows)
        return muted(l10n('workbench.ui.reading-ellipsis', 'Reading…'), { className: 'text-muted px-3 py-1.5 text-xs' });
    if (!rows.length)
        return null;
    return h('ul', { className: 'flex flex-col', 'data-run-attempts': run.id }, rows.map(c => {
        const words = l10n('workbench.ui.eval-case-attempt', '{name} · attempt {attempt}', { name: cases.find(k => k.id === c.caseId)?.name ?? c.caseId, attempt: c.attempt });
        return h('li', { key: c.id, className: 'flex items-center gap-3 py-1 pl-6 pr-3 text-xs', 'data-attempt': c.id },
            c.threadId ? h('button', { type: 'button', className: 'text-text min-w-0 flex-1 truncate text-left hover:underline', onClick: () => workbench.navigate(`/run/${encodeURIComponent(c.threadId)}`) }, words)
                : h('span', { className: 'text-text-soft min-w-0 flex-1 truncate' }, words),
            h('span', { className: 'text-text-soft tabular-nums' }, isLive(c) ? '' : pct(c.score)),
            verdict(c.status));
    }));
}

/** The agent's last runs of one eval: each its time, verdict, score, cases passed and cost a task; one opens to its attempts. */
function Runs({ uid, runs, cases, workbench }) {
    const [open, setOpen] = useState(() => runs.find(isLive)?.id ?? null);
    return h('ul', { className: 'border-line flex flex-col border-t', 'data-eval-runs': '' }, runs.slice(0, RUNS_SHOWN).map(r => {
        const res = r.result ?? {};
        return h('li', { key: r.id, 'data-run': r.id },
            h('button', { type: 'button', className: 'hover:bg-panel-2 flex w-full items-center gap-3 py-1.5 pl-11 pr-3 text-left text-xs', 'aria-expanded': String(open === r.id), onClick: () => setOpen(open === r.id ? null : r.id) },
                h('span', { className: 'text-text-soft min-w-0 flex-1 truncate' }, when(r.startedAt)),
                isLive(r) ? null : h('span', { className: 'text-muted shrink-0' }, l10n('workbench.ui.eval-cases-passed', '{passed} of {total, plural, one {# case} other {# cases}}', { passed: res.casesPassed ?? 0, total: res.casesTotal ?? 0 })),
                isLive(r) ? null : h('span', { className: 'text-muted shrink-0' }, res.costPerTask == null ? l10n('workbench.ui.eval-cost-not-measured', 'Cost not measured') : l10n('workbench.ui.eval-cost-a-task', '{cost} a task', { cost: usd(res.costPerTask) })),
                isLive(r) ? null : h('span', { className: 'text-text-strong w-10 shrink-0 text-right tabular-nums' }, pct(res.score)),
                verdict(r.status)),
            open === r.id ? h('div', { className: 'pb-1 pl-11' }, h(Attempts, { uid, run: r, cases, workbench })) : null);
    }));
}

export function AgentEvals({ agent, platform, workbench }) {
    const uid = platform.account.id;
    const [data, error, again] = useRead(() => agentEvalsApi.forAgent(uid, agent.id), agent.id);
    // Each assigned eval's cases and this agent's runs of it (newest first), by the eval's id.
    const [details, setDetails] = useState({}), [open, setOpen] = useState(null), [busy, setBusy] = useState(null), [notes, setNotes] = useState({}), [note, setNote] = useState(null);
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const detail = id => evalsApi.get(uid, id).then(r => { if (alive.current)
        setDetails(d => ({ ...d, [id]: { cases: r.cases ?? [], runs: (r.runs ?? []).filter(x => x.agent?.agentId === agent.id) } })); }, () => undefined);
    const ids = (data?.evals ?? []).map(e => e.id).join('\n');
    useEffect(() => { for (const id of ids ? ids.split('\n') : [])
        void detail(id); }, [ids, agent.id]);
    // While a run is in flight its eval is read again; when the last one ends, so are the scores.
    const flying = Object.entries(details).filter(([, d]) => d.runs.some(isLive)).map(([id]) => id).join('\n');
    useEffect(() => {
        if (!flying)
            return undefined;
        const timer = setInterval(() => { for (const id of flying.split('\n'))
            void detail(id); }, POLL_MS);
        return () => { clearInterval(timer); again(); };
    }, [flying]);

    const menu = (anchor, items) => (workbench.openMenu ?? openMenu)(anchor, items, { align: 'end' });
    const act = p => p.then(() => { setNote(null); again(); }, e => setNote(refusedWords(e)));
    const assigned = new Set((data?.evals ?? []).map(e => e.id));
    /** The evals to assign: the caller's own, then the published benchmarks, then a new one. */
    const assign = async anchor => {
        const [mine, published] = await Promise.all([agentEvalsApi.myEvals(uid).then(r => r.evals ?? [], () => []), evalsApi.list(uid, { official: true }).then(r => r.evals ?? [], () => [])]);
        const rows = list => list.filter(e => !assigned.has(e.id)).slice(0, CHOICES).map(e => ({ icon: 'chart', label: e.name, title: e.description ?? e.name, data: { assignEval: e.id }, run: () => act(agentEvalsApi.assign(uid, agent.id, e.id)) }));
        const own = rows(mine), shipped = rows(published.filter(e => !mine.some(m => m.id === e.id)));
        menu(anchor, [
            own.length ? { head: l10n('workbench.ui.your-evals', 'Your evals') } : null, ...own,
            shipped.length ? { head: l10n('workbench.ui.benchmarks', 'Benchmarks') } : null, ...shipped,
            own.length || shipped.length ? { sep: true } : null,
            { icon: 'plus', label: l10n('workbench.ui.new-eval', 'New eval'), data: { newEval: '' }, run: () => workbench.navigate('/app/new/eval') },
        ]);
    };
    const run = async e => {
        setBusy(e.id);
        setNotes(n => ({ ...n, [e.id]: null }));
        setOpen(e.id);
        try {
            await evalsApi.run(uid, e.id, { agent: { agentId: agent.id, label: agent.name ?? agent.id } });
            await detail(e.id);
            again();
        }
        catch (err) {
            // The platform's words for an eval with nothing to run; any other refusal in its own words.
            const words = /eval has no cases/.test(String(err?.message)) ? l10n('workbench.ui.eval-has-no-cases', 'This eval has no cases to run.') : refusedWords(err);
            if (alive.current)
                setNotes(n => ({ ...n, [e.id]: words }));
        }
        finally {
            if (alive.current)
                setBusy(null);
        }
    };
    const openEval = e => workbench.navigate(`/app/evals/${encodeURIComponent(e.slug)}`);

    const row = e => {
        const d = details[e.id] ?? null, runs = d?.runs ?? [], flight = runs.find(isLive) ?? null, last = runs[0] ?? null;
        const best = data.scores.find(s => s.evalId === e.id && s.runs > 0) ?? null;
        const state = busy === e.id || flight ? 'running' : best || last ? 'result' : 'assigned';
        const count = best?.runs ?? runs.length;
        const facts = [
            d ? l10n('workbench.ui.eval-cases', '{count, plural, one {# case} other {# cases}}', { count: d.cases.length }) : null,
            count ? l10n('workbench.ui.eval-runs', '{count, plural, one {# run} other {# runs}}', { count }) : l10n('workbench.ui.not-run-yet', 'Not run yet'),
            best ? when(best.at) : null,
        ].filter(Boolean).join(' · ');
        const more = [
            { icon: 'chart', label: l10n('workbench.ui.open-the-eval', 'Open the eval'), run: () => openEval(e) },
            data.canAssign ? { icon: 'trash', label: l10n('workbench.ui.remove-name', 'Remove {name}', { name: e.name }), run: () => act(agentEvalsApi.unassign(uid, agent.id, e.id)) } : null,
        ].filter(Boolean);
        const shown = open === e.id;
        return h('li', { key: e.id, 'data-eval': e.id, 'data-eval-state': state },
            h('div', { className: 'flex items-center gap-3 px-3 py-2' },
                h('button', { type: 'button', className: 'flex min-w-0 flex-1 items-center gap-2 text-left', 'aria-expanded': runs.length ? String(shown) : undefined, 'data-eval-open': '', onClick: () => setOpen(shown ? null : e.id) },
                    h('span', { className: 'text-muted grid h-6 w-6 shrink-0 place-items-center' }, icon(!runs.length ? Icons.Chart : shown ? Icons.ChevronDown : Icons.ChevronRight)),
                    h('span', { className: 'min-w-0 flex-1' },
                        h('span', { className: 'text-text-strong block truncate text-sm' }, e.name),
                        h('span', { className: 'text-muted block truncate text-xs', 'data-eval-facts': '' }, facts))),
                state === 'running' ? verdict(flight?.status ?? 'running') : last ? verdict(last.status) : null,
                best ? h('span', { className: 'flex shrink-0 flex-col items-end gap-1', title: l10n('workbench.ui.its-best-score', 'Its best score'), 'data-eval-score': '' },
                    h('span', { className: 'text-text-strong text-sm font-medium tabular-nums' }, pct(best.score)), meter(best.score)) : null,
                h('span', { className: toolbar },
                    data.canAssign ? h(IconAction, { label: l10n('workbench.ui.run-name-on-this-agent', 'Run {name} on this agent', { name: e.name }), disabled: state === 'running', 'data-eval-run': e.id, onClick: () => void run(e) }, icon(Icons.Play)) : null,
                    h(IconAction, { label: l10n('workbench.ui.more-of-name', 'More: {name}', { name: e.name }), 'data-eval-more': e.id, onClick: ev => menu(ev.currentTarget, more.map(it => ({ ...it, title: it.label }))) }, icon(Icons.More)))),
            notes[e.id] ? h('p', { className: 'text-bad px-3 pb-2 pl-11 text-xs', 'data-eval-note': '' }, notes[e.id]) : null,
            shown && runs.length ? h(Runs, { uid, runs, cases: d.cases, workbench }) : null);
    };
    const tools = data?.canAssign && data.evals.length ? [h(IconAction, { key: 'assign', label: l10n('workbench.ui.assign-an-eval', 'Assign an eval'), 'data-eval-assign': '', onClick: ev => void assign(ev.currentTarget) }, icon(Icons.Plus))] : null;
    return section(l10n('workbench.ui.evals', 'Evals'), { tools, 'data-agent-evals': agent.id },
        error ? bad(refusedWords(error)) : !data ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…'))
            : !data.evals.length ? emptyList(data.canAssign ? textLink(l10n('workbench.ui.assign-an-eval-capital', 'Assign an eval'), ev => void assign(ev.currentTarget), { 'data-eval-assign': '' }) : l10n('workbench.ui.no-evals-yet', 'No evals yet'))
                : h('ul', { className: listFrame, 'data-evals': '' }, data.evals.map(row)),
        note ? bad(note) : null);
}
