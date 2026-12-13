/**
 * 3DXML read as an assembly of meshes (docs/formats.md § 3DXML). 3DXML is the viewer export of CATIA, DELMIA and the
 * 3DEXPERIENCE platform (SolidWorks and Abaqus write it too): a zip whose `Manifest.xml` names the product structure
 * file (`<Root>`), whose `ProductStructure` holds `Reference3D` (a part or an assembly), `Instance3D` (a reference
 * placed in another, with a 12-number `RelativeMatrix`), `ReferenceRep` (a representation) and `InstanceRep` (a
 * representation of a reference), and whose `.3DRep` files hold the triangles: `<Faces>` and `<VertexBuffer>` in XML,
 * or a binary stream. Schema 3 and before name a representation's file in a `RepFormat` and may hold it inline
 * (`GeometricRepresentationSet`); a product structure may span several `.3dxml` files of the archive, or be a bare XML
 * file with no archive.
 *
 * What it reads: the product tree, each instance's transform composed from the root, and each XML representation's
 * triangles (`Face` triangles, strips and fans over its `VertexBuffer`) and edge polylines (counted; a mesh does not
 * draw them). What it refuses, by name, with the archive entry and the node: a binary 3DRep (CGR and the other
 * compressed streams, which Dassault does not publish), a representation of another kind, a reference to a file the
 * archive does not hold, a mirrored or sheared instance, and every element it does not read (PMI, kinematics,
 * materials, views, attributes): a construct is never guessed into geometry.
 *
 * Pure: it is given the file's bytes and reads no file. The host (packages/runtime/local-host/threedxml-import.mjs)
 * writes the assembly; the 3D app decodes one representation for a placement (`threeDXmlMesh`).
 */
import { readZip } from './zip.js';
import { parseXml, attr, kids, kid, textOf } from './xml.js';

const URN = /^urn:3DXML:/i;
/** What a refused element is, said by its element name (the name is always given too). */
function kindOf(local) {
    if (/kin|mechanism|joint|command/i.test(local))
        return 'kinematics';
    if (/annotation|fta|pmi|tolerance|dimension|datum|capture|note/i.test(local))
        return 'PMI';
    if (/material|texture|image/i.test(local))
        return 'materials';
    if (/view|camera|viewpoint|session/i.test(local))
        return 'view';
    if (/extension|attribute|property/i.test(local))
        return 'attributes';
    return 'not read';
}
const localType = el => (attr(el, 'type') ?? '').replace(/^.*:/, '');

/** Text of a file's bytes, or null when it is not XML (a binary stream). */
function xmlText(bytes) {
    if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)))
        return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d))
        i++;
    return bytes[i] === 0x3c ? new TextDecoder().decode(bytes) : null;
}
/** The first bytes of a binary stream, as a person reads them in a hex dump. */
const magic = bytes => Array.from(bytes.slice(0, 8), b => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');

const numbers = s => {
    const out = [];
    for (const t of String(s ?? '').split(/[\s,]+/))
        if (t) {
            const v = Number(t);
            if (!Number.isFinite(v))
                throw Error(`"${t}" is not a number`);
            out.push(v);
        }
    return out;
};
const indexList = s => numbers(s).map(v => {
    if (!Number.isInteger(v) || v < 0)
        throw Error(`${v} is not a vertex index`);
    return v;
});
/** A comma-separated list of index lists (`strips`, `fans`). */
const indexLists = s => String(s ?? '').split(',').map(indexList).filter(l => l.length);

/**
 * The archive's entries by name (and by lower-case name, for a reference that spells the case otherwise), and the
 * product structure file it starts from. A bare XML file (a product structure written without its zip, as SolidWorks
 * 2009 did) is an archive of that one file.
 */
async function archiveOf(bytes, inflateRaw, source) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (xmlText(data.subarray(0, 64)) !== null) {
        const text = xmlText(data);
        const zip = new Map([[source, { name: source, read: async () => data, text: async () => text }]]);
        return { zip, find: name => zip.get(name), rootFile: source, bare: true };
    }
    let zip;
    try {
        zip = readZip(data, inflateRaw === undefined ? undefined : { inflateRaw });
    }
    catch (e) {
        throw Error(`${source}: not a 3DXML: ${e.message} (a 3DXML is a zip with a Manifest.xml, or a bare XML product structure)`);
    }
    const lower = new Map([...zip.keys()].map(k => [k.toLowerCase(), k]));
    const find = name => zip.get(name) ?? zip.get(lower.get(name.toLowerCase()) ?? '');
    const manifestEntry = find('Manifest.xml');
    if (!manifestEntry)
        throw Error(`${source}: not a 3DXML archive: it holds no Manifest.xml`);
    const rootFile = textOf(kid(parseXml(await manifestEntry.text()), 'Root')).trim();
    if (!rootFile)
        throw Error(`${source}: Manifest.xml names no <Root> product structure file`);
    return { zip, find, rootFile, bare: false };
}

