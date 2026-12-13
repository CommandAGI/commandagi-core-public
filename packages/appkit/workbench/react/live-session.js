/**
 * Live sessions with a thread's realtime agent (docs/realtime-agents.md): a thread of this folder talks to this
 * computer's host (local-host/realtime.mjs); a cloud thread talks to the api worker (routes/realtime.ts) through the
 * host's one door (`/platform/v1/threads/<id>/realtime`, the socket `/platform/v1/rt/realtime/<session>`), with the same
 * messages on the socket. The thread theater's voice hook (`useThreadVoice`: old commandagi's VoiceModeProvider,
 * swapped for this module by the bundler) starts and ends them: the prompt bar's ⋯ "Talk live with the agent" opens a
 * session with the microphone, "Show the camera" and "Share the screen" turn video on and off in the same session (a
 * voice session of an agent that sees plans the camera and the screen from its start: `plan.shows`). Giving or taking
 * a unit opens a new session with the new media; the new one is told the conversation so far.
 *
 *   microphone  PCM16 at 24 kHz (an AudioContext at that rate, read by a ScriptProcessor), sent in pieces of ~85 ms;
 *               what is said before the socket opens is kept and sent when it opens
 *   speaker     the model's PCM16 played in order with Web Audio; `clear` (the person spoke over it) stops it at once
 *   video       a camera (getUserMedia) or the screen (getDisplayMedia) as JPEG frames, no faster than the plan's fps
 *   lines       what is heard and said is written to the thread's conversation by the host; each line read again at once
 *
 * A thread id this folder's runs know is a local thread; any other is a cloud thread. A unit of the world is given only in a local thread (this computer's control path drives it).
 */
import { createElement as h, useSyncExternalStore } from 'react';
import { Icons } from '@commandagi/ui';
import { setVoiceRich, clearVoiceRich } from '@/components/voice/voiceStore';
import { toastError } from '@/components/Toast';
import { boundRuns, refreshRun, runNotice, isRunOpen } from './thread-socket.js';
import { pageToken } from './platform.js';
import { l10n } from '../i18n.js';

const RATE = 24000;
const VIDEO_SOURCES = ['camera', 'screen'];
const live = new Map(); // run id → { status, media, session, client }
const agents = new Map(); // run id → { realtime, video } | 'reading'
const listeners = new Set();
let version = 0;
const changed = () => { version++; for (const f of listeners) f(); };

function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
const fromBase64 = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));

/**
 * One session's media on this page: its socket, the microphone, the speaker and the video sources.
 * → { stop(), video(source, on), analyser }. `onLine` on each line the host wrote, `onEnd(reason)` once.
 */
