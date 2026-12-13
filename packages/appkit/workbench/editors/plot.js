/**
 * Flat SVG plot of 2-D shapes (gerber and drill shapes: packages/domain/world/gerber.js; gcode segments), y up, fitted with
 * a 10% margin. Negative polarity (`clear`) and the clear parts of a macro paint in the plot's background. Thus a
 * knock-out removes what was drawn before it, as in a Gerber layer.
 */
import { l10n } from '../i18n.js';
const NS = 'http://www.w3.org/2000/svg';
/** A layer's copper colour: on the shell's dark ground (the pane's too), and on its light one. */
export const COPPER = { dark: '#a4e7be', light: '#2f8a55' };
function svg(tag, attrs = {}) { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs))
    n.setAttribute(k, String(v)); return n; }
/** `ink` and `paper` are plain colours for a picture (an image has no CSS variables); the pane's plot uses the shell's tokens. */
export function plot(shapes, label = l10n('workbench.ui.geometry-preview', 'Geometry preview'), { ink: INK = COPPER.dark, paper = 'hsl(var(--bg-1))' } = {}) {
    const PAPER = `fill: ${paper}; stroke: none`;
    const el = svg('svg', { class: 'preview-svg', role: 'img', 'aria-label': label });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const put = (n, points, pad = 0, clear = false) => {
        if (clear) {
            n.removeAttribute('fill');
            n.removeAttribute('stroke');
            n.setAttribute('style', n.tagName === 'line' || n.tagName === 'polyline' ? `fill: none; stroke: ${paper}` : PAPER);
        }
        el.append(n);
        for (const [x, y] of points) {
            minX = Math.min(minX, x - pad);
            minY = Math.min(minY, y - pad);
            maxX = Math.max(maxX, x + pad);
            maxY = Math.max(maxY, y + pad);
        }
    };
    const flip = ps => ps.map(([x, y]) => [x, -y]);
    for (const s of shapes) {
        const clear = !!s.clear;
        if (s.kind === 'line')
            put(svg('line', { x1: s.x1, y1: -s.y1, x2: s.x2, y2: -s.y2, stroke: INK, 'stroke-width': s.w || .1, 'stroke-linecap': 'round' }), [[s.x1, -s.y1], [s.x2, -s.y2]], s.w / 2, clear);
        else if (s.kind === 'path')
            put(svg('polyline', { points: flip(s.points).map(p => p.join(',')).join(' '), fill: 'none', stroke: INK, 'stroke-width': s.w || .1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }), flip(s.points), s.w / 2, clear);
        else if (s.kind === 'region') {
            const contours = (s.contours ?? [s.points]).map(flip);
            put(svg('path', { d: contours.map(c => `M${c.map(p => p.join(',')).join('L')}Z`).join(''), fill: INK, 'fill-rule': 'evenodd' }), contours.flat(), 0, clear);
        }
        else if (s.kind === 'macro') {
            for (const it of s.items) {
                const dark = clear ? false : it.dark;
                if (it.circle)
                    put(svg('circle', { cx: it.circle.cx, cy: -it.circle.cy, r: it.circle.r, fill: INK }), dark ? [[it.circle.cx, -it.circle.cy]] : [], it.circle.r, !dark);
                else
                    put(svg('polygon', { points: flip(it.poly).map(p => p.join(',')).join(' '), fill: INK }), dark ? flip(it.poly) : [], 0, !dark);
            }
        }
        else if (s.kind === 'C') {
            put(svg('circle', { cx: s.x, cy: -s.y, r: s.w / 2, fill: INK }), [[s.x, -s.y]], s.w / 2, clear);
            if (s.hole)
                put(svg('circle', { cx: s.x, cy: -s.y, r: s.hole / 2, fill: INK }), [], 0, true);
        }
        else {
            put(svg('rect', { x: s.x - s.w / 2, y: -s.y - s.h / 2, width: s.w, height: s.h, rx: s.kind === 'O' ? Math.min(s.w, s.h) / 2 : 0, fill: INK }), [[s.x - s.w / 2, -s.y - s.h / 2], [s.x + s.w / 2, -s.y + s.h / 2]], 0, clear);
            if (s.hole)
                put(svg('circle', { cx: s.x, cy: -s.y, r: s.hole / 2, fill: INK }), [], 0, true);
        }
    }
    if (!Number.isFinite(minX)) {
        el.setAttribute('viewBox', '0 0 40 24');
        return el;
    }
    const pad = Math.max(1, (maxX - minX) * .1);
    el.setAttribute('viewBox', `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`);
    return el;
}
