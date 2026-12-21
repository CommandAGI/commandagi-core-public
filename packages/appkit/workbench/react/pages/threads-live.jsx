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
import { parseEntityLinks } from '../../entity-links.js';
import { buildPinnedThreadTree } from '../../thread-tree.js';
import {
    createScrollPinState,
    jumpToBottom,
    onNewMessages,
    onUserScroll,
    resolveMessageJumpIndex,
} from '../../thread-scroll.js';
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

const STATUS_DOT_CLASS = {
    running: 'bg-good',
    attention: 'bg-warn',
    idle: 'bg-muted',
    paused: 'bg-muted/60',
}; // i18n-ignore: Tailwind classes

const toThreadTreeInput = t => {
    if (!t || typeof t !== 'object')
        return t;
    const hasExplicitStatus = typeof t.status === 'string' || typeof t.state === 'string' || t.paused === true || t.archived === true;
    if (hasExplicitStatus)
        return t;
    const members = Array.isArray(t.members) ? t.members : [];
    const blocked = (t.tasks?.blocked ?? 0) > 0
        || members.some(m => m.state === 'at its limit' || m.state === 'over its cap' || m.state === 'backing off' || m.state === 'no files grant');
    const working = members.some(m => m.state === 'working');
    const status = t.ended ? 'archived' : blocked ? 'blocked' : working ? 'running' : 'idle';
    return { ...t, status };
};

const flattenThreadNodes = (nodes, out = []) => {
    const stack = [];
    for (let i = nodes.length - 1; i >= 0; i--)
        stack.push(nodes[i]);
    while (stack.length > 0) {
        const node = stack.pop();
        out.push(node);
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i--)
            stack.push(children[i]);
    }
    return out;
};

const buildEntityDisplayLookup = (threads, currentThread) => {
    const names = new Map();
    if (Array.isArray(threads)) {
        for (const t of threads) {
            if (t?.id && t?.title)
                names.set(`thread:${t.id}`, t.title);
            if (t?.home)
                names.set(`computer:${t.home}`, t.home);
        }
    }
    if (currentThread?.id && currentThread?.title)
        names.set(`thread:${currentThread.id}`, currentThread.title);
    if (currentThread?.home)
        names.set(`computer:${currentThread.home}`, currentThread.home);
    return (kind, id, raw) => names.get(`${kind}:${id}`) ?? names.get(raw) ?? null;
};

/**
 * Active-thread list row wired with 60ms hover-dwell and immediate pointerDown tail prefetching.
 */
