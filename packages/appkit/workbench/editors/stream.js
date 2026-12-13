/**
 * Stream viewer: one channel of one unit in one run (docs/devices.md). A stream folder is one replica's strand,
 * runs/<run>/streams/<uid>.<channel>@<replica>/ (docs/sync.md § rule 2). The viewer opens one strand's records.jsonl
 * (and reads its sibling stream.json for format and times) or its stream.json (and reads records.jsonl or the media
 * file beside it). For records it also reads the other strands of the same stream (`<stream>@*` beside it) and shows
 * them as one order (sync.js mergeStrands), naming each record's writer when there is more than one. A media file and
 * a data.bin are the opened strand's own. A header says who/what/when and whether the stream closed; no end means
 * interrupted, state unknown. The viewer lists parse problems by line. The body depends on the format
 * (core/streamview.js VIEWS); an unknown format gets a generic record table. A time scrubber folds state with
 * stateAt(records, t), except a thread's sends (message-actions), which fold by action (outreach.js actionStates).
 * Read-only.
 */
import { mjpegPlayer } from './mjpeg.js';
import { h, button, tool, notice, markLoading } from '../dom.js';
import { markdownText } from '../markdown-text.js';
import { parseRecords, stateAt } from '../../../domain/world/streams.js';
import { messages } from '../../../domain/world/runs.js';
import { actionStates } from '../../../domain/world/outreach.js';
import { mergeStrands, strandOf, strandFolder, clockSuspect, hlcParts } from '../../../domain/world/sync.js';
import { clipAt, clipsOf, CLIP_CONTAINERS } from '../../../domain/world/clips.js';
import { decodeFrames, framesAsRecords } from '../../../domain/world/bytes.js';
import { heatColor, heatScale, readingAt } from '../../../domain/world/tactile.js';
import { plainText, outputAt, outputGaps, screenScript } from '../../../domain/world/protocols/shell.js';
import { terminalReplay } from '../terminal.js';
import { viewFor, streamHeader, conversation, recordLines, valuesText, series, phases, progress, markers, joints, sticks, STICKS, inputEvents, cdpExchanges, recordTable, timeRange, offset } from '../../../domain/world/streamview.js';
import { timeChart, bandStrip, svg } from './charts.js';
import { fileBar, headerActions, kb } from './chrome.js';
import { fileVersionsCard } from './run-review.js';
import { fileVersions } from '../review.js';
import { l10n } from '../i18n.js';
import { verifySeals } from '../../../domain/world/seals.js';
import { palette, surface, drawLines } from '../picture.js';
import chartView from './chart.js';
import { followFile } from '../../../runtime/adapters/files.js';
const decode = b => new TextDecoder().decode(b);
export const dirOf = p => String(p ?? '').split('/').slice(0, -1).join('/');
const join = (dir, name) => dir ? `${dir}/${name}` : name;
export async function readJson(source, path) { return JSON.parse(decode((await source.read(path)).bytes)); }
const MEDIA = /^(video|audio)\.(webm|mp4|mjpeg|ogg|wav)$/;
const MIME = { webm: 'video/webm', mp4: 'video/mp4' };
const STREAM_FILE = /(^|\/)runs\/[^/]+\/streams\/[^/]+\/(records\.jsonl|stream\.json|data\.bin)$/;
const ROW_LIMIT = 20000;
const round = v => String(Math.round(v * 10) / 10);
const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '–';
const statusBadge = status => h('span', { class: 'badge ' + (status === 'closed' ? 'ok' : status === 'open' ? 'neutral' : 'warn') }, status);
/**
 * A media element for a stream's recording: from bytes in hand, or from its address when a source serves files by
 * address (a share link: `href`; the browser reads it in byte ranges). The caller revokes `url` (null for an address).
 */
export function mediaElement(bytes, name, { controls = true, start = null, loop = false, href = null } = {}) {
    const ext = name.split('.').pop(), audio = name.startsWith('audio.');
    // video.mjpeg (stamped JPEG frames) has no <video>, so it gets a player with the same surface (mjpeg.js), placed by its stamps.
    if (ext === 'mjpeg') {
        const p = mjpegPlayer(bytes, { start, controls, className: audio ? 'sv-audio' : 'sv-video', loop });
        return { el: p.el, url: null, dispose: p.dispose };
    }
    const url = href && !bytes?.byteLength ? null : URL.createObjectURL(new Blob([bytes], { type: audio ? `audio/${ext}` : MIME[ext] ?? '' }));
    const el = h(audio ? 'audio' : 'video', { class: audio ? 'sv-audio' : 'sv-video', src: url ?? href, controls, playsInline: true, preload: url ? 'auto' : 'metadata', muted: !audio, loop });
    return { el, url };
}
/**
 * An audio stream's one file is the host's clips appended whole (docs/formats.md § audio clips). A browser plays the
 * first clip of a WAV or MP4 file of clips and stops, so a player of one element cannot show the rest: this one plays
 * the clip under the playhead, from its place in the file, and a gap between clips stays silence. `clips` is
 * `clipsOf(timing, size)`'s [{ offset, length, t }], `start` the stream's start stamp (epoch ms) that they are placed
 * on. `media` takes the media element's own surface — currentTime in seconds since the stream's start, paused, play,
 * pause, playbackRate — so a replay syncs it like any recording; the caller revokes it (dispose).
 */
export function clipsElement(bytes, name, { clips, start }) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const at = clips.map(c => (Date.parse(c.t) - start) / 1000), type = CLIP_CONTAINERS[name.split('.').pop()] ?? '';
    const el = h('audio', { class: 'sv-audio', controls: false, playsInline: true, preload: 'auto' });
    let index = -1, url = null, into = 0;
    const show = i => {
        if (i === index)
            return;
        index = i;
        if (url)
            URL.revokeObjectURL(url);
        url = i < 0 ? null : URL.createObjectURL(new Blob([data.subarray(clips[i].offset, clips[i].offset + clips[i].length)], { type }));
        if (url)
            el.src = url;
        else
            el.removeAttribute('src');
        el.load();
    };
    const media = {
        el,
        // The stream's clock, not the clip's: a replay compares it with the moment it shows.
        get currentTime() { return index < 0 ? 0 : at[index] + el.currentTime; },
        set currentTime(t) {
            let i = -1;
            while (i + 1 < clips.length && at[i + 1] <= t)
                i++;
            show(i);
            into = i < 0 ? 0 : t - at[i];
            if (i >= 0 && Math.abs(el.currentTime - into) > 0.04)
                el.currentTime = into;
        },
        // Whether the playhead is inside the clip it last seeked to: a gap between clips is inside none (its own length
        // is known once the browser has read the clip's metadata).
        get sounding() { return index >= 0 && !(Number.isFinite(el.duration) && into >= el.duration); },
        get paused() { return el.paused; },
        get playbackRate() { return el.playbackRate; },
        set playbackRate(v) { el.playbackRate = v; },
        // A playhead in a gap (or on a clip the browser has already run out of) has nothing to sound: the element stays
        // paused until the playhead reaches the next clip, which the replay's own sync gives it.
        play() { return index >= 0 && !(Number.isFinite(el.duration) && into >= el.duration) ? el.play() : Promise.resolve(); },
        pause() { el.pause(); },
        dispose() { el.pause(); el.removeAttribute('src'); el.load(); if (url)
            URL.revokeObjectURL(url); url = null; },
    };
    return { el, url: null, media, dispose: media.dispose };
}
/** The time span of the stream's records, widened to the stream's own start/end when those are wider. */
export function spanOf(meta, records) {
    const r = timeRange(records), s = Date.parse(meta?.started ?? ''), e = Date.parse(meta?.ended ?? '');
    const start = Math.min(r?.start ?? Infinity, Number.isFinite(s) ? s : Infinity), end = Math.max(r?.end ?? -Infinity, Number.isFinite(e) ? e : -Infinity);
    return Number.isFinite(start) ? { start, end: Math.max(end, start + 1) } : null;
}
/** The stream's timing companion beside its strand folder (`<stream>@<replica>` → `<stream>-at@<replica>`), or null. */
export function timingDirOf(dir) {
    const at = strandOf(String(dir ?? '').split('/').pop());
    return at ? join(dirOf(dir), strandFolder(`${at.stream}-at`, at.replica)) : null;
}
/**
 * The clips of an audio stream's recording (docs/formats.md § audio clips), read from its timing companion; null when
 * the stream has none, so the recording is one plain media file. The bytes bound every clip's range.
 */
export async function clipTrain(ctx, dir, size) {
    const timingDir = timingDirOf(dir);
    if (!timingDir)
        return null;
    let text;
    try {
        text = decode((await ctx.source.read(join(timingDir, 'records.jsonl'))).bytes);
    }
    catch {
        return null;
    }
    // A seal is the stream's checkpoint, not a clip: it names no byte range.
    const { records } = parseRecords(text);
    const { clips } = clipsOf(records.filter(r => r.kind !== 'seal'), size);
    return clips.length ? clips : null;
}
/**
 * A recording that is a file of clips (docs/formats.md § audio clips), played clip by clip at the times its timing
 * companion names. A browser plays the first WAV or MP4 chunk of such a file and stops, and plays a WebM or Ogg one
 * as if the gaps between clips were sound; here the clip at the playhead is the one loaded, and the row names it.
 * `start`/`end` are epoch ms. → { el: the player, scrub: its row on the clock (null without a clock), dispose }
 */