/**
 * A reference in an `IsAggregatedBy`, `IsInstanceOf` or `associatedFile`: `5`, `urn:3DXML:Other.3dxml#5`,
 * `urn:3DXML:Part.3DRep`, and schema 3's `urn:3DXML:Reference:loc:5`, `urn:3DXML:Reference:ext:Other.3dxml#1` and
 * `urn:3DXML:Representation:loc:1` (a representation inline in the same file). → { file, id } (id null: the file's root).
 */
function refOf(text, file) {
    const t = String(text ?? '').trim();
    if (!URN.test(t))
        return { file, id: t };
    const scoped = /^(?:Reference|Representation):(loc|ext):(.*)$/i.exec(t.replace(URN, ''));
    if (scoped && scoped[1].toLowerCase() === 'loc')
        return { file, id: scoped[2] };
    const rest = scoped ? scoped[2] : t.replace(URN, '');
    const hash = rest.indexOf('#');
    return hash < 0 ? { file: rest, id: null } : { file: rest.slice(0, hash), id: rest.slice(hash + 1) };
}
const keyOf = (file, id) => `${file}#${id}`;
/** An inline Representation's ids are their own: `Representation id="1"` beside `Reference3D id="1"` in one file. */
const inlineKey = (file, id) => `${file}#Representation:${id}`;

/**
 * One XML representation file's triangles: { positions, normals, indices, edges: { polylines, points }, lods, color,
 * refused }. Every `PolygonalRep` of the file is read (a `BagRep` holds several), each over its own vertex buffer.
 */
export function readRep(text, where) {
    const root = parseXml(text);
    if (root.local !== 'XMLRepresentation')
        throw Error(`${where}: the root element is <${root.local}>, not <XMLRepresentation>`);
    const top = kids(root).filter(c => c.local === 'Root' || c.local === 'Rep');
    if (!top.length)
        throw Error(`${where}: <XMLRepresentation> holds no <Root> representation`);
    return readRepElements(kids(root), top, where);
}

