/**
 * An audio file (.wav, .mp3, .ogg, .m4a, .flac) as a DAW shows a region: its waveform, a channel per lane, over a time
 * ruler. A click puts the playhead there, a drag selects a range, Space plays (the selection when there is one), L loops
 * it; Ctrl+wheel and + − zoom, the wheel pans. The foot says where the playhead is, the selection, the zoom and what the
 * file is (rate, bits, channels, size). The file stays itself: nothing here writes it.
 *
 * A file the source answers by address (`file.href`, a large file or a share link) is never read whole: the player
 * streams it, and a PCM WAV's peaks are read in ranges, a chunk at a time, keeping only one min/max per BUCKET frames
 * (and, when zoomed in closer than that, the frames on screen).
 */
import { h, button, notice } from '../dom.js';
import { kb } from './chrome.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';

export const AUDIO_MIME = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac' };
/** Frames per peak bucket: what is kept of a file; closer zoom reads the frames themselves. */
export const BUCKET = 256;
/** Bytes per ranged read of a streamed WAV. */
const CHUNK = 4 * 1024 * 1024;
/** A compressed file is decoded only whole, and only this large (the source's own viewer limit). */
export const DECODE_LIMIT = 32 * 1024 * 1024;
/** Frames read for the closest zoom of a streamed file (the window on screen, and a margin). */
const DETAIL_FRAMES = 1 << 20;

const clock = s => {
    if (!Number.isFinite(s)) return '–';
    const m = Math.floor(s / 60), sec = s - m * 60;
    return `${m}:${sec.toFixed(2).padStart(5, '0')}`;
};

const tag = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

/**
 * Where a RIFF/WAVE file keeps its samples, from its first bytes: { encoding ('int' | 'float'), channels, rate, bits,
 * dataOffset, dataBytes }, or null. `size` is the whole file's length (a streamed header is only its first bytes).
 */
export function wavLayout(bytes, size = bytes.byteLength) {
    const v = new DataView(bytes);
    if (bytes.byteLength < 12 || tag(v, 0) !== 'RIFF' || tag(v, 8) !== 'WAVE') return null;
    let fmt = null;
    for (let o = 12; o + 8 <= bytes.byteLength;) {
        const id = tag(v, o), chunk = v.getUint32(o + 4, true);
        if (id === 'fmt ' && o + 24 <= bytes.byteLength) {
            let code = v.getUint16(o + 8, true);
            // WAVE_FORMAT_EXTENSIBLE names its real format in the first two bytes of its sub-format GUID.
            if (code === 0xfffe && o + 34 <= bytes.byteLength) code = v.getUint16(o + 32, true);
            fmt = { code, channels: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
        }
        if (id === 'data' && fmt) {
            const encoding = fmt.code === 1 && [8, 16, 24, 32].includes(fmt.bits) ? 'int' : fmt.code === 3 && fmt.bits === 32 ? 'float' : null;
            // A recorder that never closed its file leaves the data size at 0 or past the end: the data runs to the end.
            const dataOffset = o + 8, dataBytes = chunk && dataOffset + chunk <= size ? chunk : size - dataOffset;
            return { encoding, channels: fmt.channels, rate: fmt.rate, bits: fmt.bits, dataOffset, dataBytes };
        }
        o += 8 + chunk + (chunk & 1);
    }
    return fmt ? { encoding: null, channels: fmt.channels, rate: fmt.rate, bits: fmt.bits, dataOffset: null, dataBytes: 0 } : null;
}

/** Rate, bits and channels from a RIFF/WAVE header's fmt chunk, or null. */
export function wavFormat(bytes) {
    const l = wavLayout(bytes);
    return l && { channels: l.channels, rate: l.rate, bits: l.bits };
}

/** One sample of interleaved PCM as -1..1: what each encoding reads as. */
function sampleReader(layout) {
    const { bits, encoding } = layout;
    if (encoding === 'float') return (v, o) => v.getFloat32(o, true);
    if (bits === 8) return (v, o) => (v.getUint8(o) - 128) / 128;
    if (bits === 16) return (v, o) => v.getInt16(o, true) / 32768;
    if (bits === 24) return (v, o) => ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16))) / 8388608;
    return (v, o) => v.getInt32(o, true) / 2147483648;
}

