/**
 * The live view of an active thread of the signed-in account (docs/agent-clis.md § the live view of an account's
 * threads): what the account's hosts sync to cloud://home/<account> (workbench.runs.liveThreads reads it, the pure fold
 * is domain/world/thread-live.js). "My Threads" (the Threads Home) shows each one's live state in its row; this view
 * is one opened: it follows the conversation and posts into it.
 */
import { createElement as h, useEffect, useState } from 'react';
import { l10n } from '../../i18n.js';
import { Checkbox } from '../../../ui/src/components/Checkbox.tsx';
import { fieldSmall } from '../fields.js';
import { SendButton } from '../send-button.js';
import { MarkLoading } from '../mark-loading.jsx';

// Each read lists and reads every active thread in full (the cloud drive has no watch), so a few seconds is a request
// loop (browser_signed_in § loops /app/threads). A page that is not shown reads nothing.
const REFRESH_MS = 15000;
const clock = iso => { try { return new Date(iso).toLocaleTimeString(); } catch { return iso; } };
const stateWords = m => m.state === 'working' ? l10n('workbench.ui.live-member-working', 'Working')
    : m.state === 'free' ? l10n('workbench.ui.member-state-free', 'Free')
    : m.state === 'waiting' ? l10n('workbench.ui.live-member-waiting', 'Waiting for a task')
    : m.state === 'at its limit' ? l10n('workbench.ui.member-state-at-limit', 'At its limit')
    : m.state === 'over its cap' ? l10n('workbench.ui.member-state-over-cap', 'Over its usage cap')
    : m.state === 'usage unknown' ? l10n('workbench.ui.live-member-usage-unknown', 'Usage unknown')
    : m.state === 'backing off' ? l10n('workbench.ui.live-member-backing-off', 'Resting after a failed turn')
    : l10n('workbench.ui.live-member-paused', 'Paused: no files grant');
const taskName = t => String(t ?? '').split('/').pop().replace(/\.task\.tsx$|\.md$/, '');
const moneyWords = usd => usd === null || usd === undefined ? l10n('workbench.ui.live-cost-unknown', 'Cost unknown') : `$${usd.toFixed(2)}`;

/** One thread opened: its members, its tasks, its conversation as it grows, and a box that posts into it. */
function OpenThread({ thread, workbench, onPosted }) {
    const [text, setText] = useState(''), [to, setTo] = useState('members'), [now, setNow] = useState(false), [note, setNote] = useState(null);
    const working = thread.members.filter(m => m.task).map(m => m.task);
    const post = () => {
        if (!text.trim()) return;
        const target = to === 'members' ? ['members'] : to.startsWith('task:') ? [to] : [`agent:${to}`];
        void workbench.runs.postLive(thread.id, { text, to: target, now }).then(() => { setText(''); setNote(l10n('workbench.ui.live-post-sent', 'Posted')); onPosted(); }, e => setNote(e.message));
    };
    return h('div', { className: 'border-line flex flex-col gap-2 border-t px-3 py-2 text-xs', 'data-live-open': thread.id },
        h('div', { className: 'flex flex-col gap-1' }, thread.members.map(m => h('div', { key: m.id, 'data-live-member': m.id, 'data-member-state': m.state },
            l10n('workbench.ui.live-member-line', '{id} · {state}{task} · {who}{cost}', {
                id: m.id, state: stateWords(m), task: m.task ? l10n('workbench.ui.member-on-task', ' · on "{task}"', { task: taskName(m.task) }) : '',
                who: m.via ? m.via : m.signIn ? l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: m.signIn }) : l10n('workbench.ui.default-sign-in', 'Default sign-in'), cost: m.costUsd === null ? '' : ` · ${moneyWords(m.costUsd)}`
            })))),
        h('ol', { className: 'border-line max-h-64 overflow-auto border p-2', 'data-live-chat': thread.id }, thread.last.map((r, i) => h('li', { key: `${r.t}-${i}`, className: 'py-0.5' },
            // i18n-ignore: who spoke and what was said, as recorded
            h('span', { className: 'text-muted' }, `${clock(r.t)} ${r.from ?? ''}${r.to ? ` → ${r.to.join(', ')}` : ''}: `), String(r.text ?? '').slice(0, 600)))),
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('select', { className: fieldSmall, value: to, 'aria-label': l10n('workbench.ui.live-post-to', 'Post to'), onChange: e => setTo(e.target.value) },
                h('option', { value: 'members' }, l10n('workbench.ui.live-to-every-member', 'Every member')),
                [...new Set(working)].map(t => h('option', { key: t, value: `task:${t}` }, l10n('workbench.ui.live-to-task', 'Task {task}', { task: taskName(t) }))),
                thread.members.map(m => h('option', { key: m.id, value: m.id }, l10n('workbench.ui.live-to-member', 'Member {id}', { id: m.id })))),
            h('input', { className: `${fieldSmall} min-w-[10rem] flex-1`, value: text, placeholder: l10n('workbench.ui.live-post-placeholder', 'A post into this thread'), 'aria-label': l10n('workbench.ui.live-post-text', 'Post text'), onChange: e => setText(e.target.value), onKeyDown: e => { if (e.key === 'Enter') post(); } }),
            h('label', { className: 'flex items-center gap-1' }, h(Checkbox, { checked: now, onChange: e => setNow(e.target.checked) }), l10n('workbench.ui.interrupt-now', 'Interrupt now')),
            h(SendButton, { disabled: !text.trim(), onClick: post })),
        note ? h('div', { className: 'text-muted', 'data-live-note': true }, note) : null);
}

