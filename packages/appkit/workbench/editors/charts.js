/**
 * Plain inline-SVG charts for stream viewers: time series on a shared clock, status bands, markers and a cursor.
 * The plot area stretches (preserveAspectRatio none, non-scaling strokes). Every label is HTML, so it never distorts.
 * No dependencies. Every chart tells series apart by texture, not colour (`seriesStyle`: the accent, then ink with a
 * dash or a hatch; a target is its series' line, thinner and faint). Every chart with series is readable without its
 * picture (`readable`).
 */
import { h } from '../dom.js';
import { offset } from '../../../domain/world/streamview.js';
import { l10n } from '../i18n.js';
import { DASHES } from '../picture.js';
const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...children) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs))
        if (v !== undefined && v !== null)
            n.setAttribute(k, String(v));
    for (const c of children.flat())
        if (c)
            n.append(c);
    return n;
}
/** The shell's one accent and its ink (style.css `--brand`, `--text-2`): a chart tells series apart by texture, not by more colours. */
const ACCENT = 'hsl(var(--brand))', INK = 'hsl(var(--text-2))';
/**
 * Series textures in a 6-unit tile. Series 0 is solid accent; each other series is ink with a hatch (a fill: bars,
 * keys) and the matching dash (a line). Eight textures; a ninth series repeats the first.
 */
const HATCHES = [null, 'M-1 1L1-1M0 6L6 0M5 7L7 5', 'M0 3H6', 'M-1 5L1 7M0 0L6 6M5-1L7 1', 'dots', 'M3 0V6', 'M-1 1L1-1M0 6L6 0M5 7L7 5M-1 5L1 7M0 0L6 6M5-1L7 1', 'M0 3H6M3 0V6'];
/** Series `i`'s ink (accent for series 0), its dash for a line and its texture index (0: solid). */
export function seriesStyle(i) {
    const k = i % HATCHES.length;
    return { ink: k ? INK : ACCENT, dash: DASHES[k], hatch: k };
}
let patterns = 0;
/** Series `i`'s fill: `{ def, fill }`, where `def` is the <pattern> to put in the drawing's <defs> (none for series 0). */
export function hatch(i) {
    const { ink, hatch: k } = seriesStyle(i);
    if (!k)
        return { def: null, fill: ink };
    const id = `ch-hatch-${++patterns}`;
    const mark = HATCHES[k] === 'dots' ? svg('circle', { cx: 3, cy: 3, r: 1.2, style: `fill:${ink}` }) : svg('path', { d: HATCHES[k], style: `fill:none;stroke:${ink};stroke-width:1.2` });
    return { def: svg('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse' }, svg('rect', { width: 6, height: 6, style: `fill:${ink};fill-opacity:.12` }), mark), fill: `url(#${id})` };
}
/**
 * A small drawing of series `i` for HTML: its line with its dash (`line: true`, a legend key) or its fill (a key, a
 * bar). `width`/`height` may be '100%' to fill a box; the tile stays in pixels, so a hatch never stretches.
 */
export function swatch(i, { line = false, width = 14, height = line ? 6 : 8, faint = false } = {}) {
    const { ink, dash } = seriesStyle(i);
    if (line)
        return svg('svg', { class: 'ch-swatch', width, height, 'aria-hidden': 'true' }, svg('line', { x1: 0, x2: width, y1: height / 2, y2: height / 2, style: `stroke:${ink};stroke-width:${faint ? 1.2 : 2}${faint ? ';stroke-opacity:.55' : ''}${dash ? `;stroke-dasharray:${dash.split(' ').map(n => n / 2).join(' ')}` : ''}` }));
    const { def, fill } = hatch(i);
    return svg('svg', { class: 'ch-swatch', width, height, 'aria-hidden': 'true' }, def ? svg('defs', {}, def) : null, svg('rect', { width: '100%', height: '100%', style: `fill:${fill}` }));
}
let tables = 0;
/**
 * The chart in words, for a person who does not see it (docs/regions.md § charts). A visually hidden table beside the
 * plot (caption, a header row, one row per x) that the plot names with aria-describedby, and a cursor the keyboard
 * moves on the focused plot: ArrowLeft/ArrowRight one x, Home/End the ends, Escape clears it. Each move is said in a
 * live region: "x 3: loss 0.5, acc 0.9". A series with no point at an x has a gap there, never a zero.
 * series: [{ label, points: [[x, y]], fmt? }] (`fmt` formats that series' values, else `fmtY`). show(at, { key })
 * draws the cursor: at = { i, x, values } or null. Used by every chart with series: the chart view's lines, tiles,
 * parallel coordinates and scatter, a stream's time charts, and a market's price chart.
 * Returns { table (the hidden box that holds it), live, select(i, announce), nearest(x) }.
 */