export function LiveThreadRow({ item, active = false, onOpen, statusDot = 'idle', depth = 0, paused = false }) {
    const prefetch = useThreadTailPrefetch(item?.id, threadRevisionOf(item));
    if (!item?.id)
        return null;
    const dotClass = STATUS_DOT_CLASS[statusDot] ?? STATUS_DOT_CLASS.idle;
    const indentRem = Math.min(Math.max(0, depth), 6) * 0.875;
    return h('button', {
        type: 'button',
        className: `border-line hover:border-line-strong flex items-center justify-between gap-3 border px-3 py-1.5 text-left text-xs ${active ? 'bg-surface-2 text-text-strong border-line-strong' : 'text-muted'} ${paused ? 'opacity-70' : ''}`,
        style: indentRem > 0 ? { marginLeft: `${indentRem}rem` } : undefined,
        'aria-current': active ? 'page' : undefined,
        'data-live-thread-row': item.id,
        'data-thread-status-dot': statusDot,
        'data-thread-depth': depth,
        ...prefetch,
        onClick: () => onOpen?.(item.id),
    },
    h('span', { className: 'flex min-w-0 items-center gap-2' },
        h('span', {
            className: `inline-block h-2 w-2 shrink-0 rounded-full ${dotClass}`,
            'aria-hidden': true,
            'data-status-dot': statusDot,
        }),
        h('span', { className: 'min-w-0 truncate' }, item.title ?? item.id)),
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
export function LiveChatMessage({ entry, lookupDisplayName, onNavigate, index, focused = false }) {
    const rawText = String(entry?.text ?? '');
    // i18n-ignore: who spoke and what was said, as recorded
    const prefix = `${clock(entry?.t)} ${entry?.from ?? ''}${entry?.to ? ` → ${entry.to.join(', ')}` : ''}: `;
    const itemProps = {
        className: focused ? 'bg-surface-2/60 rounded-xs py-0.5 outline-none' : 'py-0.5',
        ...(typeof index === 'number' ? { 'data-message-index': index, tabIndex: -1 } : {}),
        ...(focused ? { 'data-message-focused': '' } : {}),
    };
    if (isRoutineTelemetryMessage(entry)) {
        return h('li', { ...itemProps, 'data-telemetry-folded': '' },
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
    const tokens = parseEntityLinks(rawText.slice(0, 600), lookupDisplayName);
    const body = tokens.map((tok, idx) => tok.type === 'entity'
        ? h('a', {
            key: `${idx}-${tok.raw}`,
            href: tok.href,
            title: tok.raw,
            className: 'bg-accent-soft text-accent border-line hover:border-line-strong mx-0.5 inline-flex items-center rounded-pill border px-1.5 py-0 text-[11px] font-medium no-underline hover:underline',
            'data-entity-pill': tok.kind,
            'data-entity-id': tok.id,
            onClick: onNavigate ? e => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
                    return;
                e.preventDefault();
                onNavigate(tok.href);
            } : undefined,
        }, tok.displayName)
        : tok.text);
    return h('li', itemProps,
        h('span', { className: 'text-muted' }, prefix),
        body);
}

/** One thread opened: its members, its tasks, its conversation as it grows, and a box that posts into it. */
function OpenThread({ thread, workbench, lookupDisplayName, onPosted }) {
    const messages = Array.isArray(thread.last) ? thread.last : [];
    const lastSentMessageId = lastSentIdOf(thread);
    const [text, setText] = useState(() => loadComposerDraft(safeDraftStorage(), thread.id, lastSentMessageId));
    const [to, setTo] = useState('members'), [now, setNow] = useState(false), [note, setNote] = useState(null);
    const [scrollPin, setScrollPin] = useState(() => createScrollPinState());
    const [focusedIndex, setFocusedIndex] = useState(-1);
    const threadIdRef = useRef(thread.id);
    const listRef = useRef(null);
    const scrollPinRef = useRef(scrollPin);
    const focusedIndexRef = useRef(-1);
    const prevCountRef = useRef(messages.length);
    const prevLastIdRef = useRef(lastSentMessageId);

    const updateScrollPin = useCallback(next => {
        scrollPinRef.current = next;
        setScrollPin(next);
    }, []);
    const scrollListToBottom = useCallback(() => {
        const el = listRef.current;
        if (!el)
            return;
        el.scrollTop = el.scrollHeight;
    }, []);

    useEffect(() => {
        if (threadIdRef.current !== thread.id) {
            threadIdRef.current = thread.id;
            prevCountRef.current = messages.length;
            prevLastIdRef.current = lastSentMessageId;
            focusedIndexRef.current = -1;
            setFocusedIndex(-1);
            updateScrollPin(createScrollPinState());
            setText(loadComposerDraft(safeDraftStorage(), thread.id, lastSentMessageId));
            scrollListToBottom();
            return;
        }
        const prevCount = prevCountRef.current;
        const prevLastId = prevLastIdRef.current;
        const delta = messages.length > prevCount
            ? messages.length - prevCount
            : (messages.length > 0 && lastSentMessageId && lastSentMessageId !== prevLastId ? 1 : 0);
        prevCountRef.current = messages.length;
        prevLastIdRef.current = lastSentMessageId;
        if (delta > 0) {
            const res = onNewMessages(scrollPinRef.current, delta);
            updateScrollPin(res.state);
            if (res.shouldScrollToBottom)
                scrollListToBottom();
        }
    }, [thread.id, messages.length, lastSentMessageId, updateScrollPin, scrollListToBottom]);

    const handleScroll = useCallback(e => {
        const el = e.currentTarget;
        const next = onUserScroll(scrollPinRef.current, {
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
        });
        if (next.pinned !== scrollPinRef.current.pinned || next.unreadCount !== scrollPinRef.current.unreadCount)
            updateScrollPin(next);
    }, [updateScrollPin]);

    const handleJumpToBottom = useCallback(() => {
        const res = jumpToBottom(scrollPinRef.current);
        updateScrollPin(res.state);
        if (res.shouldScrollToBottom)
            scrollListToBottom();
    }, [scrollListToBottom, updateScrollPin]);

    const handleKeyDown = useCallback(e => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
            return;
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
            return;
        const direction = e.key === 'ArrowUp' ? 'prev' : 'next';
        const nextIndex = resolveMessageJumpIndex(focusedIndexRef.current, messages.length, direction);
        if (nextIndex < 0)
            return;
        e.preventDefault();
        focusedIndexRef.current = nextIndex;
        setFocusedIndex(nextIndex);
        const itemEl = listRef.current?.querySelector(`[data-message-index="${nextIndex}"]`);
        if (itemEl) {
            itemEl.scrollIntoView?.({ block: 'nearest' });
            itemEl.focus?.({ preventScroll: true });
        }
    }, [messages.length]);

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
    return h('div', { className: 'border-line flex flex-col gap-2 border-t px-3 py-2 text-xs', 'data-live-open': thread.id, onKeyDown: handleKeyDown },
        h('div', { className: 'flex flex-col gap-1' }, thread.members.map(m => h('div', { key: m.id, 'data-live-member': m.id, 'data-member-state': m.state },
            l10n('workbench.ui.live-member-line', '{id} · {state}{task} · {who}{cost}', {
                id: m.id, state: stateWords(m), task: m.task ? l10n('workbench.ui.member-on-task', ' · on "{task}"', { task: taskName(m.task) }) : '',
                who: m.via ? m.via : m.signIn ? l10n('workbench.ui.sign-in-name', 'Sign-in {name}', { name: m.signIn }) : l10n('workbench.ui.default-sign-in', 'Default sign-in'), cost: m.costUsd === null ? '' : ` · ${moneyWords(m.costUsd)}`
            })))),
        h('div', { className: 'relative' },
            h('ol', {
                ref: listRef,
                className: 'border-line max-h-64 overflow-auto border p-2',
                'data-live-chat': thread.id,
                'data-scroll-pinned': scrollPin.pinned ? 'true' : 'false',
                onScroll: handleScroll,
            }, messages.map((r, i) => h(LiveChatMessage, {
                key: `${r.t}-${i}`,
                entry: r,
                index: i,
                focused: focusedIndex === i,
                lookupDisplayName,
                onNavigate: workbench.navigate ? href => workbench.navigate(href) : undefined,
            }))),
            !scrollPin.pinned && scrollPin.unreadCount > 0
                ? h('button', {
                    type: 'button',
                    className: 'bg-surface-2 text-text-strong border-line-strong hover:bg-surface absolute right-3 bottom-2 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium shadow-sm',
                    'data-jump-to-latest': true,
                    'data-unread-count': scrollPin.unreadCount,
                    title: l10n('workbench.ui.jump-to-the-newest-moment', 'Jump to the newest moment'),
                    onClick: handleJumpToBottom,
                },
                h('span', { 'aria-hidden': true }, '↓'),
                h('span', null, l10n('workbench.ui.latest', 'Latest')),
                h('span', { className: 'bg-accent-soft text-accent rounded-full px-1.5 text-[10px]' }, String(scrollPin.unreadCount)))
                : null),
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
    const lookupDisplayName = buildEntityDisplayLookup(threads, thread);
    const threadTree = threads && threads.length > 1 ? buildPinnedThreadTree(threads.map(toThreadTreeInput)) : null;
    const activeNodes = threadTree ? flattenThreadNodes(threadTree.active) : [];
    const pausedNodes = threadTree ? threadTree.paused : [];
    const openLiveThread = nextId => workbench.navigate?.(`/app/threads/live/${encodeURIComponent(nextId)}`);
    const list = threadTree ? h('nav', { className: 'flex flex-col gap-2', 'aria-label': l10n('workbench.ui.threads', 'Threads'), 'data-live-thread-list': true },
        activeNodes.length ? h('div', { className: 'flex flex-col gap-1', 'data-live-thread-active-tree': true },
            activeNodes.map(node => h(LiveThreadRow, {
                key: node.id,
                item: node.thread,
                active: node.id === id,
                statusDot: node.statusDot,
                depth: node.depth,
                onOpen: openLiveThread,
            }))) : null,
        pausedNodes.length ? h('div', { className: 'flex flex-col gap-1', 'data-live-thread-paused-list': true },
            h('div', { className: 'text-muted px-1 text-[11px]' }, l10n('workbench.ui.live-threads-paused', 'Paused or archived')),
            pausedNodes.map(node => h(LiveThreadRow, {
                key: node.id,
                item: node.thread,
                active: node.id === id,
                statusDot: node.statusDot,
                depth: 0,
                paused: true,
                onOpen: openLiveThread,
            }))) : null) : null;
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
                        h(OpenThread, { thread, workbench, lookupDisplayName, onPosted: () => setTick(n => n + 1) }));
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6', 'data-live-threads': true },
        h('h2', { className: 'text-text-strong text-sm font-medium' }, thread?.title ?? id),
        h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.live-threads-hint', 'Every thread of your account that is not ended and wrote something in the last hours, on any of your hosts: the hosts sync their run folders to your account, so this is what they record, as it is recorded.')),
        list,
        body);
}
