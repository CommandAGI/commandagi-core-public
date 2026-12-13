"use client";
/**
 * The tasks timeline view: bars per member over time, from each task's claim and done records (the thread's `tasks`
 * stream) and the task files; the open queue projected from the measured durations; filters by status, label, member and
 * host; and a "waiting on you" lane for what waits on a person (packages/domain/world/task-timeline.js says where each
 * task sits). The filters are the folder's `tasks.timeline` setting (task-timeline-data.js), not pane state, so the view
 * is the same tomorrow and on another machine. "by date" is the earlier timeline of start and due dates (`dated`).
 * The tasks app and a project's view draw the same component.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { Chip } from '../../../ui/src/index.ts';
import { taskTimeline, TIMELINE_FILTERS } from '../../../../domain/world/task-timeline.js';
import { writeTimelineSettings, listTimelineRuns, readTaskRecords, personRefOf } from './task-timeline-data.js';
import { usePlatform } from '../pages.jsx';
import { l10n } from '../../i18n.js';
import { fieldSmall } from '../fields.js';

const FILTER_NAME = () => ({ status: l10n('workbench.ui.status', 'Status'), label: l10n('workbench.ui.label', 'Label'), member: l10n('workbench.ui.member', 'Member'), host: l10n('workbench.ui.host', 'Host') });
// i18n-ignore: CSS classes, not words
const STATE_CLASS = { done: 'bg-muted/40', doing: 'bg-accent', projected: 'border border-dashed border-accent bg-accent/15', queued: 'border border-dashed border-line-strong' };
const STATE_NAME = () => ({ done: l10n('workbench.ui.timeline-done', 'Done'), doing: l10n('workbench.ui.timeline-doing', 'Doing'), projected: l10n('workbench.ui.timeline-projected', 'Projected'), queued: l10n('workbench.ui.timeline-queued', 'Queued') });
const pct = n => `${(n * 100).toFixed(3)}%`;
const minutes = v => { const m = Math.round(v / 60_000); return m >= 120 ? l10n('workbench.ui.hours-short', '{n} h', { n: Math.round(m / 6) / 10 }) : l10n('workbench.ui.minutes-short', '{n} min', { n: m }); };
const when = (v, now) => new Intl.DateTimeFormat(undefined, now - v > 20 * 3600_000 || v - now > 20 * 3600_000 ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' }).format(v);

export function TaskTimelineView({ tasks, paths = {}, records: first = [], run: firstRun = null, settings, files, dir = '', readOnly = false, hrefs = {}, dated = null, now = Date.now() }) {
    const [filter, setFilter] = useState(() => settings);
    const [by, setBy] = useState('member');
    const [problem, setProblem] = useState(null);
    const docs = useMemo(() => tasks.map(t => ({ ...t, path: paths[t.id] })), [tasks, paths]);
    const [{ records, run }, setThread] = useState({ records: first, run: firstRun });
    const [runs, setRuns] = useState([]);
    const platform = usePlatform();
    const you = filter.you ? personRefOf(platform?.state === 'linked' ? platform.account : null) : null;
    useEffect(() => { let live = true; listTimelineRuns(files, dir).then(r => { if (live) setRuns(r); }); return () => { live = false; }; }, [files, dir]);
    const view = useMemo(() => taskTimeline({ tasks: docs, records, now, filter, you }), [docs, records, now, filter, you]);
    const keep = async next => {
        setFilter(next);
        if (readOnly) return;
        try { await writeTimelineSettings(files, dir, next); setProblem(null); }
        catch (e) { setProblem(l10n('workbench.ui.the-filters-could-not-be-kept-message', 'The filters could not be kept: {message}', { message: e.message })); }
    };
    const pick = async thread => {
        const { thread: _drop, ...rest } = filter;
        setThread(await readTaskRecords(files, dir, thread || null));
        await keep(thread ? { ...rest, thread } : rest);
    };
    const toggle = async (key, word) => {
        const list = filter[key] ?? [];
        const next = { ...filter, [key]: list.includes(word) ? list.filter(x => x !== word) : [...list, word] };
        await keep(next);
    };
    const names = FILTER_NAME();
    const row = k => view.options[k].length ? h('div', { key: k, className: 'flex flex-wrap items-center gap-2', 'data-timeline-filter': k },
        h('span', { className: 'w-16 text-xs text-muted' }, names[k]),
        ...view.options[k].map(w => h(Chip, { key: w, selected: (filter[k] ?? []).includes(w), onClick: () => toggle(k, w), 'data-filter-word': w }, w))) : null;
    const axis = view.axis;
    const span = axis ? Math.max(1, axis.end - axis.start) : 1;
    const frac = v => pct((v - axis.start) / span);
    const modes = [['member', l10n('workbench.ui.by-member', 'By member')], ['date', l10n('workbench.ui.by-date', 'By date')]];
    return h('div', { className: 'flex flex-col gap-4', 'data-task-timeline': by },
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            ...modes.map(([id, label]) => h(Chip, { key: id, selected: by === id, onClick: () => setBy(id), 'data-timeline-by': id }, label)),
            runs.length ? h('select', { className: `${fieldSmall} ml-2`, 'aria-label': l10n('workbench.ui.thread', 'Thread'), 'data-timeline-thread': '', value: filter.thread ? filter.thread.replace(/\/?run\.json$/, '') : '', onChange: e => pick(e.target.value) },
                h('option', { value: '' }, l10n('workbench.ui.newest-thread', 'Newest thread')),
                ...runs.map(r => h('option', { key: r.run, value: r.run }, `${r.run.split('/').pop()} (${r.records})`))) : null,
            personRefOf(platform?.state === 'linked' ? platform.account : null) ? h(Chip, { selected: !!filter.you, onClick: () => keep(filter.you ? (({ you: _y, ...rest }) => rest)(filter) : { ...filter, you: true }), 'data-timeline-you': '' }, l10n('workbench.ui.only-you', 'Only you')) : null,
            h('span', { className: 'ml-2 text-xs text-muted', 'data-timeline-run': run ?? '' }, run ? l10n('workbench.ui.thread-run-run', 'Thread run {run}', { run: run.split('/').pop() }) : l10n('workbench.ui.no-thread-records-yet-bars-come-from', 'No thread records yet: bars come from the task files'))),
        by === 'date' ? dated : h('div', { className: 'flex flex-col gap-4' },
            problem ? h('p', { role: 'status', className: 'text-sm text-warn' }, problem) : null,
            h('div', { className: 'flex flex-col gap-2' }, ...TIMELINE_FILTERS.map(row)),
            axis ? h('div', { className: 'overflow-x-auto' }, h('div', { className: 'min-w-[44rem]', 'data-timeline-chart': '' },
                h('div', { className: 'relative ml-48 h-6 border-b border-line text-xs text-muted tabular-nums' },
                    ...[0, 0.25, 0.5, 0.75, 1].map(f => h('span', { key: f, className: 'absolute bottom-1 -translate-x-1/2 whitespace-nowrap', style: { left: pct(f) } }, when(axis.start + f * span, now))),
                    h('span', { 'aria-hidden': true, className: 'absolute inset-y-0 w-px bg-accent', style: { left: frac(now) }, 'data-timeline-now': '' })),
                ...view.lanes.map(lane => h('div', { key: lane.member || '-', className: 'flex items-stretch border-b border-line', 'data-lane': lane.member },
                    h('div', { className: 'w-48 shrink-0 truncate py-2 pr-3 text-sm', title: lane.member }, lane.member || l10n('workbench.ui.unassigned', 'Unassigned')),
                    h('div', { className: 'relative min-h-12 flex-1' }, ...lane.bars.map((b, i) => h('a', {
                        key: b.id, href: hrefs[b.id], 'data-bar': b.id, 'data-bar-state': b.state, 'data-bar-measured': String(b.measured),
                        title: `${b.title} — ${STATE_NAME()[b.state]}, ${when(b.start, now)} – ${when(b.end, now)}`,
                        className: `absolute h-4 rounded-full ${STATE_CLASS[b.state]}`, style: { top: `${6 + (i % 2) * 20}px`, left: frac(b.start), width: `max(0.75rem, ${pct((b.end - b.start) / span)})` } }))))))) : h('p', { className: 'text-sm text-muted' }, l10n('workbench.ui.nothing-has-been-claimed-or-done-yet-so', 'Nothing has been claimed or done yet, so there is no timeline to draw')),
            h('div', { className: 'flex flex-wrap gap-4 text-xs text-muted', 'data-timeline-legend': '' },
                ...[l10n('workbench.ui.done', 'Done'), l10n('workbench.ui.timeline-doing', 'Doing'), l10n('workbench.ui.timeline-projected', 'Projected')].map(s => h('span', { key: s, className: 'flex items-center gap-1' }, h('span', { className: `inline-block h-3 w-6 rounded-full ${STATE_CLASS[s]}` }), STATE_NAME()[s])),
                h('span', { 'data-timeline-estimate': view.projection.estimateMs ?? '' }, view.projection.estimateMs === null ? l10n('workbench.ui.not-projected-reason', 'Not projected: {reason}', { reason: l10n('workbench.ui.no-task-has-been-measured-from-claim-to-done', 'no task has been measured from claim to done yet') }) : l10n('workbench.ui.projected-from-the-median-of-count-measured-tasks', 'Projected from the median of {count} measured tasks: {time} each', { count: view.projection.measured, time: minutes(view.projection.estimateMs) }))),
            view.queued.length ? h('section', { 'data-timeline-queue': '' }, h('h3', { className: 'text-sm font-medium' }, l10n('workbench.ui.queued', 'Queued'), ' ', h('span', { className: 'text-xs font-normal text-muted' }, view.queued.length)),
                h('ul', { className: 'mt-1 text-sm' }, ...view.queued.map(q => h('li', { key: q.id }, q.title)))) : null,
            h('section', { 'data-timeline-waiting': '', className: 'rounded-2xl border border-warn/40 bg-warn/5 px-4 py-3' },
                h('h3', { className: 'text-sm font-medium' }, l10n('workbench.ui.waiting-on-you', 'Waiting on you'), ' ', h('span', { className: 'text-xs font-normal text-muted' }, view.waiting.length)),
                view.waiting.length ? h('ul', { className: 'mt-1 flex flex-col gap-1 text-sm' }, ...view.waiting.map(w => h('li', { key: w.id, 'data-waiting': w.id, 'data-waiting-why': w.why },
                    h('a', { href: hrefs[w.id] }, w.title), ' ', h('span', { className: 'text-xs text-muted' }, w.why === 'assigned' ? l10n('workbench.ui.assigned-to-who', 'Assigned to {who}', { who: w.who.join(', ') }) : w.who.length ? l10n('workbench.ui.blocked-on-who', 'Blocked on {who}', { who: w.who.join(', ') }) : l10n('workbench.ui.blocked-with-no-agent-on-it', 'Blocked with no agent on it'))))) : h('p', { className: 'mt-1 text-sm text-muted' }, l10n('workbench.ui.nothing-waits-on-a-person', 'Nothing waits on a person')))));
}