/** The frames of interleaved PCM `bytes` (whole frames, from the data's start or a frame boundary), one array per channel. */
export function pcmFrames(bytes, layout) {
    const v = new DataView(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength);
    const width = layout.bits / 8, frame = width * layout.channels, n = Math.floor(v.byteLength / frame), read = sampleReader(layout);
    const out = Array.from({ length: layout.channels }, () => new Float32Array(n));
    for (let f = 0; f < n; f++)
        for (let c = 0; c < layout.channels; c++) out[c][f] = read(v, f * frame + c * width);
    return out;
}

/**
 * Peak buckets (min and max of each BUCKET frames, per channel) of a file's frames, filled a part at a time: `add` takes
 * the frames from `first` on (a multiple of BUCKET), so a file is read in chunks and only the buckets are kept.
 */
export function peakBuckets(channels, frames) {
    const n = Math.ceil(frames / BUCKET);
    const lo = Array.from({ length: channels }, () => new Float32Array(n)), hi = Array.from({ length: channels }, () => new Float32Array(n));
    return {
        lo, hi, frames, filled: 0,
        add(data, first) {
            for (let c = 0; c < channels; c++) {
                const s = data[c], l = lo[c], u = hi[c];
                for (let i = 0; i < s.length; i += BUCKET) {
                    let a = 0, b = 0;
                    for (let k = i, end = Math.min(s.length, i + BUCKET); k < end; k++) {
                        const x = s[k];
                        if (x < a) a = x;
                        if (x > b) b = x;
                    }
                    const at = (first + i) / BUCKET;
                    l[at] = a;
                    u[at] = b;
                }
            }
            this.filled = Math.max(this.filled, first + data[0].length);
        },
    };
}