export function readable(plot, { caption, xName, series, fmtX = String, fmtY = String, show }) {
    const xs = [...new Set(series.flatMap(s => s.points.map(p => p[0])))].sort((a, b) => a - b);
    const at = series.map(s => new Map(s.points.map(p => [p[0], p[1]])));
    const fmts = series.map(s => s.fmt ?? fmtY), cell = (v, k) => v === null || v === undefined ? '–' : fmts[k](v), id = `ch-table-${++tables}`;
    // A screen reader reads a table row by row: past 2,000 rows it holds every k-th x (the cursor still visits every one).
    const k = Math.ceil(xs.length / 2000), shown = k > 1 ? xs.filter((_, j) => j % k === 0 || j === xs.length - 1) : xs;
    const table = h('table', { id }, h('caption', {}, caption, k > 1 ? ` ${l10n('workbench.ui.one-row-in-k-of-n', '(one row in {k} of {n})', { k, n: xs.length })}` : null), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, xName), series.map(s => h('th', { scope: 'col' }, s.label)))), h('tbody', {}, shown.map(x => h('tr', {}, h('th', { scope: 'row' }, fmtX(x)), at.map((m, k) => h('td', {}, cell(m.get(x), k)))))));
    const live = h('div', { class: 'ch-sr', role: 'status', 'aria-live': 'polite' });
    plot.setAttribute('tabindex', '0');
    plot.setAttribute('aria-describedby', id);
    let cur = -1;
    const select = (i, announce = false) => {
        cur = i;
        if (i < 0) {
            show(null, { key: announce });
            if (announce)
                live.textContent = '';
            return;
        }
        const x = xs[i], values = at.map(m => m.get(x) ?? null);
        show({ i, x, values }, { key: announce });
        if (announce)
            live.textContent = l10n('workbench.ui.chart-cursor-at', '{name} {x}: {values}', { name: xName, x: fmtX(x), values: series.map((s, k) => `${s.label} ${values[k] === null ? l10n('workbench.ui.no-value', 'No value') : fmts[k](values[k])}`).join(', ') });
    };
    plot.addEventListener('keydown', e => {
        const last = xs.length - 1;
        const next = { ArrowRight: cur < 0 ? 0 : Math.min(last, cur + 1), ArrowLeft: cur < 0 ? last : Math.max(0, cur - 1), Home: 0, End: last, Escape: -1 }[e.key];
        if (next === undefined || !xs.length || e.ctrlKey || e.metaKey || e.altKey)
            return;
        e.preventDefault();
        e.stopPropagation();
        select(next, true);
    });
    const nearest = x => {
        let lo = 0, hi = xs.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            xs[mid] < x ? lo = mid : hi = mid;
        }
        return Math.abs(xs[hi] - x) < Math.abs(xs[lo] - x) ? hi : lo;
    };
    // A table grows to its content whatever its width says: the box around it is what hides it.
    return { table: h('div', { class: 'ch-sr' }, table), live, select, nearest };
}
export const TONES = { danger: 'hsl(var(--danger))', warn: 'hsl(var(--warn))', ok: 'hsl(var(--ok))', command: 'hsl(var(--text-3))' };
const BAND = { printing: 'hsl(var(--ok) / .22)', paused: 'hsl(var(--warn) / .25)', error: 'hsl(var(--danger) / .3)', alarm: 'hsl(var(--danger) / .3)', unknown: 'repeating', idle: 'hsl(var(--text-4) / .18)' };
const W = 1000;
const fmtN = v => Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 100) / 100);
/**
 * One chart. series: [{ label, points: [[ms, v]], of?, target?, step? }]: a series takes the texture of its place, or
 * of series `of` (a target beside its actual: the same line, thinner and faint). bands: [{ from, to, status }],
 * markers: [{ t, label, tone }], domain?: [min, max] (y). onSeek(ms) when the plot is clicked.
 * Returns { el, setCursor(ms) }.
 */
