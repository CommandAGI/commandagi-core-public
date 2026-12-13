/**
 * Triangle meshes as the files a slicer reads: binary STL and 3MF (3MF Core Specification 1.3: an OPC package with
 * `[Content_Types].xml`, `_rels/.rels` and `3D/3dmodel.model`, one `<object>` per body, in millimetres). Pure: no
 * DOM, no network, no dependency.
 *
 * A body is `{ name?, positions, indices }`: `positions` 3 numbers per vertex (mm), `indices` 3 per triangle, as the
 * 3D kernel's `tessellate` op gives them once decoded. STL has no bodies, so every body's triangles go into one file;
 * 3MF keeps each body an object of its own, named, and places each once on the build.
 */
import { zipFiles } from './zip.js';

const triangles = bodies => bodies.reduce((n, b) => n + Math.floor(b.indices.length / 3), 0);

/** One binary STL of every body's triangles; each facet's normal from its winding (right-hand, outward). */
export function meshesToStl(bodies, header = 'CommandAGI') {
    const count = triangles(bodies);
    const out = new Uint8Array(84 + count * 50), view = new DataView(out.buffer);
    out.set(new TextEncoder().encode(header).subarray(0, 80));
    view.setUint32(80, count, true);
    let at = 84;
    for (const { positions: p, indices: ix } of bodies)
        for (let i = 0; i + 2 < ix.length; i += 3) {
            const [a, b, c] = [ix[i] * 3, ix[i + 1] * 3, ix[i + 2] * 3];
            const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            const len = Math.hypot(...n) || 1;
            for (const x of n)
                view.setFloat32(at, x / len, true), at += 4;
            for (const k of [a, b, c])
                for (let d = 0; d < 3; d++)
                    view.setFloat32(at, p[k + d], true), at += 4;
            at += 2;
        }
    return out;
}

const xml = s => String(s).replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]);
/** A coordinate as text: at most six decimals (a micrometre is 0.001), no trailing zeros. */
const num = x => String(Math.round(x * 1e6) / 1e6);

/**
 * A 3MF package of the bodies: each an object with its name, each placed once on the build. A kernel's tessellation
 * repeats a vertex on every B-rep face that meets there; 3MF's triangles share vertices by index, so vertices at one
 * written position are one vertex (else a slicer reads a closed solid as six open faces). A triangle that collapses
 * to a line or a point is left out.
 */
export function meshesTo3mf(bodies, { title } = {}) {
    const objects = bodies.map((b, i) => {
        const v = [], t = [], at = new Map(), index = [];
        for (let k = 0; k + 2 < b.positions.length; k += 3) {
            const key = `x="${num(b.positions[k])}" y="${num(b.positions[k + 1])}" z="${num(b.positions[k + 2])}"`;
            if (!at.has(key)) {
                at.set(key, v.length);
                v.push(`<vertex ${key}/>`);
            }
            index.push(at.get(key));
        }
        for (let k = 0; k + 2 < b.indices.length; k += 3) {
            const [p, q, r] = [index[b.indices[k]], index[b.indices[k + 1]], index[b.indices[k + 2]]];
            if (p !== q && q !== r && p !== r)
                t.push(`<triangle v1="${p}" v2="${q}" v3="${r}"/>`);
        }
        return `<object id="${i + 1}" type="model" name="${xml(b.name ?? `body ${i + 1}`)}"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object>`;
    });
    const model = '<?xml version="1.0" encoding="UTF-8"?>\n'
        + '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        + (title ? `<metadata name="Title">${xml(title)}</metadata>` : '')
        + `<resources>${objects.join('')}</resources>`
        + `<build>${bodies.map((_, i) => `<item objectid="${i + 1}"/>`).join('')}</build></model>\n`;
    return zipFiles({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n',
        '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n',
        '3D/3dmodel.model': model,
    });
}