/** A tick step in seconds that keeps ruler labels about 80 px apart. */
const tickStep = (span, width) => [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find(s => (s / span) * width >= 80) ?? 600;
const tickLabel = (s, step) => step < 0.01 ? clock(s).replace(/(\.\d\d)$/, `$1${String(Math.round((s * 1000) % 10))}`) : clock(s).replace(/\.00$/, '');

const ZOOM_MAX_FRAMES_PER_PX = 0.05; // the closest zoom: 20 px a frame

export function mountAudio(container, file, ctx) {
    const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
    const whole = !!file.bytes?.byteLength;
    const url = whole ? URL.createObjectURL(new Blob([file.bytes], { type: AUDIO_MIME[ext] ?? file.mime ?? '' })) : file.href;
    const el = h('audio', { src: url, preload: 'auto' });
    const canvas = h('canvas', { class: 'ea-canvas', 'aria-hidden': 'true' });
    const stage = h('div', { class: 'ea-stage', tabindex: '0', role: 'slider', 'aria-label': l10n('workbench.ui.playhead', 'Playhead'), 'aria-valuemin': '0' }, canvas);
    const notes = h('div', { class: 'ed-notes' });
    const play = button('', () => toggle(), { class: 'ea-play', title: l10n('workbench.ui.play-space', 'Play (Space)'), 'aria-label': l10n('workbench.ui.play', 'Play') });
    const time = h('span', { class: 'ea-time' }, '0:00.00');
    const hint = h('span', { class: 'ea-hint' });
    const selFacts = h('span', { class: 'ea-sel', hidden: true });
    const loopBtn = button('', () => setLoop(!loop), { class: 'ea-loop', hidden: true, title: l10n('workbench.ui.loop-the-selection-l', 'Loop the selection (L)'), 'aria-label': l10n('workbench.ui.loop-the-selection', 'Loop the selection'), 'aria-pressed': 'false' });
    loopBtn.append(icon('loop', 13));
    const zoomBtn = button('100%', () => fit(), { class: 'ea-zoom', title: l10n('workbench.ui.zoom-ctrl-wheel-click-to-fit', 'Zoom (Ctrl+wheel, + and −); click to fit'), 'aria-label': l10n('workbench.ui.zoom', 'Zoom') });
    const facts = h('span', { class: 'ea-facts' });
    const size = whole ? file.bytes.byteLength : file.size ?? null;
    const download = whole ? button(l10n('workbench.ui.download', 'Download'), () => ctx.download())
        : file.href ? h('a', { class: 'button', href: file.href, download: file.name }, l10n('workbench.ui.download', 'Download')) : null;
    container.append(h('div', { class: 'ed ea' }, notes, stage, h('div', { class: 'ed-status ea-foot' }, play, time, hint, h('span', { class: 'ed-grow' }), selFacts, loopBtn, zoomBtn, facts, download)));

    /** What draws: { channels, rate, frames, buckets, detail(c) → { first, data } | null }. */
    let wave = null, detail = null, detailWant = null, raf = 0, gone = false;
    let format = ext === '.wav' && whole ? wavFormat(file.bytes) : null;
    /** The view: its first second and how many seconds it shows (0: the whole file). */
    let viewStart = 0, viewSpan = 0;
    /** The selection in seconds ({ a, b }, a < b) or null, and whether playback loops in it. */
    let sel = null, loop = false;
    const showFacts = () => {
        const rate = format?.rate ?? wave?.rate, channels = format?.channels ?? wave?.channels;
        facts.textContent = [
            rate ? l10n('workbench.ui.value-khz', '{value} kHz', { value: +(rate / 1000).toFixed(1) }) : null,
            format?.bits ? l10n('workbench.ui.bits-bit', '{bits}-bit', { bits: format.bits }) : null,
            channels ? (channels === 1 ? l10n('workbench.ui.mono', 'Mono') : channels === 2 ? l10n('workbench.ui.stereo', 'Stereo') : l10n('workbench.ui.count-channels', '{count} channels', { count: channels })) : null,
            size !== null ? kb(size) : null,
        ].filter(Boolean).join(' · ');
    };
    const showHint = () => {
        const part = (keys, text) => [h('b', {}, keys), ' ', text];
        const sep = () => h('i', {}, ' | ');
        hint.replaceChildren(...(sel
            ? [...part(l10n('workbench.ui.space', 'Space'), l10n('workbench.ui.play-the-selection', 'Play the selection')), sep(), ...part('L', l10n('workbench.ui.loop', 'Loop')), sep(), ...part(l10n('workbench.ui.esc', 'Esc'), l10n('workbench.ui.clear', 'Clear'))]
            : [...part(l10n('workbench.ui.click', 'Click'), l10n('workbench.ui.move-the-playhead', 'Move the playhead')), sep(), ...part(l10n('workbench.ui.drag', 'Drag'), l10n('workbench.ui.select', 'Select')), sep(), ...part(l10n('workbench.ui.ctrl-wheel', 'Ctrl+wheel'), l10n('workbench.ui.zoom', 'Zoom'))]));
    };
    showFacts();
    showHint();

    const duration = () => wave ? wave.frames / wave.rate : (Number.isFinite(el.duration) ? el.duration : 0);
    const span = () => viewSpan || duration();
    const clampView = () => {
        const d = duration();
        if (!d) return;
        const min = Math.max(1e-4, (stage.clientWidth || 1) * ZOOM_MAX_FRAMES_PER_PX / (wave?.rate ?? 44100));
        if (viewSpan && viewSpan >= d) viewSpan = 0;
        if (viewSpan) viewSpan = Math.max(min, viewSpan);
        viewStart = viewSpan ? Math.max(0, Math.min(d - viewSpan, viewStart)) : 0;
    };
    const showZoom = () => { zoomBtn.textContent = `${Math.round((duration() && span() ? duration() / span() : 1) * 100)}%`; };
    /** Zoom by `factor` (> 1 closer) around the second `at` (the pointer's, or the view's middle). */
    const zoomBy = (factor, at = viewStart + span() / 2) => {
        const d = duration();
        if (!d) return;
        const s = span(), next = s / factor, frac = (at - viewStart) / s;
        viewSpan = next;
        viewStart = at - frac * next;
        clampView();
        draw();
    };
    const fit = () => { viewSpan = 0; viewStart = 0; draw(); };
    const secondAt = clientX => {
        const r = stage.getBoundingClientRect();
        return Math.max(0, Math.min(duration(), viewStart + ((clientX - r.left) / r.width) * span()));
    };

    /** A streamed file's frames on screen, when the view is closer than its buckets (read once per view). */
    const wantDetail = (first, last) => {
        if (!wave?.read || last - first > DETAIL_FRAMES / 2) return;
        if (detail && first >= detail.first && last <= detail.first + detail.data[0].length) return;
        const from = Math.max(0, Math.floor((first + last) / 2 - DETAIL_FRAMES / 2)), to = Math.min(wave.frames, from + DETAIL_FRAMES);
        const key = `${from}:${to}`;
        if (detailWant === key) return;
        detailWant = key;
        wave.read(from, to).then(data => { if (!gone && detailWant === key) { detail = { first: from, data }; draw(); } }, () => { });
    };

    /** Each pixel column's min and max over the view: from the frames when close, else from the buckets. */
    const columns = (c, cols, first, perCol) => {
        const out = new Float32Array(cols * 2);
        const frames = wave.whole?.[c] ?? (detail && first >= detail.first && first + perCol * cols <= detail.first + detail.data[c].length ? detail.data[c] : null);
        const base = wave.whole ? 0 : detail?.first ?? 0;
        if (perCol < BUCKET && frames) {
            for (let i = 0; i < cols; i++) {
                let lo = 0, hi = 0;
                const a = Math.floor(first + i * perCol) - base, b = Math.max(a + 1, Math.floor(first + (i + 1) * perCol) - base);
                for (let k = Math.max(0, a); k < Math.min(frames.length, b); k++) {
                    const x = frames[k];
                    if (x < lo) lo = x;
                    if (x > hi) hi = x;
                }
                // A frame wider than a column: the trace from the frame before to this one, not a sliver around zero.
                if (b - a === 1 && frames[a] !== undefined) {
                    const prev = frames[a - 1] ?? frames[a];
                    lo = Math.min(prev, frames[a]);
                    hi = Math.max(prev, frames[a]);
                }
                out[i * 2] = lo;
                out[i * 2 + 1] = hi;
            }
            return out;
        }
        const { lo: L, hi: H } = wave.buckets;
        for (let i = 0; i < cols; i++) {
            let lo = 0, hi = 0;
            const a = Math.floor((first + i * perCol) / BUCKET), b = Math.max(a + 1, Math.ceil((first + (i + 1) * perCol) / BUCKET));
            for (let k = Math.max(0, a); k < Math.min(L[c].length, b); k++) {
                if (L[c][k] < lo) lo = L[c][k];
                if (H[c][k] > hi) hi = H[c][k];
            }
            out[i * 2] = lo;
            out[i * 2 + 1] = hi;
        }
        return out;
    };

    const draw = () => {
        const w = stage.clientWidth, hgt = stage.clientHeight, dpr = devicePixelRatio || 1;
        if (!w || !hgt) return;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(hgt * dpr);
        }
        clampView();
        showZoom();
        const g = canvas.getContext('2d'), css = getComputedStyle(stage);
        const color = (name, a = 1) => `hsl(${css.getPropertyValue(name).trim()} / ${a})`;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, hgt);
        const d = duration(), s = span(), x = t => ((t - viewStart) / s) * w, ruler = 20;
        // The selection, under everything.
        if (sel && d) {
            g.fillStyle = color('--brand', 0.14);
            g.fillRect(x(sel.a), 0, Math.max(1, x(sel.b) - x(sel.a)), hgt);
            g.fillStyle = color('--brand', 0.6);
            g.fillRect(Math.round(x(sel.a)), 0, 1, hgt);
            g.fillRect(Math.round(x(sel.b)), 0, 1, hgt);
        }
        // The ruler: a tick and its time every step.
        g.fillStyle = color('--bg-1');
        g.fillRect(0, 0, w, ruler);
        g.fillStyle = color('--border-1');
        g.fillRect(0, ruler - 1, w, 1);
        if (d) {
            const step = tickStep(s, w);
            g.font = `10px ${css.getPropertyValue('--font-mono')}`;
            for (let t = Math.ceil(viewStart / step) * step; t <= viewStart + s + 1e-9; t += step) {
                const px = Math.round(x(t)) + 0.5;
                g.fillStyle = color('--border-2');
                g.fillRect(px, ruler - 6, 1, 6);
                g.fillStyle = color('--text-3');
                g.fillText(tickLabel(t, step), px + 3, 12);
            }
        }
        // Each channel in its lane, the part already played in the accent.
        const lanes = wave?.channels ?? 0, lane = (hgt - ruler) / Math.max(1, lanes), at = x(el.currentTime);
        if (wave && d) {
            const cols = Math.round(w * dpr), first = viewStart * wave.rate, perCol = (s * wave.rate) / cols;
            if (perCol < BUCKET) wantDetail(Math.floor(first), Math.ceil(first + perCol * cols));
            for (let c = 0; c < lanes; c++) {
                const p = columns(c, cols, first, perCol);
                const mid = ruler + lane * c + lane / 2, amp = lane / 2 - 4;
                g.fillStyle = color('--border-1');
                g.fillRect(0, Math.round(mid), w, 1);
                if (c) g.fillRect(0, Math.round(ruler + lane * c), w, 1);
                const ready = wave.buckets.filled / wave.rate;
                for (let i = 0; i < cols; i++) {
                    const px = i / dpr, t = viewStart + (i / cols) * s;
                    if (t > ready && !wave.whole) break;
                    g.fillStyle = px < at ? color('--brand') : color('--text-2');
                    const y0 = mid - p[i * 2 + 1] * amp, y1 = mid - p[i * 2] * amp;
                    g.fillRect(px, y0, 1 / dpr, Math.max(1 / dpr, y1 - y0));
                }
            }
        }
        g.fillStyle = color('--brand');
        g.fillRect(Math.round(at), 0, 1, hgt);
        time.textContent = `${clock(el.currentTime)} / ${clock(d)}`;
        stage.setAttribute('aria-valuemax', String(d));
        stage.setAttribute('aria-valuenow', String(el.currentTime));
        stage.setAttribute('aria-valuetext', clock(el.currentTime));
        stage.dataset.view = `${viewStart.toFixed(4)}:${s.toFixed(4)}`;
    };

    const showSelection = () => {
        selFacts.hidden = loopBtn.hidden = !sel;
        if (sel) selFacts.textContent = `${clock(sel.a)} – ${clock(sel.b)} · ${clock(sel.b - sel.a)}`;
        stage.dataset.selection = sel ? `${sel.a.toFixed(4)}:${sel.b.toFixed(4)}` : '';
        showHint();
        draw();
    };
    const setLoop = on => {
        loop = !!on && !!sel;
        loopBtn.setAttribute('aria-pressed', String(loop));
        stage.dataset.loop = String(loop);
    };
    const clearSelection = () => { sel = null; setLoop(false); showSelection(); };

    /** Playback keeps to the selection: it loops there, or stops at its end. */
    const keepInSelection = () => {
        if (!sel || el.paused) return;
        if (el.currentTime >= sel.b - 0.005 || el.currentTime < sel.a - 0.05) {
            if (loop) el.currentTime = sel.a;
            else { el.pause(); el.currentTime = sel.b; }
        }
    };
    /** While playing, the view follows the playhead a page at a time. */
    const follow = () => {
        if (!viewSpan) return;
        const t = el.currentTime;
        if (t < viewStart || t > viewStart + viewSpan) viewStart = t;
    };
    const tick = () => {
        keepInSelection();
        follow();
        draw();
        if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const showPlay = () => {
        play.replaceChildren(icon(el.paused ? 'play' : 'pause', 13));
        play.setAttribute('aria-label', el.paused ? l10n('workbench.ui.play', 'Play') : l10n('workbench.ui.pause', 'Pause'));
        play.setAttribute('aria-pressed', String(!el.paused));
    };
    const toggle = () => {
        if (!el.paused) return el.pause();
        if (sel && (el.currentTime < sel.a || el.currentTime >= sel.b - 0.005)) el.currentTime = sel.a;
        void el.play().catch(() => { });
    };
    el.addEventListener('play', () => { showPlay(); cancelAnimationFrame(raf); tick(); });
    el.addEventListener('pause', () => { showPlay(); draw(); ctx.onState({ t: el.currentTime }); });
    el.addEventListener('ended', () => { showPlay(); draw(); });
    el.addEventListener('timeupdate', keepInSelection);
    el.addEventListener('loadedmetadata', () => {
        if (ctx.state?.t && ctx.state.t < el.duration) el.currentTime = ctx.state.t;
        draw();
    });
    el.addEventListener('seeked', draw);
    showPlay();

    // A click places the playhead; a drag selects the range it crosses.
    let press = null;
    stage.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        stage.focus();
        stage.setPointerCapture(e.pointerId);
        press = { x: e.clientX, t: secondAt(e.clientX), dragging: false };
    });
    stage.addEventListener('pointermove', e => {
        if (!press || !stage.hasPointerCapture(e.pointerId)) return;
        if (!press.dragging && Math.abs(e.clientX - press.x) < 3) return;
        press.dragging = true;
        const t = secondAt(e.clientX);
        sel = { a: Math.min(press.t, t), b: Math.max(press.t, t) };
        showSelection();
    });
    stage.addEventListener('pointerup', e => {
        if (!press) return;
        const { dragging, t } = press;
        press = null;
        if (dragging) {
            if (sel && sel.b - sel.a < 1e-3) clearSelection();
            else if (sel && (el.currentTime < sel.a || el.currentTime > sel.b)) el.currentTime = sel.a;
            return;
        }
        if (sel && (t < sel.a || t > sel.b)) clearSelection();
        el.currentTime = t;
        draw();
    });
    stage.addEventListener('wheel', e => {
        const d = duration();
        if (!d) return;
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            zoomBy(Math.exp(-e.deltaY * 0.002), secondAt(e.clientX));
        } else if (viewSpan) {
            e.preventDefault();
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            viewStart += (delta / (stage.clientWidth || 1)) * viewSpan;
            draw();
        }
    }, { passive: false });
    stage.addEventListener('keydown', e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key;
        if (k === ' ') { e.preventDefault(); toggle(); }
        else if (k === 'Home') { e.preventDefault(); el.currentTime = sel ? sel.a : 0; }
        else if (k === 'End') { e.preventDefault(); el.currentTime = sel ? sel.b : duration(); }
        else if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); el.currentTime = Math.max(0, Math.min(duration(), el.currentTime + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 5 : 1))); }
        else if (k === '+' || k === '=') { e.preventDefault(); zoomBy(2); }
        else if (k === '-' || k === '_') { e.preventDefault(); zoomBy(0.5); }
        else if (k === '0') { e.preventDefault(); fit(); }
        else if ((k === 'l' || k === 'L') && sel) { e.preventDefault(); setLoop(!loop); }
        else if (k === 'Escape' && sel) { e.preventDefault(); clearSelection(); }
    });
    if (ctx.focused) stage.focus({ preventScroll: true });
    const resize = new ResizeObserver(() => draw());
    resize.observe(stage);

    const undecodable = () => {
        if (!gone) notes.replaceChildren(notice(l10n('workbench.ui.this-browser-cannot-decode-value-value2', 'This browser cannot decode {value}{value2}.', { value: ext || 'this file', value2: '' }), 'warn'));
    };
    /** The whole file in memory: decode it once; playback stays with the media element. */
    const decode = bytes => {
        const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
        if (!Offline) return;
        new Offline(1, 1, 44100).decodeAudioData(bytes.slice(0)).then(b => {
            if (gone) return;
            const whole = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
            const buckets = peakBuckets(b.numberOfChannels, b.length);
            buckets.add(whole, 0);
            wave = { channels: b.numberOfChannels, rate: b.sampleRate, frames: b.length, buckets, whole };
            showFacts();
            draw();
        }, undecodable);
    };
    const range = async (from, to) => {
        const r = await fetch(file.href, { headers: { range: `bytes=${from}-${to - 1}` } });
        if (r.status !== 206 && r.status !== 200) throw Error(`HTTP ${r.status}`); // i18n-ignore: caught; the view says it cannot decode
        const b = await r.arrayBuffer();
        // A server that ignores the range answers the whole file: take the part asked for.
        return r.status === 200 ? b.slice(from, to) : b;
    };
    /** A PCM WAV by address: its header, then its frames a chunk at a time into buckets (drawn as they arrive). */
    const stream = async () => {
        const head = await range(0, 64 * 1024);
        const layout = wavLayout(head, size ?? head.byteLength);
        if (!layout?.encoding || layout.dataOffset === null) return false;
        format = { rate: layout.rate, bits: layout.bits, channels: layout.channels };
        const frame = (layout.bits / 8) * layout.channels, frames = Math.floor(layout.dataBytes / frame);
        const buckets = peakBuckets(layout.channels, frames);
        const read = async (from, to) => pcmFrames(new Uint8Array(await range(layout.dataOffset + from * frame, layout.dataOffset + to * frame)), layout);
        wave = { channels: layout.channels, rate: layout.rate, frames, buckets, read };
        showFacts();
        draw();
        const step = Math.max(BUCKET, Math.floor(CHUNK / frame / BUCKET) * BUCKET);
        for (let f = 0; f < frames && !gone; f += step) {
            buckets.add(await read(f, Math.min(frames, f + step)), f);
            draw();
        }
        stage.dataset.peaks = 'done';
        return true;
    };
    if (whole) decode(file.bytes);
    else if (file.href) {
        (ext === '.wav' ? stream() : Promise.resolve(false)).then(async streamed => {
            if (streamed || gone) return;
            // A compressed file has no frames to read in parts: the browser decodes it only whole.
            if (size !== null && size <= DECODE_LIMIT) decode(await range(0, size));
            else notes.replaceChildren(notice(l10n('workbench.ui.no-waveform-for-a-compressed-file-this-large', 'No waveform: the browser decodes a compressed file only whole, and this one is too large. It plays.'), 'muted'));
        }).catch(undecodable);
    }
    return () => { gone = true; cancelAnimationFrame(raf); resize.disconnect(); el.pause(); el.removeAttribute('src'); el.load(); if (whole) URL.revokeObjectURL(url); };
}
