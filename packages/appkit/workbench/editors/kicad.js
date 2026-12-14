/**
 * KiCad sources (`.kicad_pcb`, `.kicad_sch`) drawn by KiCad itself: the local host runs kicad-cli on the file's text and
 * returns its SVG (packages/runtime/local-host/kicad.mjs, POST /backend/kicad/render), with the version that drew it. When
 * there is no local host or no KiCad, the pane says so, names the way to get one, and shows the file's source read-only,
 * as before. A drawing is KiCad's picture of the file. It is not a DRC, an ERC or a fabrication check.
 */
import { h, notice, button, tool, checkbox } from '../dom.js';
import { createBackendClient } from '../backend.js';
import { flow, fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { attachTrackpadGestures } from '../trackpad.js';
const LIMIT = 2000000;
let shared = null;
const backend = () => shared ??= createBackendClient();
/** The layers a board file's own table names (its `(layers …)` header), in file order. */
export function boardLayers(text) {
    const at = text.indexOf('(layers');
    if (at < 0)
        return [];
    const head = text.slice(at, text.indexOf('\n\t)', at) > 0 ? text.indexOf('\n\t)', at) : at + 4000);
    return [...head.matchAll(/\(\s*\d+\s+"([^"]+)"\s+(?:signal|user|power|mixed|jumper)/g)].map(m => m[1]);
}
const DEFAULT_ON = new Set(['F.Cu', 'B.Cu', 'F.SilkS', 'Edge.Cuts']);
export default {
    id: 'kicad', name: 'KiCad source', extensions: ['.kicad_pcb', '.kicad_sch'], defaults: true, capabilities: { edit: false },
    mount(container, file, ctx) {
        const text = new TextDecoder().decode(file.bytes), name = file.name ?? file.path ?? '', kind = /\.kicad_sch$/i.test(name) ? 'sch' : 'pcb', body = flow();
        const stage = h('div', { class: 'kc-stage' }), status = h('div');
        let url = null, zoom = 100, token = 0, svgText = '';
        const layers = kind === 'pcb' ? boardLayers(text) : [], chosen = new Set(ctx.state?.layers ?? layers.filter(l => DEFAULT_ON.has(l)));
        let monochrome = !!ctx.state?.monochrome;
        const show = () => { stage.replaceChildren(); if (!url)
            return; const img = h('img', { src: url, alt: l10n('workbench.ui.name-drawn-by-kicad', '{name} drawn by KiCad', { name }), style: { width: `${zoom}%`, display: 'block' } }); stage.append(img); };
        attachTrackpadGestures(stage, {
            onZoom(factor) {
                if (!url)
                    return;
                zoom = Math.max(25, Math.min(800, Math.round(zoom * factor)));
                const img = stage.querySelector('img');
                if (img)
                    img.style.width = `${zoom}%`;
                else
                    show();
            },
        });
        async function render() {
            const mine = ++token;
            ctx.onState?.({ layers: [...chosen], monochrome });
            status.replaceChildren(notice(l10n('workbench.ui.drawing-with-kicad', 'Drawing with KiCad…')));
            try {
                if (kind === 'pcb' && !chosen.size)
                    throw Error(l10n('workbench.ui.choose-at-least-one-layer', 'Choose at least one layer'));
                const out = await backend().renderKicad(kind, text, { layers: kind === 'pcb' ? layers.filter(l => chosen.has(l)) : undefined, blackAndWhite: monochrome });
                if (mine !== token)
                    return;
                if (url)
                    URL.revokeObjectURL(url);
                svgText = out.svg;
                url = URL.createObjectURL(new Blob([out.svg], { type: 'image/svg+xml' }));
                show();
                status.replaceChildren(notice(l10n('workbench.ui.drawn-by-kicad-version-value-kicad', 'Drawn by KiCad {version}{value}: KiCad\'s picture of the file, not a design-rule or electrical check', { version: out.version, value: out.sheets > 1 ? l10n('workbench.ui.sheet-1-of-sheets', ' · sheet 1 of {sheets}', { sheets: out.sheets }) : '' }), 'success'));
            }
            catch (e) {
                if (mine !== token)
                    return;
                svgText = '';
                if (url)
                    URL.revokeObjectURL(url);
                url = null;
                show();
                status.replaceChildren(notice(l10n('workbench.ui.message-below-is-the-original-source', '{message}. below is the original source, read-only; a Gerber layer or the schematic SVG can be opened for a picture without KiCad.', { message: e.message }), 'warn'));
            }
        }
        const tools = [];
        if (kind === 'pcb' && layers.length)
            tools.push(h('div', { class: 'kc-layers', role: 'group', 'aria-label': l10n('workbench.ui.layers', 'Layers') }, layers.map(l => h('label', {}, checkbox({ checked: chosen.has(l), onChange: e => { e.target.checked ? chosen.add(l) : chosen.delete(l); void render(); } }), ` ${l}`))));
        const bar = [tool('zoom-out', l10n('workbench.ui.zoom-out', 'Zoom out'), () => { zoom = Math.max(25, zoom - 25); show(); }), tool('fit', l10n('workbench.ui.fit-the-width', 'Fit the width'), () => { zoom = 100; show(); }), tool('zoom-in', l10n('workbench.ui.zoom-in', 'Zoom in'), () => { zoom = Math.min(800, zoom + 25); show(); }),
            tool('adjust', l10n('workbench.ui.black-and-white-drawing', 'Black and white'), e => { monochrome = !monochrome; e.currentTarget.setAttribute('aria-pressed', String(monochrome)); void render(); }, { 'aria-pressed': String(monochrome) }),
            tool('download', l10n('workbench.ui.save-svg', 'Save svg'), () => { if (svgText)
                ctx.download(new TextEncoder().encode(svgText), 'image/svg+xml', name.replace(/\.kicad_(pcb|sch)$/i, '') + '.svg'); }, { title: l10n('workbench.ui.the-drawing-kicad-made-as-an', 'The drawing KiCad made, as an SVG') })];
        body.append(status, ...tools, stage, h('details', {}, h('summary', {}, l10n('workbench.ui.kicad-source', 'KiCad source')), h('pre', { class: 'source-code' }, text.slice(0, LIMIT)), text.length > LIMIT ? notice(l10n('workbench.ui.only-the-first-limit-characters-of', 'Only the first {LIMIT} characters of the source are shown', { LIMIT })) : null));
        container.append(fileBar(file, ctx, ...bar), body);
        void render();
    }
};
