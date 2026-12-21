/**
 * The live view of an active thread of the signed-in account (docs/agent-clis.md § the live view of an account's
 * threads): what the account's hosts sync to cloud://home/<account> (workbench.runs.liveThreads reads it, the pure fold
 * is domain/world/thread-live.js). "My Threads" (the Threads Home) shows each one's live state in its row; this view
 * is one opened: it follows the conversation and posts into it.
 */
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_DWELL_MS, prefetchThreadTail } from '../../prefetch.js';
import { clearComposerDraft, loadComposerDraft, saveComposerDraft } from '../../composer-draft.js';
import { isRoutineTelemetryMessage, summarizeTelemetryMessage } from '../../telemetry-fold.js';
import { l10n } from '../../i18n.js';
import { Checkbox } from '../../../ui/src/components/Checkbox.tsx';
import { fieldSmall } from '../fields.js';
import { SendButton } from '../send-button.js';
import { MarkLoading } from '../mark-loading.jsx';

// Each read lists and reads every active thread in full (the cloud drive has no watch), so a few seconds is a request
// loop (browser_signed_in § loops /app/threads). A page that is not shown reads nothing.
const REFRESH_MS = 15000;
const PREWARM_TOP_COUNT = 5;
const HOVER_DWELL_MS = DEFAULT_DWELL_MS;
const threadRevisionOf = t => t?.revision ?? t?.lastAt ?? t?.updatedAt ?? undefined;

/**
 * Returns hover-dwell (60ms) and immediate pointerDown prefetch handlers for a thread row.
 * Cancels pending dwell timers on pointerLeave, pointerCancel, or unmount.
 */
export function useThreadTailPrefetch(threadId, revision) {
    const timerRef = useRef(null);
    const cancel = useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);
    useEffect(() => cancel, [cancel, threadId, revision]);
    const onPointerEnter = useCallback(() => {
        cancel();
        if (!threadId) return;
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            void prefetchThreadTail(threadId, { revision });
        }, HOVER_DWELL_MS);
    }, [cancel, threadId, revision]);
    const onPointerDown = useCallback(() => {
        cancel();
        if (!threadId) return;
        void prefetchThreadTail(threadId, { revision });
    }, [cancel, threadId, revision]);
    return { onPointerEnter, onPointerLeave: cancel, onPointerCancel: cancel, onPointerDown };
}

/**
 * Idle-prewarm the top visible threads' slim tails via `requestIdleCallback`
 * (with `setTimeout` fallback), cleaning up on unmount or list changes.
 */
