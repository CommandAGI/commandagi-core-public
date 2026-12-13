/**
 * The device network in the workbench (docs/commandagi.md §3.6). It reads /network/state from the local host (this
 * host, paired hosts, sessions and, on request, the account's hosts) and builds the tree hosts → worlds → units →
 * channels for the devices app. A channel is live where a stream is open. The relay (local-host relay.mjs, POST
 * /network/call) reaches a paired host; its tree shows as it answered, with the time. This module never binds a
 * channel by itself.
 */
import { networkTree } from '../../domain/world/network.js';
import { followFrameReader } from '../../domain/world/relay-frames.js';
import { PeerSource } from '../../runtime/adapters/files.js';
import { l10n } from './i18n.js';

let svc = null, state = null, fetchedAt = 0, inflight = null;
const listeners = new Set();
const ACCOUNT_KEY = 'commandagi-network-account', FRESH_MS = 8000;
const wantsAccount = () => { try {
    return localStorage.getItem(ACCOUNT_KEY) === '1';
}
catch {
    return false;
} };
/**
 * Shell services: token() (null on a hosted page), worldSet() (the worlds of the focused pane's place), defs(), live(world, uid, channel) → true when this
 * page holds a stream on that channel.
 */
export function configureNetwork(services) { svc = services; }
/** Called when the network state changes (read again, paired, forgotten). */
export function onNetwork(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => { for (const fn of listeners)
    fn(state); };
/** What each paired host answered through the relay: { [host id]: { tree?, at?, error? } }. */
const remote = {};
/** One call to a paired host through the relay (/network/call), as this page's person. → its answer */
export async function callPeer(host, method, args = {}) {
    const token = svc?.token?.();
    if (!token)
        throw Error(l10n('workbench.ui.reaching-another-host-needs-the-local', 'Reaching another host needs the local host (the desktop app, or `commandagi daemon`)'));
    const r = await fetch('/network/call', { method: 'POST', headers: { 'x-commandagi-window': token, 'content-type': 'application/json' }, body: JSON.stringify({ host, method, args }) });
    if (!r.ok)
        // The other host's refusal keeps its status, as a drive's own does: a save that met another writer is 412, a
        // write under no grant 403 (files.js changedElsewhere reads them).
        throw Object.assign(Error(await r.text()), { status: r.status });
    return (await r.json()).answer;
}
/**
 * Follow a channel session ({ session }) or a growing project file ({ path, offset?, window?, live? }) on a paired host
 * (/network/follow). No polling: `onData(push)` runs per push (bytes come as a Uint8Array in `bytes`, never base64);
 * `onEnd({ reason })` runs once. → { answer, close() }
 *
 * Flow control is this page's reading: the local host credits the other host only after it writes each push, so a slow
 * reader slows the other host and nothing piles up between. `live` (a `.mjpeg` file) lets a lagging view skip to a
 * frame near the end; a push `{ kind: 'skipped', from, to }` says where.
 */
export async function followPeer(host, args, { onData = () => { }, onEnd = () => { } } = {}) {
    const token = svc?.token?.();
    if (!token)
        throw Error(l10n('workbench.ui.reaching-another-host-needs-the-local', 'Reaching another host needs the local host (the desktop app, or `commandagi daemon`)'));
    const abort = new AbortController();
    const r = await fetch('/network/follow', { method: 'POST', headers: { 'x-commandagi-window': token, 'content-type': 'application/json' }, body: JSON.stringify({ host, args }), signal: abort.signal });
    if (!r.ok)
        throw Error(await r.text());
    const reader = r.body.getReader(), frames = followFrameReader();
    let ended = false, resolveAnswer, rejectAnswer;
    const answer = new Promise((res, rej) => { resolveAnswer = res; rejectAnswer = rej; });
    const end = reason => { if (ended)
        return; ended = true; onEnd({ reason }); };
    void (async () => {
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                for (const m of frames.feed(value)) {
                    if ('answer' in m)
                        resolveAnswer(m.answer);
                    else if ('push' in m) {
                        // Read the next chunk only after `onData` finishes: a slow page must be a slow reader, so the
                        // local host's drain (and the other host's window) slows too.
                        try {
                            await onData(m.push);
                        }
                        catch { /* the follower's own failure */ }
                    }
                    else if ('end' in m)
                        end(m.end?.reason ?? 'ended');
                }
            }
            rejectAnswer(Error(l10n('workbench.ui.the-follow-closed-before-its-answer', 'The follow closed before its answer')));
            end(l10n('workbench.ui.the-follow-closed', 'The follow closed'));
        }
        catch (e) {
            rejectAnswer(e);
            end(abort.signal.aborted ? l10n('workbench.ui.let-go', 'Let go') : e.message);
        }
    })();
    return { answer: await answer, close: () => abort.abort() };
}
/** A paired host's drive (`local://<host>/<mount>`) as a file source (read-only), for the explorer and editor panes. */
export function peerSource(host, mount = 'home') {
    const peer = state?.peers?.find(p => p.id === host);
    return new PeerSource(host, peer?.name ?? host, (method, args) => callPeer(host, method, args), (args, handlers) => followPeer(host, args, handlers), mount);
}
/**
 * The drives a paired host offers (`hello` answers `mounts`: its home and its settings' host.mounts), asked once per
 * host while this page is open; until it answers (or when it cannot), its home alone. Calls `changed()` when it does.
 */