/** The representations `top`, of the elements `all` (the others refused by name), read as readRep reads them. */
function readRepElements(all, top, where) {
    const positions = [], normals = [], indices = [], refused = [];
    let polylines = 0, points = 0, lods = 0, color = null, normalsWhole = true;
    const refuse = (el, why) => refused.push({ what: `<${el.local}${localType(el) ? ` ${localType(el)}` : ''}>`, where: `${where}${attr(el, 'id') ? `#${attr(el, 'id')}` : ''}`, kind: kindOf(localType(el) || el.local), why });
    const visit = el => {
        const type = localType(el);
        if (type === 'BagRepType' || (!type && (el.local === 'Root' || el.local === 'AssociatedXML'))) {
            for (const c of kids(el))
                c.local === 'Rep' ? visit(c) : refuse(c, 'an element of a representation bag that is not a representation');
            return;
        }
        if (type !== 'PolygonalRepType') {
            refuse(el, `a representation of type ${type || 'none'}: only PolygonalRepType (triangles) and BagRepType are read`);
            return;
        }
        const buffer = kid(el, 'VertexBuffer');
        const xyz = buffer ? numbers(textOf(kid(buffer, 'Positions'))) : [];
        if (xyz.length % 3)
            throw Error(`${where}: <Positions> holds ${xyz.length} numbers, not whole x y z triples`);
        const n = xyz.length / 3, base = positions.length / 3;
        const nrm = buffer && kid(buffer, 'Normals') ? numbers(textOf(kid(buffer, 'Normals'))) : [];
        if (nrm.length !== xyz.length)
            normalsWhole = false;
        for (const v of xyz)
            positions.push(v);
        for (let i = 0; i < xyz.length; i++)
            normals.push(nrm.length === xyz.length ? nrm[i] : 0);
        const add = (a, b, c) => {
            for (const v of [a, b, c])
                if (v >= n)
                    throw Error(`${where}: vertex index ${v} is past the vertex buffer's ${n} vertices`);
            if (a !== b && b !== c && a !== c)
                indices.push(base + a, base + b, base + c);
        };
        for (const c of kids(el)) {
            if (c.local === 'Faces') {
                for (const face of kids(c)) {
                    if (face.local === 'SurfaceAttributes') {
                        color ??= colorOf(face);
                        continue;
                    }
                    if (face.local !== 'Face') {
                        refuse(face, 'an element of <Faces> that is not a <Face>');
                        continue;
                    }
                    color ??= colorOf(kid(face, 'SurfaceAttributes'));
                    const tri = indexList(attr(face, 'triangles'));
                    if (tri.length % 3)
                        throw Error(`${where}: a Face's triangles hold ${tri.length} indices, not whole triangles`);
                    for (let i = 0; i < tri.length; i += 3)
                        add(tri[i], tri[i + 1], tri[i + 2]);
                    for (const s of indexLists(attr(face, 'strips')))
                        for (let i = 0; i + 2 < s.length; i++)
                            i % 2 ? add(s[i + 1], s[i], s[i + 2]) : add(s[i], s[i + 1], s[i + 2]);
                    for (const f of indexLists(attr(face, 'fans')))
                        for (let i = 1; i + 1 < f.length; i++)
                            add(f[0], f[i], f[i + 1]);
                }
            }
            else if (c.local === 'Edges') {
                for (const e of kids(c)) {
                    if (e.local !== 'Polyline') {
                        if (e.local !== 'LineAttributes')
                            refuse(e, 'an element of <Edges> that is not a <Polyline>');
                        continue;
                    }
                    polylines++;
                    points += numbers(attr(e, 'vertices')).length / 3;
                }
            }
            else if (c.local === 'PolygonalLOD')
                lods++; // a coarser copy of the same surface: the full triangles are read instead
            else if (c.local === 'Rep')
                visit(c);
            else if (c.local !== 'VertexBuffer' && c.local !== 'SurfaceAttributes' && c.local !== 'LineAttributes')
                refuse(c, 'an element of a polygonal representation this reader does not read');
        }
    };
    for (const el of all)
        top.includes(el) ? visit(el) : refuse(el, 'an element of the representation file this reader does not read');
    return { positions, normals: normalsWhole ? normals : null, indices, edges: { polylines, points }, lods, color, refused };
}

function colorOf(el) {
    const c = el && kid(el, 'Color');
    if (!c)
        return null;
    const v = ['red', 'green', 'blue', 'alpha'].map(k => Number(attr(c, k) ?? (k === 'alpha' ? 1 : NaN)));
    return v.every(Number.isFinite) ? v : null;
}

const INSTANCE_KIDS = new Set(['IsAggregatedBy', 'IsInstanceOf', 'RelativeMatrix', 'PLM_ExternalID', 'V_description', 'V_Name', 'V_usage']);
/** A product structure file's elements (references, instances, representations, inline representations). */
function readStructure(file, text, refused) {
    const root = parseXml(text);
    if (root.local !== 'Model_3dxml')
        throw Error(`${file}: the root element is <${root.local}>, not <Model_3dxml>`);
    const header = kid(root, 'Header');
    const ps = kid(root, 'ProductStructure');
    const items = [];
    for (const el of kids(root)) {
        if (el === header || el === ps)
            continue;
        if (el.local === 'GeometricRepresentationSet') {
            for (const r of kids(el))
                r.local === 'Representation'
                    ? items.push({ type: 'Representation', key: inlineKey(file, attr(r, 'id')), id: attr(r, 'id'), file, el: r, format: attr(r, 'format') ?? null })
                    : refused.push({ what: `<${r.local}>`, where: file, kind: kindOf(r.local), why: 'an element of the representation set that is not a <Representation>' });
            continue;
        }
        refused.push({ what: `<${el.local}>`, where: file, kind: kindOf(el.local), why: 'a section of the 3DXML this reader does not read' });
    }
    const formats = [];
    for (const el of kids(ps)) {
        const id = attr(el, 'id'), name = attr(el, 'name') ?? null;
        const at = keyOf(file, id);
        if (el.local === 'Reference3D') {
            items.push({ type: 'Reference3D', key: at, id, file, name: name ?? id });
            for (const c of kids(el))
                if (!INSTANCE_KIDS.has(c.local))
                    refused.push({ what: `<${c.local}>`, where: at, kind: kindOf(c.local), why: `an element of Reference3D ${name ?? id} this reader does not read` });
        }
        else if (el.local === 'Instance3D' || el.local === 'InstanceRep') {
            const by = refOf(textOf(kid(el, 'IsAggregatedBy')), file), of = refOf(textOf(kid(el, 'IsInstanceOf')), file);
            const matrix = el.local === 'Instance3D' ? numbers(textOf(kid(el, 'RelativeMatrix')) || '1 0 0 0 1 0 0 0 1 0 0 0') : null;
            if (matrix && matrix.length !== 12)
                throw Error(`${file}#${id}: <RelativeMatrix> holds ${matrix.length} numbers, not 12`);
            items.push({ type: el.local, key: at, id, file, name: name ?? id, by, of, matrix });
            for (const c of kids(el))
                if (!INSTANCE_KIDS.has(c.local))
                    refused.push({ what: `<${c.local}>`, where: at, kind: kindOf(c.local), why: `an element of ${el.local} ${name ?? id} this reader does not read` });
        }
        else if (el.local === 'ReferenceRep')
            items.push({ type: 'ReferenceRep', key: at, id, file, name, format: attr(el, 'format') ?? null, version: attr(el, 'version') ?? null, associatedFile: attr(el, 'associatedFile') ?? null });
        else if (el.local === 'RepFormat')
            formats.push(el);
        else
            refused.push({ what: `<${el.local}${localType(el) ? ` ${localType(el)}` : ''}>`, where: id ? at : file, kind: kindOf(el.local), why: 'an element of the product structure this reader does not read' });
    }
    // Schema 3 says a representation's format and file in a RepFormat that names it as its owner.
    for (const f of formats) {
        const rep = items.find(i => i.type === 'ReferenceRep' && i.id === attr(f, 'owner'));
        if (!rep) {
            refused.push({ what: '<RepFormat>', where: file, kind: 'structure', why: `its owner ${attr(f, 'owner')} is no ReferenceRep of ${file}` });
            continue;
        }
        rep.format ??= attr(f, 'format') ?? null;
        rep.associatedFile ??= attr(f, 'associatedFile') ?? null;
    }
    return {
        root: attr(ps, 'root') ?? null,
        header: header ? Object.fromEntries(['SchemaVersion', 'Title', 'Author', 'Generator', 'Created'].map(k => [k, textOf(kid(header, k)).trim() || null]).filter(([, v]) => v)) : {},
        items,
    };
}

/**
 * A ReferenceRep's triangles → { rep: readRep's answer, entry } or { why, binary? }. Its file is an entry of the archive
 * (`urn:3DXML:Part.3DRep`) or a Representation inline in a structure file (`urn:3DXML:Representation:loc:1`).
 */
async function loadRep(r, { find, items, structure }) {
    const at = r.associatedFile ? refOf(r.associatedFile, r.file) : null;
    if (!at)
        return { why: 'it names no associatedFile' };
    if (at.id !== null) {
        if (at.file !== r.file)
            await structure(at.file);
        const inline = items.get(inlineKey(at.file, at.id));
        if (!inline || inline.type !== 'Representation')
            return { why: `its associatedFile ${r.associatedFile} names no Representation the archive holds` };
        const fmt = inline.format ?? r.format;
        if (fmt && !/^TESSELLATED$/i.test(fmt))
            return { why: `its inline Representation ${inline.key} is of format ${fmt}: only TESSELLATED (XML triangles) is read`, binary: true };
        return { entry: inline.key, rep: readRepElements(kids(inline.el), kids(inline.el), inline.key) };
    }
    const entry = find(at.file);
    if (!entry)
        return { why: `its associatedFile ${r.associatedFile} is not in the archive` };
    const raw = await entry.read();
    const text = xmlText(raw);
    if (text === null)
        return { entry: entry.name, binary: true, why: `${entry.name} is a binary 3DRep${r.format ? ` (format ${r.format}${r.version ? ` ${r.version}` : ''})` : ''}, starting "${magic(raw)}": Dassault publishes no description of its compressed streams (CGR and the others), so it is not read` };
    return { entry: entry.name, rep: readRep(text, entry.name) };
}

/** The archive's structure files, read as they are named: the root, and each file an instance names. */
function structures(archive, source, refused) {
    const files = new Map(), items = new Map(), seen = new Set(['Manifest.xml']);
    const structure = async (file) => {
        if (files.has(file))
            return files.get(file);
        const entry = archive.find(file);
        if (!entry) {
            files.set(file, null);
            return null;
        }
        seen.add(entry.name);
        const text = xmlText(await entry.read());
        if (text === null)
            throw Error(`${source}: ${file} is a binary product structure; only an XML one is read`);
        const s = readStructure(file, text, refused);
        files.set(file, s);
        for (const it of s.items)
            items.set(it.key, it);
        for (const it of s.items)
            for (const r of [it.by, it.of])
                if (r && r.file !== file && /\.3dxml$/i.test(r.file))
                    await structure(r.file);
        return s;
    };
    return { files, items, seen, structure };
}

/* ---- transforms: a 12-number RelativeMatrix is the rotation's three columns, then the translation (the JT reader
   composes its matrices in this form too) ---- */
export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
/** a ∘ b: b applied first. */
export function compose(a, b) {
    const col = (m, j) => [m[3 * j], m[3 * j + 1], m[3 * j + 2]];
    const rot = (m, v) => [0, 1, 2].map(r => m[r] * v[0] + m[3 + r] * v[1] + m[6 + r] * v[2]);
    const out = [];
    for (let j = 0; j < 3; j++)
        out.push(...rot(a, col(b, j)));
    const t = rot(a, col(b, 3));
    out.push(t[0] + a[9], t[1] + a[10], t[2] + a[11]);
    return out;
}
const round = (x, k) => { const v = Math.round(x * k) / k; return Object.is(v, -0) ? 0 : v; };
/** A rigid placement with one scale, or why the matrix is none. */
export function placementOf(m) {
    const c = [0, 1, 2].map(j => [m[3 * j], m[3 * j + 1], m[3 * j + 2]]);
    const len = c.map(v => Math.hypot(...v));
    const s = (len[0] + len[1] + len[2]) / 3;
    if (!(s > 0))
        return { why: 'its matrix has no rotation (a zero column)' };
    if (len.some(l => Math.abs(l - s) > 1e-6 * Math.max(1, s)))
        return { why: `its matrix scales its axes apart (${len.map(l => round(l, 1e6)).join(', ')})` };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if ([[0, 1], [0, 2], [1, 2]].some(([i, j]) => Math.abs(dot(c[i], c[j])) > 1e-6 * s * s))
        return { why: 'its matrix shears (its columns are not at right angles)' };
    const cross = [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]];
    if (dot(c[0], cross) < 0)
        return { why: 'its matrix mirrors (its determinant is negative); a placement turns and moves, never mirrors' };
    const [m00, m10, m20] = c[0].map(v => v / s), [m01, m11, m21] = c[1].map(v => v / s), [m02, m12, m22] = c[2].map(v => v / s);
    let q;
    const tr = m00 + m11 + m22;
    if (tr > 0) {
        const k = 2 * Math.sqrt(tr + 1);
        q = [(m21 - m12) / k, (m02 - m20) / k, (m10 - m01) / k, k / 4];
    }
    else if (m00 > m11 && m00 > m22) {
        const k = 2 * Math.sqrt(1 + m00 - m11 - m22);
        q = [k / 4, (m01 + m10) / k, (m02 + m20) / k, (m21 - m12) / k];
    }
    else if (m11 > m22) {
        const k = 2 * Math.sqrt(1 + m11 - m00 - m22);
        q = [(m01 + m10) / k, k / 4, (m12 + m21) / k, (m02 - m20) / k];
    }
    else {
        const k = 2 * Math.sqrt(1 + m22 - m00 - m11);
        q = [(m02 + m20) / k, (m12 + m21) / k, k / 4, (m10 - m01) / k];
    }
    if (q[3] < 0)
        q = q.map(v => -v);
    return { placement: { position: [m[9], m[10], m[11]].map(v => round(v, 1e6)), quaternion: q.map(v => round(v, 1e9)), scale: round(s, 1e9) } };
}

/**
 * Read a 3DXML file's bytes. → {
 *   source, header, manifest: { root, bare },
 *   tree: the product tree from the root reference ({ name, key, reps: [rep key], children: [{ instance, name, matrix, … }] }),
 *   references, instances, reps: [{ key, name, format, entry, read, binary?, triangles, vertices, edges, why? }],
 *   parts: [{ id, name, reference, path: [instance names], node: the rep's key, placement, triangles }],
 *   refused: [{ what, where, kind, why }], unread: [archive entries nothing names],
 *   summary: { references, instances, reps, repsRead, repsBinary, occurrences, placed, triangles, trianglesPlaced }
 * }. `source` names the file in what is said. Throws only when the file is no 3DXML (no zip and no XML, no Manifest,
 * no product structure, malformed XML in the structure).
 */
export async function readThreeDXml(bytes, { source = 'file.3dxml', inflateRaw, maxParts = 20000 } = {}) {
    const archive = await archiveOf(bytes, inflateRaw, source);
    const refused = [];
    const { files, items, seen, structure } = structures(archive, source, refused);
    const top = await structure(archive.rootFile);
    if (!top)
        throw Error(`${source}: Manifest.xml names ${archive.rootFile}, which the archive does not hold`);
    const resolve = r => {
        if (!r)
            return null;
        if (r.id !== null)
            return items.get(keyOf(r.file, r.id)) ?? null;
        const s = files.get(r.file);
        return s?.root ? items.get(keyOf(r.file, s.root)) ?? null : null;
    };
    const all = [...items.values()];
    const refs = all.filter(i => i.type === 'Reference3D');
    const insts = all.filter(i => i.type === 'Instance3D');
    const childrenOf = new Map(), repsOf = new Map();
    const missing = (r, child, type) => !child ? `${r.file}#${r.id ?? 'root'}, which the archive does not hold` : `${r.file}#${r.id ?? 'root'}, which is no ${type}`;
    for (const i of insts) {
        const parent = resolve(i.by), child = resolve(i.of);
        if (!parent || child?.type !== 'Reference3D') {
            refused.push({ what: `Instance3D ${i.name}`, where: i.key, kind: 'structure', why: !parent ? `its IsAggregatedBy names ${missing(i.by, parent, 'Reference3D')}` : `its IsInstanceOf names ${missing(i.of, child, 'Reference3D')}` });
            continue;
        }
        childrenOf.set(parent.key, [...(childrenOf.get(parent.key) ?? []), { inst: i, ref: child }]);
    }
    for (const i of all.filter(x => x.type === 'InstanceRep')) {
        const parent = resolve(i.by), rep = resolve(i.of);
        if (!parent || rep?.type !== 'ReferenceRep') {
            refused.push({ what: `InstanceRep ${i.name}`, where: i.key, kind: 'structure', why: !parent ? `its IsAggregatedBy names ${missing(i.by, parent, 'Reference3D')}` : `its IsInstanceOf names ${missing(i.of, rep, 'ReferenceRep')}` });
            continue;
        }
        repsOf.set(parent.key, [...(repsOf.get(parent.key) ?? []), rep]);
    }
    // Each representation once: XML read for its triangles, binary refused by name. A representation's name is its
    // own, else its reference's.
    const owner = new Map([...repsOf].flatMap(([ref, reps]) => reps.map(r => [r.key, items.get(ref)])));
    const reps = new Map();
    for (const r of all.filter(x => x.type === 'ReferenceRep')) {
        r.name ??= owner.get(r.key)?.name ?? r.id;
        const info = { key: r.key, name: r.name, format: r.format, entry: null, read: false, triangles: 0, vertices: 0, edges: 0 };
        reps.set(r.key, info);
        let got;
        try {
            got = await loadRep(r, { find: archive.find, items, structure });
        }
        catch (e) {
            got = { why: `it does not read: ${e.message}` };
        }
        if (got.entry) {
            info.entry = got.entry;
            seen.add(got.entry);
        }
        if (!got.rep) {
            if (got.binary)
                info.binary = true;
            info.why = got.why;
            refused.push({ what: `ReferenceRep ${r.name}`, where: r.key, kind: 'representation', why: got.why });
            continue;
        }
        for (const x of got.rep.refused)
            refused.push(x);
        info.read = true;
        info.triangles = got.rep.indices.length / 3;
        info.vertices = got.rep.positions.length / 3;
        info.edges = got.rep.edges.polylines;
        if (got.rep.lods)
            info.lods = got.rep.lods;
    }
    // The tree from the root, and each part: an occurrence of a representation at its composed transform.
    const root = resolve({ file: archive.rootFile, id: top.root }) ?? refs.find(r => r.file === archive.rootFile && !insts.some(i => resolve(i.of) === r));
    if (!root || root.type !== 'Reference3D')
        throw Error(`${source}: ${archive.rootFile} has no root Reference3D`);
    const parts = [];
    let occurrences = 0;
    const walk = (ref, matrix, path, chain) => {
        const node = { name: ref.name, key: ref.key, reps: (repsOf.get(ref.key) ?? []).map(r => r.key), children: [] };
        for (const rep of repsOf.get(ref.key) ?? []) {
            occurrences++;
            const info = reps.get(rep.key);
            if (!info.read)
                continue;
            const where = path.join('/') || 'the root';
            const p = placementOf(matrix);
            if (!p.placement) {
                refused.push({ what: `${ref.name} at ${where}`, where: rep.key, kind: 'transform', why: p.why });
                continue;
            }
            if (parts.length >= maxParts) {
                refused.push({ what: `${ref.name} at ${where}`, where: rep.key, kind: 'size', why: `the import places at most ${maxParts} parts` });
                continue;
            }
            parts.push({ name: ref.name, repName: rep.name, reference: ref.key, path, node: rep.key, placement: p.placement, triangles: info.triangles });
        }
        for (const { inst, ref: child } of childrenOf.get(ref.key) ?? []) {
            if (chain.includes(child.key)) {
                refused.push({ what: `Instance3D ${inst.name}`, where: inst.key, kind: 'structure', why: `it places ${child.name} inside itself (a cycle)` });
                continue;
            }
            const sub = walk(child, compose(matrix, inst.matrix), [...path, inst.name], [...chain, child.key]);
            node.children.push({ ...sub, instance: inst.key, name: inst.name, reference: sub.name, matrix: inst.matrix });
        }
        return node;
    };
    const tree = walk(root, IDENTITY, [], [root.key]);
    // Names: each part after its reference; a reference with several representations adds the representation's name,
    // and a name placed more than once adds the instances' path.
    const multiRep = new Set(parts.filter(p => parts.some(q => q.reference === p.reference && q.node !== p.node)).map(p => p.reference));
    for (const p of parts)
        p.name = multiRep.has(p.reference) ? `${p.name}: ${p.repName}` : p.name;
    const count = new Map();
    for (const p of parts)
        count.set(p.name, (count.get(p.name) ?? 0) + 1);
    parts.forEach((p, i) => {
        p.id = `part-${i + 1}`;
        if (count.get(p.name) > 1)
            p.name = `${p.name} (${p.path.join('/') || 'root'})`;
        delete p.repName;
    });
    const unread = [...archive.zip.keys()].filter(k => !seen.has(k) && !k.endsWith('/'));
    const repList = [...reps.values()];
    const read = repList.filter(r => r.read);
    return {
        source,
        header: top.header,
        manifest: { root: archive.rootFile, bare: archive.bare },
        tree,
        references: refs.map(r => ({ key: r.key, name: r.name })),
        instances: insts.map(i => ({ key: i.key, name: i.name, matrix: i.matrix })),
        reps: repList,
        parts,
        refused,
        unread,
        summary: {
            references: refs.length,
            instances: insts.length,
            reps: repList.length,
            repsRead: read.length,
            repsBinary: repList.filter(r => r.binary).length,
            occurrences,
            placed: parts.length,
            triangles: read.reduce((s, r) => s + r.triangles, 0),
            trianglesPlaced: parts.reduce((s, p) => s + p.triangles, 0),
        },
    };
}

/**
 * One representation of a 3DXML as a mesh, for a placement (`<externalPart importer="3dxml" node>`): `node` is the
 * ReferenceRep's key, `<structure file>#<id>`. → { positions, normals, indices (typed arrays, mm), color }. Throws,
 * naming the node, when it is binary, missing or holds no triangles.
 */
export async function threeDXmlMesh(bytes, node, { source = 'file.3dxml', inflateRaw } = {}) {
    const hash = String(node ?? '').lastIndexOf('#');
    if (hash < 1)
        throw Error(`${source}: a placement of a 3DXML names its representation as node="<structure file>#<ReferenceRep id>" (got ${JSON.stringify(node)})`);
    const file = node.slice(0, hash);
    const archive = await archiveOf(bytes, inflateRaw, source);
    const { items, structure } = structures(archive, source, []);
    if (!(await structure(file)))
        throw Error(`${source}: ${file} is not in the archive`);
    const rep = items.get(node);
    if (rep?.type !== 'ReferenceRep')
        throw Error(`${source}: ${file} has no ReferenceRep with id ${node.slice(hash + 1)}`);
    const got = await loadRep(rep, { find: archive.find, items, structure });
    if (!got.rep)
        throw Error(`${source}: ReferenceRep ${rep.name ?? rep.id} (${node}) is not read: ${got.why}`);
    if (!got.rep.indices.length)
        throw Error(`${source}: ReferenceRep ${rep.name ?? rep.id} (${node}) holds no triangles`);
    const positions = Float32Array.from(got.rep.positions), indices = Uint32Array.from(got.rep.indices);
    return { positions, normals: got.rep.normals ? Float32Array.from(got.rep.normals) : vertexNormals(positions, indices), indices, color: got.rep.color };
}

/** Normals by the faces around each vertex, area-weighted, where the file gives none. */
export function vertexNormals(p, idx) {
    const n = new Float32Array(p.length);
    for (let t = 0; t < idx.length; t += 3) {
        const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
        const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        for (const k of [a, b, c])
            for (let d = 0; d < 3; d++)
                n[k + d] += f[d];
    }
    for (let k = 0; k < n.length; k += 3) {
        const l = Math.hypot(n[k], n[k + 1], n[k + 2]) || 1;
        n[k] /= l;
        n[k + 1] /= l;
        n[k + 2] /= l;
    }
    return n;
}

const jsx = v => typeof v === 'string' && !/["{}\n\\]/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`;
const comment = s => String(s).replace(/\*\//g, '* /').replace(/\n/g, ' ');

/**
 * The assembly a read 3DXML becomes: a 3D document in code that places each part, one `<externalPart>` per
 * representation occurrence, at its composed transform. `ref`: the .3dxml from the document's folder; it stays as it is.
 */
export function threeDXmlDocument(read, { ref, name } = {}) {
    const s = read.summary;
    const title = name ?? read.header.Title ?? read.tree.name ?? read.source.replace(/\.3dxml$/i, '');
    const by = [read.header.Generator && `by ${read.header.Generator}`, read.header.SchemaVersion && `3DXML ${read.header.SchemaVersion}`].filter(Boolean).join(', ');
    const lines = read.parts.map(p => `    <externalPart id=${jsx(p.id)} name=${jsx(p.name)} path=${jsx(ref)} importer="3dxml" node=${jsx(p.node)} placement=${jsx(p.placement)} operation="new" />`);
    const left = s.occurrences - s.placed;
    return `// ${comment(title)}: ${comment(read.source)} (${comment(by || '3DXML')}), its product structure as placed meshes: ${s.placed} of ${s.occurrences} part occurrence(s), ${s.repsRead} of ${s.reps} representation(s) read, ${s.trianglesPlaced} triangle(s).${left ? ` ${left} occurrence(s) are left out, each named with its reason in the import's report.` : ''} The .3dxml stays as it is; each part reads its triangles from it. Edit the placements in the 3D editor or here.\nexport default () => (\n  <assembly name=${jsx(title)}>\n${lines.join('\n')}\n  </assembly>\n);\n`;
}
