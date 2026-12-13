/**
 * A PICTURE OF A DESIGN'S DIFF (docs/engineering.md § what changed between two versions): the two versions of a 3D
 * document side by side, drawn from one isometric view at one scale, as an SVG. On the version before, the faces that
 * went are red and the places moved faces left are orange (`beforeMarks`); on the version after, added faces are green,
 * moved faces blue and reshaped faces teal (`changeMarks`); everything else is grey. The semantic diff
 * (`./design-diff.js`) says which faces changed; this draws them on the tessellations the 3D kernel gave each version.
 *
 *   diffImage({ a, b, marksA, marksB, labels }) → the SVG text
 *
 * `a`, `b`: each version's bodies as { id, positions: Float32Array (3 per vertex), normals: Float32Array (3 per vertex,
 * the surface's outward normal), indices: Uint32Array (3 per triangle), faceGroups: [{ start, count }] (index spans of
 * each face, in face order) }. The view is from (1, −1, 1), Z up. A triangle whose surface faces away is not drawn;
 * the rest are drawn far to near (painter's order). Pure: no DOM, no files.
 */
export const DIFF_COLOURS = Object.freeze({ unchanged: [176, 180, 186], removed: [214, 58, 58], left: [236, 150, 60], added: [46, 160, 80], moved: [47, 111, 214], reshaped: [26, 156, 156], turned: [150, 80, 220] });
const PANEL = { w: 520, h: 440, pad: 28, title: 30, legend: 34 };
const VIEW = norm([1, -1, 1]), RIGHT = norm([1, 1, 0]), UP = norm(cross(VIEW, RIGHT)), LIGHT = norm([0.4, -0.7, 1]);

function norm(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fix = n => Math.round(n * 10) / 10;

/** Each triangle of a version as { pts: [[x, y] ×3] (view plane, mm), depth, shade, change }. */
function triangles(bodies, marks) {
    const byFace = new Map(marks.map(m => [`${m.body}\u0000${m.index}`, m.change]));
    const out = [];
    for (const body of bodies) {
        const { positions: p, normals: nv, indices: ix } = body;
        const faceOf = new Int32Array(ix.length / 3).fill(-1);
        (body.faceGroups ?? []).forEach((g, f) => {
            for (let t = g.start / 3; t < (g.start + g.count) / 3; t++)
                faceOf[t] = f;
        });
        for (let t = 0; t < ix.length / 3; t++) {
            const v = [0, 1, 2].map(k => {
                const i = ix[t * 3 + k] * 3;
                return [p[i], p[i + 1], p[i + 2]];
            });
            // The kernel's vertex normals face out of the solid; a tessellation's winding is not trusted to.
            const n = norm([0, 1, 2].reduce((sum, k) => {
                const i = ix[t * 3 + k] * 3;
                return [sum[0] + nv[i], sum[1] + nv[i + 1], sum[2] + nv[i + 2]];
            }, [0, 0, 0]));
            if (dot(n, VIEW) <= 0)
                continue;
            out.push({
                pts: v.map(q => [dot(q, RIGHT), dot(q, UP)]),
                depth: (dot(v[0], VIEW) + dot(v[1], VIEW) + dot(v[2], VIEW)) / 3,
                shade: 0.55 + 0.45 * Math.max(0, dot(n, LIGHT)),
                change: (faceOf[t] >= 0 && byFace.get(`${body.id}\u0000${faceOf[t]}`)) || 'unchanged',
            });
        }
    }
    return out.sort((x, y) => x.depth - y.depth);
}

/** The two versions of a diff as one SVG (see the module's comment). */
export function diffImage({ a, b, marksA = [], marksB = [], labels = ['before', 'after'] }) {
    const ta = triangles(a, marksA), tb = triangles(b, marksB);
    const all = [...ta, ...tb].flatMap(t => t.pts);
    const xs = all.map(q => q[0]), ys = all.map(q => q[1]);
    const [x0, x1, y0, y1] = all.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, 1, 0, 1];
    const room = { w: PANEL.w - 2 * PANEL.pad, h: PANEL.h - PANEL.title - PANEL.legend - 2 * PANEL.pad };
    const scale = Math.min(room.w / Math.max(x1 - x0, 1e-9), room.h / Math.max(y1 - y0, 1e-9));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const panel = (tris, left, label) => {
        const ox = left + PANEL.w / 2, oy = PANEL.title + PANEL.pad + room.h / 2;
        const polys = tris.map(t => {
            const c = DIFF_COLOURS[t.change].map(k => Math.round(k * t.shade)).join(',');
            const pts = t.pts.map(q => `${fix(ox + (q[0] - cx) * scale)},${fix(oy - (q[1] - cy) * scale)}`).join(' ');
            return `<polygon points="${pts}" fill="rgb(${c})" stroke="rgb(${c})" stroke-width="0.4" data-change="${t.change}"/>`;
        });
        return `<g data-version="${left ? 'b' : 'a'}"><text x="${left + PANEL.pad}" y="${PANEL.title - 8}" font-size="15">${esc(label)}</text>${polys.join('')}</g>`;
    };
    const legend = Object.entries({ removed: 'removed', left: 'a moved face was here', added: 'added', moved: 'moved', reshaped: 'reshaped', turned: 'turned' }).map(([k, words], i) => {
        const x = PANEL.pad + i * 160, y = PANEL.h - PANEL.legend / 2;
        return `<rect x="${x}" y="${y - 10}" width="12" height="12" fill="rgb(${DIFF_COLOURS[k].join(',')})"/><text x="${x + 18}" y="${y}" font-size="12">${words}</text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL.w * 2}" height="${PANEL.h}" viewBox="0 0 ${PANEL.w * 2} ${PANEL.h}" font-family="sans-serif">`
        + `<rect width="100%" height="100%" fill="#fff"/>${panel(ta, 0, labels[0])}${panel(tb, PANEL.w, labels[1])}`
        + `<line x1="${PANEL.w}" y1="0" x2="${PANEL.w}" y2="${PANEL.h - PANEL.legend}" stroke="#ccc"/>${legend}</svg>\n`;
}
