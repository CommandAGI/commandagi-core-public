/**
 * Chart viewer for a table of numbers: `.csv`, `.tsv`, `.jsonl`, `.ndjson` (a training run's metrics, a sweep's
 * results, a queue's latencies, a line's OEE), and a run's `frames` stream (`data.bin` beside its stream.json: a
 * simulation's state, entity by entity, forecast by forecast). One editor, six views of the same plain file — lines, tiles, bars, heat,
 * parallel coordinates, scatter — picked in its bar or by a dashboard's pane (`view: { mode, x, y, … }`,
 * docs/formats.md "chart view"). Read-only. It is never the default editor of anything (the table editor and the text
 * editor are), so a dashboard names it. The pure folds are in domain/world/charts.js. This file draws inline SVG at the
 * pane's real pixel size (a ResizeObserver redraws), with no library. A cell that is not a number is a gap, never a zero.
 *
 * view: { mode?: 'lines' | 'tiles' | 'bars' | 'heat' | 'parcoords' | 'scatter', x?, y?: [columns], color?, by?, label?,
 *         window?: last N rows, smooth?: moving-average points, log?: log y, lower?: lower is better (parcoords),
 *         title?, bar?: false hides the bar, unit?, y2?: [columns] against a right axis, range?: [lo, hi] the x range shown
 *         (a drag across the lines zooms; 'whole range' or a double click shows all),
 *         with?: [names] more files of the file's shape in its folder, read as one table with it,
 *         series?: { every?: 'day' | 'month', ratios? } a statistics values file as one row a period (charts.js seriesTable) }
 */
import { h, button, tool, notice, checkbox } from '../dom.js';
import { fileBar } from './chrome.js';
import { svg, seriesStyle, swatch, readable } from './charts.js';
import { attributionOfSeries } from '../../../domain/world/attribution.js';
import { readTable, readFrames, numericColumns, lines, tiles, bars, heat, parcoords, scatter, seriesTable, fmt, CHART_MODES, CHART_EXTENSIONS, defaultX } from '../../../domain/world/charts.js';
import { joinPath } from '../../../domain/world/drives.js';
import { followFile, concatBytes } from '../../../runtime/adapters/files.js';
import { l10n } from '../i18n.js';
import { palette, surface, drawLines as drawLinesPicture } from '../picture.js';

const decode = b => new TextDecoder().decode(b);
/** About `n` round tick values for an axis from lo to hi. */
/** The notices a table of statistics owes its publishers, each with a link to its terms (domain/world/attribution.js). */
function showAttribution(into, a) {
    for (const n of a?.notices ?? [])
        into.append(h('div', { class: 'cv-attribution', 'data-attribution': n.term }, n.attribution, ' ', h('a', { href: n.url, target: '_blank', rel: 'noopener noreferrer' }, l10n('workbench.ui.terms-of-use', 'Terms of use'))));
    for (const o of a?.owners ?? [])
        into.append(notice(l10n('workbench.ui.series-series-is-owned-by-owner', 'Series {series} is owned by {owner}; its use beyond personal use needs the owner\'s permission.', { series: o.series, owner: o.owner }), 'warn'));
}

export function ticks(lo, hi, n = 5) {
    if (!(hi > lo))
        return [lo];
    const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? mag * 10;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step)
        out.push(Math.round(v / step) * step);
    return out;
}
/** A header row and a box that fills the rest of the pane. The view measures the box to draw the plot at its real size. */
function plotIn(host, head) {
    const box = h('div', { class: 'cv-plot' });
    host.replaceChildren(head, box);
    return box;
}
const css = name => `hsl(var(--${name}))`;
const line = (x1, y1, x2, y2, cls, extra = {}) => svg('line', { x1, y1, x2, y2, class: cls, ...extra });
const text = (x, y, s, cls, extra = {}) => svg('text', { x, y, class: cls, ...extra }, String(s));

/**
 * Lines over a numeric x: axes, ticks, one polyline per series (the accent first, then ink with a dash each), a
 * second y axis on the right for the `y2` columns, a cursor reading every series at the pointer or the keyboard's x,
 * and the hidden table (charts.js `readable`). Dragging across the plot zooms to that x range (`onZoom`).
 */
