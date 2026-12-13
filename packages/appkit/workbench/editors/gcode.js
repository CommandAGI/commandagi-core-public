/**
 * G-code toolpath preview (XY projection, y up; analyzeGcode expands arcs in every plane and canned cycles, and the
 * preview marks each drilled hole). It detects what the program is for (fdm / cnc / laser, with firmware
 * hints), colors moves by type (rapid, travel, cut, extrude, laser with power as opacity), scrubs layers (fdm) or
 * passes (cnc), and estimates length and time at the commanded feed. The estimate is a lower bound; there is none when
 * a move has no feed. For lasers, it shows S against a configurable max (the controller's $30, default 1000) and flags
 * a mis-scaled S. Not a machining validation.
 */
import { h, button, tool, notice } from '../dom.js';
import { analyzeGcode, formatDuration } from '../../../domain/world/gcode.js';
import { svg } from './charts.js';
import { flow, fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { svgPicture } from '../picture.js';
const COLORS = { rapid: 'hsl(var(--text-4))', travel: 'hsl(var(--text-3))', feed: 'hsl(var(--text-2))', cut: 'hsl(var(--ok))', extrude: 'hsl(var(--brand))', laser: 'hsl(var(--danger))', retract: 'hsl(var(--warn))' };
const LABEL = () => ({ rapid: l10n('workbench.ui.move-rapid-g0', 'Rapid (G0)'), travel: l10n('workbench.ui.move-travel', 'Travel'), feed: l10n('workbench.ui.move-feed', 'Feed'), cut: l10n('workbench.ui.move-cut', 'Cut'), extrude: l10n('workbench.ui.move-extrude', 'Extrude'), laser: l10n('workbench.ui.move-laser-on', 'Laser on'), retract: l10n('workbench.ui.move-retract', 'Retract') });
const mm = v => v >= 1000 ? `${(v / 1000).toFixed(2)} m` : `${v.toFixed(1)} mm`;
/** Chain consecutive moves of one type/power/level into polylines. */
function chains(moves) {
    const out = [];
    let cur = null;
    for (const mv of moves) {
        if (mv.type === 'retract')
            continue;
        const key = `${mv.type}|${mv.power ?? ''}|${mv.level}`;
        if (cur && cur.key === key && cur.pts.at(-1)[0] === mv.from[0] && cur.pts.at(-1)[1] === mv.from[1])
            cur.pts.push(mv.to);
        else
            out.push(cur = { key, type: mv.type, power: mv.power, level: mv.level, pts: [mv.from, mv.to] });
    }
    return out;
}
/**
 * The whole program as the pane first plots it (every level, rapids shown, XY from above), coloured by move type in the
 * theme's tokens. A picture of the path, not a machining validation.
 */
export function toolpathPicture(text, { width, height, color: token }) {
    const a = analyzeGcode(text), b = a.bounds;
    if (!b || !a.moves.length)
        return null;
    const color = { rapid: token('text-4'), travel: token('text-3'), feed: token('text-2'), cut: token('ok'), extrude: token('brand'), laser: token('danger') };
    const w = b.max[0] - b.min[0], hgt = b.max[1] - b.min[1], last = a.levels.length - 1, out = [];
    for (const c of chains(a.moves)) {
        const opacity = c.type === 'laser' ? Math.max(.15, c.power) : c.type === 'travel' ? .5 : last > 0 && c.level < last ? .55 : 1;
        out.push(`<polyline points="${c.pts.map(p => `${+p[0].toFixed(3)},${+(-p[1]).toFixed(3)}`).join(' ')}" fill="none" stroke="${color[c.type]}" stroke-width="${c.type === 'rapid' ? .8 : 1.4}"${c.type === 'rapid' ? ' stroke-dasharray="3 3"' : ''} stroke-opacity="${+opacity.toFixed(3)}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`);
    }
    const r = Math.max(w, hgt, 1) * .012;
    for (const hole of a.holes)
        out.push(`<circle cx="${hole.at[0]}" cy="${-hole.at[1]}" r="${r}" fill="none" stroke="${color.cut}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`);
    return svgPicture({ width, height, ground: token('bg-1'), box: { x: b.min[0], y: -b.max[1], w, h: hgt }, body: out.join('') });
}
export default {
    id: 'gcode', name: 'Toolpath preview', extensions: ['.gcode', '.nc', '.tap', '.ngc', '.gco'], defaults: true, capabilities: { edit: false },
    preview: (file, ctx) => toolpathPicture(new TextDecoder().decode(file.bytes), ctx),
    mount(container, file, ctx) {
        const text = new TextDecoder().decode(file.bytes);
        let state = { laserMax: 1000, rapids: true, ...(ctx.state ?? {}) };
        const body = flow();
        const bar = h('span', { class: 'toolbar' });
        container.append(fileBar(file, ctx, bar), body);
        render();
        function keep(patch) { state = { ...state, ...patch }; ctx.onState(state); }
        function render() {
            const a = analyzeGcode(text, { laserMax: state.laserMax });
            const levels = a.levels, word = a.flavor === 'cnc' ? 'pass' : 'layer';
            let level = Number.isInteger(state.level) && state.level < levels.length ? state.level : levels.length - 1;
            // Plot.
            const plot = svg('svg', { class: 'preview-svg gc-plot', role: 'img', 'aria-label': l10n('workbench.ui.toolpath-preview', 'Toolpath preview') });
            const groups = levels.length ? levels.map(() => svg('g', {})) : [svg('g', {})];
            groups.forEach(g => plot.append(g));
            for (const c of chains(a.moves)) {
                const pts = c.pts.map(p => `${p[0]},${-p[1]}`).join(' ');
                const el = svg('polyline', { points: pts, fill: 'none', stroke: COLORS[c.type], 'stroke-width': c.type === 'rapid' ? 0.8 : 1.4, 'stroke-dasharray': c.type === 'rapid' ? '3 3' : null, 'stroke-opacity': c.type === 'laser' ? Math.max(0.15, c.power) : c.type === 'travel' ? 0.5 : 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke', class: `gc-${c.type}` });
                (groups[c.level] ?? groups[0]).append(el);
            }
            const b = a.bounds;
            if (b) {
                const w = b.max[0] - b.min[0], hgt = b.max[1] - b.min[1], pad = Math.max(1, Math.max(w, hgt) * .06);
                plot.setAttribute('viewBox', `${b.min[0] - pad} ${-b.max[1] - pad} ${w + pad * 2} ${hgt + pad * 2}`);
                // A drilled hole is a plunge along Z. In XY it is a point, so the preview draws a ring.
                const r = Math.max(w, hgt, 1) * .012;
                for (const hole of a.holes) {
                    const level = a.moves.find(mv => mv.line === hole.line && mv.cycle)?.level ?? 0;
                    (groups[level] ?? groups[0]).append(svg('circle', { cx: hole.at[0], cy: -hole.at[1], r, fill: 'none', stroke: COLORS.cut, 'stroke-width': 1.2, 'vector-effect': 'non-scaling-stroke', class: 'gc-hole' }, svg('title', {}, `G${hole.cycle} · line ${hole.line}`)));
                }
            }
            else
                plot.setAttribute('viewBox', '0 0 40 24');
            plot.classList.toggle('no-rapids', !state.rapids);
            const paintLevel = () => groups.forEach((g, i) => { g.style.display = levels.length && i > level ? 'none' : ''; g.style.opacity = levels.length > 1 && i < level ? '.35' : '1'; });
            paintLevel();
            // Toolbar: level scrubber, rapids toggle, laser max.
            const levelLabel = h('span', { class: 'ed-ro gc-level' });
            const setLabel = () => { levelLabel.textContent = levels.length > 1 ? `${word} ${level + 1}/${levels.length} · z ${levels[level]}` : ''; };
            setLabel();
            const range = levels.length > 1 ? h('input', { type: 'range', min: 0, max: levels.length - 1, value: level, class: 'gc-range', 'aria-label': `${word}`, onInput: e => { level = Number(e.target.value); paintLevel(); setLabel(); keep({ level }); } }) : null;
            const rapidsBtn = tool('path', l10n('workbench.ui.rapids', 'Rapids'), () => { keep({ rapids: !state.rapids }); plot.classList.toggle('no-rapids', !state.rapids); rapidsBtn.setAttribute('aria-pressed', String(state.rapids)); }, { 'aria-pressed': String(state.rapids), title: l10n('workbench.ui.show-g0-rapid-moves', 'Show G0 rapid moves') });
            const maxInput = a.laser ? h('input', { type: 'number', min: 1, step: 1, value: state.laserMax, class: 'gc-max', title: l10n('workbench.ui.the-controller-s-max-s-30', 'The controller\'s max S ($30 on grbl)'), 'aria-label': l10n('workbench.ui.laser-max-s', 'Laser max S'), onChange: e => { const v = Number(e.target.value); if (v > 0) {
                    keep({ laserMax: v });
                    render();
                } } }) : null;
            bar.replaceChildren(...[h('span', { class: `badge gc-flavor ${a.flavor === 'unknown' ? 'warn' : 'neutral'}`, title: a.why }, a.flavor), range, levelLabel, rapidsBtn, maxInput ? h('label', { class: 'ed-ro gc-maxl' }, l10n('workbench.ui.s-max', 'S max'), maxInput) : null].filter(Boolean));
            // Legend + stats.
            const types = Object.keys(a.estimate.length).filter(t => a.estimate.length[t] > 0 || t === 'retract');
            const legend = h('div', { class: 'gc-legend' }, types.map(t => h('span', { class: 'ch-key' }, h('i', { style: { background: COLORS[t], opacity: t === 'travel' ? .5 : 1 } }), `${LABEL()[t]} ${t === 'retract' ? '' : mm(a.estimate.length[t])}`)), a.laser ? h('span', { class: 'ch-key gc-ramp' }, h('i', { class: 'gc-ramp-bar' }), l10n('workbench.ui.power-s-lasermax', 'Power = S / {laserMax}', { laserMax: state.laserMax })) : null);
            const est = a.estimate;
            const time = est.seconds === null ? l10n('workbench.ui.unknown-mm-of-feed-moves-came', 'Unknown: {mm} of feed moves came before any F', { mm: mm(est.untimedMm) }) : est.seconds > 0 ? l10n('workbench.ui.formatduration-at-commanded-feed-a-lower', '{formatDuration} at commanded feed (a lower bound: no acceleration, heat-up, dwells or rapids)', { formatDuration: formatDuration(est.seconds) }) : l10n('workbench.ui.no-timed-motion', 'No timed motion');
            const size = b ? `${(b.max[0] - b.min[0]).toFixed(1)} × ${(b.max[1] - b.min[1]).toFixed(1)} mm · z ${b.min[2].toFixed(2)} … ${b.max[2].toFixed(2)}` : l10n('workbench.ui.no-motion', 'No motion');
            const rows = [
                ['for', `${a.flavor} — ${a.why}`],
                ['firmware', a.hints.length ? a.hints.map(x => `${x.firmware} (${x.why})`).join(' · ') : l10n('workbench.ui.no-hints-dialect-unknown', 'No hints (dialect unknown)')],
                ['extent', size],
                ['time', time],
                levels.length > 1 ? [word === 'pass' ? 'passes' : 'layers', `${levels.length} (${levels[0]} … ${levels.at(-1)})`] : null,
                est.filamentMm !== null ? ['filament', l10n('workbench.ui.mm-net-e-assumes-e-in', '{mm} net E (assumes E in mm of filament)', { mm: mm(est.filamentMm) })] : null,
                a.holes.length ? ['holes', l10n('workbench.ui.length-canned-cycles-join', '{length} (canned cycles {join})', { length: a.holes.length, join: [...new Set(a.holes.map(x => 'G' + x.cycle))].join(', ') })] : null,
                a.laser ? ['laser S', l10n('workbench.ui.laser-power-range', '{min} … {max} of max {laserMax} ({count, plural, one {# power level} other {# power levels}})', { min: a.laser.sMin, max: a.laser.sMax, laserMax: a.laser.laserMax, count: a.laser.powers.length })] : null
            ].filter(Boolean);
            body.replaceChildren(...[plot, legend, h('table', { class: 'sv-table gc-stats' }, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))))), ...(a.laser?.warnings ?? []).map(m => notice(m, 'warn')), a.homedAssumed ? notice(l10n('workbench.ui.g28-homing-positions-after-it-assume', 'G28 homing: positions after it assume home is 0,0,0.'), 'muted') : null, a.rotary.length ? notice(l10n('workbench.ui.rotary-join-carried-by-the-machine', 'Rotary {join}: carried by the machine, not drawn — the path is X, Y and Z as programmed, not wrapped around the rotary axis.', { join: a.rotary.join(', ') }), 'muted') : null, notice(l10n('workbench.ui.length-moves-xy-projection-origin-assumed', '{length} moves · XY projection · origin assumed (0, 0, 0) · not a machining validation', { length: a.moves.length })), ...a.warnings.slice(0, 50).map(m => notice(m, 'warn')), a.warnings.length > 50 ? notice(l10n('workbench.ui.value-more-warnings', '… {value} more warnings', { value: a.warnings.length - 50 }), 'warn') : null, h('details', {}, h('summary', {}, l10n('workbench.ui.gcode-source', 'gcode source')), h('pre', { class: 'source-code' }, text.length > 2000000 ? text.slice(0, 2000000) + '\n…' : text))].filter(Boolean));
        }
    }
};
