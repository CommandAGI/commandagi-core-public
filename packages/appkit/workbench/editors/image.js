/** Raster and SVG images. The pane shows an SVG as an <img> from a blob: its scripts never run, and it is never inlined.
 * Fit / 1:1 / zoom buttons, wheel zoom about the pointer, drag to pan, two-finger pinch. The pane keeps the view per file. */
import { h, button, tool } from '../dom.js';
import { fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { palette, surface, decodeImage, drawFitted } from '../picture.js';
import { attachTrackpadGestures } from '../trackpad.js';
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' };
const clampZoom = z => Math.min(64, Math.max(1 / 64, z));
export default {
    id: 'image', name: 'Image viewer', extensions: Object.keys(MIME), defaults: true, capabilities: { edit: false }, keepAlive: true,
    /** The image, whole, scaled into the tile on the theme's background (docs/suggestions.md § previews). */
    async preview(file, ctx) {
        const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
        const bitmap = await decodeImage(file.bytes, MIME[ext], ctx);
        try {
            const s = surface(ctx.width, ctx.height);
            drawFitted(s, bitmap, bitmap.width, bitmap.height, { background: palette(ctx.theme).bg });
            return s.canvas;
        }
        finally {
            bitmap.close();
        }
    },
    mount(container, file, ctx) {
        const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
        const url = URL.createObjectURL(new Blob([file.bytes], { type: MIME[ext] ?? file.mime ?? '' }));
        const img = h('img', { class: 'ev-img', src: url, alt: file.name, draggable: false });
        const stage = h('div', { class: 'ev-stage', tabIndex: 0, 'aria-label': l10n('workbench.ui.name-image', '{name} image', { name: file.name }) }, img);
        const info = h('span', { class: 'ed-ro' }), zoomLabel = h('span', { class: 'ed-ro ev-zoom' });
        // view: { fit: true } or { zoom, x, y } (x, y = image offset of its top-left in stage pixels)
        let view = ctx.state?.fit === false ? { ...ctx.state } : { fit: true };
        const natural = () => ({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
        const fitZoom = () => { const r = stage.getBoundingClientRect(), n = natural(); return clampZoom(Math.min((r.width - 24) / n.w, (r.height - 24) / n.h, 1)); };
        function paint() {
            const r = stage.getBoundingClientRect(), n = natural();
            let { zoom, x, y } = view;
            if (view.fit) {
                zoom = fitZoom();
                x = (r.width - n.w * zoom) / 2;
                y = (r.height - n.h * zoom) / 2;
            }
            img.style.width = n.w * zoom + 'px';
            img.style.height = n.h * zoom + 'px';
            img.style.transform = `translate(${x}px, ${y}px)`;
            zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
            fitBtn.setAttribute('aria-pressed', String(!!view.fit));
            oneBtn.setAttribute('aria-pressed', String(!view.fit && Math.abs(zoom - 1) < 1e-6));
        }
        const current = () => { if (!view.fit)
            return view; const r = stage.getBoundingClientRect(), n = natural(), zoom = fitZoom(); return { fit: false, zoom, x: (r.width - n.w * zoom) / 2, y: (r.height - n.h * zoom) / 2 }; };
        const commit = () => ctx.onState(view.fit ? { fit: true } : { fit: false, zoom: view.zoom, x: view.x, y: view.y });
        /** Zoom by `factor` keeping the stage point (px, py) fixed. */
        function zoomAt(factor, px, py) {
            const v = current(), zoom = clampZoom(v.zoom * factor), k = zoom / v.zoom;
            view = { fit: false, zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
            paint();
        }
        const centre = () => { const r = stage.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
        const fitBtn = tool('fit', l10n('workbench.ui.fit', 'Fit'), () => { view = { fit: true }; paint(); commit(); }, { title: l10n('workbench.ui.zoom-to-fit', 'Zoom to fit') });
        const oneBtn = tool('actual-size', l10n('workbench.ui.actual-pixels', 'Actual pixels'), () => { const r = stage.getBoundingClientRect(), n = natural(); view = { fit: false, zoom: 1, x: (r.width - n.w) / 2, y: (r.height - n.h) / 2 }; paint(); commit(); });
        const zin = tool('zoom-in', l10n('workbench.ui.zoom-in', 'Zoom in'), () => { zoomAt(1.25, ...centre()); commit(); });
        const zout = tool('zoom-out', l10n('workbench.ui.zoom-out', 'Zoom out'), () => { zoomAt(1 / 1.25, ...centre()); commit(); });
        container.append(fileBar(file, ctx, fitBtn, oneBtn, zout, zin, zoomLabel, info), stage);
        img.addEventListener('load', () => { info.textContent = `${img.naturalWidth} × ${img.naturalHeight}`; paint(); });
        img.addEventListener('error', () => { info.textContent = l10n('workbench.ui.this-browser-cannot-decode-the-image', 'This browser cannot decode the image'); });
        const local = e => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
        const detachGestures = attachTrackpadGestures(stage, {
            onZoom(factor, cursor) {
                zoomAt(factor, ...local(cursor));
                commit();
            },
            onPan(dx, dy) {
                const v = current();
                view = { fit: false, zoom: v.zoom, x: v.x + dx, y: v.y + dy };
                paint();
                commit();
            },
        });
        const down = new Map();
        let last = null;
        stage.addEventListener('pointerdown', e => { stage.setPointerCapture(e.pointerId); down.set(e.pointerId, local(e)); last = null; });
        stage.addEventListener('pointermove', e => {
            if (!down.has(e.pointerId))
                return;
            const before = [...down.values()], p = local(e);
            down.set(e.pointerId, p);
            const after = [...down.values()];
            const v = current();
            if (after.length >= 2) {
                const mid = q => [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2], dist = q => Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]);
                const [m0, m1] = [mid(before), mid(after)], s = dist(before) > 1 ? dist(after) / dist(before) : 1;
                view = { fit: false, zoom: v.zoom, x: v.x + m1[0] - m0[0], y: v.y + m1[1] - m0[1] };
                zoomAt(s, ...m1);
            }
            else {
                const b = before[0];
                view = { fit: false, zoom: v.zoom, x: v.x + p[0] - b[0], y: v.y + p[1] - b[1] };
                paint();
            }
            last = true;
        });
        const up = e => { down.delete(e.pointerId); if (!down.size && last)
            commit(); };
        stage.addEventListener('pointerup', up);
        stage.addEventListener('pointercancel', up);
        stage.addEventListener('dblclick', () => (view.fit ? oneBtn : fitBtn).click());
        const resize = new ResizeObserver(() => { if (view.fit)
            paint(); });
        resize.observe(stage);
        return () => { detachGestures(); resize.disconnect(); URL.revokeObjectURL(url); };
    }
};