export function useThreadTailPrewarm(threads, limit = PREWARM_TOP_COUNT) {
    const top = (Array.isArray(threads) ? threads : [])
        .slice(0, limit)
        .filter(t => t && typeof t.id === 'string' && t.id);
    const key = top.map(t => `${t.id}@${threadRevisionOf(t) ?? ''}`).join('|');
    useEffect(() => {
        if (!key) return undefined;
        let cancelled = false;
        const run = () => {
            if (cancelled) return;
            for (const t of top)
                void prefetchThreadTail(t.id, { revision: threadRevisionOf(t) });
        };
        if (typeof globalThis.requestIdleCallback === 'function') {
            const idleId = globalThis.requestIdleCallback(run, { timeout: 1500 });
            return () => {
                cancelled = true;
                if (typeof globalThis.cancelIdleCallback === 'function')
                    globalThis.cancelIdleCallback(idleId);
            };
        }
        const timer = setTimeout(run, 150);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [key]);
}

/**
 * Active-thread list row wired with 60ms hover-dwell and immediate pointerDown tail prefetching.
 */
export function LiveThreadRow({ item, active = false, onOpen }) {
    const prefetch = useThreadTailPrefetch(item?.id, threadRevisionOf(item));
    if (!item?.id)
        return null;
    return h('button', {
        type: 'button',
        className: `border-line hover:border-line-strong flex items-center justify-between gap-3 border px-3 py-1.5 text-left text-xs ${active ? 'bg-surface-2 text-text-strong border-line-strong' : 'text-muted'}`,
        'aria-current': active ? 'page' : undefined,
        'data-live-thread-row': item.id,
        ...prefetch,
        onClick: () => onOpen?.(item.id),
    },
    h('span', { className: 'min-w-0 truncate' }, item.title ?? item.id),
    h('span', { className: 'text-muted shrink-0' }, clock(item.lastAt)));
}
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

const lastSentIdOf = thread => {
    const last = Array.isArray(thread?.last) ? thread.last : [];
    const entry = last.length ? last[last.length - 1] : null;
    if (!entry)
        return '';
    if (typeof entry.id === 'string' || typeof entry.id === 'number')
        return String(entry.id);
    return `${entry.t ?? ''}:${last.length}`;
};
const safeDraftStorage = () => {
    try {
        return globalThis.localStorage ?? null;
    }
    catch {
        return null;
    }
};

/**
 * One message row inside a live thread's transcript. Routine telemetry, heartbeat,
 * pulse, and verbose tool-status dumps are wrapped in a default-collapsed native
 * `<details>` with a crisp one-line `<summary>`; human messages, alerts, and normal
 * replies always render inline.
 */
export function LiveChatMessage({ entry }) {
    const rawText = String(entry?.text ?? '');
    // i18n-ignore: who spoke and what was said, as recorded
    const prefix = `${clock(entry?.t)} ${entry?.from ?? ''}${entry?.to ? ` → ${entry.to.join(', ')}` : ''}: `;
    if (isRoutineTelemetryMessage(entry)) {
        return h('li', { className: 'py-0.5', 'data-telemetry-folded': '' },
            h('details', { className: 'group' },
                h('summary', {
                    className: 'text-muted hover:text-text-soft flex cursor-pointer list-none items-center gap-1.5 select-none',
                    'data-telemetry-summary': '',
                },
                    h('span', { className: 'inline-block text-[10px] transition-transform group-open:rotate-90', 'aria-hidden': true }, '▸'),
                    h('span', { className: 'shrink-0' }, prefix),
                    h('span', { className: 'min-w-0 truncate' }, summarizeTelemetryMessage(entry))),
                h('pre', {
                    className: 'border-line bg-surface-2 text-muted mt-1 max-h-48 overflow-auto border p-2 font-mono text-[11px] whitespace-pre-wrap break-words',
                    'data-telemetry-body': '',
                }, rawText)));
    }
    return h('li', { className: 'py-0.5' },
        h('span', { className: 'text-muted' }, prefix),
        rawText.slice(0, 600));
}

/** One thread opened: its members, its tasks, its conversation as it grows, and a box that posts into it. */
function OpenThread({ thread, workbench, onPosted }) {
    const lastSentMessageId = lastSentIdOf(thread);
    const [text, setText] = useState(() => loadComposerDraft(safeDraftStorage(), thread.id, lastSentMessageId));
    const [to, setTo] = useState('members'), [now, setNow] = useState(false), [note, setNote] = useState(null);
    const threadIdRef = useRef(thread.id);
    useEffect(() => {
        if (threadIdRef.current !== thread.id) {
            threadIdRef.current = thread.id;
            setText(loadComposerDraft(safeDraftStorage(), thread.id, lastSentMessageId));
        }
    }, [thread.id, lastSentMessageId]);
    const updateText = value => {
        setText(value);
        saveComposerDraft(safeDraftStorage(), thread.id, lastSentMessageId, value);
    };
    const working = thread.members.filter(m => m.task).map(m => m.task);
    const post = () => {
        if (!text.trim()) return;
        const target = to === 'members' ? ['members'] : to.startsWith('task:') ? [to] : [`agent:${to}`];
        void workbench.runs.postLive(thread.id, { text, to: target, now }).then(() => { clearComposerDraft(safeDraftStorage(), thread.id); setText(''); setNote(l10n('workbench.ui.live-post-sent', 'Posted')); onPosted(); }, e => setNote(e.message));
    };
    return h('div', { className: 'border-line flex flex-col gap-2 border-t px-3 py-2 text-xs', 'data-live-open': thread.id },
        h('div', { className: 'flex flex-col gap-1' }, thread.members.map(m => h('div', { key: m.id, 'data-live-member': m.id, 'data-member-state': m.state },
            l10n('workbench.ui.live-member-line', '{id} · {state}{task} · {who}{cost}', {
                id: m.id, state: stateWords(m), task: m.task ? l10n('workbench.ui.member-on-task', ' · on "{task}"', { task: taskName(m.task) }) : '',
                who: m.via ? m.via : m.signIn ? l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: m.signIn }) : l10n('workbench.ui.default-sign-in', 'Default sign-in'), cost: m.costUsd === null ? '' : ` · ${moneyWords(m.costUsd)}`
            })))),
        h('ol', { className: 'border-line max-h-64 overflow-auto border p-2', 'data-live-chat': thread.id }, thread.last.map((r, i) => h(LiveChatMessage, { key: `${r.t}-${i}`, entry: r }))),
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('select', { className: fieldSmall, value: to, 'aria-label': l10n('workbench.ui.live-post-to', 'Post to'), onChange: e => setTo(e.target.value) },
                h('option', { value: 'members' }, l10n('workbench.ui.live-to-every-member', 'Every member')),
                [...new Set(working)].map(t => h('option', { key: t, value: `task:${t}` }, l10n('workbench.ui.live-to-task', 'Task {task}', { task: taskName(t) }))),
                thread.members.map(m => h('option', { key: m.id, value: m.id }, l10n('workbench.ui.live-to-member', 'Member {id}', { id: m.id })))),
            h('input', { className: `${fieldSmall} min-w-[10rem] flex-1`, value: text, placeholder: l10n('workbench.ui.live-post-placeholder', 'A post into this thread'), 'aria-label': l10n('workbench.ui.live-post-text', 'Post text'), onChange: e => updateText(e.target.value), onKeyDown: e => { if (e.key === 'Enter') post(); } }),
            h('label', { className: 'flex items-center gap-1' }, h(Checkbox, { checked: now, onChange: e => setNow(e.target.checked) }), l10n('workbench.ui.interrupt-now', 'Interrupt now')),
            h(SendButton, { disabled: !text.trim(), onClick: post })),
        note ? h('div', { className: 'text-muted', 'data-live-note': true }, note) : null);
}