function drawLines(host, model, view, { onZoom = null } = {}) {
    const { series } = model, xName = model.x ?? l10n('workbench.ui.chart-row', 'Row');
    if (!series.length)
        return void host.replaceChildren(notice(l10n('workbench.ui.no-numbers-to-draw-pick-a', 'No numbers to draw: pick a column with the columns menu.'), 'muted'));
    const cursor = line(-10, 8, -10, 8, 'cv-cursor'), readout = h('div', { class: 'cv-readout' });
    const legend = h('div', { class: 'cv-legend' }, series.map((s, i) => h('span', { class: 'cv-key', 'data-series': s.label, ...(s.axis === 2 ? { 'data-axis': 'right' } : {}) }, swatch(i, { line: true }), s.axis === 2 ? l10n('workbench.ui.chart-series-right-axis', '{label} (right axis)', { label: s.label }) : s.label, h('b', {}, fmt(s.points.at(-1)[1])))));
    const whole = view.range && onZoom ? button(l10n('workbench.ui.chart-whole-range', 'Whole range'), () => onZoom(undefined), { class: 'cv-whole', title: l10n('workbench.ui.chart-zoomed-to', 'Zoomed to {x} {lo} – {hi}', { x: xName, lo: fmt(Math.min(...view.range)), hi: fmt(Math.max(...view.range)) }) }) : null;
    // A redraw (the pane resized) keeps the keyboard and the cursor where they were.
    const focused = host.contains(document.activeElement) && document.activeElement.matches('.cv-svg');
    const box = plotIn(host, h('div', { class: 'cv-head' }, view.title ? h('span', { class: 'cv-title' }, view.title) : null, legend, whole, readout));
    const twoAxes = series.some(s => s.axis === 2);
    const W = Math.max(160, box.clientWidth), H = Math.max(90, box.clientHeight), m = { l: 46, r: twoAxes ? 46 : 10, t: 8, b: 20 };
    const xs = series.flatMap(s => s.points.map(p => p[0]));
    let x0 = Math.min(...xs), x1 = Math.max(...xs);
    if (view.range) {
        x0 = Math.max(x0, Math.min(...view.range));
        x1 = Math.min(x1, Math.max(...view.range));
    }
    if (!(x1 > x0))
        [x0, x1] = [x0 - 1, x0 + 1];
    /**
     * One y axis over its series' values. Log scale, chosen as ibm-2's chart does: only when every value is positive,
     * and automatically when they span more than two decades (`log` overrides).
     */
    const axis = values => {
        const positive = values.every(v => v > 0), log = positive && (view.log === true || (view.log === undefined && Math.max(...values) / Math.min(...values) > 100)), Y = v => log ? Math.log10(v) : v;
        let y0 = Math.min(...values.map(Y)), y1 = Math.max(...values.map(Y));
        if (y0 === y1)
            [y0, y1] = [y0 - 1, y1 + 1];
        const pad = (y1 - y0) * .06;
        y0 -= pad;
        y1 += pad;
        return { log, y0, y1, py: v => H - m.b - (Y(v) - y0) / (y1 - y0) * (H - m.t - m.b), at: t => H - m.b - (t - y0) / (y1 - y0) * (H - m.t - m.b) };
    };
    const inView = s => s.points.filter(p => p[0] >= x0 && p[0] <= x1).map(p => p[1]);
    const left = axis(series.filter(s => s.axis !== 2).flatMap(inView).concat(series.every(s => s.axis === 2) ? [0] : [])), right = twoAxes ? axis(series.filter(s => s.axis === 2).flatMap(inView)) : null;
    const px = v => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r);
    const el = svg('svg', { class: 'cv-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': view.title ?? l10n('workbench.ui.series-over-x', '{series} over {x}', { series: series.map(s => s.label).join(', '), x: xName }) });
    // On a log axis the ticks are whole decades (with 2 and 5 between when it spans fewer than three), never 316.2.
    const logTicks = ({ y0, y1 }) => { const out = [], mult = y1 - y0 < 3 ? [1, 2, 5] : [1]; for (let k = Math.floor(y0); k <= Math.ceil(y1); k++)
        for (const x of mult) {
            const t = Math.log10(x * 10 ** k);
            if (t >= y0 && t <= y1)
                out.push(t);
        } return out; };
    const yTicks = a => a.log ? logTicks(a) : ticks(a.y0, a.y1, Math.max(2, Math.floor(H / 34)));
    for (const t of yTicks(left))
        el.append(line(m.l, left.at(t), W - m.r, left.at(t), 'cv-grid'), text(m.l - 5, left.at(t) + 3, fmt(left.log ? Math.round(10 ** t * 1e6) / 1e6 : t), 'cv-tick', { 'text-anchor': 'end' }));
    for (const t of right ? yTicks(right) : [])
        // i18n-ignore: 'cv-tick cv-tick-right' is a class name, not words
        el.append(text(W - m.r + 5, right.at(t) + 3, fmt(right.log ? Math.round(10 ** t * 1e6) / 1e6 : t), 'cv-tick cv-tick-right', { 'text-anchor': 'start' }));
    for (const t of ticks(x0, x1, Math.max(2, Math.floor(W / 90))))
        el.append(line(px(t), m.t, px(t), H - m.b, 'cv-grid v'), text(px(t), H - m.b + 12, fmt(t), 'cv-tick', { 'text-anchor': 'middle' }));
    const clip = `cv-clip-${++clips}`;
    el.append(svg('clipPath', { id: clip }, svg('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H })));
    series.forEach((s, i) => { const { ink, dash } = seriesStyle(i), a = s.axis === 2 ? right : left; el.append(svg('path', { d: s.points.map((p, j) => `${j ? 'L' : 'M'}${px(p[0]).toFixed(1)} ${a.py(p[1]).toFixed(1)}`).join(''), fill: 'none', 'clip-path': `url(#${clip})`, style: `stroke:${ink}${dash ? `;stroke-dasharray:${dash}` : ''}`, 'stroke-width': 1.6, 'stroke-linejoin': 'round', ...(s.axis === 2 ? { 'data-axis': 'right' } : {}) })); });
    cursor.setAttribute('y1', m.t);
    cursor.setAttribute('y2', H - m.b);
    const band = svg('rect', { class: 'cv-zoom', x: -10, y: m.t, width: 0, height: H - m.t - m.b });
    el.append(cursor, band);
    const keys = [...legend.querySelectorAll('.cv-key[data-series]')];
    const show = at => {
        host.chartAt = at?.x;
        cursor.setAttribute('x1', at ? px(at.x) : -10);
        cursor.setAttribute('x2', at ? px(at.x) : -10);
        readout.textContent = at ? `${xName} ${fmt(at.x)}` : '';
        keys.forEach((k, i) => { k.lastChild.textContent = fmt(at ? at.values[i] : series[i].points.at(-1)[1]); });
    };
    const shown = series.map(s => ({ ...s, points: s.points.filter(p => p[0] >= x0 && p[0] <= x1) }));
    const words = readable(el, { caption: view.title ?? el.getAttribute('aria-label'), xName, series: shown, fmtX: fmt, fmtY: fmt, show });
    const xAt = e => { const r = el.getBoundingClientRect(); return x0 + (e.clientX - r.left - m.l) / (r.width - m.l - m.r) * (x1 - x0); };
    let drag = null;
    el.addEventListener('pointerdown', e => { if (!onZoom || e.button !== 0)
        return; drag = { from: Math.min(x1, Math.max(x0, xAt(e))), px: e.clientX }; el.setPointerCapture?.(e.pointerId); });
    el.addEventListener('pointermove', e => {
        const x = xAt(e);
        if (drag) {
            const to = Math.min(x1, Math.max(x0, x));
            band.setAttribute('x', Math.min(px(drag.from), px(to)));
            band.setAttribute('width', Math.abs(px(to) - px(drag.from)));
        }
        if (x >= x0 && x <= x1)
            words.select(words.nearest(x));
    });
    el.addEventListener('pointerup', e => {
        if (!drag)
            return;
        const from = drag.from, to = Math.min(x1, Math.max(x0, xAt(e))), far = Math.abs(e.clientX - drag.px) > 6;
        drag = null;
        band.setAttribute('width', 0);
        if (far && to !== from)
            onZoom([Math.min(from, to), Math.max(from, to)]);
    });
    el.addEventListener('dblclick', () => { if (view.range && onZoom)
        onZoom(undefined); });
    el.addEventListener('pointerleave', () => { if (document.activeElement !== el) words.select(-1); });
    if (left.log || right?.log)
        legend.append(h('span', { class: 'cv-key', title: l10n('workbench.ui.every-value-is-positive-and-they', 'Every value is positive and they span more than two decades') }, l10n('workbench.ui.log-scale', 'Log scale')));
    box.append(el, words.table, words.live);
    if (host.chartAt !== undefined && host.chartAt >= x0 && host.chartAt <= x1)
        words.select(words.nearest(host.chartAt));
    if (focused)
        el.focus();
}
let clips = 0;
/**
 * Tiles: each number column's latest value, its change and a sparkline. The sparkline takes the keyboard as a plot
 * does (charts.js `readable`): its hidden table is the last values over x, and the cursor shows the value at an x in
 * the tile's own number.
 */
function drawTiles(host, list, view) {
    if (!list.length)
        return void host.replaceChildren(notice(l10n('workbench.ui.no-number-columns-in-this-file', 'No number columns in this file.'), 'muted'));
    const xName = list[0].x ?? l10n('workbench.ui.chart-row', 'Row');
    host.replaceChildren(h('div', { class: 'cv-tiles' }, list.map(t => {
        const w = 120, hgt = 26, sp = t.spark, lo = Math.min(...sp), hi = Math.max(...sp), sx = j => j / Math.max(1, sp.length - 1) * w, path = sp.map((v, j) => `${j ? 'L' : 'M'}${sx(j).toFixed(1)} ${(hi === lo ? hgt / 2 : hgt - (v - lo) / (hi - lo) * hgt).toFixed(1)}`).join('');
        const value = h('b', {}, fmt(t.value)), cursor = line(-10, 0, -10, hgt, 'cv-cursor', { 'vector-effect': 'non-scaling-stroke' });
        const spark = svg('svg', { class: 'cv-spark', viewBox: `0 0 ${w} ${hgt}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': l10n('workbench.ui.chart-tile-spark', '{label}: the last {count} values', { label: t.label, count: sp.length }) }, svg('path', { d: path, fill: 'none', style: `stroke:${seriesStyle(0).ink}`, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke' }), cursor);
        const place = new Map(t.sparkX.map((x, j) => [x, j]));
        const words = sp.length ? readable(spark, { caption: spark.getAttribute('aria-label'), xName, series: [{ label: t.label, points: t.sparkX.map((x, j) => [x, sp[j]]) }], fmtX: fmt, fmtY: fmt, show: at => {
                const x = at ? sx(place.get(at.x)) : -10;
                cursor.setAttribute('x1', x);
                cursor.setAttribute('x2', x);
                value.textContent = fmt(at ? at.values[0] : t.value);
            } }) : null;
        spark.addEventListener('blur', () => words?.select(-1));
        return h('div', { class: 'cv-tile', 'data-tile': t.label }, h('span', { class: 'cv-tile-label' }, t.label), h('span', { class: 'cv-tile-value' }, value, view.unit ? h('small', {}, view.unit) : null), h('span', { class: 'cv-tile-change' }, t.change === null ? '' : `${t.change > 0 ? '▲' : t.change < 0 ? '▼' : '·'} ${fmt(Math.abs(t.change))}`), spark, words?.table, words?.live);
    })));
}
function drawBars(host, model, view) {
    const max = Math.max(...model.bars.map(b => Math.abs(b.value ?? 0)), 1e-12);
    host.replaceChildren(h('div', { class: 'cv-bars' }, view.title ? h('div', { class: 'cv-title' }, view.title) : null, model.bars.map((b, i) => h('div', { class: 'cv-bar', 'data-bar': b.name }, h('span', { class: 'cv-bar-name', title: b.name }, b.name), h('span', { class: 'cv-bar-track' }, b.value === null ? null : h('i', { style: { width: `${Math.max(1, Math.abs(b.value) / max * 100)}%` } }, swatch(view.by ? 0 : i, { width: '100%', height: '100%' }))), h('span', { class: 'cv-bar-value' }, fmt(b.value))))));
}
function drawHeat(host, model, view) {
    const { min, max } = model, color = v => v === null ? null : `hsl(var(--brand) / ${(.08 + .62 * (max === min ? .5 : (v - min) / (max - min))).toFixed(3)})`;
    host.replaceChildren(h('div', { class: 'cv-heat-wrap' }, view.title ? h('div', { class: 'cv-title' }, view.title) : null, h('table', { class: 'cv-heat' }, h('thead', {}, h('tr', {}, h('th', {}), model.colLabels.map(c => h('th', { title: c }, c)))), h('tbody', {}, model.rowLabels.map((rl, i) => h('tr', {}, h('th', { title: rl }, rl), model.cells[i].map(v => h('td', { style: { background: color(v) ?? 'transparent' } }, fmt(v)))))))));
}
function drawParcoords(host, model, view) {
    const n = model.axes.length, best = model.rows.find(r => r.best);
    if (n < 2)
        return void host.replaceChildren(notice(l10n('workbench.ui.parallel-coordinates-need-at-least-two', 'Parallel coordinates need at least two number columns.'), 'muted'));
    const box = plotIn(host, h('div', { class: 'cv-head' }, view.title ? h('span', { class: 'cv-title' }, view.title) : null, h('span', { class: 'cv-key' }, l10n('workbench.ui.length-rows', '{length} rows', { length: model.rows.length })), best ? h('span', { class: 'cv-key best' }, l10n('workbench.ui.best-by-color-join', 'Best by {color}: {join}', { color: model.color, join: model.axes.map((a, i) => `${a.name} ${fmt(best.raw[i])}`).join(' · ') })) : null));
    const W = Math.max(200, box.clientWidth), H = Math.max(120, box.clientHeight), m = { l: 20, r: 20, t: 22, b: 10 };
    const X = i => m.l + i / (n - 1) * (W - m.l - m.r), Y = v => H - m.b - v * (H - m.t - m.b);
    const el = svg('svg', { class: 'cv-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': l10n('workbench.ui.parallel-coordinates', 'Parallel coordinates') });
    // i18n-ignore: 'cv-tick dim' is a class name, not words
    model.axes.forEach((a, i) => el.append(line(X(i), m.t, X(i), H - m.b, 'cv-axis'), text(X(i), 11, a.name, 'cv-tick', { 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }), text(X(i), m.t - 2, fmt(a.max), 'cv-tick dim', { 'text-anchor': 'middle' }), text(X(i), H - 1, fmt(a.min), 'cv-tick dim', { 'text-anchor': 'middle' })));
    const draw = r => { const d = r.at.map((v, i) => v === null ? null : `${X(i).toFixed(1)} ${Y(v).toFixed(1)}`); const seg = []; let cur = []; d.forEach(p => { if (p)
        cur.push(p);
    else if (cur.length) {
        seg.push(cur);
        cur = [];
    } }); if (cur.length)
        seg.push(cur); return seg.map(s => `M${s.join('L')}`).join(''); };
    const paths = model.rows.map(r => r.best ? svg('path', { d: draw(r), fill: 'none', stroke: css('brand'), 'stroke-width': 2.4, class: 'cv-best' }) : svg('path', { d: draw(r), fill: 'none', stroke: css('text-3'), 'stroke-opacity': .45, 'stroke-width': 1 }));
    // The best row is drawn last, over the others.
    el.append(...paths.filter((_, i) => !model.rows[i].best), ...paths.filter((_, i) => model.rows[i].best));
    // In words: one row per row of the file, one column per axis; the cursor lifts that row's line over the others.
    let on = null;
    const words = readable(el, { caption: l10n('workbench.ui.parallel-coordinates', 'Parallel coordinates'), xName: l10n('workbench.ui.chart-row', 'Row'), fmtX: fmt, fmtY: fmt,
        series: model.axes.map((a, k) => ({ label: a.name, points: model.rows.flatMap((r, i) => Number.isFinite(r.raw[k]) ? [[i + 1, r.raw[k]]] : []) })),
        show: at => { on?.classList.remove('cv-on'); on = at ? paths[at.x - 1] : null; if (on) { on.classList.add('cv-on'); el.append(on); } } });
    box.append(el, words.table, words.live);
}
function drawScatter(host, model, view) {
    if (!model.points.length)
        return void host.replaceChildren(notice(l10n('workbench.ui.no-numbers-to-draw-pick-x', 'No numbers to draw: pick x and y columns.'), 'muted'));
    const box = plotIn(host, h('div', { class: 'cv-head' }, view.title ? h('span', { class: 'cv-title' }, view.title) : null, h('span', { class: 'cv-key' }, l10n('workbench.ui.y-against-x', '{y} against {x}', { y: model.y, x: model.x })), model.color ? h('span', { class: 'cv-key' }, l10n('workbench.ui.coloured-by-color', 'Coloured by {color}', { color: model.color })) : null));
    const W = Math.max(160, box.clientWidth), H = Math.max(100, box.clientHeight), m = { l: 46, r: 10, t: 8, b: 20 }, xs = model.points.map(p => p.x), ys = model.points.map(p => p.y);
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (x0 === x1)
        [x0, x1] = [x0 - 1, x1 + 1];
    if (y0 === y1)
        [y0, y1] = [y0 - 1, y1 + 1];
    const px = v => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r), py = v => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
    const el = svg('svg', { class: 'cv-svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': l10n('workbench.ui.y-against-x', '{y} against {x}', { y: model.y, x: model.x }) });
    for (const t of ticks(y0, y1, 4))
        el.append(line(m.l, py(t), W - m.r, py(t), 'cv-grid'), text(m.l - 5, py(t) + 3, fmt(t), 'cv-tick', { 'text-anchor': 'end' }));
    for (const t of ticks(x0, x1, 5))
        el.append(line(px(t), m.t, px(t), H - m.b, 'cv-grid v'), text(px(t), H - m.b + 12, fmt(t), 'cv-tick', { 'text-anchor': 'middle' }));
    for (const p of model.points)
        el.append(svg('circle', { cx: px(p.x).toFixed(1), cy: py(p.y).toFixed(1), r: 3.2, style: `fill:hsl(var(--brand) / ${p.c === null ? .85 : (.2 + .8 * p.c).toFixed(3)})` }));
    // In words: the points from left to right, numbered; each row says its x, its y and its colour column. The cursor
    // rings the point, from the keyboard or the nearest point to the pointer.
    const order = model.points.map((p, i) => i).sort((a, b) => model.points[a].x - model.points[b].x || model.points[a].y - model.points[b].y), sorted = order.map(i => model.points[i]);
    const ring = svg('circle', { cx: -10, cy: -10, r: 6, class: 'cv-ring' });
    el.append(ring);
    const col = (label, k) => ({ label, points: sorted.flatMap((p, i) => Number.isFinite(p[k]) ? [[i + 1, p[k]]] : []) });
    const words = readable(el, { caption: el.getAttribute('aria-label'), xName: l10n('workbench.ui.chart-point', 'Point'), fmtX: fmt, fmtY: fmt,
        series: [col(model.x, 'x'), col(model.y, 'y'), ...(model.color ? [col(model.color, 'value')] : [])],
        show: at => { const p = at && sorted[at.x - 1]; ring.setAttribute('cx', p ? px(p.x) : -10); ring.setAttribute('cy', p ? py(p.y) : -10); } });
    el.addEventListener('pointermove', e => {
        const r = el.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width, y = (e.clientY - r.top) * H / r.height;
        let best = 0, d = Infinity;
        sorted.forEach((p, i) => { const k = (px(p.x) - x) ** 2 + (py(p.y) - y) ** 2; if (k < d) { d = k; best = i; } });
        words.select(d < 24 ** 2 ? best : -1);
    });
    el.addEventListener('pointerleave', () => { if (document.activeElement !== el) words.select(-1); });
    box.append(el, words.table, words.live);
}

export default {
    id: 'chart', name: 'Chart view', extensions: CHART_EXTENSIONS, defaults: [], capabilities: { edit: false },
    /**
     * The lines view of a frames `.bin`'s number fields over its x (docs/suggestions.md § previews): the chart a pane
     * opens on, with no axes or labels at a tile's size. Its fields come from the stream.json beside it; a `.bin`
     * with none is not frames and has no picture. The text tables this view also opens (`.csv`, `.ndjson` …) are
     * drawn by the editors that open them by default (the preview table's rows).
     */
    async preview(file, ctx) {
        const meta = await ctx.read('stream.json').then(f => f && JSON.parse(decode(f.bytes)), () => null);
        if (meta?.encoding?.type !== 'frames')
            return null;
        const model = lines(readFrames(meta.encoding.fields, file.bytes), {});
        return model.series.length ? drawLinesPicture(surface(ctx.width, ctx.height), model.series, { colors: palette(ctx.theme) })?.canvas ?? null : null;
    },
    async mount(container, file, ctx) {
        let view = { ...(ctx.state ?? {}) }, table = null, disposed = false, follow = null;
        const path = ctx.path ?? file.name, isBinary = /\.bin$/i.test(path);
        // What is read: a frames stream by its bytes, a table by its text. A table is read up to its last complete line
        // once the file grows, so what a writer has half-written never flashes as a broken row.
        let bytes = ArrayBuffer.isView(file.bytes) ? file.bytes : new Uint8Array(file.bytes), text = decode(file.bytes), pending = '', grown = false, fields = null;
        const body = h('div', { class: 'cv-body' }), notes = h('div', { class: 'ed-notes' });
        const set = patch => { view = { ...view, ...patch }; ctx.onState?.(view); draw(); bar(); };
        const modeWords = { lines: ['chart', l10n('workbench.ui.chart-mode-lines', 'Lines')], tiles: ['apps', l10n('workbench.ui.chart-mode-tiles', 'Tiles')], bars: ['bars', l10n('workbench.ui.chart-mode-bars', 'Bars')], heat: ['heat', l10n('workbench.ui.chart-mode-heat', 'Heat')], parcoords: ['parallel', l10n('workbench.ui.parallel', 'Parallel')], scatter: ['scatter', l10n('workbench.ui.chart-mode-scatter', 'Scatter')] };
        const modeButtons = CHART_MODES.map(m => tool(modeWords[m]?.[0] ?? 'chart', modeWords[m]?.[1] ?? m, () => set({ mode: m }), { 'data-mode': m, title: l10n('workbench.ui.m-view-of-this-file', '{m} view of this file', { m: modeWords[m]?.[1] ?? m }) }));
        const cols = h('details', { class: 'cv-cols' }, h('summary', {}, l10n('workbench.ui.columns', 'Columns')));
        const reload = ctx.reload ? tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => ctx.reload(), { title: l10n('workbench.ui.read-the-file-again-it-grows', 'Read the file again (it grows while it records)') }) : null;
        const barEl = view.bar === false ? null : fileBar(file, ctx, ...modeButtons, cols, reload);
        container.append(...[barEl, notes, body].filter(Boolean));
        const mode = () => CHART_MODES.includes(view.mode) ? view.mode : 'lines';
        function bar() {
            modeButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode())));
            if (!table)
                return;
            const nums = numericColumns(table), ys = view.y ?? nums.filter(c => c !== (view.x ?? defaultX(table)));
            cols.replaceChildren(h('summary', {}, l10n('workbench.ui.columns-length', 'Columns ({length})', { length: ys.length })), h('div', { class: 'cv-cols-list' }, nums.map(c => h('div', { class: 'cv-col' }, h('label', {}, checkbox({ checked: ys.includes(c) || (view.y2 ?? []).includes(c), onChange: e => { const now = new Set(view.y ?? ys), right = new Set(view.y2 ?? []); e.target.checked ? now.add(c) : (now.delete(c), right.delete(c)); set({ y: [...now], y2: right.size ? [...right] : undefined }); } }), c), h('label', { class: 'cv-right', title: l10n('workbench.ui.chart-read-against-right-axis', 'Read {column} against a second axis on the right', { column: c }) }, checkbox({ checked: (view.y2 ?? []).includes(c), onChange: e => { const right = new Set(view.y2 ?? []); e.target.checked ? right.add(c) : right.delete(c); set({ y2: right.size ? [...right] : undefined }); } }), l10n('workbench.ui.chart-right-axis', 'Right')))), h('label', { class: 'cv-x' }, 'x ', h('select', { onChange: e => set({ x: e.target.value || undefined }) }, h('option', { value: '' }, l10n('workbench.ui.automatic', 'Automatic')), nums.map(c => h('option', { value: c, selected: view.x === c }, c))))));
        }
        function draw() {
            if (!table || disposed)
                return;
            const t = { ...table, rows: view.window ? table.rows.slice(-view.window) : table.rows };
            const m = mode();
            body.dataset.mode = m;
            if (!t.rows.length)
                return void body.replaceChildren(notice(l10n('workbench.ui.no-rows-yet', 'No rows yet.'), 'muted'));
            if (m === 'lines')
                drawLines(body, lines(t, { x: view.x, y: view.y, y2: view.y2, range: view.range, smoothing: view.smooth ?? 1 }), view, { onZoom: range => set({ range }) });
            else if (m === 'tiles')
                drawTiles(body, tiles(t, { y: view.y }), view);
            else if (m === 'bars')
                drawBars(body, bars(t, { y: view.y, by: view.by }), view);
            else if (m === 'heat')
                drawHeat(body, heat(t, { y: view.y, label: view.label }), view);
            else if (m === 'parcoords')
                drawParcoords(body, parcoords(t, { y: view.y, color: view.color, lower: view.lower }), view);
            else
                drawScatter(body, scatter(t, { x: view.x, y: Array.isArray(view.y) ? view.y[0] : view.y, color: view.color }), view);
        }
        const read = async () => {
            notes.replaceChildren();
            try {
                if (isBinary) {
                    // A frames stream: the stream.json beside it names its fields (read once: it does not grow).
                    if (!fields) {
                        const dir = path.split('/').slice(0, -1).join('/'), meta = ctx.source ? await ctx.source.read(`${dir ? dir + '/' : ''}stream.json`).then(f => JSON.parse(decode(f.bytes))).catch(() => null) : null;
                        if (meta?.encoding?.type !== 'frames')
                            throw Error(l10n('workbench.ui.this-bin-is-not-a-frames', 'This .bin is not a frames stream: no stream.json beside it names its fields'));
                        fields = meta.encoding.fields;
                    }
                    table = readFrames(fields, bytes);
                }
                else {
                    table = readTable(path, text);
                    // More files of one shape beside this one (the seven revenue series): read whole on each read, as
                    // they grow a row a day; one that is not there is said, never left out in silence.
                    const dir = path.split('/').slice(0, -1).join('/');
                    for (const name of Array.isArray(view.with) ? view.with : []) {
                        const other = ctx.source ? await ctx.source.read(joinPath(dir, name)).catch(() => null) : null;
                        if (!other) {
                            notes.append(notice(l10n('workbench.ui.chart-with-file-missing', '{name} is not in this folder: its columns are left out', { name }), 'muted'));
                            continue;
                        }
                        const more = readTable(name, decode(other.bytes));
                        table = { columns: [...new Set([...table.columns, ...more.columns])], rows: [...table.rows, ...more.rows], problems: [...table.problems, ...more.problems] };
                    }
                    // FRED's and the Census Bureau's notices (their terms) are shown with any of their series.
                    showAttribution(notes, attributionOfSeries(table.rows.map(r => r.series).filter(Boolean)));
                    if (view.series)
                        table = seriesTable(table, view.series);
                }
            }
            catch (e) {
                notes.append(notice(e.message, 'error'));
                return;
            }
            if (table?.problems?.length)
                notes.append(notice(l10n('workbench.ui.count-lines-could-not-be-read', '{count, plural, one {# line} other {# lines}} could not be read (left out, nothing repaired): line {line}: {message}', { count: table.problems.length, line: table.problems[0].line, message: table.problems[0].message }), 'warn'));
            bar();
            draw();
        };
        await read();
        // A growing file (a run's frames, a sweep's results): the host says when it changed and only the bytes written
        // since are read (adapters/files.js followFile), so a long file costs what its end costs. A file at a drive's
        // root, or on a drive with no watcher (a cloud home), is looked at every two seconds instead, still reading only
        // what grew. Where the source can do neither, "reload" reads it again.
        follow = ctx.source ? followFile(ctx.source, path, { from: bytes.byteLength, everyMs: () => document.visibilityState === 'visible' ? 2000 : 10000, onBytes: (b, { reset }) => {
            if (reset) {
                text = '';
                pending = '';
            }
            if (isBinary)
                bytes = reset ? b : concatBytes(bytes, b);
            else {
                if (!grown && !reset) {
                    // The first change makes this a growing file: its last line had no newline only for now.
                    grown = true;
                    const cut = text.lastIndexOf('\n');
                    pending = cut < 0 ? text : text.slice(cut + 1);
                    text = cut < 0 ? '' : text.slice(0, cut + 1);
                }
                const joined = (reset ? '' : pending) + decode(b), cut = joined.lastIndexOf('\n');
                text += cut < 0 ? '' : joined.slice(0, cut + 1);
                pending = cut < 0 ? joined : joined.slice(cut + 1);
            }
            if (!disposed)
                void read();
        } }) : null;
        const resize = new ResizeObserver(() => { clearTimeout(resize.t); resize.t = setTimeout(draw, 60); });
        resize.observe(body);
        return () => { disposed = true; follow?.close(); resize.disconnect(); clearTimeout(resize.t); };
    }
};
