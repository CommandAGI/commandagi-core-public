/** Single-layer Gerber (RS-274X, X2) and Excellon drill preview. A geometry picture, never a fabrication check. */
import { h, notice } from '../dom.js';
import { parseGerber, parseExcellon } from '../../../domain/world/gerber.js';
import { plot, COPPER } from './plot.js';
import { flow, fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { svgPicture } from '../picture.js';
const DRILL = /\.(drl|xln|exc)$/i;
const mm = v => `${(Math.round(v * 1000) / 1000).toString()} mm`;
function summary(parsed, drill) {
    const b = parsed.bounds, counts = {};
    for (const s of parsed.shapes)
        counts[s.kind] = (counts[s.kind] ?? 0) + 1;
    const rows = [['layer', parsed.attributes?.FileFunction ?? (drill ? 'drill' : l10n('workbench.ui.not-named-in-the-file', 'Not named in the file'))], ['size', b ? `${mm(b.x1 - b.x0)} × ${mm(b.y1 - b.y0)}` : 'empty'], ['objects', Object.entries(counts).map(([k, n]) => `${n} ${{ C: 'round', R: 'rectangular', O: 'obround', line: 'strokes', path: 'arcs', region: 'regions', macro: l10n('workbench.ui.shaped-flashes', 'Shaped flashes') }[k] ?? k}`).join(' · ') || 'none']];
    if (parsed.shapes.some(s => s.clear))
        rows.push(['polarity', l10n('workbench.ui.clear-negative-objects-knock-out-what', 'Clear (negative) objects knock out what is drawn under them')]);
    if (drill)
        rows.push(['tools', parsed.tools.map(t => `T${t.tool} ${mm(t.diameter)} × ${parsed.shapes.filter(s => s.tool === t.tool).length}`).join(' · ') || 'none']);
    return h('dl', { class: 'ev-facts' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}
export default {
    id: 'gerber', name: 'Gerber preview', extensions: ['.gbr', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gtp', '.gbp', '.gm1', '.gko', '.drl', '.xln', '.exc'], defaults: true, capabilities: { edit: false },
    /** The layer as its plot draws it, in the copper colour on the theme's paper (drill hits likewise). */
    preview(file, ctx) {
        const text = new TextDecoder().decode(file.bytes), drill = DRILL.test(file.name ?? '') || /^M48\b/.test(text.trimStart()), parsed = drill ? parseExcellon(text) : parseGerber(text);
        if (!parsed.shapes.length)
            return null;
        const ground = ctx.color('bg-1'), el = plot(parsed.shapes, file.name, { ink: COPPER[ctx.theme] ?? COPPER.dark, paper: ground });
        const [x, y, w, h] = el.getAttribute('viewBox').split(' ').map(Number), xml = new XMLSerializer();
        return svgPicture({ width: ctx.width, height: ctx.height, ground, margin: 0, box: { x, y, w, h }, body: [...el.childNodes].map(n => xml.serializeToString(n)).join('') });
    },
    mount(container, file, ctx) {
        const text = new TextDecoder().decode(file.bytes), drill = DRILL.test(file.name ?? file.path ?? '') || /^M48\b/.test(text.trimStart()), parsed = drill ? parseExcellon(text) : parseGerber(text), body = flow();
        body.append(plot(parsed.shapes, drill ? l10n('workbench.ui.drill-hits', 'Drill hits') : l10n('workbench.ui.pcb-geometry-preview', 'PCB geometry preview')), summary(parsed, drill), notice(drill ? l10n('workbench.ui.drill-hits-and-slots-as-the', 'Drill hits and slots as the file gives them, in millimetres: not a check of the fabricator\'s drill rules.') : l10n('workbench.ui.single-layer-geometry-preview-macros-arcs', 'Single-layer geometry preview (macros, arcs, regions, polarity, step and repeat), not a fabrication check. Stacking layers is the KiCad renderer\'s job.')), ...parsed.warnings.map(m => notice(m, 'warn')), h('details', {}, h('summary', {}, drill ? l10n('workbench.ui.drill-source', 'Drill source') : l10n('workbench.ui.gerber-source', 'Gerber source')), h('pre', { class: 'source-code' }, text)));
        container.append(fileBar(file, ctx), body);
    }
};