/**
 * One live thread of the account (`/app/threads/live/:id`: a row of "My Threads" whose run is on another host or in the
 * account's home): its counts, then the thread opened, refreshed while the page is shown.
 */
export function LiveThread({ id, workbench }) {
    const [thread, setThread] = useState(undefined), [error, setError] = useState(null), [tick, setTick] = useState(0);
    useEffect(() => {
        if (!workbench.runs?.liveThreads) return undefined;
        let alive = true;
        const read = () => workbench.runs.liveThreads().then(v => { if (alive) { setThread(v.find(t => t.id === id) ?? null); setError(null); } }, e => { if (alive) setError(e.message); });
        void read();
        const timer = setInterval(() => { if (!document.hidden) void read(); }, REFRESH_MS);
        return () => { alive = false; clearInterval(timer); };
    }, [id, tick]);
    const body = !workbench.runs?.liveThreads ? h('p', { className: 'text-muted text-sm' }, l10n('workbench.ui.live-no-account-drive', 'This page has no account drive to read the live threads from.'))
        : error ? h('div', { className: 'text-bad text-sm' }, error)
            : thread === undefined ? h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.loading', 'Loading…') })
                : thread === null ? h('p', { className: 'text-muted text-sm' }, l10n('workbench.ui.live-thread-not-active', 'This thread is not active now: it ended, or wrote nothing in the last hours.'))
                    : h('div', { className: 'border-line flex flex-col border', 'data-live-thread': thread.id },
                        h('div', { className: 'flex flex-wrap items-baseline gap-3 px-3 py-2 text-sm' },
                            h('span', { className: 'text-muted shrink-0 text-xs' }, thread.home ?? l10n('workbench.ui.live-home-cloud', 'Cloud')),
                            h('span', { className: 'shrink-0 text-xs' }, l10n('workbench.ui.live-members-count', '{count} members · {working} working', { count: thread.members.length, working: thread.members.filter(m => m.state === 'working').length })),
                            h('span', { className: 'text-muted shrink-0 text-xs' }, l10n('workbench.ui.live-tasks-count', '{claimed} claimed · {done} done · {blocked} blocked', thread.tasks)),
                            thread.tasks.unclaimed ? h('span', { className: 'text-muted shrink-0 text-xs' }, l10n('workbench.ui.live-tasks-unclaimed', '{count} unclaimed', { count: thread.tasks.unclaimed })) : null,
                            h('span', { className: 'text-muted shrink-0 text-xs' }, moneyWords(thread.costUsd)),
                            h('span', { className: 'text-muted shrink-0 text-xs' }, clock(thread.lastAt))),
                        h(OpenThread, { thread, workbench, onPosted: () => setTick(n => n + 1) }));
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6', 'data-live-threads': true },
        h('h2', { className: 'text-text-strong text-sm font-medium' }, thread?.title ?? id),
        h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.live-threads-hint', 'Every thread of your account that is not ended and wrote something in the last hours, on any of your hosts: the hosts sync their run folders to your account, so this is what they record, as it is recorded.')),
        body);
}