const offered = new Map(); // host id → { mounts: [{ name }] | null, asked }
export function peerMounts(host) {
    let o = offered.get(host);
    if (!o) {
        o = { mounts: null };
        offered.set(host, o);
        void callPeer(host, 'hello').then(a => { o.mounts = (Array.isArray(a?.mounts) ? a.mounts : []).filter(m => typeof m?.name === 'string'); changed(); }, () => { });
    }
    return o.mounts?.length ? o.mounts : [{ name: 'home' }];
}
/** Ask a paired host for its worlds → units → channels. The first call also completes the pairing. */
export async function reachPeer(host) {
    try {
        remote[host] = { tree: await callPeer(host, 'tree'), at: new Date().toISOString() };
    }
    catch (e) {
        remote[host] = { error: e.message };
        throw e;
    }
    finally {
        changed();
        void refreshNetwork({ force: true });
    }
    return remote[host].tree;
}
export const peerAnswer = host => remote[host] ?? null;
/** The last /network/state; null with no local host or before the first read. */
export const networkState = () => state;
/** Read /network/state again; at most one request at a time. */
export function refreshNetwork({ force = false } = {}) {
    const token = svc?.token?.();
    if (!token)
        return Promise.resolve(null);
    if (inflight)
        return inflight;
    if (!force && state && Date.now() - fetchedAt < FRESH_MS)
        return Promise.resolve(state);
    inflight = fetch(`/network/state${wantsAccount() ? '?account=1' : ''}`, { headers: { 'x-commandagi-window': token } })
        .then(async r => { if (!r.ok)
        throw Error(await r.text()); return r.json(); })
        .then(s => { state = s; }, () => { /* the last state stands; the next read tries again */ })
        .finally(() => { fetchedAt = Date.now(); inflight = null; changed(); });
    return inflight;
}
/** POST one network action (offer, accept, forget), then read the state again. */
export async function networkAction(route, body = {}) {
    const token = svc?.token?.();
    if (!token)
        throw Error(l10n('workbench.ui.pairing-needs-the-local-host-the-2', 'Pairing needs the local host (the desktop app, or `commandagi daemon` / `pnpm workbench:dev`)'));
    const r = await fetch(`/network/${route}`, { method: 'POST', headers: { 'x-commandagi-window': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok)
        throw Error(await r.text());
    const out = await r.json();
    void refreshNetwork({ force: true });
    return out;
}
/** Whether to list the account's hosts. The person chooses; the local host then reads the account listing. */
export function setAccountListing(on) {
    try {
        localStorage.setItem(ACCOUNT_KEY, on ? '1' : '0');
    }
    catch { /* private mode: this session only */ }
    void refreshNetwork({ force: true });
}
export const accountListing = wantsAccount;
/** A channel is live here when this page holds a stream on it, or the host has an agent session on it. */
export function isLive(world, uid, channel) {
    return !!svc?.live?.(world, uid, channel) || !!state?.sessions?.some(s => s.world === world && s.unit === uid && s.channel === channel);
}
/** The tree the tab and the devices app share (core/network.js networkTree over what this page resolved). */
export function currentTree() {
    const ws = svc?.worldSet?.();
    return networkTree({ state, worlds: ws?.worlds ?? [], defs: svc?.defs?.() ?? {}, live: isLive, remote });
}
