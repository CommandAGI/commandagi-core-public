/**
 * The live connection of a cloud thread, in the run view of its run (editors/cloud-thread.js mounts this part; a
 * thread is its run and has no page of its own, owner decision 2026-11-06). It is old commandagi's thread theater on
 * the thread object's socket (`POST /threads/:id/ws-token`, through this page's host door: react/thread-socket.js
 * hostSocketUrl), as the thread's page had it:
 *
 *   chat         with the running cloud agent; the transcript so far paints before the socket replays it
 *   wiring       the thread's model fabric (its bottom tab)
 *   sharing      its access and share (its right tab)
 *   computers    launching a computer, a robot or a service from the account's launchable snapshots
 *   recordings   each embodiment's stream and its recording, in the thread's context tab
 *   live voice   "Talk live with the agent" in the prompt bar's ⋯ (react/live-session.js: a cloud session through the
 *                host's `/platform/v1/threads/<id>/realtime`)
 *
 * The route is internal: a part is mounted by the shell where it belongs and is no page anyone links to.
 */
import { createElement as h } from 'react';
import { ThreadTheater } from '@/components/threads/ThreadTheater';
import { threadsApi } from '@/lib/api';
import { pageApp, Notice } from '../pages.jsx';
import { pageToken } from '../platform.js';
import { l10n } from '../../i18n.js';
import { readPrefetchedThreadTail } from '../../prefetch.js';

const LAUNCHABLE = new Set(['computer', 'simulation']);

async function liveThread({ id, platform }) {
    const me = platform?.state === 'linked' ? platform.account?.id ?? null : null;
    const thread = await threadsApi.get(id, me ?? undefined).catch(e => ({ error: e }));
    if (thread.error) {
        const restricted = /age_restricted/.test(String(thread.error.message));
        return h(Notice, {
            title: restricted ? l10n('workbench.ui.age-restricted-thread', 'An age-restricted thread') : l10n('workbench.ui.the-live-thread-is-not-reachable', 'The live thread is not reachable'),
            body: restricted ? l10n('workbench.ui.age-restricted-thread-body', 'Watching it needs a signed-in account with a date of birth old enough for it (settings, account).') : String(thread.error.message),
        });
    }
    const minted = await fetch(`/platform/v1/threads/${encodeURIComponent(id)}/ws-token`, { method: 'POST', cache: 'no-store', headers: { 'x-commandagi-window': pageToken() } })
        .then(r => (r.ok ? r.json() : null), () => null);
    if (!minted?.wsUrl)
        return h(Notice, { title: l10n('workbench.ui.the-live-thread-is-not-reachable', 'The live thread is not reachable'), body: l10n('workbench.ui.sign-in-to-join-the-live-thread', 'Joining the live thread needs an account that may view it: sign in.') });
    const [launchables, sources, transcript] = await Promise.all([
        me ? threadsApi.launchableSnapshots(me).then(r => r.snapshots.filter(s => LAUNCHABLE.has(s.kind)), () => []) : [],
        me ? threadsApi.librarySources(me, 'snapshot').then(r => r.sources, () => []) : [],
        readPrefetchedThreadTail(id)
            .then(cached => (Array.isArray(cached?.messages) ? cached.messages : null), () => null)
            .then(messages => messages ?? threadsApi.chat(me ?? undefined, id).then(r => r.messages, () => [])),
    ]);
    return h('div', { className: 'h-full min-h-0', 'data-thread-live': id },
        // In the shell, the thread's tab is a tab of the dock, as a run of this computer's folder has it.
        h(ThreadTheater, { thread, wsUrl: minted.wsUrl, role: me && me === thread.ownerId ? 'owner' : 'viewer', launchables, snapshotSources: sources, initialMessages: transcript, dockTab: true }));
}

export default pageApp({
    home: '/live',
    routes: [{ pattern: '/live/:id', render: ({ params, platform }) => liveThread({ id: params.id, platform }) }],
});
