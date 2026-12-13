/**
 * Run view: runs/<run>/run.json with every stream of the run on one clock (docs/devices.md: streams in a run share a
 * clock). One lane per stream (extent, record ticks, errors), a row of annotation flags, a shared scrubber with play,
 * and a card per stream: its recording (video/audio players seek together with the scrubber), the version of a watched
 * file at the playhead (a file-versions stream), or its records folded at the cursor. This is the "replay a run" view:
 * a G-code chat, the camera that watches the machine and the screen of the computer, aligned by time.
 *
 * It is also the review of a run (docs/testing.md § test review): its annotations (domain/world/annotations.js) are
 * flags on its timeline and on the time bar, pins over the video near the playhead, and its "Annotations" tab in the
 * right region, where a person answers, comments and pins. Those words are the one thing it writes: a note appended to
 * the run's conversation, in this browser's own strand (streams/chat@<replica id>/), as the person signed in; and a
 * person may erase a pin or a comment through the drive's door, which records the act. A recorded test case (run.json
 * `test`) shows only its video and the watched file in the layout it recorded or the person picks, its steps'
 * screenshots on the clock (owner, 2026-10-07: the review is the replay, not an inspector), and its verdict and
 * harness log when it did not pass. "review" plays the run at the person's rate and stops at each annotation that
 * waits for an answer; over a batch (`<batch>/runs/<run>/`) j/k go to the next and previous run, "review all" goes on
 * through every later batch, and "compare" opens the same case recorded before it beside it, the two clocks following
 * each other from their own starts.
 *
 * A stream folder is one replica's strand (docs/sync.md § rule 2): the replay shows one lane and one card per stream,
 * its strands merged into one order (runs.js mergeRead), each conversation line naming its writer when two replicas
 * spoke, and an erased record as one muted line at its place.
 *
 * A cloud thread is its run (docs/worlds-and-runs.md): opening a thread opens this view of its run.json, and the thread's
 * own panels (a device action waiting on the person, report and block) come with it (cloud-thread.js). It opens on the
 * live thread: chat with its running agent over the thread object's socket, its wiring, sharing, launching computers,
 * its streams' recordings and live voice; "the replay" shows its files on one clock.
 *
 * Kept alive per pane (registry.js keepAlive), so a shell render does not read the run again or drop a reply being typed.
 */
import { h, button, tool, retool, notice, markLoading } from '../dom.js';
import { parseRecords } from '../../../domain/world/streams.js';
import { strandOf } from '../../../domain/world/sync.js';
import { mergeRead } from '../runs.js';
import { parseMembers, presence, runStanding } from '../../../domain/world/runs.js';
import { decodeFrames, framesAsRecords } from '../../../domain/world/bytes.js';
import { clipsOf } from '../../../domain/world/clips.js';
import { runTimeline, mediaTime, offset, streamHeader } from '../../../domain/world/streamview.js';
import { annotationsOf } from '../../../domain/world/annotations.js';
import { REVIEW_ROOT, pinOperation, replyOperation } from '../../../domain/world/review-operations.js';
import { reviewPlan } from '../../../domain/world/timeline.js';
import { readJson, dirOf, recordsBody, mediaElement, clipsElement, linkedScrubber, probeDuration, statusNote } from './stream.js';
import { svg, TONES } from './charts.js';
import { headerTools } from './chrome.js';
import { reviewStep, stepMoments, stepFrom, batchOf, verdictOf, layoutOf, stepsOf, resolvePath } from '../review.js';
import { appendNote, eraseNote, readChat } from '../conversation.js';
import { applyReview, videoOverlay, zoomable, annotationsPanel, flagsRow, verdictCard, listRuns, previousCase, readTestEvidence, stateWords, stepsStrip, reviewTools, reviewQueueFrom } from './run-review.js';
import { setting, updateSetting, ownSettingsLevel } from '../prefs.js';
import { l10n } from '../i18n.js';
import { accountOfPerson, cloudThreadOf, cloudThreadPanels, cloudThreadLive } from './cloud-thread.js';
import { isScriptRecords, scriptRecordsView } from './script-records.js';
import { canWrite } from './save.js';
const RUN_FILE = /(^|\/)runs\/[^/]+\/run\.json$/;
const MEDIA = /^(video|audio)\.(webm|mp4|mjpeg|ogg|wav)$/;
const SPEEDS = [0.5, 1, 2, 4, 8, 16];
const SHOW_KEY = 'commandagi-run-annotations-shown';
const join = (dir, name) => dir ? `${dir}/${name}` : name;
const iso = t => t ? new Date(t).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '–';
const ms = t => Date.parse(t);
const shownPref = () => { try {
    return localStorage.getItem(SHOW_KEY) !== '0';
}
catch {
    return true;
} };
const keepShown = on => { try {
    localStorage.setItem(SHOW_KEY, on ? '1' : '0');
}
catch { /* private mode: this page only */ } };
/**
 * "review all": the runs still to review, in order, through every batch (run-review.js reviewQueueFrom: { path, batch,
 * n, of }; a bare run.json path is a run of one batch).
 */
let reviewQueue = null;
export function queueReview(items) {
    const list = items.map(x => typeof x === 'string' ? { path: x, batch: null, n: 1, of: 1 } : x);
    reviewQueue = list.length ? { items: list, paths: list.map(x => x.path), i: 0 } : null;
}
/** The speed review's choices (settings `review.rate`, `review.dwell`, `review.wrap`), at the person's own level. */
const reviewChoices = () => ({ rate: setting('review.rate'), dwell: setting('review.dwell') });
const keepChoice = (key, value) => updateSetting(ownSettingsLevel(), key, value).catch(e => console.warn('review', e));
/**
 * A question to open a run on (docs/questions.md: the Questions tab's "open its context", a link's `&question=<id>`):
 * the drive path of its run.json → the question's id, taken once by the run replay that opens there.
 */
const askedFocus = new Map();
export function focusQuestion(path, id) { if (path && id) askedFocus.set(String(path).replace(/^\/+/, ''), String(id)); }
/**
 * An audio stream's clips on its lane: one dot per clip at its capture time, the one sounding lit. A file of clips
 * has no picture, and an audio element with no controls shows nothing, so this is what a person sees of a recorded
 * voice besides the clock. Decorative (the sound is the content).
 */
