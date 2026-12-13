/**
 * A plain SVG read as a laser job: shapes grouped by stroke color (the convention laser software uses for layers),
 * with per-color power / speed / passes / operation when the file carries them as data attributes
 * (data-power, data-speed, data-passes, data-operation on the shape or an ancestor). Pure: the client gives the shapes
 * it walked. This module parses no XML and invents no setting that a file does not state.
 */
const NAMED = { black: '#000000', white: '#ffffff', red: '#ff0000', lime: '#00ff00', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080' };
/** '#F00', 'rgb(255,0,0)', 'red' → '#ff0000'; 'none' / missing → null; anything else kept lowercased. */
export function normalizeColor(c) {
    const s = String(c ?? '').trim().toLowerCase();
    if (!s || s === 'none' || s === 'transparent')
        return null;
    if (NAMED[s])
        return NAMED[s];
    let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
    if (m)
        return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
    if (/^#[0-9a-f]{6}$/.test(s))
        return s;
    m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
    if (m)
        return '#' + m.slice(1, 4).map(v => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('');
    return s;
}
export const LASER_KEYS = ['operation', 'power', 'speed', 'passes'];
/**
 * shapes: [{ tag, stroke, fill, data: { power?, speed?, passes?, operation? } }] (effective, i.e. inherited) →
 * [{ color, shapes, tags: { path: n, … }, settings: { power?, speed?, … }, conflicts: [key] }] in order of first use.
 * A shape with no stroke but a fill goes in the group of its fill (an engrave area). The function reports differing
 * values inside one color as conflicts and never averages them.
 */
export function laserGroups(shapes) {
    const groups = new Map();
    for (const s of shapes) {
        const stroke = normalizeColor(s.stroke), color = stroke ?? normalizeColor(s.fill) ?? 'none';
        const g = groups.get(color) ?? { color, fillOnly: !stroke && color !== 'none', shapes: 0, tags: {}, values: {} };
        groups.set(color, g);
        g.shapes++;
        g.tags[s.tag] = (g.tags[s.tag] ?? 0) + 1;
        for (const k of LASER_KEYS) {
            const v = s.data?.[k];
            if (v !== undefined && v !== null && v !== '')
                (g.values[k] ??= new Set()).add(String(v));
        }
    }
    return [...groups.values()].map(g => {
        const settings = {}, conflicts = [];
        for (const [k, set] of Object.entries(g.values)) {
            if (set.size === 1)
                settings[k] = [...set][0];
            else {
                settings[k] = [...set].join(' | ');
                conflicts.push(k);
            }
        }
        return { color: g.color, fillOnly: g.fillOnly, shapes: g.shapes, tags: g.tags, settings, conflicts };
    });
}