export function timeChart({ start, end, series = [], bands = [], markers = [], domain = null, height = 120, unit = '', title = '', onSeek = null }) {
    const span = Math.max(1, end - start), X = t => (t - start) / span * W;
    const vals = series.flatMap(s => s.points.map(p => p[1]));
    let [lo, hi] = domain ?? [Math.min(...vals), Math.max(...vals)];
    if (!Number.isFinite(lo) || !Number.isFinite(hi))
        [lo, hi] = [0, 1];
    if (lo === hi)
        [lo, hi] = [lo - 1, hi + 1];
    const pad = domain ? 0 : (hi - lo) * .08;
    lo -= pad;
    hi += pad;
    const Y = v => height - (v - lo) / (hi - lo) * height;
    const plot = svg('svg', { class: 'ch-plot', viewBox: `0 0 ${W} ${height}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': title || l10n('workbench.ui.chart', 'Chart'), style: `height:${height}px` });
    for (const b of bands) {
        const fill = BAND[b.status] ?? 'hsl(var(--brand) / .14)';
        plot.append(svg('rect', { x: X(b.from), y: 0, width: Math.max(1, X(b.to) - X(b.from)), height, fill: fill === 'repeating' ? 'url(#ch-unknown)' : fill }, svg('title', {}, b.status)));
    }
    if (bands.some(b => b.status === 'unknown'))
        plot.prepend(svg('defs', {}, svg('pattern', { id: 'ch-unknown', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, svg('rect', { width: 3, height: 8, fill: 'hsl(var(--text-4) / .35)' }))));
    if (lo < 0 && hi > 0)
        plot.append(svg('line', { x1: 0, x2: W, y1: Y(0), y2: Y(0), class: 'ch-zero' }));
    series.forEach((s, i) => {
        if (!s.points.length)
            return;
        const { ink, dash } = seriesStyle(s.of ?? i);
        let d = '';
        s.points.forEach(([t, v], j) => {
            const x = X(t).toFixed(2), y = Y(v).toFixed(2);
            if (!j)
                d += `M${x} ${y}`;
            else
                d += s.step ? `H${x}V${y}` : `L${x} ${y}`;
        });
        if (s.step && s.until)
            d += `H${X(s.until).toFixed(2)}`;
        plot.append(svg('path', { d, fill: 'none', style: `stroke:${ink}${dash ? `;stroke-dasharray:${dash}` : ''}${s.target ? ';stroke-opacity:.55' : ''}`, 'stroke-width': s.target ? 1.2 : 1.6, 'vector-effect': 'non-scaling-stroke' }, svg('title', {}, s.label)));
        if (s.points.length < 60 && !s.target)
            for (const [t, v] of s.points)
                plot.append(svg('rect', { x: X(t) - 1.5, y: Y(v) - 1.5, width: 3, height: 3, style: `fill:${ink}`, class: 'ch-dot' }));
    });
    for (const m of markers)
        plot.append(svg('line', { x1: X(m.t), x2: X(m.t), y1: 0, y2: height, stroke: TONES[m.tone] ?? TONES.command, 'stroke-width': m.tone === 'danger' ? 1.6 : 1, 'stroke-dasharray': m.tone === 'command' ? '2 3' : null, 'vector-effect': 'non-scaling-stroke' }, svg('title', {}, `${m.label} · ${offset(m.t, start)}`)));
    const cursor = svg('line', { x1: -10, x2: -10, y1: 0, y2: height, class: 'ch-cursor', 'vector-effect': 'non-scaling-stroke' });
    plot.append(cursor);
    const setCursor = t => { const x = Number.isFinite(t) ? X(t) : -10; cursor.setAttribute('x1', x); cursor.setAttribute('x2', x); };
    // The keyboard's cursor seeks as a click does, so every chart of the stream follows it.
    const words = series.some(s => s.points.length) ? readable(plot, { caption: title || l10n('workbench.ui.chart', 'Chart'), xName: l10n('workbench.ui.time', 'Time'), series, fmtX: t => offset(t, start), fmtY: v => [fmtN(v), unit].filter(Boolean).join(' '), show: (at, { key }) => { setCursor(at ? at.x : NaN); if (key && at && onSeek)
            onSeek(at.x); } }) : null;
    if (onSeek)
        plot.addEventListener('pointerdown', e => { const r = plot.getBoundingClientRect(); onSeek(start + (e.clientX - r.left) / r.width * span); });
    const legend = h('div', { class: 'ch-legend' }, title ? h('span', { class: 'ch-title' }, title) : null, series.map((s, i) => h('span', { class: 'ch-key' }, swatch(s.of ?? i, { line: true, faint: s.target }), s.label)), h('span', { class: 'ed-grow' }), h('span', { class: 'ch-range' }, [`${fmtN(lo + pad)} – ${fmtN(hi - pad)}`, unit].filter(Boolean).join(' ')));
    const el = h('div', { class: 'ch' }, legend, plot, h('div', { class: 'ch-axis' }, h('span', {}, offset(start, start)), h('span', {}, offset(start + span / 2, start)), h('span', {}, offset(end, start))), words?.table, words?.live);
    return { el, setCursor };
}
/** A status strip: phase bands only, labelled. */
export function bandStrip({ start, end, bands, onSeek = null }) {
    const c = timeChart({ start, end, bands, height: 18, domain: [0, 1], onSeek });
    c.el.classList.add('ch-strip');
    c.el.querySelector('.ch-legend').replaceChildren(h('span', { class: 'ch-title' }, l10n('workbench.ui.status', 'Status')), ...[...new Set(bands.map(b => b.status))].map(s => h('span', { class: 'ch-key' }, h('i', { class: `ch-band ch-band-${s.replace(/[^a-z]/g, '')}` }), s)));
    c.el.querySelector('.ch-axis').remove();
    return c;
}