function clipsStrip(clips, lane) {
    const span = Math.max(1, lane.end - lane.start);
    const dots = clips.map(c => ({ t: ms(c.t), el: h('span', { class: 'rv-clip', 'data-current': 'false' }) }));
    for (const d of dots)
        d.el.style.left = `${Math.min(100, Math.max(0, (d.t - lane.start) / span * 100))}%`;
    let lit = -2;
    return {
        el: h('div', { class: 'rv-clips', 'aria-hidden': 'true' }, ...dots.map(d => d.el)),
        /** Light the clip at `t` (the last one to start), and none when the playhead is in a gap (`inside` false). */
        mark(t, inside = true) {
            let sounding = -1;
            for (let i = 0; i < dots.length && dots[i].t <= t; i++)
                sounding = i;
            const next = inside ? sounding : -1;
            // The clock draws every frame: only the two dots that change are written.
            if (next === lit)
                return;
            if (lit >= 0)
                dots[lit].el.dataset.current = 'false';
            if (next >= 0)
                dots[next].el.dataset.current = 'true';
            lit = next;
        },
    };
}
/** Runs opened to compare: run.json path → its partner's, both ways, until one closes. */
const comparing = new Map(), mounted = new Map();
/** The layout a person chose for a recorded case (run.json path → one of review.js REVIEW_LAYOUTS), while the page lives. */
const chosenLayout = new Map();
export default {
    id: 'run', name: 'Run replay', extensions: [], match: path => RUN_FILE.test(path ?? ''), defaults: true, capabilities: { edit: false, recording: true }, keepAlive: true,
    mount(container, file, ctx) {
        const dir = dirOf(ctx.path);
        let live = true, raf = 0, cleanup = [], bytes = file.bytes;
        // A script's records (script-records.js): one view for the pane's life, so its class filter and its follow of
        // the stream stay across a read of the run again.
        let scriptView = null;
        const reloadBtn = ctx.source?.read ? tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => void refill(true), { title: l10n('workbench.ui.read-the-run-again-open-streams', 'Read the run again (open streams grow)') }) : null;
        const body = h('div', { class: 'ev-flow rv', tabIndex: -1 }, markLoading(null, { ariaLabel: l10n('workbench.ui.reading-streams', 'Reading streams…') }));
        let first = null;
        try {
            first = JSON.parse(new TextDecoder().decode(bytes));
        }
        catch { /* fill says why */ }
        // A run with a title (a thread's name) is named by it in the pane's header, not as "run".
        if (typeof first?.title === 'string' && first.title.trim())
            ctx.nameFile?.(first.title.trim());
        // A cloud thread's run opens on its live thread (cloud-thread.js cloudThreadLive); its replay is one press away.
        const thread = cloudThreadOf(first, ctx.source?.id);
        const liveEl = thread ? h('div', { class: 'rv-live', 'data-thread-live-host': thread, style: { flex: '1 1 auto', minHeight: '0', height: '100%' } }) : null;
        let stopLive = null;
        const liveBtn = thread ? tool('chat', l10n('workbench.ui.the-live-thread', 'The live thread'), () => show('live'), { title: l10n('workbench.ui.chat-with-its-running-agent', 'Chat with its running agent, its wiring, sharing and computers') }) : null;
        const replayBtn = thread ? tool('play', l10n('workbench.ui.the-replay', 'The replay'), () => show('replay'), { title: l10n('workbench.ui.the-run-s-files-on-one-clock', 'The run\'s files on one clock') }) : null;
        // What the pane shows: a cloud thread's run opens live, and the replay (its streams on one clock, the time bar,
        // the Annotations tab) is built when the person asks for it. Built under the live thread, it gave a new thread
        // a time bar that read "0:00 / 0:00, at end" and opened the right dock on Annotations.
        let shownMode = 'replay';
        function show(mode) {
            const was = shownMode;
            shownMode = mode;
            if (mode === 'live' && was !== 'live') {
                teardown();
                setPanels([]);
            }
            else if (mode !== 'live' && was === 'live')
                void refill(false);
            liveEl.hidden = mode !== 'live';
            body.hidden = mode === 'live';
            liveBtn.setAttribute('aria-pressed', String(mode === 'live'));
            replayBtn.setAttribute('aria-pressed', String(mode !== 'live'));
            if (mode === 'live' && !stopLive)
                stopLive = cloudThreadLive(thread, liveEl, ctx, list => { livePanels = list; setPanels(ownPanels); });
        }
        const bar = headerTools(file, ctx, liveBtn, replayBtn, reloadBtn);
        container.append(...[bar, liveEl, body].filter(Boolean));
        // A press in the replay (not in a field) takes the keyboard, so its keys reach it.
        body.addEventListener('pointerdown', e => { if (!e.target.closest('input, textarea, select, button, a, summary, .ra-layer'))
            body.focus({ preventScroll: true }); });
        // A shared live run: a change notice reads the run again, one read at a time (docs/shares.md § live shared files).
        let refreshing = true, pending = false;
        const changed = async () => {
            pending = true;
            if (refreshing)
                return;
            refreshing = true;
            try {
                while (pending && live) {
                    pending = false;
                    await refill(true);
                }
            }
            finally {
                refreshing = false;
            }
        };
        const unwatch = ctx.source?.watch?.(() => void changed(), { path: dir });
        // The replay's own panels and, for a cloud thread's run, the thread's and its live thread's (cloud-thread.js): one
        // list in the docks.
        let ownPanels = [], threadPanels = [], livePanels = [];
        const setPanels = list => { ownPanels = list; ctx.surface?.setPanels([...ownPanels, ...threadPanels, ...livePanels]); };
        // A script's run opens on its records (the replay): what a person reads of it is what it appended.
        if (thread)
            show(/\.script\.(tsx|jsx|py|rs)$/.test(String(first?.of ?? '')) ? 'replay' : 'live');
        const stopThread = thread ? cloudThreadPanels(thread, { me: accountOfPerson(ctx.services?.me?.()), toast: (m, bad) => ctx.toast(m, bad), onPanels: list => { threadPanels = list; setPanels(ownPanels); }, onTitle: t => ctx.nameFile?.(t) }) : null;
        void refill(false).finally(() => { refreshing = false; if (pending && live)
            void changed(); });
        return () => { live = false; unwatch?.(); stopThread?.(); stopLive?.(); scriptView?.close(); teardown(); ctx.surface?.setPanels([]); };
        function teardown() { cancelAnimationFrame(raf); for (const f of cleanup)
            f(); cleanup = []; }
        async function refill(again) {
            teardown();
            if (shownMode === 'live')
                return;
            try {
                if (again) {
                    // "reload" reads the folder again too: a strand another replica wrote (a round of sync put it here) is a
                    // new folder under streams/, which a listing kept from a moment ago does not show.
                    for (let s = ctx.source; s; s = s.base)
                        s.index = null;
                    bytes = (await ctx.source.read(ctx.path)).bytes;
                }
                await fill();
            }
            catch (e) {
                if (live)
                    body.replaceChildren(notice(e.message, 'error'));
            }
        }
        async function fill() {
            const run = JSON.parse(new TextDecoder().decode(bytes));
            // A recorded test case is watched, not inspected: its file bar goes with the rest of the clutter.
            if (run.test) {
                bar?.remove();
                ctx.surface?.header?.querySelector('.ed-head-tools')?.remove();
            }
            const listed = await ctx.source?.list?.(join(dir, 'streams')).catch(() => []) ?? [];
            // Each folder is one replica's strand; the run shows one stream per stream name (runs.js mergeRead).
            const streams = mergeRead(await Promise.all(listed.filter(e => e.kind === 'directory').map(async e => {
                const sdir = join(join(dir, 'streams'), e.name), s = { id: e.name, dir: sdir, meta: null, records: [], erased: [], problems: [], media: null };
                if (!strandOf(e.name))
                    s.problems.push(l10n('workbench.ui.not-a-stream-folder-name', 'Not a stream folder name'));
                try {
                    s.meta = await readJson(ctx.source, join(sdir, 'stream.json'));
                }
                catch {
                    s.problems.push(l10n('workbench.ui.no-readable-stream-json', 'No readable stream.json'));
                }
                const medium = s.meta?.medium;
                if (medium === 'video' || medium === 'audio') {
                    const name = s.meta.file ?? (await ctx.source.list(sdir).catch(() => [])).find(f => MEDIA.test(f.name))?.name;
                    if (name) {
                        try {
                            s.media = await ctx.source.read(join(sdir, name)).then(f => ({ name, bytes: f.bytes, href: f.href ?? null }));
                        }
                        catch (err) {
                            s.problems.push(`${name}: ${err.message}`);
                        }
                    }
                    else
                        s.problems.push(l10n('workbench.ui.no-recording-file', 'No recording file'));
                }
                else if (medium === 'bytes') {
                    if (s.meta.encoding?.type === 'frames')
                        try {
                            const decoded = decodeFrames(s.meta.encoding, (await ctx.source.read(join(sdir, 'data.bin'))).bytes);
                            s.records = framesAsRecords(decoded, s.meta.started, run.simulator ? 'sim' : 'device');
                            if (decoded.problems.length)
                                s.problems.push(decoded.problems.map(p => `frame ${p.frame}: ${p.message}`).join('; '));
                        }
                        catch (err) {
                            s.problems.push(`data.bin: ${err.message}`);
                        }
                    else
                        s.problems.push(l10n('workbench.ui.raw-capture-no-timing-inside-open', 'Raw capture: no timing inside; open data.bin to see its bytes'));
                }
                else {
                    try {
                        const read = (await ctx.source.read(join(sdir, 'records.jsonl'))).bytes;
                        const parsed = parseRecords(new TextDecoder().decode(read));
                        s.size = read.byteLength;
                        s.records = parsed.records;
                        s.erased = parsed.erased;
                        if (parsed.problems.length)
                            s.problems.push(l10n('workbench.ui.record-lines-could-not-be-read-count', '{count, plural, one {# record line} other {# record lines}} could not be read', { count: parsed.problems.length }));
                    }
                    catch {
                        if (s.meta)
                            s.problems.push(l10n('workbench.ui.no-records-jsonl-yet', 'No records.jsonl yet'));
                    }
                }
                return s;
            })));
            // An audio stream's one file is its clips appended whole, and the `-at` stream beside it places each
            // (docs/formats.md § audio clips). Without that timing the file plays as the one element it is.
            for (const s of streams) {
                if (s.meta?.medium !== 'audio' || !s.media || !s.media.bytes?.byteLength)
                    continue;
                const { clips } = clipsOf(streams.find(x => x.id === `${s.id}-at`)?.records, s.media.bytes.byteLength);
                if (clips.length)
                    s.clips = clips;
            }
            // Who joined and left while it ran (members.jsonl): units by channel, people and agents.
            let members = [];
            try {
                const parsed = parseMembers(new TextDecoder().decode((await ctx.source.read(join(dir, 'members.jsonl'))).bytes));
                members = parsed.records;
            }
            catch { /* no members file: a run nobody joined */ }
            const evidence = run.test ? await readTestEvidence(ctx.source, dir, run.test) : null;
            if (!live)
                return;
            // Media players first, so their durations are known before the view lays out the clock.
            const players = new Map();
            for (const s of streams)
                if (s.media) {
                    const start = Date.parse(s.meta?.started ?? '') || ms(run.started);
                    const m = s.clips ? clipsElement(s.media.bytes, s.media.name, { clips: s.clips, start }) : mediaElement(s.media.bytes, s.media.name, { controls: false, start, href: s.media.href });
                    players.set(s.id, { ...m, duration: null, overlay: h('div', { class: 'rv-off' }, l10n('workbench.ui.not-recording-at-this-time', 'Not recording at this time')) });
                    cleanup.push(() => { (m.media ?? m.el).pause(); m.dispose?.(); if (m.url)
                        URL.revokeObjectURL(m.url); });
                }
            // A file of clips has no one duration: its clips' places are its timing, not a length to probe for.
            await Promise.all([...players.values()].filter(p => !p.media).map(async p => { p.duration = await probeDuration(p.el); }));
            if (!live)
                return;
            // A stream that someone holds open now (this page's devices view, or an agent in the local host) is open, not interrupted.
            const held = new Set();
            for (const s of streams)
                if (s.meta && !s.meta.ended && await Promise.resolve(ctx.services?.streamOpen?.(s.meta, { source: ctx.source })).catch(() => false) === true)
                    held.add(s.id);
            if (!live)
                return;
            // The run's state (runs.js): a run whose streams are all closed, or whose conversation is open, is not interrupted.
            const standing = !run.ended && streams.some(s => held.has(s.id)) ? 'live' : runStanding(run, { streams: streams.map(s => s.meta) });
            const tl = runTimeline(run, streams.map(s => ({ id: s.id, meta: s.meta, records: s.records, live: held.has(s.id), durationMs: players.get(s.id)?.duration ? players.get(s.id).duration * 1000 : undefined })));
            const out = [h('div', { class: 'sv-head' }, h('div', { class: 'sv-title' }, h('strong', {}, run.id ?? '?'), h('span', { class: 'sv-dot' }, '·'), run.kind ?? '?', h('span', { class: 'badge ' + (standing === 'ended' ? 'ok' : standing === 'interrupted' ? 'warn' : '') }, run.ended ? l10n('workbench.ui.ended', 'Ended') : standing === 'interrupted' ? l10n('workbench.ui.no-end', 'No end') : l10n('workbench.ui.open', 'Open')), h('span', { class: 'sv-note' + (standing === 'interrupted' ? ' warn' : '') }, standing === 'ended' ? l10n('workbench.ui.streams-count', '{count, plural, one {# stream} other {# streams}}', { count: streams.length }) : standing === 'live' ? l10n('workbench.ui.open-recording-now', 'Open: recording now') : standing === 'open' ? l10n('workbench.ui.open-the-conversation-continues', 'Open: the conversation continues') : run.ended ? l10n('workbench.ui.ended-a-link-was-cut-state-unknown', 'Ended, but a link was cut: state unknown') : l10n('workbench.ui.interrupted-or-still-running-state-unknown', 'Interrupted or still running: state unknown'))), h('div', { class: 'sv-meta' }, h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.run-of', 'Of')), h('span', { class: 'sv-v' }, run.of ?? l10n('workbench.ui.run-of-nothing', 'Nothing in particular'))), h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.reality', 'Reality')), h('span', { class: `sv-v reality${run.reality ? ` reality-${run.reality}` : ''}` }, run.reality === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : run.reality === 'simulation' ? l10n('workbench.ui.reality-simulated', 'Simulated') : l10n('workbench.ui.reality-none-yet', 'None yet'))), run.title ? h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.title', 'Title')), h('span', { class: 'sv-v' }, run.title)) : null, run.from ? h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.forked-from', 'Forked from')), ctx.onOpenPath ? h('a', { href: '#', onClick: e => { e.preventDefault(); ctx.onOpenPath(`runs/${run.from.run}/run.json`); } }, `${run.from.run} @ ${run.from.t}`) : h('span', { class: 'sv-v' }, `${run.from.run} @ ${run.from.t}`)) : null, run.simulator ? h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.simulator', 'Simulator')), h('span', { class: 'sv-v' }, `${run.simulator.driver} ${JSON.stringify(run.simulator.settings ?? {})}`)) : null, h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.started', 'Started')), h('span', { class: 'sv-v' }, iso(Date.parse(run.started ?? '')))), h('span', { class: 'sv-kv' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.ended', 'Ended')), h('span', { class: 'sv-v' }, run.ended ? iso(Date.parse(run.ended)) : l10n('workbench.ui.not-written', 'Not written')))))];
            if (run.test && evidence)
                out.push(verdictCard({ test: run.test, verdict: verdictOf(run.test), ...evidence }));
            if (!streams.length || tl.start === null) {
                out.push(notice(l10n('workbench.ui.no-streams-in-this-run-yet', 'No streams in this run yet.'), 'muted'));
                body.replaceChildren(...out.filter(Boolean));
                return;
            }
            const start = tl.start, end = Math.max(tl.end ?? start, start + 1), span = end - start;
            const X = t => (t - start) / span * 1000;
            // The run's annotations: what its conversation says about its moments (and the numbers people call them by).
            // Each record's identity in its strand, so a pin or a comment can be erased (docs/integrity.md § erasing one record).
            const refsOf = order => { const by = new Map((order ?? []).map(e => [e.record, { replica: e.replica, seq: e.seq }])); return r => by.get(r) ?? null; };
            const chat = streams.find(s => s.id === 'chat');
            let annotations = annotationsOf(chat?.records ?? [], { refOf: refsOf(chat?.order) }), focus = null, showPins = shownPref();
            const numbers = new Map();
            const renumber = () => { numbers.clear(); annotations.forEach((a, i) => numbers.set(a.id, i + 1)); };
            renumber();
            // Lanes on one clock.
            const cursors = [];
            const cursorLine = bar => { const cur = svg('line', { x1: -10, x2: -10, y1: 0, y2: 14, class: 'ch-cursor', 'vector-effect': 'non-scaling-stroke' }); bar.append(cur); cursors.push(cur); };
            const laneRows = tl.lanes.map(l => {
                const s = streams.find(x => x.id === l.id), hd = streamHeader(s.meta ?? {}, { live: held.has(l.id) });
                const bar = svg('svg', { class: 'rv-lane', viewBox: '0 0 1000 14', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${l.id} extent` });
                // One bar per span in which it was bound, so a unit that left and rejoined shows the gap.
                for (const sp of l.spans ?? [{ start: l.start, end: l.end, known: l.known }])
                    if (Number.isFinite(sp.start))
                        bar.append(svg('rect', { x: X(sp.start), y: 3, width: Math.max(1.5, X(sp.end) - X(sp.start)), height: 8, class: `rv-extent ${l.medium}` + (sp.known ? '' : ' open') }, svg('title', {}, `${l.id}: ${offset(sp.start, start)} – ${offset(sp.end, start)}${sp.interrupted ? l10n('workbench.ui.link-lost-interrupted-state-unknown', ' (link lost: interrupted, state unknown)') : sp.known ? '' : l10n('workbench.ui.no-end-written-known-only-this', ' (no end written: known only this far)')}`)));
                if (!l.known && Number.isFinite(l.end))
                    bar.append(svg('rect', { x: X(l.end), y: 3, width: Math.max(0, 1000 - X(l.end)), height: 8, class: 'rv-unknown' }));
                for (const t of l.ticks.length > 4000 ? l.ticks.filter((_, i) => i % Math.ceil(l.ticks.length / 4000) === 0) : l.ticks)
                    bar.append(svg('line', { x1: X(t), x2: X(t), y1: 3, y2: 11, class: 'rv-tick', 'vector-effect': 'non-scaling-stroke' }));
                for (const m of l.marks)
                    bar.append(svg('line', { x1: X(m.t), x2: X(m.t), y1: 0, y2: 14, stroke: TONES[m.tone], 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }, svg('title', {}, `${m.label} · ${offset(m.t, start)}`)));
                cursorLine(bar);
                bar.addEventListener('pointerdown', e => { const r = bar.getBoundingClientRect(); seek(start + (e.clientX - r.left) / r.width * span); });
                return h('div', { class: 'rv-row' }, h('div', { class: 'rv-label', title: `${l.id} · ${hd.format} · ${statusNote(hd)}` }, h('span', { class: 'rv-name' }, l.id), h('span', { class: 'badge ' + (l.status === 'closed' ? 'ok' : 'warn') }, l.status)), bar);
            });
            // The annotations row: a flag per annotation, its colour its state; a press goes there and holds.
            const flagsCell = h('div', { class: 'rv-flags-cell' });
            const flagsRowEl = h('div', { class: 'rv-row rv-ann-row' }, h('div', { class: 'rv-label' }, h('span', { class: 'rv-name' }, l10n('workbench.ui.annotations', 'Annotations'))), flagsCell);
            let flagCursor = null;
            const drawFlags = () => {
                const bar = flagsRow(svg, X, start, annotations, { onPick: a => pick(a) });
                bar.addEventListener('pointerdown', e => { const r = bar.getBoundingClientRect(); seek(start + (e.clientX - r.left) / r.width * span); });
                if (flagCursor)
                    cursors.splice(cursors.indexOf(flagCursor), 1);
                cursorLine(bar);
                flagCursor = cursors.at(-1);
                flagsCell.replaceChildren(bar);
            };
            // Members: one lane per unit, person or agent, over the spans it was in the run.
            const memberRows = presence(members, run.ended ? Date.parse(run.ended) : end).map(m => {
                const bar = svg('svg', { class: 'rv-lane', viewBox: '0 0 1000 14', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${m.key} presence` });
                for (const sp of m.spans)
                    bar.append(svg('rect', { x: X(sp.from), y: 4, width: Math.max(1.5, X(sp.to) - X(sp.from)), height: 6, class: 'rv-extent member' + (sp.open ? ' open' : '') }, svg('title', {}, `${m.key}: ${offset(sp.from, start)} – ${offset(sp.to, start)}${sp.reason ? ` · ${sp.reason}` : ''}${sp.open ? l10n('workbench.ui.no-leave-written', ' (no leave written)') : ''}`)));
                cursorLine(bar);
                return h('div', { class: 'rv-row' }, h('div', { class: 'rv-label', title: m.key }, h('span', { class: 'rv-name' }, m.id), h('span', { class: 'badge neutral' }, m.kind)), bar);
            });
            // One card per stream: a recording first, then the files it changed, then the rest.
            const overlays = [];
            const cards = tl.lanes.map(l => {
                const s = streams.find(x => x.id === l.id), p = players.get(l.id);
                const open = ctx.onOpenPath ? button(l10n('workbench.ui.open', 'Open'), () => ctx.onOpenPath(join(s.dir, p ? s.media.name : s.meta?.medium === 'records' || !s.meta ? 'records.jsonl' : 'stream.json')), { title: l10n('workbench.ui.open-this-stream-on-its-own', 'Open this stream on its own') }) : null;
                const head = h('div', { class: 'rv-card-head' }, h('strong', {}, l.id), h('span', { class: 'sv-note' }, [s.meta?.format, s.meta?.dir].filter(Boolean).join(' · ')), h('span', { class: 'ed-grow' }), open);
                const problems = s.problems.map(m => notice(m, 'warn'));
                if (p) {
                    const strip = s.clips ? clipsStrip(s.clips, l) : null;
                    const wrap = h('div', { class: 'rv-media' }, ...(strip ? [strip.el] : []), p.el, p.overlay);
                    // The annotations' places are fractions of this picture (the journey's video): pins over it near the playhead.
                    if (s.meta?.medium === 'video' && !overlays.length) {
                        const o = videoOverlay(p.el, wrap, { onPick: a => pick(a), onPause: () => scrub.handle ? ctx.clock.pause() : toggle(), onPin: ({ at, text }) => pinAt(scrub.t, text, at) });
                        overlays.push(o);
                        cleanup.push(() => o.dispose());
                    }
                    return { l, rank: 0, bare: wrap, el: h('div', { class: 'rv-card media' }, head, problems, wrap), setTime: (t, isPlaying) => { syncMedia(p, l, t, isPlaying); strip?.mark(t, !p.media || p.media.sounding); } };
                }
                if (!s.meta)
                    return { l, rank: 2, el: h('div', { class: 'rv-card' }, head, problems), setTime: () => { } };
                // A script's records: the table, its attribution and its terms, followed as the run appends.
                if (isScriptRecords(s.id, s.meta)) {
                    scriptView ??= scriptRecordsView({ source: ctx.source, holder: canWrite(ctx.source), strands: (s.strands ?? [s]).map(p => ({ path: join(p.dir, 'records.jsonl'), records: p.records, from: p.size ?? 0 })) });
                    return { l, rank: 1, el: h('div', { class: 'rv-card', 'data-script-records-card': '' }, head, problems, scriptView.el), setTime: () => { } };
                }
                const v = recordsBody(s.meta, s.records, { start, end, onSeek: seek, compact: true, order: s.order, erased: s.erased });
                return { l, rank: v.view === 'files' ? 1 : 2, bare: v.el, el: h('div', { class: 'rv-card' }, head, problems, v.el), setTime: t => v.setTime(t) };
            });
            // The run's transport is its pane's clock (clock.js: each pane has its own time). Its play button and speed
            // drive that clock, which the time bar shows while the pane has focus; its scrubber is a second handle on it.
            // With no clock (a surface without a time bar) it plays on its own.
            let playing = false, speed = 1, last = 0;
            const playBtn = tool('play', l10n('workbench.ui.play', 'Play'), () => toggle(), { class: 'primary', title: l10n('workbench.ui.play-the-run-space', 'Play the run (space)'), 'aria-pressed': 'false' });
            const speedSel = h('select', { class: 'rv-speed', 'aria-label': l10n('workbench.ui.speed', 'Speed'), onChange: e => setSpeed(Number(e.target.value)) }, SPEEDS.map(v => h('option', { value: v, selected: v === 1 }, l10n('workbench.ui.v', '{v}×', { v }))));
            // The button says what a press does, so annotations that cover the picture can be hidden without knowing the key.
            const pinsLabel = () => showPins ? l10n('workbench.ui.hide-annotations', 'Hide annotations') : l10n('workbench.ui.show-annotations', 'Show annotations');
            const pinsBtn = tool('eye', pinsLabel(), () => setShown(!showPins), { 'aria-pressed': String(showPins), title: l10n('workbench.ui.show-or-hide-the-pins-a', 'Show or hide the pins and banners over the video (a)') });
            const reviewBtn = tool('fast-forward', l10n('workbench.ui.review', 'Review'), () => startReview(), { title: l10n('workbench.ui.review-play-at-rate-stop-at-each-question', 'play the run at {rate}×, skip the idle stretches, stop at each annotation that waits for an answer', { rate: reviewChoices().rate }) });
            // Long lines in the code and log panes wrap or scroll: one person's choice (settings `review.wrap`).
            let wrap = setting('review.wrap') === true;
            body.classList.toggle('rv-wrap', wrap);
            const setWrap = on => { wrap = on; body.classList.toggle('rv-wrap', on); tools.set({ wrap: on }); void keepChoice('review.wrap', on); };
            // The steps' screenshots at their moments (a recorded journey's `step` events; their files in evidence/).
            const steps = stepsOf(streams.flatMap(s => s.records ?? []));
            const strip = steps.length ? stepsStrip({ steps, start, end, read: file => ctx.source.read(resolvePath(dir, file) ?? file), onSeek: t => { pause(); seek(t); } }) : null;
            if (strip)
                cleanup.push(() => strip.dispose());
            // A recorded case's layout (review.js layoutOf): the person's choice for this run while the page lives, else
            // the one its recorder wrote. A layout that shows code needs a watched file; without one it is the video.
            const videoCard = cards.find(c => c.rank === 0), watchedCard = cards.find(c => c.rank === 1);
            let layout = run.test ? chosenLayout.get(ctx.path) ?? layoutOf(run.test.layout)?.mode ?? (watchedCard ? 'beside' : 'video') : null;
            if (layout && layout !== 'video' && !watchedCard)
                layout = 'video';
            let lay = () => { };
            const tools = reviewTools({ layout, wrap, hasFile: !!watchedCard, layouts: !!run.test, onLayout: m => { chosenLayout.set(ctx.path, m); lay(m); }, onWrap: setWrap });
            const where = batchOf(ctx.path);
            const compareBtn = run.test && where && ctx.openFile ? tool('columns', l10n('workbench.ui.compare', 'Compare'), () => void compare(), { title: l10n('workbench.ui.open-the-same-case-of-the-batch-before', 'Open the same case of the batch before beside this one, in step (c)') }) : null;
            const t0 = Number.isFinite(ctx.state?.t) && ctx.state.t >= start && ctx.state.t <= end ? ctx.state.t : start;
            const showPlaying = on => { playing = on; retool(playBtn, on ? 'pause' : 'play', on ? l10n('workbench.ui.pause', 'Pause') : l10n('workbench.ui.play', 'Play')); playBtn.setAttribute('aria-pressed', String(on)); };
            const marks = () => annotations.map(a => ({ t: ms(a.moment), state: a.state, label: a.text }));
            const scrub = linkedScrubber(ctx, { id: `run:${ctx.path}`, label: run.id ?? l10n('workbench.ui.run', 'Run'), start, end, t0, marks, extra: [playBtn, speedSel, reviewBtn, pinsBtn, compareBtn, run.test ? null : tools.el].filter(Boolean),
                apply: (t, o) => {
                    if (o) {
                        speed = ctx.clock.rate;
                        speedSel.value = String(speed);
                        showPlaying(o.mode === 'playing');
                    }
                    draw(t);
                } });
            cleanup.push(scrub.dispose);
            const moments = stepMoments([...tl.lanes.flatMap(l => l.ticks), ...annotations.map(a => ms(a.moment))]);
            function draw(t) {
                const x = X(t);
                for (const c of cursors) {
                    c.setAttribute('x1', x);
                    c.setAttribute('x2', x);
                }
                for (const c of cards)
                    c.setTime(t, playing);
                for (const o of overlays)
                    o.update(t, showPins ? annotations : [], { focus, isPaused: !playing, numbers });
                strip?.setTime(t);
            }
            function seek(t) { scrub.set(t); }
            function setSpeed(v) {
                speed = v;
                speedSel.value = String(v);
                if (scrub.handle)
                    ctx.clock.setRate(v);
            }
            function pause() {
                if (scrub.handle)
                    ctx.clock.pause();
                else if (playing)
                    toggle();
            }
            function toggle() {
                if (scrub.handle)
                    return ctx.clock.toggle();
                showPlaying(!playing);
                if (playing) {
                    if (scrub.t >= end)
                        scrub.set(start);
                    last = performance.now();
                    raf = requestAnimationFrame(tick);
                }
                else {
                    cancelAnimationFrame(raf);
                    for (const p of players.values())
                        (p.media ?? p.el).pause();
                    ctx.onState({ t: scrub.t });
                }
            }
            function tick(now) {
                if (!live || !playing)
                    return;
                const dt = (now - last) * speed;
                last = now;
                const next = scrub.t + dt;
                scrub.set(next);
                if (next >= end)
                    return toggle();
                raf = requestAnimationFrame(tick);
            }
            function syncMedia(p, l, t, isPlaying) {
                // A file of clips plays through its `media`, which keeps the element's own surface (the clip at the playhead).
                const m = p.media ?? p.el;
                const target = mediaTime(l, t, p.duration ?? Infinity);
                p.overlay.hidden = target !== null;
                if (target === null) {
                    if (!m.paused)
                        m.pause();
                    return;
                }
                m.playbackRate = Math.min(16, speed);
                if (!isPlaying) {
                    if (!m.paused)
                        m.pause();
                    if (Math.abs(m.currentTime - target) > 0.04)
                        m.currentTime = target;
                }
                else if (m.paused) {
                    m.currentTime = target;
                    m.play().catch(() => { });
                }
                else if (Math.abs(m.currentTime - target) > 0.35 * speed)
                    m.currentTime = target;
            }
            // ── annotations: go to one, answer, pin ──
            function pick(a) {
                focus = a.id;
                pause();
                seek(ms(a.moment));
                panel.focus(a.id);
                ctx.surface?.reveal('right', 'annotations');
                draw(scrub.t);
            }
            const me = () => ctx.services?.me?.() ?? 'person:local';
            /** What the review's declared operations run with (domain/world/review-operations.js). */
            const reviewCtx = () => ({ scope: run.test?.case ?? run.id, from: me(), now: () => new Date().toISOString(), annotations: () => annotations, append: build => appendNote(ctx.source, dir, run, build), say: (key, english, values) => l10n(`${REVIEW_ROOT}.errors.${key}`, english, values) });
            /** After a write or an erasure: the conversation as read now (`read`, else read again), with each record's identity. */
            async function written(read = null) {
                read ??= await readChat(ctx.source, dir);
                annotations = annotationsOf(read.records, { refOf: refsOf(read.order) });
                if (focus && !annotations.some(a => a.id === focus))
                    focus = null;
                renumber();
                panel.set(annotations);
                if (focus)
                    panel.focus(focus);
                publish();
                drawFlags();
                ctx.clock?.touch?.();
                draw(scrub.t);
            }
            async function pinAt(t, text, at) {
                const { id } = await applyReview(pinOperation, { text, moment: new Date(t).toISOString(), ...(at ? { at } : {}) }, reviewCtx());
                focus = id;
                await written();
            }
            async function answer(a, { text, option }) {
                await applyReview(replyOperation, { re: a.id, ...(text ? { text } : {}), ...(option ? { option } : {}) }, reviewCtx());
                await written();
                // An answer to the question the review stopped at lets it go on.
                if (review?.waiting === a.id)
                    continueReview();
            }
            // A pin or a comment is erased through the drive's door, which records the act first; a drive with no such
            // door offers no erase.
            const erase = typeof ctx.source?.erase === 'function' ? async (ref, why) => written(await eraseNote(ctx.source, dir, ref, why)) : null;
            const reviewSettings = patch => {
                if (patch.rate !== undefined)
                    void keepChoice('review.rate', patch.rate);
                if (patch.dwell !== undefined)
                    void keepChoice('review.dwell', patch.dwell);
                panel.setReview(reviewChoices());
                reviewBtn.title = `${l10n('workbench.ui.review', 'Review')}\n${l10n('workbench.ui.review-play-at-rate-stop-at-each-question', 'play the run at {rate}×, skip the idle stretches, stop at each annotation that waits for an answer', { rate: reviewChoices().rate })}`;
                // A review that runs takes the new rate at once.
                if (review && patch.rate !== undefined) {
                    review.plan.rate = patch.rate;
                    setSpeed(patch.rate);
                    drawReviewBar();
                }
            };
            const panel = annotationsPanel({ start, numbers, onSeek: a => pick(a), onAnswer: answer, onPin: ({ t, text }) => pinAt(t, text, null), onReview: () => startReview(), reviewAll: where ? () => void reviewBatch() : null, review: reviewChoices(), onReviewSettings: reviewSettings, onErase: erase });
            panel.set(annotations);
            const asked = askedFocus.get(ctx.path), wanted = asked ? annotations.find(a => a.id === asked) : null;
            askedFocus.delete(ctx.path);
            if (wanted)
                pick(wanted);
            else if (focus === null && annotations.length)
                panel.focus(annotations.find(a => a.state === 'open')?.id ?? annotations[0].id);
            const publish = () => setPanels([{ id: 'annotations', region: 'right', label: () => l10n('workbench.ui.annotations-tab', 'Annotations'), order: 5, dot: annotations.some(a => a.state === 'open'), element: panel.el }]);
            publish();
            // A run that has annotations opens on them, as the review page did.
            if (annotations.length)
                ctx.surface?.reveal('right', 'annotations');
            function setShown(on) {
                showPins = on;
                keepShown(on);
                pinsBtn.setAttribute('aria-pressed', String(on));
                retool(pinsBtn, 'eye', pinsLabel());
                draw(scrub.t);
            }
            function newPin() {
                pause();
                ctx.surface?.reveal('right', 'annotations');
                // The tab mounts its element on reveal: compose once it is in the page.
                requestAnimationFrame(() => panel.composePin(scrub.t));
            }
            // ── the speed review (domain/world/timeline.js reviewPlan): its rate and its dwell at a remark or a pin are
            // the person's settings (review.rate, review.dwell); idle skipped; a stop per open annotation ──
            let review = null;
            const reviewBar = h('div', { class: 'rv-review', hidden: true, role: 'status' });
            function drawReviewBar() {
                if (!review)
                    return void (reviewBar.hidden = true);
                reviewBar.hidden = false;
                const waiting = review.waiting ? annotations.find(a => a.id === review.waiting) : null, held = waiting && review.holding;
                const done = review.plan.stops.filter(s => review.handled.has(s.id)).length, queued = reviewQueue?.items[reviewQueue.i];
                reviewBar.replaceChildren(...[h('strong', {}, l10n('workbench.ui.speed-review', 'Speed review')), h('span', { class: 'sv-note', 'data-review-rate': String(review.plan.rate) }, l10n('workbench.ui.review-progress', '{rate}× · question {done} of {count}', { rate: review.plan.rate, done, count: review.plan.stops.length })), queued ? h('span', { class: 'sv-note', 'data-review-queue': `${reviewQueue.i + 1}/${reviewQueue.paths.length}` }, l10n('workbench.ui.run-n-of-count-batch-b-of-c', 'Run {n} of {count} · batch {b} of {c}', { n: reviewQueue.i + 1, count: reviewQueue.paths.length, b: queued.n, c: queued.of })) : null, held ? h('span', { class: 'rv-review-q', 'data-review-hold': waiting.id }, l10n('workbench.ui.holds-at-annotation-n-for-s', 'Holds at annotation {n} for {s} s', { n: numbers.get(waiting.id), s: review.dwell })) : waiting ? h('span', { class: 'rv-review-q' }, l10n('workbench.ui.waits-for-your-answer-n', 'Annotation {n} waits for your answer', { n: numbers.get(waiting.id) })) : null, h('span', { class: 'ed-grow' }), waiting ? button(l10n('workbench.ui.skip', 'Skip'), () => continueReview(), { title: l10n('workbench.ui.go-on-without-an-answer', 'Go on without an answer (space)') }) : null, button(l10n('workbench.ui.stop-review', 'Stop review'), () => stopReview(false))].filter(Boolean));
            }
            function startReview() {
                if (!scrub.handle)
                    return;
                const { rate, dwell } = reviewChoices();
                const plan = reviewPlan({ start, end }, [...moments.map(t => ({ t })), ...annotations.map(a => ({ t: ms(a.moment), state: a.state, id: a.id }))], { rate });
                review = { plan, dwell, handled: new Set(), waiting: null, holding: false, timer: 0, last: start, off: null };
                setSpeed(plan.rate);
                ctx.clock.scrub(plan.segments[0]?.from ?? start);
                review.last = ctx.clock.time();
                review.off = ctx.clock.subscribe(() => reviewTick());
                ctx.clock.play();
                drawReviewBar();
            }
            function reviewTick() {
                if (!review || review.waiting)
                    return;
                const t = ctx.clock.time(), mode = ctx.clock.mode();
                if (mode !== 'playing') {
                    if (t >= end - 1)
                        stopReview(true);
                    return;
                }
                const step = reviewStep(review.plan, { start, end }, review.last, t, review.handled, { dwell: review.dwell > 0 });
                review.last = t;
                if (!step)
                    return;
                const at = step.stop ?? step.hold;
                if (at) {
                    review.handled.add(at.id);
                    review.waiting = at.id;
                    review.holding = !!step.hold;
                    ctx.clock.pause();
                    ctx.clock.scrub(at.t);
                    const a = annotations.find(x => x.id === at.id);
                    if (a) {
                        focus = a.id;
                        panel.focus(a.id);
                        ctx.surface?.reveal('right', 'annotations');
                        if (step.stop)
                            requestAnimationFrame(() => panel.focusReply(a.id));
                    }
                    // A remark or a pin is held for the dwell, then the review goes on by itself.
                    if (step.hold) {
                        const id = at.id;
                        review.timer = setTimeout(() => { if (review?.waiting === id)
                            continueReview(); }, review.dwell * 1000);
                    }
                    draw(scrub.t);
                    drawReviewBar();
                }
                else if (step.skipTo !== undefined) {
                    review.last = step.skipTo;
                    ctx.clock.scrub(step.skipTo);
                }
                else if (step.end)
                    stopReview(true);
            }
            function continueReview() {
                if (!review)
                    return;
                clearTimeout(review.timer);
                review.waiting = null;
                review.holding = false;
                review.last = ctx.clock.time();
                ctx.clock.play();
                drawReviewBar();
            }
            function stopReview(finished) {
                if (!review)
                    return;
                review.off?.();
                clearTimeout(review.timer);
                review = null;
                drawReviewBar();
                ctx.clock.pause();
                // "review all": the next run, of this batch or the next one, in this pane.
                if (finished && reviewQueue && reviewQueue.paths[reviewQueue.i] === ctx.path) {
                    reviewQueue.i++;
                    const next = reviewQueue.paths[reviewQueue.i];
                    if (next)
                        return ctx.onOpenPath?.(next);
                    reviewQueue = null;
                    ctx.toast?.(l10n('workbench.ui.every-run-is-reviewed', 'Every run of every batch is reviewed'));
                }
                else if (!finished && reviewQueue)
                    reviewQueue = null;
            }
            cleanup.push(() => { review?.off?.(); clearTimeout(review?.timer); });
            // ── a batch: its other runs (j/k), the same case of the batch before (compare), every run reviewed in turn ──
            async function batchRuns() { return where ? listRuns(ctx.source, where.runs, { open: false }) : []; }
            async function moveRun(dir) {
                const runs = await batchRuns(), i = runs.findIndex(r => r.path === ctx.path), next = runs[i + dir];
                if (next)
                    ctx.onOpenPath?.(next.path);
                else
                    ctx.toast?.(dir > 0 ? l10n('workbench.ui.the-last-run-of-this-batch', 'This is the last run of the batch') : l10n('workbench.ui.the-first-run-of-this-batch', 'This is the first run of the batch'));
            }
            async function reviewBatch() {
                queueReview(await reviewQueueFrom(ctx.source, where.batch, ctx.path));
                startReview();
            }
            async function compare() {
                const other = await previousCase(ctx.source, where.batch, run);
                if (!other)
                    return ctx.toast?.(l10n('workbench.ui.no-earlier-batch-recorded-this-case', 'No earlier batch recorded this case'));
                comparing.set(other, ctx.path);
                comparing.set(ctx.path, other);
                ctx.openFile(other, 'run', { beside: true });
            }
            // Two runs open to compare follow each other: each at the same offset from its own start (clock.js follow).
            mounted.set(ctx.path, { clock: ctx.clock, start });
            cleanup.push(() => { if (mounted.get(ctx.path)?.clock === ctx.clock)
                mounted.delete(ctx.path); });
            const partner = comparing.get(ctx.path), other = partner && mounted.get(partner);
            if (other?.clock && ctx.clock && other.clock !== ctx.clock && ctx.services?.clock?.follow) {
                const unfollow = ctx.services.clock.follow(ctx.clock, other.clock, other.start - start);
                cleanup.push(() => { unfollow(); comparing.delete(ctx.path); comparing.delete(partner); });
            }
            let zoom = null;
            const keys = e => {
                if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))
                    return;
                const k = e.key;
                if (k === ' ' && e.target.tagName !== 'BUTTON')
                    review?.waiting ? continueReview() : toggle();
                else if (k === 'ArrowLeft' || k === 'ArrowRight') {
                    const dir = k === 'ArrowRight' ? 1 : -1, to = e.shiftKey ? scrub.t + dir * 5000 : stepFrom(moments, scrub.t, dir);
                    if (to === null)
                        return;
                    pause();
                    seek(Math.max(start, Math.min(end, to)));
                }
                else if (k === '[' || k === ']') {
                    const i = SPEEDS.indexOf(speed), next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 1 : i) + (k === ']' ? 1 : -1)))];
                    setSpeed(next);
                }
                else if (k === 'n')
                    newPin();
                else if (k === 'a')
                    setShown(!showPins);
                else if ((k === 'j' || k === 'k') && where)
                    void moveRun(k === 'j' ? 1 : -1);
                else if (k === 'c' && compareBtn)
                    void compare();
                else if (k === 'Escape' && review)
                    stopReview(false);
                else if (!strip?.key(k) && !zoom?.key(k))
                    return;
                e.preventDefault();
            };
            container.addEventListener('keydown', keys);
            cleanup.push(() => container.removeEventListener('keydown', keys));
            const words = stateWords();
            // i18n-ignore: the state names are keys of stateWords(), which says them in the person's language
            const legend = annotations.length || chat ? h('div', { class: 'rv-legend' }, ['open', 'answered', 'remark', 'pin'].map(s => h('span', { class: `rv-key s-${s}` }, h('i', {}), words[s])), h('span', { class: 'sv-note' }, l10n('workbench.ui.review-keys', 'Space play · ←/→ step · [ ] speed · n pin · a show pins · j/k run · c compare'))) : null;
            drawFlags();
            if (run.test) {
                // The test review: the replay and the file it edits, nothing else. The annotations are the right
                // region's tab; the shell's time bar is the transport; a case that did not pass leads with its cause.
                const verdict = verdictOf(run.test);
                const ratio = layoutOf(run.test.layout)?.ratio ?? 0.5;
                zoom = videoCard ? zoomable(videoCard.bare) : null;
                if (zoom)
                    cleanup.push(() => zoom.dispose());
                const videoEl = zoom?.el ?? notice(l10n('workbench.ui.no-recording-file', 'No recording file'), 'muted'), fileEl = watchedCard ? h('div', { class: 'rv-stage-file' }, watchedCard.bare) : null;
                const stage = h('div', { class: 'rv-stage' });
                // Beside or stacked: the video and the code at the recorded split; the video only; the code only. A
                // narrow pane stacks a split by itself (editors.css, a container query).
                lay = mode => {
                    const both = mode === 'beside' || mode === 'stacked';
                    stage.className = 'rv-stage' + (both ? ' with-file' : '') + (mode === 'stacked' ? ' stacked' : '');
                    stage.dataset.layout = mode;
                    stage.style.setProperty('--rv-split', `${Math.round(ratio * 100)}%`);
                    stage.replaceChildren(...[mode !== 'code' ? videoEl : null, mode !== 'video' ? fileEl : null].filter(Boolean));
                    tools.set({ layout: mode });
                };
                lay(layout);
                body.classList.add('rv-focus');
                body.replaceChildren(...[verdict !== 'passed' && evidence ? verdictCard({ test: run.test, verdict, ...evidence }) : null, reviewBar, tools.el, stage, strip?.el].filter(Boolean));
                draw(scrub.t);
                if (reviewQueue?.paths[reviewQueue.i] === ctx.path)
                    startReview();
                return;
            }
            out.push(scrub.el, reviewBar, h('div', { class: 'rv-lanes' }, h('div', { class: 'rv-row rv-axis' }, h('div', { class: 'rv-label' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.stream', 'Stream'))), h('div', { class: 'ch-axis' }, h('span', {}, offset(start, start)), h('span', {}, offset(start + span / 2, start)), h('span', {}, offset(end, start)))), flagsRowEl, laneRows, memberRows.length ? h('div', { class: 'rv-row rv-axis' }, h('div', { class: 'rv-label' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.members', 'Members'))), h('div', {})) : null, memberRows), strip?.el, legend, h('div', { class: 'rv-cards' }, [...cards].sort((a, b) => a.rank - b.rank).map(c => c.el)));
            if (players.size)
                out.push(notice(l10n('workbench.ui.video-plays-muted-and-follows-the', 'Video plays muted and follows the shared clock; their own start stamps place them. A stream with no end is known only as far as its evidence (hatched after).'), 'muted'));
            body.replaceChildren(...out.filter(Boolean));
            draw(scrub.t);
            // "review all" opened this run: its review starts once it is drawn.
            if (reviewQueue?.paths[reviewQueue.i] === ctx.path)
                startReview();
        }
    }
};
