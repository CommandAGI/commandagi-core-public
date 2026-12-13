/**
 * An SVG read as a laser job (not the default for .svg; the image viewer is). Shapes are grouped by stroke color —
 * the layer convention of laser software — with each color's operation / power / speed / passes when the file states
 * them as data attributes (data-operation, data-power, data-speed, data-passes, on a shape or an ancestor). When they
 * are absent, the editor assumes nothing. It shows the drawing as an <img> of a rewritten copy (scripts never run);
 * picking a color isolates it. Plain SVG in, nothing written. This is not a cut validation, and it makes no G-code.
 */
import { h, button, notice } from '../dom.js';
import { laserGroups, normalizeColor, LASER_KEYS } from '../../../domain/world/laser.js';
import { fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text']);
const SKIP = new Set(['defs', 'clipPath', 'mask', 'symbol', 'pattern', 'marker', 'metadata', 'title', 'desc', 'style', 'script', 'foreignObject']);
/** The effective (inherited) paint and data-* of an element: attribute or inline style; the nearest ancestor wins. */
function effective(el, prop) {
    for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
        const style = n.getAttribute('style') ?? '', m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(style);
        if (m)
            return m[1].trim();
        if (n.hasAttribute(prop))
            return n.getAttribute(prop);
    }
    return undefined;
}
function dataOf(el) {
    const out = {};
    for (const k of LASER_KEYS)
        for (let n = el; n && n.nodeType === 1; n = n.parentNode)
            if (n.hasAttribute(`data-${k}`)) {
                out[k] = n.getAttribute(`data-${k}`);
                break;
            }
    return out;
}
export default {
    id: 'laser-svg', name: 'Laser job view', extensions: ['.svg'], capabilities: { edit: false },
    mount(container, file, ctx) {
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
        const root = doc.documentElement;
        const body = h('div', { class: 'ev-flow lz' });
        container.append(fileBar(file, ctx), body);
        if (doc.querySelector('parsererror') || root.localName !== 'svg') {
            body.append(notice(l10n('workbench.ui.this-file-does-not-parse-as', 'This file does not parse as SVG.'), 'error'));
            return;
        }
        // Walk the drawable shapes (not inside defs/clip paths/…), tagging each with its color group.
        const shapes = [], els = [];
        (function walk(n) {
            for (const c of n.children) {
                if (SKIP.has(c.localName))
                    continue;
                if (SHAPES.has(c.localName)) {
                    // SVG defaults: fill black, stroke none.
                    shapes.push({ tag: c.localName, stroke: effective(c, 'stroke') ?? null, fill: effective(c, 'fill') ?? 'black', data: dataOf(c) });
                    els.push(c);
                }
                walk(c);
            }
        })(root);
        const groups = laserGroups(shapes), index = new Map(groups.map((g, i) => [g.color, i]));
        els.forEach((el, i) => { const s = shapes[i]; el.setAttribute('data-lz', String(index.get(normalizeColor(s.stroke) ?? normalizeColor(s.fill) ?? 'none'))); });
        for (const n of [...doc.querySelectorAll('script, foreignObject')])
            n.remove();
        const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style');
        root.append(style);
        const img = h('img', { class: 'lz-img', alt: l10n('workbench.ui.name-as-a-laser-job', '{name} as a laser job', { name: file.name }), draggable: false });
        let url = null, pick = Number.isInteger(ctx.state?.pick) ? ctx.state.pick : null;
        function paint() {
            style.textContent = pick === null ? '' : `[data-lz]:not([data-lz="${pick}"]) { opacity: .12 }`;
            if (url)
                URL.revokeObjectURL(url);
            url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
            img.src = url;
            for (const tr of legend.querySelectorAll('tr[data-i]'))
                tr.classList.toggle('on', Number(tr.dataset.i) === pick);
            allBtn.setAttribute('aria-pressed', String(pick === null));
        }
        const width = root.getAttribute('width'), height = root.getAttribute('height'), vb = root.getAttribute('viewBox');
        const size = width && height ? `${width} × ${height}${/[a-z%]$/i.test(width) ? '' : l10n('workbench.ui.no-unit-user-units-96-per', ' (no unit: user units, 96 per inch in most tools)')}` : vb ? l10n('workbench.ui.viewbox-vb-no-width-height-physical', 'viewBox {vb} (no width/height: physical size not stated)', { vb }) : l10n('workbench.ui.size-not-stated', 'Size not stated');
        const anySettings = groups.some(g => Object.keys(g.settings).length);
        const row = (g, i) => h('tr', { 'data-i': i, class: 'sv-row', title: l10n('workbench.ui.isolate-this-color', 'Isolate this color'), onClick: () => { pick = pick === i ? null : i; ctx.onState({ pick }); paint(); } },
            h('td', {}, h('i', { class: 'lz-swatch', style: { background: g.color === 'none' ? 'transparent' : g.color } })),
            h('td', {}, g.color + (g.fillOnly ? l10n('workbench.ui.fill-only', ' (fill only)') : '')),
            h('td', {}, `${g.shapes} · ${Object.entries(g.tags).map(([t, n]) => `${n} ${t}`).join(', ')}`),
            LASER_KEYS.map(k => h('td', { class: g.conflicts.includes(k) ? 'sv-warn' : '' }, g.settings[k] ?? '–')));
        const legend = h('table', { class: 'sv-table lz-legend' }, h('thead', {}, h('tr', {}, ['', l10n('workbench.ui.color', 'Color'), l10n('workbench.ui.shapes', 'Shapes'), ...LASER_KEYS].map(t => h('th', {}, t)))), h('tbody', {}, groups.map(row)));
        const allBtn = button(l10n('workbench.ui.all-colors', 'All colors'), () => { pick = null; ctx.onState({ pick }); paint(); }, { 'aria-pressed': 'true' });
        body.append(...[h('div', { class: 'lz-stage' }, img), h('div', { class: 'toolbar' }, allBtn, h('span', { class: 'ed-ro' }, l10n('workbench.ui.color-groups-shapes-size', '{groups, plural, one {# color group} other {# color groups}} · {shapes, plural, one {# shape} other {# shapes}} · {size}', { groups: groups.length, shapes: shapes.length, size }))), legend, anySettings ? null : notice(l10n('workbench.ui.no-data-power-data-speed-data', 'No data-power / data-speed / data-passes / data-operation attributes: settings are not stated in this file (set them in the laser software).'), 'muted'), groups.some(g => g.conflicts.length) ? notice(l10n('workbench.ui.some-colors-carry-differing-settings-on', 'Some colors carry differing settings on different shapes (highlighted); they are listed, not averaged.'), 'warn') : null, groups.some(g => g.fillOnly) ? notice(l10n('workbench.ui.filled-shapes-with-no-stroke-are', 'Filled shapes with no stroke are grouped by fill: most laser software engraves them as areas.'), 'muted') : null, notice(l10n('workbench.ui.stroke-colors-group-shapes-the-way', 'Stroke colors group shapes the way laser software maps layers. Not a cut validation; nothing is sent or generated here.'), 'muted')].filter(Boolean));
        paint();
        return () => { if (url)
            URL.revokeObjectURL(url); };
    }
};