export function clipsMedia(ctx, { id, label, bytes, clips, container, start, end }) {
    const clock = ctx.clock ?? null, at = i => Date.parse(clips[i].t);
    const audio = h('audio', { class: 'sv-audio', preload: 'auto', playsInline: true, controls: !clock });
    const readout = h('span', { class: 'sv-time' }), which = h('span', { class: 'sv-note sv-clip' }), outside = h('span', { class: 'sv-outside' });
    let index = -1, url = null, want = 0, live = true;
    const load = i => {
        if (i === index)
            return;
        index = i;
        if (url) {
            URL.revokeObjectURL(url);
            url = null;
        }
        if (i < 0) {
            audio.removeAttribute('src');
            audio.pause();
            which.textContent = l10n('workbench.ui.no-clip-at-the-playhead', 'No clip at the playhead');
            return;
        }
        const c = clips[i];
        url = URL.createObjectURL(new Blob([bytes.slice(c.offset, c.offset + c.length)], { type: CLIP_CONTAINERS[container] ?? '' }));
        audio.src = url;
        audio.dataset.clip = String(i + 1);
        which.textContent = l10n('workbench.ui.clip-k-of-n', 'Clip {k} of {n}', { k: i + 1, n: clips.length });
    };
    // A new clip has no metadata yet: the browser takes the offset once it has the clip (`loadedmetadata`).
    const seek = seconds => {
        want = seconds;
        if (audio.readyState >= 1 && Math.abs(audio.currentTime - seconds) > 0.04)
            audio.currentTime = seconds;
    };
    audio.addEventListener('loadedmetadata', () => { if (live && audio.readyState >= 1)
        audio.currentTime = want; });
    const show = (t, o = {}) => {
        load(clipAt(clips, t));
        outside.textContent = o.outside ? (o.outside === 'before' ? l10n('workbench.ui.the-pane-time-is-before-this-recording', 'The pane\'s time is before this recording began: showing its first frame') : l10n('workbench.ui.the-pane-time-is-past-this-recording', 'The pane\'s time is past this recording: showing its last frame')) : '';
        if (index < 0)
            return;
        const seconds = (t - at(index)) / 1000, playing = o.mode === 'playing' && !o.outside;
        readout.textContent = `${seconds.toFixed(1)} s`;
        audio.playbackRate = clock?.rate ?? 1;
        if (!playing) {
            if (!audio.paused)
                audio.pause();
            seek(seconds);
        }
        // A clip that ended before the next one starts leaves a gap: nothing sounds until the next clip's time.
        else if (audio.paused && !(Number.isFinite(audio.duration) && seconds >= audio.duration)) {
            seek(seconds);
            audio.play?.().catch?.(() => { });
        }
        else if (Math.abs(audio.currentTime - seconds) > 0.35 * (clock?.rate ?? 1))
            seek(seconds);
    };
    const handle = clock ? clock.link({ id, label, kind: 'media', span: () => ({ start, end }), onTime: show }) : null;
    if (!clock)
        show(start);
    return {
        el: h('div', { class: 'sv-media' }, audio),
        scrub: handle ? h('div', { class: 'sv-scrub' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.recording-at', 'Recording at')), readout, which, outside) : null,
        dispose() { live = false; handle?.dispose(); audio.pause(); if (url)
            URL.revokeObjectURL(url); },
    };
}
/**
 * What the stream's seals show (docs/integrity.md): who sealed it, how much of it, and every problem by line. Checked
 * here from the file itself; the trust in the key is the contract's to judge, so this names the key and nothing more.
 */
export function sealsLine(text, media = null, { onChecked = () => { } } = {}) {
    const el = h('div', { class: 'sv-seals' }, h('span', { class: 'sv-note' }, l10n('workbench.ui.checking-seals', 'Checking seals…')));
    void verifySeals(text, { media }).then(v => {
        onChecked(v);
        const keys = [...new Set(v.seals.map(s => s.key.slice(7, 19)))];
        const ok = !v.problems.length;
        // replaceChildren writes a null as the text "null": only elements go in.
        el.replaceChildren(...[h('span', { class: 'badge ' + (ok ? 'ok' : 'warn') }, ok ? l10n('workbench.ui.sealed', 'Sealed') : l10n('workbench.ui.seal-problems', 'Seal problems')), h('span', { class: 'sv-note' }, l10n('workbench.ui.seals-summary', '{seals, plural, one {# seal} other {# seals}} by key {keys}; {covered, plural, one {# record} other {# records}} covered, {after} after the last seal', { seals: v.seals.length, keys: keys.join(', '), covered: v.covered.size, after: v.unsealed.length })), v.problems.length ? h('details', { class: 'sv-problems', open: v.problems.length <= 5 }, h('summary', {}, notice(l10n('workbench.ui.seal-problems-count', '{count, plural, one {# problem} other {# problems}} with the seals (nothing after the first one counts)', { count: v.problems.length }), 'warn')), h('ul', {}, v.problems.slice(0, 200).map(p => h('li', {}, l10n('workbench.ui.line-line-message', 'Line {line}: {message}', { line: p.line ?? '?', message: p.message }))))) : null].filter(Boolean));
    }, e => el.replaceChildren(notice(l10n('workbench.ui.seals-not-checked', 'Seals not checked: {message}', { message: e.message }), 'warn')));
    return el;
}
/**
 * The other strands of a stream: every folder `<stream>@<replica>` beside `dir` (a strand's folder) with the same
 * stream name. → [{ dir: <folder name>, meta, records (no seals), erased, problems }]
 */
export async function siblingStrands(source, dir) {
    const own = strandOf(dir.split('/').pop()), parent = dirOf(dir);
    if (!own || !source?.list)
        return [];
    const folders = (await Promise.resolve(source.list(parent)).catch(() => []) ?? []).filter(e => e.kind === 'directory' && e.name !== dir.split('/').pop() && strandOf(e.name)?.stream === own.stream);
    return Promise.all(folders.map(async e => {
        const meta = await readJson(source, join(join(parent, e.name), 'stream.json')).catch(() => null);
        const parsed = await source.read(join(join(parent, e.name), 'records.jsonl')).then(f => parseRecords(decode(f.bytes)), () => ({ records: [], erased: [], problems: [] }));
        return { dir: e.name, meta, records: parsed.records.filter(r => r.kind !== 'seal'), erased: parsed.erased, problems: parsed.problems };
    }));
}
/** The writers of a merged stream, when there is more than one (else null): what a row names its record's writer by. */
const writersOf = order => { const all = [...new Set((order ?? []).map(e => e.replica))]; return all.length > 1 ? all : null; };
/** The moment of a clock value (ms), or NaN. */
const clockMs = value => { try {
    return hlcParts(value)[0];
}
catch {
    return NaN;
} };
/** One muted line for the erased records of a stream that is not shown as a conversation (which shows each at its place). */
export function erasedNote(erased) {
    return erased?.length ? h('div', { class: 'sv-note sv-erased muted', 'data-erased': erased.length }, l10n('workbench.ui.erased-records-count', '{count, plural, one {# record was erased} other {# records were erased}}: seq {seqs}', { count: erased.length, seqs: erased.map(e => e.ref ?? e.seq).join(', ') })) : null;
}
function kv(label, value, cls = '') { return h('span', { class: 'sv-kv ' + cls }, h('span', { class: 'sv-k' }, label), h('span', { class: 'sv-v' }, value ?? '–')); }
/** The header's status note, in the reader's language (streamview.js streamHeader says which note). */
export function statusNote(hd) {
    if (hd.status === 'interrupted') return l10n('workbench.ui.interrupted-state-unknown', 'Interrupted: state unknown');
    if (hd.status === 'open') return /conversation/.test(hd.note) ? l10n('workbench.ui.open-the-conversation-continues', 'Open: the conversation continues') : l10n('workbench.ui.open-recording-now', 'Open: recording now');
    if (hd.status === 'closed') return l10n('workbench.ui.closed', 'Closed');
    return l10n('workbench.ui.no-stream-json-state-unknown', 'No stream.json: state unknown');
}
/** The header block: unit · channel, then direction, format, run, times, status (interrupted: state unknown). */
export function streamHead(meta, { live = false, onOpenPath = null, runPath = null, title = null } = {}) {
    const hd = streamHeader(meta, { live });
    // A run's own stream (its conversation) has no unit: the run's title says whose it is.
    if (title && !meta?.unit)
        hd.unit = title;
    const run = runPath && onOpenPath ? h('a', { href: '#', onClick: e => { e.preventDefault(); onOpenPath(runPath); } }, hd.run) : hd.run;
    return h('div', { class: 'sv-head' }, h('div', { class: 'sv-title' }, h('strong', {}, hd.unit), h('span', { class: 'sv-dot' }, '·'), hd.channel, statusBadge(hd.status), hd.status === 'closed' ? null : h('span', { class: 'sv-note' + (hd.status === 'open' ? '' : ' warn') }, statusNote(hd))), h('div', { class: 'sv-meta' }, kv(l10n('workbench.ui.direction', 'Direction'), hd.dir), kv(l10n('workbench.ui.format', 'Format'), hd.dialect ? `${hd.format} (${hd.dialect})` : hd.format), kv(l10n('workbench.ui.medium', 'Medium'), hd.medium), kv(l10n('workbench.ui.run', 'Run'), run), hd.device ? kv(l10n('workbench.ui.device', 'Device'), hd.device) : null, kv(l10n('workbench.ui.started', 'Started'), iso(Date.parse(hd.started ?? ''))), kv(l10n('workbench.ui.ended', 'Ended'), hd.ended ? iso(Date.parse(hd.ended)) : l10n('workbench.ui.not-written', 'Not written'))));
}
/**
 * The one line the view gives a stream's status, and only where state is unknown: an interrupted stream, or one with no
 * stream.json. Open and closed streams need no words. → an element or null
 */
export function statusLine(meta, { live = false } = {}) {
    const hd = streamHeader(meta, { live });
    return hd.status === 'interrupted' || hd.status === 'unknown' ? h('div', { class: 'sv-status sv-note warn', 'data-status': hd.status }, statusNote(hd)) : null;
}
/** The state folded at t, as a panel: status, values, pending commands (an ack never clears a pending command). */
function statePanel(records, t, start) {
    const s = stateAt(records, new Date(t).toISOString());
    const v = s.values, pos = ['x', 'y', 'z'].filter(k => k in v);
    // Heaters: every extruder (nozzle, nozzle1 …) and the bed, each with its target.
    const heaters = [...Object.keys(v).filter(k => /^nozzle\d*$/.test(k)).sort((a, b) => Number(a.slice(6) || 0) - Number(b.slice(6) || 0)), 'bed'].filter(a => a in v);
    const temps = heaters.map(a => kv(a, `${v[a]}°${`${a}Target` in v ? ' → ' + v[`${a}Target`] + '°' : ''}`));
    const shown = new Set(['x', 'y', 'z', ...heaters, ...heaters.map(a => `${a}Target`)]);
    const other = Object.fromEntries(Object.entries(v).filter(([k]) => !shown.has(k)));
    const stale = s.status === 'unknown' && Object.keys(v).length ? h('div', { class: 'sv-note warn' }, l10n('workbench.ui.the-values-below-are-the-last', 'The values below are the last ones reported before the state became unknown; they are not current.')) : null;
    return h('div', { class: 'sv-state' + (stale ? ' stale' : '') }, h('div', { class: 'sv-state-head' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.state-at', 'State at')), h('span', { class: 'sv-v' }, offset(t, start)), h('span', { class: 'badge ' + (s.status === 'unknown' ? 'warn' : /alarm|error|estop/i.test(s.status) ? 'warn' : 'neutral') }, s.status), s.at ? h('span', { class: 'sv-note' }, l10n('workbench.ui.as-of-offset', 'As of {offset}', { offset: offset(Date.parse(s.at), start) })) : h('span', { class: 'sv-note warn' }, l10n('workbench.ui.no-state-record-yet-unknown', 'No state record yet: unknown'))), stale, pos.length ? h('div', { class: 'sv-pos' }, pos.map(k => kv(k, String(v[k])))) : null, temps.length ? h('div', { class: 'sv-pos' }, temps) : null, Object.keys(other).length ? h('div', { class: 'sv-pos' }, h('span', { class: 'sv-v' }, valuesText(other))) : null, s.pending.length ? h('div', { class: 'sv-pending' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.length-pending', '{length} pending', { length: s.pending.length })), h('span', { class: 'sv-note' }, l10n('workbench.ui.no-state-record-since-not-known', '(no state record since; not known to have happened)')), h('ol', {}, s.pending.slice(-8).map(r => h('li', {}, r.line ?? r.verb ?? r.method ?? JSON.stringify(r))))) : null, s.evidence.length ? kv(l10n('workbench.ui.evidence', 'Evidence'), String(s.evidence.length)) : null);
}
function table(columns, rows, { rowAttrs = () => ({}) } = {}) {
    return h('table', { class: 'sv-table' }, h('thead', {}, h('tr', {}, columns.map(c => h('th', {}, c)))), h('tbody', {}, rows.map((r, i) => h('tr', rowAttrs(i), r.map(c => h('td', {}, c))))));
}
/**
 * The format-specific body for a records stream. `start`/`end` put it on a clock (the run's clock when shown in a run).
 * `onSeek(ms)` moves the shared cursor; `compact` keeps it short for run cards. Returns { el, setTime(ms) }.
 * `order` is the records with their refs when the stream was merged from strands (sync.js mergeStrands): a row's key is
 * then its ref (`<replica>#<seq>`), and it names its writer when there is more than one. `erased`: the markers of
 * erased records; a conversation shows each as one muted line at its place, any other view as one line above.
 */
export function recordsBody(meta, records, { start, end, onSeek = null, compact = false, order = null, erased = [] } = {}) {
    const view = meta?.medium === 'bytes' ? 'frames' : viewFor(meta?.format);
    const parts = [], cursors = [];
    const panel = h('div', { class: 'sv-panel' });
    const chart = opts => { const c = timeChart({ start, end, onSeek, ...opts }); cursors.push(c); return c.el; };
    // The state at the cursor heads a device's own views and a run's cards; a full view of lines is the lines alone
    // (the state is in the stream's facts).
    const usesDefault = (compact ? ['chat', 'print', 'table', 'frames'] : ['print', 'frames']).includes(view);
    const lead = usesDefault ? [panel] : [];
    let onTime = () => { };
    if (view === 'chat') {
        const rows = conversation(records), limited = rows.slice(compact ? 0 : -ROW_LIMIT);
        const tbody = h('tbody', {});
        const trs = limited.map(r => h('tr', { class: `sv-row tone-${r.tone}`, 'data-t': Date.parse(r.t), onClick: () => onSeek?.(Date.parse(r.t)) }, h('td', { class: 'sv-seq' }, r.seq), h('td', { class: 'sv-off' }, offset(Date.parse(r.t), start)), h('td', { class: 'sv-dir' }, r.dir), h('td', { class: 'sv-text' }, r.text, r.tone === 'realtime' ? h('span', { class: 'sv-tag' }, l10n('workbench.ui.realtime', 'Realtime')) : null)));
        if (!compact)
            tbody.append(...trs);
        const convo = h('div', { class: 'sv-convo' }, h('table', { class: 'sv-table sv-chat' }, tbody));
        if (rows.length > ROW_LIMIT && !compact)
            parts.push(notice(l10n('workbench.ui.showing-the-last-row-limit-of', 'Showing the last {ROW_LIMIT} of {length} records', { ROW_LIMIT, length: rows.length }), 'muted'));
        parts.push(...lead, convo);
        let lastOn = null;
        onTime = t => {
            if (compact) {
                const upto = trs.filter(tr => Number(tr.dataset.t) <= t).slice(-10);
                tbody.replaceChildren(...upto);
                convo.scrollTop = convo.scrollHeight;
                return;
            }
            let on = null;
            for (const tr of trs) {
                const future = Number(tr.dataset.t) > t;
                tr.classList.toggle('future', future);
                if (!future)
                    on = tr;
            }
            if (on !== lastOn) {
                lastOn?.classList.remove('now');
                on?.classList.add('now');
                lastOn = on;
                // Scroll only the conversation (never the page) to keep the current row in view.
                if (on && (on.offsetTop < convo.scrollTop || on.offsetTop > convo.scrollTop + convo.clientHeight - 24))
                    convo.scrollTop = Math.max(0, on.offsetTop - convo.clientHeight / 2);
            }
        };
    }
    else if (view === 'messages') {
        // A run's conversation (a thread is a run with a conversation): who said what, when.
        const entries = order ?? records.map(r => ({ ref: null, replica: null, hlc: r.hlc ?? null, record: r }));
        const writers = writersOf(order), wall = Date.now();
        const rows = entries.flatMap(e => messages([e.record]).map(m => ({ ...m, ref: e.ref, replica: e.replica, hlc: e.hlc })));
        // An erased record keeps its clock: its line stands where the record stood. One with no clock (a device's line) is last.
        for (const x of erased) {
            const at = x.hlc ? rows.findIndex(r => r.hlc && r.hlc > x.hlc) : -1;
            rows.splice(at < 0 ? rows.length : at, 0, { gone: true, ref: x.ref ?? null, replica: x.replica ?? null, seq: x.seq, hlc: x.hlc ?? null, t: x.hlc ? new Date(clockMs(x.hlc)).toISOString() : null });
        }
        const suspect = m => { try {
            return !!m.hlc && clockSuspect(m.hlc, wall);
        }
        catch {
            return false;
        } };
        const list = h('div', { class: 'sv-convo rp-convo' }, rows.map(m => m.gone
            ? h('div', { class: 'rp-msg erased muted', ...(m.ref ? { 'data-ref': m.ref } : {}), ...(m.t ? { 'data-t': Date.parse(m.t) } : {}), title: l10n('workbench.ui.erased-record-title', 'Record {ref} was erased by a person; its seal still covers it', { ref: m.ref ?? m.seq }) }, l10n('workbench.ui.erased', 'Erased'))
            : h('div', { class: `rp-msg ${m.kind}`, ...(m.ref ? { 'data-ref': m.ref } : {}), 'data-t': Date.parse(m.t), onClick: () => onSeek?.(Date.parse(m.t)) }, h('span', { class: 'rp-from' }, m.from), writers ? h('span', { class: 'rp-writer sv-tag', title: l10n('workbench.ui.written-by-replica', 'Written by replica {replica}', { replica: m.replica }) }, m.replica) : null, h('span', { class: 'rp-t muted' }, offset(Date.parse(m.t), start)), suspect(m) ? h('span', { class: 'sv-tag sv-warn', title: l10n('workbench.ui.clock-suspect-title', 'This record\'s clock is more than a day ahead of this computer\'s: its writer\'s clock is wrong. Its place in the order still holds.') }, l10n('workbench.ui.clock-suspect', 'Clock suspect')) : null, h('div', { class: 'rp-text' }, markdownText(m.text)))));
        parts.push(rows.length ? list : notice(l10n('workbench.ui.no-messages', 'No messages'), 'muted'));
        onTime = t => { for (const el of list.children)
            el.classList.toggle('future', Number(el.dataset.t) > t); };
    }
    else if (view === 'actions') {
        // A thread's outbound sends (outreach.js): each send's own outcome, folded by action at the playhead. Nothing
        // follows a send with a state record, so the device fold (stateAt) reads every send as pending: this format has
        // its own fold, and an outcome not yet recorded stays unknown.
        const fold = t => [...actionStates(records, t === null ? null : new Date(t).toISOString()).values()].sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
        const word = s => s === 'sent' ? l10n('workbench.ui.sent', 'Sent') : s === 'refused' ? l10n('workbench.ui.refused', 'Refused') : s === 'failed' ? l10n('workbench.ui.failed', 'Failed') : l10n('workbench.ui.unknown', 'Unknown');
        const tone = s => s === 'sent' ? 'ok' : s === 'failed' || s === 'refused' ? 'warn' : 'neutral';
        const rows = fold(null).map(a => {
            const badge = h('span', { class: 'badge ' + tone(a.state) }, word(a.state)), t = Date.parse(a.recordedAt);
            const tr = h('tr', { class: 'sv-row', 'data-t': String(t), onClick: () => onSeek?.(t) }, h('td', { class: 'sv-seq' }, a.id), h('td', { class: 'sv-off' }, offset(t, start)), h('td', {}, a.to?.id ?? a.to?.address ?? '–'), h('td', {}, a.app ?? '–'), h('td', {}, badge), h('td', { class: 'sv-text' }, a.ref ?? a.error ?? ''));
            return { id: a.id, badge, tr, t };
        });
        parts.push(rows.length ? h('table', { class: 'sv-table' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.action', 'Action'), l10n('workbench.ui.time', 'Time'), l10n('workbench.ui.to', 'To'), l10n('workbench.ui.app', 'App'), l10n('workbench.ui.outcome', 'Outcome'), ''].map(x => h('th', {}, x)))), h('tbody', {}, rows.map(r => r.tr))) : notice(l10n('workbench.ui.no-sends-yet', 'No sends yet'), 'muted'));
        onTime = t => {
            const now = new Map(fold(t).map(a => [a.id, a.state]));
            for (const r of rows) {
                const s = now.get(r.id) ?? 'unknown';
                r.tr.classList.toggle('future', r.t > t);
                r.badge.textContent = word(s);
                r.badge.className = 'badge ' + tone(s);
            }
        };
    }
    else if (view === 'frames') {
        // A bytes stream's frames, read as values over time (declared fields; t is the stream's own clock).
        const all = series(records), keys = Object.keys(all);
        parts.push(...lead);
        // A tactile skin: its taxels as a heat map at the playhead, above the values over time.
        if (meta.format === 'tactile' && meta.encoding?.shape?.length === 2) {
            const [rows, cols] = meta.encoding.shape, fields = meta.encoding.fields.slice(1), frames = records.map(r => [Date.parse(r.t) / 1000, ...fields.map(k => r.values[k])]);
            const cells = Array.from({ length: rows * cols }, () => h('div', { class: 'sv-taxel' })), peak = h('span', { class: 'sv-v' });
            const grid = h('div', { class: 'sv-taxels', role: 'img', style: `grid-template-columns: repeat(${cols}, 1fr); aspect-ratio: ${cols} / ${rows}`, 'aria-label': l10n('workbench.ui.tactile-heat-map', 'Tactile skin: pressure of each taxel at the playhead') }, cells);
            parts.push(h('div', { class: 'sv-tactile' }, h('div', { class: 'sv-state-head' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.pressure-at', 'Pressure at')), peak), grid));
            onTime = t => {
                const kpa = readingAt(frames, t / 1000) ?? [], scale = heatScale({ saturation: Infinity }, kpa);
                cells.forEach((c, i) => { const [r, g, bl] = heatColor(kpa[i] ?? 0, scale); c.style.background = `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(bl * 255)})`; c.title = `${(kpa[i] ?? 0).toFixed(1)} kPa`; });
                peak.textContent = l10n('workbench.ui.tactile-peak', '{peak} kPa at the hardest taxel', { peak: Math.max(0, ...kpa).toFixed(1) });
            };
        }
        if (keys.length)
            parts.push(chart({ title: l10n('workbench.ui.frames-fields', 'Frames · {count, plural, one {# field} other {# fields}}', { count: keys.length }), series: keys.slice(0, 12).map((k, i) => ({ label: k, points: all[k].length > 4000 ? all[k].filter((_, j) => j % Math.ceil(all[k].length / 4000) === 0) : all[k] })), height: compact ? 90 : 160 }));
    }
    else if (view === 'print') {
        const endKnown = meta?.ended ? Date.parse(meta.ended) : null;
        const strip = bandStrip({ start, end, bands: phases(records, endKnown), onSeek });
        cursors.push(strip);
        parts.push(panel, strip.el);
        const p = progress(records);
        if (p.length)
            parts.push(chart({ title: l10n('workbench.ui.progress', 'Progress'), unit: '%', domain: [0, 100], series: [{ label: l10n('workbench.ui.progress', 'Progress'), points: p.map(([t, v]) => [t, v * 100]), step: true }], height: compact ? 50 : 70 }));
        const temps = series(records, ['nozzle', 'nozzleTarget', 'bed', 'bedTarget']);
        // A target has the texture of its actual: nozzle the accent, bed the first ink.
        const of = { nozzle: 0, nozzleTarget: 0, bed: 1, bedTarget: 1 };
        if (Object.keys(temps).length)
            parts.push(chart({ title: l10n('workbench.ui.temperature-actual-vs-target', 'Temperature · actual vs target'), unit: '°C', series: Object.entries(temps).map(([k, pts]) => ({ label: k, points: pts, of: of[k], target: k.endsWith('Target'), step: k.endsWith('Target') })), markers: markers(records), height: compact ? 70 : 120 }));
        if (!compact)
            parts.push(eventList(records, start, onSeek));
    }
    else if (view === 'joints') {
        const j = joints(records);
        parts.push(panel, chart({ title: l10n('workbench.ui.joint-positions-value', 'Joint positions ({value})', { value: j.units ?? 'raw servo units' }), unit: j.units ?? '', series: [...j.names.flatMap((n, i) => [{ label: n, points: j.positions[n] ?? [], of: i }, ...(j.goals[n] ? [{ label: l10n('workbench.ui.n-goal', '{n} goal', { n }), points: j.goals[n], of: i, target: true, step: true, until: end }] : [])])], markers: markers(records), height: compact ? 90 : 160 }));
        if (!compact)
            parts.push(eventList(records, start, onSeek));
        onTime = t => {
            const s = stateAt(records, new Date(t).toISOString());
            panel.replaceChildren(h('div', { class: 'sv-state' }, h('div', { class: 'sv-state-head' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.state-at', 'State at')), h('span', { class: 'sv-v' }, offset(t, start)), h('span', { class: 'badge ' + (s.status === 'unknown' ? 'warn' : 'neutral') }, s.status), s.at ? null : h('span', { class: 'sv-note warn' }, l10n('workbench.ui.no-state-record-yet-unknown', 'No state record yet: unknown'))), h('div', { class: 'sv-pos' }, j.names.map(n => kv(n, n in s.values ? String(s.values[n]) : '?'))), s.pending.length ? h('div', { class: 'sv-pending' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.length-pending', '{length} pending', { length: s.pending.length })), h('span', { class: 'sv-note' }, s.pending.map(r => r.verb).join(', '))) : null));
        };
    }
    else if (view === 'sticks') {
        const st = sticks(records);
        parts.push(panel, chart({ title: l10n('workbench.ui.sticks-commanded-not-the-aircraft-s', 'Sticks (commanded, not the aircraft\'s attitude)'), domain: [-1, 1], series: STICKS.map(k => ({ label: k, points: st.series[k], step: true })), markers: st.markers, height: compact ? 90 : 150 }));
        if (!compact)
            parts.push(eventList(records, start, onSeek));
        onTime = t => {
            const last = [...records].reverse().find(r => r.kind === 'command' && Date.parse(r.t) <= t && r.sticks);
            const verb = [...records].reverse().find(r => r.kind === 'command' && Date.parse(r.t) <= t && r.verb !== 'sticks');
            const link = stateAt(records, new Date(t).toISOString());
            panel.replaceChildren(h('div', { class: 'sv-state' }, h('div', { class: 'sv-state-head' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.at', 'At')), h('span', { class: 'sv-v' }, offset(t, start)), h('span', { class: 'badge ' + (link.status === 'unknown' ? 'warn' : 'neutral') }, l10n('workbench.ui.link-status', 'Link {status}', { status: link.status })), verb ? h('span', { class: 'sv-note' + (verb.verb === 'emergency' ? ' warn' : '') }, l10n('workbench.ui.last-verb-at-offset', 'Last: {verb} at {offset}', { verb: verb.verb, offset: offset(Date.parse(verb.t), start) })) : null), h('div', { class: 'sv-pos' }, h('span', { class: 'sv-k' }, last ? l10n('workbench.ui.last-commanded-at-offset', 'Last commanded at {offset}', { offset: offset(Date.parse(last.t), start) }) : l10n('workbench.ui.no-sticks-commanded-yet', 'No sticks commanded yet')), STICKS.map(k => kv(k, last ? String(last.sticks[k] ?? '?') : '–')))));
        };
    }
    else if (view === 'input') {
        const ev = inputEvents(records);
        const map = screenMap(ev);
        parts.push(h('div', { class: 'sv-split' }, map.el, compact ? null : h('div', { class: 'sv-convo' }, table(['seq', 'time', 'verb', 'at', 'detail'], ev.rows.map(r => [String(r.seq), offset(Date.parse(r.t), start), r.verb + (r.driving ? '' : ' (seen)'), r.at ? `${round(r.at.x)}, ${round(r.at.y)}` : '', r.detail]), { rowAttrs: i => ({ 'data-t': Date.parse(ev.rows[i].t), class: 'sv-row', onClick: () => onSeek?.(Date.parse(ev.rows[i].t)) }) }))));
        onTime = t => {
            map.setTime(t);
            for (const tr of parts[0].querySelectorAll('tr[data-t]'))
                tr.classList.toggle('future', Number(tr.dataset.t) > t);
        };
    }
    else if (view === 'cdp') {
        const x = cdpExchanges(records);
        const short = v => { const s = v === undefined ? '' : JSON.stringify(v); return s.length > 140 ? s.slice(0, 140) + '…' : s; };
        parts.push(h('div', { class: 'sv-convo' }, table(['seq', 'time', 'method', 'params', 'reply', 'ms'], x.map(e => [String(e.seq), offset(Date.parse(e.t), start), e.method, short(e.params ?? e.state), e.pending ? h('span', { class: 'sv-warn' }, l10n('workbench.ui.pending-no-reply', 'Pending: no reply')) : e.reply ? (e.reply.error ? h('span', { class: 'sv-err' }, short(e.reply.error)) : short(e.reply.result ?? e.reply.text)) : '', e.ms !== undefined ? String(e.ms) : '']), { rowAttrs: i => ({ 'data-t': Date.parse(x[i].t), class: 'sv-row' + (x[i].reply?.error ? ' tone-error' : ''), onClick: () => onSeek?.(Date.parse(x[i].t)) }) })));
        onTime = t => { for (const tr of parts[0].querySelectorAll('tr[data-t]'))
            tr.classList.toggle('future', Number(tr.dataset.t) > t); };
    }
    else if (view === 'files') {
        // A computer's watched files, a version per change: the version at the cursor, the lines it changed marked.
        const c = fileVersionsCard(fileVersions(records), []);
        parts.push(c.el);
        onTime = t => c.setTime(t);
    }
    else if (compact) {
        const tb = recordTable(records);
        parts.push(...lead, h('div', { class: 'sv-convo' }, table(tb.columns, tb.rows.slice(-8))));
    }
    else {
        // Any other stream: one line per record (who, when, what); the raw columns are in the stream's facts.
        const rows = recordLines(records).slice(-ROW_LIMIT);
        if (records.length > ROW_LIMIT)
            parts.push(notice(l10n('workbench.ui.showing-the-last-row-limit-of', 'Showing the last {ROW_LIMIT} of {length} records', { ROW_LIMIT, length: records.length }), 'muted'));
        const list = h('div', { class: 'sv-convo sv-lines' }, rows.map((r, i) => h('div', { class: `sv-line tone-${r.tone}`, 'data-t': Date.parse(r.t), 'data-seq': r.seq, title: JSON.stringify(records[records.length - rows.length + i]), onClick: () => onSeek?.(Date.parse(r.t)) }, h('span', { class: 'sv-who' }, r.who), h('span', { class: 'sv-off muted' }, offset(Date.parse(r.t), start)), h('span', { class: 'sv-text' }, r.text))));
        parts.push(list);
        let lastOn = null;
        onTime = t => {
            let on = null;
            for (const el of list.children) {
                const future = Number(el.dataset.t) > t;
                el.classList.toggle('future', future);
                if (!future)
                    on = el;
            }
            if (on !== lastOn) {
                lastOn?.classList.remove('now');
                on?.classList.add('now');
                lastOn = on;
                if (on && (on.offsetTop < list.scrollTop || on.offsetTop > list.scrollTop + list.clientHeight - 24))
                    list.scrollTop = Math.max(0, on.offsetTop - list.clientHeight / 2);
            }
        };
    }
    if (view !== 'messages' && erased.length)
        parts.unshift(erasedNote(erased));
    const el = h('div', { class: `sv-body sv-${view}` + (compact ? ' compact' : '') }, parts);
    const defaultPanel = t => panel.replaceChildren(statePanel(records, t, start));
    return { el, view, setTime(t) { for (const c of cursors)
            c.setCursor(t); if (usesDefault)
            defaultPanel(t); onTime(t); } };
}
function eventList(records, start, onSeek) {
    const rows = conversation(records.filter(r => r.kind !== 'state'));
    const d = h('details', { class: 'sv-events' }, h('summary', {}, l10n('workbench.ui.commands-and-replies-length', 'Commands and replies ({length})', { length: rows.length })), h('div', { class: 'sv-convo' }, h('table', { class: 'sv-table sv-chat' }, h('tbody', {}, rows.map(r => h('tr', { class: `sv-row tone-${r.tone}`, onClick: () => onSeek?.(Date.parse(r.t)) }, h('td', { class: 'sv-seq' }, r.seq), h('td', { class: 'sv-off' }, offset(Date.parse(r.t), start)), h('td', { class: 'sv-dir' }, r.dir), h('td', { class: 'sv-text' }, r.text)))))));
    return d;
}
/** Pointer positions on the screen (or the extent seen), with clicks marked. Points after t fade. */
function screenMap(ev) {
    const ex = ev.extent ?? { width: 16, height: 9 };
    const s = svg('svg', { class: 'sv-screen', viewBox: `0 0 ${ex.width} ${ex.height}`, role: 'img', 'aria-label': l10n('workbench.ui.pointer-positions', 'Pointer positions') });
    s.append(svg('rect', { x: 0, y: 0, width: ex.width, height: ex.height, class: 'sv-screen-frame', 'vector-effect': 'non-scaling-stroke' }));
    const trail = svg('polyline', { class: 'sv-trail', points: ev.points.map(p => `${p.x},${p.y}`).join(' '), 'vector-effect': 'non-scaling-stroke' });
    s.append(trail);
    const r = Math.max(ex.width, ex.height) / 120;
    const dots = ev.points.map(p => { const c = svg('circle', { cx: p.x, cy: p.y, r: /click|down/.test(p.verb) ? r * 1.6 : r * .8, class: /click|down/.test(p.verb) ? 'sv-click' : 'sv-pt' }, svg('title', {}, `${p.verb} ${p.x}, ${p.y} (seq ${p.seq})`)); s.append(c); return c; });
    const here = svg('circle', { r: r * 2.2, class: 'sv-here', cx: -100, cy: -100 });
    s.append(here);
    const seqT = new Map(ev.rows.map(row => [row.seq, Date.parse(row.t)]));
    const el = h('div', { class: 'sv-map' }, s, h('div', { class: 'sv-note' }, ev.extent ? ev.screenKnown ? l10n('workbench.ui.screen-width-height', 'Screen {width} × {height}', { width: ex.width, height: ex.height }) : l10n('workbench.ui.screen-size-not-recorded-extent-of', 'Screen size not recorded: extent of the points seen') : l10n('workbench.ui.no-pointer-positions-in-this-stream', 'No pointer positions in this stream')));
    return { el, setTime(t) { let last = null; ev.points.forEach((p, i) => { const on = seqT.get(p.seq) <= t; dots[i].classList.toggle('future', !on); if (on)
            last = p; }); here.setAttribute('cx', last ? last.x : -100); here.setAttribute('cy', last ? last.y : -100); } };
}
/** A scrubber over [start, end]: range input + time readout + step buttons. onChange(ms). */
export function scrubber(start, end, t0, onChange, extra = []) {
    const span = Math.max(1, end - start), STEPS = 1000;
    const range = h('input', { type: 'range', min: 0, max: STEPS, step: 1, value: Math.round((t0 - start) / span * STEPS), class: 'sv-range', 'aria-label': l10n('workbench.ui.time', 'Time') });
    const readout = h('span', { class: 'sv-time' });
    let t = t0;
    const set = (v, fire = true) => { t = Math.max(start, Math.min(end, v)); range.value = String(Math.round((t - start) / span * STEPS)); readout.textContent = `${offset(t, start)} · ${iso(t)}`; if (fire)
        onChange(t); };
    range.addEventListener('input', () => set(start + Number(range.value) / STEPS * span));
    const el = h('div', { class: 'sv-scrub' }, button('⇤', () => set(start), { title: l10n('workbench.ui.start', 'Start'), 'aria-label': l10n('workbench.ui.go-to-start', 'Go to start') }), range, button('⇥', () => set(end), { title: l10n('workbench.ui.end-latest', 'End (latest)'), 'aria-label': l10n('workbench.ui.go-to-end', 'Go to end') }), readout, ...extra);
    set(t0, false);
    return { el, set, get t() { return t; } };
}
/**
 * A scrubber on the pane's own clock (clock.js: each pane has its own time). The pane's range is a second handle on
 * the pane's playhead: moving it moves the time bar while the pane has focus, and a move of the bar moves it. Without
 * a clock (a test's context, a surface with no time bar), it is the plain scrubber. `apply(t)` folds/draws the pane
 * at t and must not seek. `marks()` → the moments it flags on the time bar (clock.js). → { el, set, t, handle, dispose }
 */
export function linkedScrubber(ctx, { id, label, start, end, apply, t0, extra = [], kind = null, marks = undefined }) {
    const clock = ctx.clock ?? null, mem = { ...ctx.state }, remember = patch => { Object.assign(mem, patch); ctx.onState?.({ ...mem }); };
    let handle = null;
    const outside = h('span', { class: 'sv-outside' });
    const scrub = scrubber(start, end, t0, t => { remember({ t }); if (handle)
        handle.seek(t);
    else
        apply(t); }, [...extra, outside]);
    if (clock)
        handle = clock.link({ id, label, kind, marks, span: () => ({ start, end }),
            onTime: (t, o) => { scrub.set(t, false); outside.textContent = o.outside ? (o.outside === 'before' ? l10n('workbench.ui.the-pane-time-is-before-this-began', 'The pane\'s time is before this began: showing its start') : l10n('workbench.ui.the-pane-time-is-past-its-end', 'The pane\'s time is past its end: showing its end')) : ''; apply(t, o); } });
    else
        apply(scrub.t);
    return { el: scrub.el, set: (t, fire) => { scrub.set(t, fire); }, get t() { return scrub.t; }, handle, dispose: () => handle?.dispose() };
}
/** MediaRecorder webm often reports duration Infinity until a seek to the end. Find the real duration, or give up (null). */
export function probeDuration(el) {
    return new Promise(resolve => {
        const done = () => resolve(Number.isFinite(el.duration) ? el.duration : null);
        const ready = () => {
            if (Number.isFinite(el.duration))
                return done();
            const back = () => { el.removeEventListener('durationchange', back); el.currentTime = 0; done(); };
            el.addEventListener('durationchange', back);
            el.currentTime = 1e9;
            setTimeout(() => { el.removeEventListener('durationchange', back); done(); }, 3000);
        };
        if (el.readyState >= 1)
            ready();
        else {
            el.addEventListener('loadedmetadata', ready, { once: true });
            el.addEventListener('error', () => resolve(null), { once: true });
        }
    });
}
/**
 * A stream's recording (a <video>/<audio>, or the mjpeg player with the same surface), placed on the pane's clock by
 * its stream's start stamp. While the pane's clock plays, it plays; otherwise it shows the frame at the playhead. The
 * time bar is its transport while the pane has focus, so its own controls stay hidden. `start` is epoch ms (the
 * stream's `started`); `durationMs()` → the recording's length, or null while unknown. → { el: a small row, dispose }
 */
export function linkMedia(ctx, { id, label, el, start, durationMs, controls = [] }) {
    const clock = ctx.clock ?? null;
    if (!clock || !Number.isFinite(start))
        return { el: null, handle: null, dispose() { } };
    const readout = h('span', { class: 'sv-time' }), outside = h('span', { class: 'sv-outside' });
    const span = () => ({ start, end: start + Math.max(1, durationMs() ?? 1) });
    if ('controls' in el && el.tagName)
        el.controls = false;
    for (const c of controls)
        c.hidden = true;
    const onTime = (t, o) => {
        const target = (t - start) / 1000, playing = o.mode === 'playing' && !o.outside;
        el.playbackRate = clock.rate;
        readout.textContent = `${target.toFixed(1)} s`;
        outside.textContent = o.outside ? (o.outside === 'before' ? l10n('workbench.ui.the-pane-time-is-before-this-recording', 'The pane\'s time is before this recording began: showing its first frame') : l10n('workbench.ui.the-pane-time-is-past-this-recording', 'The pane\'s time is past this recording: showing its last frame')) : '';
        if (!playing) {
            if (!el.paused)
                el.pause();
            if (Math.abs(el.currentTime - target) > 0.04)
                el.currentTime = target;
        }
        else if (el.paused) {
            el.currentTime = target;
            el.play?.().catch?.(() => { });
        }
        else if (Math.abs(el.currentTime - target) > 0.35 * clock.rate)
            el.currentTime = target;
    };
    const handle = clock.link({ id, label, kind: 'media', span, onTime });
    return { el: h('div', { class: 'sv-scrub' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.recording-at', 'Recording at')), readout, outside), handle, dispose: () => { handle.dispose(); el.pause?.(); } };
}
export default {
    id: 'stream', name: 'Stream viewer', extensions: [], match: path => STREAM_FILE.test(path ?? ''), defaults: true, capabilities: { edit: false, recording: true }, keepAlive: true,
    /**
     * What the stream recorded (docs/suggestions.md § previews): its values over time, each on a scale of its own (the
     * view's series), else its last records as the conversation view reads them. A frames stream (data.bin) is the
     * chart view's lines. A stream with only a media file has that file's picture, not this one.
     */
    async preview(file, ctx) {
        if (/data\.bin$/i.test(file.name))
            return chartView.preview(file, ctx);
        const text = /stream\.json$/i.test(file.name) ? await ctx.read('records.jsonl').then(f => f ? decode(f.bytes) : '') : decode(file.bytes);
        const { records } = parseRecords(text);
        const lanes = Object.entries(series(records)).map(([label, points]) => ({ label, points }));
        if (lanes.length)
            return drawLines(surface(ctx.width, ctx.height), lanes, { colors: palette(ctx.theme), each: true })?.canvas ?? null;
        const rows = conversation(records).slice(-12);
        return rows.length ? { text: rows.map(r => `${r.dir} ${String(r.text ?? '').replace(/\s+/g, ' ')}`).join('\n') } : null;
    },
    mount(container, file, ctx) {
        const dir = dirOf(ctx.path), isMeta = /stream\.json$/.test(ctx.path), runPath = join(dirOf(dirOf(dir)), 'run.json');
        let live = true;
        const cleanup = [];
        if (ctx.reload && ctx.source?.watch)
            cleanup.push(ctx.source.watch(({ paths = [], more = false }) => {
                if (live && (more || paths.some(path => path.startsWith(`${dir}/`))))
                    ctx.reload();
            }, { path: dir }));
        const reloadWords = { label: l10n('workbench.ui.reload', 'Reload'), title: l10n('workbench.ui.read-the-stream-again-it-grows', 'Read the stream again (it grows while open)') };
        // A dashboard pane can ask for a compact reading (`view: { compact: true, bar: false }`): no file bar; the facts stay at its head.
        const compact = ctx.state?.compact === true;
        const body = h('div', { class: 'ev-flow sv' + (compact ? ' compact' : '') }, markLoading(null, { compact, ariaLabel: l10n('workbench.ui.reading-stream', 'Reading stream…') }));
        /*
         * The view is the records and one scrubber. What a person asks for only sometimes (who and what the stream is,
         * its seals, the state at the playhead, every record's columns) is the stream's facts: a tab of the right dock,
         * which the pane's ⋯ menu brings forward. Outside a pane, a fold at the end.
         */
        const facts = h('div', { class: 'sv-facts' });
        const docked = !!ctx.surface && !compact;
        const factsLabel = () => l10n('workbench.ui.stream-facts', 'Stream facts');
        if (docked) {
            const size = file.bytes.byteLength;
            headerActions(ctx.surface, { items: () => [
                    { label: factsLabel(), icon: 'info', detail: l10n('workbench.ui.seals-state-all-records', 'Seals, state, all records'), run: () => ctx.surface.reveal?.('right', 'stream-facts') },
                    ctx.reload ? { label: reloadWords.label, icon: 'refresh', detail: reloadWords.title, run: () => ctx.reload() } : null,
                    size ? { label: l10n('workbench.ui.download', 'Download'), icon: 'download', detail: kb(size), run: () => ctx.download() } : null] });
            ctx.surface.setPanels([{ id: 'stream-facts', region: 'right', label: factsLabel, order: 10, element: facts }]);
            cleanup.push(() => ctx.surface.setPanels([]));
            container.append(body);
        }
        else
            container.append(...[ctx.state?.bar === false ? null : fileBar(file, ctx, ctx.reload ? tool('refresh', reloadWords.label, () => ctx.reload(), { title: reloadWords.title }) : null), body].filter(Boolean));
        /** Draw the view (`out`) and the facts (`fx`; in a compact reading they lead the view, as one list). */
        const show = (out, fx) => {
            body.replaceChildren(...out.filter(Boolean));
            if (fx === out)
                return;
            facts.replaceChildren(...fx.filter(Boolean));
            if (!docked)
                body.append(h('details', { class: 'sv-facts-fold' }, h('summary', {}, factsLabel()), facts));
        };
        // The records are followed (adapters/files.js followFile): where the host watches, it says when the file grew;
        // elsewhere (a cloud drive) the file is looked at every so often. Only the bytes written since are read.
        // A redraw does not read the file again (registry.js keepAlive), so this is how a live stream shows new records.
        let grown = null, latest = '', drawn = [], following = null, filling = false, again = false, playhead = null;
        const decoder = new TextDecoder();
        const draw = () => fill().catch(e => { if (live)
            body.replaceChildren(notice(e.message, 'error')); });
        const redraw = async () => {
            if (filling) {
                again = true;
                return;
            }
            filling = true;
            try {
                do {
                    again = false;
                    if (!live)
                        return;
                    if (playhead?.scrub) {
                        const { scrub, end } = playhead;
                        playhead.keep = scrub.t < end ? scrub.t : null;
                    }
                    for (const f of drawn.splice(0))
                        f();
                    await draw();
                } while (again);
            }
            finally {
                filling = false;
            }
        };
        const follow = (path, from) => {
            if (following || !live)
                return;
            following = followFile(ctx.source, path, { from, everyMs: () => document.visibilityState === 'visible' ? 2000 : 10000, onBytes: (b, { reset }) => {
                    grown = (reset ? '' : grown ?? latest) + decoder.decode(b, { stream: true });
                    void redraw();
                } }) ?? true;
            if (following !== true)
                cleanup.push(() => following.close());
        };
        filling = true;
        void draw().finally(() => { filling = false; if (again)
            void redraw(); });
        return () => { live = false; for (const f of [...drawn, ...cleanup])
            f(); };
        async function fill() {
            let meta = null, metaProblem = null, text = null;
            if (isMeta) {
                try {
                    meta = JSON.parse(decode(file.bytes));
                }
                catch (e) {
                    metaProblem = l10n('workbench.ui.stream-json-does-not-parse-message', 'stream.json does not parse: {message}', { message: e.message });
                }
            }
            else {
                text = grown ?? decode(file.bytes);
                try {
                    meta = await readJson(ctx.source, join(dir, 'stream.json'));
                }
                catch {
                    metaProblem = l10n('workbench.ui.no-readable-stream-json-beside-these', 'No readable stream.json beside these records: format, times and status are unknown; showing a generic table.');
                }
            }
            const entries = await ctx.source?.list?.(dir).catch(() => []) ?? [];
            const inputs = entries.some(e => e.name === 'input' && e.kind === 'directory') ? await ctx.source.list(join(dir, 'input')).catch(() => []) : [];
            const mediaName = meta?.file ?? entries.find(e => MEDIA.test(e.name))?.name ?? null;
            const isMedia = meta?.medium === 'video' || meta?.medium === 'audio';
            // Held open now (this page, an agent in the local host, or a paired host that holds this stream): `open`,
            // never "interrupted: state unknown". A stream on a paired host's drive is that host's to answer for.
            const held = meta && !meta.ended ? await Promise.resolve(ctx.services?.streamOpen?.(meta, { source: ctx.source })).catch(() => false) === true : false;
            if (meta?.medium === 'bytes') {
                const out = [], fx = compact ? out : [];
                fx.push(streamHead(meta, { live: held, onOpenPath: ctx.onOpenPath, runPath }));
                if (!compact)
                    out.push(statusLine(meta, { live: held }));
                let bytes = null;
                try {
                    bytes = /data\.bin$/.test(ctx.path) ? file.bytes : (await ctx.source.read(join(dir, 'data.bin'))).bytes;
                }
                catch {
                    out.push(notice(l10n('workbench.ui.no-data-bin-yet', 'No data.bin yet.'), 'muted'));
                }
                if (!live)
                    return;
                if (bytes && meta.encoding?.type === 'raw' && meta.format === 'shell') {
                    // A terminal: its text at the playhead (data.bin up to the last reply record at that time), with what was typed.
                    const u8 = new Uint8Array(bytes);
                    let records = [];
                    try {
                        records = parseRecords(decode((await ctx.source.read(join(dir, 'records.jsonl'))).bytes)).records;
                    }
                    catch { /* no timing recorded */ }
                    if (!live)
                        return;
                    const span = spanOf(meta, records);
                    // The terminal emulator rebuilds the screen at the playhead (sizes and output in order, so a full-screen
                    // program shows as it was). Without an emulator in this workbench, the plain text (terminal.js).
                    const replay = terminalReplay({ bytes: u8, label: l10n('workbench.ui.value-at-the-playhead', '{value} at the playhead', { value: meta.channel ?? 'terminal' }) }), typed = h('div', { class: 'sv-note' });
                    ctx.onDispose?.(() => replay.dispose());
                    // A screen wider than its pane is shown smaller, not cut off (a person reads a wall of terminals at a glance).
                    const fit = () => { replay.el.style.zoom = ''; const screen = replay.el.querySelector('.xterm-screen'), avail = body.clientWidth - 32; if (screen && screen.offsetWidth > avail && avail > 80)
                        replay.el.style.zoom = String(Math.max(.3, avail / screen.offsetWidth)); };
                    const watch = new ResizeObserver(fit);
                    watch.observe(body);
                    cleanup.push(() => watch.disconnect());
                    void replay.ready?.then(() => setTimeout(fit, 50));
                    const show = t => {
                        void replay.show(records.length ? screenScript(records, Number.isFinite(t) ? t : Infinity, u8.length) : [{ resize: [80, 24] }, { write: [0, u8.length] }]).then(() => fit());
                        const inputs = records.filter(r => r.kind === 'command' && r.verb === 'input' && (!Number.isFinite(t) || Date.parse(r.t) <= t));
                        typed.textContent = l10n('workbench.ui.length-bytes-said-length2-input-command', '{length} bytes said · {length2} input command(s){value}', { length: u8.length, length2: inputs.length, value: inputs.length ? l10n('workbench.ui.last-by-value', ' · last by {value}', { value: inputs.at(-1).by ?? 'unknown' }) : '' });
                    };
                    const gaps = outputGaps(records, u8.length);
                    if (gaps.some(g => g.missing))
                        out.push(notice(l10n('workbench.ui.data-bin-is-shorter-than-its', 'data.bin is shorter than its timing says: the capture was cut off (state unknown past it).'), 'warn'));
                    if (records.length && span) {
                        const scrub = linkedScrubber(ctx, { id: `stream:${ctx.path}`, label: l10n('workbench.ui.value-terminal', '{value} (terminal)', { value: meta.channel ?? 'terminal' }), start: span.start, end: span.end, t0: Number.isFinite(ctx.state?.t) ? ctx.state.t : span.end, apply: show, extra: [h('span', { class: 'ed-ro' }, l10n('workbench.ui.terminal', 'Terminal'))] });
                        cleanup.push(scrub.dispose);
                        out.push(scrub.el);
                    }
                    else {
                        show(Infinity);
                        out.push(notice(l10n('workbench.ui.no-timing-records-beside-data-bin', 'No timing records beside data.bin: showing everything it holds.'), 'muted'));
                    }
                    out.push(typed, replay.el, h('div', { class: 'toolbar' }, button(l10n('workbench.ui.copy-screen', 'Copy screen'), () => { void navigator.clipboard?.writeText(replay.text()); }, { title: l10n('workbench.ui.the-screen-at-the-playhead-as', 'The screen at the playhead as text') })));
                }
                else if (bytes && meta.encoding?.type === 'raw') {
                    const u8 = new Uint8Array(bytes), hex = [...u8.slice(0, 1024)].map(b => b.toString(16).padStart(2, '0'));
                    out.push(h('div', { class: 'sv-note' }, l10n('workbench.ui.raw-capture-length-bytes-no-timing', 'Raw capture · {length} bytes · no timing inside (its records stream, if any, carries it)', { length: u8.length })), h('pre', { class: 'source-code selectable' }, hex.join(' ').replace(/((?:\S+ ){32})/g, '$1\n') + (u8.length > 1024 ? ' …' : '')));
                }
                else if (bytes) {
                    let decoded;
                    try {
                        decoded = decodeFrames(meta.encoding, bytes);
                    }
                    catch (e) {
                        out.push(notice(l10n('workbench.ui.data-bin-cannot-be-read-message', 'data.bin cannot be read: {message}', { message: e.message }), 'error'));
                    }
                    if (decoded) {
                        for (const x of decoded.problems)
                            out.push(notice(l10n('workbench.ui.frame-frame-message', 'Frame {frame}: {message}', { frame: x.frame, message: x.message }), 'warn'));
                        const records = framesAsRecords(decoded, meta.started);
                        const span = spanOf(meta, records);
                        if (!records.length || !span)
                            out.push(notice(l10n('workbench.ui.no-frames-yet', 'No frames yet.'), 'muted'));
                        else {
                            const view = recordsBody(meta, records, { start: span.start, end: span.end, onSeek: t => { scrub.set(t); } });
                            const scrub = linkedScrubber(ctx, { id: `stream:${ctx.path}`, label: l10n('workbench.ui.value-frames', '{value} (frames)', { value: meta.channel ?? 'frames' }), start: span.start, end: span.end, t0: Number.isFinite(ctx.state?.t) ? ctx.state.t : span.end, apply: t => view.setTime(t), extra: [h('span', { class: 'ed-ro' }, l10n('workbench.ui.length-frames-dtype-length2', '{length} frames · {dtype} × {length2}', { length: records.length, dtype: meta.encoding.dtype, length2: meta.encoding.fields.length }))] });
                            cleanup.push(scrub.dispose);
                            out.push(scrub.el, view.el);
                        }
                    }
                }
                show(out, fx);
                return;
            }
            if (isMeta && !isMedia && meta) {
                try {
                    const f = await ctx.source.read(join(dir, 'records.jsonl'));
                    text = grown ?? decode(f.bytes);
                    follow(join(dir, 'records.jsonl'), f.bytes.byteLength);
                }
                catch {
                    text = '';
                }
            }
            if (!live)
                return;
            const runTitle = meta && !meta.unit ? await readJson(ctx.source, runPath).then(r => r.title ?? null, () => null) : null;
            const out = [], fx = compact ? out : [];
            fx.push(streamHead(meta, { live: held, onOpenPath: ctx.onOpenPath, runPath, title: runTitle }));
            if (metaProblem)
                fx.push(notice(metaProblem, 'warn'));
            // The view's one status line: only where state is unknown (docs/devices.md § the stream viewer).
            const status = compact ? null : statusLine(meta, { live: held });
            if (inputs.length)
                fx.push(h('div', { class: 'sv-inputs' }, h('span', { class: 'sv-k' }, l10n('workbench.ui.fed-in', 'Fed in')), inputs.map(f => ctx.onOpenPath ? button(f.name, () => ctx.onOpenPath(join(join(dir, 'input'), f.name)), { title: l10n('workbench.ui.open-name-the-program-streamed-into', 'Open {name} (the program streamed into this channel)', { name: f.name }) }) : h('span', { class: 'sv-v' }, f.name))));
            if (isMedia) {
                if (!mediaName) {
                    out.push(notice(l10n('workbench.ui.no-recording-file-beside-this-stream', 'No recording file beside this stream.json (video.webm / video.mjpeg / audio.mp4 …).'), 'warn'));
                    show(out, fx);
                    return;
                }
                const f = await ctx.source.read(join(dir, mediaName));
                if (!live)
                    return;
                // An audio stream recorded as clips (a cloud thread's, docs/formats.md § audio clips): the clip at the
                // playhead sounds, not the first chunk of the file.
                const container = mediaName.split('.').pop(), clips = mediaName.startsWith('audio.') && container in CLIP_CONTAINERS && ctx.state?.play !== true ? await clipTrain(ctx, dir, f.bytes.byteLength) : null;
                if (!live)
                    return;
                if (clips) {
                    const span = spanOf(meta, clips) ?? { start: Date.parse(clips[0].t), end: Date.parse(clips[0].t) + 1 };
                    const player = clipsMedia(ctx, { id: `stream:${ctx.path}`, label: `${meta?.unit ?? ''} ${meta?.channel ?? 'recording'}`.trim(), bytes: f.bytes, clips, container, start: span.start, end: span.end });
                    cleanup.push(player.dispose);
                    out.push(status, player.scrub, player.el, ctx.onOpenPath ? h('div', { class: 'toolbar' }, button(l10n('workbench.ui.open-medianame', 'Open {mediaName}', { mediaName }), () => ctx.onOpenPath(join(dir, mediaName)))) : null);
                    show(out, fx);
                    return;
                }
                // `view: { play: true }` (a camera wall): the picture plays, muted, and loops.
                const wall = ctx.state?.play === true, m = mediaElement(f.bytes, mediaName, { start: Date.parse(meta?.started ?? ''), controls: !wall, loop: wall, href: f.href ?? null });
                if (wall)
                    void Promise.resolve(m.el.play?.()).catch(() => { });
                cleanup.push(() => { m.el.pause(); m.dispose?.(); if (m.url)
                    URL.revokeObjectURL(m.url); });
                // The stream's start stamp puts it on its pane's clock; the time bar plays and seeks it while the pane has focus.
                let durationMs = m.el.duration * 1000;
                const linked = linkMedia(ctx, { id: `stream:${ctx.path}`, label: `${meta?.unit ?? ''} ${meta?.channel ?? 'recording'}`.trim(), el: m.el, start: Date.parse(meta?.started ?? ''), durationMs: () => Number.isFinite(durationMs) ? durationMs : null, controls: [...m.el.querySelectorAll?.('.ev-mjpeg-controls') ?? []] });
                if (linked.el) {
                    cleanup.push(linked.dispose);
                    void probeDuration(m.el).then(d => { if (live && d !== null) {
                        durationMs = d * 1000;
                        ctx.clock.touch();
                    } });
                }
                out.push(status, linked.el, h('div', { class: 'sv-media' }, m.el), ctx.onOpenPath ? h('div', { class: 'toolbar' }, button(l10n('workbench.ui.open-medianame', 'Open {mediaName}', { mediaName }), () => ctx.onOpenPath(join(dir, mediaName)))) : null);
                show(out, fx);
                return;
            }
            if (!isMeta)
                follow(ctx.path, file.bytes.byteLength);
            latest = text ?? '';
            const { records: all, problems, erased: gone } = parseRecords(text ?? '');
            // Seals are the stream's checkpoints, not what it says: the line above the body checks them.
            const mine = all.filter(r => r.kind !== 'seal');
            // A seal problem is the one seal fact the view itself says (a short line); the rest is in the facts.
            const sealWarn = h('div', { class: 'sv-note warn sv-seal-warn', hidden: true });
            if (all.length !== mine.length) {
                fx.push(sealsLine(text, null, { onChecked: v => { if (v.problems.length) {
                        sealWarn.textContent = l10n('workbench.ui.seal-problems-see-stream-facts', 'Seal problems: see the stream facts');
                        sealWarn.hidden = false;
                    } } }));
                if (!compact)
                    out.push(sealWarn);
            }
            // The other replicas' strands of this stream: one order with this one (sync.js mergeStrands).
            const folder = dir.split('/').pop(), others = strandOf(folder) ? await siblingStrands(ctx.source, dir) : [];
            if (!live)
                return;
            const merged = strandOf(folder) ? mergeStrands([{ dir: folder, meta, records: mine, erased: gone }, ...others])[0] : null;
            const records = merged?.records ?? mine, order = merged?.order ?? null, erased = merged?.erased ?? gone;
            if (merged && others.length) {
                meta = merged.meta ?? meta;
                fx[0] = streamHead(meta, { live: held, onOpenPath: ctx.onOpenPath, runPath, title: runTitle });
                fx.push(h('div', { class: 'sv-note sv-strands', 'data-strands': merged.strands.length }, l10n('workbench.ui.strands-one-order', '{count, plural, one {# writer} other {# writers}} in one order: {writers}', { count: merged.strands.length, writers: merged.strands.map(x => x.replica).join(', ') })));
                for (const o of others)
                    if (o.problems.length)
                        problems.push(...o.problems.map(x => ({ line: x.line, message: `${o.dir}: ${x.message}` })));
            }
            if (problems.length)
                out.push(h('details', { class: 'sv-problems', open: problems.length <= 5 }, h('summary', {}, notice(l10n('workbench.ui.problems-reading-records', '{count, plural, one {# problem} other {# problems}} reading records (lines kept out; nothing repaired)', { count: problems.length }), 'warn')), h('ul', {}, problems.slice(0, 500).map(p => h('li', {}, l10n('workbench.ui.line-line-message', 'Line {line}: {message}', { line: p.line, message: p.message }))))));
            const span = spanOf(meta, records);
            if (!records.length || !span) {
                out.push(erasedNote(erased), notice(l10n('workbench.ui.no-records-yet', 'No records yet.'), 'muted'), status);
                show(out, fx);
                return;
            }
            const view = recordsBody(meta ?? { format: '?' }, records, { start: span.start, end: span.end, onSeek: t => { scrub.set(t); }, order, erased });
            const t0 = playhead?.keep ?? (Number.isFinite(ctx.state?.t) ? ctx.state.t : span.end);
            // The state at the playhead, in the facts (a conversation has none).
            const stateBox = compact || view.view === 'messages' || view.view === 'actions' ? null : h('div', { class: 'sv-facts-state' });
            const scrub = linkedScrubber(ctx, { id: `stream:${ctx.path}`, label: `${meta?.unit ?? ''} ${meta?.channel ?? 'stream'}`.trim(), start: span.start, end: span.end, t0, apply: t => { view.setTime(t); stateBox?.replaceChildren(statePanel(records, t, span.start)); }, extra: [h('span', { class: 'ed-ro' }, l10n('workbench.ui.length-records', '{length} records', { length: records.length }))] });
            drawn.push(scrub.dispose);
            playhead = { scrub, end: span.end, keep: null };
            out.push(scrub.el, view.el, status);
            fx.push(stateBox, h('details', { class: 'sv-all' }, h('summary', {}, l10n('workbench.ui.all-records', 'All records')), (() => { const tb = recordTable(records), many = writersOf(order); return table(many ? ['writer', ...tb.columns] : tb.columns, (many ? tb.rows.map((r, i) => [order[i]?.replica ?? '', ...r]) : tb.rows).slice(-ROW_LIMIT)); })()));
            show(out, fx);
        }
    }
};
