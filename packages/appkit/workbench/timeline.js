/**
 * The time bar.
 *
 * `timebar(clocks)` is the window's progress bar (docs/regions.md § the time bar): a slim row on top of the bottom pane that
 * shows the time of the most recently focused time-aware pane (clock.js). Play/pause, live, a scrubber that snaps to
 * the live end when near it, the playback rate, and what the bar moves: this pane, every pane of the tab, or every pane
 * on the same world. Pause holds what a pane shows; a physical world and its recording go on, a simulation pauses.
 * When a pane's sources are far apart, a picker shows one source's span alone (docs/regions.md § the time bar).
 * Which run a view shows is the run picker in its own toolbar (run-picker.js).
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { MAGNET_PX, TIME_SCOPES } from './clock.js';
import { l10n } from './i18n.js';

const clockText = ms => { const s = Math.max(0, Math.round(ms / 1000)), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };
const wall = ms => new Date(ms).toISOString().slice(11, 19);
const RATES = [0.25, 0.5, 1, 2, 4, 8];

/** The window's time bar over the panes' clocks (clock.js createClocks) → { el, dispose }. Built once and kept across shell renders, so a drag survives them. */
export function timebar(clock) {
    const play = button(icon('play'), () => clock.toggle(), { class: 'tb-play', 'aria-label': l10n('workbench.ui.play-or-pause-the-pane-s-time', 'Play or pause the focused pane\'s time') });
    // While the track shows one finished source's span, its end is the newest moment it has: the button goes there,
    // because the pane's own newest moment may be days away and out of the shown span.
    const live = button(l10n('workbench.ui.live', 'Live'), () => { const sp = view(); if (zoom !== null && sp && sp.end !== null) clock.scrub(sp.end, { magnetMs: 0 }); else clock.goLive(); }, { class: 'tb-live quiet', title: l10n('workbench.ui.jump-to-the-newest-moment', 'Jump to the newest moment') });
    const track = h('div', { class: 'tb-track', role: 'slider', 'aria-label': l10n('workbench.ui.pane-time', 'Pane time'), tabIndex: 0 }), lanes = h('div', { class: 'tb-lanes' }), flags = h('div', { class: 'tb-flags' }), fill = h('div', { class: 'tb-fill' }), handle = h('div', { class: 'tb-handle' }), tip = h('span', { class: 'tb-tip', hidden: true });
    track.append(lanes, fill, flags, handle, tip);
    const times = h('span', { class: 'tb-times selectable' }), note = h('span', { class: 'tb-note' });
    const rate = h('select', { class: 'tb-rate', 'aria-label': l10n('workbench.ui.playback-speed', 'Playback speed'), title: l10n('workbench.ui.playback-speed', 'Playback speed'), onChange: e => clock.setRate(Number(e.target.value)) }, RATES.map(r => h('option', { value: r, selected: r === 1 }, l10n('workbench.ui.r', '{r}×', { r }))));
    const scopeWords = { pane: l10n('workbench.ui.time-scope-pane', 'Pane'), tab: l10n('workbench.ui.time-scope-tab', 'Tab'), world: l10n('workbench.ui.time-scope-world', 'World') };
    const scope = h('select', { class: 'tb-scope', 'aria-label': l10n('workbench.ui.the-time-bar-affects', 'The time bar affects'), title: l10n('workbench.ui.what-the-time-bar-moves', 'What the time bar moves: the focused pane, every pane of this tab, or every pane on the same world'), onChange: e => clock.setScope(e.target.value) }, TIME_SCOPES.map(v => h('option', { value: v, selected: v === clock.scope() }, scopeWords[v])));
    const scopeBox = h('label', { class: 'tb-scope-box' }, h('span', { class: 'tb-scope-label' }, l10n('workbench.ui.affects', 'Affects')), scope);
    // A pane whose sources are days apart (two recordings of one case, a unit first run in March and again in May) makes
    // one long track with hairline lanes. The picker shows one source's span instead: the whole track is that span, so a
    // scrub inside it is exact. It appears only when a source is narrower than the union: else it would change nothing.
    const spanPick = h('select', { class: 'tb-span', 'aria-label': l10n('workbench.ui.which-span-the-time-bar-shows', 'Which span the time bar shows'), onChange: e => { zoom = e.target.value || null; lastKey = ''; lastMarks = ''; draw(); } });
    const spanBox = h('label', { class: 'tb-span-box' }, h('span', { class: 'tb-span-label' }, l10n('workbench.ui.show', 'Show')), spanPick);
    const el = h('div', { class: 'timebar', role: 'group', 'aria-label': l10n('workbench.ui.pane-time', 'Pane time'), hidden: true }, play, track, times, note, live, rate, scopeBox, spanBox);
    let dragging = false, lastKey = '', lastMarks = '', lastPlay = null, lastSpanKey = '', lastPane = null, zoom = null;
    /** The span the track shows: every source's union, or the one source the person picked (an open end takes the union's). */
    const view = () => {
        const all = clock.span();
        if (!all)
            return null;
        const src = zoom === null ? null : clock.sources().find(s => s.id === zoom && s.span);
        if (!src) {
            zoom = null;
            return all;
        }
        return { start: Math.min(src.span.start, src.span.end ?? all.end ?? src.span.start), end: src.span.end ?? all.end ?? null };
    };
    const put = (el, text) => { if (el.textContent !== text)
        el.textContent = text; };
    const tAt = (x, sp, now) => { const r = track.getBoundingClientRect(), end = sp.end ?? now; return sp.start + Math.max(0, Math.min(1, (x - r.left) / (r.width || 1))) * (end - sp.start); };
    const seek = (x, snap = true) => {
        const sp = view();
        if (!sp)
            return;
        const now = Date.now(), width = track.getBoundingClientRect().width || 1, end = sp.end ?? now;
        clock.scrub(tAt(x, sp, now), { magnetMs: snap ? (end - sp.start) * MAGNET_PX / width : 0 });
    };
    const showTip = x => {
        const sp = view();
        if (!sp)
            return void (tip.hidden = true);
        const r = track.getBoundingClientRect();
        if (!r.width)
            return;
        const frac = Math.max(0, Math.min(1, (x - r.left) / r.width));
        const end = sp.end ?? Date.now();
        const at = sp.start + frac * (end - sp.start);
        put(tip, clockText(at - sp.start));
        tip.style.left = `${frac * 100}%`;
        tip.hidden = false;
    };
    track.addEventListener('pointermove', e => { if (!dragging) showTip(e.clientX); });
    track.addEventListener('pointerleave', () => { if (!dragging) tip.hidden = true; });
    track.addEventListener('pointerdown', e => {
        if (!clock.span())
            return;
        dragging = true;
        el.classList.add('dragging');
        try {
            track.setPointerCapture(e.pointerId);
        }
        catch { /* a synthetic or released pointer: dragging still works while over the track */ }
        seek(e.clientX);
        showTip(e.clientX);
        const move = ev => { seek(ev.clientX); showTip(ev.clientX); }, up = () => { dragging = false; el.classList.remove('dragging'); tip.hidden = true; track.removeEventListener('pointermove', move); };
        track.addEventListener('pointermove', move);
        track.addEventListener('pointerup', up, { once: true });
        track.addEventListener('pointercancel', up, { once: true });
    });
    track.addEventListener('keydown', e => {
        const sp = view();
        if (!sp)
            return;
        const step = e.shiftKey ? 10000 : 1000;
        if (e.key === 'ArrowLeft')
            clock.scrub((clock.time() ?? sp.start) - step, { magnetMs: 0 });
        else if (e.key === 'ArrowRight')
            clock.scrub((clock.time() ?? sp.start) + step, { magnetMs: 500 });
        else if (e.key === 'Home')
            clock.scrub(sp.start);
        else if (e.key === 'End' && zoom !== null && sp.end !== null)
            clock.scrub(sp.end, { magnetMs: 0 });
        else if (e.key === 'End')
            clock.goLive();
        else if (e.key === ' ')
            clock.toggle();
        else
            return;
        e.preventDefault();
    });
    function draw() {
        // Another pane's time: its sources are its own, so a source picked there means nothing here.
        const pane = clock.barPane();
        if (pane !== lastPane) {
            lastPane = pane;
            zoom = null;
            lastSpanKey = '';
        }
        const union = clock.span();
        el.hidden = !union;
        if (!union) {
            spanBox.hidden = true;
            return;
        }
        const sp = view() ?? union;
        const now = Date.now(), mode = clock.mode(), t = clock.time(), end = sp.end ?? now, len = Math.max(1, end - sp.start), frac = Math.max(0, Math.min(1, (t - sp.start) / len));
        const paused = mode === 'paused', finished = sp.end !== null, srcs = clock.sources();
        // The picker: every source, when one of them is narrower than the union (else it could change nothing).
        const narrower = srcs.filter(s => s.span && (s.span.start > union.start || (s.span.end !== null && (union.end === null || s.span.end < union.end))));
        const spanKey = srcs.filter(s => s.span).map(s => `${s.id}:${s.label}:${s.span.start}:${s.span.end ?? 'o'}`).join('|') + `|${union.start}:${union.end ?? 'o'}`;
        if (spanKey !== lastSpanKey) {
            lastSpanKey = spanKey;
            spanPick.replaceChildren(h('option', { value: '' }, l10n('workbench.ui.every-source', 'Every source')), ...srcs.filter(s => s.span).map(s => h('option', { value: s.id }, s.label)));
            spanPick.value = zoom ?? '';
        }
        spanBox.hidden = !narrower.length;
        if (document.activeElement !== spanPick)
            spanPick.value = zoom ?? '';
        const showPlay = paused || mode === 'live' && finished;
        // Touch only what changed: replacing a button's children between press and release loses the click.
        if (showPlay !== lastPlay) {
            lastPlay = showPlay;
            play.replaceChildren(icon(showPlay ? 'play' : 'pause'));
        }
        play.title = showPlay ? l10n('workbench.ui.play-from-the-playhead', 'Play from the playhead') : srcs.some(s => s.kind === 'simulation') ? l10n('workbench.ui.pause-views-hold-simulations-pause', 'Pause: views hold, simulations pause') : l10n('workbench.ui.pause-views-hold-this-moment-a', 'Pause: views hold this moment (a real world and its recording go on)');
        put(live, finished ? 'end' : 'live');
        live.title = finished ? l10n('workbench.ui.jump-to-the-end', 'Jump to the end') : l10n('workbench.ui.jump-to-the-newest-moment', 'Jump to the newest moment');
        const atLive = mode === 'live' && !finished;
        live.classList.toggle('on', atLive);
        el.classList.toggle('at-live', atLive);
        el.dataset.mode = mode;
        if (document.activeElement !== rate)
            rate.value = String(clock.rate);
        if (document.activeElement !== scope)
            scope.value = clock.scope();
        // A playhead outside the shown span (another source's moment) reads at that span's edge, where the handle is.
        put(times, `${clockText(Math.max(sp.start, Math.min(end, t)) - sp.start)} / ${clockText(len)}`);
        times.title = `${new Date(t).toISOString()} (${wall(t)} UTC)`;
        put(note, paused ? 'paused' : mode === 'playing' ? 'replay' : finished ? l10n('workbench.ui.at-end', 'At end') : 'live');
        note.title = `${paused ? l10n('workbench.ui.paused-panes-hold-this-moment-a', 'Paused: panes hold this moment; a real world and its recording keep going') : mode === 'playing' ? l10n('workbench.ui.replaying-behind-live-drag-to-the', 'Replaying behind live: drag to the end to rejoin live') : finished ? l10n('workbench.ui.everything-open-is-finished-panes-show', 'Everything open is finished: panes show its end') : l10n('workbench.ui.live-panes-show-the-newest-moment', 'Live: panes show the newest moment')} · following: ${srcs.map(s => s.label).join(', ')}`;
        fill.style.width = handle.style.left = `${frac * 100}%`;
        track.setAttribute('aria-valuetext', `${times.textContent} ${note.textContent}`);
        // Each pane's span as a hairline lane under the track (at most six; the tooltip counts the rest).
        // While the track shows one source, the others keep their place in it, cut where they leave the shown span.
        const key = srcs.map(s => `${s.id}:${s.span?.start}:${s.span?.end ?? 'o'}`).join('|') + `|${sp.start}:${end}|${zoom ?? ''}`;
        if (key !== lastKey && !dragging) {
            lastKey = key;
            const shown = srcs.filter(s => s.span).map(s => { const a = (s.span.start - sp.start) / len, b = ((s.span.end ?? end) - sp.start) / len; return a >= 1 || b <= 0 ? null : { s, a: Math.max(0, a), b: Math.min(1, b) }; }).filter(Boolean).slice(0, 6);
            lanes.replaceChildren(...shown.map(({ s, a, b }, i) => h('div', { class: 'tb-lane' + (s.span.end === null ? ' open' : '') + (s.id === zoom ? ' zoom' : ''), title: s.label, style: { left: `${a * 100}%`, width: `${Math.max(0.5, b * 100 - a * 100)}%`, top: `${13 + i * 2}px` } })));
        }
        // The moments the pane's sources flag (a run's annotations): one flag each, coloured by its state.
        const marks = srcs.flatMap(s => s.marks ?? []).filter(m => Number.isFinite(m.t) && m.t >= sp.start && m.t <= end);
        const marksKey = marks.map(m => `${m.t}:${m.state}`).join('|') + `|${sp.start}:${end}`;
        if (marksKey !== lastMarks && !dragging) {
            lastMarks = marksKey;
            flags.replaceChildren(...marks.map(m => h('span', { class: `tb-flag s-${m.state ?? 'remark'}`, title: m.label ?? '', 'data-state': m.state ?? '', style: { left: `${(m.t - sp.start) / len * 100}%` } })));
        }
    }
    const off = clock.subscribe(draw);
    // While live the end moves without events: animate while visible, and tick so a background window advances.
    let raf = 0;
    const loop = () => { draw(); raf = requestAnimationFrame(loop); };
    loop();
    const tick = setInterval(draw, 500);
    return { el, dispose() { cancelAnimationFrame(raf); clearInterval(tick); off(); } };
}