async function openMedia({ socket, plan, onLine, onEnd }) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${socket}`);
    const waiting = [], streams = [], showing = new Map(); // source → { stream, timer }
    let ended = false, ctx = null, analyser = null, playing = new Set(), next = 0, muted = false;
    const send = m => { const text = JSON.stringify(m); if (ws.readyState === 1) ws.send(text); else if (ws.readyState === 0) waiting.push(text); };
    ws.onopen = () => { for (const t of waiting.splice(0)) ws.send(t); };
    const stopAll = () => { for (const s of playing) try { s.stop(); } catch { } playing = new Set(); next = 0; };
    function end(reason) {
        if (ended) return;
        ended = true;
        for (const s of streams) for (const tr of s.getTracks()) tr.stop();
        for (const v of showing.values()) { clearInterval(v.timer); for (const tr of v.stream.getTracks()) tr.stop(); }
        stopAll();
        void ctx?.close().catch(() => { });
        try { ws.close(); } catch { }
        onEnd(reason);
    }
    ws.onmessage = e => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'line') onLine(m);
        else if (m.type === 'clear') stopAll();
        else if (m.type === 'end') end(m.reason);
        else if (m.type === 'audio' && ctx) {
            const bytes = fromBase64(m.b64), n = bytes.length >> 1, buf = ctx.createBuffer(1, n, RATE), ch = buf.getChannelData(0);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            for (let i = 0; i < n; i++) ch[i] = view.getInt16(2 * i, true) / 32768;
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            next = Math.max(next, ctx.currentTime + 0.02);
            src.start(next);
            next += buf.duration;
            playing.add(src);
            src.onended = () => playing.delete(src);
        }
    };
    ws.onclose = () => end(l10n('workbench.ui.the-live-session-closed', 'The live session closed'));
    try {
        if (plan.audio || plan.reply === 'audio') ctx = new AudioContext({ sampleRate: RATE });
        if (plan.audio) {
            const mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
            streams.push(mic);
            const src = ctx.createMediaStreamSource(mic);
            analyser = ctx.createAnalyser();
            src.connect(analyser);
            const proc = ctx.createScriptProcessor(2048, 1, 1);
            proc.onaudioprocess = ev => {
                // A muted microphone sends nothing; the host drops what arrives anyway.
                if (ended || muted) return;
                const f = ev.inputBuffer.getChannelData(0), pcm = new Int16Array(f.length);
                for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 0x7fff;
                send({ type: 'audio', format: 'pcm16@24000', b64: toBase64(new Uint8Array(pcm.buffer)) });
            };
            src.connect(proc);
            proc.connect(ctx.destination);
        }
        if (ctx?.state === 'suspended') await ctx.resume().catch(() => { });
        for (const m of plan.media.filter(x => VIDEO_SOURCES.includes(x.source))) await show(m.source);
    }
    catch (e) {
        send({ type: 'stop' });
        end(l10n('workbench.ui.the-browser-did-not-give-media', 'The browser did not give {what}: {message}', { what: plan.audio ? l10n('workbench.ui.the-microphone', 'The microphone') : l10n('workbench.ui.the-video', 'the video'), message: e.message }));
    }
    /** Capture a video source and send its frames, no faster than the plan's fps. */
    async function show(source) {
        const stream = source === 'camera' ? await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } }) : await navigator.mediaDevices.getDisplayMedia({ video: true });
        if (ended) { for (const tr of stream.getTracks()) tr.stop(); return; }
        // The person ends a screen share in the browser's own bar: the session goes on without it.
        const video = document.createElement('video');
        Object.assign(video, { muted: true, playsInline: true, srcObject: stream });
        await video.play().catch(() => { });
        const canvas = document.createElement('canvas');
        const timer = setInterval(() => {
            if (ended || !video.videoWidth) return;
            const scale = Math.min(1, 640 / video.videoWidth);
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            send({ type: 'frame', source, mime: 'image/jpeg', b64: canvas.toDataURL('image/jpeg', 0.75).split(',')[1] });
        }, Math.ceil(1000 / (plan.fps || 1)));
        showing.set(source, { stream, timer });
    }
    function hide(source) {
        const v = showing.get(source);
        if (!v) return;
        showing.delete(source);
        clearInterval(v.timer);
        for (const tr of v.stream.getTracks()) tr.stop();
    }
    /** Turn a source of `plan.shows` on or off in this session: the host or the worker tells the model. */
    async function video(source, on) {
        if (ended || !plan.shows?.includes(source) || showing.has(source) === on) return;
        if (!on) { hide(source); send({ type: 'video', source, on: false }); return; }
        await show(source);
        send({ type: 'video', source, on: true });
    }
    /** Mute or unmute the microphone: no sound leaves this page while muted, and the session records it. */
    function mute(on) { muted = !!on; send({ type: 'mute', on: muted }); }
    return { analyser, video, mute, stop: () => { send({ type: 'stop' }); setTimeout(() => end(l10n('workbench.ui.you-stopped-it', 'You stopped it')), 300); }, get ended() { return ended; } };
}

/** A cloud thread's live session route, through this page's host. */
const cloud = (id, init) => fetch(`/platform/v1/threads/${encodeURIComponent(id)}/realtime`, { ...init, headers: { 'content-type': 'application/json', 'x-commandagi-window': pageToken() } })
    // i18n-ignore: the worker's own refusal, as it says it
    .then(async r => { const b = await r.json().catch(() => ({})); if (!r.ok) throw Error(b.detail ?? b.error ?? `HTTP ${r.status}`); return b; });
/** Tell the thread something went wrong: a run's error line, or a cloud thread's toast. */
const notice = (id, message) => (agents.get(id)?.cloud || !isRunOpen(id) ? toastError(message) : runNotice(id, 'LIVE_SESSION', message));

/**
 * What the thread's agent can do live: { realtime, video, address, cloud } (read once per thread). A thread id this
 * project's runs know is a run (its socket may not be open yet); any other is a cloud thread.
 */
async function agentOf(runId) {
    const runs = boundRuns();
    const snap = runs?.agents ? await runs.snapshot(runId).catch(() => null) : null;
    if (!snap) {
        const { agent } = await cloud(runId);
        return { realtime: !!agent, video: !!agent?.realtime.in.includes('video'), address: runId, cloud: true };
    }
    const route = snap.agent?.route ?? null;
    const programs = route ? (await runs.agents.list()).programs ?? [] : [];
    const p = programs.find(x => x.id === route);
    return { realtime: p?.family === 'realtime', video: !!p?.realtime?.in.includes('video'), address: snap.run.address ?? runId, cloud: false };
}
function known(runId) {
    const a = agents.get(runId);
    if (a === undefined) {
        agents.set(runId, 'reading');
        void agentOf(runId).then(v => { agents.set(runId, v); changed(); }, () => { agents.set(runId, { realtime: false, video: false }); changed(); });
    }
    return typeof a === 'object' ? a : null;
}

/** Start (or start again, with other media) the live session of a run. `sources`: mic, camera, screen. */
async function start(runId, sources) {
    const runs = boundRuns();
    const before = live.get(runId);
    live.set(runId, { status: 'connecting', media: sources, session: null, client: null });
    setVoiceRich(runId, { status: 'connecting', analyser: null });
    changed();
    if (before?.client) { before.replaced = true; before.client.stop(); }
    try {
        const a = agents.get(runId) && typeof agents.get(runId) === 'object' ? agents.get(runId) : await agentOf(runId);
        const media = sources.map(m => (typeof m === 'string' ? { source: m } : m));
        // A cloud thread's lines reach the page on the thread's own socket; a run's are read again.
        const opened = a.cloud ? await cloud(runId, { method: 'POST', body: JSON.stringify({ media }) }).then(o => ({ ...o, socket: `/platform${o.socket}` })) : await runs.agents.realtime(a.address, media);
        const entry = live.get(runId);
        const client = await openMedia({
            socket: opened.socket, plan: opened.plan,
            onLine: () => { if (!a.cloud) refreshRun(runId); },
            onEnd: reason => {
                if (live.get(runId)?.session !== opened.session) return;
                live.delete(runId);
                clearVoiceRich(runId);
                changed();
                if (!a.cloud) refreshRun(runId);
                if (reason && !/^(summary: |stopped by |you stopped it)/.test(reason)) notice(runId, l10n('workbench.ui.the-live-session-ended-reason', 'The live session ended: {reason}', { reason }));
            },
        });
        Object.assign(entry, { status: client.ended ? 'ended' : 'live', session: opened.session, client, plan: opened.plan });
        if (client.ended) { live.delete(runId); clearVoiceRich(runId); }
        else setVoiceRich(runId, { status: 'live', analyser: client.analyser, muted: false, onMute: on => { client.mute(on); setVoiceRich(runId, { muted: on }); } });
    }
    catch (e) {
        live.delete(runId);
        clearVoiceRich(runId);
        notice(runId, l10n('workbench.ui.no-live-session-message', 'No live session: {message}', { message: e.message }));
    }
    changed();
}
function stop(runId) {
    const s = live.get(runId);
    if (!s) return;
    live.delete(runId);
    clearVoiceRich(runId);
    s.client?.stop();
    changed();
}
/**
 * Turn one video source on or off in the run's session: in the live session when its plan shows that source (no new
 * session), else in a new session with the microphone and it.
 */
async function toggleVideo(runId, source) {
    const s = live.get(runId), now = s?.media ?? [];
    const on = !now.includes(source);
    const media = on ? [...(now.length ? now : ['mic']), source] : now.filter(x => x !== source);
    if (s?.client && !s.client.ended && s.plan?.shows?.includes(source)) {
        s.media = media;
        changed();
        try { await s.client.video(source, on); }
        catch (e) {
            s.media = now;
            changed();
            notice(runId, l10n('workbench.ui.the-browser-did-not-give-media', 'The browser did not give {what}: {message}', { what: l10n('workbench.ui.the-video', 'the video'), message: e.message }));
        }
        return;
    }
    return media.length ? start(runId, media) : stop(runId);
}

const sameUnit = (m, unit) => typeof m !== 'string' && m.ref === unit.ref && m.channel === unit.channel;
/**
 * Give the thread's agent a unit of its world (`unit`: { ref, channel }, and `config`: what its driver asks for, such
 * as a camera's device key): with the session's media, or the microphone.
 */
function giveUnit(runId, unit, config) {
    const now = (live.get(runId)?.media ?? []).filter(m => !sameUnit(m, unit));
    return start(runId, [...(now.length ? now : ['mic']), { source: 'unit', ref: unit.ref, channel: unit.channel, ...(config && Object.keys(config).length ? { config } : {}) }]);
}
/** Take the unit away again (the session goes on with its other media, or ends). */
function takeUnit(runId, unit) {
    const media = (live.get(runId)?.media ?? []).filter(m => !sameUnit(m, unit));
    return media.length ? start(runId, media) : stop(runId);
}
/** The units the thread's agent may be given (read once per run). */
const unitsOf = new Map();
function unitsFor(runId) {
    const u = unitsOf.get(runId), runs = boundRuns();
    if (u === undefined && runs?.agents) {
        unitsOf.set(runId, null);
        void agentOf(runId).then(a => (a.realtime && !a.cloud ? runs.agents.realtimeUnits(a.address) : { units: [] })).then(r => { unitsOf.set(runId, r.units ?? []); changed(); }, () => { unitsOf.set(runId, []); changed(); });
    }
    return u ?? [];
}

/** The ⋯ items a thread's live session adds (after "Talk live with the agent"): video, when its agent takes it. */
function menu(runId) {
    const a = known(runId);
    if (!a?.realtime || !a.video) return [];
    const media = live.get(runId)?.media ?? [];
    return [
        { label: l10n('workbench.ui.show-the-camera', 'Show the camera'), icon: h(Icons.Camera, { className: 'h-4 w-4' }), checked: media.includes('camera'), onSelect: () => void toggleVideo(runId, 'camera') },
        { label: l10n('workbench.ui.share-the-screen', 'Share the screen'), icon: h(Icons.Monitor, { className: 'h-4 w-4' }), checked: media.includes('screen'), onSelect: () => void toggleVideo(runId, 'screen') },
    ];
}

const subscribe = f => { listeners.add(f); return () => listeners.delete(f); };
/** The live session of a run as the shell shows it: null, or { status, media }. */
export function useLiveSession(runId) {
    useSyncExternalStore(subscribe, () => version);
    const s = live.get(runId);
    return s ? { status: s.status, media: s.media, stop: () => stop(runId), toggle: source => void toggleVideo(runId, source) } : null;
}
/** The units of a thread's world its realtime agent may be given, and the give and the take. */
export function useLiveUnits(runId) {
    useSyncExternalStore(subscribe, () => version);
    const given = (live.get(runId)?.media ?? []).filter(m => typeof m !== 'string').map(m => `${m.ref}|${m.channel}`);
    return { units: unitsFor(runId), given, give: (unit, config) => void giveUnit(runId, unit, config), take: unit => void takeUnit(runId, unit) };
}
/** The theater's voice hook (old commandagi's useThreadVoice): one live session per run, started by its ⋯ menu. */
export function useThreadVoice() {
    useSyncExternalStore(subscribe, () => version);
    return {
        active: [...live.keys()],
        isOn: id => live.has(id),
        toggle: id => (live.has(id) ? stop(id) : void start(id, ['mic'])),
        menu,
    };
}
/** Nothing to provide: the sessions live in this module. */
export const VoiceModeProvider = ({ children }) => children;