/**
 * One live thread of the account (`/app/threads/live/:id`: a row of "My Threads" whose run is on another host or in the
 * account's home): its counts, then the thread opened, refreshed while the page is shown.
 */
export function LiveThread({ id, workbench }) {
    const [threads, setThreads] = useState(undefined), [error, setError] = useState(null), [tick, setTick] = useState(0);
    useEffect(() => {
        if (!workbench.runs?.liveThreads) return undefined;
        let alive = true;
        const read = () => workbench.runs.liveThreads().then(v => { if (alive) { setThreads(Array.isArray(v) ? v : []); setError(null); } }, e => { if (alive) setError(e.message); });
        void read();
        const timer = setInterval(() => { if (!document.hidden) void read(); }, REFRESH_MS);
        return () => { alive = false; clearInterval(timer); };
    }, [id, tick]);
    useThreadTailPrewarm(threads);
    const thread = threads === undefined ? undefined : (threads.find(t => t.id === id) ?? null);
    const list = threads && threads.length > 1 ? h('nav', { className: 'flex flex-col gap-1', 'aria-label': l10n('workbench.ui.threads', 'Threads'), 'data-live-thread-list': true },
        threads.map(item => h(LiveThreadRow, {
            key: item.id,
            item,
            active: item.id === id,
            onOpen: nextId => workbench.navigate?.(`/app/threads/live/${encodeURIComponent(nextId)}`),
        }))) : null;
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
        list,
        body);
}
